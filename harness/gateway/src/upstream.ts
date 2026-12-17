// Where requests go once the gateway has accepted them: Docker Model Runner for local aliases, an OpenAI-compatible provider
// for provider aliases (its key read from the server's secret file on each request, so a rotated key needs no restart), and
// Brave's own MCP server over its HTTP transport for searches. Every address here comes from the server's environment or
// routes file; nothing a client sends is used to pick one.
import { existsSync, readFileSync } from 'node:fs'
import { PROTOCOL_VERSION } from '../../src/mcp/stdio.ts'
import { canonical } from '../../src/provider/models.ts'
import { createDockerProvider } from '../../src/provider/docker.ts'
import type { ModelSummary, Provider } from '../../src/types.ts'
import type { ModelRoute, Routes } from './routes.ts'

export interface UpstreamEnv {
  modelRunnerUrl: string
  searchUrl: string | null
}

const INSTALLED_TTL_MS = 15_000

export function readKey(file: string): string | null {
  try {
    const key = readFileSync(file, 'utf8').trim()
    return key && !/\s/.test(key) ? key : null
  } catch {
    return null
  }
}

export interface Upstreams {
  // The model ID an alias would run now, or why it can't run.
  resolve(route: ModelRoute, routes: Routes, signal?: AbortSignal): Promise<{ provider: Provider; model: string } | { unavailable: string }>
  available(route: ModelRoute, routes: Routes): Promise<boolean>
  search: SearchClient | null
}

export function createUpstreams(env: UpstreamEnv, timeouts: () => { firstByteTimeoutMs: number; idleTimeoutMs: number }, installedTtlMs = INSTALLED_TTL_MS): Upstreams {
  const local = () => createDockerProvider({ host: env.modelRunnerUrl, ...timeouts() })
  let installed: { at: number; list: ModelSummary[] } | null = null
  const installedNow = async (signal?: AbortSignal): Promise<ModelSummary[]> => {
    if (installed && Date.now() - installed.at < installedTtlMs) return installed.list
    const list = await local().listModels(signal)
    installed = { at: Date.now(), list }
    return list
  }

  async function resolve(route: ModelRoute, routes: Routes, signal?: AbortSignal): Promise<{ provider: Provider; model: string } | { unavailable: string }> {
    if (!route.enabled) return { unavailable: `${route.name} is turned off on this gateway.` }
    if (route.route === 'provider') {
      const p = route.provider ? routes.providers[route.provider] : undefined
      if (!p || !p.enabled) return { unavailable: `${route.name}'s provider is turned off on this gateway.` }
      if (!existsSync(p.keyFile) || readKey(p.keyFile) === null) return { unavailable: `${route.name}'s provider has no key on this gateway.` }
      const provider = createDockerProvider({
        host: p.baseUrl,
        chatPath: '/chat/completions',
        settings: false,
        headers: () => ({ authorization: `Bearer ${readKey(p.keyFile) ?? ''}` }),
        ...timeouts(),
      })
      return { provider, model: route.upstream[0]! }
    }
    let list: ModelSummary[]
    try {
      list = await installedNow(signal)
    } catch {
      return { unavailable: "The gateway's model server isn't answering." }
    }
    for (const id of route.upstream) {
      const found = list.find((m) => canonical(m.name) === canonical(id))
      if (found) return { provider: local(), model: found.name }
    }
    return { unavailable: `${route.name} isn't installed on this gateway yet.` }
  }

  return {
    resolve,
    async available(route, routes) {
      return 'provider' in (await resolve(route, routes).catch(() => ({ unavailable: '' })))
    },
    search: env.searchUrl ? createSearchClient(env.searchUrl) : null,
  }
}

export interface SearchResult {
  isError: boolean
  content: { type: string; text?: string }[]
}

export interface SearchClient {
  tools(signal?: AbortSignal): Promise<{ name: string; properties: string[] }[]>
  call(tool: string, args: Record<string, unknown>, signal: AbortSignal, timeoutMs: number): Promise<SearchResult>
}

export class SearchError extends Error {
  constructor(public kind: 'timeout' | 'cancelled' | 'unreachable' | 'protocol', message: string) {
    super(message)
  }
}

