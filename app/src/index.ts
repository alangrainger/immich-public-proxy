#!/usr/bin/env node

import 'dotenv/config'
import express from 'express'
import type { Response } from 'express-serve-static-core'
import {
  addNoStoreHeaders,
  addResponseHeaders,
  Asset,
  AssetType,
  asyncHandler,
  CORE_PUBLIC_DIR,
  decodeCookie,
  errorHandler,
  escapeRoutePath,
  getConfigOption,
  bootstrap,
  getKeyTypeFromShare,
  healthcheck,
  isId,
  isKey,
  KeyType,
  listen,
  maskPath,
  recordShareMiss,
  refuseShareLookup,
  shareLookupWait,
  accessLog,
  paramIn,
  renderPage,
  respondToInvalidRequest,
  RouteRequest,
  securityHeaders,
  sessionMiddleware,
  setInvalidRequestHandler,
  SharedLink,
  shareTypeParam,
  slugLinksDisabled,
  unlockHandler
} from '@ipp/core'
import { fetchAssetDetail, getShareByKey, handleShareRequest } from './immich'
import { buildAssetMetadata } from './gallery/metadata'
import { assetBuffer } from './stream/asset'
import { downloadAssets } from './stream/download'
import { withDownloadSlot } from './stream/downloadSlots'
import { ImageSize } from './types'
import { canDownload, findMotionPhotoStill, uploadHealthcheck } from './share'
import { respondToInvalidRequest as ippInvalidRequestHandler } from './invalidRequestHandler'
import { APP_VERSION, ASSET_VERSION } from './version'
import { h } from 'preact'
import { Home } from './view/home'

/*
  Must run before any code that calls getConfigOption: reads every IPP_*
  environment variable (see CONFIGURATION.md) and sets up logging.
*/
bootstrap('ipp', APP_VERSION)

/*
  Route every invalid response, including core's, through IPP's handler file,
  so an operator's mounted replacement applies everywhere.
*/
setInvalidRequestHandler(ippInvalidRequestHandler)

const app = express()
app.use(securityHeaders(app))
app.use(accessLog())
app.use(sessionMiddleware({ name: 'session' }))
// For parsing the selective-download form POST (form-encoded body)
app.use(express.urlencoded({ extended: false, limit: '1mb' }))

/** Serve IPP's own `public` folder, then core's, at `path`. */
function serveStatic (path: string, options: Parameters<typeof express.static>[1] = {}) {
  for (const dir of ['public', CORE_PUBLIC_DIR]) {
    app.use(path, express.static(dir, { ...options, setHeaders: addResponseHeaders }))
  }
}

// Cache-busted, immutable static assets under a per-release version segment.
const inProduction = process.env.NODE_ENV === 'production'
serveStatic('/share/static/' + ASSET_VERSION, { immutable: inProduction, maxAge: inProduction ? '365d' : 0 })
serveStatic('/share/static')
// The same assets on /, to allow for /robots.txt and /favicon.ico
serveStatic('/')
app.disable('x-powered-by')

/*
  Shared route guards. Several routes need the same "resolve a share, reject
  invalid / password-protected ones, optionally find the requested asset"
  preamble. These return a discriminated result so each route keeps control of
  its own response (e.g. the photo route redirects on password where the meta
  and download routes return 401), while the validation order and the
  `valid`/`link`/`passwordRequired` checks live in one place.
*/
type Unresolved = { ok: false, status: number, reason: string, passwordRequired?: boolean, retryAfter?: number }

type ShareResolution =
  | { ok: true, link: SharedLink }
  | Unresolved

type SharedAssetResolution =
  | { ok: true, link: SharedLink, asset: Asset }
  | Unresolved

/** Answer a request whose share didn't resolve: 429 for a visitor over the unknown-share limit, else the 404 policy. */
function respondUnresolved (res: Response, resolved: Unresolved): void {
  if (resolved.retryAfter) refuseShareLookup(res, resolved.retryAfter)
  else respondToInvalidRequest(res, resolved.status, resolved.reason)
}

