/**
 * The color-theme bootstrap (`shared/public/theme.js`), as a blocking script
 * in <head> so it runs before first paint. External rather than inline so the
 * Content-Security-Policy needs no 'unsafe-inline' for scripts.
 *
 * @param src URL of theme.js under the app's static path,
 *            e.g. `/share/static/<version>/theme.js`.
 */
export function ThemeScript ({ src }: { src: string }) {
  return <script src={src}/>
}
