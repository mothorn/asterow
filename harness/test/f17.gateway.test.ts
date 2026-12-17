// F17: Workbench through Aarav's gateway, driven through the real bin/asterow against a gateway on a loopback port with fake
// upstreams behind it (harness/gateway/test/fakes.ts). Every client home uses the file credential store, so no test touches
// the real Keychain; the Keychain store is tested on a throwaway keychain file.
import { afterEach, expect, test } from 'bun:test'
import { existsSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { credentialStore, keychainScript } from '../src/gateway/credentials.ts'
import { checkGateway } from '../src/gateway/http.ts'
import { createGatewayProvider } from '../src/provider/gateway.ts'
import { openGatewaySearch } from '../src/web/brave.ts'
import { defaultConfig } from '../src/config.ts'
import { fakeModelRunner, startGateway, type TestGateway } from '../gateway/test/fakes.ts'

const BIN = resolve(import.meta.dir, '..', 'bin', 'asterow')
const made: string[] = []
const stops: (() => void)[] = []
afterEach(() => {
  for (const stop of stops.splice(0)) stop()
  for (const dir of made.splice(0)) rmSync(dir, { recursive: true, force: true })
}, 60_000)

function folder(name: string): string {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), `asterow-f17-${name}-`)))
  made.push(dir)
  return dir
}

function gateway(opts: Parameters<typeof startGateway>[0] = {}): TestGateway {
  const gw = startGateway(opts)
  stops.push(() => gw.stop())
  made.push(gw.dir)
  return gw
}

// A recording proxy in front of the gateway: every request the client sends and every byte it gets back.
function recorder(target: string) {
  const seen: { path: string; headers: Record<string, string>; body: string; response: string }[] = []
  const server = Bun.serve({
    port: 0,
    hostname: '127.0.0.1',
    idleTimeout: 60,
    async fetch(req) {
      const url = new URL(req.url)
      const body = req.method === 'POST' ? await req.text() : ''
      const entry = { path: url.pathname, headers: Object.fromEntries(req.headers), body, response: '' }
      seen.push(entry)
      const res = await fetch(`${target}${url.pathname}`, { method: req.method, headers: req.headers, body: body || undefined, signal: req.signal }).catch(() => null)
      if (!res) return new Response(null, { status: 499 })
      const [mine, theirs] = res.body!.tee()
      void new Response(mine).text().then((text) => (entry.response = text), () => {})
      return new Response(theirs, { status: res.status, headers: res.headers })
    },
  })
  stops.push(() => server.stop(true))
  return { url: `http://127.0.0.1:${server.port}`, seen }
}

interface Client {
  home: string
  repo: string
  env: Record<string, string>
}

function client(gatewayUrl: string, sentinel: string, extra: Record<string, string> = {}): Client {
  const home = folder('home')
  const repo = folder('repo')
  writeFileSync(join(repo, 'note.txt'), 'NOTE-CONTENT-4411\n')
  writeFileSync(join(home, 'config.json'), JSON.stringify({ retryBaseMs: 50 }))
  return { home, repo, env: { PATH: process.env.PATH ?? '', HOME: process.env.HOME ?? '', NO_COLOR: '1', ASTEROW_HOME: home, ASTEROW_GATEWAY: gatewayUrl, ASTEROW_CREDENTIAL_STORE: 'file', MODEL_RUNNER_HOST: sentinel, ...extra } }
}

async function run(c: Client, args: string[], stdin?: string): Promise<{ code: number; stdout: string; stderr: string }> {
  const child = Bun.spawn([process.execPath, BIN, ...args], { cwd: c.repo, env: c.env, stdin: stdin === undefined ? 'ignore' : 'pipe', stdout: 'pipe', stderr: 'pipe' })
  if (stdin !== undefined && child.stdin) {
    child.stdin.write(stdin)
    await child.stdin.end()
  }
  const [stdout, stderr, code] = await Promise.all([new Response(child.stdout).text(), new Response(child.stderr).text(), child.exited])
  return { code, stdout, stderr }
}

const tokenOf = (c: Client, gatewayUrl: string): string => JSON.parse(readFileSync(join(c.home, 'credentials.json'), 'utf8'))[gatewayUrl]

