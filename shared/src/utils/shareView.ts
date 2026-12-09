import type { Request } from 'express'
import { KeyType, SharedLink } from '../types'
import { log } from './log'
import { maskKey } from './mask'

/** Drop control characters and cap the length, so a visitor-supplied header can't forge or flood log lines. */
function cleanForLog (value: unknown, max: number): string {
  // eslint-disable-next-line no-control-regex
  const text = String(value ?? '').replace(/[\u0000-\u001f\u007f]+/g, ' ').trim()
  return text.length > max ? text.slice(0, max) + '…' : text
}

/**
 * One INFO line each time someone opens a share: when (the logger's own
 * timestamp), who (client address, as resolved behind `IPP_TRUST_PROXY`),
 * what (masked share key or slug, album name, item count) and with what
 * (user agent). Asset requests inside the gallery stay at debug, so a
 * gallery opening is one line, not hundreds. A full key opens the share, so
 * only the masked form is logged.
 *
 * `what` completes the sentence "<what> share ...", e.g. `Viewed` or `Password page for`.
 */
export function logShareView (req: Request, what: string, key: string, keyType: KeyType | undefined, link?: SharedLink): void {
  const album = link?.album?.albumName ? ' "' + cleanForLog(link.album.albumName, 60) + '"' : ''
  const items = link ? ' (' + link.assets.length + (link.assets.length === 1 ? ' item)' : ' items)') : ''
  log.child('share').info(what + ' ' + (keyType === KeyType.slug ? 'slug ' : 'share ') + maskKey(key) + album + items +
    ' from ' + (req.ip || 'unknown') + ' - ' + cleanForLog(req.get('user-agent') || 'no user agent', 100))
}
