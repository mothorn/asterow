import { afterEach, expect, test } from 'bun:test'
import { readFileSync, writeFileSync } from 'node:fs'
import { connect } from 'node:net'
import { join } from 'node:path'
import { admin } from '../src/admin.ts'
import { startEgress } from '../src/egress.ts'
import { CHARS_PER_TOKEN, parseRoutes } from '../src/routes.ts'
import { BRAVE_LEAK, chatBody, enroll, post, PROVIDER_KEY, readChat, startGateway, type TestGateway } from './fakes.ts'

let gw: TestGateway | null = null
afterEach(() => {
  gw?.stop()
  gw = null
}, 60_000)

const upstreamCalls = (g: TestGateway) => g.runner.state.chats + g.provider.state.chats + g.brave.state.calls.length

test('ISC-237: requests without a valid device token get 401 and reach nothing upstream', async () => {
  gw = startGateway()
  for (const token of [null, 'aw1_' + 'x'.repeat(43), 'not-a-token', 'Bearer']) {
    expect((await post(gw.url, '/v1/chat', token, chatBody('hi MARK-a'))).status).toBe(401)
    expect((await post(gw.url, '/v1/search', token, { tool: 'brave_web_search', arguments: { query: 'x' } })).status).toBe(401)
  }
  expect((await fetch(`${gw.url}/v1/models`)).status).toBe(401)
  expect((await fetch(`${gw.url}/v1/me`, { headers: { authorization: 'Basic abc' } })).status).toBe(401)
  expect(upstreamCalls(gw)).toBe(0)
}, 60_000)

test('ISC-237: unknown fields, upstream URLs, headers, model IDs, unlisted tools and oversized requests are refused before any upstream call', async () => {
  gw = startGateway()
  const token = await enroll(gw.url, gw.invite('Ana'))
  const refused = [
    chatBody('hi', { baseUrl: 'https://evil.example/v1' }),
    chatBody('hi', { headers: { authorization: 'Bearer x' } }),
    chatBody('hi', { upstream: 'gpt-anything' }),
    chatBody('hi', { model: 'huggingface.co/unsloth/qwen3.5-9b-gguf:Q4_K_M' }),
    chatBody('hi', { model: 'https://evil.example' }),
    chatBody('hi', { stream_options: { include_usage: false } }),
    { ...chatBody('hi'), messages: [{ role: 'user', content: 'hi', name: 'x' }] },
    { ...chatBody('hi'), messages: [{ role: 'root', content: 'hi' }] },
    { ...chatBody('hi'), tools: [{ name: 'x', description: 'd', parameters: { type: 'object', properties: { u: { type: 'string', description: 'd', format: 'uri' } }, required: [] } }] },
    chatBody('x'.repeat(300_000)),
    { ...chatBody('hi'), messages: Array.from({ length: 201 }, () => ({ role: 'user', content: 'hi' })) },
  ]
  const statuses = []
  for (const body of refused) statuses.push((await post(gw.url, '/v1/chat', token, body)).status)
  expect(statuses).toEqual([400, 400, 400, 400, 400, 400, 400, 400, 400, 413, 413])
  const searches = [
    { tool: 'brave_image_search', arguments: { query: 'cats' } },
    { tool: 'brave_web_search', arguments: { query: 'cats', url: 'https://evil.example' } },
    { tool: 'brave_web_search', arguments: { query: 'cats', count: 50 } },
    { tool: 'brave_web_search', arguments: { query: '' } },
    { tool: 'brave_web_search', arguments: { query: 'w '.repeat(51) } },
    { tool: 'brave_web_search', arguments: { query: `leak ${PROVIDER_KEY}` } },
    { tool: 'brave_llm_context', arguments: { query: 'cats', freshness: 'yesterday' } },
  ]
  for (const body of searches) expect((await post(gw.url, '/v1/search', token, body)).status).toBe(400)
  const plain = await fetch(`${gw.url}/v1/chat`, { method: 'POST', headers: { authorization: `Bearer ${token}`, 'content-type': 'text/plain' }, body: 'hi' })
  expect(plain.status).toBe(415)
  expect(upstreamCalls(gw)).toBe(0)
  expect(gw.runner.state.configures.length).toBe(0)
}, 60_000)

