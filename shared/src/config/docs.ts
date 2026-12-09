import { OPTIONS, OptionDef, RUNTIME_ENV } from './schema'

/*
  Renders CONFIGURATION.md and .env.example from the option schema, so the
  docs can't drift from the code. Regenerate with `npm run docs:config`;
  shared/tests/configDocs.test.ts fails when the committed files are stale.
*/

const SECURITY = ['ipp.trustProxy', 'ipp.contentSecurityPolicy', 'ipp.passwordMaxAttempts', 'ipp.passwordLockoutMinutes', 'ipp.shutdownTimeout']

const SECTIONS: Array<{ title: string, match: (o: OptionDef) => boolean }> = [
  { title: 'General', match: o => !SECURITY.includes(o.path) && !/^ipp\.(showMetadata|gallery|lightbox|upload)\./.test(o.path) },
  { title: 'Security & runtime', match: o => SECURITY.includes(o.path) },
  { title: 'Metadata shown to visitors', match: o => o.path.startsWith('ipp.showMetadata.') },
  { title: 'Gallery', match: o => o.path.startsWith('ipp.gallery.') },
  { title: 'Lightbox', match: o => o.path.startsWith('ipp.lightbox.') },
  { title: 'Upload service', match: o => o.path.startsWith('ipp.upload.') }
]

const APP_LABEL = { ipp: 'IPP', upload: 'Upload', both: 'Both' } as const

/** The default as it would be written in an env file. */
export function envDefault (option: OptionDef): string {
  const value = option.default
  if (typeof value === 'string') return value
  return JSON.stringify(value)
}

const cell = (text: string) => text.replace(/\|/g, '\\|').replace(/</g, '&lt;').replace(/>/g, '&gt;')