function sessionText(c: Client): string {
  const root = join(c.home, 'sessions')
  if (!existsSync(root)) return ''
  const out: string[] = []
  const walk = (dir: string) => {
    for (const name of readdirSync(dir)) {
      const path = join(dir, name)
      if (statSync(path).isDirectory()) walk(path)
      else out.push(readFileSync(path, 'utf8'))
    }
  }
  walk(root)
  return out.join('\n')
}

async function signedIn(gw: TestGateway, name: string, gatewayUrl = gw.url, sentinel = 'http://127.0.0.1:9'): Promise<Client> {
  const c = client(gatewayUrl, sentinel)
  const login = await run(c, ['login', '--device', 'Test Mac'], `${gw.invite(name)}\n`)
  expect(login.code).toBe(0)
  return c
}

test('ISC-232: login stores the device token owner-only and never prints it; logout revokes it on the gateway and removes it', async () => {
  const gw = gateway()
  const c = client(gw.url, 'http://127.0.0.1:9')
  const login = await run(c, ['login', '--device', 'Test Mac'], `${gw.invite('Ana')}\n`)
  expect(login.code).toBe(0)
  expect(login.stdout).toContain('as Ana')
  const token = tokenOf(c, gw.url)
  expect(token).toMatch(/^aw1_/)
  expect(statSync(join(c.home, 'credentials.json')).mode & 0o777).toBe(0o600)
  expect(login.stdout + login.stderr).not.toContain(token)
  const turn = await run(c, ['-p', '--json', 'say hi MARK-json'])
  expect(turn.code).toBe(0)
  expect(turn.stdout + turn.stderr).not.toContain(token)
  expect(sessionText(c)).not.toContain(token)
  expect((await fetch(`${gw.url}/v1/me`, { headers: { authorization: `Bearer ${token}` } })).status).toBe(200)
  const logout = await run(c, ['logout'])
  expect(logout.code).toBe(0)
  expect(logout.stdout).toContain('revoked')
  expect(readFileSync(join(c.home, 'credentials.json'), 'utf8')).not.toContain(token)
  expect((await fetch(`${gw.url}/v1/me`, { headers: { authorization: `Bearer ${token}` } })).status).toBe(401)
  const bad = await run(c, ['login'], 'awi_wrongcode\n')
  expect(bad.code).toBe(1)
  expect(bad.stderr).toContain('unknown, already used or expired')
}, 60_000)

test('ISC-232: the Keychain store keeps the token out of every argument list and round-trips through a throwaway keychain', async () => {
  const dir = folder('keychain')
  const keychain = join(dir, 'test.keychain-db')
  expect(Bun.spawnSync(['/usr/bin/security', 'create-keychain', '-p', 'test-only', keychain]).exitCode).toBe(0)
  const token = `aw1_${'Q'.repeat(43)}`
  const argvs: string[][] = []
  const spawn = Bun.spawn
  ;(Bun as { spawn: typeof Bun.spawn }).spawn = ((cmd: string[], opts: never) => (argvs.push(cmd), spawn(cmd, opts))) as typeof Bun.spawn
  try {
    const store = credentialStore({ gateway: 'https://gw.example', home: dir }, { ASTEROW_CREDENTIAL_STORE: 'keychain', ASTEROW_KEYCHAIN: keychain })
    expect(store.kind).toBe('keychain')
    expect(await store.get()).toBeNull()
    await store.set(token)
    expect(await store.get()).toBe(token)
    expect(await store.remove()).toBe(true)
    expect(await store.get()).toBeNull()
  } finally {
    ;(Bun as { spawn: typeof Bun.spawn }).spawn = spawn
    Bun.spawnSync(['/usr/bin/security', 'delete-keychain', keychain])
  }
  expect(argvs.length).toBeGreaterThan(3)
  expect(argvs.flat().join(' ')).not.toContain(token)
  expect(keychainScript('a b', token, null)).toContain(token)
  expect(() => keychainScript('a', 'not-a-token', null)).toThrow()
  // A locked keychain (exit 51 here; a real one would show an unlock dialog) is an error, never a quiet switch to local mode.
  ;(Bun as { spawn: typeof Bun.spawn }).spawn = ((cmd: string[], opts: never) => spawn(cmd.includes('find-generic-password') ? ['sh', '-c', 'exit 51'] : cmd, opts)) as typeof Bun.spawn
  try {
    const locked = credentialStore({ gateway: 'https://gw.example', home: dir }, { ASTEROW_CREDENTIAL_STORE: 'keychain' })
    await expect(locked.get()).rejects.toThrow("couldn't be read from the macOS Keychain")
  } finally {
    ;(Bun as { spawn: typeof Bun.spawn }).spawn = spawn
  }
  expect(() => checkGateway('http://gw.example')).toThrow()
  expect(checkGateway('http://127.0.0.1:8787/')).toBe('http://127.0.0.1:8787')
}, 60_000)