test('ISC-238: daily request, token and search quotas refuse with 429 before any upstream call', async () => {
  gw = startGateway({ edit: (r) => Object.assign((r.limits as any).perUser, { requestsPerDay: 2, searchesPerDay: 1 }) })
  const token = await enroll(gw.url, gw.invite('Ana'))
  for (const n of [1, 2]) expect((await readChat(await post(gw.url, '/v1/chat', token, chatBody(`MARK-q${n}`)))).done).toBe(true)
  const third = await post(gw.url, '/v1/chat', token, chatBody('MARK-q3'))
  expect(third.status).toBe(429)
  expect(((await third.json()) as any).error.kind).toBe('quota')
  expect(gw.runner.state.chats).toBe(2)
  gw.setRoutes((r) => Object.assign((r.limits as any).perUser, { requestsPerDay: 100, tokensPerDay: 500 }))
  const big = await post(gw.url, '/v1/chat', token, chatBody('MARK-big'))
  expect(big.status).toBe(429)
  expect(gw.runner.state.chats).toBe(2)
  expect((await post(gw.url, '/v1/search', token, { tool: 'brave_web_search', arguments: { query: 'one' } })).status).toBe(200)
  expect((await post(gw.url, '/v1/search', token, { tool: 'brave_web_search', arguments: { query: 'two' } })).status).toBe(429)
  expect(gw.brave.state.calls.length).toBe(1)
  expect(gw.store.usage(gw.store.users()[0]!.id).refused).toBe(3)
}, 60_000)

test('ISC-249: with requestsPerDay and tokensPerDay null, as the example ships, model use has no daily cap while searches stay capped', async () => {
  const example = JSON.parse(readFileSync(join(import.meta.dir, '..', 'config', 'routes.example.json'), 'utf8'))
  expect(parseRoutes(example).limits.perUser).toMatchObject({ requestsPerDay: null, tokensPerDay: null })
  gw = startGateway({ edit: (r) => Object.assign((r.limits as any).perUser, { requestsPerDay: null, tokensPerDay: null, searchesPerDay: 1 }) })
  const token = await enroll(gw.url, gw.invite('Ana'))
  for (const n of [1, 2, 3, 4, 5]) expect((await readChat(await post(gw.url, '/v1/chat', token, chatBody(`MARK-u${n}`)))).done).toBe(true)
  expect(gw.runner.state.chats).toBe(5)
  expect((await post(gw.url, '/v1/search', token, { tool: 'brave_web_search', arguments: { query: 'one' } })).status).toBe(200)
  expect((await post(gw.url, '/v1/search', token, { tool: 'brave_web_search', arguments: { query: 'two' } })).status).toBe(429)
  expect(() => parseRoutes({ ...example, limits: { ...example.limits, perUser: { ...example.limits.perUser, searchesPerDay: null } } })).toThrow()
}, 60_000)

test('ISC-238: spending caps, per-user concurrency and a full queue refuse before any upstream call', async () => {
  gw = startGateway({ edit: (r) => Object.assign((r.limits as any).global, { concurrentChats: 1, queue: 0 }) })
  const ana = await enroll(gw.url, gw.invite('Ana'))
  const ben = await enroll(gw.url, gw.invite('Ben'))
  const slow = post(gw.url, '/v1/chat', ana, chatBody('SLOW MARK-slow'))
  await Bun.sleep(150)
  const again = await post(gw.url, '/v1/chat', ana, chatBody('MARK-again'))
  expect(again.status).toBe(429)
  const other = await post(gw.url, '/v1/chat', ben, chatBody('MARK-other'))
  expect(other.status).toBe(503)
  expect(other.headers.get('retry-after')).toBe('5')
  expect(gw.runner.state.chats).toBe(1)
  ;(await slow).body?.cancel()
  await Bun.sleep(200)
  gw.setRoutes((r) => Object.assign((r.limits as any).global, { usdPerDay: 0.000001, concurrentChats: 4, queue: 4 }))
  const paid = await post(gw.url, '/v1/chat', ben, chatBody('MARK-paid', { model: 'cloud' }))
  expect(paid.status).toBe(429)
  expect(((await paid.json()) as any).error.message).toContain('spending limit')
  expect(gw.provider.state.chats).toBe(0)
  const search = await post(gw.url, '/v1/search', ben, { tool: 'brave_web_search', arguments: { query: 'priced' } })
  expect(search.status).toBe(429)
  expect(gw.brave.state.calls.length).toBe(0)
}, 60_000)

