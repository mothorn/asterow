// The Asterow gateway: the one HTTPS entry point (behind the tunnel) between invited Workbench clients and Aarav's Mac.
// Each request is checked in this order, and only a request that passes all of them reaches anything upstream:
// who is asking (device token), what they ask (strict schema, size), whether the alias exists and runs, quota and spending
// caps, then a concurrency slot. Replies stream back on the request's own connection; nothing about a conversation is kept.
import pkg from '../../package.json' with { type: 'json' }
import { ProviderError } from '../../src/types.ts'
import type { ChatRequest } from '../../src/types.ts'
import { costOf, estimateTokens, Gate, Ledger, refusal, type Refusal } from './limits.ts'
import { CHARS_PER_TOKEN, findRoute, routesSource, type Routes } from './routes.ts'
import { nextDay, openStore, type Device, type Store, type User } from './store.ts'
import { createUpstreams, SearchError, type Upstreams } from './upstream.ts'
import { isRefusal, parseChat, parseEnroll, parseSearch, SEARCH_ARGUMENTS } from './validate.ts'

export interface GatewayDeps {
  routes: { current(): Routes }
  store: Store
  upstreams: Upstreams
  log?: (line: Record<string, unknown>) => void
  // How often running streams are checked against revocations.
  revokeCheckMs?: number
  heartbeatMs?: number
  // Behind Cloudflare's tunnel the caller's address is in CF-Connecting-IP; nothing else can reach the gateway to forge it.
  trustCloudflare?: boolean
}

interface Caller {
  user: User
  device: Device
}

interface Running {
  userId: string
  deviceId: string
  abort(why: string): void
}

