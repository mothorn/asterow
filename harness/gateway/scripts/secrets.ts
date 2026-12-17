// The gateway's secret files, under harness/gateway/secrets/ (owner-only folder and files, never committed, never in an image).
// It never prints a secret's value.
//   bun gateway/scripts/secrets.ts init         create any missing file as an empty placeholder
//   bun gateway/scripts/secrets.ts sync-brave   copy the Brave key from the Keychain item brave-search-api
//   bun gateway/scripts/secrets.ts check        say which are set, and that the permissions are right
import { chmodSync, existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'

export const SECRETS_DIR = resolve(import.meta.dir, '..', 'secrets')
export const SECRET_FILES = { brave_api_key: 'the Brave Search API key', provider_api_key: "an enabled provider's API key (optional)", 'tunnel_credentials.json': 'the Cloudflare tunnel credentials (deploy only)' } as const

function put(name: string, value: string): void {
  mkdirSync(SECRETS_DIR, { recursive: true, mode: 0o700 })
  chmodSync(SECRETS_DIR, 0o700)
  const path = join(SECRETS_DIR, name)
  writeFileSync(path, value, { mode: 0o600 })
  chmodSync(path, 0o600)
}

export function secrets(command: string | undefined, dir = SECRETS_DIR, out: (line: string) => void = console.log): number {
  if (command === 'init') {
    for (const name of Object.keys(SECRET_FILES)) if (!existsSync(join(dir, name))) put(name, name.endsWith('.json') ? '{}\n' : '')
    mkdirSync(dir, { recursive: true, mode: 0o700 })
    chmodSync(dir, 0o700)
    out(`Placeholders are in ${dir}. Fill brave_api_key with: bun gateway/scripts/secrets.ts sync-brave`)
    return 0
  }
  if (command === 'sync-brave') {
    const run = Bun.spawnSync(['/usr/bin/security', 'find-generic-password', '-s', 'brave-search-api', '-w'], { stdout: 'pipe', stderr: 'ignore' })
    const key = run.stdout.toString().trim()
    if (run.exitCode !== 0 || !key) return out('No Keychain item named brave-search-api. Add it with: security add-generic-password -a "$USER" -s brave-search-api -w'), 1
    put('brave_api_key', `${key}\n`)
    out('Copied the Brave key from the Keychain into secrets/brave_api_key (owner-only). Restart search to use it: docker compose up -d --force-recreate search')
    return 0
  }
  if (command === 'check') {
    let bad = 0
    const dirMode = existsSync(dir) ? statSync(dir).mode & 0o777 : null
    if (dirMode !== 0o700) bad++
    out(`${dirMode === 0o700 ? 'ok' : 'no'}  folder   ${dir} ${dirMode === null ? "doesn't exist (run init)" : `mode ${dirMode.toString(8)}`}`)
    for (const [name, what] of Object.entries(SECRET_FILES)) {
      const path = join(dir, name)
      if (!existsSync(path)) {
        bad++
        out(`no  ${name.padEnd(24)} missing (${what})`)
        continue
      }
      const mode = statSync(path).mode & 0o777
      const set = readFileSync(path, 'utf8').trim().replace(/^\{\}$/, '') !== ''
      if (mode !== 0o600) bad++
      out(`${mode === 0o600 ? (set ? 'ok' : '--') : 'no'}  ${name.padEnd(24)} ${set ? 'set' : 'empty'}, mode ${mode.toString(8)} (${what}; value never shown)`)
    }
    return bad === 0 ? 0 : 1
  }
  out('usage: bun gateway/scripts/secrets.ts init | sync-brave | check')
  return 2
}

if (import.meta.main) process.exit(secrets(process.argv[2]))
