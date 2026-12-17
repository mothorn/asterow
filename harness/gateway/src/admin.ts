// The gateway's admin commands. They run only on the gateway's machine, against its database, and are never reachable over
// the network: `docker compose exec gateway bun gateway/src/admin.ts <command>`.
//   invite <name> [--days 3]   a one-time invite code for a new user, or a new device of an existing one (shown once)
//   users                      every user with their devices and today's usage
//   revoke <name or id>        lock a user out: all their devices, now and for good (their running stream ends within seconds)
//   revoke-device <device id>  lock out one device
//   usage                      today's and this month's spending for the whole gateway
import { openStore } from './store.ts'

const USAGE = 'usage: admin.ts invite <name> [--days 3] | users | revoke <name or id> | revoke-device <device id> | usage'

export function admin(argv: string[], dbPath: string, out: (line: string) => void = console.log): number {
  const [command, ...rest] = argv
  const store = openStore(dbPath)
  try {
    if (command === 'invite' && rest[0]) {
      const at = rest.indexOf('--days')
      const days = at >= 0 ? Number(rest[at + 1]) : 3
      if (!Number.isFinite(days) || days <= 0 || days > 30) throw new Error('--days has to be a number from 1 to 30.')
      const name = rest.filter((_, i) => at < 0 || (i !== at && i !== at + 1)).join(' ')
      const made = store.createInvite(name, days * 86_400_000)
      out(`Invite for ${made.user.name}, single use, expires ${made.expiresAt}:`)
      out(made.code)
      out('Send it over a private channel. They run: asterow login, then paste it.')
      return 0
    }
    if (command === 'users' && rest.length === 0) {
      const users = store.users()
      if (users.length === 0) out('No users yet. Make one with: admin.ts invite <name>')
      for (const u of users) {
        const t = u.today
        out(`${u.id}  ${u.name.padEnd(16)} ${u.revokedAt ? `revoked ${u.revokedAt}` : `${u.activeDevices} of ${u.devices} devices active`}  today: ${t.requests} requests, ${t.promptTokens + t.outputTokens} tokens, ${t.searches} searches, $${t.usd.toFixed(4)}, ${t.refused} refused`)
      }
      return 0
    }
    if (command === 'revoke' && rest[0]) {
      const user = store.revokeUser(rest.join(' '))
      if (!user) return out(`No user named or numbered ${rest.join(' ')}.`), 1
      out(`${user.name} is revoked: every device is locked out, and any running request ends within seconds.`)
      return 0
    }
    if (command === 'revoke-device' && rest[0] && rest.length === 1) {
      if (!store.revokeDevice(rest[0])) return out(`No active device ${rest[0]}.`), 1
      out(`Device ${rest[0]} is revoked.`)
      return 0
    }
    if (command === 'usage' && rest.length === 0) {
      const spend = store.spend()
      out(`Spent today (UTC): $${spend.day.toFixed(4)}; this month: $${spend.month.toFixed(4)}.`)
      return 0
    }
    out(USAGE)
    return 2
  } catch (error) {
    out(error instanceof Error ? error.message : String(error))
    return 1
  } finally {
    store.close()
  }
}

if (import.meta.main) process.exit(admin(process.argv.slice(2), process.env.GATEWAY_DB || '/data/gateway.sqlite'))
