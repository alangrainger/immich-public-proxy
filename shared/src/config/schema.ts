/*
  Every runtime option, with its environment variable, type, default and a
  one-line description. This is the single source of truth: the loader builds
  the config from it, and CONFIGURATION.md / .env.example are generated from it
  (`npm run docs:config`), with a test that fails if they drift.

  Env names are derived from the dotted path:
    ipp.gallery.singleImage          -> IPP_GALLERY_SINGLE_IMAGE
    ipp.showMetadata.exif.fileSize   -> IPP_SHOW_METADATA_EXIF_FILE_SIZE
    ipp.upload.maxFileSize           -> IPP_UPLOAD_MAX_FILE_SIZE

  Defaults match the values the upstream project shipped in its bundled
  config.json, so an install with no IPP_* variables behaves exactly as before.
*/

/** Result of parsing one env value: the typed value, or why it was rejected. */
export type ParseResult = { ok: true, value: unknown } | { ok: false, error: string }

export interface OptionDef {
  /** Dotted config path the code reads, e.g. `ipp.gallery.singleImage`. */
  path: string
  /** Environment variable that sets it. */
  env: string
  default: unknown
  /** Human-readable accepted values, for docs and error messages. */
  accepts: string
  description: string
  /** Which container reads it. */
  app: 'ipp' | 'upload' | 'both'
  /** Values hidden in the startup summary (e.g. headers that carry tokens). */
  secret?: boolean
  parse: (raw: string) => ParseResult
}

/** `ipp.gallery.singleImage` -> `IPP_GALLERY_SINGLE_IMAGE`. */
export function envNameFor (path: string): string {
  return path
    .split('.')
    .map(part => part.replace(/([a-z0-9])([A-Z])/g, '$1_$2'))
    .join('_')
    .toUpperCase()
}

// ---------------------------------------------------------------------------
// Parsers. Each takes the raw env string (already trimmed) and returns a typed
// value in exactly the shape the call sites compare against (`=== 2`,
// `!== false`, `=== 'day'`, ...).
// ---------------------------------------------------------------------------

/**
 * Appended to errors for values that look cut at a space or stripped of
 * quotes. That's what systemd does to `Environment=` lines (Quadlet
 * included) and `[Service] EnvironmentFile=`; Podman's `--env-file` and
 * Quadlet's `[Container] EnvironmentFile=` keep values literally.
 */
const SPLIT_HINT = ' It looks cut at a space or stripped of quotes, which systemd does to Environment= lines.' +
  ' Use EnvironmentFile= under [Container] (Podman reads it literally), or leave this variable unset for the default.'

const TRUE_WORDS = ['true', '1', 'yes', 'on']
const FALSE_WORDS = ['false', '0', 'no', 'off']

function parseBool (raw: string): ParseResult {
  const value = raw.toLowerCase()
  if (TRUE_WORDS.includes(value)) return { ok: true, value: true }
  if (FALSE_WORDS.includes(value)) return { ok: true, value: false }
  return { ok: false, error: 'expected true or false' }
}

function numberParser ({ integer = false, min, oneOf }: { integer?: boolean, min?: number, oneOf?: number[] } = {}) {
  return (raw: string): ParseResult => {
    const value = Number(raw)
    if (raw === '' || !Number.isFinite(value)) return { ok: false, error: 'expected a number' }
    if (integer && !Number.isInteger(value)) return { ok: false, error: 'expected a whole number' }
    if (min !== undefined && value < min) return { ok: false, error: 'expected ' + min + ' or more' }
    if (oneOf && !oneOf.includes(value)) return { ok: false, error: 'expected one of ' + oneOf.join(', ') }
    return { ok: true, value }
  }
}

function stringParser (oneOf?: string[]) {
  return (raw: string): ParseResult => {
    if (oneOf && !oneOf.includes(raw)) return { ok: false, error: 'expected one of ' + oneOf.join(', ') }
    return { ok: true, value: raw }
  }
}

function parseJsonObject (raw: string): ParseResult {
  try {
    const value = JSON.parse(raw)
    if (value && typeof value === 'object' && !Array.isArray(value)) return { ok: true, value }
  } catch {
    // fall through
  }
  const stripped = raw.startsWith('{') && !raw.includes('"')
  return { ok: false, error: 'expected a JSON object, e.g. {"Key": "value"}.' + (stripped ? SPLIT_HINT : '') }
}

