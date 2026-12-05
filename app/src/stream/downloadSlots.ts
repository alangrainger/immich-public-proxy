import { addNoStoreHeaders, addressBucket, getNumericConfigOption, log as rootLog } from '@ipp/core'
import type { Request, Response } from 'express-serve-static-core'

const log = rootLog.child('zip')

/** Seconds a refused visitor is told to wait before starting another zip. */
const RETRY_AFTER_SECONDS = 30

// Zips running now, per visitor address (IPv6: per /64)
const active = new Map<string, number>()

/** Zips currently running for this visitor's address. Exported for tests. */
export function activeDownloads (ip: string | undefined): number {
  return active.get(addressBucket(ip)) ?? 0
}

/**
 * Run a zip download if the visitor has fewer than `IPP_MAX_CONCURRENT_DOWNLOADS`
 * running (0 = no limit), else answer 429 with `Retry-After`. Each zip pulls
 * every file in the share from Immich, so a handful of parallel requests from
 * one address would otherwise multiply that load without bound.
 */
export async function withDownloadSlot (req: Request, res: Response, run: () => Promise<void>): Promise<void> {
  const limit = getNumericConfigOption('ipp.maxConcurrentDownloads', 2)
  const bucket = addressBucket(req.ip)
  const running = active.get(bucket) ?? 0
  if (limit > 0 && running >= limit) {
    log.info('Refused a zip download from ' + bucket + ': ' + running + ' already running')
    addNoStoreHeaders(res)
    res.set('Retry-After', String(RETRY_AFTER_SECONDS))
    res.status(429).send()
    return
  }
  active.set(bucket, running + 1)
  try {
    await run()
  } finally {
    const left = (active.get(bucket) ?? 1) - 1
    if (left > 0) active.set(bucket, left)
    else active.delete(bucket)
  }
}
