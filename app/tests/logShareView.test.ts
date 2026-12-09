import { describe, it, expect, afterEach, vi } from 'vitest'
import { KeyType, setLogLevel } from '@ipp/core'
import type { SharedLink } from '@ipp/core'
import { logShareView } from '../src/share'

// The one INFO line written each time a share is opened.

function capture () {
  const lines: string[] = []
  vi.spyOn(console, 'log').mockImplementation((l: string) => { lines.push(l) })
  return lines
}

const req = (ip: string | undefined, ua: string | undefined) => ({ ip, get: () => ua }) as never
const link = (n: number, albumName?: string) => ({
  assets: Array.from({ length: n }, () => ({})),
  album: albumName ? { id: 'a', albumName } : undefined
}) as unknown as SharedLink

afterEach(() => {
  vi.restoreAllMocks()
  setLogLevel('info')
})

describe('logShareView', () => {
  it('logs visitor, masked share, album, item count and browser', () => {
    const lines = capture()
    logShareView(req('203.0.113.7', 'Mozilla/5.0 Test'), 'Viewed', 'abcdefghijklmnopqrstuvwxyz', KeyType.key, link(42, 'Summer 2026'))
    expect(lines[0]).toMatch(/ INFO {2}\[share\] Viewed share abcdef… "Summer 2026" \(42 items\) from 203\.0\.113\.7 - Mozilla\/5\.0 Test$/)
    expect(lines[0]).not.toContain('ghijkl')
  })

  it('says slug for slug links and singular for one item', () => {
    const lines = capture()
    logShareView(req('10.0.0.1', undefined), 'Viewed', 'family-trip', KeyType.slug, link(1))
    expect(lines[0]).toContain('Viewed slug family… (1 item) from 10.0.0.1 - no user agent')
  })

  it('logs the password page without a link', () => {
    const lines = capture()
    logShareView(req(undefined, 'x'), 'Password page for', 'abcdefghij', KeyType.key)
    expect(lines[0]).toContain('Password page for share abcdef… from unknown - x')
  })

  it('strips control characters and caps a hostile user agent', () => {
    const lines = capture()
    logShareView(req('1.2.3.4', 'evil\n2026-01-01 ERROR forged' + 'x'.repeat(300)), 'Viewed', 'abcdefghij', KeyType.key, link(2))
    expect(lines).toHaveLength(1)
    expect(lines[0]).not.toMatch(/\n/)
    expect(lines[0].length).toBeLessThan(300)
  })
})
