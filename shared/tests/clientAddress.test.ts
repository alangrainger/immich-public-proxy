import { describe, it, expect } from 'vitest'
import { addressBucket } from '../src/utils/clientAddress'

describe('addressBucket', () => {
  it('keeps IPv4 as it is, including IPv4-mapped IPv6', () => {
    expect(addressBucket('203.0.113.5')).toBe('203.0.113.5')
    expect(addressBucket('::ffff:203.0.113.5')).toBe('203.0.113.5')
  })

  it('cuts IPv6 to its /64 whatever the spelling', () => {
    const expected = '2001:db8:1:2::/64'
    for (const ip of ['2001:db8:1:2::1', '2001:0db8:0001:0002:ffff:ffff:ffff:ffff', '2001:DB8:1:2:0:0:0:9', '2001:db8:1:2::1%eth0']) {
      expect(addressBucket(ip), ip).toBe(expected)
    }
    expect(addressBucket('::1')).toBe('0:0:0:0::/64')
    expect(addressBucket('2001:db8::1.2.3.4')).toBe('2001:db8:0:0::/64')
  })

  it('gives missing or odd input a bucket of its own', () => {
    expect(addressBucket(undefined)).toBe('unknown')
    expect(addressBucket('')).toBe('unknown')
    expect(addressBucket('not-an-ip')).toBe('not-an-ip')
  })
})