const MAX_SEARCH_BYTES = 512 * 1024

// Brave's server in stateless HTTP mode: every call is one POST, answered as JSON or as a short SSE stream.
export function createSearchClient(url: string): SearchClient {
  let cached: { at: number; tools: { name: string; properties: string[] }[] } | null = null
  let next = 1

  async function rpc(method: string, params: unknown, signal: AbortSignal | undefined, timeoutMs: number): Promise<unknown> {
    const id = next++
    const timer = AbortSignal.timeout(timeoutMs)
    const both = signal ? AbortSignal.any([signal, timer]) : timer
    let res: Response
    try {
      res = await fetch(url, {
        method: 'POST',
        headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream', 'mcp-protocol-version': PROTOCOL_VERSION },
        body: JSON.stringify({ jsonrpc: '2.0', id, method, params }),
        signal: both,
        redirect: 'error',
      })
    } catch {
      if (signal?.aborted) throw new SearchError('cancelled', 'Cancelled before the search finished.')
      if (timer.aborted) throw new SearchError('timeout', 'The search service took too long.')
      throw new SearchError('unreachable', "The gateway's search service isn't answering.")
    }
    let body = ''
    try {
      const reader = res.body?.getReader()
      const decoder = new TextDecoder()
      for (;;) {
        const part = await reader?.read()
        if (!part || part.done) break
        body += decoder.decode(part.value, { stream: true })
        if (body.length > MAX_SEARCH_BYTES) throw new SearchError('protocol', 'The search service answered with too much.')
        // An SSE answer can stay open after its one message; stop reading once the reply is in.
        if ((res.headers.get('content-type') ?? '').includes('text/event-stream') && body.includes(`"id":${id}`) && /\n\n$/.test(body)) break
      }
      await reader?.cancel().catch(() => {})
    } catch (error) {
      if (error instanceof SearchError) throw error
      if (signal?.aborted) throw new SearchError('cancelled', 'Cancelled before the search finished.')
      if (timer.aborted) throw new SearchError('timeout', 'The search service took too long.')
      throw new SearchError('unreachable', 'The connection to the search service dropped.')
    }
    if (!res.ok) throw new SearchError('protocol', `The search service answered with HTTP ${res.status}.`)
    const messages = (res.headers.get('content-type') ?? '').includes('text/event-stream')
      ? body
          .split('\n')
          .filter((line) => line.startsWith('data:'))
          .map((line) => line.slice(5).trim())
      : [body]
    for (const raw of messages) {
      let message: { id?: unknown; result?: unknown; error?: { message?: unknown } }
      try {
        message = JSON.parse(raw)
      } catch {
        continue
      }
      if (message.id !== id) continue
      if (message.error) throw new SearchError('protocol', 'The search service refused the call.')
      return message.result
    }
    throw new SearchError('protocol', "The search service's answer had no reply in it.")
  }

  return {
    async tools(signal) {
      if (cached && Date.now() - cached.at < 60_000) return cached.tools
      const result = (await rpc('tools/list', {}, signal, 10_000)) as { tools?: { name?: unknown; inputSchema?: { properties?: unknown } }[] }
      const tools = (Array.isArray(result?.tools) ? result.tools : []).flatMap((tool) =>
        typeof tool.name === 'string' ? [{ name: tool.name, properties: Object.keys(typeof tool.inputSchema?.properties === 'object' && tool.inputSchema.properties ? tool.inputSchema.properties : {}) }] : [],
      )
      cached = { at: Date.now(), tools }
      return tools
    },
    async call(tool, args, signal, timeoutMs) {
      const result = (await rpc('tools/call', { name: tool, arguments: args }, signal, timeoutMs)) as { isError?: unknown; content?: unknown }
      const content = Array.isArray(result?.content)
        ? result.content.flatMap((item: unknown) => {
            const c = item as { type?: unknown; text?: unknown }
            return c && c.type === 'text' && typeof c.text === 'string' ? [{ type: 'text', text: c.text }] : []
          })
        : []
      return { isError: result?.isError === true, content }
    },
  }
}
