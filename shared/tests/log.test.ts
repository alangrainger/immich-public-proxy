import { describe, it, expect, afterEach, vi } from 'vitest'
import { configureLogging, describeError, getLogLevel, log, logTimestamp, parseLogLevel, setLogLevel } from '../src/utils/log'
import { maskKey, maskPath } from '../src/utils/mask'

afterEach(() => {
  vi.restoreAllMocks()
  setLogLevel('info')
})

function capture () {
  const lines: Array<[string, string]> = []
  vi.spyOn(console, 'log').mockImplementation((l: string) => { lines.push(['out', l]) })
  vi.spyOn(console, 'warn').mockImplementation((l: string) => { lines.push(['err', l]) })
  vi.spyOn(console, 'error').mockImplementation((l: string) => { lines.push(['err', l]) })
  return lines
}

describe('log levels', () => {
  it('parses levels, aliases and junk', () => {
    expect(parseLogLevel(undefined)).toBe('info')
    expect(parseLogLevel(' DEBUG ')).toBe('debug')
    expect(parseLogLevel('warning')).toBe('warn')
    expect(parseLogLevel('loud')).toBeUndefined()
  })

  it('filters by threshold and routes warn/error to stderr', () => {
    const lines = capture()
    setLogLevel('warn')
    log.debug('d')
    log.info('i')
    log('plain')
    log.warn('w')
    log.error('e')
    expect(lines.map(([stream, l]) => stream + ':' + l.split(' ').slice(3).join(' '))).toEqual([
      'err:WARN  [ipp] w',
      'err:ERROR [ipp] e'
    ])
  })

  it('shows debug and trace only when enabled', () => {
    const lines = capture()
    setLogLevel('trace')
    log.trace('t')
    log.debug('d')
    expect(lines).toHaveLength(2)
  })

  it('reads LOG_LEVEL and warns on an invalid one', () => {
    const lines = capture()
    configureLogging({ LOG_LEVEL: 'debug' })
    expect(getLogLevel()).toBe('debug')
    configureLogging({ LOG_LEVEL: 'shouty' })
    expect(getLogLevel()).toBe('info')
    expect(lines.some(([, l]) => l.includes('LOG_LEVEL="shouty" is not one of'))).toBe(true)
  })

  it('tags child loggers with their component', () => {
    const lines = capture()
    log.child('immich').info('hello')
    expect(lines[0][1]).toMatch(/ INFO {2}\[immich\] hello$/)
  })

  it('appends errors, with the stack only at debug', () => {
    const lines = capture()
    const err = new Error('boom')
    log.error('failed', err)
    expect(lines[0][1]).toMatch(/\[ipp\] failed: boom$/)
    setLogLevel('debug')
    expect(describeError(err)).toContain('at ')
    expect(describeError({ a: 1 })).toBe('{"a":1}')
    setLogLevel('info')
    expect(describeError(Object.assign(new Error('fetch failed'), { cause: new Error('connect ECONNREFUSED 127.0.0.1:9') })))
      .toBe('fetch failed (cause: connect ECONNREFUSED 127.0.0.1:9)')
  })
})

describe('timestamps', () => {
  it('formats local time with milliseconds and UTC offset', () => {
    expect(logTimestamp(new Date())).toMatch(/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}\.\d{3} [+-]\d{2}:\d{2}$/)
  })
})

describe('masking', () => {
  const key = 'AbCdEfGhIjKlMnOpQrStUvWxYz0123456789-_AbCdEfGhIjKlMnOpQrStUvWxYz012'
  const uuid = '3f2504e0-4f89-11d3-9a0c-0305e82c3301'

  it('shortens keys', () => {
    expect(maskKey(key)).toBe('AbCdEf…')
    expect(maskKey('abc')).toBe('ab…')
    expect(maskKey(undefined)).toBe('undefined')
  })

  it('masks keys and slugs in paths but keeps asset IDs and fixed segments', () => {
    expect(maskPath('/share/' + key)).toBe('/share/AbCdEf…')
    expect(maskPath('/share/photo/' + key + '/' + uuid + '/preview')).toBe('/share/photo/AbCdEf…/' + uuid + '/preview')
    expect(maskPath('/s/my-holiday')).toBe('/s/my-hol…')
    expect(maskPath('/share/healthcheck')).toBe('/share/healthcheck')
  })
})