test('ISC-233: a signed-in client sends everything to the gateway and never calls Model Runner itself, even when the gateway is down', async () => {
  const gw = gateway()
  const sentinel = fakeModelRunner()
  stops.push(() => sentinel.stop())
  const c = await signedIn(gw, 'Ana', gw.url, sentinel.url)
  const ok = await run(c, ['-p', 'answer MARK-gw'])
  expect(ok.code).toBe(0)
  expect(ok.stdout).toContain('Reply for MARK-gw')
  expect(gw.runner.state.chats).toBe(1)
  const down = { ...c, env: { ...c.env, ASTEROW_GATEWAY: 'http://127.0.0.1:9' } }
  writeFileSync(join(c.home, 'credentials.json'), JSON.stringify({ 'http://127.0.0.1:9': tokenOf(c, gw.url) }), { mode: 0o600 })
  const offline = await run(down, ['-p', 'answer MARK-down'])
  expect(offline.code).toBe(1)
  expect(offline.stderr).toContain("Can't reach the Asterow gateway")
  expect(offline.stderr).toContain('never falls back')
  expect(sentinel.state.chats + sentinel.state.lists).toBe(0)
  const local = await run(c, ['-p', '--local', '--model', 'hf.co/unsloth/Qwen3.5-9B-GGUF:Q4_K_M', 'answer MARK-local'])
  expect(local.code).toBe(0)
  expect(sentinel.state.chats).toBe(1)
  const unsigned = client(gw.url, sentinel.url)
  writeFileSync(join(unsigned.home, 'config.json'), JSON.stringify({ provider: 'gateway' }))
  const refused = await run(unsigned, ['-p', 'answer'])
  expect(refused.code).toBe(1)
  expect(refused.stderr).toContain('asterow login')
  expect(sentinel.state.chats).toBe(1)
}, 60_000)

test('ISC-234: the client sends only an alias, messages, tool schemas and generation options, and an unlisted alias names the listed ones', async () => {
  const gw = gateway()
  const rec = recorder(gw.url)
  const c = await signedIn(gw, 'Ana', rec.url)
  expect((await run(c, ['-p', 'answer MARK-shape'])).code).toBe(0)
  const chats = rec.seen.filter((s) => s.path === '/v1/chat')
  expect(chats.length).toBe(1)
  const body = JSON.parse(chats[0]!.body)
  expect(Object.keys(body).sort()).toEqual(['maxTokens', 'messages', 'model', 'temperature', 'think', 'tools'])
  expect(body.model).toBe('stand-in')
  const allowed = ['accept', 'accept-encoding', 'authorization', 'connection', 'content-length', 'content-type', 'host', 'user-agent']
  for (const s of rec.seen) expect(Object.keys(s.headers).filter((h) => !allowed.includes(h))).toEqual([])
  expect(chats[0]!.headers.authorization).toMatch(/^Bearer aw1_/)
  const wrong = await run(c, ['-p', '--model', 'gpt-9', 'answer'])
  expect(wrong.code).toBe(1)
  expect(wrong.stderr).toContain('no model named gpt-9')
  expect(wrong.stderr).toContain('stand-in, cloud')
}, 60_000)

