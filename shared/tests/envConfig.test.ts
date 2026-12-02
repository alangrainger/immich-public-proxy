import { describe, it, expect, afterEach, vi } from 'vitest'
import { ConfigError, loadConfig } from '../src/config/loader'
import { getConfigOption } from '../src/config/access'
import { envNameFor, OPTIONS } from '../src/config/schema'
import { setLogLevel } from '../src/utils/log'

/** Load config from exactly these variables (not the test process's env). */
function loadEnv (env: Record<string, string>) {
  return loadConfig({ env })
}

afterEach(() => {
  vi.restoreAllMocks()
  loadConfig({ env: {} })
  setLogLevel('info')
})

describe('env names', () => {
  it('derives upper snake case from the dotted path', () => {
    expect(envNameFor('ipp.gallery.singleImage')).toBe('IPP_GALLERY_SINGLE_IMAGE')
    expect(envNameFor('ipp.showMetadata.exif.dateTimeOriginal')).toBe('IPP_SHOW_METADATA_EXIF_DATE_TIME_ORIGINAL')
    expect(envNameFor('ipp.upload.maxFileSize')).toBe('IPP_UPLOAD_MAX_FILE_SIZE')
    expect(envNameFor('ipp.showMetadata.location.gps')).toBe('IPP_SHOW_METADATA_LOCATION_GPS')
  })

  it('gives every option a unique variable that does not clash with runtime ones', () => {
    const names = OPTIONS.map(o => o.env)
    expect(new Set(names).size).toBe(names.length)
    expect(names).not.toContain('IPP_PORT')
    expect(names).not.toContain('IPP_CONFIG')
  })

  it('has a default that its own parser accepts, for every option', () => {
    for (const o of OPTIONS) {
      const raw = typeof o.default === 'string' ? o.default : JSON.stringify(o.default)
      const parsed = o.parse(raw)
      expect(parsed, o.env).toEqual({ ok: true, value: o.default })
    }
  })
})

