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
  const i = shareKey ? req.session?.k?.[keyId(shareKey)] : undefined
  const unlock = typeof i === 'number' ? liveUnlock(req.session?.p?.[i]) : undefined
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

type Session = NonNullable<Request['session']>

// The session stores each distinct password once, in `p`, and maps a short hash
// of each unlocked share key to it, in `k`: shares with one password cost ~13
// bytes each instead of a full entry. A 48-bit hash collision between two shares
// would only send Immich the wrong password.
function keyId (key: string) {
  return crypto.createHash('sha256').update(key).digest('base64url').slice(0, 8)
}

function loadUnlocks (session: Session) {
  return {
    unlocks: (Array.isArray(session.p) ? session.p.map(liveUnlock) : []) as Array<Unlock | undefined>,
    ids: { ...session.k } as Record<string, number>
  }
}

/**
 * Drop expired unlocks, then the oldest ones, until the cookie fits. A browser
 * refuses a cookie over 4096 bytes but still takes the new signature cookie,
 * which then fails to verify and signs the visitor out of every share.
 */
function saveUnlocks (session: Session, { unlocks, ids }: ReturnType<typeof loadUnlocks>) {
  const live = Object.entries(ids).filter(([, i]) => unlocks[i])
  while (true) {
    const used = [...new Set(live.map(([, i]) => i))]
    session.p = used.map(i => encrypt(JSON.stringify(unlocks[i])))
    session.k = Object.fromEntries(live.map(([id, i]) => [id, used.indexOf(i)]))
    if (JSON.stringify(session).length <= MAX_SESSION_JSON || !live.length) return
    live.shift()
  }
}

/**
 * Store a share password in the session cookie as an encrypted payload which
 * expires in 1 hour. After that time, the visitor will need to provide the
 * password again. Entering the same password for another share renews it for
 * every share it unlocked.
 *
 * The data is encrypted/decrypted on the server as a db-less way of
 * managing user session data. The data is provided to the server by the
 * user's browser in its encrypted state.
 */
export function storeUnlock (req: Request, key: string, password: string) {
  if (!req.session) return
  const state = loadUnlocks(req.session)
  let i = state.unlocks.findIndex(unlock => unlock?.password === password)
  if (i === -1) i = state.unlocks.push(undefined) - 1
  state.unlocks[i] = { password, expires: dayjs().add(1, 'hour').format() }
  delete state.ids[keyId(key)] // re-added last, so it counts as the newest
  state.ids[keyId(key)] = i
  saveUnlocks(req.session, state)
}

/**
 * Give `toKey` the same unlock as `fromKey`. Both point to one password
 * entry, so a second key can't outlive the unlock it came from.
 */
export function copyUnlock (req: Request, fromKey: string, toKey: string) {
  if (!req.session) return
  const state = loadUnlocks(req.session)
  const i = state.ids[keyId(fromKey)]
  if (typeof i !== 'number' || !state.unlocks[i] || state.ids[keyId(toKey)] === i) return
  state.ids[keyId(toKey)] = i
  saveUnlocks(req.session, state)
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
  if (!req.session) return
  const state = loadUnlocks(req.session)
  delete state.ids[keyId(key)]
  saveUnlocks(req.session, state)
}