test('ISC-235: replies stream through the gateway and tool calls run on the client; quota is final, busy is retried', async () => {
  const gw = gateway({ edit: (r) => Object.assign((r.limits as any).global, { concurrentChats: 1, queue: 0 }) })
  const rec = recorder(gw.url)
  const c = await signedIn(gw, 'Ana', rec.url)
  const tool = await run(c, ['-p', '--json', 'CALL-READ MARK-tool'])
  expect(tool.code).toBe(0)
  const events = tool.stdout.trim().split('\n').map((line) => JSON.parse(line))
  expect(events.filter((e) => e.type === 'text').length).toBeGreaterThan(1)
  expect(events.some((e) => e.type === 'step' && e.phase === 'end' && e.call.name === 'read' && e.ok)).toBe(true)
  expect(JSON.stringify(gw.runner.state.bodies[1])).toContain('NOTE-CONTENT-4411')
  const other = await signedIn(gw, 'Ben', gw.url)
  const holder = run(other, ['-p', 'SLOW MARK-hold'])
  await Bun.sleep(400)
  const before = rec.seen.filter((s) => s.path === '/v1/chat').length
  const busy = run(c, ['-p', 'answer MARK-busy'])
  await Bun.sleep(150)
  gw.setRoutes((r) => Object.assign((r.limits as any).global, { concurrentChats: 2 }))
  const done = await busy
  expect(done.code).toBe(0)
  expect(done.stderr).toContain('busy')
  expect(rec.seen.filter((s) => s.path === '/v1/chat').length - before).toBeGreaterThan(1)
  gw.setRoutes((r) => Object.assign((r.limits as any).perUser, { requestsPerDay: 0 }))
  const beforeQuota = rec.seen.filter((s) => s.path === '/v1/chat').length
  const quota = await run(c, ['-p', 'answer MARK-quota'])
  expect(quota.code).toBe(1)
  expect(quota.stderr).toContain("today's 0 requests")
  expect(rec.seen.filter((s) => s.path === '/v1/chat').length - beforeQuota).toBe(1)
  const child = Bun.spawn([process.execPath, BIN, '-p', 'SLOW MARK-cancel'], { cwd: c.repo, env: c.env, stdout: 'pipe', stderr: 'pipe' })
  gw.setRoutes((r) => Object.assign((r.limits as any).perUser, { requestsPerDay: 100 }))
  await Bun.sleep(1200)
  child.kill('SIGINT')
  const exit = await child.exited
  if (exit !== 130) console.log('CHILD', await new Response(child.stderr).text())
  expect(exit).toBe(130)
  await Bun.sleep(400)
  expect(gw.runner.state.aborted).toBeGreaterThanOrEqual(1)
  ;(await holder) && undefined
}, 60_000)

test('ISC-236: web search through the gateway keeps the approval card and turn-only excerpts and needs no Brave key or Node on the client', async () => {
  const gw = gateway()
  const c = await signedIn(gw, 'Ana')
  const bunOnly = folder('path')
  const linked = join(bunOnly, 'bun')
  Bun.spawnSync(['ln', '-s', process.execPath, linked])
  const env = { ...c.env, PATH: `${bunOnly}:/usr/bin:/bin`, BRAVE_API_KEY: '' }
  expect(Bun.which('node', { PATH: env.PATH })).toBeNull()
  const turn = await run({ ...c, env }, ['-p', '--web-search', '--mode', 'auto', 'CALL-SEARCH MARK-web'])
  expect(turn.code).toBe(0)
  expect(gw.brave.state.calls.length).toBe(1)
  expect(gw.brave.state.calls[0]!.arguments.query).toBe('topic MARK-web')
  const saved = sessionText(c)
  expect(saved).toContain('https://example.com/topic-MARK-web')
  expect(saved).not.toContain('SNIPPET for topic MARK-web')
  expect(JSON.stringify(gw.runner.state.bodies[1])).toContain('SNIPPET for topic MARK-web')
  const asked = await run({ ...c, env }, ['-p', '--web-search', 'CALL-SEARCH MARK-ask'])
  expect(asked.stderr + asked.stdout).toContain('This web search sends')
  expect(gw.brave.state.calls.length).toBe(1)
  const provider = createGatewayProvider({ gateway: gw.url, token: tokenOf(c, gw.url), firstByteTimeoutMs: 5000, idleTimeoutMs: 5000 })
  const web = await openGatewaySearch(defaultConfig(), provider)
  const plan = await web.tools[0]!.plan({ query: 'cards' }, {} as never)
  expect(plan.permission?.preview).toContain(`through the Asterow gateway at ${new URL(gw.url).host}`)
}, 60_000)