describe('loadConfig from env', () => {
  it('uses the schema defaults with no variables set', () => {
    loadEnv({})
    expect(getConfigOption('ipp.allowDownload')).toBe(0)
    expect(getConfigOption('ipp.downloadedFilename')).toBe(2)
    expect(getConfigOption('ipp.gallery.singleVideo')).toBe(true)
    expect(getConfigOption('ipp.showMetadata.location.webLink')).toBe(true)
    expect(getConfigOption('ipp.responseHeaders')).toEqual({ 'Cache-Control': 'public, max-age=2592000', 'Access-Control-Allow-Origin': '*' })
  })

  it('parses booleans in the usual spellings', () => {
    for (const [raw, value] of [['true', true], ['FALSE', false], ['1', true], ['0', false], ['yes', true], ['off', false]] as const) {
      loadEnv({ IPP_GALLERY_SINGLE_IMAGE: raw })
      expect(getConfigOption('ipp.gallery.singleImage'), raw).toBe(value)
    }
  })

  it('parses numbers to numbers, so strict comparisons at call sites work', () => {
    loadEnv({ IPP_ALLOW_DOWNLOAD: '2', IPP_SHARE_CACHE_TIME: ' 30 ', IPP_UPLOAD_CHUNK_SIZE: '2.5' })
    expect(getConfigOption('ipp.allowDownload')).toBe(2)
    expect(getConfigOption('ipp.shareCacheTime')).toBe(30)
    expect(getConfigOption('ipp.upload.chunkSize')).toBe(2.5)
  })

  it('parses enums, JSON objects and the mixed-type options', () => {
    loadEnv({
      IPP_MAX_ZOOM_QUALITY: 'fullsize',
      IPP_LIGHTBOX_OPTIONS: '{"wheelToZoom": true}',
      IPP_GALLERY_GROUP_BY_DATE: 'day',
      IPP_CUSTOM_INVALID_RESPONSE: 'drop'
    })
    expect(getConfigOption('ipp.maxZoomQuality')).toBe('fullsize')
    expect(getConfigOption('ipp.lightbox.options')).toEqual({ wheelToZoom: true })
    expect(getConfigOption('ipp.gallery.groupByDate')).toBe('day')
    expect(getConfigOption('ipp.customInvalidResponse')).toBeNull()

    loadEnv({ IPP_CUSTOM_INVALID_RESPONSE: '403', IPP_GALLERY_GROUP_BY_DATE: 'true' })
    expect(getConfigOption('ipp.customInvalidResponse')).toBe(403)
    expect(getConfigOption('ipp.gallery.groupByDate')).toBe(true)

    loadEnv({ IPP_CUSTOM_INVALID_RESPONSE: 'https://example.com' })
    expect(getConfigOption('ipp.customInvalidResponse')).toBe('https://example.com')
  })

  it('keeps an empty value for text options, and treats it as unset for others', () => {
    loadEnv({ IPP_UPLOAD_URL: '', IPP_UPLOAD_NOTICE: '', IPP_ALLOW_DOWNLOAD: '' })
    expect(getConfigOption('ipp.uploadUrl')).toBe('')
    expect(getConfigOption('ipp.upload.notice')).toBe('')
    expect(getConfigOption('ipp.allowDownload')).toBe(0)
  })

  it('warns and keeps the default for an invalid value', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    loadEnv({ IPP_ALLOW_DOWNLOAD: '5', IPP_SHARE_CACHE_TIME: 'soon', IPP_RESPONSE_HEADERS: '[1]', IPP_MOTION_PHOTOS: 'maybe' })
    expect(getConfigOption('ipp.allowDownload')).toBe(0)
    expect(getConfigOption('ipp.shareCacheTime')).toBe(120)
    expect(getConfigOption('ipp.responseHeaders')).toHaveProperty('Cache-Control')
    expect(getConfigOption('ipp.motionPhotos')).toBe(true)
    const lines = warn.mock.calls.map(c => String(c[0]))
    expect(lines.some(l => l.includes('IPP_ALLOW_DOWNLOAD="5" is invalid (expected one of 0, 1, 2)'))).toBe(true)
    expect(lines.some(l => l.includes('IPP_SHARE_CACHE_TIME="soon" is invalid'))).toBe(true)
    expect(lines.some(l => l.includes('IPP_RESPONSE_HEADERS'))).toBe(true)
    expect(lines.some(l => l.includes('IPP_MOTION_PHOTOS'))).toBe(true)
  })

  it('warns about unknown IPP_ variables and suggests the likely option', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    loadEnv({ IPP_GALERY_SINGLE_IMAGE: 'true', IPP_PORT: '3000', IPP_TOTALLY_MADE_UP_THING: 'x' })
    const lines = warn.mock.calls.map(c => String(c[0]))
    expect(lines.some(l => l.includes('Unknown variable IPP_GALERY_SINGLE_IMAGE') && l.includes('Did you mean IPP_GALLERY_SINGLE_IMAGE?'))).toBe(true)
    expect(lines.some(l => l.includes('IPP_TOTALLY_MADE_UP_THING') && !l.includes('Did you mean'))).toBe(true)
    expect(lines.some(l => l.includes('IPP_PORT'))).toBe(false)
  })

  it('refuses to start with a legacy JSON config variable', () => {
    expect(() => loadEnv({ CONFIG: '{"ipp":{}}' })).toThrow(ConfigError)
    expect(() => loadEnv({ IPP_CONFIG: '/app/config.json' })).toThrow(/IPP_CONFIG set, but this build reads no JSON config/)
    expect(() => loadEnv({ CONFIG: '' })).not.toThrow()
  })

  it('applies test overrides as raw values on top of env', () => {
    loadConfig({ env: { IPP_ALLOW_DOWNLOAD: '1' }, overrides: { ipp: { allowDownload: 'weird', lightbox: { options: { a: 1 } } } } })
    expect(getConfigOption('ipp.allowDownload')).toBe('weird')
    expect(getConfigOption('ipp.lightbox.options')).toEqual({ a: 1 })
  })

  it('returns the call-site default for a path that is not an option', () => {
    loadEnv({})
    expect(getConfigOption('ipp.noSuchThing', 'fallback')).toBe('fallback')
  })
})

describe('values damaged by systemd Environment= word splitting', () => {
  it('rejects a CSP cut at its first space, keeping the working default', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    loadEnv({ IPP_CONTENT_SECURITY_POLICY: 'default-src' })
    expect(getConfigOption('ipp.contentSecurityPolicy')).toContain("default-src 'self'")
    expect(String(warn.mock.calls[0][0])).toMatch(/has no sources.*Environment= lines/)
  })

  it('still accepts valueless CSP directives', () => {
    loadEnv({ IPP_CONTENT_SECURITY_POLICY: "default-src 'self'; upgrade-insecure-requests" })
    expect(getConfigOption('ipp.contentSecurityPolicy')).toBe("default-src 'self'; upgrade-insecure-requests")
  })

  it('rejects a trust-proxy list cut after its first comma', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    loadEnv({ IPP_TRUST_PROXY: 'loopback,' })
    expect(getConfigOption('ipp.trustProxy')).toBe('loopback, linklocal, uniquelocal')
    expect(String(warn.mock.calls[0][0])).toContain('ends with a comma')
  })

  it('explains JSON whose quotes were stripped', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    loadEnv({ IPP_RESPONSE_HEADERS: '{Cache-Control:public, max-age=2592000}' })
    expect(String(warn.mock.calls[0][0])).toContain('stripped of quotes')
  })

  it('validates the expiry date locale against dayjs', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    loadEnv({ IPP_GALLERY_EXPIRY_DATE_LOCALE: 'de' })
    expect(getConfigOption('ipp.gallery.expiryDateLocale')).toBe('de')
    loadEnv({ IPP_GALLERY_EXPIRY_DATE_LOCALE: 'true' })
    expect(getConfigOption('ipp.gallery.expiryDateLocale')).toBe('')
    expect(warn).toHaveBeenCalled()
  })
})
