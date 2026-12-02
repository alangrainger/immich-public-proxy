/**
 * Counts failures per key in a fixed window that starts at the first failure.
 * Used to stop share passwords being guessed: key = visitor IP + share key.
 *
 * Memory is bounded: expired entries are pruned on access, and past `max`
 * entries the oldest is dropped (Map keeps insertion order).
 */
export class FailureLimiter {
  private readonly entries = new Map<string, { count: number, resetAt: number }>()

  /**
   * @param limit    failures allowed per window; `0` or less disables the limiter
   * @param windowMs window length in ms, from the first failure
   * @param max      most keys kept at once
   */
  private readonly limit: () => number
  private readonly windowMs: () => number
  private readonly max: number
  private readonly now: () => number

  constructor (limit: () => number, windowMs: () => number, max = 10_000, now: () => number = Date.now) {
    this.limit = limit
    this.windowMs = windowMs
    this.max = max
    this.now = now
  }

  /** Seconds until `key` may try again, or 0 when it isn't locked out. */
  retryAfter (key: string): number {
    const limit = this.limit()
    if (limit <= 0) return 0
    const entry = this.current(key)
    if (!entry || entry.count < limit) return 0
    return Math.max(1, Math.ceil((entry.resetAt - this.now()) / 1000))
  }

  /** Record a failure for `key`. Returns true when this one reached the limit. */
  fail (key: string): boolean {
    const limit = this.limit()
    if (limit <= 0) return false
    let entry = this.current(key)
    if (!entry) {
      entry = { count: 0, resetAt: this.now() + this.windowMs() }
      this.entries.set(key, entry)
      if (this.entries.size > this.max) {
        const oldest = this.entries.keys().next().value
        if (oldest !== undefined) this.entries.delete(oldest)
      }
    }
    entry.count++
    return entry.count === limit
  }

  /** Forget `key`, e.g. after a successful unlock. */
  reset (key: string): void {
    this.entries.delete(key)
  }

  private current (key: string) {
    const entry = this.entries.get(key)
    if (entry && entry.resetAt <= this.now()) {
      this.entries.delete(key)
      return undefined
    }
    return entry
  }
}
