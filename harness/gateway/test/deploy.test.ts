import { afterEach, expect, test } from 'bun:test'
import { cpSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'

const harness = resolve(import.meta.dir, '..', '..')
const docker = Bun.which('docker', { PATH: `${process.env.HOME}/.docker/bin:${process.env.PATH}` })
const made: string[] = []
afterEach(() => {
  for (const dir of made.splice(0)) rmSync(dir, { recursive: true, force: true })
})

interface Service {
  read_only?: boolean
  cap_drop?: string[]
  cap_add?: string[]
  security_opt?: string[]
  user?: string
  privileged?: boolean
  mem_limit?: string
  pids_limit?: number
  cpus?: number
  networks?: Record<string, unknown>
  volumes?: { type: string; source: string; target: string; read_only?: boolean }[]
  secrets?: { source: string }[]
  ports?: { host_ip?: string; published?: string }[]
  network_mode?: string
  pid?: string
}

test.skipIf(!docker)('ISC-244: compose.yaml keeps every service non-root, read-only, capped and on internal networks, with secrets only where used', () => {
  const run = Bun.spawnSync([docker!, 'compose', '-f', 'compose.yaml', '-f', 'compose.dev.yaml', '--profile', 'tunnel', 'config', '--format', 'json'], { cwd: join(harness, 'gateway'), stdout: 'pipe', stderr: 'pipe' })
  expect(run.exitCode).toBe(0)
  const config = JSON.parse(run.stdout.toString()) as { services: Record<string, Service>; networks: Record<string, { internal?: boolean }> }
  const s = config.services
  expect(Object.keys(s).sort()).toEqual(['egress', 'gateway', 'ingress', 'modelrelay', 'search', 'tunnel'])
  for (const [name, svc] of Object.entries(s)) {
    expect([name, svc.read_only]).toEqual([name, true])
    expect(svc.cap_drop).toEqual(['ALL'])
    expect(svc.cap_add ?? []).toEqual([])
    expect(svc.security_opt).toContain('no-new-privileges:true')
    expect(svc.user && !/^(0|root)(:|$)/.test(svc.user)).toBe(true)
    expect(svc.privileged ?? false).toBe(false)
    expect(Number(svc.mem_limit)).toBeGreaterThan(0)
    expect(svc.pids_limit).toBeGreaterThan(0)
    expect(svc.cpus).toBeGreaterThan(0)
    expect(svc.network_mode).toBeUndefined()
    expect(svc.pid).toBeUndefined()
    for (const v of svc.volumes ?? []) {
      expect(v.source).not.toContain('docker.sock')
      if (v.type === 'bind') {
        expect(v.read_only).toBe(true)
        expect(v.source).toMatch(/gateway\/config\/(routes\.json|cloudflared\.yml)$/)
      } else expect([v.type, v.source]).toEqual(['volume', 'gateway-data'])
    }
  }
  expect(config.networks.edge!.internal).toBe(true)
  expect(config.networks.backend!.internal).toBe(true)
  expect(config.networks.models!.internal).toBe(true)
  const nets = (name: string) => Object.keys(s[name]!.networks ?? {}).sort()
  expect(nets('gateway')).toEqual(['backend', 'edge', 'models'])
  expect(nets('search')).toEqual(['backend'])
  expect(nets('egress')).toEqual(['backend', 'egress-out'])
  expect(nets('modelrelay')).toEqual(['models', 'relay-out'])
  expect(nets('tunnel')).toEqual(['edge', 'tunnel-out'])
  expect(nets('ingress')).toEqual(['devpublish', 'edge'])
  // Who can reach the Model Runner relay: only services sharing a network with modelrelay, and that is the gateway alone.
  const reach = Object.keys(s).filter((name) => name !== 'modelrelay' && nets(name).some((n) => nets('modelrelay').includes(n)))
  expect(reach).toEqual(['gateway'])
  for (const name of ['gateway', 'search', 'egress', 'modelrelay', 'tunnel']) expect(s[name]!.ports ?? []).toEqual([])
  expect(s.ingress!.ports!.map((p) => `${p.host_ip}:${p.published}`)).toEqual(['127.0.0.1:8787'])
  const secrets = Object.fromEntries(Object.entries(s).map(([name, svc]) => [name, (svc.secrets ?? []).map((x) => x.source)]))
  expect(secrets).toEqual({ egress: [], gateway: ['provider_api_key'], ingress: [], modelrelay: [], search: ['brave_api_key'], tunnel: ['tunnel_credentials'] })
})

test('ISC-244: the gateway image builds only from an allowlist with no secret, config, database or test file', async () => {
  const allow = (await Bun.file(join(harness, 'gateway', 'Dockerfile.dockerignore')).text()).trim().split('\n').filter((l) => !l.startsWith('#'))
  expect(allow).toEqual(['*', '!package.json', '!tsconfig.json', '!src/', '!gateway/src/'])
  const search = (await Bun.file(join(harness, 'gateway', 'search.Dockerfile.dockerignore')).text()).trim().split('\n')
  expect(search).toEqual(['*', '!mcp/brave/package.json', '!mcp/brave/bun.lock'])
})

test('ISC-245: the client binary and tarball built beside dummy provider credentials carry none of them', async () => {
  const copy = join(mkdtempSync(join(tmpdir(), 'asterow-pack-')), 'harness')
  made.push(copy)
  cpSync(harness, copy, { recursive: true, filter: (src) => !/\/(node_modules|\.evidence|dist)(\/|$)/.test(src) && !/gateway\/secrets\/(?!README)/.test(src) })
  const dummies = { brave: 'BSAPACKTESTDUMMYBRAVEKEY0123456789', provider: 'sk-proj-PACKTESTDUMMYPROVIDERKEY0123456789abcdefghij', tunnel: '{"AccountTag":"x","TunnelSecret":"PACKTESTDUMMYTUNNELSECRET0123456789==","TunnelID":"y"}' }
  writeFileSync(join(copy, 'gateway', 'secrets', 'brave_api_key'), dummies.brave)
  writeFileSync(join(copy, 'gateway', 'secrets', 'provider_api_key'), dummies.provider)
  writeFileSync(join(copy, 'gateway', 'secrets', 'tunnel_credentials.json'), dummies.tunnel)
  writeFileSync(join(copy, 'gateway', 'config', 'routes.json'), '{}')
  const run = Bun.spawnSync(['bun', 'scripts/pack-client.ts'], { cwd: copy, stdout: 'pipe', stderr: 'pipe', env: { ...process.env, BRAVE_API_KEY: 'BSAPACKTESTDUMMYENVKEY00000000000', OPENAI_API_KEY: 'sk-PACKTESTDUMMYOPENAIKEY0000000000000000000000' } })
  const out = run.stdout.toString() + run.stderr.toString()
  expect(Number(/Scanned both for (\d+) secret values/.exec(out)?.[1] ?? 0)).toBeGreaterThanOrEqual(5)
  expect(out).toContain('pack-client: no secret ships with the client.')
  expect(run.exitCode).toBe(0)
  for (const value of Object.values(dummies)) expect(out).not.toContain(value)
  const version = Bun.spawnSync([join(copy, 'dist', 'asterow'), '--version'], { stdout: 'pipe' })
  expect(version.stdout.toString().trim()).toMatch(/^asterow-workbench \d+\.\d+\.\d+$/)
  const listed = Bun.spawnSync(['tar', '-tzf', join(copy, 'dist', `asterow-workbench-${JSON.parse(await Bun.file(join(copy, 'package.json')).text()).version}.tar.gz`)], { stdout: 'pipe' }).stdout.toString()
  expect(listed).toContain('src/provider/gateway.ts')
  expect(listed).not.toMatch(/^(gateway|test|scripts)\//m)
  const planted = Bun.spawnSync(['bun', '-e', `import { scan } from './scripts/pack-client.ts'; console.log(scan(['src/cli.ts', 'gateway/secrets/provider_api_key'], [{ from: 'x', value: '${dummies.provider}' }]).length)`], { cwd: copy, stdout: 'pipe' })
  expect(planted.stdout.toString().trim()).toBe('2')
}, 120_000)
