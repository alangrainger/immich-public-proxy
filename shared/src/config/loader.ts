import { configureLogging, isLevelEnabled, log } from '../utils/log'
import { OPTIONS, OptionDef, RUNTIME_ENV } from './schema'

export type Config = Record<string, unknown>

/** Where each value in the effective config came from. */
export type ConfigSource = 'default' | 'env' | 'override'

export interface LoadConfigOptions {
  /** Environment to read; defaults to `process.env`. */
  env?: NodeJS.ProcessEnv
  /**
   * Nested values applied on top of env, as-is with no parsing. For tests
   * only: lets them inject edge-case values (wrong types, NaN) that env
   * parsing would reject before the call site's own guards could see them.
   */
  overrides?: Config
  /** Tag for log lines from this app (`ipp`, `upload`). */
  component?: string
}

/** Variables from the JSON-config era that this fork no longer reads. */
export const LEGACY_CONFIG_VARS = ['CONFIG', 'IPP_CONFIG'] as const

/** Thrown by `loadConfig` when the environment can't be used as-is. */
export class ConfigError extends Error {}

const clog = log.child('config')

// Effective config, flattened: dotted path -> value. Starts at the schema
// defaults so reads before loadConfig() (module-level code, tests) are sane.
let current = new Map<string, unknown>(OPTIONS.map(o => [o.path, o.default]))
let sources = new Map<string, ConfigSource>(OPTIONS.map(o => [o.path, 'default']))

/**
 * Build the runtime configuration from schema defaults and `IPP_*`
 * environment variables, cache it, and return it as a nested object.
 *
 * Invalid values log a warning naming the variable and keep the default, so a
 * typo never takes the service down or leaks NaN into a comparison. Unknown
 * `IPP_*` variables are warned about too (they're almost always typos).
 *
 * Throws `ConfigError` if a legacy JSON variable (`CONFIG`, `IPP_CONFIG`) is
 * set: silently ignoring a whole config file would be worse than refusing to
 * start.
 *
 * Called once from each app's entry point; safe to call again (tests).
 */
export function loadConfig ({ env = process.env, overrides, component }: LoadConfigOptions = {}): Config {
  configureLogging(env, component)

  const legacy = LEGACY_CONFIG_VARS.filter(name => env[name] !== undefined && env[name] !== '')
  if (legacy.length) {
    throw new ConfigError(legacy.join(' and ') + ' set, but this build reads no JSON config. ' +
      'Every option is an environment variable now (e.g. ipp.gallery.singleImage -> IPP_GALLERY_SINGLE_IMAGE). ' +
      'See CONFIGURATION.md, then remove ' + legacy.join(' and ') + '.')
  }

  const values = new Map<string, unknown>()
  const from = new Map<string, ConfigSource>()

  for (const option of OPTIONS) {
    values.set(option.path, option.default)
    from.set(option.path, 'default')
    const raw = env[option.env]
    if (raw === undefined) continue
    const trimmed = raw.trim()
    const parsed = option.parse(trimmed)
    if (parsed.ok) {
      values.set(option.path, parsed.value)
      from.set(option.path, 'env')
    } else if (trimmed !== '') {
      // An empty value for a non-text option means "unset" (common in compose
      // files with `FOO=`); anything else that doesn't parse is a mistake.
      clog.warn(option.env + '=' + JSON.stringify(raw) + ' is invalid (' + parsed.error + '). Using default ' +
        formatValue(option, option.default) + '.')
    }
  }

  if (overrides) {
    for (const [path, value] of flatten(overrides)) {
      values.set(path, value)
      from.set(path, 'override')
    }
  }

  warnUnknownEnv(env)

  current = values
  sources = from
  return nest(values)
}

/** Warn about `IPP_*` variables that are neither an option nor a known runtime setting. */
function warnUnknownEnv (env: NodeJS.ProcessEnv): void {
  const known = new Set<string>([...OPTIONS.map(o => o.env), ...RUNTIME_ENV.map(r => r.env)])
  for (const name of Object.keys(env)) {
    if (name.startsWith('IPP_') && !known.has(name)) {
      const hint = closestOption(name)
      clog.warn('Unknown variable ' + name + ' is ignored.' + (hint ? ' Did you mean ' + hint + '?' : ''))
    }
  }
}

