/*
  Log redaction helpers. A share key in a log line is a working link to the
  photos, so logs carry only enough of it to tell shares apart.
*/

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

/**
 * Shorten a share key or slug for logs: enough to tell shares apart, not
 * enough to open one. A share key in a log is a working link to the photos.
 */
export function maskKey (key: string | undefined | null): string {
  if (!key) return String(key)
  return key.length <= 6 ? key.slice(0, 2) + '…' : key.slice(0, 6) + '…'
}

/**
 * Mask share keys and slugs in a request path. Asset IDs (UUIDs) and short
 * fixed segments (`share`, `photo`, `static`) are kept so the path stays useful.
 */
export function maskPath (path: string): string {
  const parts = path.split('/')
  return parts.map((part, i) => {
    if (!part || UUID.test(part)) return part
    // The segment after /s/ is a slug; anything long and random-looking is a key.
    if (parts[i - 1] === 's' || /^[A-Za-z0-9_-]{20,}$/.test(part)) return maskKey(part)
    return part
  }).join('/')
}