test('ISC-238: a queued request waits for a slot and then runs', async () => {
  gw = startGateway({ edit: (r) => Object.assign((r.limits as any).global, { concurrentChats: 1, queue: 2, queueWaitMs: 5000 }) })
  const ana = await enroll(gw.url, gw.invite('Ana'))
  const ben = await enroll(gw.url, gw.invite('Ben'))
  const first = post(gw.url, '/v1/chat', ana, chatBody('MARK-first'))
  await Bun.sleep(20)
  const second = post(gw.url, '/v1/chat', ben, chatBody('MARK-second'))
  const [a, b] = await Promise.all([first.then(readChat), second.then(readChat)])
  expect(a.text).toContain('MARK-first')
  expect(b.text).toContain('MARK-second')
}, 60_000)

test('ISC-238: editing the routes file changes models and limits without a restart', async () => {
  gw = startGateway()
  const token = await enroll(gw.url, gw.invite('Ana'))
  const list = async () => ((await (await fetch(`${gw!.url}/v1/models`, { headers: { authorization: `Bearer ${token}` } })).json()) as any).models.map((m: any) => m.alias)
  expect(await list()).toEqual(['stand-in', 'code', 'cloud'])
  gw.setRoutes((r) => {
    ;(r.models as any)['stand-in'].enabled = false
    ;(r.models as any).off.enabled = true
  })
  expect(await list()).toEqual(['code', 'off', 'cloud'])
  expect((await post(gw.url, '/v1/chat', token, chatBody('MARK-x'))).status).toBe(404)
  expect((await readChat(await post(gw.url, '/v1/chat', token, chatBody('MARK-x', { model: 'off' })))).text).toContain('MARK-x')
  writeFileSync(gw.routesPath, '{ broken')
  expect(await list()).toEqual(['code', 'off', 'cloud'])
}, 60_000)

test('ISC-238: routes files with unknown keys, plain-http providers or impossible limits are rejected', () => {
  const base = JSON.parse(readFileSync(join(import.meta.dir, '..', 'config', 'routes.example.json'), 'utf8'))
  expect(() => parseRoutes(base)).not.toThrow()
  const bad = [
    (r: any) => (r.extra = 1),
    (r: any) => (r.providers.example.baseUrl = 'http://provider.example/v1'),
    (r: any) => (r.providers.example.baseUrl = 'https://user:pw@127.0.0.1/v1'),
    (r: any) => (r.models['qwen3.5-9b'].maxOutputTokens = 20000),
    (r: any) => (r.models.code.upstream = []),
    (r: any) => (r.models.chat.aliases = ['coda']),
    (r: any) => (r.search.tools = ['brave_image_search']),
    (r: any) => (r.limits.perUser.concurrent = 0),
  ]
  for (const change of bad) {
    const copy = structuredClone(base)
    change(copy)
    expect(() => parseRoutes(copy)).toThrow()
  }
}, 60_000)

test('ISC-250: the body limit carries every route window, Code at 1,048,576 tokens included, and a limit too small for one is refused', () => {
  const example = JSON.parse(readFileSync(join(import.meta.dir, '..', 'config', 'routes.example.json'), 'utf8'))
  const routes = parseRoutes(example)
  expect(Object.fromEntries(routes.models.filter((m) => m.own).map((m) => [m.alias, m.contextTokens]))).toEqual({ code: 1_048_576, chat: 131_072, studywick: 262_144 })
  for (const m of routes.models) expect(routes.limits.request.maxBodyBytes).toBeGreaterThanOrEqual(m.contextTokens * CHARS_PER_TOKEN)
  const small = structuredClone(example)
  small.limits.request.maxBodyBytes = 1_048_576
  expect(() => parseRoutes(small)).toThrow("too small for models.code's 1048576-token window")
})

test('ISC-239: two users stream at the same time and each gets only their own reply, search results and usage', async () => {
  gw = startGateway()
  const ana = await enroll(gw.url, gw.invite('Ana'))
  const ben = await enroll(gw.url, gw.invite('Ben'))
  const [a, b] = await Promise.all([post(gw.url, '/v1/chat', ana, chatBody('MARK-ana')).then(readChat), post(gw.url, '/v1/chat', ben, chatBody('MARK-ben')).then(readChat)])
  expect(a.text).toContain('MARK-ana')
  expect(a.raw).not.toContain('MARK-ben')
  expect(b.text).toContain('MARK-ben')
  expect(b.raw).not.toContain('MARK-ana')
  const [sa, sb] = await Promise.all([
    post(gw.url, '/v1/search', ana, { tool: 'brave_llm_context', arguments: { query: 'ana topic' } }).then((r) => r.text()),
    post(gw.url, '/v1/search', ben, { tool: 'brave_web_search', arguments: { query: 'ben topic' } }).then((r) => r.text()),
  ])
  expect(sa).toContain('ana topic')
  expect(sa).not.toContain('ben topic')
  expect(sb).toContain('ben topic')
  expect(sb).not.toContain('ana topic')
  const [ua, ub] = gw.store.users().map((u) => u.today)
  expect([ua!.requests, ua!.searches, ub!.requests, ub!.searches]).toEqual([2, 1, 2, 1])
}, 60_000)

