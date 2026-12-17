// Everything the gateway remembers, in one SQLite file: users, their devices, invites, and usage. Invite codes and device
// tokens are stored only as SHA-256 hashes, so the file can't be turned back into a working credential. Conversations,
// prompts and search results are never stored.
import { Database } from 'bun:sqlite'
import { randomBytes } from 'node:crypto'

export const TOKEN_PREFIX = 'aw1_'
export const INVITE_PREFIX = 'awi_'

export interface User {
  id: string
  name: string
  createdAt: string
  revokedAt: string | null
}

export interface Device {
  id: string
  userId: string
  label: string
  createdAt: string
  lastUsedAt: string | null
  revokedAt: string | null
}

export interface Usage {
  requests: number
  promptTokens: number
  outputTokens: number
  searches: number
  usd: number
  refused: number
}

export const hash = (secret: string): string => new Bun.CryptoHasher('sha256').update(secret).digest('hex')
const secret = (prefix: string, bytes: number): string => `${prefix}${randomBytes(bytes).toString('base64url')}`
const id = (prefix: string): string => `${prefix}_${randomBytes(6).toString('hex')}`
const iso = (ms = Date.now()): string => new Date(ms).toISOString()

// Quotas count by UTC day and month, so every user's day resets at the same moment.
export const dayOf = (ms = Date.now()): string => iso(ms).slice(0, 10)
export const monthOf = (ms = Date.now()): string => iso(ms).slice(0, 7)
export const nextDay = (ms = Date.now()): string => `${dayOf(ms + 86_400_000)}T00:00:00.000Z`

export interface Store {
  createInvite(name: string, ttlMs: number): { code: string; user: User; expiresAt: string }
  enroll(code: string, label: string): { token: string; user: User; device: Device } | null
  verify(token: string): { user: User; device: Device } | null
  isActive(userId: string, deviceId: string): boolean
  revokeDevice(deviceId: string): boolean
  revokeUser(nameOrId: string): User | null
  users(): (User & { devices: number; activeDevices: number; today: Usage })[]
  usage(userId: string, day?: string): Usage
  addUsage(userId: string, delta: Partial<Usage>, at?: number): void
  spend(): { day: number; month: number }
  close(): void
}

const ZERO: Usage = { requests: 0, promptTokens: 0, outputTokens: 0, searches: 0, usd: 0, refused: 0 }

