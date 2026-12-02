import { NextFunction, Request, Response } from 'express-serve-static-core'
import { resolve } from 'path'
import { getConfigOption } from './config/access'
import { accessible } from './immich/client'

/** Static assets both apps serve from core: pico, the Inter font, the favicon and theme.css. */
export const CORE_PUBLIC_DIR = resolve(__dirname, '../public')

/**
 * Apply the response headers configured under `ipp.responseHeaders` to the
 * given Response. Used by route handlers to attach the default Cache-Control
 * and CORS values from `IPP_RESPONSE_HEADERS`.
 */
export function addResponseHeaders (res: Response): void {
  Object.entries(getConfigOption('ipp.responseHeaders', {}) as { [key: string]: string })
    .forEach(([header, value]) => {
      res.set(header, value)
    })
}

/** Stop browsers and shared caches storing a response: a password-protected share, or an error. */
export function addNoStoreHeaders (res: Response): void {
  res.set('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate')
  res.set('Pragma', 'no-cache')
  res.set('Expires', '0')
}

/**
 * A signal that aborts when the visitor's connection closes before the
 * response has finished, so the request to Immich stops with it.
 */
export function abortOnClose (res: Response): AbortSignal {
  const controller = new AbortController()
  const onClose = () => { if (!res.writableFinished) controller.abort() }
  res.once('close', onClose)
  if (res.closed) onClose()
  return controller.signal
}

/**
 * A `GET /healthcheck` handler: `body` while Immich answers, else 503. Never
 * cached, so a browser or CDN can't answer for a service that has gone.
 */
export function healthcheckHandler (body: string) {
  return async (_req: Request, res: Response): Promise<void> => {
    addNoStoreHeaders(res)
    if (await accessible()) {
      res.send(body)
    } else {
      res.status(503).send()
    }
  }
}

/** IPP's `GET /healthcheck`: `ok` while Immich answers, else 503. */
export const healthcheck = healthcheckHandler('ok')

/**
 * Route parameters as IPP's routes see them. Express 5 types every parameter
 * as `string | string[]` because a wildcard (`*name`) yields an array; no IPP
 * route uses a wildcard parameter, so each value is a single string (or
 * absent, for an optional `{/:name}` segment).
 */
export type RouteParams = { [name: string]: string }

/** A request reaching one of IPP's routes; see `RouteParams`. */
export type RouteRequest = Request<RouteParams>

/**
 * Wrap an async route handler so a rejected promise is passed to Express's
 * error chain (and on to `errorHandler`).
 */
export function asyncHandler (fn: (req: RouteRequest, res: Response, next: NextFunction) => Promise<unknown>) {
  return (req: RouteRequest, res: Response, next: NextFunction): void => {
    fn(req, res, next).catch(next)
  }
}

/**
 * Restrict a route parameter to a set of values. Express 5 route paths can no
 * longer do this inline (Express 4's `/:shareType(share|s)`), so the route
 * declares a plain `:shareType` and puts this first in its handler list.
 * A value outside `allowed` skips the rest of the route with `next('route')`,
 * so matching carries on exactly as if the path had not matched. With
 * `optional`, an absent parameter (an unused `{/:name}` segment) passes too.
 */
export function paramIn (name: string, allowed: readonly string[], optional = false) {
  return (req: RouteRequest, _res: Response, next: NextFunction): void => {
    const value = req.params[name] as string | undefined
    if (value === undefined ? optional : allowed.includes(value)) {
      next()
    } else {
      next('route')
    }
  }
}

/** `/:shareType` restricted to the two share URL forms: `/share/<key>` and `/s/<slug>`. */
export const shareTypeParam = paramIn('shareType', ['share', 's'])

/**
 * Escape a literal path for use as an Express 5 route path, whose syntax
 * (path-to-regexp 8) reserves `:`, `*`, `?`, `+`, `!`, `(`, `)`, `[`, `]`,
 * `{`, `}` and `\`. For paths built from configuration, such as the upload
 * service's healthcheck probe, so an unusual character cannot break routing.
 */
export function escapeRoutePath (path: string): string {
  return path.replace(/[:*?+!()[\]{}\\]/g, '\\$&')
}
