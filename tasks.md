# Tasks

Decisions (from Eric): env-only config (drop config.json, `CONFIG`, `IPP_CONFIG`), text-only logs,
access log at debug, GitHub Actions amd64-only with no checkers, commit straight to `main`.

## Config
- [x] `shared/src/config/schema.ts` — typed registry of all 54 options, env name derivation, per-type parsers
- [x] `shared/src/config/loader.ts` — build config from schema defaults + env; legacy `CONFIG`/`IPP_CONFIG` → fatal with migration hint;
      unknown `IPP_*` vars → warn (typo catcher); `overrides` hook for tests
- [x] Startup summary: non-default options at info, full effective config at debug, header values redacted
- [x] Remove `removedMetadataSwitches` FATAL (unreachable with env-only config)
- [x] Delete `app/config.json`, `upload-app/config.json`; drop the COPY from both Dockerfiles
- [x] `tag-uploads` CLI: same loader, no file path

## Logging
- [x] Rewrite `shared/src/utils/log.ts`: LOG_LEVEL (error/warn/info/debug/trace), local TZ timestamps w/ ms + offset, component tags
- [x] Re-level + tag every existing call; replace raw `console.*` in server code
- [x] Debug access-log middleware (share keys masked, duration, status) in both apps
- [x] `tzdata` in runtime images; document `TZ`

## CI / repo
- [x] `.github/workflows/ci.yaml`: GHCR only, linux/amd64 only, no QEMU / Docker Hub / attestations; build on push to main + tags + manual
- [x] Remove docs Pages workflow and the VitePress docs site (JSON-centric, has its own config checker); drop it from `npm test`
- [x] `CONFIGURATION.md` + `.env.example` generated from the schema; test asserts they're in sync
- [x] Update README + docker-compose.yml for env config

## Verify
- [x] Unit tests: env parsing per type, invalid → default + warn, unknown IPP_* warning, legacy var fatal, level filtering, TZ timestamps
- [x] `npm run build`, `npm test`, `npm run lint`
- [x] Smoke run both servers with env-only config at LOG_LEVEL=debug
- [x] Commit + push to main

## Round 2 — hardening
- [x] Schema: trustProxy, contentSecurityPolicy, passwordMaxAttempts, passwordLockoutMinutes, shutdownTimeout
- [x] runtime: trust proxy + securityHeaders() middleware; graceful shutdown
- [x] theme.js / unlock.js static files; ThemeScript → external src; Password page without inline JS, 429 message
- [x] Failure limiter + wire into unlockHandler / invalidPasswordResponse
- [x] Upload router: drop its own CSP line (frameAncestors 'none' via securityHeaders)
- [x] .env.example all defaults uncommented; summary by value
- [x] npm update + npm audit fix; dotenv quiet
- [x] Tests: trust proxy parser, CSP header, limiter, shutdown; build/lint/test; smoke with headers + XFF
- [x] Commit + push
