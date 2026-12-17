// Talking to Aarav's gateway: its address, one request helper, and what each refusal means to the rest of Workbench.
// The client never holds a provider key. It holds one device token from its own invite and sends it only to the gateway,
// only over HTTPS (plain HTTP is allowed for a gateway on this machine, for testing), and never follows a redirect with it.
import { ProviderError } from '../types.ts'
import type { ProviderErrorKind } from '../types.ts'

export const DEFAULT_GATEWAY = 'https://api.lighting.directory'

const LOOPBACK = ['127.0.0.1', 'localhost', '[::1]']

// The gateway address as Workbench uses it: an https:// origin with an optional path, no credentials, query or fragment.
export function checkGateway(value: string): string {
  let url: URL
  try {
    url = new URL(value.trim())
  } catch {
    throw new Error(`The gateway address "${value}" isn't a URL. Use one like ${DEFAULT_GATEWAY}.`)
  }
  if (url.protocol !== 'https:' && !(url.protocol === 'http:' && LOOPBACK.includes(url.hostname))) {
    throw new Error(`The gateway address has to start with https:// (plain http:// only for a gateway on this machine), not "${value}".`)
  }
  if (url.username || url.password || url.search || url.hash) throw new Error('The gateway address may not carry a user name, password, query or fragment.')
  return `${url.origin}${url.pathname.replace(/\/+$/, '')}`
}

export const gatewayHost = (gateway: string): string => new URL(gateway).host

const clean = (text: unknown, fallback: string): string =>
  typeof text === 'string' && text.trim() ? text.replace(/[\u0000-\u001f\u007f-\u009f]+/g, ' ').trim().slice(0, 300) : fallback

const OFFLINE_HINT = 'Try again later. Asterow Workbench never falls back to another service, so nothing runs until the gateway is back.'

// A refusal or failure from the gateway as the error kinds the loop knows: busy and offline are retried, the rest are final.
export function gatewayError(status: number, body: unknown, gateway: string): ProviderError {
  const error = (body as { error?: { kind?: unknown; message?: unknown; hint?: unknown } } | null)?.error
  const kind = typeof error?.kind === 'string' ? error.kind : null
  const message = clean(error?.message, '')
  const hint = clean(error?.hint, '')
  if (kind === null) {
    // No JSON from the gateway: the tunnel or Cloudflare answered for it, which means the host is offline or unreachable.
    if (status >= 500 || status === 0) return new ProviderError('unreachable', `The Asterow gateway at ${gatewayHost(gateway)} isn't reachable${status ? ` (HTTP ${status})` : ''}; its host may be offline.`, OFFLINE_HINT)
    return new ProviderError('fatal', `The Asterow gateway at ${gatewayHost(gateway)} answered with HTTP ${status}.`, 'Check the gateway address, or run asterow doctor.')
  }
  const map: Record<string, ProviderErrorKind> = {
    overflow: 'overflow',
    transient: 'transient',
    busy: 'transient',
    unavailable: 'unreachable',
    'model-not-found': 'model-not-found',
  }
  const mapped: ProviderErrorKind = map[kind] ?? 'fatal'
  if (kind === 'unauthorized' || kind === 'revoked') return new ProviderError('fatal', message || 'This device is no longer signed in to the gateway.', hint || 'Ask for a new invite, then run asterow login.')
  return new ProviderError(mapped, message || `The gateway refused the request (HTTP ${status}).`, hint || (mapped === 'unreachable' ? OFFLINE_HINT : ''))
}

export interface GatewayCall {
  method?: 'GET' | 'POST'
  token?: string | null
  body?: unknown
  signal?: AbortSignal
  timeoutMs?: number
}

// One request to the gateway. A network failure is an unreachable ProviderError; any answer is returned as it came.
export async function gatewayFetch(gateway: string, path: string, call: GatewayCall = {}): Promise<Response> {
  const timer = call.timeoutMs ? AbortSignal.timeout(call.timeoutMs) : null
  const signal = call.signal && timer ? AbortSignal.any([call.signal, timer]) : (call.signal ?? timer ?? undefined)
  try {
    return await fetch(`${gateway}${path}`, {
      method: call.method ?? (call.body === undefined ? 'GET' : 'POST'),
      headers: {
        accept: 'application/json, text/event-stream',
        ...(call.body === undefined ? {} : { 'content-type': 'application/json' }),
        ...(call.token ? { authorization: `Bearer ${call.token}` } : {}),
      },
      ...(call.body === undefined ? {} : { body: JSON.stringify(call.body) }),
      redirect: 'error',
      signal,
      timeout: false,
    })
  } catch (error) {
    if (call.signal?.aborted) throw new DOMException('The request was cancelled.', 'AbortError')
    if (timer?.aborted) throw new ProviderError('unreachable', `The Asterow gateway at ${gatewayHost(gateway)} didn't answer in time.`, OFFLINE_HINT)
    throw new ProviderError('unreachable', `Can't reach the Asterow gateway at ${gatewayHost(gateway)}.`, OFFLINE_HINT)
  }
}

export async function gatewayJson<T>(gateway: string, path: string, call: GatewayCall = {}): Promise<T> {
  const res = await gatewayFetch(gateway, path, { timeoutMs: 20_000, ...call })
  const text = await res.text().catch(() => '')
  let body: unknown = null
  try {
    body = JSON.parse(text)
  } catch {
    body = null
  }
  if (!res.ok || body === null) throw gatewayError(res.ok ? 502 : res.status, body, gateway)
  return body as T
}
