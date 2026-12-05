import { describe, it, expect } from 'vitest'
import { decrypt, encrypt } from '../src/encrypt'

describe('session cookie encryption', () => {
  it('round-trips with a fresh IV each time', () => {
    const a = encrypt('hunter2')
    const b = encrypt('hunter2')
    expect(decrypt(a)).toBe('hunter2')
    expect(a.iv).not.toBe(b.iv)
    expect(a.cr).not.toContain('hunter2')
  })

  it('rejects anything that was altered', () => {
    const good = encrypt('{"password":"hunter2"}')
    const flip = (hex: string) => (hex[0] === '0' ? '1' : '0') + hex.slice(1)
    expect(decrypt({ ...good, cr: flip(good.cr) })).toBe('')
    expect(decrypt({ ...good, iv: flip(good.iv) })).toBe('')
    expect(decrypt({ ...good, tag: flip(good.tag) })).toBe('')
    expect(decrypt({ ...good, tag: '' })).toBe('')
    expect(decrypt({ iv: '', cr: '', tag: '' })).toBe('')
  })
})
