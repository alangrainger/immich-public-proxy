import { describe, it, expect, afterEach, vi } from 'vitest'
import express from 'express'
import { loadConfig } from '../src/config/loader'
import { applyTrustProxy, trustProxySetting } from '../src/proxy'

/*
  `ipp.trustProxy` decides whose word the rate limits take for a visitor's
  address. Off by default, and never `true`: that would take the address from
  a header the visitor writes.
*/

function configure (trustProxy: unknown) {
  process.env.CONFIG = JSON.stringify({ ipp: { trustProxy } })
  loadConfig()
}

afterEach(() => {
  delete process.env.CONFIG
  loadConfig()
  vi.restoreAllMocks()
})

describe('trustProxySetting', () => {
  it('is off when unset', () => {
    loadConfig()
    expect(trustProxySetting()).toBe(false)
  })

  it('takes a number of proxies, an address, or a list of addresses', () => {
    configure(1)
    expect(trustProxySetting()).toBe(1)
    configure('10.0.0.0/8')
    expect(trustProxySetting()).toBe('10.0.0.0/8')
    configure(['loopback', '172.16.0.0/12'])
    expect(trustProxySetting()).toEqual(['loopback', '172.16.0.0/12'])
  })

  it('refuses true with a warning', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    configure(true)
    expect(trustProxySetting()).toBe(false)
    expect(warn.mock.calls[0][0]).toContain('forge')
  })

  it('refuses anything else with a warning', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    for (const value of [-1, 1.5, '', [], [1], { hops: 1 }]) {
      configure(value)
      expect(trustProxySetting()).toBe(false)
    }
    expect(warn).toHaveBeenCalledTimes(6)
  })

  it('is quietly off for false and 0', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    for (const value of [false, 0, null]) {
      configure(value)
      expect(trustProxySetting()).toBe(false)
    }
    expect(warn).not.toHaveBeenCalled()
  })
})

describe('applyTrustProxy', () => {
  /** The address Express reports for a request that came through one proxy at 10.0.0.1. */
  function addressSeen (app: express.Express, forwardedFor: string): string {
    const trust = app.get('trust proxy fn') as (address: string, hop: number) => boolean
    const chain = ['10.0.0.1', ...forwardedFor.split(',').map(entry => entry.trim()).reverse()]
    let hop = 0
    while (hop < chain.length - 1 && trust(chain[hop], hop)) hop++
    return chain[hop]
  }

  it('leaves the connecting address in place by default', () => {
    loadConfig()
    const app = express()
    applyTrustProxy(app)
    expect(addressSeen(app, '203.0.113.9')).toBe('10.0.0.1')
  })

  it('takes the address the nearest proxy added, not one the visitor wrote', () => {
    configure(1)
    const app = express()
    applyTrustProxy(app)
    // The visitor sent "1.2.3.4"; the proxy appended the real address
    expect(addressSeen(app, '1.2.3.4, 203.0.113.9')).toBe('203.0.113.9')
  })

  it('stays off, with a warning, for an address Express cannot parse', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    configure('not-an-address')
    const app = express()
    applyTrustProxy(app)
    expect(addressSeen(app, '203.0.113.9')).toBe('10.0.0.1')
    expect(warn).toHaveBeenCalledTimes(1)
  })
})