async function resolveShare (req: RouteRequest, keyType: KeyType): Promise<ShareResolution> {
  if (slugLinksDisabled(keyType)) {
    return { ok: false, status: 404, reason: 'Slug links are disabled (IPP_ALLOW_SLUG_LINKS=false)' }
  }
  if (!isKey(req.params.key)) {
    return { ok: false, status: 404, reason: 'Invalid key for ' + maskPath(req.path) }
  }
  const wait = shareLookupWait(req)
  if (wait > 0) {
    return { ok: false, status: 429, reason: 'Too many unknown share links', retryAfter: wait }
  }
  // The password is provided from the encrypted session cookie (if set) by
  // decodeCookie. Validating the share here prevents direct URL access from
  // bypassing password protection.
  const share = await getShareByKey(req.params.key, req.password, keyType)
  if (!share?.valid) {
    recordShareMiss(req)
    return { ok: false, status: 404, reason: 'Invalid share link' }
  }
  // Before the link check: a password-required answer carries no link.
  // Safe to tell apart from a wrong id: a cookie only ever holds a password
  // Immich accepted at unlock time (see unlockHandler).
  if (share.passwordRequired) {
    return { ok: false, status: 401, reason: 'Password required', passwordRequired: true }
  }
  if (!share.link) {
    return { ok: false, status: 404, reason: 'Invalid share link' }
  }
  return { ok: true, link: share.link }
}

async function resolveSharedAsset (req: RouteRequest, keyType: KeyType, allowMotion = false): Promise<SharedAssetResolution> {
  if (!isId(req.params.id)) {
    return { ok: false, status: 404, reason: 'Invalid ID for ' + maskPath(req.path) }
  }
  const resolved = await resolveShare(req, keyType)
  if (!resolved.ok) return resolved
  // Confirm the asset belongs to this share (defence in depth - Immich also
  // enforces this via the share key).
  const asset = resolved.link.assets.find(a => a.id === req.params.id)
  if (asset) return { ok: true, link: resolved.link, asset }
  // A motion photo's clip is a hidden asset outside the share's asset list.
  // Serve it on the video route only, and only if a shared still points at it.
  if (allowMotion) {
    const parent = findMotionPhotoStill(resolved.link, req.params.id)
    if (parent) {
      return {
        ok: true,
        link: resolved.link,
        // Streams inline, so the still's filename / mime must not carry over.
        asset: { ...parent, id: req.params.id, type: AssetType.video, originalFileName: undefined, originalMimeType: undefined }
      }
    }
  }
  return { ok: false, status: 404, reason: 'Asset not found in share' }
}

/** The optional `{/:mode}` segment of a share URL: absent, or `download`. */
const downloadModeParam = paramIn('mode', ['download'], true)

/*
  [ROUTE] Healthcheck, on /share/healthcheck and the legacy /healthcheck
*/
app.get(/^(|\/share)\/healthcheck$/, asyncHandler(healthcheck))

/*
  [ROUTE] The upload service's healthcheck path, when the service is assumed
  to be at a path on this hostname. The gallery page probes it before showing
  the "Add photos" button. With the upload service routed in front of IPP the
  probe never gets here; without it, this answers "nothing here" as a 204
  rather than a 404, so the probe is neither a console error in the browser
  nor a hit on the 404 policy.
*/
const uploadProbe = uploadHealthcheck()
if (uploadProbe) {
  app.get(escapeRoutePath(uploadProbe), (_req, res) => {
    addNoStoreHeaders(res)
    res.status(204).end()
  })
}

/*
  [ROUTE] The main URL a visitor opens from a shared link
*/
app.get('/:shareType/:key{/:mode}', shareTypeParam, downloadModeParam, decodeCookie, asyncHandler(async (req, res) => {
  const keyType = getKeyTypeFromShare(req.params.shareType)

  if (slugLinksDisabled(keyType)) {
    respondToInvalidRequest(res, 404, 'Slug links are disabled (IPP_ALLOW_SLUG_LINKS=false)')
  } else {
    await handleShareRequest({
      req,
      key: req.params.key,
      keyType,
      mode: req.params.mode,
      password: req.password
    }, res)
  }
}))

/*
  [ROUTE] Password unlock from the password page
*/
app.post('/share/unlock', express.json({ limit: '10kb' }), asyncHandler(unlockHandler))

/*
  [ROUTE] Selective download - POST a list of asset IDs, get a zip of just those.
  The list arrives as a single "assets" form field containing a JSON array.
  Validates each ID against share.assets so the request can't pull anything
  outside the share.
*/
app.post('/:shareType/:key/download', shareTypeParam, decodeCookie, asyncHandler(async (req, res) => {
  const keyType = getKeyTypeFromShare(req.params.shareType)
  let requestedIds: unknown
  try {
    requestedIds = JSON.parse(String(req.body?.assets ?? '[]'))
  } catch (e) {
    respondToInvalidRequest(res, 400, 'Malformed assets list')
    return
  }
  if (!Array.isArray(requestedIds) || requestedIds.length === 0) {
    respondToInvalidRequest(res, 400, 'No assets selected')
    return
  }

  const resolved = await resolveShare(req, keyType)
  if (!resolved.ok) {
    respondUnresolved(res, resolved)
    return
  }
  if (!canDownload(resolved.link)) {
    respondToInvalidRequest(res, 403, 'Downloads disabled for this share')
    return
  }

  const requested = new Set(requestedIds.map(String))
  const validAssets = resolved.link.assets.filter(a => requested.has(a.id))
  if (validAssets.length === 0) {
    respondToInvalidRequest(res, 400, 'No valid assets in selection')
    return
  }

  await withDownloadSlot(req, res, () => downloadAssets(res, resolved.link, validAssets))
}))

