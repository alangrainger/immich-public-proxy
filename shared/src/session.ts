import crypto from 'crypto'
import cookieSession from 'cookie-session'
import dayjs from 'dayjs'
import { NextFunction, Request, Response } from 'express-serve-static-core'
import { decrypt, encrypt } from './encrypt'
import { isKey } from './immich/client'
import { log } from './utils/log'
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
  const unlock = shareKey ? liveUnlock(req.session?.[shareKey]) : undefined
  if (unlock) req.password = unlock.password
  next()
}

interface Unlock {
  password: string
  expires: string
}

function liveUnlock (entry: { iv?: unknown, cr?: unknown } | undefined): Unlock | undefined {
  if (!entry?.iv || !entry?.cr) return
  try {
    const unlock = JSON.parse(decrypt({ iv: toString(entry.iv), cr: toString(entry.cr) }))
    if (unlock?.expires && dayjs(unlock.expires) > dayjs()) return unlock
  } catch (e) { }
}

// cookie-session base64-encodes the session, so this keeps the cookie under browsers' 4096 bytes
const MAX_SESSION_JSON = 2900

/**
 * Drop expired unlocks, then the oldest ones, until the cookie fits. A browser
 * refuses a cookie over 4096 bytes but still takes the new signature cookie,
 * which then fails to verify and signs the visitor out of every share.
 */
function fitSession (session: NonNullable<Request['session']>) {
  for (const key of Object.keys(session)) {
    if (!liveUnlock(session[key])) delete session[key]
  }
  for (const key of Object.keys(session)) {
    if (JSON.stringify(session).length <= MAX_SESSION_JSON) return
    delete session[key]
  }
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
  delete req.session[key] // re-added last, so it counts as the newest
  req.session[key] = encrypt(JSON.stringify({
    password,
    expires: dayjs().add(1, 'hour').format()
  }))
  fitSession(req.session)
}

/**
 * Give `toKey` the same unlock as `fromKey`. Copying the encrypted entry
 * keeps its expiry, so a second key can't outlive the unlock it came from.
 */
export function copyUnlock (req: Request, fromKey: string, toKey: string) {
  if (!req.session?.[fromKey]) return
  req.session[toKey] = req.session[fromKey]
  fitSession(req.session)
}

/**
 * Receive an unlock request from the password page (`POST <basePath>/share/unlock`).
 * Only a share-shaped key and a string password are stored; anything else is
 * ignored, so a stray object never reaches the cookie or the Immich login.
 */
export function unlockHandler (req: Request, res: Response) {
  const { key, password } = req.body ?? {}
  if (typeof key === 'string' && isKey(key) && typeof password === 'string') storeUnlock(req, key, password)
  res.send()
}

/**
 * The visitor sent a password and Immich rejected it. Answer 401 and delete
 * the session entry, so the page doesn't keep saying "Invalid password". The
 * caller still renders the password page.
 */
export function invalidPasswordResponse (req: Request, res: Response, key: string) {
  log('Invalid password for key ' + key)
  res.status(401)
  if (req.session) delete req.session[key]
}
