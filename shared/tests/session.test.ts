import { describe, it, expect, beforeAll, afterAll, afterEach, beforeEach, vi } from 'vitest'
import express from 'express'
import type { Server } from 'http'
import type { AddressInfo } from 'net'
import { copyUnlock, decodeCookie, invalidPasswordResponse, sessionMiddleware, unlockHandler } from '../src/session'

// The unlock body is visitor input: only a share-shaped key and a string password may reach the cookie

describe('unlockHandler', () => {
  let server: Server
  let base: string

  beforeAll(async () => {
    const app = express()
    app.use(sessionMiddleware({ name: 'test-session' }))
    app.use(express.json())
    app.post('/share/unlock', unlockHandler)
    await new Promise<void>(resolve => {
      server = app.listen(0, resolve)
    })
    base = 'http://127.0.0.1:' + (server.address() as AddressInfo).port
  })

  afterAll(() => server?.close())

  async function unlock (body: unknown): Promise<Response> {
    return fetch(base + '/share/unlock', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body)
    })
  }

  it('stores a share-shaped key with a string password', async () => {
    const res = await unlock({ key: 'abc-DEF_123', password: 'hunter2' })
    expect(res.status).toBe(200)
    expect(res.headers.get('set-cookie')).toContain('test-session=')
  })

  it('ignores a key that is not share-shaped', async () => {
    for (const key of ['../../etc', 'a b', '', 42, { k: 1 }]) {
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
    app.get('/reject/:key', (req, res) => {
      invalidPasswordResponse(req, res, req.params.key)
      res.send()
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
  const unlock = (key: string, password: string) => send('/share/unlock', { key, password })
  const shareKey = (n: number) => 'share-key-' + n + '-' + 'x'.repeat(50)

  it('forgets the oldest unlocks instead of outgrowing the cookie', async () => {
    for (let n = 0; n < 20; n++) await send('/share/unlock', { key: shareKey(n), password: 'password-' + n })
    expect(await send('/share/' + shareKey(19))).toBe('password-19')
    expect(await send('/share/' + shareKey(15))).toBe('password-15')
    expect(await send('/share/' + shareKey(0))).toBe('')
  })

  it('drops expired unlocks when storing a new one', async () => {
    await send('/share/unlock', { key: shareKey(0), password: 'hunter2' })
    const oneUnlock = cookies['test-session'].length
    for (let n = 1; n < 8; n++) await send('/share/unlock', { key: shareKey(n), password: 'hunter2' })
    vi.setSystemTime(2 * HOUR)
    await send('/share/unlock', { key: shareKey(8), password: 'hunter2' })
    expect(cookies['test-session'].length).toBe(oneUnlock)
  })

  it('keeps 200 shares with one password unlocked', async () => {
    for (let n = 0; n < 200; n++) await unlock(shareKey(n), 'hunter2')
    for (let n = 0; n < 200; n++) expect(await send('/share/' + shareKey(n))).toBe('hunter2')
  })

  it('gives each share its own password', async () => {
    await unlock('a', 'one')
    await unlock('b', 'two')
    await unlock('c', 'one')
    expect(await send('/share/a')).toBe('one')
    expect(await send('/share/b')).toBe('two')
    expect(await send('/share/c')).toBe('one')
  })

  it('renews every share of a password when it is entered again', async () => {
    await unlock('a', 'hunter2')
    vi.setSystemTime(0.5 * HOUR)
    await unlock('b', 'hunter2')
    vi.setSystemTime(1.2 * HOUR)
    expect(await send('/share/a')).toBe('hunter2')
  })

  it('drops a rejected password for that share only', async () => {
    await unlock('a', 'hunter2')
    await unlock('b', 'hunter2')
    await send('/reject/a')
    expect(await send('/share/a')).toBe('')
    expect(await send('/share/b')).toBe('hunter2')
  })

  it('stores a key named like an object property as any other key', async () => {
    await unlock('__proto__', 'hunter2')
    expect(await send('/share/__proto__')).toBe('hunter2')
    expect(await send('/share/toString')).toBe('')
  })
})
