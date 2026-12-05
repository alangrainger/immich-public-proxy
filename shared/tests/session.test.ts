import { describe, it, expect, beforeAll, afterAll, afterEach, beforeEach, vi } from 'vitest'
import express from 'express'
import type { Server } from 'http'
import type { AddressInfo } from 'net'
import { KeyType, SharedLinkResult } from '../src/types'
import { loadConfig } from '../src/config/loader'
import { setLogLevel } from '../src/utils/log'

/*
  Immich, as far as unlocking is concerned: `hunter2` opens every share,
  `gone` is not a share, `down` makes Immich unreachable, and anything else
  is a wrong password.
*/
const fetchSharedLink = vi.fn(async (key: string, keyType: KeyType = KeyType.key, password?: string): Promise<SharedLinkResult> => {
  if (key === 'down') throw new Error('ECONNREFUSED')
  if (key === 'gone') return { valid: false }
  if (password === 'hunter2') return { valid: true, link: { key, keyType } as never }
  return { valid: true, passwordRequired: true }
})

vi.mock('../src/immich/share', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../src/immich/share')>()),
  fetchSharedLink: (...args: Parameters<typeof fetchSharedLink>) => fetchSharedLink(...args)
}))

const { copyUnlock, decodeCookie, MAX_UNLOCKS, sessionMiddleware, unlockHandler } = await import('../src/session')

/** A test app with the unlock route and a page that echoes the stored password for a key. */
async function startApp (): Promise<{ server: Server, base: string }> {
  const app = express()
  app.set('trust proxy', true)
  app.use(sessionMiddleware({ name: 'test-session' }))
  app.post('/share/unlock', express.json(), unlockHandler)
  app.get('/s/:key', decodeCookie, (req, res) => {
    if (req.password) copyUnlock(req, req.params.key, 'share-key')
    res.send(req.password ?? '')
  })
  app.get('/share/:key', decodeCookie, (req, res) => {
    res.send(req.password ?? '')
  })
  const server = await new Promise<Server>(resolve => {
    const s = app.listen(0, () => resolve(s))
  })
  return { server, base: 'http://127.0.0.1:' + (server.address() as AddressInfo).port }
}

/** A visitor with a cookie jar and an address (sent as X-Forwarded-For). */
function visitor (base: string, ip = '203.0.113.1') {
  const cookies: Record<string, string> = {}
  async function send (path: string, body?: unknown, headers: Record<string, string> = {}): Promise<Response> {
    const res = await fetch(base + path, {
      method: body ? 'POST' : 'GET',
      headers: {
        'Content-Type': 'application/json',
        'X-Forwarded-For': ip,
        Cookie: Object.entries(cookies).map(([k, v]) => k + '=' + v).join('; '),
        ...headers
      },
      body: body ? JSON.stringify(body) : undefined
    })
    for (const cookie of res.headers.getSetCookie()) {
      const [pair] = cookie.split(';')
      const i = pair.indexOf('=')
      cookies[pair.slice(0, i)] = pair.slice(i + 1)
    }
    return res
  }
  return {
    cookies,
    send,
    unlock: (key: string, password: string, type?: string) => send('/share/unlock', { key, password, type }),
    stored: async (key: string, form = 'share') => (await send('/' + form + '/' + key)).text()
  }
}

let app: { server: Server, base: string }
beforeAll(async () => { app = await startApp() })
afterAll(() => app.server.close())
beforeEach(() => {
  loadConfig({ env: {} })
  setLogLevel('error')
  fetchSharedLink.mockClear()
})

// Only a password Immich accepted may reach the cookie; every guess is counted at the unlock

describe('unlockHandler', () => {
  it('stores a password Immich accepts', async () => {
    const v = visitor(app.base)
    const res = await v.unlock('abc-DEF_123', 'hunter2')
    expect(res.status).toBe(200)
    expect(await v.stored('abc-DEF_123')).toBe('hunter2')
    expect(fetchSharedLink).toHaveBeenCalledWith('abc-DEF_123', KeyType.key, 'hunter2')
  })

  it('refuses a wrong password with 401 and stores nothing', async () => {
    const v = visitor(app.base)
    const res = await v.unlock('wrong-pw', 'guess')
    expect(res.status).toBe(401)
    expect(await v.stored('wrong-pw')).toBe('')
  })

  it('checks a slug as a slug', async () => {
    const v = visitor(app.base)
    expect((await v.unlock('my-slug', 'hunter2', 's')).status).toBe(200)
    expect(fetchSharedLink).toHaveBeenCalledWith('my-slug', KeyType.slug, 'hunter2')
  })

  it('answers 404 for a share Immich does not know, and 503 when Immich is down', async () => {
    const v = visitor(app.base)
    expect((await v.unlock('gone', 'hunter2')).status).toBe(404)
    expect((await v.unlock('down', 'hunter2')).status).toBe(503)
  })

  it('refuses malformed bodies without asking Immich', async () => {
    const v = visitor(app.base)
    const bodies: unknown[] = [
      { key: '../../etc', password: 'hunter2' },
      { key: 'a b', password: 'hunter2' },
      { key: 42, password: 'hunter2' },
      { key: 'abc', password: { nested: true } },
      { key: 'abc', password: '' },
      { key: 'abc', password: 'x'.repeat(1025) },
      { key: 'abc', password: 'hunter2', type: 'album' }
    ]
    for (const body of bodies) {
      const res = await v.send('/share/unlock', body)
      expect(res.status, JSON.stringify(body)).toBe(400)
      expect(res.headers.get('set-cookie')).toBeNull()
    }
    expect(fetchSharedLink).not.toHaveBeenCalled()
  })
})

