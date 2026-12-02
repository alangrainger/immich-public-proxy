import crypto from 'crypto'
import cookieSession from 'cookie-session'
import dayjs from 'dayjs'
import { NextFunction, Request, Response } from 'express-serve-static-core'
import { decrypt, encrypt } from './encrypt'
import { isKey } from './immich/client'
import { log } from './utils/log'
import { getNumericConfigOption } from './config/access'
import { FailureLimiter } from './utils/failureLimiter'
import { maskKey } from './utils/mask'
import { toString } from './utils/text'

// Extend the Request type with a `password` property
declare module 'express-serve-static-core' {
  interface Request {
    password?: string;
  }
}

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
 */
export function sessionMiddleware ({ name, path = '/' }: SessionOptions) {
  return cookieSession({
    name,
    path,
    httpOnly: true,
    sameSite: 'lax',
    secret: crypto.randomBytes(32).toString('base64url')
  })
}

/**
 * Middleware to decode the encrypted data stored in the session cookie
 */
export function decodeCookie (req: Request, _res: Response, next: NextFunction) {
  const shareKey = req.params.key
  const session = typeof shareKey === 'string' ? req.session?.[shareKey] : undefined
  if (shareKey && session?.iv && session?.cr) {
    try {
      const payload = JSON.parse(decrypt({
        iv: toString(session.iv),
        cr: toString(session.cr)
      }))
      if (payload?.expires && dayjs(payload.expires) > dayjs()) {
        req.password = payload.password
      }
    } catch (e) { }
  }
  next()
}

/**
 * Store a share password in the session cookie as an encrypted payload which
 * expires in 1 hour. After that time, the visitor will need to provide the
 * password again.
 *
 * The data is encrypted/decrypted on the server as a db-less way of
 * managing user session data. The data is provided to the server by the
 * user's browser in its encrypted state.
 */
export function storeUnlock (req: Request, key: string, password: string) {
  if (!req.session) return
  req.session[key] = encrypt(JSON.stringify({
    password,
    expires: dayjs().add(1, 'hour').format()
  }))
}

/**
 * Give `toKey` the same unlock as `fromKey`. Copying the encrypted entry
 * keeps its expiry, so a second key can't outlive the unlock it came from.
 */
export function copyUnlock (req: Request, fromKey: string, toKey: string) {
  if (req.session?.[fromKey]) req.session[toKey] = req.session[fromKey]
}

/**
 * Receive an unlock request from the password page (`POST <basePath>/share/unlock`).
 * Only a share-shaped key and a string password are stored; anything else is
 * ignored, so a stray object never reaches the cookie or the Immich login.
 */
export function unlockHandler (req: Request, res: Response) {
  const { key, password } = req.body ?? {}
  if (typeof key === 'string' && isKey(key) && typeof password === 'string') {
    const wait = passwordFailures.retryAfter(failureKey(req, key))
    if (wait > 0) {
      log.child('share').debug('Refused unlock for share ' + maskKey(key) + ' from ' + (req.ip || 'unknown') + ': locked out for ' + wait + ' s')
      res.set('Retry-After', String(wait))
      res.status(429).send()
      return
    }
    storeUnlock(req, key, password)
  }
  res.send()
}

/*
  Wrong-password limiter. Every guess has to pass through unlockHandler: the
  session cookie is signed with a per-process secret, so a visitor can't
  write a password into it any other way. Failures are counted where Immich
  rejects the password (invalidPasswordResponse), per visitor IP and share.
*/
const passwordFailures = new FailureLimiter(
  () => getNumericConfigOption('ipp.passwordMaxAttempts', 10),
  () => getNumericConfigOption('ipp.passwordLockoutMinutes', 15) * 60_000
)

function failureKey (req: Request, key: string): string {
  return (req.ip || 'unknown') + ' ' + key
}

/**
 * The visitor sent a password and Immich rejected it. Answer 401 and delete
 * the session entry, so the page doesn't keep saying "Invalid password". The
 * caller still renders the password page.
 */
export function invalidPasswordResponse (req: Request, res: Response, key: string) {
  const from = req.ip || 'unknown'
  log.child('share').warn('Invalid password for share ' + maskKey(key) + ' from ' + from)
  if (passwordFailures.fail(failureKey(req, key))) {
    log.child('share').warn('Too many wrong passwords for share ' + maskKey(key) + ' from ' + from + '; unlocking refused for ' +
      getNumericConfigOption('ipp.passwordLockoutMinutes', 15) + ' min')
  }
  res.status(401)
  if (req.session) delete req.session[key]
}