const enc = new TextEncoder()
const JSON_HEADERS = { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' }

const fail = (r: Refusal): Response =>
  Response.json({ error: { kind: r.kind, message: r.message, hint: r.hint } }, { status: r.status, headers: { ...JSON_HEADERS, ...(r.retryAfterS ? { 'retry-after': String(r.retryAfterS) } : {}) } })

// What a client may learn about an upstream failure: its kind and a fixed sentence. Upstream messages and bodies (which can
// quote a provider key, a URL or an internal address) are never passed on.
export function publicError(error: unknown): { kind: string; message: string; hint: string } {
  if (error instanceof ProviderError) {
    if (error.kind === 'overflow') return { kind: 'overflow', message: "The request didn't fit the model's context window.", hint: 'Start a new session, or run /compact.' }
    if (error.kind === 'transient') return { kind: 'transient', message: 'The model server broke off the reply.', hint: 'Try again in a moment.' }
    if (error.kind === 'unreachable') return { kind: 'unavailable', message: "The gateway's model server isn't answering.", hint: 'Try again later.' }
    if (error.kind === 'model-not-found') return { kind: 'unavailable', message: "That model isn't loaded on the gateway right now.", hint: 'Try again later, or pick another with /model.' }
    if (/memory/i.test(error.message)) return { kind: 'fatal', message: 'The model ran out of memory on the gateway.', hint: 'Start a new session to send less.' }
    return { kind: 'fatal', message: 'The model server refused the request.', hint: 'Try again, or tell whoever runs the gateway.' }
  }
  return { kind: 'fatal', message: 'The gateway hit an internal error.', hint: 'Try again, or tell whoever runs the gateway.' }
}

async function readJson(req: Request, maxBytes: number): Promise<unknown | Refusal> {
  if (!(req.headers.get('content-type') ?? '').toLowerCase().startsWith('application/json')) return refusal(415, 'bad-request', 'The gateway takes JSON only.')
  const declared = Number(req.headers.get('content-length') ?? 0)
  if (declared > maxBytes) return refusal(413, 'bad-request', `The request is larger than the gateway's ${Math.round(maxBytes / 1024)} KB limit.`, 'Start a new session, or run /compact.')
  let size = 0
  const parts: Uint8Array[] = []
  for await (const part of req.body ?? []) {
    size += part.byteLength
    if (size > maxBytes) return refusal(413, 'bad-request', `The request is larger than the gateway's ${Math.round(maxBytes / 1024)} KB limit.`, 'Start a new session, or run /compact.')
    parts.push(part)
  }
  try {
    return JSON.parse(Buffer.concat(parts).toString('utf8'))
  } catch {
    return refusal(400, 'bad-request', "The request isn't valid JSON.")
  }
}

// Brave's error text is replaced by one of three fixed lines Workbench already understands.
function searchFailure(texts: string[]): string {
  const all = texts.join(' ')
  if (/No web results found/i.test(all)) return 'No web results found'
  if (/\b429\b/.test(all)) return 'Error: 429 Too Many Requests'
  if (/\b(401|403)\b/.test(all)) return 'Error: 401 Unauthorized'
  return 'Error: the search failed on the gateway'
}

const MAX_RESULT_CHARS = 256 * 1024

export function createGateway(deps: GatewayDeps): { fetch(req: Request, server?: { timeout(req: Request, s: number): void; requestIP(req: Request): { address: string } | null }): Promise<Response>; close(): void; running(): number } {
  const { store, upstreams } = deps
  const log = deps.log ?? ((line) => console.log(JSON.stringify({ at: new Date().toISOString(), service: 'gateway', ...line })))
  const ledger = new Ledger(store)
  const limits = () => deps.routes.current().limits
  const chats = new Gate(() => limits().global.concurrentChats, () => limits().global.queue, () => limits().global.queueWaitMs)
  const searches = new Gate(() => limits().global.concurrentSearches, () => limits().global.queue, () => limits().global.queueWaitMs)
  const running = new Set<Running>()
  const failures = new Map<string, { count: number; since: number }>()

  const sweep = setInterval(() => {
    for (const entry of running) if (!store.isActive(entry.userId, entry.deviceId)) entry.abort('revoked')
  }, deps.revokeCheckMs ?? 5000)

  function caller(req: Request): Caller | null {
    const m = /^Bearer ([A-Za-z0-9_-]{1,100})$/.exec(req.headers.get('authorization') ?? '')
    return m ? store.verify(m[1]!) : null
  }

  const unauthorized = () => fail(refusal(401, 'unauthorized', "This device isn't signed in to the gateway, or its access was revoked.", 'Ask for a new invite, then run asterow login.'))

  // After a wait for a slot: a caller that left, or was revoked while it waited, gets nothing started upstream.
  function stillWanted(req: Request, who: Caller): Refusal | null {
    if (req.signal.aborted) return refusal(499, 'busy', 'Cancelled while waiting.')
    if (!store.isActive(who.user.id, who.device.id)) return refusal(401, 'unauthorized', "This device isn't signed in to the gateway, or its access was revoked.", 'Ask for a new invite, then run asterow login.')
    return null
  }

  // Holds a slot for a request that has passed every check; refuses at once when the queue is full.
  async function slot(gate: Gate, signal: AbortSignal): Promise<(() => void) | Refusal> {
    try {
      return await gate.acquire(signal)
    } catch (error) {
      const why = error instanceof Error ? error.message : ''
      if (why === 'aborted') return refusal(499, 'busy', 'Cancelled while waiting.')
      return refusal(503, 'busy', 'The gateway is busy with other requests.', 'Try again in a moment.', 5)
    }
  }

  async function enroll(req: Request, ip: string): Promise<Response> {
    const L = limits().enroll
    const now = Date.now()
    const tally = (key: string) => {
      const f = failures.get(key)
      return f && now - f.since < L.windowMs ? f : null
    }
    // Counted per caller address only: a shared bucket would let anyone lock every invitee out, and a 144-bit code can't be guessed.
    if ((tally(ip)?.count ?? 0) >= L.failuresPerWindow) return fail(refusal(429, 'quota', 'Too many failed sign-ins. Wait a few minutes before trying again.', '', Math.ceil(L.windowMs / 1000)))
    const body = await readJson(req, 4096)
    const parsed = isRefusal(body) ? body : parseEnroll(body)
    if (isRefusal(parsed)) return fail(parsed)
    const done = store.enroll(parsed.code, parsed.device)
    if (!done) {
      if (failures.size > 10_000) for (const [key, f] of failures) if (now - f.since >= L.windowMs) failures.delete(key)
      const f = tally(ip) ?? { count: 0, since: now }
      failures.set(ip, { count: f.count + 1, since: f.since })
      log({ event: 'enroll-refused' })
      return fail(refusal(401, 'unauthorized', 'That invite code is unknown, already used or expired.', 'Ask whoever runs the gateway for a new one.'))
    }
    log({ event: 'enroll', user: done.user.id, device: done.device.id })
    return Response.json({ token: done.token, user: { name: done.user.name }, device: { id: done.device.id, label: done.device.label } }, { headers: JSON_HEADERS })
  }

  async function models(): Promise<Response> {
    const routes = deps.routes.current()
    const list = await Promise.all(
      routes.models
        .filter((m) => m.enabled)
        .map(async (m) => ({
          alias: m.alias,
          name: m.name,
          own: m.own,
          aliases: m.aliases,
          contextTokens: m.contextTokens,
          maxOutputTokens: Math.min(m.maxOutputTokens, routes.limits.request.maxOutputTokens),
          capabilities: m.capabilities,
          available: await upstreams.available(m, routes),
        })),
    )
    return Response.json({ default: routes.defaultModel, models: list, search: routes.search.enabled && upstreams.search !== null }, { headers: JSON_HEADERS })
  }

  async function chat(req: Request, who: Caller): Promise<Response> {
    const routes = deps.routes.current()
    const L = routes.limits
    const raw = await readJson(req, L.request.maxBodyBytes)
    const body = isRefusal(raw) ? raw : parseChat(raw, L)
    if (isRefusal(body)) return fail(body)
    const route = findRoute(routes, body.model)
    if (!route || !route.enabled) {
      const names = routes.models.filter((m) => m.enabled).map((m) => m.alias)
      return fail(refusal(404, 'model-not-found', `This gateway has no model named ${body.model}.`, `It offers ${names.join(', ')}.`))
    }
    const maxTokens = Math.min(body.maxTokens, route.maxOutputTokens, L.request.maxOutputTokens)
    const promptChars = JSON.stringify(body.messages).length + JSON.stringify(body.tools).length
    if (promptChars / CHARS_PER_TOKEN > route.contextTokens) return fail(refusal(413, 'overflow', `The request is far larger than ${route.name}'s ${route.contextTokens}-token window.`, 'Start a new session, or run /compact.'))
    const promptEstimate = estimateTokens(promptChars)
    const want = { tokens: promptEstimate + maxTokens, usd: costOf(route, promptEstimate, maxTokens), searches: 0 }
    const refused = ledger.check(who.user.id, L, want)
    if (refused) {
      ledger.noteRefused(who.user.id)
      log({ event: 'chat-refused', user: who.user.id, model: route.alias, kind: refused.kind })
      return fail(refused)
    }
    // Checked and reserved in one synchronous step, so two requests can't both slip under a limit. The slot comes next, so a
    // full queue is refused before anything upstream (even Model Runner's model list) is asked.
    const reservation = ledger.reserve(who.user.id, want)
    const release = await slot(chats, req.signal)
    if (isRefusal(release)) {
      reservation.cancel()
      return fail(release)
    }
    const gone = stillWanted(req, who)
    if (gone) {
      release()
      reservation.cancel()
      return fail(gone)
    }
    const target = await upstreams.resolve(route, routes, req.signal)
    if ('unavailable' in target) {
      release()
      reservation.cancel()
      return fail(refusal(503, 'unavailable', target.unavailable, 'Try again later, or pick another model with /model.', 30))
    }

    const ctl = new AbortController()
    const onClientGone = () => ctl.abort('client')
    req.signal.addEventListener('abort', onClientGone, { once: true })
    const chatReq: ChatRequest = {
      model: target.model,
      messages: body.messages,
      tools: body.tools,
      think: body.think && route.capabilities.includes('thinking'),
      numCtx: route.contextTokens,
      numPredict: maxTokens,
      temperature: body.temperature,
      keepAlive: routes.keepAlive,
    }
    const began = Date.now()
    const entry: Running = { userId: who.user.id, deviceId: who.device.id, abort: (why) => ctl.abort(why) }
    running.add(entry)

    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        let open = true
        const write = (text: string) => {
          if (!open) return
          try {
            controller.enqueue(enc.encode(text))
          } catch {
            open = false
          }
        }
        const send = (event: unknown) => write(`data: ${JSON.stringify(event)}\n\n`)
        const beat = setInterval(() => write(': ping\n\n'), deps.heartbeatMs ?? 15_000)
        const deadline = setTimeout(() => ctl.abort('timeout'), L.request.maxDurationMs)
        void (async () => {
          let promptTokens: number | null = null
          let outputTokens: number | null = null
          let outChars = 0
          let outcome = 'done'
          try {
            for await (const event of target.provider.chat(chatReq, ctl.signal)) {
              if (event.type === 'text' || event.type === 'thinking') {
                outChars += event.delta.length
                send({ type: event.type, delta: event.delta })
              } else if (event.type === 'tool_call') {
                outChars += JSON.stringify(event.call).length
                send({ type: 'tool_call', call: { id: event.call.id, name: event.call.name, arguments: event.call.arguments } })
              } else {
                promptTokens = event.promptTokens
                outputTokens = event.outputTokens
                send({ type: 'done', reason: event.reason, promptTokens, outputTokens })
              }
            }
          } catch (error) {
            const why = ctl.signal.reason
            if (why === 'revoked') {
              outcome = 'revoked'
              send({ type: 'error', kind: 'revoked', message: 'Your access to this gateway was revoked.', hint: '' })
            } else if (why === 'timeout') {
              outcome = 'timeout'
              send({ type: 'error', kind: 'fatal', message: `The reply ran past the gateway's ${Math.round(L.request.maxDurationMs / 1000)}-second limit.`, hint: 'Ask for a smaller step.' })
            } else if (why === 'client') {
              outcome = 'cancelled'
            } else {
              outcome = 'error'
              const shown = publicError(error)
              send({ type: 'error', ...shown })
              log({ event: 'upstream-error', user: who.user.id, model: route.alias, kind: shown.kind })
            }
          } finally {
            clearInterval(beat)
            clearTimeout(deadline)
            running.delete(entry)
            release()
            req.signal.removeEventListener('abort', onClientGone)
            const pt = promptTokens ?? promptEstimate
            const ot = outputTokens ?? Math.ceil(outChars / 4)
            reservation.settle({ promptTokens: pt, outputTokens: ot, usd: costOf(route, pt, ot), searches: 0 })
            log({ event: 'chat', user: who.user.id, model: route.alias, outcome, promptTokens: pt, outputTokens: ot, ms: Date.now() - began })
            if (open) {
              open = false
              try {
                controller.close()
              } catch {}
            }
          }
        })()
      },
      cancel() {
        ctl.abort('client')
      },
    })
    return new Response(stream, { headers: { 'content-type': 'text/event-stream; charset=utf-8', 'cache-control': 'no-store', 'x-accel-buffering': 'no' } })
  }

  async function searchTools(): Promise<Response> {
    const routes = deps.routes.current()
    if (!routes.search.enabled || !upstreams.search) return fail(refusal(404, 'disabled', "Web search isn't turned on for this gateway."))
    try {
      const offered = await upstreams.search.tools()
      const tools = offered.filter((t) => routes.search.tools.includes(t.name)).map((t) => ({ name: t.name, inputSchema: { properties: Object.fromEntries(t.properties.filter((p) => SEARCH_ARGUMENTS[t.name]?.includes(p)).map((p) => [p, {}])) } }))
      return Response.json({ tools }, { headers: JSON_HEADERS })
    } catch {
      return fail(refusal(503, 'unavailable', "The gateway's search service isn't answering.", 'Try again later, or run without --web-search.', 30))
    }
  }

  async function search(req: Request, who: Caller): Promise<Response> {
    const routes = deps.routes.current()
    if (!routes.search.enabled || !upstreams.search) return fail(refusal(404, 'disabled', "Web search isn't turned on for this gateway."))
    const raw = await readJson(req, 16 * 1024)
    const body = isRefusal(raw) ? raw : parseSearch(raw, routes.search.tools)
    if (isRefusal(body)) return fail(body)
    const want = { tokens: 0, usd: routes.search.usdPerSearch, searches: 1 }
    const refused = ledger.check(who.user.id, routes.limits, want)
    if (refused) {
      ledger.noteRefused(who.user.id)
      log({ event: 'search-refused', user: who.user.id, kind: refused.kind })
      return fail(refused)
    }
    const reservation = ledger.reserve(who.user.id, want)
    const release = await slot(searches, req.signal)
    if (isRefusal(release)) {
      reservation.cancel()
      return fail(release)
    }
    const gone = stillWanted(req, who)
    if (gone) {
      release()
      reservation.cancel()
      return fail(gone)
    }
    const ctl = new AbortController()
    const onClientGone = () => ctl.abort('client')
    req.signal.addEventListener('abort', onClientGone, { once: true })
    const entry: Running = { userId: who.user.id, deviceId: who.device.id, abort: (why) => ctl.abort(why) }
    running.add(entry)
    const began = Date.now()
    let outcome = 'done'
    // Charged from the moment the call leaves, whatever comes back: a caller who hangs up has still spent Brave's search.
    const charged = routes.search.usdPerSearch
    try {
      const result = await upstreams.search.call(body.tool, body.arguments, ctl.signal, routes.limits.request.searchTimeoutMs)
      if (result.isError) {
        outcome = 'brave-error'
        return Response.json({ isError: true, content: [{ type: 'text', text: searchFailure(result.content.map((c) => c.text ?? '')) }] }, { headers: JSON_HEADERS })
      }
      let left = MAX_RESULT_CHARS
      const content = result.content.flatMap((c) => {
        const t = (c.text ?? '').slice(0, Math.max(0, left))
        left -= t.length
        return t ? [{ type: 'text', text: t }] : []
      })
      return Response.json({ isError: false, content }, { headers: JSON_HEADERS })
    } catch (error) {
      if (ctl.signal.reason === 'revoked') return (outcome = 'revoked'), unauthorized()
      if (error instanceof SearchError && error.kind === 'cancelled') return (outcome = 'cancelled'), fail(refusal(499, 'busy', 'Cancelled.'))
      if (error instanceof SearchError && error.kind === 'timeout') return (outcome = 'timeout'), fail(refusal(504, 'unavailable', "Brave Search didn't answer in time.", 'Answer from what you have, or try again later.'))
      outcome = 'error'
      return fail(refusal(503, 'unavailable', "The gateway's search service isn't answering.", 'Try again later.', 30))
    } finally {
      running.delete(entry)
      release()
      req.signal.removeEventListener('abort', onClientGone)
      reservation.settle({ promptTokens: 0, outputTokens: 0, usd: charged, searches: 1 })
      log({ event: 'search', user: who.user.id, tool: body.tool, outcome, ms: Date.now() - began })
    }
  }

  return {
    running: () => running.size,
    close: () => clearInterval(sweep),
    async fetch(req, server) {
      const url = new URL(req.url)
      const path = url.pathname
      try {
        if (path === '/v1/health' && req.method === 'GET') return Response.json({ ok: true, service: 'asterow-gateway', version: pkg.version }, { headers: JSON_HEADERS })
        if (path === '/v1/enroll' && req.method === 'POST') {
          const ip = (deps.trustCloudflare ? req.headers.get('cf-connecting-ip') : null) ?? server?.requestIP(req)?.address ?? 'unknown'
          return await enroll(req, ip)
        }
        const known = ['/v1/me', '/v1/logout', '/v1/models', '/v1/chat', '/v1/search', '/v1/search/tools']
        if (!known.includes(path)) return fail(refusal(404, 'bad-request', 'Not found.'))
        const who = caller(req)
        if (!who) return unauthorized()
        if (path === '/v1/me' && req.method === 'GET') {
          return Response.json({ user: { name: who.user.name }, device: { id: who.device.id, label: who.device.label }, usage: store.usage(who.user.id), limits: limits().perUser, resetsAt: nextDay() }, { headers: JSON_HEADERS })
        }
        if (path === '/v1/logout' && req.method === 'POST') {
          store.revokeDevice(who.device.id)
          log({ event: 'logout', user: who.user.id, device: who.device.id })
          return Response.json({ ok: true }, { headers: JSON_HEADERS })
        }
        if (path === '/v1/models' && req.method === 'GET') return await models()
        if (path === '/v1/search/tools' && req.method === 'GET') return await searchTools()
        if (path === '/v1/chat' && req.method === 'POST') {
          server?.timeout(req, 120)
          return await chat(req, who)
        }
        if (path === '/v1/search' && req.method === 'POST') {
          server?.timeout(req, 120)
          return await search(req, who)
        }
        return fail(refusal(405, 'bad-request', 'Method not allowed.'))
      } catch (error) {
        log({ event: 'internal-error', path, error: error instanceof Error ? error.name : 'unknown' })
        return fail(refusal(500, 'unavailable', 'The gateway hit an internal error.', 'Try again, or tell whoever runs the gateway.'))
      }
    },
  }
}

