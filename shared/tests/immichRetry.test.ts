import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { connectionHint, enforceMinimumImmichVersion, request } from '../src/immich/client'
import { setLogLevel } from '../src/utils/log'

// Connection retry, outage logging and the startup wait loop.

function refused () {
  return Object.assign(new TypeError('fetch failed'), { cause: Object.assign(new Error('connect ECONNREFUSED 192.168.1.39:2283'), { code: 'ECONNREFUSED' }) })
}

function jsonResponse (body: unknown, status = 200) {
  return {
    status,
    headers: { get: (h: string) => (h.toLowerCase() === 'content-type' ? 'application/json' : null) },
    json: async () => body,
    text: async () => JSON.stringify(body)
  }
}

let lines: string[]

beforeEach(() => {
  process.env.IMMICH_URL = 'http://immich.test'
  lines = []
  setLogLevel('info')
  for (const fn of ['log', 'warn', 'error'] as const) {
    vi.spyOn(console, fn).mockImplementation((l: string) => { lines.push(l) })
  }
  vi.useFakeTimers()
})

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

/** Settle an outage left over from a previous test so each starts from "reachable". */
async function resetState () {
  vi.stubGlobal('fetch', vi.fn(async () => jsonResponse({})))
  await request('/server/ping')
  lines.length = 0
}

describe('connectionHint', () => {
  it('explains a refused connection without blaming DNS or curl', () => {
    const hint = connectionHint(refused())
    expect(hint).toMatch(/refused/i)
    expect(hint).not.toMatch(/curl/i)
  })

  it('points at DNS for a failed lookup', () => {
    const e = Object.assign(new TypeError('fetch failed'), { cause: { code: 'ENOTFOUND' } })
    expect(connectionHint(e)).toMatch(/lookup/i)
  })
})

describe('request retries', () => {
  it('retries a refused GET, logs each retry, and returns the answer', async () => {
    await resetState()
    const fetchMock = vi.fn()
      .mockRejectedValueOnce(refused())
      .mockResolvedValueOnce(jsonResponse({ ok: true }))
    vi.stubGlobal('fetch', fetchMock)

    const result = request('/shared-links/me')
    await vi.runAllTimersAsync()

    expect(await result).toEqual({ ok: true })
    expect(fetchMock).toHaveBeenCalledTimes(2)
    expect(lines.some(l => /WARN .*\[immich\] GET \/shared-links\/me failed .*ECONNREFUSED.*retry 1 of 2 in 300 ms/.test(l))).toBe(true)
  })

  it('gives up after the retries, explains once, then logs a short line while the outage lasts', async () => {
    await resetState()
    const fetchMock = vi.fn().mockRejectedValue(refused())
    vi.stubGlobal('fetch', fetchMock)

    const first = request('/server/ping')
    await vi.runAllTimersAsync()
    expect(await first).toBeUndefined()
    expect(fetchMock).toHaveBeenCalledTimes(3)
    expect(lines.some(l => l.includes('Unable to reach Immich at http://immich.test/api'))).toBe(true)
    expect(lines.some(l => /Connection refused/.test(l))).toBe(true)

    lines.length = 0
    const second = request('/server/ping')
    await vi.runAllTimersAsync()
    await second
    expect(lines.some(l => l.includes('Immich is still unreachable'))).toBe(true)
    expect(lines.some(l => l.includes('Unable to reach Immich'))).toBe(false)
  })

  it('announces recovery once', async () => {
    await resetState()
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(refused()))
    const down = request('/server/ping')
    await vi.runAllTimersAsync()
    await down

    lines.length = 0
    vi.stubGlobal('fetch', vi.fn(async () => jsonResponse({ res: 'pong' })))
    await request('/server/ping')
    await request('/server/ping')
    expect(lines.filter(l => l.includes('Immich is reachable again'))).toHaveLength(1)
  })

  it('does not retry with retries: 0, with a non-GET, or after an HTTP status', async () => {
    await resetState()
    const down = vi.fn().mockRejectedValue(refused())
    vi.stubGlobal('fetch', down)
    await request('/server/ping', undefined, { retries: 0 })
    await request('/x', { method: 'POST' })
    expect(down).toHaveBeenCalledTimes(2)

    const status = vi.fn(async () => jsonResponse({}, 503))
    vi.stubGlobal('fetch', status)
    expect(await request('/server/ping')).toBeUndefined()
    expect(status).toHaveBeenCalledTimes(1)
  })

  it('does not retry a timeout', async () => {
    await resetState()
    const timeout = vi.fn().mockRejectedValue(Object.assign(new Error('timed out'), { name: 'TimeoutError' }))
    vi.stubGlobal('fetch', timeout)
    await request('/server/ping')
    expect(timeout).toHaveBeenCalledTimes(1)
  })
})

describe('enforceMinimumImmichVersion', () => {
  it('waits for Immich, logging every attempt, then reports success with the attempt count', async () => {
    await resetState()
    const fetchMock = vi.fn()
      .mockRejectedValueOnce(refused())
      .mockRejectedValueOnce(refused())
      .mockResolvedValueOnce(jsonResponse({ major: 3, minor: 0, patch: 2 }))
    vi.stubGlobal('fetch', fetchMock)

    const done = enforceMinimumImmichVersion()
    await vi.runAllTimersAsync()
    await done

    expect(fetchMock).toHaveBeenCalledTimes(3)
    expect(lines.some(l => /Immich is not ready \(attempt 1\).*Retrying in 2 s/.test(l))).toBe(true)
    expect(lines.some(l => /Immich is not ready \(attempt 2\).*Retrying in 4 s/.test(l))).toBe(true)
    expect(lines.some(l => /INFO .*Connected to Immich 3\.0\.2 after 3 attempts/.test(l))).toBe(true)
    expect(lines.some(l => l.includes('reachable again'))).toBe(false)
  })

  it('keeps retrying through a 5xx answer', async () => {
    await resetState()
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(jsonResponse({}, 502))
      .mockResolvedValueOnce(jsonResponse({ major: 3, minor: 1, patch: 0 }))
    vi.stubGlobal('fetch', fetchMock)
    const done = enforceMinimumImmichVersion()
    await vi.runAllTimersAsync()
    await done
    expect(lines.some(l => l.includes('Immich answered 502'))).toBe(true)
    expect(lines.some(l => l.includes('Connected to Immich 3.1.0 after 2 attempts'))).toBe(true)
  })

  it('logs a plain Connected line when the first try works', async () => {
    await resetState()
    vi.stubGlobal('fetch', vi.fn(async () => jsonResponse({ major: 3, minor: 0, patch: 0 })))
    await enforceMinimumImmichVersion()
    expect(lines.some(l => /Connected to Immich 3\.0\.0$/.test(l))).toBe(true)
  })

  it('stops waiting on an answer that retries cannot fix', async () => {
    await resetState()
    const fetchMock = vi.fn(async () => jsonResponse({}, 404))
    vi.stubGlobal('fetch', fetchMock)
    await enforceMinimumImmichVersion()
    expect(fetchMock).toHaveBeenCalledTimes(1)
    expect(lines.some(l => l.includes('Immich answered 404'))).toBe(true)
  })

  it('exits on an unsupported version', async () => {
    await resetState()
    vi.stubGlobal('fetch', vi.fn(async () => jsonResponse({ major: 2, minor: 7, patch: 5 })))
    const exit = vi.spyOn(process, 'exit').mockImplementation((() => undefined) as never)
    await enforceMinimumImmichVersion()
    expect(exit).toHaveBeenCalledWith(1)
  })
})
