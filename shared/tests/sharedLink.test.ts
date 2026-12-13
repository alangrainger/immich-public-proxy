import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { fetchSharedLink } from '../src/immich/share'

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
})