if (import.meta.main) {
  const env = process.env
  const log = (line: Record<string, unknown>) => console.log(JSON.stringify({ at: new Date().toISOString(), service: 'gateway', ...line }))
  const routes = routesSource(env.GATEWAY_ROUTES || '/config/routes.json', { onError: (message) => log({ event: 'routes-error', message }) })
  const store = openStore(env.GATEWAY_DB || '/data/gateway.sqlite')
  const upstreams = createUpstreams({ modelRunnerUrl: env.MODEL_RUNNER_URL || 'http://egress:12434', searchUrl: env.SEARCH_URL || null }, () => {
    const r = routes.current().limits.request
    return { firstByteTimeoutMs: r.firstByteTimeoutMs, idleTimeoutMs: r.idleTimeoutMs }
  })
  const gateway = createGateway({ routes, store, upstreams, log, trustCloudflare: env.GATEWAY_TRUST_CLOUDFLARE === '1' })
  const server = Bun.serve({ port: Number(env.GATEWAY_PORT || 8080), hostname: env.GATEWAY_HOST || '0.0.0.0', idleTimeout: 30, maxRequestBodySize: 32 * 1024 * 1024, fetch: (req, srv) => gateway.fetch(req, srv) })
  log({ event: 'listening', port: server.port, version: pkg.version })
  const stop = () => {
    gateway.close()
    void server.stop()
    store.close()
    process.exit(0)
  }
  process.on('SIGTERM', stop)
  process.on('SIGINT', stop)
}
