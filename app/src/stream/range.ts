/*
  HTTP Range handling for video playback (RFC 9110 section 14). Only the first
  range of a multi-range request is honoured, which is what browsers send for
  media anyway; Immich would answer a multipart range with one part too.
*/

/** One byte range: `start` to `end` inclusive (`end` open when omitted), or the last `suffix` bytes. */
export type ByteRange =
  | { start: number, end?: number }
  | { suffix: number }

/** Bytes requested from Immich for an open-ended range, so a `<video>` streams in chunks. */
export const VIDEO_CHUNK_BYTES = 2_500_000

/**
 * Parse a `Range` header. Undefined when there is none or it can't be used,
 * in which case the whole file is served with 200, as RFC 9110 allows.
 */
export function parseRange (header: string | undefined): ByteRange | undefined {
  const match = /^\s*bytes\s*=\s*(\d*)\s*-\s*(\d*)\s*(?:,.*)?$/i.exec(header ?? '')
  if (!match) return undefined
  const [, first, last] = match
  if (first === '') {
    const suffix = Number(last)
    return last !== '' && Number.isSafeInteger(suffix) && suffix > 0 ? { suffix } : undefined
  }
  const start = Number(first)
  if (!Number.isSafeInteger(start)) return undefined
  if (last === '') return { start }
  const end = Number(last)
  if (!Number.isSafeInteger(end) || end < start) return undefined
  return { start, end }
}

/**
 * The `Range` header to send Immich for `range`. An open-ended range is
 * capped at `chunkBytes`; a suffix range is passed on unchanged.
 */
export function upstreamRange (range: ByteRange, chunkBytes = VIDEO_CHUNK_BYTES): string {
  if ('suffix' in range) return 'bytes=-' + range.suffix
  return 'bytes=' + range.start + '-' + (range.end ?? range.start + chunkBytes - 1)
}
