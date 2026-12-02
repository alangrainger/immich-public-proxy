import dayjs from 'dayjs'

/*
  Levelled, component-tagged logger shared by IPP and the upload service.

  Output format, one line per message:

    2026-12-01 20:45:12.345 -05:00 INFO  [immich] Serving link abc123

  - Level threshold from `LOG_LEVEL`: error | warn | info (default) | debug | trace.
  - Timestamps are local time as set by `TZ` (e.g. `TZ=America/New_York`), with
    milliseconds and the UTC offset so lines stay unambiguous across DST changes.
  - error and warn go to stderr, everything else to stdout.
  - `log(...)` is the same as `log.info(...)`, kept so existing call sites work.
*/

export const LOG_LEVELS = ['error', 'warn', 'info', 'debug', 'trace'] as const
export type LogLevel = typeof LOG_LEVELS[number]

const DEFAULT_LEVEL: LogLevel = 'info'
const RANK: Record<LogLevel, number> = { error: 0, warn: 1, info: 2, debug: 3, trace: 4 }
/** Common spellings people use in other tools, mapped to ours. */
const ALIASES: Record<string, LogLevel> = { warning: 'warn', err: 'error', verbose: 'debug', fatal: 'error' }

let threshold: LogLevel = DEFAULT_LEVEL
let baseComponent = 'ipp'

/**
 * Parse a `LOG_LEVEL` value. Returns undefined for an unknown value so the
 * caller can warn about it; empty/unset is the default level.
 */
export function parseLogLevel (raw: string | undefined): LogLevel | undefined {
  const value = (raw ?? '').trim().toLowerCase()
  if (!value) return DEFAULT_LEVEL
  if ((LOG_LEVELS as readonly string[]).includes(value)) return value as LogLevel
  return ALIASES[value]
}

/**
 * (Re)read logging settings from the environment. Called at module load and
 * again from `loadConfig()`, so tests and the CLI can change `LOG_LEVEL`.
 * `component` sets the default tag for lines logged without a child logger.
 */
export function configureLogging (env: NodeJS.ProcessEnv = process.env, component?: string): void {
  if (component) baseComponent = component
  const parsed = parseLogLevel(env.LOG_LEVEL)
  threshold = parsed ?? DEFAULT_LEVEL
  if (!parsed) {
    write('warn', baseComponent, 'LOG_LEVEL=' + JSON.stringify(env.LOG_LEVEL) + ' is not one of ' +
      LOG_LEVELS.join(', ') + '. Using ' + DEFAULT_LEVEL + '.')
  }
}

/** Set the level directly (tests, or code that knows better than the env). */
export function setLogLevel (level: LogLevel): void {
  threshold = level
}

export function getLogLevel (): LogLevel {
  return threshold
}

/** Whether a message at `level` would be written; use it to skip building expensive debug output. */
export function isLevelEnabled (level: LogLevel): boolean {
  return RANK[level] <= RANK[threshold]
}

/** Local time with milliseconds and UTC offset, e.g. `2026-12-01 20:45:12.345 -05:00`. */
export function logTimestamp (date: Date = new Date()): string {
  return dayjs(date).format('YYYY-MM-DD HH:mm:ss.SSS Z')
}

/**
 * Render an error for the log. The stack trace is included only at debug and
 * trace, so normal logs stay one line per event.
 */
export function describeError (e: unknown): string {
  if (e instanceof Error) {
    const text = isLevelEnabled('debug') && e.stack ? e.stack : e.message
    // Node's fetch hides the real reason (ECONNREFUSED, ENOTFOUND, TLS) in `cause`
    const cause = (e as Error & { cause?: unknown }).cause
    return cause !== undefined && cause !== e ? text + ' (cause: ' + describeError(cause) + ')' : text
  }
  if (typeof e === 'string') return e
  try {
    return JSON.stringify(e)
  } catch {
    return String(e)
  }
}

function write (level: LogLevel, component: string, message: string, err?: unknown): void {
  if (!isLevelEnabled(level)) return
  const line = logTimestamp() + ' ' + level.toUpperCase().padEnd(5) + ' [' + component + '] ' + message +
    (err === undefined ? '' : ': ' + describeError(err))
  if (level === 'error') console.error(line)
  else if (level === 'warn') console.warn(line)
  else console.log(line)
}

type LevelFn = (message: string, err?: unknown) => void

export type Logger = LevelFn & { [L in LogLevel]: LevelFn } & {
  /** A logger whose lines are tagged `[name]` instead of the app's default tag. */
  child: (name: string) => Logger
}

function makeLogger (component?: string): Logger {
  const tag = () => component ?? baseComponent
  const logger = ((message: string, err?: unknown) => write('info', tag(), message, err)) as Logger
  for (const level of LOG_LEVELS) {
    logger[level] = (message: string, err?: unknown) => write(level, tag(), message, err)
  }
  logger.child = (name: string) => makeLogger(name)
  return logger
}

/** The app-wide logger; tag lines with a subsystem via `log.child('immich')`. */
export const log: Logger = makeLogger()

configureLogging()
