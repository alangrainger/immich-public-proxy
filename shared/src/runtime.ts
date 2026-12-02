import type { Server } from 'http'
import type { Express, NextFunction, Request, Response } from 'express-serve-static-core'
import { ConfigError, loadConfig, logEffectiveConfig } from './config/loader'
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
  const shutdown = (signal: string) => {
    log.info('Received ' + signal + ', shutting down')
    server.close()
    process.exit(0)
  }
  process.on('SIGTERM', () => shutdown('SIGTERM'))
  process.on('SIGINT', () => shutdown('SIGINT'))

  const server = app.listen(port, () => {
    log.info(label + ' listening on port ' + port)
    enforceMinimumImmichVersion().catch(e => log.error('Immich version check failed', e))
  })
  return server
}
