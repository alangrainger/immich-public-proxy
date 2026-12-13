import { describe, it, expect } from 'vitest'
import { readFileSync } from 'fs'
import { resolve } from 'path'
import { RENAMED_KEYS } from '../src/config/renamed'
import { reportUnknownKeys } from '../src/config/validate'

/*
  A config key IPP does not read does nothing and says nothing, so a typo or a
  pre-4.0 name looks like an option that "does not work" (GitHub #300). The
  check names each one at startup. It only reports: nothing is refused.
*/

const ippDefaults = JSON.parse(readFileSync(resolve(__dirname, '../../app/config.json'), 'utf8'))
const uploadDefaults = JSON.parse(readFileSync(resolve(__dirname, '../../upload-app/config.json'), 'utf8'))
const ippOptions = { exempt: ['ipp.responseHeaders', 'ipp.lightbox.options'], ignore: ['ipp.upload'] }
const uploadOptions = { exempt: ['ipp.upload.notifyHeaders'], only: ['ipp.upload'] }

describe('reportUnknownKeys', () => {
  it('has nothing to say about the default config or an empty one', () => {
    expect(reportUnknownKeys(ippDefaults, ippDefaults, ippOptions)).toEqual([])
    expect(reportUnknownKeys(uploadDefaults, uploadDefaults, uploadOptions)).toEqual([])
    expect(reportUnknownKeys({}, ippDefaults, ippOptions)).toEqual([])
  })

  it('suggests the key a typo is closest to', () => {
    expect(reportUnknownKeys({ ipp: { gallery: { showTitel: false } } }, ippDefaults, ippOptions))
      .toEqual(['Unknown config key "ipp.gallery.showTitel" (did you mean "showTitle"?)'])
  })

  it('catches a key that differs only by case', () => {
    expect(reportUnknownKeys({ ipp: { uploadURL: '/upload' } }, ippDefaults, ippOptions))
      .toEqual(['Unknown config key "ipp.uploadURL" (did you mean "uploadUrl"?)'])
  })

  it('makes no suggestion when nothing is close', () => {
    expect(reportUnknownKeys({ ipp: { watermark: true }, other: 1 }, ippDefaults, ippOptions))
      .toEqual(['Unknown config key "ipp.watermark"', 'Unknown config key "other"'])
  })

  it('reports an unknown group once, not once per key in it', () => {
    expect(reportUnknownKeys({ ipp: { galery: { showTitle: true, cacheTime: 60 } } }, ippDefaults, ippOptions))
      .toEqual(['Unknown config key "ipp.galery" (did you mean "gallery"?)'])
  })

  it('names the current key for an old one', () => {
    expect(reportUnknownKeys({ ipp: { showGalleryTitle: false } }, ippDefaults, ippOptions))
      .toEqual(['Old config key "ipp.showGalleryTitle" is now "ipp.gallery.showTitle" - see https://docs.ipp.nz/config/upgrading'])
  })

  it('says so when the values of an old key changed too', () => {
    expect(reportUnknownKeys({ ipp: { downloadOriginalPhoto: true } }, ippDefaults, ippOptions))
      .toEqual(['Old config key "ipp.downloadOriginalPhoto" is now "ipp.maxDownloadQuality", and true is "original" and false is "preview" - see https://docs.ipp.nz/config/upgrading'])
  })

  it('reports the keys of the old lightGallery section one by one', () => {
    const config = { lightGallery: { controls: true, mobileSettings: { controls: false }, speed: 500 } }
    expect(reportUnknownKeys(config, ippDefaults, ippOptions)).toEqual([
      'Old config key "lightGallery.controls" is now "ipp.lightbox.showArrows" - see https://docs.ipp.nz/config/upgrading',
      'Old config key "lightGallery.mobileSettings.controls" is now "ipp.lightbox.mobileArrows" - see https://docs.ipp.nz/config/upgrading',
      'Unknown config key "lightGallery.speed"'
    ])
  })

  it('reports a plain value where a group of keys belongs', () => {
    expect(reportUnknownKeys({ ipp: { showMetadata: { description: true } } }, ippDefaults, ippOptions))
      .toEqual(['Config key "ipp.showMetadata.description" is ignored: it must be an object with the keys "caption", "sidebar", not true'])
  })

  it('accepts any key in a free-form object', () => {
    const config = { ipp: { responseHeaders: { 'X-Robots-Tag': 'noindex' }, lightbox: { options: { wheelToZoom: true } } } }
    expect(reportUnknownKeys(config, ippDefaults, ippOptions)).toEqual([])
    expect(reportUnknownKeys({ ipp: { upload: { notifyHeaders: { Authorization: 'Bearer x' } } } }, uploadDefaults, uploadOptions)).toEqual([])
  })

  // Both containers can read one config file, so each one leaves the other's keys alone
  describe('with a config file shared by IPP and the upload service', () => {
    const shared = {
      ipp: {
        gallery: { showTitel: false },
        showGalleryTitle: true,
        allowSlugLinks: false,
        upload: { rateLimit: 10, maxFilesize: 100 }
      }
    }

    it('IPP reports its own keys and nothing under ipp.upload', () => {
      expect(reportUnknownKeys(shared, ippDefaults, ippOptions)).toEqual([
        'Unknown config key "ipp.gallery.showTitel" (did you mean "showTitle"?)',
        'Old config key "ipp.showGalleryTitle" is now "ipp.gallery.showTitle" - see https://docs.ipp.nz/config/upgrading'
      ])
    })

    it('the upload service reports only what is under ipp.upload', () => {
      expect(reportUnknownKeys(shared, uploadDefaults, uploadOptions))
        .toEqual(['Unknown config key "ipp.upload.maxFilesize" (did you mean "maxFileSize"?)'])
    })
  })

  it('copes with a config that is not an object', () => {
    expect(reportUnknownKeys([] as never, ippDefaults, ippOptions)).toEqual([])
    expect(reportUnknownKeys({ ipp: 'yes' }, ippDefaults, ippOptions)).toHaveLength(1)
  })
})

// The docs page and the table in the code list the same old keys, so neither can drift

describe('RENAMED_KEYS', () => {
  const page = readFileSync(resolve(__dirname, '../../docs/config/upgrading.md'), 'utf8')
  /** Rows of every `| Old key | Current key |` table: the first inline-code path in each cell. */
  const rows = [...page.matchAll(/^\|\s*`([^`]+)`\s*\|\s*`([^`]+)`/gm)].map(match => [match[1], match[2]])

  it('has every old key on the Renamed config keys page, with the same current key', () => {
    expect(rows.length).toBeGreaterThan(0)
    expect(Object.fromEntries(Object.entries(RENAMED_KEYS).map(([from, { to }]) => [from, to])))
      .toEqual(Object.fromEntries(rows))
  })

  it('points every old key at a key the default config has', () => {
    for (const { to } of Object.values(RENAMED_KEYS)) {
      const value = to.split('.').reduce<unknown>((node, key) => (node as Record<string, unknown> | undefined)?.[key], ippDefaults)
      expect(value, to).not.toBeUndefined()
    }
  })
})
