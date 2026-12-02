import { describe, it, expect } from 'vitest'
import express from 'express'
import { AddressInfo } from 'net'
import { escapeRoutePath, paramIn, shareTypeParam } from '../src/http'

/**
 * Run `fn` against a throwaway Express app on a random port, then close it.
 * The routes mirror IPP's: a guarded route, then a catch-all, so a guard that
 * skips with next('route') shows up as the catch-all's answer.
 */
async function withApp (setup: (app: express.Express) => void, fn: (base: string) => Promise<void>) {
  const app = express()
  setup(app)
  app.all('/{*path}', (_req, res) => { res.status(404).send('fallthrough') })
  const server = app.listen(0)
  await new Promise<void>(resolve => server.once('listening', () => resolve()))
  try {
    await fn(`http://127.0.0.1:${(server.address() as AddressInfo).port}`)
  } finally {
    await new Promise<void>(resolve => server.close(() => resolve()))
  }
}

async function get (url: string): Promise<{ status: number, body: string }> {
  const res = await fetch(url)
  return { status: res.status, body: await res.text() }
}

describe('paramIn', () => {
  it('lets an allowed value through and skips the route for any other', async () => {
    await withApp(app => {
      app.get('/:shareType/:key', shareTypeParam, (req, res) => { res.send(`${req.params.shareType}:${req.params.key}`) })
    }, async base => {
      expect(await get(`${base}/share/abc`)).toEqual({ status: 200, body: 'share:abc' })
      expect(await get(`${base}/s/my-slug`)).toEqual({ status: 200, body: 's:my-slug' })
      expect(await get(`${base}/x/abc`)).toEqual({ status: 404, body: 'fallthrough' })
    })
  })

  it('treats an absent optional segment as allowed only when optional is set', async () => {
    await withApp(app => {
      app.get('/opt/:key{/:mode}', paramIn('mode', ['download'], true), (req, res) => { res.send(req.params.mode ?? 'view') })
      app.get('/req/:key{/:mode}', paramIn('mode', ['download']), (req, res) => { res.send(req.params.mode ?? 'view') })
    }, async base => {
      expect(await get(`${base}/opt/abc`)).toEqual({ status: 200, body: 'view' })
      expect(await get(`${base}/opt/abc/download`)).toEqual({ status: 200, body: 'download' })
      expect(await get(`${base}/opt/abc/bogus`)).toEqual({ status: 404, body: 'fallthrough' })
      expect(await get(`${base}/req/abc`)).toEqual({ status: 404, body: 'fallthrough' })
      expect(await get(`${base}/req/abc/download`)).toEqual({ status: 200, body: 'download' })
    })
  })

  it('lets a later route match the same path after a skip', async () => {
    await withApp(app => {
      app.get('/:shareType/:key', shareTypeParam, (_req, res) => { res.send('share') })
      app.get('/other/:key', (_req, res) => { res.send('other') })
    }, async base => {
      expect(await get(`${base}/other/abc`)).toEqual({ status: 200, body: 'other' })
    })
  })
})

describe('escapeRoutePath', () => {
  it('leaves an ordinary path unchanged', () => {
    expect(escapeRoutePath('/upload/healthcheck')).toBe('/upload/healthcheck')
  })

  it('escapes every character path-to-regexp 8 reserves', () => {
    expect(escapeRoutePath('/a:b*c?d+e!f(g)h[i]j{k}l\\m')).toBe('/a\\:b\\*c\\?d\\+e\\!f\\(g\\)h\\[i\\]j\\{k\\}l\\\\m')
  })

  it('makes a path with reserved characters match literally', async () => {
    const path = '/up(load)/:health*check'
    await withApp(app => {
      app.get(escapeRoutePath(path), (_req, res) => { res.send('probe') })
    }, async base => {
      expect(await get(base + path)).toMatchObject({ status: 200, body: 'probe' })
      expect(await get(`${base}/up(load)/anything`)).toEqual({ status: 404, body: 'fallthrough' })
    })
  })
})
