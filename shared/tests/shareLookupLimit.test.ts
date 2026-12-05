import { describe, it, expect, beforeEach } from 'vitest'
import { loadConfig } from '../src/config/loader'
import { setLogLevel } from '../src/utils/log'
import { recordShareMiss, refuseShareLookup, shareLookupWait } from '../src/utils/shareLookupLimit'

const req = (ip: string) => ({ ip }) as never

beforeEach(() => {
  setLogLevel('error')
})

describe('unknown share limit', () => {
  it('refuses lookups from an address past IPP_INVALID_SHARE_LIMIT misses, for up to a minute', () => {
    loadConfig({ env: { IPP_INVALID_SHARE_LIMIT: '3' } })
    for (let i = 0; i < 3; i++) {
      expect(shareLookupWait(req('192.0.2.10'))).toBe(0)
      recordShareMiss(req('192.0.2.10'))
    }
    const wait = shareLookupWait(req('192.0.2.10'))
    expect(wait).toBeGreaterThan(0)
    expect(wait).toBeLessThanOrEqual(60)
    expect(shareLookupWait(req('192.0.2.11'))).toBe(0)
  })

  it('counts an IPv6 /64 as one visitor, and is off at 0', () => {
    loadConfig({ env: { IPP_INVALID_SHARE_LIMIT: '2' } })
    recordShareMiss(req('2001:db8:5:6::1'))
    recordShareMiss(req('2001:db8:5:6::2'))
    expect(shareLookupWait(req('2001:db8:5:6::3'))).toBeGreaterThan(0)

    loadConfig({ env: { IPP_INVALID_SHARE_LIMIT: '0' } })
    for (let i = 0; i < 10; i++) recordShareMiss(req('192.0.2.50'))
    expect(shareLookupWait(req('192.0.2.50'))).toBe(0)
  })

  it('answers 429 with Retry-After and no-store', () => {
    const headers: Record<string, string> = {}
    let status = 0
    const res = {
      set (name: string, value: string) { headers[name] = value; return this },
      status (code: number) { status = code; return this },
      send () { return this }
    }
    refuseShareLookup(res as never, 42)
    expect(status).toBe(429)
    expect(headers['Retry-After']).toBe('42')
    expect(headers['Cache-Control']).toContain('no-store')
  })
})
