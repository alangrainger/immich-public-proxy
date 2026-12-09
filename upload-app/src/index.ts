#!/usr/bin/env node

import 'dotenv/config'
import express, { RequestHandler, Router } from 'express'
import { Response } from 'express-serve-static-core'
import { h } from 'preact'
import {
  addNoStoreHeaders,
  accessLog,
  asyncHandler,
  bootstrap,
  CORE_PUBLIC_DIR,
  decodeCookie,
  errorHandler,
  getKeyTypeFromShare,
  healthcheckHandler,
  invalidPasswordResponse,
  isKey,
  KeyType,
  listen,
  logShareView,
  maskPath,
  recordShareMiss,
  refuseShareLookup,
  shareLookupWait,
  Password,
  renderPage,
  respondToInvalidRequest,
  RouteParams,
  RouteRequest,
  securityHeaders,
  contentSecurityPolicy,
  sessionMiddleware,
  SharedLink,
  shareTypeParam,
  slugLinksDisabled,
  title,
  unlockHandler
} from '@ipp/core'
import { askName, chunkSize, galleryUrl, maxFileSize, uploadNotice } from './config'
import { createChunkedReceiver, createChunkedUploads } from './chunked'
import { uploadAllowed } from './gate'
import { createUploadAdmission, createUploadReceiver } from './receive'
import { getShare } from './share'
import { ASSET_VERSION } from './version'
import { UploadPage } from './view/upload'

/*
  Must run before any code that calls getConfigOption: reads every IPP_*
  environment variable (see CONFIGURATION.md) and sets up logging.
*/
bootstrap('upload', decodeURIComponent(ASSET_VERSION))

const admit = createUploadAdmission()
const receiveUpload = createUploadReceiver(admit)
const chunkBytes = chunkSize()
const chunked = chunkBytes > 0 && createChunkedReceiver(admit, createChunkedUploads({ chunkSize: chunkBytes }), chunkBytes)
const inProduction = process.env.NODE_ENV === 'production'

const app = express()
app.disable('x-powered-by')
app.use(securityHeaders(app))
app.use(accessLog())

/*
  The server has no whole-request timeout (see `requestTimeout` at the end),
  so nothing else stops a sender trickling a body to a route that has already
  answered. A request that carries a body closes its connection once the
  response is sent, read or not. Each upload is its own request, so no
  visitor loses a connection worth keeping.
*/
app.use((req, res, next) => {
  if (req.headers['content-length'] || req.headers['transfer-encoding']) res.set('Connection', 'close')
  next()
})

/**
 * Drop a request that has no response within `ms`. For a route that reads
 * its body before answering: with no whole-request timeout, a slow sender
 * would otherwise hold it open forever.
 */
function bodyDeadline (ms: number): RequestHandler {
  return (req, res, next) => {
    const timer = setTimeout(() => req.destroy(), ms)
    res.once('close', () => clearTimeout(timer))
    next()
  }
}

/*
  [ROUTE] Healthcheck, reachable at the root whatever the mount prefix, so one
  compose healthcheck fits both routing shapes. It answers `upload-ok` where
  IPP answers `ok`, so the owner can tell which service a route reached.
*/
const healthcheck = healthcheckHandler('upload-ok')
app.get(['/healthcheck', '/share/healthcheck'], asyncHandler(healthcheck))

const router = Router()
// IPP's policy (IPP_CONTENT_SECURITY_POLICY) with framing forbidden outright
const uploadCsp = contentSecurityPolicy("'none'")

for (const dir of ['public', CORE_PUBLIC_DIR]) {
  router.use('/share/static/' + ASSET_VERSION, express.static(dir, { immutable: inProduction, maxAge: inProduction ? '365d' : 0 }))
  router.use('/share/static', express.static(dir))
}

// Everything past the static assets is never cached, and no page may be framed
router.use((_req, res, next) => {
  addNoStoreHeaders(res)
  res.set('X-Frame-Options', 'DENY')
  res.set('Content-Security-Policy', uploadCsp)
  next()
})
router.use(sessionMiddleware({ name: 'upload-session' }))

/*
  [ROUTE] Healthcheck under the mount prefix. Before the share routes, which
  would otherwise read "healthcheck" as a key
*/
router.get(['/healthcheck', '/share/healthcheck'], asyncHandler(healthcheck))

type ShareResolution =
  | { ok: true, link: SharedLink, keyType: KeyType }
  | { ok: false, reason: string, passwordRequired?: boolean, retryAfter?: number }

