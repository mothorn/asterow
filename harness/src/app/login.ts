// `asterow login` and `asterow logout`: this device's own access to Aarav's gateway. An invite code is good for one sign-in;
// it buys a device token that the gateway can revoke on its own, kept in the Keychain (or the store credentials.ts picks).
import { credentialStore } from '../gateway/credentials.ts'
import { gatewayFetch, gatewayHost, gatewayJson } from '../gateway/http.ts'
import { ProviderError } from '../types.ts'
import type { Config } from '../types.ts'

const out = (text: string) => process.stdout.write(text)
const err = (text: string) => process.stderr.write(text)

// The invite code, typed without echo at a terminal, or the first line of piped input.
async function readCode(prompt: string): Promise<string | null> {
  const stdin = process.stdin
  if (!stdin.isTTY) {
    const text = await new Response(Bun.stdin.stream()).text()
    return text.split('\n')[0]?.trim() || null
  }
  err(prompt)
  return new Promise((resolve) => {
    let typed = ''
    stdin.setRawMode(true)
    stdin.resume()
    const finish = (value: string | null) => {
      stdin.setRawMode(false)
      stdin.pause()
      stdin.off('data', onData)
      err('\n')
      resolve(value)
    }
    const onData = (chunk: Buffer) => {
      for (const ch of chunk.toString('utf8')) {
        if (ch === '\r' || ch === '\n') return finish(typed.trim() || null)
        if (ch === '\u0003' || ch === '\u001b') return finish(null)
        if (ch === '\u007f' || ch === '\b') typed = typed.slice(0, -1)
        else if (ch >= ' ') typed += ch
      }
    }
    stdin.on('data', onData)
  })
}

export async function login(config: Config, opts: { device?: string } = {}, env: Record<string, string | undefined> = process.env): Promise<number> {
  const store = credentialStore(config, env)
  const host = gatewayHost(config.gateway)
  const code = await readCode(`Invite code for ${host} (it won't show as you type): `)
  if (!code) return err('No invite code was given, so nothing changed.\n'), 2
  const device = (opts.device ?? (process.platform === 'darwin' ? 'Mac' : process.platform)).replace(/[^\p{L}\p{N} ._'()-]/gu, '').trim().slice(0, 60) || 'device'
  try {
    const done = await gatewayJson<{ token?: unknown; user?: { name?: unknown } }>(config.gateway, '/v1/enroll', { body: { code, device } })
    if (typeof done.token !== 'string') throw new ProviderError('fatal', `The gateway at ${host} didn't send a token.`, 'Update Asterow Workbench.')
    await store.set(done.token)
    out(`Signed in to ${host} as ${typeof done.user?.name === 'string' ? done.user.name : 'your invite'}. The token is kept in ${store.where}.\nStart with: asterow\n`)
    return 0
  } catch (error) {
    err(`${error instanceof Error ? error.message : String(error)}${error instanceof ProviderError && error.hint ? ` ${error.hint}` : ''}\n`)
    return 1
  }
}

export async function logout(config: Config, env: Record<string, string | undefined> = process.env): Promise<number> {
  const store = credentialStore(config, env)
  const host = gatewayHost(config.gateway)
  const token = await store.get()
  if (!token) return out(`This device isn't signed in to ${host}.\n`), 0
  // The gateway revokes this device's token first, so a copy left anywhere stops working too; the local copy goes either way.
  const revoked = await gatewayFetch(config.gateway, '/v1/logout', { token, method: 'POST', body: {}, timeoutMs: 10_000 })
    .then((res) => res.ok)
    .catch(() => false)
  await store.remove()
  out(revoked ? `Signed out of ${host}: the gateway revoked this device's token and it was removed from ${store.where}.\n` : `Removed the token from ${store.where}. The gateway at ${host} couldn't be reached to revoke it, so ask whoever runs it to revoke this device.\n`)
  return 0
}
