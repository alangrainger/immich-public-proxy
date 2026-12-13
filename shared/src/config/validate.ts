import { existsSync, readFileSync } from 'fs'
import { log } from '../utils/log'
import { Config } from './loader'
import { RENAMED_KEYS, RENAMED_KEYS_URL } from './renamed'

type Node = Record<string, unknown>

export interface ReportOptions {
  /** Free-form objects, such as `ipp.responseHeaders`: any key under one of these paths is fine. */
  exempt?: string[]
  /** Paths that belong to the other app when both share one config file. Nothing under them is reported. */
  ignore?: string[]
  /** When set, only keys under these paths are reported: the rest of the file is the other app's. */
  only?: string[]
}

const isNode = (value: unknown): value is Node => !!value && typeof value === 'object' && !Array.isArray(value)

/** Whether `path` is `prefix` or a key under it. */
const within = (path: string, prefix: string) => path === prefix || path.startsWith(prefix + '.')

/** Levenshtein distance between two strings. */
function editDistance (a: string, b: string): number {
  let row = Array.from({ length: b.length + 1 }, (_, i) => i)
  for (let i = 1; i <= a.length; i++) {
    const next = [i]
    for (let j = 1; j <= b.length; j++) {
      next[j] = Math.min(row[j] + 1, next[j - 1] + 1, row[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1))
    }
    row = next
  }
  return row[b.length]
}

/** The key in `known` that `key` is most likely a typo of, if one is within two edits. */
function nearestKey (key: string, known: string[]): string | undefined {
  let best: string | undefined
  let bestDistance = 3
  for (const candidate of known) {
    const distance = editDistance(key, candidate)
    if (distance < bestDistance) {
      best = candidate
      bestDistance = distance
    }
  }
  return best
}

/**
 * Compare a loaded config with the app's default config, and return one line
 * for each key the app will not read: a key it does not know, an old key that
 * has a current name, or a plain value where a group of keys belongs. The
 * known keys are those of `defaults`, so there is no schema to keep in step.
 *
 * Pure, and it changes nothing: the caller logs the lines, and the app still
 * starts and ignores the key as before.
 */
export function reportUnknownKeys (config: Config, defaults: Config, options: ReportOptions = {}): string[] {
  const { exempt = [], ignore = [], only } = options
  const lines: string[] = []
  const reported = (path: string) => !only || only.some(prefix => within(path, prefix))
  // A path above an `only` prefix is walked, so the keys under the prefix are reached
  const walked = (path: string) => reported(path) || !!only?.some(prefix => within(prefix, path))
  const oldKeysUnder = (path: string) => Object.keys(RENAMED_KEYS).some(old => old.startsWith(path + '.'))

  function walk (node: Node, known: Node | undefined, prefix: string) {
    for (const [key, value] of Object.entries(node)) {
      const path = prefix + key
      if (ignore.some(skipped => within(path, skipped)) || exempt.includes(path) || !walked(path)) continue

      const renamed = RENAMED_KEYS[path]
      if (renamed) {
        if (reported(path)) {
          lines.push(`Old config key "${path}" is now "${renamed.to}"` + (renamed.note ? `, and ${renamed.note}` : '') +
            ` - see ${RENAMED_KEYS_URL}`)
        }
      } else if (known && key in known) {
        const group = isNode(known[key]) && Object.keys(known[key] as Node).length > 0 ? known[key] as Node : undefined
        if (!group) continue
        if (isNode(value)) {
          walk(value, group, path + '.')
        } else if (reported(path)) {
          lines.push(`Config key "${path}" is ignored: it must be an object with the keys ` +
            Object.keys(group).map(name => `"${name}"`).join(', ') + ', not ' + JSON.stringify(value))
        }
      } else if (isNode(value) && oldKeysUnder(path)) {
        // An old section, such as `lightGallery`: report its keys one by one
        walk(value, undefined, path + '.')
      } else if (reported(path)) {
        const suggestion = known && nearestKey(key, Object.keys(known))
        lines.push(`Unknown config key "${path}"` + (suggestion ? ` (did you mean "${suggestion}"?)` : ''))
      }
    }
  }

  if (isNode(config)) walk(config, isNode(defaults) ? defaults : undefined, '')
  return lines
}

/**
 * Log a warning at startup for each key of `config` that the app will not
 * read, see `reportUnknownKeys`.
 *
 * `defaultsPaths` are tried in order for the app's default config. The first
 * is the copy the build puts beside the compiled code, because the documented
 * mount for a config file replaces the bundled `config.json` itself.
 */
export function warnAboutUnknownKeys (config: Config, defaultsPaths: string[], options: ReportOptions = {}): void {
  try {
    const path = defaultsPaths.find(candidate => existsSync(candidate))
    if (!path) return
    for (const line of reportUnknownKeys(config, JSON.parse(readFileSync(path, 'utf8')), options)) log.warn(line)
  } catch (e) {
    // Never worth stopping the app for
    log.warn('Could not check the config for unknown keys: ' + (e instanceof Error ? e.message : String(e)))
  }
}
