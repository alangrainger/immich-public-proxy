import { describe, it, expect, afterEach } from 'vitest'
import { loadConfig } from '@ipp/core'
import { activeDownloads, withDownloadSlot } from '../src/stream/downloadSlots'

afterEach(() => loadConfig({ env: {} }))

function fakeRes () {
  return {
    statusCode: 200,
    headers: {} as Record<string, string>,
    set (name: string, value: string) { this.headers[name] = value; return this },
    status (code: number) { this.statusCode = code; return this },
    send () { return this }
  }
}

describe('withDownloadSlot', () => {
  it('runs up to IPP_MAX_CONCURRENT_DOWNLOADS zips per visitor, refuses the next, and frees slots', async () => {
    loadConfig({ env: { IPP_MAX_CONCURRENT_DOWNLOADS: '2' } })
    const req = { ip: '198.51.100.30' } as never
    const finish: Array<() => void> = []
    const zip = () => new Promise<void>(resolve => finish.push(resolve))

    const first = withDownloadSlot(req, fakeRes() as never, zip)
    const second = withDownloadSlot(req, fakeRes() as never, zip)
    expect(activeDownloads('198.51.100.30')).toBe(2)

    const refused = fakeRes()
    let ran = false
    await withDownloadSlot(req, refused as never, async () => { ran = true })
    expect(ran).toBe(false)
    expect(refused.statusCode).toBe(429)
    expect(Number(refused.headers['Retry-After'])).toBeGreaterThan(0)

    // Someone else is unaffected
    await withDownloadSlot({ ip: '198.51.100.31' } as never, fakeRes() as never, async () => { ran = true })
    expect(ran).toBe(true)

    finish.forEach(done => done())
    await Promise.all([first, second])
    expect(activeDownloads('198.51.100.30')).toBe(0)
  })

  it('frees the slot when the zip throws, and has no limit at 0', async () => {
    loadConfig({ env: { IPP_MAX_CONCURRENT_DOWNLOADS: '1' } })
    const req = { ip: '198.51.100.40' } as never
    await expect(withDownloadSlot(req, fakeRes() as never, async () => { throw new Error('boom') })).rejects.toThrow('boom')
    expect(activeDownloads('198.51.100.40')).toBe(0)

    loadConfig({ env: { IPP_MAX_CONCURRENT_DOWNLOADS: '0' } })
    const pending: Array<() => void> = []
    const runs = [1, 2, 3].map(() => withDownloadSlot(req, fakeRes() as never, () => new Promise<void>(resolve => pending.push(resolve))))
    expect(activeDownloads('198.51.100.40')).toBe(3)
    pending.forEach(done => done())
    await Promise.all(runs)
  })
})
