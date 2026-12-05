import crypto from 'crypto'
import cookieSession from 'cookie-session'
import { NextFunction, Request, Response } from 'express-serve-static-core'
import { decrypt, encrypt } from './encrypt'
import { isKey } from './immich/client'
import { fetchSharedLink, slugLinksDisabled } from './immich/share'
import { KeyType } from './types'
import { log } from './utils/log'
import { getConfigOption, getNumericConfigOption } from './config/access'
import { addressBucket } from './utils/clientAddress'
import { FailureLimiter } from './utils/failureLimiter'
import { recordShareMiss, refuseShareLookup, shareLookupWait } from './utils/shareLookupLimit'
import { maskKey } from './utils/mask'
import { toString } from './utils/text'

// Extend the Request type with a `password` property
declare module 'express-serve-static-core' {
  interface Request {
    password?: string;
  }
}

/** How long an unlock lasts before the visitor has to enter the password again. */
const UNLOCK_TTL_MS = 60 * 60 * 1000

/**
 * Most unlocks one cookie holds. Each is ~250 bytes; browsers drop a cookie
 * over 4 KB outright, which would silently lock every share again.
 */
export const MAX_UNLOCKS = 12

/** Longest password the unlock form accepts; anything longer is not a share password. */
const MAX_PASSWORD_LENGTH = 1024

/** Cookie name and path for one app's session. */
export interface SessionOptions {
  /**
   * Each app on a host needs its own name: the secret is random per process,
   * so a shared name makes each app's failed signature check expire the
   * other's cookie, which locks every share the visitor unlocked there.
   */
  name: string
  /** Defaults to `/`. Left unset, browsers would scope the cookie to the request's directory. */
  path?: string
}

/**
 * Cookie-session middleware holding the encrypted share passwords. The
 * signing secret is random per process, so a restart signs every visitor out.
 *
 * The cookie is marked `Secure` whenever the request arrived over HTTPS
 * (directly, or per `X-Forwarded-Proto` from a proxy `IPP_TRUST_PROXY`
 * trusts), unless `IPP_COOKIE_SECURE=false`.
 */
export function sessionMiddleware ({ name, path = '/' }: SessionOptions) {
  const session = cookieSession({
    name,
    path,
    httpOnly: true,
    sameSite: 'lax',
    secret: crypto.randomBytes(32).toString('base64url')
  })
  const secureMode = getConfigOption('ipp.cookieSecure', 'auto')
  return (req: Request, res: Response, next: NextFunction) => {
    session(req as never, res as never, (err?: unknown) => {
      if (err) return next(err)
      if (secureMode !== 'false' && req.secure && req.sessionOptions) req.sessionOptions.secure = true
      next()
    })
  }
}

/** A decrypted unlock entry, or undefined when the entry is missing, tampered with or expired. */
function readUnlock (entry: unknown, now = Date.now()): { password: string, expires: number } | undefined {
  if (!entry || typeof entry !== 'object') return undefined
  const { iv, cr, tag } = entry as Record<string, unknown>
  try {
    const payload = JSON.parse(decrypt({ iv: toString(iv), cr: toString(cr), tag: toString(tag) }))
    if (typeof payload?.password === 'string' && typeof payload.expires === 'number' && payload.expires > now) {
      return { password: payload.password, expires: payload.expires }
    }
  } catch (e) { }
  return undefined
}

/**
 * Middleware to decode the encrypted data stored in the session cookie.
 * Only passwords that Immich accepted at unlock time are ever stored, so a
 * password here was right when it was stored.
 */
export function decodeCookie (req: Request, _res: Response, next: NextFunction) {
  const shareKey = req.params.key
  if (typeof shareKey === 'string' && shareKey) {
    const unlock = readUnlock(req.session?.[shareKey])
    if (unlock) req.password = unlock.password
  }
  next()
}

/**
 * Store a verified share password in the session cookie as an encrypted
 * payload which expires in 1 hour. After that time, the visitor will need to
 * provide the password again. Expired and unreadable entries are dropped, and
 * the cookie keeps only the newest `MAX_UNLOCKS`.
 *
 * The data is encrypted/decrypted on the server as a db-less way of
 * managing user session data. The data is provided to the server by the
 * user's browser in its encrypted state.
 */
export function storeUnlock (req: Request, key: string, password: string) {
  if (!req.session) return
  req.session[key] = encrypt(JSON.stringify({ password, expires: Date.now() + UNLOCK_TTL_MS }))
  pruneUnlocks(req.session)
}

/** Drop expired or unreadable unlocks, then all but the `MAX_UNLOCKS` that expire last. */
function pruneUnlocks (session: Record<string, unknown>) {
  const now = Date.now()
  const live: Array<[string, number]> = []
  for (const name of Object.keys(session)) {
    const unlock = readUnlock(session[name], now)
    if (unlock) live.push([name, unlock.expires])
    else delete session[name]
  }
  live.sort((a, b) => b[1] - a[1])
  for (const [name] of live.slice(MAX_UNLOCKS)) delete session[name]
}

