// Builds what is handed to people Aarav invites, and proves it carries no secret of his:
//   dist/asterow                              one compiled binary (bun build --compile)
//   dist/asterow-workbench-<version>.tar.gz   the client source, listed file by file (never the gateway, tests or scripts)
// Then it scans both, byte for byte, for every value in gateway/secrets/, the Keychain's Brave key (brave-search-api), and any
// *KEY*, *TOKEN*, *SECRET* or *PASSWORD* variable of this environment, and for anything shaped like a credential. It prints only
// where a hit is and what kind, never a value, and exits 1 on any hit.
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync } from 'node:fs'
import { join, relative, resolve } from 'node:path'
import pkg from '../package.json' with { type: 'json' }

const root = resolve(import.meta.dir, '..')
const dist = join(root, 'dist')
// The client: everything a user runs. Nothing under gateway/, test/, scripts/, .evidence/ or node_modules/.
export const CLIENT_FILES = ['bin/asterow', 'bin/hyperal', 'src', 'package.json', 'tsconfig.json', 'README.md', 'THIRD_PARTY.md', 'brand', 'mcp/brave/package.json', 'mcp/brave/bun.lock']

const SHAPES: [string, RegExp][] = [
  ['private key', /-----BEGIN [A-Z ]*PRIVATE KEY-----\s*[A-Za-z0-9+/]{40}/],
  ['GitHub token', /\b(github_pat_[A-Za-z0-9_]{30,}|gh[pousr]_[A-Za-z0-9]{36})\b/],
  ['Hugging Face token', /\bhf_[A-Za-z0-9]{34,}\b/],
  ['Anthropic key', /\bsk-ant-[A-Za-z0-9_-]{40,}/],
  ['OpenAI-style key', /\bsk-(proj-|svcacct-|admin-)?[A-Za-z0-9_-]{40,}/],
  ['AWS key', /(?<![A-Z0-9])AKIA[A-Z0-9]{16}(?![A-Z0-9])/],
  ['Brave-shaped key', /\bBSA[A-Za-z0-9_-]{24,}\b/],
  ['gateway device token', /\baw1_[A-Za-z0-9_-]{43}\b/],
  ['gateway invite', /\bawi_[A-Za-z0-9_-]{24}\b/],
  ['Cloudflare tunnel secret', /"TunnelSecret"\s*:\s*"/],
]

function* walk(path: string): Generator<string> {
  if (!existsSync(path)) return
  if (statSync(path).isDirectory()) for (const name of readdirSync(path)) yield* walk(join(path, name))
  else yield path
}

// Every secret value on this machine the client must not carry, by where it came from (the value itself is never shown).
export function secretValues(env: Record<string, string | undefined> = process.env): { from: string; value: string }[] {
  const found: { from: string; value: string }[] = []
  const add = (from: string, value: string) => {
    const v = value.trim()
    if (v.length >= 8 && v !== '{}') found.push({ from, value: v })
  }
  for (const file of walk(join(root, 'gateway', 'secrets'))) if (!file.endsWith('README.md')) add(relative(root, file), readFileSync(file, 'utf8'))
  for (const [name, value] of Object.entries(env)) if (value && /KEY|TOKEN|SECRET|PASSWORD/i.test(name)) add(`${name}`, value)
  if (process.platform === 'darwin') {
    const keychain = Bun.spawnSync(['/usr/bin/security', 'find-generic-password', '-s', 'brave-search-api', '-w'], { stdout: 'pipe', stderr: 'ignore' })
    if (keychain.exitCode === 0) add('the Keychain item brave-search-api', keychain.stdout.toString())
  }
  return found
}

export function scan(paths: string[], values: { from: string; value: string }[]): string[] {
  const hits: string[] = []
  for (const path of paths) {
    const bytes = readFileSync(path)
    const text = bytes.toString('latin1')
    for (const { from, value } of values) if (bytes.includes(Buffer.from(value))) hits.push(`${relative(root, path)}: holds the value of ${from}`)
    for (const [kind, shape] of SHAPES) if (shape.test(text)) hits.push(`${relative(root, path)}: holds something shaped like a ${kind}`)
  }
  return hits
}

export async function pack(): Promise<{ binary: string; tarball: string; hits: string[]; listed: string[] }> {
  rmSync(dist, { recursive: true, force: true })
  mkdirSync(dist, { recursive: true })
  const binary = join(dist, 'asterow')
  // bun build --compile leaves an 89 MB .<hash>.bun-build temp file in its working folder; only the ones this build made go.
  const temps = () => readdirSync(root).filter((name) => /^\..+\.bun-build$/.test(name))
  const before = new Set(temps())
  const build = Bun.spawnSync(['bun', 'build', '--compile', '--minify', join(root, 'src', 'bin.ts'), '--outfile', binary], { cwd: root, stdout: 'pipe', stderr: 'pipe' })
  for (const name of temps()) if (!before.has(name)) rmSync(join(root, name), { force: true })
  if (build.exitCode !== 0) throw new Error(`bun build failed: ${build.stderr.toString().slice(-400)}`)
  const tarball = join(dist, `asterow-workbench-${pkg.version}.tar.gz`)
  const tar = Bun.spawnSync(['tar', '--no-xattrs', '-czf', tarball, ...CLIENT_FILES], { cwd: root, stdout: 'pipe', stderr: 'pipe', env: { ...process.env, COPYFILE_DISABLE: '1' } })
  if (tar.exitCode !== 0) throw new Error(`tar failed: ${tar.stderr.toString().slice(-400)}`)
  const listed = Bun.spawnSync(['tar', '-tzf', tarball]).stdout.toString().trim().split('\n')
  const unpacked = join(dist, 'unpacked')
  mkdirSync(unpacked)
  Bun.spawnSync(['tar', '-xzf', tarball, '-C', unpacked])
  const hits = scan([binary, ...walk(unpacked)], secretValues())
  for (const name of listed) if (/^(gateway|test|scripts|\.evidence|node_modules|dist)\//.test(name) || /(^|\/)(secrets\/|routes\.json$|cloudflared\.yml$|credentials\.json$|\.env$)/.test(name)) hits.push(`${relative(root, tarball)}: lists ${name}, which isn't part of the client`)
  rmSync(unpacked, { recursive: true, force: true })
  return { binary, tarball, hits, listed }
}

if (import.meta.main) {
  const { binary, tarball, hits, listed } = await pack()
  const values = secretValues()
  console.log(`Built ${relative(root, binary)} (${(statSync(binary).size / 1e6).toFixed(1)} MB) and ${relative(root, tarball)} (${listed.length} entries).`)
  console.log(`Scanned both for ${values.length} secret value${values.length === 1 ? '' : 's'} on this machine (${values.map((v) => v.from).join(', ') || 'none'}) and ${SHAPES.length} credential shapes.`)
  for (const hit of hits) console.log(`HIT ${hit}`)
  console.log(hits.length === 0 ? 'pack-client: no secret ships with the client.' : `pack-client: ${hits.length} hit${hits.length === 1 ? '' : 's'}.`)
  process.exit(hits.length === 0 ? 0 : 1)
}
