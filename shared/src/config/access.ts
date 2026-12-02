import { readConfigValue } from './loader'

/**
 * Read a configuration option using dotted notation. Returns `defaultOption`
 * when the path isn't a known option. Values come from `IPP_*` environment
 * variables (see `schema.ts`), already parsed to their proper type.
 *
 * @example
 *   getConfigOption('ipp.gallery.singleImage', false)
 */
export function getConfigOption (path: string, defaultOption?: unknown) {
  const value = readConfigValue(path)
  return value === undefined ? defaultOption : value
}

/**
 * Read a configuration option that must be a finite number. Non-numeric
 * values fall back to `defaultOption` instead of propagating `NaN`.
 */
export function getNumericConfigOption (path: string, defaultOption: number): number {
  const value = Number(getConfigOption(path, defaultOption))
  return Number.isFinite(value) ? value : defaultOption
}
