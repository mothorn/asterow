// The only way out of the gateway's private networks. Two jobs, both fixed by the server's own environment:
//   EGRESS_ALLOW     "host:port host:port": the HTTPS hosts a CONNECT tunnel may reach (Brave, an enabled provider)
//   EGRESS_FORWARD   "listenPort=host:port ...": plain TCP relays to one fixed target each (Docker Model Runner)
//   EGRESS_PORT      the CONNECT proxy's port (default 3128), or off for relays only (the dev ingress)
// Anything else is refused. It logs one line per connection (allowed or refused, host and port), never what passes through.
import { connect, createServer, type Server, type Socket } from 'node:net'

const HEAD_LIMIT = 8192
const IDLE_MS = 10 * 60_000

export interface EgressOptions {
  allow: string[]
  forwards: { listen: number; host: string; port: number }[]
  // null: no CONNECT proxy, only the fixed relays (the dev ingress).
  port: number | null
  log?: (line: Record<string, unknown>) => void
}

export function parseAllow(text: string | undefined): string[] {
  return (text ?? '')
    .split(/[\s,]+/)
    .map((entry) => entry.trim().toLowerCase())
    .filter(Boolean)
    .map((entry) => {
      if (!/^[a-z0-9.-]+:\d{1,5}$/.test(entry)) throw new Error(`EGRESS_ALLOW entry "${entry}" has to be host:port.`)
      return entry
    })
}

export function parseForwards(text: string | undefined): EgressOptions['forwards'] {
  return (text ?? '')
    .split(/[\s,]+/)
    .filter(Boolean)
    .map((entry) => {
      const m = /^(\d{1,5})=([A-Za-z0-9.-]+):(\d{1,5})$/.exec(entry)
      if (!m) throw new Error(`EGRESS_FORWARD entry "${entry}" has to be listenPort=host:port.`)
      return { listen: Number(m[1]), host: m[2]!, port: Number(m[3]) }
    })
}

function pipe(a: Socket, b: Socket): void {
  a.pipe(b)
  b.pipe(a)
  const end = () => {
    a.destroy()
    b.destroy()
  }
  a.on('error', end).on('close', end)
  b.on('error', end).on('close', end)
  a.setTimeout(IDLE_MS, end)
}

export function startEgress(opts: EgressOptions): { servers: Server[]; close(): Promise<void> } {
  const log = opts.log ?? ((line) => console.log(JSON.stringify({ at: new Date().toISOString(), service: 'egress', ...line })))
  const allowed = new Set(opts.allow)
  const servers: Server[] = []

  const proxy = createServer((client) => {
    let head = Buffer.alloc(0)
    client.setTimeout(15_000, () => client.destroy())
    const onData = (chunk: Buffer) => {
      head = Buffer.concat([head, chunk])
      const end = head.indexOf('\r\n\r\n')
      if (end < 0) {
        if (head.length > HEAD_LIMIT) client.destroy()
        return
      }
      client.off('data', onData)
      const first = head.subarray(0, end).toString('latin1').split('\r\n')[0] ?? ''
      const rest = head.subarray(end + 4)
      const m = /^CONNECT ([A-Za-z0-9.-]+):(\d{1,5}) HTTP\/1\.[01]$/.exec(first)
      const target = m ? `${m[1]!.toLowerCase()}:${m[2]}` : null
      if (!target || !allowed.has(target)) {
        log({ event: 'refused', target: target ?? first.slice(0, 80) })
        client.end('HTTP/1.1 403 Forbidden\r\nContent-Length: 0\r\nConnection: close\r\n\r\n')
        return
      }
      const upstream = connect(Number(m![2]), m![1]!, () => {
        log({ event: 'allowed', target })
        client.setTimeout(0)
        client.write('HTTP/1.1 200 Connection Established\r\n\r\n')
        if (rest.length) upstream.write(rest)
        pipe(client, upstream)
      })
      upstream.once('error', () => {
        log({ event: 'unreachable', target })
        client.end('HTTP/1.1 502 Bad Gateway\r\nContent-Length: 0\r\nConnection: close\r\n\r\n')
      })
    }
    client.on('data', onData)
    client.on('error', () => client.destroy())
  })
  if (opts.port !== null) {
    proxy.listen(opts.port, '0.0.0.0')
    servers.push(proxy)
  }

  for (const forward of opts.forwards) {
    const relay = createServer((client) => {
      const upstream = connect(forward.port, forward.host, () => pipe(client, upstream))
      upstream.once('error', () => client.destroy())
      client.on('error', () => upstream.destroy())
    })
    relay.listen(forward.listen, '0.0.0.0')
    servers.push(relay)
  }

  return {
    servers,
    close: () => Promise.all(servers.map((server) => new Promise<void>((resolve) => server.close(() => resolve())))).then(() => {}),
  }
}

if (import.meta.main) {
  const opts: EgressOptions = { allow: parseAllow(process.env.EGRESS_ALLOW), forwards: parseForwards(process.env.EGRESS_FORWARD), port: process.env.EGRESS_PORT === 'off' ? null : Number(process.env.EGRESS_PORT || 3128) }
  startEgress(opts)
  console.log(JSON.stringify({ at: new Date().toISOString(), service: 'egress', event: 'listening', port: opts.port, allow: opts.allow, forwards: opts.forwards.map((f) => `${f.listen}=${f.host}:${f.port}`) }))
}