export function openStore(path: string): Store {
  const db = new Database(path, { create: true, strict: true })
  db.exec('PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 5000;')
  db.exec(`
    CREATE TABLE IF NOT EXISTS users (id TEXT PRIMARY KEY, name TEXT NOT NULL UNIQUE COLLATE NOCASE, created_at TEXT NOT NULL, revoked_at TEXT);
    CREATE TABLE IF NOT EXISTS devices (id TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users(id), token_hash TEXT NOT NULL UNIQUE, label TEXT NOT NULL,
      created_at TEXT NOT NULL, last_used_at TEXT, revoked_at TEXT);
    CREATE TABLE IF NOT EXISTS invites (id TEXT PRIMARY KEY, code_hash TEXT NOT NULL UNIQUE, user_id TEXT NOT NULL REFERENCES users(id), created_at TEXT NOT NULL,
      expires_at TEXT NOT NULL, used_at TEXT, device_id TEXT);
    CREATE TABLE IF NOT EXISTS usage (user_id TEXT NOT NULL, day TEXT NOT NULL, requests INTEGER NOT NULL DEFAULT 0, prompt_tokens INTEGER NOT NULL DEFAULT 0,
      output_tokens INTEGER NOT NULL DEFAULT 0, searches INTEGER NOT NULL DEFAULT 0, usd REAL NOT NULL DEFAULT 0, refused INTEGER NOT NULL DEFAULT 0,
      PRIMARY KEY (user_id, day));
    CREATE TABLE IF NOT EXISTS audit (at TEXT NOT NULL, event TEXT NOT NULL, user_id TEXT, device_id TEXT);
  `)
  const userRow = (row: Record<string, unknown> | null): User | null =>
    row ? { id: String(row.id), name: String(row.name), createdAt: String(row.created_at), revokedAt: (row.revoked_at as string | null) ?? null } : null
  const deviceRow = (row: Record<string, unknown>): Device => ({
    id: String(row.id),
    userId: String(row.user_id),
    label: String(row.label),
    createdAt: String(row.created_at),
    lastUsedAt: (row.last_used_at as string | null) ?? null,
    revokedAt: (row.revoked_at as string | null) ?? null,
  })
  const audit = db.query('INSERT INTO audit (at, event, user_id, device_id) VALUES (?, ?, ?, ?)')
  const touched = new Map<string, number>()

  const store: Store = {
    createInvite(name, ttlMs) {
      const clean = name.trim()
      if (!/^[\p{L}\p{N} ._'-]{1,40}$/u.test(clean)) throw new Error('A name is 1 to 40 letters, digits, spaces, dots, dashes or apostrophes.')
      return db.transaction(() => {
        let user = userRow(db.query('SELECT * FROM users WHERE name = ?').get(clean) as Record<string, unknown> | null)
        if (user?.revokedAt) throw new Error(`${user.name} was revoked. Invite them under a new name, so the old devices stay locked out.`)
        if (!user) {
          user = { id: id('usr'), name: clean, createdAt: iso(), revokedAt: null }
          db.query('INSERT INTO users (id, name, created_at) VALUES (?, ?, ?)').run(user.id, user.name, user.createdAt)
        }
        const code = secret(INVITE_PREFIX, 18)
        const expiresAt = iso(Date.now() + ttlMs)
        db.query('INSERT INTO invites (id, code_hash, user_id, created_at, expires_at) VALUES (?, ?, ?, ?, ?)').run(id('inv'), hash(code), user.id, iso(), expiresAt)
        audit.run(iso(), 'invite', user.id, null)
        return { code, user, expiresAt }
      })()
    },

    enroll(code, label) {
      return db.transaction(() => {
        const invite = db.query('SELECT * FROM invites WHERE code_hash = ?').get(hash(code)) as Record<string, unknown> | null
        if (!invite || invite.used_at || String(invite.expires_at) <= iso()) return null
        const user = userRow(db.query('SELECT * FROM users WHERE id = ?').get(String(invite.user_id)) as Record<string, unknown> | null)
        if (!user || user.revokedAt) return null
        const token = secret(TOKEN_PREFIX, 32)
        const device: Device = { id: id('dev'), userId: user.id, label, createdAt: iso(), lastUsedAt: null, revokedAt: null }
        db.query('INSERT INTO devices (id, user_id, token_hash, label, created_at) VALUES (?, ?, ?, ?, ?)').run(device.id, user.id, hash(token), label, device.createdAt)
        db.query('UPDATE invites SET used_at = ?, device_id = ? WHERE id = ?').run(iso(), device.id, String(invite.id))
        audit.run(iso(), 'enroll', user.id, device.id)
        return { token, user, device }
      })()
    },

    verify(token) {
      if (!token.startsWith(TOKEN_PREFIX) || token.length > 100) return null
      const row = db.query('SELECT d.*, u.name AS user_name, u.created_at AS user_created, u.revoked_at AS user_revoked FROM devices d JOIN users u ON u.id = d.user_id WHERE d.token_hash = ?').get(hash(token)) as Record<string, unknown> | null
      if (!row || row.revoked_at || row.user_revoked) return null
      const device = deviceRow(row)
      // last_used_at is a hint for `admin.ts users`, written at most once a minute per device.
      if (Date.now() - (touched.get(device.id) ?? 0) > 60_000) {
        touched.set(device.id, Date.now())
        db.query('UPDATE devices SET last_used_at = ? WHERE id = ?').run(iso(), device.id)
      }
      return { user: { id: device.userId, name: String(row.user_name), createdAt: String(row.user_created), revokedAt: null }, device }
    },

    isActive(userId, deviceId) {
      const row = db.query('SELECT d.revoked_at AS d, u.revoked_at AS u FROM devices d JOIN users u ON u.id = d.user_id WHERE d.id = ? AND u.id = ?').get(deviceId, userId) as { d: string | null; u: string | null } | null
      return Boolean(row && !row.d && !row.u)
    },

    revokeDevice(deviceId) {
      const changed = db.query('UPDATE devices SET revoked_at = ? WHERE id = ? AND revoked_at IS NULL').run(iso(), deviceId).changes > 0
      if (changed) audit.run(iso(), 'revoke-device', null, deviceId)
      return changed
    },

    revokeUser(nameOrId) {
      return db.transaction(() => {
        const user = userRow(db.query('SELECT * FROM users WHERE id = ? OR name = ?').get(nameOrId, nameOrId) as Record<string, unknown> | null)
        if (!user) return null
        const at = iso()
        db.query('UPDATE users SET revoked_at = COALESCE(revoked_at, ?) WHERE id = ?').run(at, user.id)
        db.query('UPDATE devices SET revoked_at = COALESCE(revoked_at, ?) WHERE user_id = ?').run(at, user.id)
        db.query('UPDATE invites SET used_at = COALESCE(used_at, ?) WHERE user_id = ?').run(at, user.id)
        audit.run(at, 'revoke-user', user.id, null)
        return { ...user, revokedAt: user.revokedAt ?? at }
      })()
    },

    users() {
      const rows = db.query('SELECT * FROM users ORDER BY created_at').all() as Record<string, unknown>[]
      return rows.map((row) => {
        const user = userRow(row)!
        const counts = db.query('SELECT COUNT(*) AS n, SUM(revoked_at IS NULL) AS active FROM devices WHERE user_id = ?').get(user.id) as { n: number; active: number | null }
        return { ...user, devices: counts.n, activeDevices: counts.active ?? 0, today: store.usage(user.id) }
      })
    },

    usage(userId, day = dayOf()) {
      const row = db.query('SELECT * FROM usage WHERE user_id = ? AND day = ?').get(userId, day) as Record<string, number> | null
      return row ? { requests: row.requests!, promptTokens: row.prompt_tokens!, outputTokens: row.output_tokens!, searches: row.searches!, usd: row.usd!, refused: row.refused! } : { ...ZERO }
    },

    addUsage(userId, delta, at = Date.now()) {
      const d = { ...ZERO, ...delta }
      db.query(
        `INSERT INTO usage (user_id, day, requests, prompt_tokens, output_tokens, searches, usd, refused) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT (user_id, day) DO UPDATE SET requests = requests + excluded.requests, prompt_tokens = prompt_tokens + excluded.prompt_tokens,
         output_tokens = output_tokens + excluded.output_tokens, searches = searches + excluded.searches, usd = usd + excluded.usd, refused = refused + excluded.refused`,
      ).run(userId, dayOf(at), d.requests, d.promptTokens, d.outputTokens, d.searches, d.usd, d.refused)
    },

    spend() {
      const day = (db.query('SELECT COALESCE(SUM(usd), 0) AS usd FROM usage WHERE day = ?').get(dayOf()) as { usd: number }).usd
      const month = (db.query('SELECT COALESCE(SUM(usd), 0) AS usd FROM usage WHERE day LIKE ?').get(`${monthOf()}-%`) as { usd: number }).usd
      return { day, month }
    },

    close: () => db.close(),
  }
  return store
}
