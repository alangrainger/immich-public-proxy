import crypto from 'crypto'
import { describe, it, expect, beforeAll, afterAll, afterEach, beforeEach, vi } from 'vitest'
import express from 'express'
import type { Server } from 'http'
import type { AddressInfo } from 'net'
import { loadConfig } from '../src/config/loader'
import { passwordAccepted } from '../src/immich/share'
import { copyUnlock, decodeCookie, sessionMiddleware, UNLOCK_WINDOW_MS, unlockHandler } from '../src/session'

// The unlock asks Immich whether the password is right. Here every password is, unless a test says otherwise.
vi.mock('../src/immich/share', async importOriginal => ({
  ...await importOriginal<typeof import('../src/immich/share')>(),
  passwordAccepted: vi.fn(async () => true)
}))

// What the unlock limit is asked to keep in memory, one entry for each attempt
const limiterKeys = vi.hoisted(() => [] as string[])
vi.mock('../src/utils/windowBudget', async importOriginal => {
  const original = await importOriginal<typeof import('../src/utils/windowBudget')>()
  return {
    ...original,
    createWindowBudget: (opts: Parameters<typeof original.createWindowBudget>[0]) => {
      const admit = original.createWindowBudget(opts)
      return (key: string, amount?: number) => {
        limiterKeys.push(key)
        return admit(key, amount)
      }
    }
  }
})

/** An app with only the unlock route, and a function that posts a body to it. */
async function unlockServer () {
  const app = express()
  app.use(sessionMiddleware({ name: 'test-session' }))
  app.use(express.json())
  app.post('/share/unlock', unlockHandler)
  const server = await new Promise<Server>(resolve => {
    const listening = app.listen(0, () => resolve(listening))
  })
  const base = 'http://127.0.0.1:' + (server.address() as AddressInfo).port
  const unlock = (body: unknown): Promise<Response> => fetch(base + '/share/unlock', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body)
  })
  return { server, unlock }
}

// The unlock body is visitor input: only a share-shaped key and a string password may reach the cookie

describe('unlockHandler', () => {
  let server: Server
  let unlock: (body: unknown) => Promise<Response>

  beforeAll(async () => {
    ({ server, unlock } = await unlockServer())
  })

  afterEach(() => vi.mocked(passwordAccepted).mockClear())

  afterAll(() => server?.close())

  it('stores a share-shaped key with a string password', async () => {
    const res = await unlock({ key: 'abc-DEF_123', password: 'hunter2' })
    expect(res.status).toBe(200)
    expect(res.headers.get('set-cookie')).toContain('test-session=')
    expect(passwordAccepted).toHaveBeenCalledWith('key', 'abc-DEF_123', 'hunter2')
  })

  it('checks a slug as a slug', async () => {
    await unlock({ key: 'my-slug', keyType: 'slug', password: 'hunter2' })
    expect(passwordAccepted).toHaveBeenCalledWith('slug', 'my-slug', 'hunter2')
  })

  it('checks a slug with any characters, as Immich allows them', async () => {
    const res = await unlock({ key: 'new zealand 字😀', keyType: 'slug', password: 'hunter2' })
    expect(res.headers.get('set-cookie')).toContain('test-session=')
    expect(passwordAccepted).toHaveBeenCalledWith('slug', 'new zealand 字😀', 'hunter2')
  })

  it('never sends a malformed body to Immich', async () => {
    await unlock({ key: 'new zealand', password: 'hunter2' })
    await unlock({ key: '', keyType: 'slug', password: 'hunter2' })
    await unlock({ key: '../../etc', password: 'hunter2' })
    await unlock({ key: 'abc', password: { nested: true } })
    await unlock({ key: 'abc', password: '' })
    expect(passwordAccepted).not.toHaveBeenCalled()
  })

  it('ignores a key that is not share-shaped', async () => {
    for (const key of ['../../etc', '__proto__', 'a b', '', 42, { k: 1 }]) {
      const res = await unlock({ key, password: 'hunter2' })
      expect(res.status).toBe(200)
      expect(res.headers.get('set-cookie')).toBeNull()
    }
  })

  it('ignores a password that is not a string', async () => {
    for (const password of [{ nested: true }, ['a'], 42, null, undefined]) {
      const res = await unlock({ key: 'abc', password })
      expect(res.status).toBe(200)
      expect(res.headers.get('set-cookie')).toBeNull()
    }
  })
})

