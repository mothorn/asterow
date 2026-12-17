// Quotas, spending caps and concurrency, all decided before anything reaches a model or Brave. A request reserves the most it
// could use (its prompt estimate plus every output token it may ask for); the reservation counts against every limit until the
// request ends and its real usage is recorded, so concurrent requests can't overspend a cap between them.
import type { Limits, ModelRoute } from './routes.ts'
import { nextDay, type Store } from './store.ts'

export interface Refusal {
  status: number
  kind: 'quota' | 'busy' | 'overflow' | 'bad-request' | 'unauthorized' | 'model-not-found' | 'disabled' | 'unavailable'
  message: string
  hint: string
  retryAfterS?: number
}

export const refusal = (status: number, kind: Refusal['kind'], message: string, hint = '', retryAfterS?: number): Refusal => ({ status, kind, message, hint, retryAfterS })

// A semaphore with a bounded queue: `acquire` waits up to `waitMs` for a slot, and refuses at once when the queue is full.
export class Gate {
  private active = 0
  private waiting: { resolve(): void; reject(error: Error): void }[] = []
  constructor(private limit: () => number, private queue: () => number, private waitMs: () => number) {}

  get running(): number {
    return this.active
  }

  get queued(): number {
    return this.waiting.length
  }

  acquire(signal: AbortSignal): Promise<() => void> {
    const release = () => {
      let done = false
      return () => {
        if (done) return
        done = true
        const next = this.waiting.shift()
        if (next) next.resolve()
        else this.active--
      }
    }
    if (signal.aborted) return Promise.reject(new Error('aborted'))
    if (this.active < this.limit()) {
      this.active++
      return Promise.resolve(release())
    }
    if (this.waiting.length >= this.queue()) return Promise.reject(new Error('full'))
    return new Promise((resolve, reject) => {
      const entry = {
        resolve: () => {
          clearTimeout(timer)
          signal.removeEventListener('abort', onAbort)
          resolve(release())
        },
        reject,
      }
      const leave = (why: string) => {
        const at = this.waiting.indexOf(entry)
        if (at >= 0) this.waiting.splice(at, 1)
        reject(new Error(why))
      }
      const timer = setTimeout(() => leave('timeout'), this.waitMs())
      const onAbort = () => {
        clearTimeout(timer)
        leave('aborted')
      }
      signal.addEventListener('abort', onAbort, { once: true })
      this.waiting.push(entry)
    })
  }
}

interface Reserved {
  tokens: number
  usd: number
  requests: number
  searches: number
}

export class Ledger {
  private perUser = new Map<string, Reserved>()
  private global = { usd: 0 }
  private activeByUser = new Map<string, number>()

  constructor(private store: Store) {}

  private reserved(userId: string): Reserved {
    return this.perUser.get(userId) ?? { tokens: 0, usd: 0, requests: 0, searches: 0 }
  }

  active(userId: string): number {
    return this.activeByUser.get(userId) ?? 0
  }

  // null when the request may go ahead; otherwise why not. Nothing is reserved here.
  check(userId: string, limits: Limits, want: { tokens: number; usd: number; searches: number }): Refusal | null {
    const used = this.store.usage(userId)
    const held = this.reserved(userId)
    const resets = `It resets at ${nextDay()}.`
    const u = limits.perUser
    if (this.active(userId) >= u.concurrent) return refusal(429, 'busy', `You already have ${u.concurrent === 1 ? 'a request' : `${u.concurrent} requests`} running on this gateway.`, 'Wait for it to finish, then try again.', 2)
    if (u.requestsPerDay !== null && used.requests + held.requests + 1 > u.requestsPerDay) return refusal(429, 'quota', `You've used today's ${u.requestsPerDay} requests on this gateway.`, resets)
    if (u.tokensPerDay !== null && want.tokens > 0 && used.promptTokens + used.outputTokens + held.tokens + want.tokens > u.tokensPerDay) {
      return refusal(429, 'quota', `This request could take you past today's ${u.tokensPerDay.toLocaleString('en-US')} tokens on this gateway.`, `Start a new session to send less, or wait. ${resets}`)
    }
    if (want.searches > 0 && used.searches + held.searches + want.searches > u.searchesPerDay) return refusal(429, 'quota', `You've used today's ${u.searchesPerDay} web searches on this gateway.`, resets)
    if (want.usd > 0) {
      if (used.usd + held.usd + want.usd > u.usdPerDay) return refusal(429, 'quota', "This request could take you past today's spending limit on this gateway.", resets)
      const spend = this.store.spend()
      if (spend.day + this.global.usd + want.usd > limits.global.usdPerDay) return refusal(429, 'quota', "The gateway has reached today's spending limit for everyone.", resets)
      if (spend.month + this.global.usd + want.usd > limits.global.usdPerMonth) return refusal(429, 'quota', "The gateway has reached this month's spending limit for everyone.", 'It resets on the first of next month.')
    }
    return null
  }

  // Holds the reservation and one running slot for the user. settle() records the real usage; cancel() lets go of a request
  // that never reached anything upstream, recording nothing. Whichever comes first wins.
  reserve(userId: string, want: { tokens: number; usd: number; searches: number }): {
    settle(actual: { promptTokens: number; outputTokens: number; usd: number; searches: number }): void
    cancel(): void
  } {
    const held = this.reserved(userId)
    this.perUser.set(userId, { tokens: held.tokens + want.tokens, usd: held.usd + want.usd, requests: held.requests + 1, searches: held.searches + want.searches })
    this.global.usd += want.usd
    this.activeByUser.set(userId, this.active(userId) + 1)
    let done = false
    const release = () => {
      if (done) return false
      done = true
      const now = this.reserved(userId)
      this.perUser.set(userId, { tokens: now.tokens - want.tokens, usd: now.usd - want.usd, requests: now.requests - 1, searches: now.searches - want.searches })
      this.global.usd -= want.usd
      this.activeByUser.set(userId, this.active(userId) - 1)
      return true
    }
    return {
      settle: (actual) => {
        if (release()) this.store.addUsage(userId, { requests: 1, promptTokens: actual.promptTokens, outputTokens: actual.outputTokens, searches: actual.searches, usd: actual.usd })
      },
      cancel: () => void release(),
    }
  }

  noteRefused(userId: string): void {
    this.store.addUsage(userId, { refused: 1 })
  }
}

export const costOf = (route: ModelRoute, promptTokens: number, outputTokens: number): number => (promptTokens * route.usdPerMillionInput + outputTokens * route.usdPerMillionOutput) / 1e6

// A deliberately generous estimate of a prompt's tokens from its JSON size, for reservations only: 2 characters a token, where
// English runs near 4 (dense CJK or base64 can come closer to 1, so a priced route can still settle a little above it).
export const estimateTokens = (chars: number): number => Math.ceil(chars / 2)