export function renderConfigurationMarkdown (): string {
  const out: string[] = [
    '<!-- Generated from shared/src/config/schema.ts by `npm run docs:config`. Do not edit by hand. -->',
    '',
    '# Configuration',
    '',
    'Everything is configured with environment variables; there is no JSON config file.',
    'Unset variables use the default shown. Invalid values are logged as a warning and the default is used,',
    'and unknown `IPP_*` variables are reported at startup (with a suggestion if it looks like a typo).',
    '',
    'Booleans accept `true/false`, `1/0`, `yes/no` or `on/off`. JSON values must be a single-line JSON object.',
    'The **App** column says which container reads the variable: IPP, the upload service, or both.',
    '',
    '## Runtime',
    '',
    '| Variable | App | Description |',
    '|---|---|---|',
    ...RUNTIME_ENV.map(r => `| \`${r.env}\` | ${APP_LABEL[r.app]} | ${cell(r.description)} |`),
    ''
  ]
  for (const section of SECTIONS) {
    out.push('## ' + section.title, '', '| Variable | Default | Accepts | App | Description |', '|---|---|---|---|---|')
    for (const o of OPTIONS.filter(section.match)) {
      const def = envDefault(o)
      out.push(`| \`${o.env}\` | ${def === '' ? '*(empty)*' : '`' + cell(def) + '`'} | ${cell(o.accepts)} | ${APP_LABEL[o.app]} | ${cell(o.description)} |`)
    }
    out.push('')
  }
  out.push(
    '## Logging',
    '',
    'Lines look like `2026-12-01 20:45:12.345 -05:00 INFO  [share] Viewed share abc123… "Summer 2026" (42 items) from 203.0.113.7 - Mozilla/5.0 …`.',
    'Set `TZ` for local timestamps. Share keys are always shortened in logs, since a full key opens the share.',
    '',
    '| `LOG_LEVEL` | Adds |',
    '|---|---|',
    '| `error` | Failures only: Immich unreachable (explained once per outage), crashes, fatal config errors. |',
    '| `warn` | Immich connection retries, wrong passwords, Immich errors, invalid config values, dropped uploads. |',
    '| `info` | Startup summary, `Connected to Immich` (after retries, with attempt count), `Immich is reachable again`, one line per share or upload page opened (time, visitor IP, share, album, items, browser), zip downloads, uploads stored. |',
    '| `debug` | One line per request (method, path, status, time, size, client), full effective config, Immich response bodies, stack traces. |',
    '| `trace` | Every Immich API call and healthcheck requests. |',
    '',
    '## Behind a VPS reverse proxy over WireGuard',
    '',
    '- **Visitor IP:** have the VPS *reverse-proxy* (Caddy `reverse_proxy`, nginx `proxy_pass`) to IPP\'s WireGuard address.',
    '  The proxy adds `X-Forwarded-For`, and its tunnel address (10.x / 172.16-31.x / 192.168.x / fd00::/8) is private, so',
    '  the default `IPP_TRUST_PROXY` trusts it. Rootless Podman\'s port forwarder shows up as loopback or a private',
    '  address, which is trusted too.',
    '- **Don\'t DNAT/masquerade the HTTP port** straight through the tunnel (socat or iptables): then there is no',
    '  `X-Forwarded-For`, every visitor appears as the VPS, and the upload and password limits apply to everyone at once.',
    '- **Check it:** with `LOG_LEVEL=debug`, the `[http]` access lines should show public visitor IPs, not 10.x.',
    '- **HSTS / TLS:** set at the VPS proxy (Caddy does TLS automatically; add',
    '  `header Strict-Transport-Security "max-age=31536000"`).',
    '',
    '## Behind Cloudflare (Tunnel or proxied DNS)',
    '',
    '- **Upload size:** Cloudflare caps each request body at 100 MB on Free/Pro plans, tunnels included. If visitors',
    '  upload through it, set `IPP_UPLOAD_CHUNK_SIZE=90` so larger files are sent in chunks under the cap.',
    '- **Visitor IP:** Cloudflare passes the visitor address in `X-Forwarded-For`. The default `IPP_TRUST_PROXY` trusts it',
    '  when cloudflared reaches IPP from loopback or a private address (same host, Podman network, LAN), which is the',
    '  usual setup; nothing to set. Check with `LOG_LEVEL=debug`: the access log should show public IPs.',
    '- **HSTS:** enable it at Cloudflare (SSL/TLS → Edge Certificates); IPP only ever sees plain HTTP from the tunnel.',
    '- **Videos:** set a Cache Rule to bypass cache for `/share/video/*`, or videos may not play.',
    '',
    '## Security headers',
    '',
    'Every response carries `X-Content-Type-Options: nosniff`, `Referrer-Policy: same-origin` (a share URL is a',
    'credential, so it is never sent to other sites), `Cross-Origin-Opener-Policy: same-origin`, `X-Frame-Options` and',
    'the `IPP_CONTENT_SECURITY_POLICY`. The default policy allows scripts only from IPP itself; pages can be framed only',
    'by IPP\'s own origin, and upload pages not at all. To embed galleries on another site, replace `frame-ancestors \'self\'`',
    'in the policy with `frame-ancestors https://your-site.example`.',
    '',
    '## Migrating from config.json',
    '',
    'Each JSON key becomes its dotted path in upper snake case: `ipp.gallery.singleImage` → `IPP_GALLERY_SINGLE_IMAGE`,',
    '`ipp.showMetadata.exif.fileSize` → `IPP_SHOW_METADATA_EXIF_FILE_SIZE`. The container refuses to start if `CONFIG`',
    'or `IPP_CONFIG` is still set, so a leftover config can\'t be ignored silently.',
    '',
    '`IPP_CUSTOM_INVALID_RESPONSE` takes `false`, a status code such as `403`, `drop` (JSON `null`: close the connection),',
    'or an `http(s)://` URL to redirect to. `IPP_GALLERY_GROUP_BY_DATE` takes `false`, `month` or `day` (`true` = `month`).',
    ''
  )
  return out.join('\n')
}

export function renderEnvExample (): string {
  const out: string[] = [
    '# Generated from shared/src/config/schema.ts by `npm run docs:config`. See CONFIGURATION.md.',
    '# Every variable is set to its default, so this file changes nothing until you edit a value.',
    '# Defaults containing spaces or quotes are commented out: unset already means that default.',
    '# Works as a Podman/Docker --env-file, Quadlet EnvironmentFile=, compose env_file, or .env.',
    '# Values are literal: no quotes, no escaping. JSON stays on one line.',
    '',
    '# --- Runtime ---',
    '# Required: Immich as reached from inside the container',
    'IMMICH_URL=http://immich_server:2283',
    '# Public URL of IPP for link previews; empty = derived from each request',
    'PUBLIC_BASE_URL=',
    'IPP_PORT=3000',
    '# error | warn | info | debug | trace',
    'LOG_LEVEL=info',
    '# Log timestamp time zone, e.g. America/New_York',
    'TZ=UTC',
    '# Only for the tag-uploads CLI in the upload container',
    '# IMMICH_API_KEY=',
    ''
  ]
  for (const section of SECTIONS) {
    out.push('# --- ' + section.title + ' ---')
    for (const o of OPTIONS.filter(section.match)) {
      out.push('# ' + o.description + ' [' + o.accepts + ']')
      // Defaults with spaces or quotes are left commented: unset gives the same
      // default, and nothing (systemd quoting, shell, compose) can mangle it.
      const value = envDefault(o)
      out.push((/[\s"']/.test(value) ? '# ' : '') + o.env + '=' + value)
    }
    out.push('')
  }
  return out.join('\n')
}