/** Nearest option env name by edit distance, if it's plausibly a typo. */
function closestOption (name: string): string | undefined {
  let best: string | undefined
  let bestDistance = Infinity
  for (const option of OPTIONS) {
    const d = editDistance(name, option.env)
    if (d < bestDistance) {
      bestDistance = d
      best = option.env
    }
  }
  return bestDistance <= Math.max(2, Math.floor(name.length / 6)) ? best : undefined
}

function editDistance (a: string, b: string): number {
  const row = Array.from({ length: b.length + 1 }, (_, i) => i)
  for (let i = 1; i <= a.length; i++) {
    let prev = row[0]
    row[0] = i
    for (let j = 1; j <= b.length; j++) {
      const tmp = row[j]
      row[j] = Math.min(row[j] + 1, row[j - 1] + 1, prev + (a[i - 1] === b[j - 1] ? 0 : 1))
      prev = tmp
    }
  }
  return row[b.length]
}

/** `{ ipp: { gallery: { x: 1 } } }` -> `[['ipp.gallery.x', 1]]`. Objects under a known option path are kept whole. */
function flatten (obj: Config, prefix = ''): Array<[string, unknown]> {
  const out: Array<[string, unknown]> = []
  for (const [key, value] of Object.entries(obj)) {
    const path = prefix ? prefix + '.' + key : key
    const isLeafOption = OPTIONS.some(o => o.path === path)
    if (!isLeafOption && value && typeof value === 'object' && !Array.isArray(value)) {
      out.push(...flatten(value as Config, path))
    } else {
      out.push([path, value])
    }
  }
  return out
}

function nest (values: Map<string, unknown>): Config {
  const root: Config = {}
  for (const [path, value] of values) {
    const keys = path.split('.')
    let node = root
    for (const key of keys.slice(0, -1)) {
      if (!node[key] || typeof node[key] !== 'object') node[key] = {}
      node = node[key] as Config
    }
    node[keys[keys.length - 1]] = value
  }
  return root
}

/** JSON for logs, with secrets masked: header values hidden, URLs cut to their host. */
function formatValue (option: OptionDef, value: unknown): string {
  if (option.secret && value && typeof value === 'object') {
    return JSON.stringify(Object.fromEntries(Object.keys(value).map(k => [k, '***'])))
  }
  if (option.secret && typeof value === 'string' && value) {
    try {
      return JSON.stringify(new URL(value).origin + '/***')
    } catch {
      return '"***"'
    }
  }
  return JSON.stringify(value)
}

/**
 * Log the effective configuration for `app`: options changed from their
 * default at info (so the normal startup log shows what you set), and every
 * option at debug. Secret values (notification headers) are masked.
 */
export function logEffectiveConfig (app: 'ipp' | 'upload'): void {
  const relevant = OPTIONS.filter(o => o.app === app || o.app === 'both')
  // By value, not by source: an env file that spells out every default
  // (like .env.example) should still read as "using defaults".
  const changed = relevant.filter(o => !sameValue(current.get(o.path), o.default))
  if (changed.length) {
    clog.info(changed.length + ' option' + (changed.length === 1 ? '' : 's') + ' changed from default:')
    for (const o of changed) clog.info('  ' + o.env + ' = ' + formatValue(o, current.get(o.path)))
  } else {
    clog.info('All options at their defaults.')
  }
  if (isLevelEnabled('debug')) {
    clog.debug('Effective configuration:')
    for (const o of relevant) {
      clog.debug('  ' + o.env + ' = ' + formatValue(o, current.get(o.path)) + ' (' + sources.get(o.path) + ')')
    }
  }
}

/**
 * Read a value by dotted path from the loaded config. Used by
 * `getConfigOption`; `undefined` for a path no option defines.
 */
export function readConfigValue (path: string): unknown {
  return current.get(path)
}

/** The effective config as a nested object (diagnostics and tests). */
export function getCurrentConfig (): Config {
  return nest(current)
}

/** Deep equality for JSON values; object key order doesn't matter. */
function sameValue (a: unknown, b: unknown): boolean {
  if (a === b) return true
  if (!a || !b || typeof a !== 'object' || typeof b !== 'object' || Array.isArray(a) !== Array.isArray(b)) return false
  const ka = Object.keys(a as object)
  const kb = Object.keys(b as object)
  return ka.length === kb.length && ka.every(k => sameValue((a as Config)[k], (b as Config)[k]))
}