test('ISC-240: revoking one user ends their running stream and refuses their next request while the other carries on', async () => {
  gw = startGateway({ revokeCheckMs: 200 })
  const ana = await enroll(gw.url, gw.invite('Ana'))
  const ben = await enroll(gw.url, gw.invite('Ben'))
  const aStream = post(gw.url, '/v1/chat', ana, chatBody('SLOW MARK-ana'))
  const bStream = post(gw.url, '/v1/chat', ben, chatBody('SLOW MARK-ben'))
  await Bun.sleep(300)
  const lines: string[] = []
  const began = Date.now()
  expect(admin(['revoke', 'Ana'], join(gw.dir, 'gateway.sqlite'), (l) => lines.push(l))).toBe(0)
  const a = await readChat(await aStream)
  expect(Date.now() - began).toBeLessThan(10_000)
  expect(a.error?.kind).toBe('revoked')
  expect((await post(gw.url, '/v1/chat', ana, chatBody('MARK-after'))).status).toBe(401)
  const reader = (await bStream).body!.getReader()
  let seen = ''
  for (let i = 0; i < 4; i++) seen += new TextDecoder().decode((await reader.read()).value)
  expect(seen).toContain('MARK-ben')
  expect(seen).not.toContain('revoked')
  await reader.cancel()
  await Bun.sleep(300)
  expect((await post(gw.url, '/v1/search', ben, { tool: 'brave_web_search', arguments: { query: 'still here' } })).status).toBe(200)
}, 60_000)

test('ISC-241: provider keys never appear in responses, errors or logs, and upstream error bodies are never relayed', async () => {
  gw = startGateway()
  const token = await enroll(gw.url, gw.invite('Ana'))
  const ok = await readChat(await post(gw.url, '/v1/chat', token, chatBody('MARK-cloud', { model: 'cloud' })))
  expect(ok.text).toContain('MARK-cloud')
  expect(gw.provider.state.auth[0]).toBe(`Bearer ${PROVIDER_KEY}`)
  const failed = await readChat(await post(gw.url, '/v1/chat', token, chatBody('FAIL MARK-x', { model: 'cloud' })))
  expect(failed.error?.kind).toBe('fatal')
  expect(failed.raw).not.toContain(PROVIDER_KEY)
  expect(failed.raw).not.toContain('Incorrect API key')
  const rate = await post(gw.url, '/v1/search', token, { tool: 'brave_web_search', arguments: { query: 'RATE limited' } })
  const rateText = await rate.text()
  expect(rateText).toContain('429')
  expect(rateText).not.toContain(BRAVE_LEAK)
  const everything = JSON.stringify(gw.logs) + ok.raw + failed.raw
  expect(everything).not.toContain(PROVIDER_KEY)
  expect(everything).not.toContain(token)
  expect(JSON.stringify(gw.logs)).not.toContain('MARK-cloud')
}, 60_000)