/** Validate the share in the URL against Immich, with the password from the session cookie. */
async function resolveShare (req: RouteRequest): Promise<ShareResolution> {
  const keyType = getKeyTypeFromShare(req.params.shareType)
  if (slugLinksDisabled(keyType)) return { ok: false, reason: 'Slug links are disabled (IPP_ALLOW_SLUG_LINKS=false)' }
  if (!isKey(req.params.key)) return { ok: false, reason: 'Invalid key for ' + maskPath(req.path) }
  const wait = shareLookupWait(req)
  if (wait > 0) return { ok: false, reason: 'Too many unknown share links', retryAfter: wait }
  const share = await getShare(req.params.key, keyType, req.password)
  if (!share.valid) {
    recordShareMiss(req)
    return { ok: false, reason: 'Invalid share link' }
  }
  if (share.passwordRequired || !share.link) return { ok: false, reason: 'Password required', passwordRequired: true }
  return { ok: true, link: share.link, keyType }
}

/** Route handlers for an upload request: run `handler` once the share resolves, else answer with the 404 policy. */
function forUpload (handler: (req: RouteRequest, res: Response, link: SharedLink, keyType: KeyType) => unknown): RequestHandler<RouteParams>[] {
  return [shareTypeParam, decodeCookie, asyncHandler(async (req, res) => {
    const resolved = await resolveShare(req)
    if (!resolved.ok) {
      if (resolved.retryAfter) refuseShareLookup(res, resolved.retryAfter)
      else respondToInvalidRequest(res, 404, resolved.reason)
      return
    }
    await handler(req, res, resolved.link, resolved.keyType)
  })]
}

/*
  [ROUTE] Upload page, or the password page for a locked share
*/
router.get('/:shareType/:key', shareTypeParam, decodeCookie, asyncHandler(async (req, res) => {
  const key = req.params.key
  const resolved = await resolveShare(req)
  if (!resolved.ok && resolved.retryAfter) {
    refuseShareLookup(res, resolved.retryAfter)
    return
  }
  if (!resolved.ok && resolved.passwordRequired) {
    if (req.password) invalidPasswordResponse(req, res, key)
    logShareView(req, 'Password page for upload to', key, getKeyTypeFromShare(req.params.shareType))
    res.send(renderPage(h(Password, { shareKey: key, notifyInvalidPassword: !!req.password, basePath: req.baseUrl, shareType: req.params.shareType === 's' ? 's' : 'share' })))
    return
  }
  if (!resolved.ok || !uploadAllowed(resolved.link, resolved.keyType)) {
    respondToInvalidRequest(res, 404, resolved.ok ? 'Share does not accept uploads' : resolved.reason)
    return
  }
  logShareView(req, 'Upload page for', key, resolved.keyType, resolved.link)
  const gallery = galleryUrl()
  res.send(renderPage(h(UploadPage, {
    config: {
      uploadUrl: `${req.baseUrl}/${req.params.shareType}/${encodeURIComponent(key)}/upload`,
      maxFileSize: maxFileSize(),
      chunkSize: chunkBytes,
      title: title(resolved.link),
      askName: askName()
    },
    basePath: req.baseUrl,
    galleryLink: gallery && `${gallery}/${req.params.shareType}/${encodeURIComponent(key)}`,
    notice: uploadNotice()
  })))
}))

/*
  [ROUTE] Password unlock from the password page
*/
router.post('/share/unlock', bodyDeadline(10_000), express.json({ limit: '10kb' }), asyncHandler(unlockHandler))

/*
  [ROUTE] One file from a visitor, streamed to Immich
*/
router.post('/:shareType/:key/upload', forUpload(receiveUpload))

/*
  [ROUTES] A large file in chunks, when `ipp.upload.chunkSize` is set; see `chunked.ts`
*/
if (chunked) {
  router.post('/:shareType/:key/upload/start', forUpload(chunked.start))
  router.put('/:shareType/:key/upload/:id', forUpload(chunked.chunk))
  router.delete('/:shareType/:key/upload/:id', forUpload(chunked.cancel))
}

/*
  The same routes under `/upload` and at the root, so either reverse proxy
  shape works with no URL configuration: a hostname of its own forwards
  `/share/<key>`, a path on the IPP hostname forwards `/upload/share/<key>`.
  Handlers read the prefix they were reached by from `req.baseUrl`.
*/
app.use('/upload', router)
app.use('/', router)

/*
  [ROUTE] Everything else, including `/`, gets the 404 policy
*/
app.all('/{*path}', (req, res) => {
  addNoStoreHeaders(res)
  respondToInvalidRequest(res, 404, 'Invalid route ' + maskPath(req.path))
})

app.use(errorHandler)

const server = listen(app, 'Upload service')
/*
  A large video on a phone uplink outlasts any whole-request limit; the body
  has an idle timeout instead, and the connection rules at the top of this
  file cover every other route
*/
server.requestTimeout = 0
