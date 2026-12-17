// Stand-ins for everything upstream of the gateway, each on a loopback port and each counting what reached it, so a test can
// prove a refused request reached nothing: Docker Model Runner, an OpenAI-compatible provider, and Brave's MCP server in its
// stateless HTTP mode. None of them touches the network.
import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createGateway } from '../src/server.ts'
import { parseRoutes, routesSource, type Routes } from '../src/routes.ts'
import { openStore, type Store } from '../src/store.ts'
import { createUpstreams } from '../src/upstream.ts'

export const STAND_IN = 'huggingface.co/unsloth/qwen3.5-9b-gguf:Q4_K_M'
export const PROVIDER_KEY = 'sk-proj-DUMMYPROVIDERKEY0000000000000000000000'
export const BRAVE_LEAK = 'BSADUMMYBRAVEKEY000000000000000'

const sse = (events: unknown[]) => events.map((e) => `data: ${JSON.stringify(e)}\n\n`).join('')
const lastUser = (body: { messages?: { role: string; content: string }[] }) => [...(body.messages ?? [])].reverse().find((m) => m.role === 'user')?.content ?? ''

// The reply a fake model gives: it echoes the MARK-<word> it was sent, in pieces, or calls a tool when asked to.
function reply(body: Record<string, unknown>, signal: AbortSignal, counters: { aborted: number }): Response {
  const text = lastUser(body as never)
  const last = (body.messages as { role: string }[] | undefined)?.at(-1)
  const mark = /MARK-[A-Za-z0-9]+/.exec(text)?.[0] ?? 'MARK-none'
  const slow = text.includes('SLOW')
  const mid = text.includes('MID')
  const pieces = slow ? 400 : mid ? 30 : 6
  const enc = new TextEncoder()
  let counted = false
  const gone = () => {
    if (!counted) counters.aborted++
    counted = true
  }
  const stream = new ReadableStream<Uint8Array>({
    async start(controller) {
      const chunk = (content: string) => controller.enqueue(enc.encode(sse([{ choices: [{ delta: { content } }] }])))
      try {
        const call = (name: string, args: unknown) =>
          controller.enqueue(enc.encode(sse([{ choices: [{ delta: { tool_calls: [{ index: 0, id: 'call_1', function: { name, arguments: JSON.stringify(args) } }] }, finish_reason: 'tool_calls' }] }])))
        if (text.includes('CALL-READ') && last?.role === 'user') call('read', { file_path: 'note.txt' })
        else if (text.includes('CALL-SEARCH') && last?.role === 'user') call('brave_llm_context', { query: `topic ${mark}` })
        else {
          for (let i = 0; i < pieces; i++) {
            if (signal.aborted) {
              gone()
              controller.close()
              return
            }
            chunk(i === 0 ? `Reply for ${mark}` : ` ${mark}.${i}`)
            await Bun.sleep(slow ? 100 : mid ? 30 : 15)
          }
          controller.enqueue(enc.encode(sse([{ choices: [{ delta: {}, finish_reason: 'stop' }] }])))
        }
        controller.enqueue(enc.encode(sse([{ choices: [], usage: { prompt_tokens: 100, completion_tokens: 20 } }]) + 'data: [DONE]\n\n'))
        controller.close()
      } catch {
        gone()
      }
    },
  })
  return new Response(stream, { headers: { 'content-type': 'text/event-stream' } })
}

export function fakeModelRunner(installed: string[] = [STAND_IN]) {
  const state = { chats: 0, configures: [] as Record<string, unknown>[], bodies: [] as Record<string, unknown>[], aborted: 0, lists: 0 }
  const server = Bun.serve({
    port: 0,
    hostname: '127.0.0.1',
    idleTimeout: 60,
    async fetch(req) {
      const path = new URL(req.url).pathname
      if (path === '/models') {
        state.lists++
        return Response.json([{ id: 'sha256:x', tags: installed, config: { size: '5.28GiB', parameters: '9B', format: 'gguf', gguf: { 'tokenizer.chat_template': 'tools enable_thinking' } } }])
      }
      if (path === '/engines/_configure' && req.method === 'GET') return Response.json(state.configures.map((c) => ({ Model: c.model, Config: c })))
      if (path === '/engines/_configure') {
        state.configures.push((await req.json()) as Record<string, unknown>)
        return Response.json({})
      }
      if (path === '/engines/v1/chat/completions') {
        state.chats++
        const body = (await req.json()) as Record<string, unknown>
        state.bodies.push(body)
        return reply(body, req.signal, state)
      }
      return new Response('not found', { status: 404 })
    },
  })
  return { url: `http://127.0.0.1:${server.port}`, state, stop: () => server.stop(true) }
}

