import type { Request, Response } from 'express-serve-static-core'
import { getNumericConfigOption } from '../config/access'
import { addNoStoreHeaders } from '../http'
import { addressBucket } from './clientAddress'
import { FailureLimiter } from './failureLimiter'
import { log } from './log'

/*
  Unknown share links per visitor. A lookup for a key Immich doesn't know is
  never cached, so without a limit a scanner trying keys makes IPP ask Immich
  once per attempt. Past `IPP_INVALID_SHARE_LIMIT` misses in a minute from
  one address (IPv6: one /64), share lookups from it are refused with 429
  before Immich is asked, until the minute is up. That covers every share,
  known or not, so the limit is set well above what a person mistyping links
  would reach; visitors behind one shared address count together.
*/
const WINDOW_MS = 60_000
const misses = new FailureLimiter(() => getNumericConfigOption('ipp.invalidShareLimit', 30), () => WINDOW_MS)

/** Seconds until this visitor may look up shares again, or 0. */
export function shareLookupWait (req: Request): number {
  return misses.retryAfter(addressBucket(req.ip))
}

/** Count a lookup for a share Immich doesn't know. */
export function recordShareMiss (req: Request): void {
  const bucket = addressBucket(req.ip)
  if (misses.fail(bucket)) {
    log.child('share').warn('Too many unknown share links from ' + bucket + '; refusing share lookups from it for up to a minute')
  }
}

/** Answer a visitor who is over the limit: 429 with `Retry-After`, never cached. */
export function refuseShareLookup (res: Response, wait: number): void {
  addNoStoreHeaders(res)
  res.set('Retry-After', String(wait))
  res.status(429).send()
}
