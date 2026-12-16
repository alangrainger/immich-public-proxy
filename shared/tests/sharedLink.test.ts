import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { isKey } from '../src/immich/client'
import { fetchSharedLink } from '../src/immich/share'
import { KeyType } from '../src/types'

/*
  When Immich is down, `fetch` rejects. That is a failed lookup like any
  other: the caller answers with the 404 policy instead of an unhandled error.
*/

describe('fetchSharedLink', () => {
  beforeEach(() => {
    process.env.IMMICH_URL = 'http://immich.test'
    vi.spyOn(console, 'log').mockImplementation(() => {})
  })

  afterEach(() => {
    vi.unstubAllGlobals()
    vi.restoreAllMocks()
  })

  it('is an invalid link when Immich cannot be reached', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => { throw new TypeError('fetch failed') }))
    expect(await fetchSharedLink('some-key')).toEqual({ valid: false })
  })

  it('asks Immich for a slug exactly as the visitor typed it', async () => {
    const fetch = vi.fn(async () => { throw new TypeError('fetch failed') })
    vi.stubGlobal('fetch', fetch)
    await fetchSharedLink('new zealand/字 😀&key=x', KeyType.slug)
    const url = new URL(fetch.mock.calls[0][0] as string)
    expect([...url.searchParams]).toEqual([['slug', 'new zealand/字 😀&key=x']])
  })
})

// Immich allows any slug (GitHub discussion #328)

describe('isKey', () => {
  it('takes a key in the Immich format only', () => {
    expect(isKey('abc-DEF_123')).toBe(true)
    for (const key of ['', 'a b', '../etc', 'α', 'new.zealand']) expect(isKey(key)).toBe(false)
  })

  it('takes any non-empty slug, as Immich does', () => {
    for (const slug of ['α', '字', '😀', 'new zealand', 'new.zealand', 'foo/bar', '../etc', '%41']) {
      expect(isKey(slug, KeyType.slug)).toBe(true)
    }
    expect(isKey('', KeyType.slug)).toBe(false)
  })
})