// A wrong password is never stored, and an address gets only so many of them for one share

describe('unlock limit', () => {
  let server: Server
  let unlock: (body: unknown) => Promise<Response>

  beforeAll(async () => {
    ({ server, unlock } = await unlockServer())
  })

  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.mocked(passwordAccepted).mockImplementation(async (_keyType, _key, password) => password === 'right')
  })

  afterEach(() => {
    vi.useRealTimers()
    vi.mocked(passwordAccepted).mockImplementation(async () => true)
    delete process.env.CONFIG
    loadConfig()
  })

  afterAll(() => server?.close())

  // The default of `ipp.unlockRateLimit`. The keys have 8 characters, so no two decode to the same bytes.
  const LIMIT = 50
  const wrong = (key: string, times: number) => Promise.all(Array.from({ length: times }, () => unlock({ key, password: 'wrong' })))

  it('answers 401 for a wrong password and stores nothing', async () => {
    const res = await unlock({ key: 'limit-aa', password: 'wrong' })
    expect(res.status).toBe(401)
    expect(res.headers.get('set-cookie')).toBeNull()
  })

  it('refuses any password after the limit of wrong ones, even a right one, until the window has passed', async () => {
    expect((await wrong('limit-bb', LIMIT)).map(res => res.status)).toEqual(Array(LIMIT).fill(401))
    const refused = await unlock({ key: 'limit-bb', password: 'right' })
    expect(refused.status).toBe(429)
    expect(refused.headers.get('retry-after')).toBe(String(UNLOCK_WINDOW_MS / 1000))
    expect(refused.headers.get('set-cookie')).toBeNull()

    vi.setSystemTime(Date.now() + UNLOCK_WINDOW_MS)
    expect((await unlock({ key: 'limit-bb', password: 'right' })).status).toBe(200)
  })

  it('does not count a right password', async () => {
    for (let n = 0; n < 15; n++) expect((await unlock({ key: 'limit-cc', password: 'right' })).status).toBe(200)
    expect((await wrong('limit-cc', LIMIT)).every(res => res.status === 401)).toBe(true)
  })

  it('counts each share on its own', async () => {
    await wrong('limit-dd', LIMIT)
    expect((await unlock({ key: 'limit-dd', password: 'right' })).status).toBe(429)
    expect((await unlock({ key: 'limit-ee', password: 'right' })).status).toBe(200)
  })

  /*
    Immich issues a key as 50 random bytes in base64url, and finds the share by
    those bytes. The last of the 67 characters has two unused bits, so the key
    has four base64url spellings, and its 100-character hex form takes each
    letter in either case. Each spelling must take from the one count.
  */
  function spellings () {
    const bytes = crypto.randomBytes(50)
    const issued = bytes.toString('base64url')
    const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_'
    const last = alphabet.indexOf(issued.at(-1)!) & ~3
    const base64 = [0, 1, 2, 3].map(bits => issued.slice(0, -1) + alphabet[last | bits])
    const hex = bytes.toString('hex')
    const mixed = [...hex].map((c, i) => i % 2 ? c.toUpperCase() : c).join('')
    const all = [...base64, hex, hex.toUpperCase(), mixed]
    for (const key of all) expect(Buffer.from(key, key.length === 100 ? 'hex' : 'base64url')).toEqual(bytes)
    expect(new Set(all).size).toBe(all.length)
    return all
  }

  it('counts every spelling of a key as one share', async () => {
    const all = spellings()
    const guesses = Array.from({ length: LIMIT }, (_, n) => unlock({ key: all[n % all.length], password: 'wrong' }))
    expect((await Promise.all(guesses)).every(res => res.status === 401)).toBe(true)
    for (const key of all) expect((await unlock({ key, password: 'right' })).status).toBe(429)
    expect((await unlock({ key: spellings()[0], password: 'right' })).status).toBe(200)
  })

  it('counts a slug apart from a key with the same string', async () => {
    await Promise.all(Array.from({ length: LIMIT }, () => unlock({ key: 'limit-ii', keyType: 'slug', password: 'wrong' })))
    expect((await unlock({ key: 'limit-ii', keyType: 'slug', password: 'right' })).status).toBe(429)
    expect((await unlock({ key: 'limit-ii', password: 'right' })).status).toBe(200)
  })

  // The key is visitor input of up to the body limit, and the limit keeps 20,000 entries
  it('keeps no more memory for a long key than for a short one', async () => {
    const long = 'k'.repeat(90_000)
    limiterKeys.length = 0
    for (const key of ['k', 'a' + long, 'b' + long]) await unlock({ key, password: 'wrong' })
    expect(limiterKeys).toHaveLength(3)
    expect(new Set(limiterKeys).size).toBe(3)
    for (const kept of limiterKeys) expect(kept.length).toBe(limiterKeys[0].length)
    expect(limiterKeys[0].length).toBeLessThan(100)
  })

  it('takes a lower limit from ipp.unlockRateLimit', async () => {
    process.env.CONFIG = JSON.stringify({ ipp: { unlockRateLimit: 3 } })
    loadConfig()
    expect((await wrong('limit-hh', 4)).map(res => res.status).sort()).toEqual([401, 401, 401, 429])
  })

  it('has no limit when ipp.unlockRateLimit is 0', async () => {
    process.env.CONFIG = JSON.stringify({ ipp: { unlockRateLimit: 0 } })
    loadConfig()
    expect((await wrong('limit-ff', LIMIT + 10)).every(res => res.status === 401)).toBe(true)
  })

  it('refuses a slug when slug links are off', async () => {
    process.env.CONFIG = JSON.stringify({ ipp: { allowSlugLinks: false } })
    loadConfig()
    expect((await unlock({ key: 'limit-gg', keyType: 'slug', password: 'right' })).status).toBe(401)
    expect((await unlock({ key: 'limit-gg', password: 'right' })).status).toBe(200)
  })
})

