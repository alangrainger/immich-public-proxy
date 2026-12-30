import { pipeline, PassThrough, Readable } from 'stream'
import { finished as streamEnd } from 'stream/promises'
import crypto from 'crypto'
import { Request, Response } from 'express-serve-static-core'
import { KeyType, log, respondToInvalidRequest, SharedLink } from '@ipp/core'
import { ForwardResult, forwardUpload } from './forward'
import { Admit, Admitted, BODY_IDLE_MS, BODY_MIN_BYTES_PER_INTERVAL, declaredLength, finishUpload, incomingUpload, refuse } from './receive'
import { createIdleTimeoutStream, IdleTimeoutError } from './idleTimeoutStream'

/*
  A file larger than `ipp.upload.chunkSize` is sent in chunks, for a reverse
  proxy or CDN that caps each request body (Cloudflare refuses any over
  100 MB). Immich has no resumable upload, so `start` opens the usual single
  `POST /assets` with a pipe as its body, and each chunk streams into that
  pipe as it arrives. The offset counts bytes written, so a chunk cut off
  partway is continued from where it stopped, and nothing is buffered.

  The uploads in progress are the service's only state, held in memory and
  lost on a restart. An upload is cancelled, and its byte budget given back,
  unless each chunk's worth of new bytes arrives in time. Only new bytes
  count, so keeping an upload open costs the sender real bandwidth.

  After the last byte, Immich may store the file whatever the visitor does
  next. From then on the visitor cannot cancel, the same timer limits the
  wait for Immich's answer, and the byte budget is not given back.
*/

/*
  Behind a CDN that buffers each request, the service sees nothing while a
  chunk is on its way, so the time is as long as one chunk takes at
  0.5 Mbit/s, and never less than 5 minutes. The first chunk gets the same
  time, as its first byte can arrive a full chunk time after `start`.
*/
const CHUNK_MIN_BYTES_PER_SECOND = 62_500
const CHUNK_MIN_IDLE_MS = 5 * 60_000

/*
  Each open upload holds a request to Immich. A visitor who fills the limit
  can block large files to the share for a while, as the byte budget can.
*/
const MAX_OPEN_PER_SHARE = 20
const OPEN_RETRY_SECONDS = 60

const ID_PATTERN = /^[0-9a-f]{32}$/

interface ChunkedUpload {
  admitted: Admitted
  shareKey: string
  /** Bytes written to Immich so far. */
  offset: number
  /** The offset when the idle timer last started. */
  armedAt: number
  body: PassThrough
  controller: AbortController
  result: Promise<ForwardResult>
  /** Immich's answer as soon as it arrives; before the last chunk, a failure. */
  answer?: ForwardResult
  /** The answer once given to the visitor; kept so a retried last chunk gets it too. */
  settled?: ForwardResult
  /** The chunk streaming in now; only it may write. */
  writer?: Readable
  timer?: NodeJS.Timeout
}

export type ChunkOutcome =
  | { kind: 'accepted', offset: number }
  | { kind: 'conflict', offset: number }
  | { kind: 'refused', status: number, reason: string }
  | { kind: 'finished', admitted: Admitted, result: ForwardResult, repeat: boolean }
  | { kind: 'gone' }

export interface ChunkedUploads {
  /** Uploads still sending to Immich for the share with this id. */
  openFor: (shareId: string) => number
  start: (admitted: Admitted, shareKey: string) => string
  receive: (id: string, shareKey: string, offset: number, length: number, chunk: Readable) => Promise<ChunkOutcome>
  cancel: (id: string, shareKey: string) => boolean
}