/*
  [ROUTE] Catch accidental POST requests to share URLs (e.g. from browser history
  state issues) and force a clean GET redirect.
  See https://github.com/alangrainger/immich-public-proxy/pull/205
*/
app.post('/:shareType/:key{/:mode}', shareTypeParam, downloadModeParam, (req, res) => {
  res.redirect(303, req.originalUrl)
})

/*
  [ROUTE] Direct link to a photo or video asset
*/
app.get('/share/:type/:key/:id{/:size}', paramIn('type', ['photo', 'video']), decodeCookie, asyncHandler(async (req, res) => {
  addResponseHeaders(res)

  if (req.params.size && !Object.values(ImageSize).includes(req.params.size as ImageSize)) {
    respondToInvalidRequest(res, 404, 'Invalid size parameter ' + maskPath(req.path))
    return
  }

  // Always key auth: this route has no slug form
  const resolved = await resolveSharedAsset(req, KeyType.key, req.params.type === 'video')
  if (!resolved.ok) {
    // Password-protected: redirect to the share page so the visitor gets the
    // unlock prompt, rather than returning an error.
    if (resolved.passwordRequired) {
      res.redirect('/share/' + req.params.key)
      return
    }
    respondUnresolved(res, resolved)
    return
  }
  // `original` is the download tier (gallery/sizing.ts): refuse it when this
  // share's downloads are off, so IPP_ALLOW_DOWNLOAD is enforced, not just a
  // hidden button. Display never asks for it: GIFs and videos reach their
  // original bytes through the preview tier and /video/playback.
  if (req.params.size === ImageSize.original && !canDownload(resolved.link)) {
    respondToInvalidRequest(res, 404, 'Downloads disabled for this share')
    return
  }
  if (resolved.link.password) addNoStoreHeaders(res)
  const asset: Asset = {
    ...resolved.asset,
    type: req.params.type === 'video' ? AssetType.video : resolved.asset.type
  }

  const request = {
    req,
    key: req.params.key,
    range: req.headers.range || ''
  }
  await assetBuffer(request, res, asset, req.params.size, resolved.link, req.params.type === 'video')
}))

/*
  [ROUTE] On-demand per-asset metadata for lazy album items.

  Album shares enumerate their assets from the timeline API, which yields
  grid-only data (no exif / filename / description). When such an item opens
  in the lightbox, the client fetches its detail from here. The id is
  validated against the share's asset set (defence in depth - Immich also
  enforces this via the share key) before we fetch `GET /assets/:id`.
*/
app.get('/:shareType/meta/:key/:id', shareTypeParam, decodeCookie, asyncHandler(async (req, res) => {
  addResponseHeaders(res)

  const resolved = await resolveSharedAsset(req, getKeyTypeFromShare(req.params.shareType))
  if (!resolved.ok) {
    respondUnresolved(res, resolved)
    return
  }

  if (resolved.link.password) addNoStoreHeaders(res)

  const detail = await fetchAssetDetail(resolved.asset)
  if (!detail) {
    respondToInvalidRequest(res, 404, 'Asset detail unavailable for ' + req.params.id)
    return
  }

  res.json(buildAssetMetadata(detail, resolved.link))
}))

/*
  [ROUTE] Home page, so the root shows *something*, as requested in
  https://github.com/alangrainger/immich-public-proxy/discussions/19.
  Turned off by IPP_SHOW_HOME_PAGE=false
*/
if (getConfigOption('ipp.showHomePage', true)) {
  app.get(/^\/(|share)\/*$/, (_req, res) => {
    addResponseHeaders(res)
    res.send(renderPage(h(Home, {})))
  })
}

/*
  [ROUTE] Send a 404 for all other routes and methods. `all`, so a POST or DELETE to an
  unknown path gets the same policy instead of Express's own HTML error page.
*/
app.all('/{*path}', (req, res) => {
  respondToInvalidRequest(res, 404, 'Invalid route ' + maskPath(req.path))
})

app.use(errorHandler)

listen(app, 'Immich Public Proxy')
