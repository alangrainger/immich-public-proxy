import { describe, it, expect, afterEach, vi } from 'vitest'
import express from 'express'
import type { AddressInfo } from 'net'
import { loadConfig } from '../src/config/loader'
import { getConfigOption } from '../src/config/access'
import { DEFAULT_CSP } from '../src/config/schema'
import { FailureLimiter } from '../src/utils/failureLimiter'
import { contentSecurityPolicy, securityHeaders } from '../src/runtime'
import { invalidPasswordResponse, unlockHandler } from '../src/session'
import { setLogLevel } from '../src/utils/log'

afterEach(() => {
  vi.restoreAllMocks()
  loadConfig({ env: {} })
  setLogLevel('info')
})

const KEY = 'AbCdEfGhIjKlMnOpQrStUvWxYz0123456789-_AbCdEfGhIjKlMnOpQrStUvWxYz012'

describe('IPP_TRUST_PROXY', () => {
  it('defaults to private ranges and parses every accepted form', () => {
    loadConfig({ env: {} })
    expect(getConfigOption('ipp.trustProxy')).toBe('loopback, linklocal, uniquelocal')
    const cases: Array<[string, unknown]> = [
      ['false', false], ['true', true], ['2', 2], ['0', 0],
      ['loopback,10.89.0.0/16', 'loopback, 10.89.0.0/16'],
      ['uniquelocal, fd00::/8', 'uniquelocal, fd00::/8']
    ]
    for (const [raw, value] of cases) {
      loadConfig({ env: { IPP_TRUST_PROXY: raw } })
      expect(getConfigOption('ipp.trustProxy'), raw).toEqual(value)
    }
  })

  it('rejects a typo instead of handing it to Express', () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    loadConfig({ env: { IPP_TRUST_PROXY: 'loopbak' } })
    expect(getConfigOption('ipp.trustProxy')).toBe('loopback, linklocal, uniquelocal')
  })
})

describe('content security policy', () => {
  it('uses the strict default, without inline scripts', () => {
    loadConfig({ env: {} })
    expect(contentSecurityPolicy()).toBe(DEFAULT_CSP)
    expect(DEFAULT_CSP).toContain("script-src 'self';")
    expect(DEFAULT_CSP).not.toMatch(/script-src[^;]*unsafe-inline/)
  })

  it('swaps frame-ancestors for pages that must never be framed', () => {
    loadConfig({ env: {} })
    const csp = contentSecurityPolicy("'none'")
    expect(csp).toContain("frame-ancestors 'none'")
    expect(csp).not.toContain("frame-ancestors 'self'")
    expect(csp).toContain("script-src 'self'")
  })

  it('can be replaced or turned off, keeping framing protection where asked', () => {
    loadConfig({ env: { IPP_CONTENT_SECURITY_POLICY: "default-src 'self'" } })
    expect(contentSecurityPolicy()).toBe("default-src 'self'")
    loadConfig({ env: { IPP_CONTENT_SECURITY_POLICY: 'false' } })
    expect(contentSecurityPolicy()).toBe('')
    expect(contentSecurityPolicy("'none'")).toBe("frame-ancestors 'none'")
  })
})

/** Spin up an express app on a random port, run `fn`, close it. */
async function withServer (configure: (app: express.Express) => void, fn: (base: string) => Promise<void>) {
  const app = express()
  configure(app)
  const server = app.listen(0)
  await new Promise(resolve => server.once('listening', resolve))
  try {
    await fn('http://127.0.0.1:' + (server.address() as AddressInfo).port)
  } finally {
    server.close()
  }
}

