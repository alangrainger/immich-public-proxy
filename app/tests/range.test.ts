import { describe, it, expect } from 'vitest'
import { parseRange, upstreamRange, VIDEO_CHUNK_BYTES } from '../src/stream/range'

describe('parseRange', () => {
  it('reads closed, open-ended and suffix ranges', () => {
    expect(parseRange('bytes=0-99')).toEqual({ start: 0, end: 99 })
    expect(parseRange('bytes=500-')).toEqual({ start: 500 })
    expect(parseRange('bytes=-500')).toEqual({ suffix: 500 })
    expect(parseRange(' Bytes = 10 - 20 ')).toEqual({ start: 10, end: 20 })
  })

  it('takes the first range of several', () => {
    expect(parseRange('bytes=0-1,5-6')).toEqual({ start: 0, end: 1 })
  })

  it('ignores headers it cannot use, so the whole file is served', () => {
    for (const header of [undefined, '', 'bytes=', 'bytes=-', 'bytes=-0', 'bytes=9-3', 'items=0-5', 'bytes=a-b', 'bytes=99999999999999999999-']) {
      expect(parseRange(header), String(header)).toBeUndefined()
    }
  })
})

describe('upstreamRange', () => {
  it('caps an open range at one chunk and passes the rest on', () => {
    expect(upstreamRange({ start: 0 })).toBe('bytes=0-' + (VIDEO_CHUNK_BYTES - 1))
    expect(upstreamRange({ start: 100, end: 200 })).toBe('bytes=100-200')
    expect(upstreamRange({ suffix: 500 })).toBe('bytes=-500')
  })
})