/** A request with the browser's cookie handling: a cookie over 4096 bytes is refused. */
async function request (base: string, cookies: Record<string, string>, path: string, body?: unknown): Promise<string> {
  const res = await fetch(base + path, {
    method: body ? 'POST' : 'GET',
    headers: {
      'Content-Type': 'application/json',
      Cookie: Object.entries(cookies).map(([k, v]) => k + '=' + v).join('; ')
    },
    body: body ? JSON.stringify(body) : undefined
  })
  for (const cookie of res.headers.getSetCookie()) {
    const [pair] = cookie.split(';')
    const i = pair.indexOf('=')
    expect(pair.length).toBeLessThanOrEqual(4096)
    cookies[pair.slice(0, i)] = pair.slice(i + 1)
  }
  return res.text()
}

// Asset URLs carry the share key, so a slug unlock is copied to it and must lock again with the slug

describe('copyUnlock', () => {
  const HOUR = 60 * 60 * 1000
  let server: Server
  let base: string
  let cookies: Record<string, string>

  beforeAll(async () => {
    const app = express()
    app.use(sessionMiddleware({ name: 'test-session' }))
    app.use(express.json())
    app.post('/share/unlock', unlockHandler)
    app.get('/s/:key', decodeCookie, (req, res) => {
      if (req.password) copyUnlock(req, req.params.key, 'share-key')
      res.send(req.password ?? '')
    })
    app.get('/share/:key', decodeCookie, (req, res) => {
      res.send(req.password ?? '')
    })
    await new Promise<void>(resolve => {
      server = app.listen(0, resolve)
    })
    base = 'http://127.0.0.1:' + (server.address() as AddressInfo).port
  })

  beforeEach(() => {
    cookies = {}
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(0)
  })

  afterEach(() => vi.useRealTimers())

  afterAll(() => server?.close())

  const send = (path: string, body?: unknown) => request(base, cookies, path, body)

  async function unlockSlug () {
    await send('/share/unlock', { key: 'my-slug', password: 'hunter2' })
    return send('/s/my-slug')
  }

  it('gives the share key the slug unlock', async () => {
    expect(await unlockSlug()).toBe('hunter2')
    expect(await send('/share/share-key')).toBe('hunter2')
  })

  it('replaces an expired share key entry when the slug is unlocked again', async () => {
    await unlockSlug()
    vi.setSystemTime(2 * HOUR)
    expect(await send('/share/share-key')).toBe('')
    expect(await unlockSlug()).toBe('hunter2')
    expect(await send('/share/share-key')).toBe('hunter2')
  })

  it('expires the share key with the slug unlock, not with the last copy', async () => {
    await unlockSlug()
    vi.setSystemTime(0.98 * HOUR)
    expect(await send('/s/my-slug')).toBe('hunter2')
    vi.setSystemTime(1.5 * HOUR)
    expect(await send('/share/share-key')).toBe('')
  })
})