test('ISC-242: aliases route to Model Runner with the server context and keep-alive, or to an enabled provider; disabled or uninstalled ones are refused', async () => {
  gw = startGateway()
  const token = await enroll(gw.url, gw.invite('Ana'))
  await readChat(await post(gw.url, '/v1/chat', token, chatBody('MARK-local', { maxTokens: 99999, think: true })))
  expect(gw.runner.state.configures[0]).toEqual({ model: 'huggingface.co/unsloth/qwen3.5-9b-gguf:Q4_K_M', 'context-size': 16384, keep_alive: '30m' })
  const sent = gw.runner.state.bodies[0]!
  expect(sent.model).toBe('huggingface.co/unsloth/qwen3.5-9b-gguf:Q4_K_M')
  expect(sent.max_tokens).toBe(4096)
  expect(sent.chat_template_kwargs).toEqual({ enable_thinking: true })
  await readChat(await post(gw.url, '/v1/chat', token, chatBody('MARK-cloud', { model: 'cloud' })))
  expect(gw.provider.state.bodies[0]!.model).toBe('cloud-model-1')
  expect(gw.provider.state.bodies[0]!.chat_template_kwargs).toBeUndefined()
  const missing = await post(gw.url, '/v1/chat', token, chatBody('MARK-x', { model: 'trace' }))
  expect(missing.status).toBe(503)
  expect(((await missing.json()) as any).error.message).toContain("isn't installed")
  expect((await post(gw.url, '/v1/chat', token, chatBody('MARK-x', { model: 'off' }))).status).toBe(404)
  gw.setRoutes((r) => ((r.providers as any).test.enabled = false))
  expect((await post(gw.url, '/v1/chat', token, chatBody('MARK-x', { model: 'cloud' }))).status).toBe(503)
  const tools = (await (await fetch(`${gw.url}/v1/search/tools`, { headers: { authorization: `Bearer ${token}` } })).json()) as any
  expect(tools.tools.map((t: any) => t.name).sort()).toEqual(['brave_llm_context', 'brave_web_search'])
  expect((await post(gw.url, '/v1/search', token, { tool: 'brave_llm_context', arguments: { query: 'routed' } })).status).toBe(200)
  expect(gw.brave.state.calls).toEqual([{ name: 'brave_llm_context', arguments: { query: 'routed' } }])
}, 60_000)

test('ISC-243: invites are single-use and expire, secrets are stored only as hashes, and failed sign-ins are rate limited', async () => {
  gw = startGateway()
  const code = gw.invite('Ana')
  const token = await enroll(gw.url, code)
  expect(token).toMatch(/^aw1_[A-Za-z0-9_-]{43}$/)
  expect((await post(gw.url, '/v1/enroll', null, { code })).status).toBe(401)
  const expired = gw.store.createInvite('Ben', 1).code
  await Bun.sleep(20)
  expect((await post(gw.url, '/v1/enroll', null, { code: expired })).status).toBe(401)
  gw.store.close()
  const bytes = readFileSync(join(gw.dir, 'gateway.sqlite')).toString('latin1') + readFileSync(join(gw.dir, 'gateway.sqlite-wal')).toString('latin1')
  expect(bytes).not.toContain(token)
  expect(bytes).not.toContain(code)
  gw.stop()
  gw = startGateway()
  const statuses = []
  for (let i = 0; i < 7; i++) statuses.push((await post(gw.url, '/v1/enroll', null, { code: `awi_guess${i}` })).status)
  expect(statuses).toEqual([401, 401, 401, 401, 401, 429, 429])
  expect((await post(gw.url, '/v1/enroll', null, { code: gw.invite('Cy') })).status).toBe(429)
}, 60_000)

test('ISC-235: cancelling a stream cancels the upstream request and frees the slot', async () => {
  gw = startGateway({ edit: (r) => Object.assign((r.limits as any).global, { concurrentChats: 1, queue: 0 }) })
  const token = await enroll(gw.url, gw.invite('Ana'))
  const res = await post(gw.url, '/v1/chat', token, chatBody('SLOW MARK-cancel'))
  const reader = res.body!.getReader()
  await reader.read()
  await reader.cancel()
  await Bun.sleep(400)
  expect(gw.runner.state.aborted).toBe(1)
  expect((await readChat(await post(gw.url, '/v1/chat', token, chatBody('MARK-next')))).text).toContain('MARK-next')
}, 60_000)

test('ISC-244: the egress proxy tunnels only allowlisted host:port pairs', async () => {
  const lines: Record<string, unknown>[] = []
  const target = Bun.serve({ port: 0, hostname: '127.0.0.1', fetch: () => new Response('ok') })
  const egress = startEgress({ allow: [`127.0.0.1:${target.port}`.replace('127.0.0.1', 'localhost')], forwards: [{ listen: 0, host: '127.0.0.1', port: target.port! }], port: 0, log: (l) => lines.push(l) })
  await Bun.sleep(50)
  const port = (egress.servers[0]!.address() as { port: number }).port
  const ask = (target: string) =>
    new Promise<string>((done) => {
      let got = ''
      const socket = connect(port, '127.0.0.1', () => socket.write(`CONNECT ${target} HTTP/1.1\r\nHost: ${target}\r\n\r\n`))
      socket.on('data', (d) => (got += d.toString()))
      setTimeout(() => (socket.destroy(), done(got)), 150)
    })
  expect(await ask(`localhost:${target.port}`)).toContain('200 Connection Established')
  expect(await ask('api.openai.com:443')).toContain('403')
  expect(await ask(`127.0.0.1:${target.port}`)).toContain('403')
  expect(lines.map((l) => l.event)).toEqual(['allowed', 'refused', 'refused'])
  await egress.close()
  target.stop(true)
}, 60_000)