export function createChunkedUploads (opts: { chunkSize: number, idleMs?: number, forward?: typeof forwardUpload }): ChunkedUploads {
  const idleMs = opts.idleMs ?? Math.max(CHUNK_MIN_IDLE_MS, opts.chunkSize / CHUNK_MIN_BYTES_PER_SECOND * 1000)
  const forward = opts.forward ?? forwardUpload
  const uploads = new Map<string, ChunkedUpload>()

  function remove (id: string, upload: ChunkedUpload) {
    clearTimeout(upload.timer)
    if (uploads.get(id) === upload) uploads.delete(id)
  }

  /** Whether every byte has gone to Immich, which may then store the file. */
  const allSent = (upload: ChunkedUpload) => upload.offset === upload.admitted.size

  function abort (id: string, upload: ChunkedUpload) {
    remove(id, upload)
    upload.writer?.destroy()
    upload.controller.abort()
    upload.body.destroy()
    if (!allSent(upload)) upload.admitted.release()
  }

  /** Expire an upload that has gone quiet, or a finished one whose answer has had time to be fetched. */
  function arm (id: string, upload: ChunkedUpload) {
    clearTimeout(upload.timer)
    upload.armedAt = upload.offset
    upload.timer = setTimeout(() => {
      if (upload.settled) {
        remove(id, upload)
        return
      }
      const waited = Math.round(idleMs / 1000) + ' s'
      if (allSent(upload)) {
        log.warn('No answer from Immich for upload ' + upload.admitted.filename + ' in ' + waited + '; it may be stored')
      } else {
        log('Dropped upload ' + upload.admitted.filename + ': no chunk completed in ' + waited)
      }
      abort(id, upload)
    }, idleMs)
  }

  function finished (id: string, upload: ChunkedUpload, result: ForwardResult): ChunkOutcome {
    upload.settled = result
    upload.body.destroy()
    arm(id, upload)
    return { kind: 'finished', admitted: upload.admitted, result, repeat: false }
  }

  return {
    openFor (shareId) {
      let open = 0
      for (const upload of uploads.values()) {
        if (!upload.settled && (upload.admitted.link.id || upload.shareKey) === shareId) open++
      }
      return open
    },

    start (admitted, shareKey) {
      const id = crypto.randomBytes(16).toString('hex')
      const body = new PassThrough()
      const controller = new AbortController()
      const upload: ChunkedUpload = {
        admitted,
        shareKey,
        offset: 0,
        armedAt: 0,
        body,
        controller,
        result: forward(admitted.permit, incomingUpload(admitted, body), controller.signal)
      }
      upload.result.then(answer => {
        upload.answer = answer
        // Immich is done with the body; this also ends a wait for it to drain
        body.destroy()
      })
      uploads.set(id, upload)
      arm(id, upload)
      return id
    },

    async receive (id, shareKey, offset, length, chunk) {
      const upload = ID_PATTERN.test(id) ? uploads.get(id) : undefined
      if (!upload || upload.shareKey !== shareKey) return { kind: 'gone' }
      // A repeated last chunk is read first: an answer sent before the body is read often reaches a browser as a network error
      if (upload.settled) {
        if (length <= opts.chunkSize) await discard(chunk)
        return { kind: 'finished', admitted: upload.admitted, result: upload.settled, repeat: true }
      }
      if (upload.answer) return finished(id, upload, upload.answer)
      // Every byte is in, and Immich has yet to answer
      if (allSent(upload)) {
        if (length <= opts.chunkSize) await discard(chunk)
        const result = await upload.result
        return uploads.get(id) === upload ? { kind: 'finished', admitted: upload.admitted, result, repeat: true } : { kind: 'gone' }
      }
      // A chunk still streaming here is one the visitor has given up on; the newer request takes over
      if (upload.writer) {
        upload.writer.destroy()
        upload.writer = undefined
      }
      if (offset > upload.offset) return { kind: 'conflict', offset: upload.offset }
      if (length === 0 || length > opts.chunkSize || offset + length > upload.admitted.size) {
        return { kind: 'refused', status: 400, reason: 'The chunk does not fit the file' }
      }

      upload.writer = chunk
      /*
        A chunk sent again after a dropped connection starts at or before the
        offset. Its bytes already written are skipped rather than refused: a
        refusal sent before the body is read often reaches a browser as a
        network error, and the visitor would never learn the offset.
      */
      let skip = upload.offset - offset
      try {
        for await (const part of chunk) {
          if (upload.writer !== chunk) break
          const fresh = part.subarray(Math.max(0, skip))
          skip -= part.length
          if (!fresh.length) continue
          const ready = upload.body.write(fresh)
          upload.offset += fresh.length
          if (upload.offset - upload.armedAt >= opts.chunkSize || upload.offset === upload.admitted.size) arm(id, upload)
          if (!ready) await drained(upload.body)
          if (upload.answer || upload.body.destroyed) break
        }
      } catch (err) {
        // The chunk was cut off; what was written stays written
        if (err instanceof IdleTimeoutError) log('Dropped a chunk of ' + upload.admitted.filename + ': too little received in ' + BODY_IDLE_MS / 1000 + ' s')
      }
      if (upload.writer !== chunk) return { kind: 'conflict', offset: upload.offset }
      upload.writer = undefined
      if (uploads.get(id) !== upload) return { kind: 'gone' }
      if (upload.answer) return finished(id, upload, upload.answer)
      if (allSent(upload)) {
        upload.body.end()
        const result = await upload.result
        return uploads.get(id) === upload ? finished(id, upload, result) : { kind: 'gone' }
      }
      return upload.offset >= offset + length ? { kind: 'accepted', offset: upload.offset } : { kind: 'conflict', offset: upload.offset }
    },

    cancel (id, shareKey) {
      const upload = uploads.get(id)
      if (!upload || upload.shareKey !== shareKey) return false
      // After the last byte the upload runs on to Immich's answer, so a stored file is still logged and notified
      if (!upload.settled && !allSent(upload)) abort(id, upload)
      return true
    }
  }
}

