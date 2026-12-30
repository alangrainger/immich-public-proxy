import { describe, it, expect, vi, beforeAll, beforeEach, afterAll, afterEach } from 'vitest'
import http from 'http'
import { AddressInfo } from 'net'
import express from 'express'
import { KeyType } from '@ipp/core'
import { ForwardResult } from '../src/forward'
import { Admitted, createUploadAdmission, createUploadReceiver, finishUpload } from '../src/receive'
import { resetConfig, setConfig, share } from './helpers'

const MB = 1024 * 1024
const ANSWER_DELAY_MS = 150

/** What the stand-in Immich saw of each `POST /api/assets`, and each webhook it took. */
const immich = { stored: [] as number[], cutOff: 0, notified: 0 }

/** A stand-in Immich: stores a body it reads to the end, and answers a little later. */
const immichServer = http.createServer((req, res) => {
  if (req.url === '/notify') {
    immich.notified++
    req.resume()
    res.end()
    return
  }
  let bytes = 0
  req.on('data', chunk => { bytes += chunk.length })
  req.on('end', () => {
    immich.stored.push(bytes)
    setTimeout(() => res.writeHead(201, { 'Content-Type': 'application/json' }).end('{"id":"a1","status":"created"}'), ANSWER_DELAY_MS)
  })
  req.on('close', () => { if (!req.complete) immich.cutOff++ })
})

let ippServer: http.Server

const listen = (server: http.Server) => new Promise<number>(resolve => {
  server.listen(0, '127.0.0.1', () => resolve((server.address() as AddressInfo).port))
})

/** Send `sent` as an upload that declares `declared` bytes; `hangUp` closes the socket instead of waiting for the answer. */
function upload (name: string, sent: Buffer, opts: { declared?: number, hangUp?: boolean } = {}): Promise<number | undefined> {
  return new Promise(resolve => {
    const req = http.request({
      host: '127.0.0.1',
      port: (ippServer.address() as AddressInfo).port,
      method: 'POST',
      path: '/share/share-key/upload?filename=' + name,
      headers: { 'Content-Type': 'image/jpeg', 'Content-Length': opts.declared ?? sent.length }
    }, res => {
      res.resume()
      res.on('end', () => resolve(res.statusCode))
    })
    req.on('error', () => resolve(undefined))
    req.write(sent, () => {
      if (opts.hangUp) setTimeout(() => req.destroy(), 20)
    })
  })
}

beforeAll(async () => {
  process.env.IMMICH_URL = 'http://127.0.0.1:' + await listen(immichServer)
})

beforeEach(async () => {
  immich.stored = []
  immich.cutOff = 0
  immich.notified = 0
  // 1 MB an hour, so a second 1 MB file fits only if the first was given back
  setConfig({ ipp: { upload: { byteBudget: 1, askName: false, notifyUrl: process.env.IMMICH_URL + '/notify' } } })
  const receiveUpload = createUploadReceiver(createUploadAdmission())
  const app = express()
  app.post('/share/:key/upload', (req, res) => { receiveUpload(req, res, share(), KeyType.key) })
  ippServer = http.createServer(app)
  await listen(ippServer)
})

afterEach(async () => {
  vi.restoreAllMocks()
  resetConfig()
  ippServer.closeAllConnections()
  await new Promise(resolve => ippServer.close(resolve))
})

afterAll(() => {
  delete process.env.IMMICH_URL
  immichServer.close()
})

describe('createUploadReceiver', () => {
  it('counts, logs and notifies a file whose sender hangs up after the last byte', async () => {
    const logged = vi.spyOn(console, 'log').mockImplementation(() => {})
    expect(await upload('a.jpg', Buffer.alloc(MB, 1), { hangUp: true })).toBeUndefined()
    await vi.waitFor(() => expect(immich.notified).toBe(1))
    expect(immich.stored).toHaveLength(1)
    expect(immich.cutOff).toBe(0)
    expect(logged.mock.calls.flat().join('\n')).toContain('Received upload ipp_upload_a.jpg')
    // The hour's budget is spent, so the next file is refused before it reaches Immich
    expect(await upload('b.jpg', Buffer.alloc(MB, 2))).toBe(413)
    expect(immich.stored).toHaveLength(1)
  })

  it('stops the request to Immich and gives the budget back when the sender hangs up before the last byte', async () => {
    expect(await upload('a.jpg', Buffer.alloc(MB / 2, 1), { declared: MB, hangUp: true })).toBeUndefined()
    await vi.waitFor(() => expect(immich.cutOff).toBe(1))
    expect(immich.stored).toHaveLength(0)
    await vi.waitFor(async () => expect(await upload('b.jpg', Buffer.alloc(MB, 2))).toBe(200))
    // The webhook goes out after the answer
    await vi.waitFor(() => expect(immich.notified).toBe(1))
  })
})

describe('finishUpload', () => {
  const failed: ForwardResult = { ok: false, status: 502, reason: 'Could not reach Immich' }
  const response = () => ({ status () { return this }, json () { return this } })
  const admitted = () => ({ release: vi.fn() }) as unknown as Admitted

  it('gives the budget back for a file Immich did not take', () => {
    const upload = admitted()
    finishUpload(response() as never, upload, failed)
    expect(upload.release).toHaveBeenCalledOnce()
  })

  it('keeps the budget for a file Immich had in full and did not answer for', () => {
    const upload = admitted()
    finishUpload(response() as never, upload, { ...failed, unanswered: true })
    expect(upload.release).not.toHaveBeenCalled()
  })
})