// A browser refuses a cookie over 4096 bytes and keeps the new signature, which locks every share

describe('session size', () => {
  const HOUR = 60 * 60 * 1000
  let server: Server
  let base: string
  let cookies: Record<string, string>

  beforeAll(async () => {
    const app = express()
    app.use(sessionMiddleware({ name: 'test-session' }))
    app.use(express.json())
    app.post('/share/unlock', unlockHandler)
    app.get('/share/:key', decodeCookie, (req, res) => {
      res.send(req.password ?? '')
    })
    await new Promise<void>(resolve => {
      server = app.listen(0, resolve)
    })
    base = 'http://127.0.0.1:' + (server.address() as AddressInfo).port
  })

  beforeEach(() => {
    cookies = {}
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(0)
  })

  afterEach(() => vi.useRealTimers())

  afterAll(() => server?.close())

  const send = (path: string, body?: unknown) => request(base, cookies, path, body)
  const shareKey = (n: number) => 'share-key-' + n + '-' + 'x'.repeat(50)

  it('forgets the oldest unlocks instead of outgrowing the cookie', async () => {
    for (let n = 0; n < 20; n++) await send('/share/unlock', { key: shareKey(n), password: 'password-' + n })
    expect(await send('/share/' + shareKey(19))).toBe('password-19')
    expect(await send('/share/' + shareKey(15))).toBe('password-15')
    expect(await send('/share/' + shareKey(0))).toBe('')
  })

  it('counts the bytes of a slug, not its characters', async () => {
    const slug = (n: number) => n + '-' + '字'.repeat(100)
    for (let n = 0; n < 20; n++) await send('/share/unlock', { key: slug(n), keyType: 'slug', password: 'password-' + n })
    expect(await send('/share/' + encodeURIComponent(slug(19)))).toBe('password-19')
  })

  it('drops expired unlocks when storing a new one', async () => {
    await send('/share/unlock', { key: shareKey(0), password: 'hunter2' })
    const oneUnlock = cookies['test-session'].length
    for (let n = 1; n < 8; n++) await send('/share/unlock', { key: shareKey(n), password: 'hunter2' })
    vi.setSystemTime(2 * HOUR)
    await send('/share/unlock', { key: shareKey(8), password: 'hunter2' })
    expect(cookies['test-session'].length).toBe(oneUnlock)
  })
})