test('ISC-239: two signed-in clients run at the same time and each gets only its own reply, search results and usage', async () => {
  const gw = gateway()
  const ana = await signedIn(gw, 'Ana')
  const ben = await signedIn(gw, 'Ben')
  const [a, b] = await Promise.all([run(ana, ['-p', 'MID MARK-ana']), run(ben, ['-p', 'MID MARK-ben'])])
  expect(a.stdout).toContain('Reply for MARK-ana')
  expect(a.stdout + a.stderr).not.toContain('MARK-ben')
  expect(b.stdout).toContain('Reply for MARK-ben')
  expect(b.stdout + b.stderr).not.toContain('MARK-ana')
  const [sa, sb] = await Promise.all([run(ana, ['-p', '--web-search', '--mode', 'auto', 'CALL-SEARCH MARK-anaweb']), run(ben, ['-p', '--web-search', '--mode', 'auto', 'CALL-SEARCH MARK-benweb'])])
  expect([sa.code, sb.code]).toEqual([0, 0])
  expect(sessionText(ana)).toContain('topic-MARK-anaweb')
  expect(sessionText(ana)).not.toContain('benweb')
  expect(sessionText(ben)).toContain('topic-MARK-benweb')
  expect(sessionText(ben)).not.toContain('anaweb')
  const usage = Object.fromEntries(gw.store.users().map((u) => [u.name, u.today]))
  expect([usage.Ana!.requests, usage.Ana!.searches, usage.Ben!.requests, usage.Ben!.searches]).toEqual([4, 1, 4, 1])
}, 60_000)

test('ISC-241: no request the client sends and no answer it gets carries a provider key', async () => {
  const gw = gateway()
  const rec = recorder(gw.url)
  const c = await signedIn(gw, 'Ana', rec.url)
  await run(c, ['-p', '--model', 'cloud', 'answer MARK-cloud'])
  await run(c, ['-p', '--model', 'cloud', 'FAIL MARK-fail'])
  await run(c, ['-p', '--web-search', '--mode', 'auto', 'CALL-SEARCH RATE MARK-rate'])
  await run(c, ['doctor'])
  await Bun.sleep(200)
  const key = readFileSync(join(gw.dir, 'provider_api_key'), 'utf8').trim()
  const everything = JSON.stringify(rec.seen)
  expect(rec.seen.length).toBeGreaterThan(6)
  expect(everything).not.toContain(key)
  expect(everything).not.toContain('Incorrect API key')
  expect(everything).not.toContain('BSADUMMY')
  expect(sessionText(c)).not.toContain(key)
}, 60_000)

test('ISC-246: doctor in gateway mode shows the gateway, the user, usage against limits and the models, never the token', async () => {
  const gw = gateway()
  const c = await signedIn(gw, 'Ana')
  const doc = await run(c, ['doctor'])
  expect(doc.stdout).toContain(`ok  Gateway   ${gw.url} answers`)
  expect(doc.stdout).toContain('ok  Account   signed in as Ana on Test Mac')
  expect(doc.stdout).toContain('of 100 requests')
  expect(doc.stdout).toContain('ok  Model     stand-in (Qwen3.5 9B)')
  expect(doc.stdout).toContain('--  code      Asterow Code: not available right now')
  expect(doc.stdout).toContain('brave_llm_context')
  expect(doc.stdout + doc.stderr).not.toContain(tokenOf(c, gw.url))
  expect(doc.code).toBe(0)
  const unsigned = client(gw.url, 'http://127.0.0.1:9')
  writeFileSync(join(unsigned.home, 'config.json'), JSON.stringify({ provider: 'gateway' }))
  const none = await run(unsigned, ['doctor'])
  expect(none.code).toBe(1)
  expect(none.stdout).toContain("no  Account   this device isn't signed in")
  expect(dirname(BIN)).toBeTruthy()
}, 60_000)
