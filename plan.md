# Plan: env-var configuration + logging overhaul (fork: upmcplanetracker/immich-public-proxy)

## Goals
1. Every option in `app/config.json` and `upload-app/config.json` settable by environment variable.
2. Leveled logging (`LOG_LEVEL=error|warn|info|debug|trace`), local-time timestamps, consistent format.
3. Small quality wins found along the way (startup config summary, validation warnings, no raw `console.*`).

## Current state (findings)
- All config reads go through `getConfigOption(path, default)` / `getNumericConfigOption` in
  `shared/src/config/access.ts`, backed by `loader.ts` (`CONFIG` inline JSON → `IPP_CONFIG` file → bundled `config.json`).
- Call sites compare **typed** values (`=== 2`, `!== false`, `=== 'day'`, objects spread into PhotoSwipe),
  so env strings must be coerced to the right type — naive string passthrough would silently break options.
- `shared/src/utils/log.ts`: `log/info/warn/error` with `dayjs().format()` → UTC in the container (no TZ/tzdata).
- ~25 raw `console.log/error` calls (FATAL lines, Immich error bodies, SIGTERM, uncaught errors) bypass the logger.
- No debug level: "Serving link", "Return status 404", "Invalid password" are all info, nothing finer exists.

## Design

### Config
- New `shared/src/config/schema.ts`: one typed registry of every option —
  `{ path, env, type: boolean|number|string|enum|json, default, description }`.
  Defaults = the current bundled `config.json` values, so behaviour is unchanged out of the box.
- Env name derived mechanically: `ipp.gallery.singleImage` → `IPP_GALLERY_SINGLE_IMAGE`,
  `ipp.showMetadata.exif.fileSize` → `IPP_SHOW_METADATA_EXIF_FILE_SIZE`,
  `ipp.upload.maxFileSize` → `IPP_UPLOAD_MAX_FILE_SIZE`.
  Object options (`IPP_RESPONSE_HEADERS`, `IPP_LIGHTBOX_OPTIONS`, `IPP_UPLOAD_NOTIFY_HEADERS`) take JSON.
- Precedence: **env var > JSON file/`CONFIG` (if one is present) > schema default**.
- Coercion per type: booleans accept `true/false/1/0/yes/no/on/off`; numbers must be finite;
  enums validated against allowed values (`IPP_GALLERY_GROUP_BY_DATE=false|month|day`, etc.).
  Invalid value → `WARN` naming the variable and falling back to default (never crash, never NaN).
- `getConfigOption` keeps its signature → zero churn at call sites; unknown paths still use the call-site default.
- Startup: one `INFO` line per non-default option (source: env/file), secrets in headers redacted.
  `LOG_LEVEL=debug` dumps the full effective config.
- Bundled `config.json` removed from both images (see Question 1); `.env.example` + README table generated
  from the schema so docs can't drift (a test asserts every schema entry is documented).

### Logging
- Rewrite `shared/src/utils/log.ts` (no new dependency):
  - Levels `error < warn < info < debug < trace`, from `LOG_LEVEL` (default `info`). Invalid → info + warning.
  - Timestamp in local time from `TZ` with offset, millisecond precision: `2026-12-01 20:45:12.345 -05:00`.
    Add `tzdata` to the runtime images so `TZ=America/New_York` works on Alpine.
  - Format: `<ts> <LEVEL> [component] message` — component = `ipp`, `upload`, `immich`, `share`, `zip`, `http`.
  - Optional `LOG_FORMAT=json` (one JSON object per line) for Loki/Dozzle filtering (see Question 2).
  - `error`/`warn` → stderr, the rest → stdout. Error objects logged with stack at debug, message at info+.
  - Keeps `log(...)` callable for upstream compatibility.
- Re-level existing messages: e.g. Immich unreachable → error; invalid share key / wrong password → warn;
  "Serving link" → debug; Immich response bodies → debug; FATAL lines → error via logger.
- Optional request log at `debug` (method, path with share key masked, status, duration ms) (Question 3).
- Replace all raw `console.*` in server code (CLI `tag-uploads` output stays plain `console` — it's a CLI).

## Verification
- Existing vitest suites must pass unchanged.
- New tests: env coercion (each type, invalid values, precedence), env-name derivation, schema ↔ docs completeness,
  log level filtering, timestamp format honours `TZ`, JSON format line validity.
- `npm run build` + `npm run lint`.
- Smoke run of `app/dist/index.js` with env-only config and `LOG_LEVEL=debug` to eyeball output.

## Out of scope
- Changing option semantics or defaults. Client-side (browser) code.
