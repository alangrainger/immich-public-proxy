import { Application } from 'express-serve-static-core'
import { getConfigOption } from './config/access'
import { log } from './utils/log'

/** A value for Express's `trust proxy` setting, less `true`. */
export type TrustProxy = false | number | string | string[]

/**
 * `ipp.trustProxy` as a value for Express's `trust proxy` setting: the number
 * of reverse proxies in front of the app, or the addresses or subnets of the
 * proxies to trust. `false`, the default, trusts none, so `req.ip` is the
 * address that connected.
 *
 * `true` is refused. It takes the leftmost `X-Forwarded-For` entry, which is
 * whatever the sender wrote, so any visitor could pick the address the rate
 * limits count them under.
 */
export function trustProxySetting (): TrustProxy {
  const configured = getConfigOption('ipp.trustProxy', false)
  if (configured === false || configured === 0 || configured === null) return false
  if (typeof configured === 'number' && Number.isInteger(configured) && configured > 0) return configured
  if (typeof configured === 'string' && configured.trim()) return configured
  if (Array.isArray(configured) && configured.length && configured.every(entry => typeof entry === 'string' && entry.trim())) {
    return configured as string[]
  }
  log.warn(configured === true
    ? 'ipp.trustProxy is true, which would let a visitor forge their address. It is ignored. ' +
      'Use the number of reverse proxies in front of this container, for example 1.'
    : 'ipp.trustProxy is ignored: it must be a number of proxies, an address or subnet, or a list of them.')
  return false
}

/**
 * Apply `ipp.trustProxy` to an Express app. With it set, `req.ip` is the
 * visitor's address rather than the reverse proxy's, which is what the upload
 * rate limit and the unlock limit count by, and `req.protocol` follows
 * `X-Forwarded-Proto`.
 */
export function applyTrustProxy (app: Application): void {
  const setting = trustProxySetting()
  if (setting === false) return
  try {
    app.set('trust proxy', setting)
  } catch (e) {
    // Express refuses an address or subnet it can't parse
    log.warn('ipp.trustProxy is ignored: ' + (e instanceof Error ? e.message : String(e)))
    app.set('trust proxy', false)
  }
}
