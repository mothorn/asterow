// The gateway's routes file: which aliases exist, where each one runs, what it costs, and every limit. It lives only on the
// server (mounted read-only), is checked strictly, and is read again whenever it changes, so Aarav changes models, routes and
// limits by editing it, with no restart and no new client build. A file that fails the check keeps the last good one in force.
import { readFileSync, statSync } from 'node:fs'

export interface ModelRoute {
  alias: string
  name: string
  // An Asterow model is told its name by the client; anything else is a stand-in and is never told who made it.
  own: boolean
  aliases: string[]
  route: 'local' | 'provider'
  provider: string | null
  // The upstream IDs this alias may run, in order; the first one installed wins. Never sent to or taken from a client.
  upstream: string[]
  contextTokens: number
  maxOutputTokens: number
  capabilities: string[]
  enabled: boolean
  usdPerMillionInput: number
  usdPerMillionOutput: number
}

export interface ProviderRoute {
  baseUrl: string
  keyFile: string
  enabled: boolean
}

export interface Limits {
  // requestsPerDay and tokensPerDay are null when model use has no daily cap (the default: Asterow's models are unlimited).
  perUser: { requestsPerDay: number | null; tokensPerDay: number | null; searchesPerDay: number; usdPerDay: number; concurrent: number }
  global: { usdPerDay: number; usdPerMonth: number; concurrentChats: number; concurrentSearches: number; queue: number; queueWaitMs: number }
  request: {
    maxBodyBytes: number
    maxMessages: number
    maxTools: number
    maxOutputTokens: number
    firstByteTimeoutMs: number
    idleTimeoutMs: number
    maxDurationMs: number
    searchTimeoutMs: number
  }
  enroll: { failuresPerWindow: number; windowMs: number }
}

export interface Routes {
  defaultModel: string
  keepAlive: string
  models: ModelRoute[]
  providers: Record<string, ProviderRoute>
  search: { enabled: boolean; tools: string[]; usdPerSearch: number }
  limits: Limits
}

// The gateway's estimate of characters per token, generous for English text and code.
export const CHARS_PER_TOKEN = 4.5
export const SEARCH_TOOLS = ['brave_llm_context', 'brave_web_search']
const CAPABILITIES = ['tools', 'thinking', 'vision', 'completion']

class RoutesError extends Error {}

type Obj = Record<string, unknown>
const isObj = (v: unknown): v is Obj => typeof v === 'object' && v !== null && !Array.isArray(v)

function only(where: string, value: Obj, keys: string[]): void {
  const extra = Object.keys(value).filter((key) => !keys.includes(key))
  if (extra.length) throw new RoutesError(`${where} has unknown keys: ${extra.join(', ')}`)
}

function obj(where: string, value: unknown): Obj {
  if (!isObj(value)) throw new RoutesError(`${where} has to be an object`)
  return value
}

function num(where: string, value: unknown, min: number, max: number, integer = true): number {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < min || value > max || (integer && !Number.isInteger(value))) {
    throw new RoutesError(`${where} has to be a ${integer ? 'whole ' : ''}number from ${min} to ${max}`)
  }
  return value
}

function str(where: string, value: unknown, pattern = /^.{1,200}$/): string {
  if (typeof value !== 'string' || !pattern.test(value)) throw new RoutesError(`${where} is missing or malformed`)
  return value
}

function strings(where: string, value: unknown, pattern?: RegExp): string[] {
  if (value === undefined) return []
  if (!Array.isArray(value)) throw new RoutesError(`${where} has to be a list`)
  return value.map((item, i) => str(`${where}[${i}]`, item, pattern))
}

const bool = (where: string, value: unknown, fallback: boolean): boolean => {
  if (value === undefined) return fallback
  if (typeof value !== 'boolean') throw new RoutesError(`${where} has to be true or false`)
  return value
}

const ALIAS = /^[a-z0-9][a-z0-9._-]{0,63}$/
const UPSTREAM = /^[A-Za-z0-9][A-Za-z0-9._:/@-]{0,199}$/

