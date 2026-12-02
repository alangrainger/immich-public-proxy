import { OPTIONS, OptionDef, RUNTIME_ENV } from './schema'

/*
  Renders CONFIGURATION.md and .env.example from the option schema, so the
  docs can't drift from the code. Regenerate with `npm run docs:config`;
  shared/tests/configDocs.test.ts fails when the committed files are stale.
*/

const SECTIONS: Array<{ title: string, match: (o: OptionDef) => boolean }> = [
  { title: 'General', match: o => !/^ipp\.(showMetadata|gallery|lightbox|upload)\./.test(o.path) },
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
    'Lines look like `2026-12-01 20:45:12.345 -05:00 INFO  [share] Serving share abc123… (42 items)`.',
    'Set `TZ` for local timestamps. Share keys are always shortened in logs, since a full key opens the share.',
    '',
    '| `LOG_LEVEL` | Adds |',
    '|---|---|',
    '| `error` | Failures only: Immich unreachable, crashes, fatal config errors. |',
    '| `warn` | Wrong passwords, Immich errors, invalid config values, dropped uploads. |',
    '| `info` | Startup summary, options you set, shares served, zip downloads, uploads stored. |',
    '| `debug` | One line per request (method, path, status, time, size, client), full effective config, Immich response bodies, stack traces. |',
    '| `trace` | Every Immich API call and healthcheck requests. |',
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
    '# Every option is shown commented out at its default; uncomment what you change.',
    '',
    '# --- Runtime ---',
    'IMMICH_URL=http://immich_server:2283',
    '# PUBLIC_BASE_URL=https://photos.example.com',
    '# IPP_PORT=3000',
    '# LOG_LEVEL=info',
    '# TZ=America/New_York',
    ''
  ]
  for (const section of SECTIONS) {
    out.push('# --- ' + section.title + ' ---')
    for (const o of OPTIONS.filter(section.match)) {
      out.push('# ' + o.description + ' [' + o.accepts + ']')
      out.push('# ' + o.env + '=' + envDefault(o))
    }
    out.push('')
  }
  return out.join('\n')
}