// An OpenAI-compatible provider that answers only with the right key, and that echoes a wrong one back in its error body,
// as real providers partly do, so a test can prove the gateway never passes an upstream error body on.
export function fakeProvider(key = PROVIDER_KEY) {
  const state = { chats: 0, auth: [] as string[], bodies: [] as Record<string, unknown>[] }
  const server = Bun.serve({
    port: 0,
    hostname: '127.0.0.1',
    async fetch(req) {
      const path = new URL(req.url).pathname
      if (path !== '/v1/chat/completions') return new Response('not found', { status: 404 })
      state.chats++
      const auth = req.headers.get('authorization') ?? ''
      state.auth.push(auth)
      const body = (await req.json()) as Record<string, unknown>
      state.bodies.push(body)
      if (auth !== `Bearer ${key}` || lastUser(body as never).includes('FAIL')) return Response.json({ error: { message: `Incorrect API key provided: ${auth.slice(7)} (key ${key})` } }, { status: 401 })
      return reply(body, req.signal, { aborted: 0 })
    },
  })
  return { url: `http://127.0.0.1:${server.port}/v1`, state, stop: () => server.stop(true) }
}

// Brave's MCP server in stateless HTTP mode, answering each call as a short SSE stream like the real one.
export function fakeBrave() {
  const state = { calls: [] as { name: string; arguments: Record<string, unknown> }[], lists: 0 }
  const tools = [
    { name: 'brave_web_search', inputSchema: { type: 'object', properties: { query: {}, count: {}, freshness: {}, text_decorations: {} } } },
    { name: 'brave_llm_context', inputSchema: { type: 'object', properties: { query: {}, freshness: {}, maximum_number_of_urls: {}, maximum_number_of_tokens: {}, context_threshold_mode: {} } } },
    { name: 'brave_image_search', inputSchema: { type: 'object', properties: { query: {} } } },
  ]
  const server = Bun.serve({
    port: 0,
    hostname: '127.0.0.1',
    async fetch(req) {
      if (new URL(req.url).pathname !== '/mcp') return new Response('not found', { status: 404 })
      const msg = (await req.json()) as { id: number; method: string; params?: { name: string; arguments: Record<string, unknown> } }
      let result: unknown
      if (msg.method === 'tools/list') {
        state.lists++
        result = { tools }
      } else if (msg.method === 'tools/call') {
        const { name, arguments: args } = msg.params!
        state.calls.push({ name, arguments: args })
        const query = String(args.query)
        const slug = query.replace(/[^A-Za-z0-9]+/g, '-')
        if (query.includes('SLOWSEARCH')) await Bun.sleep(1500)
        if (query.includes('RATE')) result = { isError: true, content: [{ type: 'text', text: `Error: 429 Too Many Requests\n{"key":"${BRAVE_LEAK}"}` }] }
        else if (name === 'brave_llm_context') {
          result = { isError: false, content: [{ type: 'text', text: JSON.stringify({ grounding: { generic: [{ url: `https://example.com/${slug}`, title: `Result for ${query}`, snippets: [`SNIPPET for ${query}`] }] }, sources: {} }) }] }
        } else result = { isError: false, content: [{ type: 'text', text: JSON.stringify({ url: `https://example.com/${slug}`, title: `Result for ${query}`, description: `SNIPPET for ${query}` }) }] }
      } else result = {}
      return new Response(`event: message\ndata: ${JSON.stringify({ jsonrpc: '2.0', id: msg.id, result })}\n\n`, { headers: { 'content-type': 'text/event-stream' } })
    },
  })
  return { url: `http://127.0.0.1:${server.port}/mcp`, state, stop: () => server.stop(true) }
}

export function baseRoutes(provider?: { url: string; keyFile: string }): Record<string, unknown> {
  return {
    defaultModel: 'stand-in',
    keepAlive: '30m',
    models: {
      'stand-in': { name: 'Qwen3.5 9B', route: 'local', upstream: [STAND_IN], contextTokens: 16384, maxOutputTokens: 4096, capabilities: ['tools', 'thinking'] },
      code: { name: 'Asterow Code', own: true, aliases: ['coda', 'trace'], route: 'local', upstream: ['asterow-code:35b-a3b-bf16'], contextTokens: 16384, maxOutputTokens: 4096, capabilities: ['tools'] },
      off: { name: 'Off model', route: 'local', upstream: [STAND_IN], contextTokens: 16384, maxOutputTokens: 4096, capabilities: ['tools'], enabled: false },
      ...(provider ? { cloud: { name: 'Cloud', route: 'provider', provider: 'test', upstream: ['cloud-model-1'], contextTokens: 32768, maxOutputTokens: 4096, capabilities: ['tools'], usdPerMillionInput: 1, usdPerMillionOutput: 2 } } : {}),
    },
    providers: provider ? { test: { baseUrl: provider.url, keyFile: provider.keyFile, enabled: true } } : {},
    search: { enabled: true, usdPerSearch: 0.005 },
    limits: {
      perUser: { requestsPerDay: 100, tokensPerDay: 1_000_000, searchesPerDay: 20, usdPerDay: 1, concurrent: 1 },
      global: { usdPerDay: 2, usdPerMonth: 10, concurrentChats: 4, concurrentSearches: 4, queue: 4, queueWaitMs: 2000 },
      request: { maxBodyBytes: 262144, maxMessages: 200, maxTools: 32, maxOutputTokens: 4096, firstByteTimeoutMs: 10000, idleTimeoutMs: 10000, maxDurationMs: 60000, searchTimeoutMs: 5000 },
      enroll: { failuresPerWindow: 5, windowMs: 60000 },
    },
  }
}