// An upstream base URL must be HTTPS; plain HTTP is accepted only for a loopback host (tests, a provider on this machine).
export function checkBaseUrl(where: string, value: unknown): string {
  const text = str(where, value)
  let url: URL
  try {
    url = new URL(text)
  } catch {
    throw new RoutesError(`${where} isn't a URL`)
  }
  const loopback = ['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname)
  if (url.protocol !== 'https:' && !(url.protocol === 'http:' && loopback)) throw new RoutesError(`${where} has to be https://`)
  if (url.username || url.password || url.search || url.hash) throw new RoutesError(`${where} may not carry credentials, a query or a fragment`)
  return text.replace(/\/+$/, '')
}

export function parseRoutes(raw: unknown): Routes {
  const top = obj('routes', raw)
  only('routes', top, ['$comment', 'defaultModel', 'keepAlive', 'models', 'providers', 'search', 'limits'])

  const providers: Record<string, ProviderRoute> = {}
  for (const [name, value] of Object.entries(obj('providers', top.providers ?? {}))) {
    str(`provider name "${name}"`, name, ALIAS)
    const p = obj(`providers.${name}`, value)
    only(`providers.${name}`, p, ['$comment', 'baseUrl', 'keyFile', 'enabled'])
    providers[name] = { baseUrl: checkBaseUrl(`providers.${name}.baseUrl`, p.baseUrl), keyFile: str(`providers.${name}.keyFile`, p.keyFile, /^\/[A-Za-z0-9._/-]{1,200}$/), enabled: bool(`providers.${name}.enabled`, p.enabled, false) }
  }

  const models: ModelRoute[] = []
  const names = new Set<string>()
  for (const [alias, value] of Object.entries(obj('models', top.models))) {
    const where = `models.${alias}`
    str(`model alias "${alias}"`, alias, ALIAS)
    const m = obj(where, value)
    only(where, m, ['$comment', 'name', 'own', 'aliases', 'route', 'provider', 'upstream', 'contextTokens', 'maxOutputTokens', 'capabilities', 'enabled', 'usdPerMillionInput', 'usdPerMillionOutput'])
    const route = m.route === 'provider' ? 'provider' : m.route === 'local' ? 'local' : null
    if (!route) throw new RoutesError(`${where}.route has to be "local" or "provider"`)
    const provider = route === 'provider' ? str(`${where}.provider`, m.provider, ALIAS) : null
    if (provider && !providers[provider]) throw new RoutesError(`${where}.provider names no provider in "providers"`)
    const upstream = strings(`${where}.upstream`, m.upstream, UPSTREAM)
    if (!upstream.length) throw new RoutesError(`${where}.upstream needs at least one model ID`)
    const contextTokens = num(`${where}.contextTokens`, m.contextTokens, 2048, 1_048_576)
    const maxOutputTokens = num(`${where}.maxOutputTokens`, m.maxOutputTokens, 64, 131_072)
    if (maxOutputTokens >= contextTokens) throw new RoutesError(`${where}.maxOutputTokens has to be smaller than contextTokens`)
    const capabilities = strings(`${where}.capabilities`, m.capabilities)
    const unknown = capabilities.filter((c) => !CAPABILITIES.includes(c))
    if (unknown.length) throw new RoutesError(`${where}.capabilities has unknown entries: ${unknown.join(', ')}`)
    const aliases = strings(`${where}.aliases`, m.aliases, ALIAS)
    for (const n of [alias, ...aliases]) {
      if (names.has(n)) throw new RoutesError(`the alias "${n}" is used twice`)
      names.add(n)
    }
    models.push({
      alias,
      name: str(`${where}.name`, m.name ?? alias),
      own: bool(`${where}.own`, m.own, false),
      aliases,
      route,
      provider,
      upstream,
      contextTokens,
      maxOutputTokens,
      capabilities,
      enabled: bool(`${where}.enabled`, m.enabled, true),
      usdPerMillionInput: num(`${where}.usdPerMillionInput`, m.usdPerMillionInput ?? 0, 0, 1000, false),
      usdPerMillionOutput: num(`${where}.usdPerMillionOutput`, m.usdPerMillionOutput ?? 0, 0, 1000, false),
    })
  }
  const defaultModel = str('defaultModel', top.defaultModel, ALIAS)
  if (!models.some((m) => m.alias === defaultModel)) throw new RoutesError('defaultModel names no model in "models"')

  const s = obj('search', top.search ?? { enabled: false })
  only('search', s, ['$comment', 'enabled', 'tools', 'usdPerSearch'])
  const tools = s.tools === undefined ? SEARCH_TOOLS : strings('search.tools', s.tools)
  const badTools = tools.filter((t) => !SEARCH_TOOLS.includes(t))
  if (badTools.length) throw new RoutesError(`search.tools may list only ${SEARCH_TOOLS.join(' and ')}`)

  const l = obj('limits', top.limits)
  only('limits', l, ['$comment', 'perUser', 'global', 'request', 'enroll'])
  const u = obj('limits.perUser', l.perUser)
  only('limits.perUser', u, ['requestsPerDay', 'tokensPerDay', 'searchesPerDay', 'usdPerDay', 'concurrent'])
  const g = obj('limits.global', l.global)
  only('limits.global', g, ['usdPerDay', 'usdPerMonth', 'concurrentChats', 'concurrentSearches', 'queue', 'queueWaitMs'])
  const r = obj('limits.request', l.request)
  only('limits.request', r, ['maxBodyBytes', 'maxMessages', 'maxTools', 'maxOutputTokens', 'firstByteTimeoutMs', 'idleTimeoutMs', 'maxDurationMs', 'searchTimeoutMs'])
  const e = obj('limits.enroll', l.enroll ?? { failuresPerWindow: 10, windowMs: 600_000 })
  only('limits.enroll', e, ['failuresPerWindow', 'windowMs'])
  // A request that fills a route's window has to fit through the body limit, or the window is only on paper.
  const maxBodyBytes = num('limits.request.maxBodyBytes', r.maxBodyBytes, 1024, 32 * 1024 * 1024)
  for (const m of models) {
    const need = Math.ceil(m.contextTokens * CHARS_PER_TOKEN)
    if (maxBodyBytes < need) throw new RoutesError(`limits.request.maxBodyBytes is ${maxBodyBytes}, too small for models.${m.alias}'s ${m.contextTokens}-token window; it needs at least ${need}`)
  }

  return {
    defaultModel,
    keepAlive: str('keepAlive', top.keepAlive ?? '30m', /^\d{1,5}(ms|s|m|h)$/),
    models,
    providers,
    search: { enabled: bool('search.enabled', s.enabled, false), tools, usdPerSearch: num('search.usdPerSearch', s.usdPerSearch ?? 0, 0, 10, false) },
    limits: {
      perUser: {
        requestsPerDay: u.requestsPerDay === null ? null : num('limits.perUser.requestsPerDay', u.requestsPerDay, 0, 1e7),
        tokensPerDay: u.tokensPerDay === null ? null : num('limits.perUser.tokensPerDay', u.tokensPerDay, 0, 1e10),
        searchesPerDay: num('limits.perUser.searchesPerDay', u.searchesPerDay, 0, 1e6),
        usdPerDay: num('limits.perUser.usdPerDay', u.usdPerDay, 0, 1e4, false),
        concurrent: num('limits.perUser.concurrent', u.concurrent, 1, 16),
      },
      global: {
        usdPerDay: num('limits.global.usdPerDay', g.usdPerDay, 0, 1e5, false),
        usdPerMonth: num('limits.global.usdPerMonth', g.usdPerMonth, 0, 1e6, false),
        concurrentChats: num('limits.global.concurrentChats', g.concurrentChats, 1, 64),
        concurrentSearches: num('limits.global.concurrentSearches', g.concurrentSearches, 1, 64),
        queue: num('limits.global.queue', g.queue, 0, 256),
        queueWaitMs: num('limits.global.queueWaitMs', g.queueWaitMs, 0, 90_000),
      },
      request: {
        maxBodyBytes,
        maxMessages: num('limits.request.maxMessages', r.maxMessages, 1, 10_000),
        maxTools: num('limits.request.maxTools', r.maxTools, 0, 256),
        maxOutputTokens: num('limits.request.maxOutputTokens', r.maxOutputTokens, 64, 131_072),
        firstByteTimeoutMs: num('limits.request.firstByteTimeoutMs', r.firstByteTimeoutMs, 1000, 900_000),
        idleTimeoutMs: num('limits.request.idleTimeoutMs', r.idleTimeoutMs, 1000, 900_000),
        maxDurationMs: num('limits.request.maxDurationMs', r.maxDurationMs, 1000, 3_600_000),
        searchTimeoutMs: num('limits.request.searchTimeoutMs', r.searchTimeoutMs, 1000, 120_000),
      },
      enroll: { failuresPerWindow: num('limits.enroll.failuresPerWindow', e.failuresPerWindow, 1, 10_000), windowMs: num('limits.enroll.windowMs', e.windowMs, 1000, 86_400_000) },
    },
  }
}

export function findRoute(routes: Routes, name: string): ModelRoute | undefined {
  const wanted = name.trim().toLowerCase()
  return routes.models.find((m) => m.alias === wanted || m.aliases.includes(wanted))
}

// Reads the file again when its modification time or size changes, at most once per `checkMs`. A broken edit is reported
// through `onError` and the last good routes stay in force.
export function routesSource(path: string, opts: { checkMs?: number; onError?: (message: string) => void } = {}): { current(): Routes } {
  const checkMs = opts.checkMs ?? 2000
  const read = (): { routes: Routes; stamp: string } => {
    const stat = statSync(path)
    return { routes: parseRoutes(JSON.parse(readFileSync(path, 'utf8'))), stamp: `${stat.mtimeMs}:${stat.size}` }
  }
  let state = read()
  let checked = Date.now()
  return {
    current() {
      if (Date.now() - checked < checkMs) return state.routes
      checked = Date.now()
      try {
        const stat = statSync(path)
        if (`${stat.mtimeMs}:${stat.size}` !== state.stamp) state = read()
      } catch (error) {
        opts.onError?.(`The routes file was not reloaded: ${error instanceof Error ? error.message : String(error)}`)
      }
      return state.routes
    },
  }
}
