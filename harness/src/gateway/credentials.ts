// Where this device keeps its gateway token: the macOS Keychain, the Secret Service on Linux (secret-tool), or failing both an
// owner-only file in the Asterow home. The token goes to each of them on stdin, never in a command's arguments, where any
// process on the machine could read it. ASTEROW_CREDENTIAL_STORE picks one (keychain, secret-tool, file); ASTEROW_KEYCHAIN
// names another keychain file. The entry is per gateway and per Asterow home, so a test home never sees a real token.
import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import type { Config } from '../types.ts'

export const SERVICE = 'asterow-gateway'
const SECURITY = '/usr/bin/security'

export interface CredentialStore {
  kind: 'keychain' | 'secret-tool' | 'file'
  // Where the token lives, for messages: never the token.
  where: string
  get(): Promise<string | null>
  set(token: string): Promise<void>
  remove(): Promise<boolean>
}

async function run(argv: string[], stdin?: string): Promise<{ code: number; out: string }> {
  try {
    const child = Bun.spawn(argv, { stdin: stdin === undefined ? 'ignore' : 'pipe', stdout: 'pipe', stderr: 'ignore' })
    if (stdin !== undefined && child.stdin) {
      child.stdin.write(stdin)
      await child.stdin.end()
    }
    const out = await new Response(child.stdout).text()
    return { code: await child.exited, out }
  } catch {
    return { code: 127, out: '' }
  }
}

const TOKEN = /^aw1_[A-Za-z0-9_-]{20,100}$/
const quote = (text: string) => `"${text.replace(/["\\]/g, '')}"`

// The lines `security -i` reads to store a token, so it never appears in an argument list.
export function keychainScript(account: string, token: string, keychain: string | null): string {
  if (!TOKEN.test(token)) throw new Error("The gateway sent a token Workbench doesn't recognise.")
  return `add-generic-password -U -s ${SERVICE} -a ${quote(account)} -l ${quote('Asterow Workbench gateway')} -w ${token}${keychain ? ` ${quote(keychain)}` : ''}\n`
}

export function credentialStore(config: Pick<Config, 'gateway' | 'home'>, env: Record<string, string | undefined> = process.env): CredentialStore {
  const account = `${config.gateway} ${config.home}`
  const chosen = env.ASTEROW_CREDENTIAL_STORE
  const kind: CredentialStore['kind'] =
    chosen === 'keychain' || chosen === 'secret-tool' || chosen === 'file'
      ? chosen
      : process.platform === 'darwin' && existsSync(SECURITY)
        ? 'keychain'
        : process.platform === 'linux' && Bun.which('secret-tool')
          ? 'secret-tool'
          : 'file'

  if (kind === 'keychain') {
    const keychain = env.ASTEROW_KEYCHAIN || null
    const tail = keychain ? [keychain] : []
    return {
      kind,
      where: keychain ? `the keychain ${keychain}` : 'the macOS Keychain',
      async get() {
        const { code, out } = await run([SECURITY, 'find-generic-password', '-s', SERVICE, '-a', account, '-w', ...tail])
        const token = out.trim()
        if (code === 0 && TOKEN.test(token)) return token
        // 44 is "no such item". Anything else (a locked keychain, a refused prompt) must not quietly turn into local mode.
        if (code !== 44 && code !== 0) throw new Error(`The gateway token couldn't be read from the macOS Keychain (security exited ${code}); unlock it, or start with --local.`)
        return null
      },
      async set(token) {
        const { code } = await run([SECURITY, '-i'], keychainScript(account, token, keychain))
        if (code !== 0) throw new Error("The token couldn't be saved in the macOS Keychain.")
        if ((await this.get()) !== token) throw new Error("The token couldn't be read back from the macOS Keychain.")
      },
      async remove() {
        return (await run([SECURITY, 'delete-generic-password', '-s', SERVICE, '-a', account, ...tail])).code === 0
      },
    }
  }

  if (kind === 'secret-tool') {
    const attrs = ['service', SERVICE, 'account', account]
    return {
      kind,
      where: 'the Secret Service (secret-tool)',
      async get() {
        const { code, out } = await run(['secret-tool', 'lookup', ...attrs])
        const token = out.trim()
        return code === 0 && TOKEN.test(token) ? token : null
      },
      async set(token) {
        if (!TOKEN.test(token)) throw new Error("The gateway sent a token Workbench doesn't recognise.")
        if ((await run(['secret-tool', 'store', '--label=Asterow Workbench gateway', ...attrs], token)).code !== 0) throw new Error("The token couldn't be saved with secret-tool.")
      },
      async remove() {
        return (await run(['secret-tool', 'clear', ...attrs])).code === 0
      },
    }
  }

  const path = join(config.home, 'credentials.json')
  const read = (): Record<string, string> => {
    try {
      const parsed = JSON.parse(readFileSync(path, 'utf8'))
      return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {}
    } catch {
      return {}
    }
  }
  const write = (all: Record<string, string>) => {
    mkdirSync(config.home, { recursive: true, mode: 0o700 })
    const temp = `${path}.${process.pid}.tmp`
    writeFileSync(temp, `${JSON.stringify(all, null, 2)}\n`, { mode: 0o600 })
    chmodSync(temp, 0o600)
    renameSync(temp, path)
  }
  return {
    kind,
    where: `${path} (readable only by you)`,
    async get() {
      const token = read()[config.gateway]
      return typeof token === 'string' && TOKEN.test(token) ? token : null
    },
    async set(token) {
      if (!TOKEN.test(token)) throw new Error("The gateway sent a token Workbench doesn't recognise.")
      write({ ...read(), [config.gateway]: token })
    },
    async remove() {
      const all = read()
      if (!(config.gateway in all)) return false
      delete all[config.gateway]
      write(all)
      return true
    },
  }
}
