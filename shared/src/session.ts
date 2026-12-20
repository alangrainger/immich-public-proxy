import crypto from 'crypto'
import cookieSession from 'cookie-session'
import dayjs from 'dayjs'
import { NextFunction, Request, Response } from 'express-serve-static-core'
import { getNumericConfigOption } from './config/access'
import { decrypt, encrypt } from './encrypt'
import { asyncHandler } from './http'
import { isKey } from './immich/client'
import { passwordAccepted, slugLinksDisabled } from './immich/share'
import { KeyType } from './types'
import { log } from './utils/log'
import { toString } from './utils/text'
import { createWindowBudget } from './utils/windowBudget'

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
const MAX_SESSION_BYTES = 2900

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
    if (Buffer.byteLength(JSON.stringify(session)) <= MAX_SESSION_BYTES) return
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

/** The window that `ipp.unlockRateLimit` counts wrong passwords in. */
export const UNLOCK_WINDOW_MS = 10 * 60_000

/*
  Wrong passwords per visitor address and share. The address is the reverse
  proxy's unless `ipp.trustProxy` is set, and the limit then covers every
  visitor of the share together, which is why the default of 50 leaves room
  for the typos of a crowd. The key cap is high because an entry pushed out by
  a flood of other keys gives its address a fresh window.
*/
const unlockLimit = createWindowBudget({
  limit: () => getNumericConfigOption('ipp.unlockRateLimit', 50),
  windowMs: UNLOCK_WINDOW_MS,
  maxKeys: 20_000
})

/**
 * The entry of the unlock limit for a visitor address and a share. A hash,
 * because the key is visitor input of up to the size of the request body, and
 * the limit keeps one entry in memory for each address and share.
 *
 * Immich finds a share key by its bytes, and many spellings decode to the
 * same bytes: the unused bits of the last base64url character, and the case
 * of each hex letter. A key is thus counted by its bytes, decoded as Immich
 * decodes it, so every spelling of one key shares one count. Immich matches a
 * slug exactly, so a slug is counted by its string. The key type is part of
 * the hash, so a slug never shares a count with a key.
 */
const unlockLimitKey = (address: string | undefined, key: string, keyType: KeyType) => {
  const share = keyType === KeyType.key
    ? Buffer.from(key, key.length === 100 ? 'hex' : 'base64url').toString('hex')
    : key
  return crypto.createHash('sha256').update(JSON.stringify([address, keyType, share])).digest('base64')
}

/**
 * Receive an unlock request from the password page (`POST <basePath>/share/unlock`).
 * The password is checked against Immich here, and stored only when Immich
 * accepts it. This is the one place a password can enter the cookie, so the
 * limit on wrong passwords is here too: 401 for a wrong one, and 429 with
 * `Retry-After` once an address has sent too many for one share.
 *
 * Only a share-shaped key and a string password get that far; anything else is
 * ignored, so a stray object never reaches the cookie or the Immich login.
 */
export const unlockHandler = asyncHandler(async (req: Request, res: Response) => {
  const { key, password, keyType: type } = req.body ?? {}
  const keyType = type === KeyType.slug ? KeyType.slug : KeyType.key
  if (typeof key !== 'string' || !isKey(key, keyType) || typeof password !== 'string' || !password) {
    res.send()
    return
  }

  // Taken before the check and given back on success, so parallel guesses cannot overshoot the limit
  const attempt = unlockLimit(unlockLimitKey(req.ip, key, keyType))
  if (!attempt.ok) {
    log('Refused an unlock for key ' + key + ': too many wrong passwords')
    res.set('Retry-After', String(attempt.retryAfterSeconds))
    res.status(429).send()
    return
  }
  if (slugLinksDisabled(keyType) || !(await passwordAccepted(keyType, key, password))) {
    log('Invalid password for key ' + key)
    res.status(401).send()
    return
  }
  attempt.release()
  storeUnlock(req, key, password)
  res.send()
})

/**
 * The visitor's cookie holds a password that Immich now rejects, for example
 * because the owner changed it. Answer 401 and delete the session entry, so
 * the page doesn't keep saying "Invalid password". The caller still renders
 * the password page.
 */
export function invalidPasswordResponse (req: Request, res: Response, key: string) {
  log('Invalid password for key ' + key)
  res.status(401)
  if (req.session) delete req.session[key]
}