describe('password limits', () => {
  it('locks one visitor out of a share after IPP_PASSWORD_MAX_ATTEMPTS, even for the right password', async () => {
    loadConfig({ env: { IPP_PASSWORD_MAX_ATTEMPTS: '3' } })
    const v = visitor(app.base, '198.51.100.7')
    for (let i = 0; i < 3; i++) expect((await v.unlock('lock-one', 'guess' + i)).status).toBe(401)
    const locked = await v.unlock('lock-one', 'hunter2')
    expect(locked.status).toBe(429)
    expect(Number(locked.headers.get('retry-after'))).toBeGreaterThan(800)
    expect(await v.stored('lock-one')).toBe('')
    // Immich is not asked while locked out
    expect(fetchSharedLink).toHaveBeenCalledTimes(3)

    // Another visitor, and another share, are unaffected
    expect((await visitor(app.base, '198.51.100.8').unlock('lock-one', 'hunter2')).status).toBe(200)
    expect((await v.unlock('lock-one-other', 'hunter2')).status).toBe(200)
  })

  it('counts IPv6 visitors per /64', async () => {
    loadConfig({ env: { IPP_PASSWORD_MAX_ATTEMPTS: '2' } })
    await visitor(app.base, '2001:db8:1:2::1').unlock('v6-share', 'a')
    await visitor(app.base, '2001:db8:1:2:ffff::9').unlock('v6-share', 'b')
    expect((await visitor(app.base, '2001:db8:1:2::abcd').unlock('v6-share', 'hunter2')).status).toBe(429)
    expect((await visitor(app.base, '2001:db8:1:3::1').unlock('v6-share', 'hunter2')).status).toBe(200)
  })

  it('locks a share for everyone after IPP_PASSWORD_MAX_ATTEMPTS_PER_SHARE from many addresses', async () => {
    loadConfig({ env: { IPP_PASSWORD_MAX_ATTEMPTS_PER_SHARE: '4' } })
    for (let i = 0; i < 4; i++) {
      expect((await visitor(app.base, '192.0.2.' + (i + 1)).unlock('spread', 'guess')).status).toBe(401)
    }
    expect((await visitor(app.base, '192.0.2.99').unlock('spread', 'hunter2')).status).toBe(429)
  })

  it('forgets a visitor\'s failures once they unlock', async () => {
    loadConfig({ env: { IPP_PASSWORD_MAX_ATTEMPTS: '2' } })
    const v = visitor(app.base, '198.51.100.20')
    await v.unlock('reset-share', 'typo')
    expect((await v.unlock('reset-share', 'hunter2')).status).toBe(200)
    await v.unlock('reset-share', 'typo')
    expect((await v.unlock('reset-share', 'hunter2')).status).toBe(200)
  })
})

describe('session cookie', () => {
  it('keeps at most MAX_UNLOCKS unlocks, newest first, and stays under 4 KB', async () => {
    const v = visitor(app.base)
    // The longest Immich key format, 67 characters
    const key = (i: number) => String(i).padStart(3, '0') + 'X'.repeat(64)
    for (let i = 0; i < MAX_UNLOCKS + 5; i++) {
      expect((await v.unlock(key(i), 'hunter2')).status).toBe(200)
    }
    const header = Object.entries(v.cookies).map(([k, val]) => k + '=' + val)
    for (const cookie of header) expect(cookie.length).toBeLessThan(4096)
    expect(await v.stored(key(MAX_UNLOCKS + 4))).toBe('hunter2')
    expect(await v.stored(key(0))).toBe('')
  })

  it('is Secure over HTTPS from a trusted proxy, and not over plain HTTP', async () => {
    const v = visitor(app.base)
    const https = await v.send('/share/unlock', { key: 'secure-a', password: 'hunter2' }, { 'X-Forwarded-Proto': 'https' })
    expect(https.headers.getSetCookie().join('\n')).toMatch(/; secure/i)
    const http = await visitor(app.base).unlock('secure-b', 'hunter2')
    expect(http.headers.getSetCookie().join('\n')).not.toMatch(/; secure/i)
  })
})

// Asset URLs carry the share key, so a slug unlock is copied to it and must lock again with the slug

describe('copyUnlock', () => {
  const HOUR = 60 * 60 * 1000

  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(0)
  })

  afterEach(() => vi.useRealTimers())

  async function unlockSlug (v: ReturnType<typeof visitor>) {
    await v.unlock('my-slug', 'hunter2', 's')
    return v.stored('my-slug', 's')
  }

  it('gives the share key the slug unlock', async () => {
    const v = visitor(app.base)
    expect(await unlockSlug(v)).toBe('hunter2')
    expect(await v.stored('share-key')).toBe('hunter2')
  })

  it('replaces an expired share key entry when the slug is unlocked again', async () => {
    const v = visitor(app.base)
    await unlockSlug(v)
    vi.setSystemTime(2 * HOUR)
    expect(await v.stored('share-key')).toBe('')
    expect(await unlockSlug(v)).toBe('hunter2')
    expect(await v.stored('share-key')).toBe('hunter2')
  })

  it('expires the share key with the slug unlock, not with the last copy', async () => {
    const v = visitor(app.base)
    await unlockSlug(v)
    vi.setSystemTime(0.98 * HOUR)
    expect(await v.stored('my-slug', 's')).toBe('hunter2')
    vi.setSystemTime(1.5 * HOUR)
    expect(await v.stored('share-key')).toBe('')
  })
})