/**
 * Give `toKey` the same unlock as `fromKey`. Copying the encrypted entry
 * keeps its expiry, so a second key can't outlive the unlock it came from.
 */
export function copyUnlock (req: Request, fromKey: string, toKey: string) {
  if (fromKey === toKey || !req.session?.[fromKey]) return
  req.session[toKey] = req.session[fromKey]
  pruneUnlocks(req.session)
}

/*
  Wrong-password limits. A password reaches the cookie only through
  unlockHandler, which first has Immich check it, so every guess is counted
  here and nowhere else can be used to test one. Two limits apply:

    per visitor   IPP_PASSWORD_MAX_ATTEMPTS per IP (IPv6: per /64) per share
    per share     IPP_PASSWORD_MAX_ATTEMPTS_PER_SHARE from all visitors together,
                  so guessing from many addresses doesn't multiply the budget

  Both count within IPP_PASSWORD_LOCKOUT_MINUTES from the first failure.
*/
const lockoutMs = () => getNumericConfigOption('ipp.passwordLockoutMinutes', 15) * 60_000
const visitorFailures = new FailureLimiter(() => getNumericConfigOption('ipp.passwordMaxAttempts', 10), lockoutMs)
const shareFailures = new FailureLimiter(() => getNumericConfigOption('ipp.passwordMaxAttemptsPerShare', 50), lockoutMs)

function visitorKey (req: Request, key: string): string {
  return addressBucket(req.ip) + ' ' + key
}

/** Seconds until this visitor may try a password for `key` again, or 0. */
function unlockWait (req: Request, key: string): number {
  return Math.max(visitorFailures.retryAfter(visitorKey(req, key)), shareFailures.retryAfter(key))
}

/** Count one wrong password for `key` from this visitor, and log when a limit is reached. */
function recordFailure (req: Request, key: string) {
  const from = req.ip || 'unknown'
  const shareLog = log.child('share')
  shareLog.warn('Invalid password for share ' + maskKey(key) + ' from ' + from)
  const minutes = getNumericConfigOption('ipp.passwordLockoutMinutes', 15)
  if (visitorFailures.fail(visitorKey(req, key))) {
    shareLog.warn('Too many wrong passwords for share ' + maskKey(key) + ' from ' + addressBucket(req.ip) + '; unlocking refused for ' + minutes + ' min')
  }
  if (shareFailures.fail(key)) {
    shareLog.warn('Too many wrong passwords for share ' + maskKey(key) + ' from all visitors; unlocking refused for everyone for ' + minutes + ' min')
  }
}

/**
 * Receive an unlock request from the password page (`POST <basePath>/share/unlock`),
 * with a JSON body `{ key, password, type }` where `type` is the URL form the
 * page was opened by: `share` (the default) or `s` for a slug.
 *
 * The password is checked with Immich before anything is stored:
 *
 *   200  accepted; the encrypted unlock is in the session cookie
 *   400  malformed body
 *   401  Immich refused the password (counted against the limits)
 *   404  no such share, or slug links are off
 *   429  locked out; `Retry-After` says for how long
 *   503  Immich could not be asked
 */
export async function unlockHandler (req: Request, res: Response): Promise<void> {
  const { key, password, type } = req.body ?? {}
  if (typeof key !== 'string' || !isKey(key) || typeof password !== 'string' || !password ||
    password.length > MAX_PASSWORD_LENGTH || (type !== undefined && type !== 'share' && type !== 's')) {
    res.status(400).send()
    return
  }
  const keyType = type === 's' ? KeyType.slug : KeyType.key
  if (slugLinksDisabled(keyType)) {
    res.status(404).send()
    return
  }

  const lookupWait = shareLookupWait(req)
  if (lookupWait > 0) {
    refuseShareLookup(res, lookupWait)
    return
  }

  const wait = unlockWait(req, key)
  if (wait > 0) {
    log.child('share').debug('Refused unlock for share ' + maskKey(key) + ' from ' + (req.ip || 'unknown') + ': locked out for ' + wait + ' s')
    res.set('Retry-After', String(wait))
    res.status(429).send()
    return
  }

  let result
  try {
    result = await fetchSharedLink(key, keyType, password)
  } catch (e) {
    log.child('share').error('Could not check a password for share ' + maskKey(key) + ' with Immich', e)
    res.status(503).send()
    return
  }
  if (!result.valid) {
    recordShareMiss(req)
    res.status(404).send()
    return
  }
  if (result.passwordRequired) {
    recordFailure(req, key)
    res.status(401).send()
    return
  }
  visitorFailures.reset(visitorKey(req, key))
  storeUnlock(req, key, password)
  res.send()
}

/**
 * A password stored at unlock time is no longer accepted (the owner changed
 * it). Answer 401 and delete the session entry, so the visitor is asked
 * again. The caller still renders the password page. Counted like any wrong
 * password, so this path can't be used to test guesses either.
 */
export function invalidPasswordResponse (req: Request, res: Response, key: string) {
  recordFailure(req, key)
  res.status(401)
  if (req.session) delete req.session[key]
}
