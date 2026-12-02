import type { Server } from 'http'
import type { Express, NextFunction, Request, Response } from 'express-serve-static-core'
import { ConfigError, loadConfig, logEffectiveConfig } from './config/loader'
import { getConfigOption, getNumericConfigOption } from './config/access'
import { enforceMinimumImmichVersion } from './immich/client'
import { describeError, getLogLevel, isLevelEnabled, log } from './utils/log'
import { maskPath } from './utils/mask'

/*
  Process lifecycle shared by IPP and the upload service: config + logging
  bootstrap, the debug access log, listen, and crash/shutdown handling.
*/

/**
 * Load config from the environment and configure logging. On a config error
 * (e.g. a leftover `CONFIG` variable) logs it and exits, so the container
 * fails loudly instead of running with the wrong settings.
 */
export function bootstrap (component: 'ipp' | 'upload', version: string): void {
  try {
    loadConfig({ component })
  } catch (e) {
    if (e instanceof ConfigError) {
      log.error(e.message)
      process.exit(1)
    }
    throw e
  }
  log.info('Starting ' + (component === 'ipp' ? 'Immich Public Proxy' : 'IPP upload service') + ' ' + version +
    ' (node ' + process.version + ', log level ' + getLogLevel() + ', TZ ' + (process.env.TZ || 'UTC') + ')')
  if (!process.env.IMMICH_URL) log.error('IMMICH_URL is not set; every request to Immich will fail.')
  else log.info('Immich API at ' + process.env.IMMICH_URL.replace(/\/*$/, ''))
  logEffectiveConfig(component)
}

/**
 * The configured Content-Security-Policy with its `frame-ancestors`
 * directive set to `frameAncestors` (when given). Empty when the operator
 * turned CSP off; then a bare `frame-ancestors` policy is still returned for
 * a caller that asks for one, so framing protection never silently drops.
 */
export function contentSecurityPolicy (frameAncestors?: string): string {
  const configured = String(getConfigOption('ipp.contentSecurityPolicy', '') || '')
  if (!frameAncestors) return configured
  if (!configured) return 'frame-ancestors ' + frameAncestors
  const directives = configured.split(';').map(d => d.trim()).filter(d => d && !/^frame-ancestors\b/i.test(d))
  return [...directives, 'frame-ancestors ' + frameAncestors].join('; ')
}

/**
 * Apply `trust proxy` from IPP_TRUST_PROXY, then add baseline security
 * headers to every response:
 *
 *   X-Content-Type-Options: nosniff      no MIME sniffing of photos/videos
 *   Referrer-Policy: same-origin         a share URL is a credential; never send it off-site
 *   Cross-Origin-Opener-Policy: same-origin
 *   X-Frame-Options: SAMEORIGIN          legacy twin of CSP frame-ancestors
 *   Content-Security-Policy              IPP_CONTENT_SECURITY_POLICY (default strict, no inline script)
 *
 * Routes may override any of these afterwards with `res.set`.
 */
export function securityHeaders (app: Express) {
  app.set('trust proxy', getConfigOption('ipp.trustProxy', 'loopback, linklocal, uniquelocal'))
  const csp = contentSecurityPolicy()
  return (_req: Request, res: Response, next: NextFunction) => {
    res.set('X-Content-Type-Options', 'nosniff')
    res.set('Referrer-Policy', 'same-origin')
    res.set('Cross-Origin-Opener-Policy', 'same-origin')
    res.set('X-Frame-Options', 'SAMEORIGIN')
    if (csp) res.set('Content-Security-Policy', csp)
    next()
  }
}

/**
 * One line per request at debug: method, masked path, status, duration,
 * response size and client address. Healthchecks are logged at trace only,
 * so a container healthcheck doesn't flood the debug log.
 */
export function accessLog () {
  const http = log.child('http')
  return (req: Request, res: Response, next: NextFunction) => {
    if (!isLevelEnabled('debug')) return next()
    const start = process.hrtime.bigint()
    let logged = false
    const done = (aborted: boolean) => {
      if (logged) return
      logged = true
      const ms = Number(process.hrtime.bigint() - start) / 1e6
      const length = res.getHeader('Content-Length')
      const line = req.method + ' ' + maskPath(req.originalUrl.split('?')[0]) + ' ' +
        (aborted ? 'aborted' : res.statusCode) + ' ' + ms.toFixed(1) + 'ms' +
        (length ? ' ' + length + 'B' : '') + ' ' + (req.ip || '-')
      if (/healthcheck$/.test(req.path)) http.trace(line)
      else http.debug(line)
    }
    res.on('finish', () => done(false))
    res.on('close', () => done(!res.writableFinished))
    next()
  }
}

/**
 * Start listening, check the Immich version, and install crash and shutdown
 * handlers. Returns the server so callers can tune timeouts.
 */
export function listen (app: Express, label: string): Server {
  const port = Number(process.env.IPP_PORT) || 3000

  // Exit non-zero on an uncaught exception, so the container restarts
  process.on('uncaughtException', (err) => {
    log.error('Uncaught exception, exiting: ' + (err?.stack || err))
    server.close()
    process.exit(1)
  })
  /*
    Log only: with asyncHandler routing request errors into errorHandler, a
    stray rejection from a background task (the version check, etc.) is not
    worth killing every in-flight request for.
  */
  process.on('unhandledRejection', (reason) => {
    log.error('Unhandled promise rejection: ' + (reason instanceof Error ? (reason.stack || reason.message) : describeError(reason)))
  })
  /*
    Graceful stop: refuse new connections, drop idle keep-alives, and give
    in-flight downloads and uploads IPP_SHUTDOWN_TIMEOUT seconds to finish
    before exiting. Keep that below the container's stop timeout (Podman and
    Docker send SIGKILL after 10 s unless StopTimeout / stop_grace_period says
    otherwise).
  */
  let stopping = false
  const shutdown = (signal: string) => {
    if (stopping) return
    stopping = true
    const timeoutMs = Math.max(0, getNumericConfigOption('ipp.shutdownTimeout', 8)) * 1000
    log.info('Received ' + signal + ', shutting down (waiting up to ' + timeoutMs / 1000 + ' s for open requests)')
    const timer = setTimeout(() => {
      log.warn('Shutdown timeout reached; closing remaining connections')
      server.closeAllConnections()
      process.exit(0)
    }, timeoutMs)
    timer.unref()
    server.close(() => {
      log.info('All connections closed')
      process.exit(0)
    })
    server.closeIdleConnections()
  }
  process.on('SIGTERM', () => shutdown('SIGTERM'))
  process.on('SIGINT', () => shutdown('SIGINT'))

  const server = app.listen(port, () => {
    log.info(label + ' listening on port ' + port)
    enforceMinimumImmichVersion().catch(e => log.error('Immich version check failed', e))
  })
  return server
}