export interface TestGateway {
  url: string
  dir: string
  store: Store
  routesPath: string
  logs: Record<string, unknown>[]
  runner: ReturnType<typeof fakeModelRunner>
  brave: ReturnType<typeof fakeBrave>
  provider: ReturnType<typeof fakeProvider>
  setRoutes(edit: (routes: Record<string, unknown>) => void): Routes
  invite(name: string): string
  stop(): void
}

// A whole gateway on a loopback port with fresh fakes behind it and its own database, routes file and log.
export function startGateway(opts: { edit?: (routes: Record<string, unknown>) => void; revokeCheckMs?: number; trustCloudflare?: boolean } = {}): TestGateway {
  const dir = mkdtempSync(join(tmpdir(), 'asterow-gw-'))
  const runner = fakeModelRunner()
  const brave = fakeBrave()
  const provider = fakeProvider()
  const keyFile = join(dir, 'provider_api_key')
  writeFileSync(keyFile, `${PROVIDER_KEY}\n`, { mode: 0o600 })
  const routesPath = join(dir, 'routes.json')
  let current = baseRoutes({ url: provider.url, keyFile })
  opts.edit?.(current)
  writeFileSync(routesPath, JSON.stringify(current))
  const routes = routesSource(routesPath, { checkMs: 0 })
  const store = openStore(join(dir, 'gateway.sqlite'))
  const upstreams = createUpstreams({ modelRunnerUrl: runner.url, searchUrl: brave.url }, () => ({ firstByteTimeoutMs: 10_000, idleTimeoutMs: 10_000 }), 0)
  const logs: Record<string, unknown>[] = []
  const gateway = createGateway({ routes, store, upstreams, log: (line) => logs.push(line), revokeCheckMs: opts.revokeCheckMs ?? 200, heartbeatMs: 1000, trustCloudflare: opts.trustCloudflare })
  const server = Bun.serve({ port: 0, hostname: '127.0.0.1', idleTimeout: 30, fetch: (req, srv) => gateway.fetch(req, srv) })
  return {
    url: `http://127.0.0.1:${server.port}`,
    dir,
    store,
    routesPath,
    logs,
    runner,
    brave,
    provider,
    setRoutes(edit) {
      const next = structuredClone(current)
      edit(next)
      const parsed = parseRoutes(next)
      current = next
      writeFileSync(routesPath, JSON.stringify(next))
      return parsed
    },
    invite: (name) => store.createInvite(name, 3_600_000).code,
    stop() {
      gateway.close()
      server.stop(true)
      runner.stop()
      brave.stop()
      provider.stop()
      store.close()
    },
  }
}

export async function enroll(url: string, code: string): Promise<string> {
  const res = await fetch(`${url}/v1/enroll`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ code, device: 'test' }) })
  const body = (await res.json()) as { token: string }
  return body.token
}

export function chatBody(text: string, extra: Record<string, unknown> = {}): Record<string, unknown> {
  return { model: 'stand-in', messages: [{ role: 'system', content: 'You are a test.' }, { role: 'user', content: text }], tools: [], maxTokens: 256, temperature: 0.2, think: false, ...extra }
}

export async function post(url: string, path: string, token: string | null, body: unknown): Promise<Response> {
  return fetch(`${url}${path}`, { method: 'POST', headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}) }, body: JSON.stringify(body) })
}

// Reads a chat stream to its end and returns the text it carried and any error event.
export async function readChat(res: Response): Promise<{ text: string; error: { kind: string; message: string } | null; done: boolean; raw: string }> {
  const raw = await res.text()
  let text = ''
  let error: { kind: string; message: string } | null = null
  let done = false
  for (const line of raw.split('\n')) {
    if (!line.startsWith('data:')) continue
    const event = JSON.parse(line.slice(5))
    if (event.type === 'text') text += event.delta
    if (event.type === 'error') error = event
    if (event.type === 'done') done = true
  }
  return { text, error, done, raw }
}