describe('securityHeaders middleware', () => {
  it('sets the baseline headers on every response', async () => {
    loadConfig({ env: {} })
    await withServer(app => {
      app.use(securityHeaders(app))
      app.get('/x', (_req, res) => { res.send('ok') })
    }, async base => {
      const res = await fetch(base + '/x')
      expect(res.headers.get('x-content-type-options')).toBe('nosniff')
      expect(res.headers.get('referrer-policy')).toBe('same-origin')
      expect(res.headers.get('cross-origin-opener-policy')).toBe('same-origin')
      expect(res.headers.get('x-frame-options')).toBe('SAMEORIGIN')
      expect(res.headers.get('content-security-policy')).toBe(DEFAULT_CSP)
    })
  })

  it('takes the visitor IP from X-Forwarded-For only from a trusted proxy', async () => {
    let seen = ''
    const run = async (env: Record<string, string>) => {
      loadConfig({ env })
      await withServer(app => {
        app.use(securityHeaders(app))
        app.get('/ip', (req, res) => { seen = req.ip || ''; res.send() })
      }, async base => {
        await fetch(base + '/ip', { headers: { 'X-Forwarded-For': '1.2.3.4, 203.0.113.9' } })
      })
    }
    // 127.0.0.1 is loopback, so trusted by default: the rightmost untrusted hop wins,
    // which ignores anything the visitor wrote into the header themselves
    await run({})
    expect(seen).toBe('203.0.113.9')
    await run({ IPP_TRUST_PROXY: 'false' })
    expect(seen).toMatch(/127\.0\.0\.1$/)
  })
})

describe('FailureLimiter', () => {
  it('locks out after the limit within the window, then resets', () => {
    let now = 0
    const limiter = new FailureLimiter(() => 3, () => 60_000, 100, () => now)
    expect(limiter.retryAfter('a')).toBe(0)
    expect(limiter.fail('a')).toBe(false)
    expect(limiter.fail('a')).toBe(false)
    expect(limiter.fail('a')).toBe(true)
    expect(limiter.retryAfter('a')).toBe(60)
    expect(limiter.retryAfter('b')).toBe(0)
    now = 30_000
    expect(limiter.retryAfter('a')).toBe(30)
    now = 60_000
    expect(limiter.retryAfter('a')).toBe(0)
  })

  it('is off at a limit of 0, and stays bounded in size', () => {
    const off = new FailureLimiter(() => 0, () => 1000)
    for (let i = 0; i < 5; i++) off.fail('a')
    expect(off.retryAfter('a')).toBe(0)

    const small = new FailureLimiter(() => 1, () => 60_000, 2)
    small.fail('a')
    small.fail('b')
    small.fail('c')
    expect(small.retryAfter('a')).toBe(0)
    expect(small.retryAfter('c')).toBeGreaterThan(0)
  })
})

describe('share password lockout', () => {
  function fakeRes () {
    const res = {
      statusCode: 200,
      headers: {} as Record<string, string>,
      status (code: number) { this.statusCode = code; return this },
      set (name: string, value: string) { this.headers[name] = value; return this },
      send () { return this }
    }
    return res
  }

  it('refuses to store a password once one visitor has too many wrong ones for a share', () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    loadConfig({ env: { IPP_PASSWORD_MAX_ATTEMPTS: '3' } })
    const visitor = { ip: '198.51.100.7', session: {} as Record<string, unknown>, body: { key: KEY, password: 'guess' } }
    const other = { ip: '198.51.100.8', session: {} as Record<string, unknown>, body: { key: KEY, password: 'guess' } }

    for (let i = 0; i < 3; i++) {
      const res = fakeRes()
      unlockHandler(visitor as never, res as never)
      expect(res.statusCode).toBe(200)
      invalidPasswordResponse(visitor as never, fakeRes() as never, KEY)
    }

    const locked = fakeRes()
    visitor.session = {}
    unlockHandler(visitor as never, locked as never)
    expect(locked.statusCode).toBe(429)
    expect(Number(locked.headers['Retry-After'])).toBeGreaterThan(800)
    expect(visitor.session[KEY]).toBeUndefined()

    // Another visitor is unaffected
    const fine = fakeRes()
    unlockHandler(other as never, fine as never)
    expect(fine.statusCode).toBe(200)
  })
})