/** Resolve once `body` can take more, or has been destroyed. */
function drained (body: PassThrough): Promise<void> {
  return new Promise(resolve => {
    const done = () => {
      body.off('drain', done)
      body.off('close', done)
      resolve()
    }
    body.on('drain', done)
    body.on('close', done)
  })
}

/** Read a chunk to its end and throw it away. */
async function discard (chunk: Readable): Promise<void> {
  chunk.resume()
  try {
    await streamEnd(chunk)
  } catch {
    // Cut off; the answer goes out regardless
  }
}

function respond (res: Response, outcome: ChunkOutcome): void {
  switch (outcome.kind) {
    case 'accepted':
      res.json({ offset: outcome.offset })
      return
    case 'conflict':
      res.status(409).json({ offset: outcome.offset })
      return
    case 'refused':
      refuse(res, outcome.status, outcome.reason)
      return
    case 'gone':
      respondToInvalidRequest(res, 404, 'Unknown upload')
      return
    case 'finished':
      if (!outcome.repeat) {
        finishUpload(res, outcome.admitted, outcome.result)
      } else if (outcome.result.ok) {
        res.json({ status: outcome.result.status })
      } else {
        refuse(res, outcome.result.status, outcome.result.reason)
      }
  }
}

/** Build the handlers for `POST <share>/upload/start`, `PUT <share>/upload/<id>` and `DELETE <share>/upload/<id>`. */
export function createChunkedReceiver (admit: Admit, uploads: ChunkedUploads, chunkSize: number) {
  return {
    start (req: Request, res: Response, link: SharedLink, keyType: KeyType): void {
      const size = declaredLength(typeof req.query.size === 'string' ? req.query.size : undefined)
      // The page chunks only larger files; a smaller one would hold an upload open for almost none of the byte budget
      if (size !== undefined && size <= chunkSize) {
        refuse(res, 400, 'The file is too small to send in chunks')
        return
      }
      // Before `admit`, so a refused start uses none of the rate limit or byte budget
      if (uploads.openFor(link.id || req.params.key) >= MAX_OPEN_PER_SHARE) {
        res.set('Retry-After', String(OPEN_RETRY_SECONDS))
        refuse(res, 429, 'Too many uploads in progress. Wait a moment and try again.')
        return
      }
      const admitted = admit(req, res, link, keyType, size)
      if (!admitted) return
      res.json({ id: uploads.start(admitted, req.params.key), chunkSize })
    },

    async chunk (req: Request, res: Response): Promise<void> {
      const offset = declaredLength(typeof req.query.offset === 'string' ? req.query.offset : undefined)
      const length = declaredLength(req.headers['content-length'])
      if (offset === undefined || length === undefined) {
        refuse(res, 400, 'The chunk has no offset or size')
        return
      }
      const chunk = pipeline(req, createIdleTimeoutStream(BODY_IDLE_MS, BODY_MIN_BYTES_PER_INTERVAL), () => {})
      respond(res, await uploads.receive(req.params.id, req.params.key, offset, length, chunk))
    },

    cancel (req: Request, res: Response): void {
      if (!uploads.cancel(req.params.id, req.params.key)) {
        respondToInvalidRequest(res, 404, 'Unknown upload')
        return
      }
      res.status(204).end()
    }
  }
}