/** `groupByDate` keeps upstream's mixed type: false | true (= month) | 'month' | 'day'. */
function parseGroupByDate (raw: string): ParseResult {
  const value = raw.toLowerCase()
  if (value === 'month' || value === 'day') return { ok: true, value }
  const bool = parseBool(value)
  return bool.ok ? bool : { ok: false, error: 'expected false, month or day' }
}

/**
 * `customInvalidResponse`: false (default 404) | an HTTP status code |
 * `drop` / `null` (close the connection) | an http(s) URL to redirect to.
 */
function parseInvalidResponse (raw: string): ParseResult {
  const value = raw.toLowerCase()
  if (FALSE_WORDS.includes(value)) return { ok: true, value: false }
  if (value === 'drop' || value === 'null') return { ok: true, value: null }
  if (/^\d{3}$/.test(raw)) {
    const code = Number(raw)
    if (code >= 100 && code <= 599) return { ok: true, value: code }
  }
  if (/^https?:\/\//i.test(raw)) return { ok: true, value: raw }
  return { ok: false, error: 'expected false, an HTTP status code, drop, or an http(s) URL' }
}

/**
 * Express `trust proxy`: false | true | hop count | comma list of
 * `loopback` / `linklocal` / `uniquelocal` / IPs / CIDRs. Validated here so a
 * typo warns at startup instead of throwing inside Express.
 */
function parseTrustProxy (raw: string): ParseResult {
  const value = raw.toLowerCase()
  if (FALSE_WORDS.includes(value) && value !== '0') return { ok: true, value: false }
  if (value === 'true') return { ok: true, value: true }
  if (/^\d+$/.test(value)) return { ok: true, value: Number(value) }
  if (/,\s*$/.test(raw)) return { ok: false, error: 'ends with a comma.' + SPLIT_HINT }
  const parts = raw.split(',').map(p => p.trim()).filter(Boolean)
  const named = ['loopback', 'linklocal', 'uniquelocal']
  const ipv4 = /^(\d{1,3}\.){3}\d{1,3}(\/\d{1,2})?$/
  const ipv6 = /^[0-9a-f:]+(\/\d{1,3})?$/i
  const bad = parts.find(p => !named.includes(p.toLowerCase()) && !ipv4.test(p) && !(p.includes(':') && ipv6.test(p)))
  if (!parts.length || bad) {
    return { ok: false, error: 'expected false, true, a hop count, or a list of loopback/linklocal/uniquelocal/IPs/CIDRs' + (bad ? ' (bad entry "' + bad + '")' : '') }
  }
  return { ok: true, value: parts.join(', ') }
}

/** Content-Security-Policy: any header value; `false`/`off` (or empty) disables it. */
function parseCsp (raw: string): ParseResult {
  if (['false', 'off', 'no'].includes(raw.toLowerCase())) return { ok: true, value: '' }
  if (/[\r\n]/.test(raw)) return { ok: false, error: 'must be a single line' }
  // A fetch directive with no sources means "allow nothing": the page loads with
  // no CSS, scripts or images. Almost always a value cut at its first space.
  const empty = raw.split(';').map(d => d.trim()).filter(Boolean)
    .find(d => !d.includes(' ') && !VALUELESS_CSP_DIRECTIVES.includes(d.toLowerCase()))
  if (empty) return { ok: false, error: 'directive "' + empty + '" has no sources, which would block everything.' + SPLIT_HINT }
  return { ok: true, value: raw }
}

/** CSP directives that legitimately take no value. */
const VALUELESS_CSP_DIRECTIVES = ['upgrade-insecure-requests', 'block-all-mixed-content', 'sandbox']

/** dayjs locale code, checked against the locales dayjs actually ships. Empty = English. */
function parseLocale (raw: string): ParseResult {
  if (raw === '') return { ok: true, value: '' }
  const name = raw.toLowerCase()
  if (/^[a-z]{2,3}(-[a-z]{2,4})?$/.test(name)) {
    try {
      require.resolve('dayjs/locale/' + name)
      return { ok: true, value: raw }
    } catch {
      // fall through
    }
  }
  return { ok: false, error: 'expected a dayjs locale code such as de, fr or en-gb, or empty for English' }
}

/** The policy IPP sends by default; every page works under it (no inline scripts). */
export const DEFAULT_CSP = "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; " +
  "img-src 'self' data: blob:; media-src 'self' blob:; font-src 'self'; connect-src 'self'; " +
  "object-src 'none'; base-uri 'none'; form-action 'self'; frame-ancestors 'self'"

// ---------------------------------------------------------------------------
// Builders, so each option below is one readable line.
// ---------------------------------------------------------------------------

type Common = Pick<OptionDef, 'app' | 'description'> & { secret?: boolean }

function option (path: string, def: unknown, accepts: string, parse: OptionDef['parse'], common: Common): OptionDef {
  return { path, env: envNameFor(path), default: def, accepts, parse, ...common }
}

const bool = (path: string, def: boolean, description: string, app: OptionDef['app'] = 'ipp') =>
  option(path, def, 'true | false', parseBool, { app, description })

const num = (path: string, def: number, description: string, opts: Parameters<typeof numberParser>[0] = {}, app: OptionDef['app'] = 'ipp') =>
  option(path, def, opts.oneOf ? opts.oneOf.join(' | ') : (opts.integer ? 'whole number' : 'number') + (opts.min !== undefined ? ' >= ' + opts.min : ''),
    numberParser(opts), { app, description })

const str = (path: string, def: string, description: string, oneOf?: string[], app: OptionDef['app'] = 'ipp') =>
  option(path, def, oneOf ? oneOf.join(' | ') : 'text', stringParser(oneOf), { app, description })

const json = (path: string, def: Record<string, unknown>, description: string, app: OptionDef['app'] = 'ipp', secret = false) =>
  option(path, def, 'JSON object', parseJsonObject, { app, description, secret })

/** The per-field metadata reveal flags: all off by default, one boolean each. */
const metadataFlag = (group: 'description' | 'exif' | 'location', flag: string, what: string, def = false) =>
  bool('ipp.showMetadata.' + group + '.' + flag, def, what)

export const OPTIONS: readonly OptionDef[] = [
  // --- General (IPP) ---
  num('ipp.allowDownload', 0, 'Allow downloads (buttons, zips and direct /original URLs): 0 = never, 1 = follow each share\'s Immich "Allow download" setting, 2 = always.', { oneOf: [0, 1, 2] }),
  str('ipp.maxDownloadQuality', 'original', 'Highest quality served for downloads (download button and zip).', ['preview', 'fullsize', 'original']),
  num('ipp.downloadedFilename', 2, 'Downloaded file names: 0 = original filename, 1 = Immich asset ID, 2 = anonymous share prefix + position.', { oneOf: [0, 1, 2] }),
  str('ipp.maxZoomQuality', 'preview', 'Highest quality the lightbox loads when zooming past fit-to-screen.', ['preview', 'fullsize']),
  bool('ipp.motionPhotos', true, 'Show motion photos (Live Photos): thumbnail indicator and a play toggle in the lightbox.'),
  bool('ipp.showHomePage', true, 'Show the IPP shield page at / and /share.'),
  bool('ipp.allowSlugLinks', true, 'Serve shares that have a custom Immich URL at /s/<slug> as well as /share/<key>.', 'both'),
  str('ipp.uploadUrl', '/upload', 'Where the upload service is served: a path on this host or an absolute http(s) URL. Empty hides the "Add photos" button.'),
  num('ipp.shareCacheTime', 120, 'Seconds a share\'s photo list is cached in memory before asking Immich again.', { min: 1 }),
  option('ipp.customInvalidResponse', false, 'false | <status code> | drop | <http(s) URL>', parseInvalidResponse, {
    app: 'both',
    description: 'Response for invalid requests: false = 404, a status code, drop = close the connection, or a URL to redirect to.'
  }),
  json('ipp.responseHeaders', { 'Cache-Control': 'public, max-age=86400' },
    'Headers sent with photos, videos and static files.', 'both'),

  // --- Security & runtime ---
  option('ipp.trustProxy', 'loopback, linklocal, uniquelocal', 'false | true | <hops> | loopback, linklocal, uniquelocal, <IP/CIDR>...', parseTrustProxy, {
    app: 'both',
    description: 'Which proxies may set X-Forwarded-For (Express trust proxy). The default trusts private addresses, ' +
      'e.g. cloudflared or Caddy on your LAN/VPN, so logs and rate limits see the real visitor IP.'
  }),
  option('ipp.contentSecurityPolicy', DEFAULT_CSP, 'policy string | false', parseCsp, {
    app: 'both',
    description: 'Content-Security-Policy header for every response. false disables it; any other value replaces the default.'
  }),
  num('ipp.passwordMaxAttempts', 10, 'Wrong share passwords allowed per visitor IP (IPv6: per /64) per share before unlocking is refused (HTTP 429). 0 = no limit.', { integer: true, min: 0 }, 'both'),
  num('ipp.passwordMaxAttemptsPerShare', 50, 'Wrong passwords allowed per share from all visitors together before unlocking that share is refused for everyone. 0 = no limit.', { integer: true, min: 0 }, 'both'),
  num('ipp.passwordLockoutMinutes', 15, 'Window for both password limits, in minutes; the count resets when it ends.', { min: 1 }, 'both'),
  num('ipp.maxConcurrentDownloads', 2, 'Zip downloads one visitor (IP, IPv6 /64) may run at once; more get HTTP 429. 0 = no limit.', { integer: true, min: 0 }),
  num('ipp.invalidShareLimit', 30, 'Unknown share links one visitor (IP, IPv6 /64) may try per minute before IPP stops asking Immich and answers HTTP 429. 0 = no limit.', { integer: true, min: 0 }, 'both'),
  str('ipp.cookieSecure', 'auto', 'Mark the session cookie Secure: auto = whenever the request arrived over HTTPS (X-Forwarded-Proto from a trusted proxy counts), false = never.', ['auto', 'false'], 'both'),
  num('ipp.shutdownTimeout', 8, 'Seconds to let in-flight downloads/uploads finish on stop. Keep below Podman/Docker\'s stop timeout (10 s by default).', { min: 0 }, 'both'),

  // --- Metadata ---
  metadataFlag('description', 'caption', 'Show the asset description as a caption in the lightbox.'),
  metadataFlag('description', 'sidebar', 'Show the asset description in the info sidebar.'),
  metadataFlag('exif', 'dateTimeOriginal', 'Show the date taken in the info sidebar.'),
  metadataFlag('exif', 'timeZone', 'Show the time zone with the date taken.'),
  metadataFlag('exif', 'fileName', 'Show the original file name.'),
  metadataFlag('exif', 'dimensions', 'Show the image dimensions.'),
  metadataFlag('exif', 'fileSize', 'Show the file size.'),
  metadataFlag('exif', 'make', 'Show the camera make.'),
  metadataFlag('exif', 'model', 'Show the camera model.'),
  metadataFlag('exif', 'lensModel', 'Show the lens model.'),
  metadataFlag('exif', 'exposureTime', 'Show the exposure time.'),
  metadataFlag('exif', 'iso', 'Show the ISO.'),
  metadataFlag('exif', 'fNumber', 'Show the aperture (f-number).'),
  metadataFlag('exif', 'focalLength', 'Show the focal length.'),
  metadataFlag('location', 'city', 'Show the city.'),
  metadataFlag('location', 'state', 'Show the state / region.'),
  metadataFlag('location', 'country', 'Show the country.'),
  metadataFlag('location', 'gps', 'Show GPS coordinates.'),
  metadataFlag('location', 'webLink', 'Link shown location fields to a web map.', true),

  // --- Gallery ---
  bool('ipp.gallery.showTitle', true, 'Show the album title (or share description) on the gallery page.'),
  bool('ipp.gallery.showDescription', false, 'Show the album description below the title.'),
  bool('ipp.gallery.showExpiryDate', false, 'Show the share\'s expiry date next to the item count.'),
  str('ipp.gallery.expiryDateFormat', 'YYYY-MM-DD', 'dayjs format string for the expiry date.'),
  option('ipp.gallery.expiryDateLocale', '', 'locale code | empty', parseLocale, {
    app: 'ipp', description: 'dayjs locale code for named date tokens (e.g. de, fr, en-gb). Empty = English.'
  }),
  bool('ipp.gallery.showDownloadZip', true, 'Show the "download all" and multi-select download buttons (needs downloads allowed).'),
  option('ipp.gallery.groupByDate', false, 'false | month | day', parseGroupByDate, {
    app: 'ipp', description: 'Group gallery thumbnails under date headers.'
  }),
  bool('ipp.gallery.singleImage', false, 'Show a gallery page for a single-image share instead of the image file.'),
  bool('ipp.gallery.singleVideo', true, 'Show a gallery page for a single-video share instead of the video file.'),
  bool('ipp.gallery.singleItemAutoOpen', true, 'Open the lightbox automatically on single-item gallery pages.'),
  num('ipp.gallery.cacheTime', 300, 'Seconds browsers and CDNs may cache the gallery page.', { min: 0 }),

  // --- Lightbox ---
  bool('ipp.lightbox.showArrows', true, 'Show prev/next arrows on desktop.'),
  bool('ipp.lightbox.mobileArrows', false, 'Show prev/next arrows on mobile (under 640px wide).'),
  bool('ipp.lightbox.showDownload', true, 'Show a download button in the lightbox toolbar (needs downloads allowed).'),
  bool('ipp.lightbox.autoPlayVideos', false, 'Autoplay videos when their slide opens (falls back to muted if blocked).'),
  json('ipp.lightbox.options', {}, 'Extra PhotoSwipe options, e.g. {"wheelToZoom": true}.'),

  // --- Upload service ---
  num('ipp.upload.maxFileSize', 500, 'Largest single file accepted, in MB.', { min: 1 }, 'upload'),
  num('ipp.upload.chunkSize', 0, 'Send larger files in chunks of this many MB (for proxies with request limits). 0 = off.', { min: 0 }, 'upload'),
  num('ipp.upload.rateLimit', 60, 'Files per minute per visitor address per share. 0 = no limit.', { min: 0 }, 'upload'),
  num('ipp.upload.byteBudget', 10240, 'MB accepted per share per hour, all visitors together. 0 = no limit.', { min: 0 }, 'upload'),
  str('ipp.upload.filenamePrefix', 'ipp_upload_', 'Prefix added to every stored filename.', undefined, 'upload'),
  str('ipp.upload.notice', 'Uploaded photos may not appear in the gallery immediately.', 'Text shown below the upload area. Empty hides it.', undefined, 'upload'),
  bool('ipp.upload.askName', true, 'Show the optional "Your name" field; the name goes into the stored filename.', 'upload'),
  str('ipp.upload.fieldSeparator', ',', 'Single character that ends each visitor field in a stored filename.', undefined, 'upload'),
  { ...str('ipp.upload.notifyUrl', '', 'URL that receives a JSON POST per stored file. Empty = off.', undefined, 'upload'), secret: true },
  json('ipp.upload.notifyHeaders', {}, 'Extra headers for notifications, e.g. {"Authorization": "Bearer ..."}.', 'upload', true),
  num('ipp.upload.notifyTimeout', 10000, 'Milliseconds to wait for the notification URL.', { min: 0 }, 'upload')
]

/** Lookup by dotted path. */
export const OPTIONS_BY_PATH: ReadonlyMap<string, OptionDef> = new Map(OPTIONS.map(o => [o.path, o]))

/**
 * Non-option variables each app reads directly (not through the config), so
 * the loader doesn't flag them as unknown and the docs can list them.
 */
export const RUNTIME_ENV = [
  { env: 'IMMICH_URL', app: 'both', description: 'Required. Immich as reached from inside the container, e.g. http://immich_server:2283.' },
  { env: 'PUBLIC_BASE_URL', app: 'both', description: 'Public URL of IPP, no trailing slash. Used for og:image link previews; the upload service links back with it.' },
  { env: 'IPP_PORT', app: 'both', description: 'Port to listen on inside the container. Default 3000.' },
  { env: 'LOG_LEVEL', app: 'both', description: 'error | warn | info | debug | trace. Default info. debug adds a per-request access log and the full effective config.' },
  { env: 'TZ', app: 'both', description: 'Time zone for log timestamps, e.g. America/New_York. Default UTC.' },
  { env: 'IMMICH_API_KEY', app: 'upload', description: 'Only for the tag-uploads CLI.' }
] as const