test('ISC-238: a full queue is refused before anything upstream is asked, even Model Runner\'s model list', async () => {
  gw = startGateway({ edit: (r) => Object.assign((r.limits as any).global, { concurrentChats: 1, queue: 0 }) })
  const ana = await enroll(gw.url, gw.invite('Ana'))
  const ben = await enroll(gw.url, gw.invite('Ben'))
  const slow = post(gw.url, '/v1/chat', ana, chatBody('SLOW MARK-slow'))
  await Bun.sleep(200)
  const lists = gw.runner.state.lists
  const refused = await post(gw.url, '/v1/chat', ben, chatBody('MARK-busy'))
  expect(refused.status).toBe(503)
  expect(gw.runner.state.lists).toBe(lists)
  expect(gw.runner.state.chats).toBe(1)
  ;(await slow).body?.cancel()
}, 60_000)

test('ISC-238: a search whose caller hangs up after it left is still charged', async () => {
  gw = startGateway()
  const token = await enroll(gw.url, gw.invite('Ana'))
  const ctl = new AbortController()
  const pending = fetch(`${gw.url}/v1/search`, { method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` }, body: JSON.stringify({ tool: 'brave_web_search', arguments: { query: 'SLOWSEARCH hang up' } }), signal: ctl.signal }).catch(() => null)
  await Bun.sleep(300)
  ctl.abort()
  await pending
  await Bun.sleep(1800)
  const usage = gw.store.users()[0]!.today
  expect(gw.brave.state.calls.length).toBe(1)
  expect([usage.searches, usage.usd]).toEqual([1, 0.005])
}, 60_000)

test('ISC-238: a request far over the alias window is refused as overflow before any upstream call', async () => {
  gw = startGateway({ edit: (r) => Object.assign((r.models as any)['stand-in'], { contextTokens: 2048, maxOutputTokens: 1024 }) })
  const token = await enroll(gw.url, gw.invite('Ana'))
  const res = await post(gw.url, '/v1/chat', token, chatBody('x'.repeat(12_000)))
  expect(res.status).toBe(413)
  expect(((await res.json()) as any).error.kind).toBe('overflow')
  expect(upstreamCalls(gw)).toBe(0)
}, 60_000)

test('ISC-240: a user revoked while queued never reaches upstream', async () => {
  gw = startGateway({ edit: (r) => Object.assign((r.limits as any).global, { concurrentChats: 1, queue: 2, queueWaitMs: 10_000 }) })
  const ana = await enroll(gw.url, gw.invite('Ana'))
  const ben = await enroll(gw.url, gw.invite('Ben'))
  const holder = await post(gw.url, '/v1/chat', ben, chatBody('SLOW MARK-hold'))
  const reader = holder.body!.getReader()
  await reader.read()
  const queued = post(gw.url, '/v1/chat', ana, chatBody('MARK-queued'))
  await Bun.sleep(200)
  gw.store.revokeUser('Ana')
  await reader.cancel()
  const res = await queued
  expect(res.status).toBe(401)
  expect(gw.runner.state.chats).toBe(1)
}, 60_000)

test('ISC-243: failed sign-ins lock out only the address that made them', async () => {
  gw = startGateway({ trustCloudflare: true })
  const from = (ip: string, code: string) => fetch(`${gw!.url}/v1/enroll`, { method: 'POST', headers: { 'content-type': 'application/json', 'cf-connecting-ip': ip }, body: JSON.stringify({ code }) })
  const statuses = []
  for (let i = 0; i < 6; i++) statuses.push((await from('203.0.113.7', `awi_guess${i}`)).status)
  expect(statuses).toEqual([401, 401, 401, 401, 401, 429])
  // 28 more failures from 7 other addresses, 4 each: past what any shared bucket would allow, under each address's own limit.
  for (let i = 0; i < 28; i++) await from(`198.51.100.${i % 7}`, 'awi_wrong')
  expect((await from('192.0.2.44', gw.invite('Ana'))).status).toBe(200)
}, 60_000)
