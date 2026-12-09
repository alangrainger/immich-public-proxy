<!-- Generated from shared/src/config/schema.ts by `npm run docs:config`. Do not edit by hand. -->

# Configuration

Everything is configured with environment variables; there is no JSON config file.
Unset variables use the default shown. Invalid values are logged as a warning and the default is used,
and unknown `IPP_*` variables are reported at startup (with a suggestion if it looks like a typo).

Booleans accept `true/false`, `1/0`, `yes/no` or `on/off`. JSON values must be a single-line JSON object.
The **App** column says which container reads the variable: IPP, the upload service, or both.

## Runtime

| Variable | App | Description |
|---|---|---|
| `IMMICH_URL` | Both | Required. Immich as reached from inside the container, e.g. http://immich_server:2283. |
| `PUBLIC_BASE_URL` | Both | Public URL of IPP, no trailing slash. Used for og:image link previews; the upload service links back with it. |
| `IPP_PORT` | Both | Port to listen on inside the container. Default 3000. |
| `LOG_LEVEL` | Both | error \| warn \| info \| debug \| trace. Default info. debug adds a per-request access log and the full effective config. |
| `TZ` | Both | Time zone for log timestamps, e.g. America/New_York. Default UTC. |
| `IMMICH_API_KEY` | Upload | Only for the tag-uploads CLI. |

## General

| Variable | Default | Accepts | App | Description |
|---|---|---|---|---|
| `IPP_ALLOW_DOWNLOAD` | `0` | 0 \| 1 \| 2 | IPP | Allow downloads (buttons, zips and direct /original URLs): 0 = never, 1 = follow each share's Immich "Allow download" setting, 2 = always. |
| `IPP_MAX_DOWNLOAD_QUALITY` | `original` | preview \| fullsize \| original | IPP | Highest quality served for downloads (download button and zip). |
| `IPP_DOWNLOADED_FILENAME` | `2` | 0 \| 1 \| 2 | IPP | Downloaded file names: 0 = original filename, 1 = Immich asset ID, 2 = anonymous share prefix + position. |
| `IPP_MAX_ZOOM_QUALITY` | `preview` | preview \| fullsize | IPP | Highest quality the lightbox loads when zooming past fit-to-screen. |
| `IPP_MOTION_PHOTOS` | `true` | true \| false | IPP | Show motion photos (Live Photos): thumbnail indicator and a play toggle in the lightbox. |
| `IPP_SHOW_HOME_PAGE` | `true` | true \| false | IPP | Show the IPP shield page at / and /share. |
| `IPP_ALLOW_SLUG_LINKS` | `true` | true \| false | Both | Serve shares that have a custom Immich URL at /s/&lt;slug&gt; as well as /share/&lt;key&gt;. |
| `IPP_UPLOAD_URL` | `/upload` | text | IPP | Where the upload service is served: a path on this host or an absolute http(s) URL. Empty hides the "Add photos" button. |
| `IPP_SHARE_CACHE_TIME` | `120` | number &gt;= 1 | IPP | Seconds a share's photo list is cached in memory before asking Immich again. |
| `IPP_CUSTOM_INVALID_RESPONSE` | `false` | false \| &lt;status code&gt; \| drop \| &lt;http(s) URL&gt; | Both | Response for invalid requests: false = 404, a status code, drop = close the connection, or a URL to redirect to. |
| `IPP_RESPONSE_HEADERS` | `{"Cache-Control":"public, max-age=86400"}` | JSON object | Both | Headers sent with photos, videos and static files. |
| `IPP_PASSWORD_MAX_ATTEMPTS_PER_SHARE` | `50` | whole number &gt;= 0 | Both | Wrong passwords allowed per share from all visitors together before unlocking that share is refused for everyone. 0 = no limit. |
| `IPP_MAX_CONCURRENT_DOWNLOADS` | `2` | whole number &gt;= 0 | IPP | Zip downloads one visitor (IP, IPv6 /64) may run at once; more get HTTP 429. 0 = no limit. |
| `IPP_INVALID_SHARE_LIMIT` | `30` | whole number &gt;= 0 | Both | Unknown share links one visitor (IP, IPv6 /64) may try per minute before IPP stops asking Immich and answers HTTP 429. 0 = no limit. |
| `IPP_COOKIE_SECURE` | `auto` | auto \| false | Both | Mark the session cookie Secure: auto = whenever the request arrived over HTTPS (X-Forwarded-Proto from a trusted proxy counts), false = never. |

## Security & runtime

| Variable | Default | Accepts | App | Description |
|---|---|---|---|---|
| `IPP_TRUST_PROXY` | `loopback, linklocal, uniquelocal` | false \| true \| &lt;hops&gt; \| loopback, linklocal, uniquelocal, &lt;IP/CIDR&gt;... | Both | Which proxies may set X-Forwarded-For (Express trust proxy). The default trusts private addresses, e.g. cloudflared or Caddy on your LAN/VPN, so logs and rate limits see the real visitor IP. |
| `IPP_CONTENT_SECURITY_POLICY` | `default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; media-src 'self' blob:; font-src 'self'; connect-src 'self'; object-src 'none'; base-uri 'none'; form-action 'self'; frame-ancestors 'self'` | policy string \| false | Both | Content-Security-Policy header for every response. false disables it; any other value replaces the default. |
| `IPP_PASSWORD_MAX_ATTEMPTS` | `10` | whole number &gt;= 0 | Both | Wrong share passwords allowed per visitor IP (IPv6: per /64) per share before unlocking is refused (HTTP 429). 0 = no limit. |
| `IPP_PASSWORD_LOCKOUT_MINUTES` | `15` | number &gt;= 1 | Both | Window for both password limits, in minutes; the count resets when it ends. |
| `IPP_SHUTDOWN_TIMEOUT` | `8` | number &gt;= 0 | Both | Seconds to let in-flight downloads/uploads finish on stop. Keep below Podman/Docker's stop timeout (10 s by default). |

## Metadata shown to visitors

| Variable | Default | Accepts | App | Description |
|---|---|---|---|---|
| `IPP_SHOW_METADATA_DESCRIPTION_CAPTION` | `false` | true \| false | IPP | Show the asset description as a caption in the lightbox. |
| `IPP_SHOW_METADATA_DESCRIPTION_SIDEBAR` | `false` | true \| false | IPP | Show the asset description in the info sidebar. |
| `IPP_SHOW_METADATA_EXIF_DATE_TIME_ORIGINAL` | `false` | true \| false | IPP | Show the date taken in the info sidebar. |
| `IPP_SHOW_METADATA_EXIF_TIME_ZONE` | `false` | true \| false | IPP | Show the time zone with the date taken. |
| `IPP_SHOW_METADATA_EXIF_FILE_NAME` | `false` | true \| false | IPP | Show the original file name. |
| `IPP_SHOW_METADATA_EXIF_DIMENSIONS` | `false` | true \| false | IPP | Show the image dimensions. |
| `IPP_SHOW_METADATA_EXIF_FILE_SIZE` | `false` | true \| false | IPP | Show the file size. |
| `IPP_SHOW_METADATA_EXIF_MAKE` | `false` | true \| false | IPP | Show the camera make. |
| `IPP_SHOW_METADATA_EXIF_MODEL` | `false` | true \| false | IPP | Show the camera model. |
| `IPP_SHOW_METADATA_EXIF_LENS_MODEL` | `false` | true \| false | IPP | Show the lens model. |
| `IPP_SHOW_METADATA_EXIF_EXPOSURE_TIME` | `false` | true \| false | IPP | Show the exposure time. |
| `IPP_SHOW_METADATA_EXIF_ISO` | `false` | true \| false | IPP | Show the ISO. |
| `IPP_SHOW_METADATA_EXIF_F_NUMBER` | `false` | true \| false | IPP | Show the aperture (f-number). |
| `IPP_SHOW_METADATA_EXIF_FOCAL_LENGTH` | `false` | true \| false | IPP | Show the focal length. |
| `IPP_SHOW_METADATA_LOCATION_CITY` | `false` | true \| false | IPP | Show the city. |
| `IPP_SHOW_METADATA_LOCATION_STATE` | `false` | true \| false | IPP | Show the state / region. |
| `IPP_SHOW_METADATA_LOCATION_COUNTRY` | `false` | true \| false | IPP | Show the country. |
| `IPP_SHOW_METADATA_LOCATION_GPS` | `false` | true \| false | IPP | Show GPS coordinates. |
| `IPP_SHOW_METADATA_LOCATION_WEB_LINK` | `true` | true \| false | IPP | Link shown location fields to a web map. |

## Gallery

| Variable | Default | Accepts | App | Description |
|---|---|---|---|---|
| `IPP_GALLERY_SHOW_TITLE` | `true` | true \| false | IPP | Show the album title (or share description) on the gallery page. |
| `IPP_GALLERY_SHOW_DESCRIPTION` | `false` | true \| false | IPP | Show the album description below the title. |
| `IPP_GALLERY_SHOW_EXPIRY_DATE` | `false` | true \| false | IPP | Show the share's expiry date next to the item count. |
| `IPP_GALLERY_EXPIRY_DATE_FORMAT` | `YYYY-MM-DD` | text | IPP | dayjs format string for the expiry date. |
| `IPP_GALLERY_EXPIRY_DATE_LOCALE` | *(empty)* | locale code \| empty | IPP | dayjs locale code for named date tokens (e.g. de, fr, en-gb). Empty = English. |
| `IPP_GALLERY_SHOW_DOWNLOAD_ZIP` | `true` | true \| false | IPP | Show the "download all" and multi-select download buttons (needs downloads allowed). |
| `IPP_GALLERY_GROUP_BY_DATE` | `false` | false \| month \| day | IPP | Group gallery thumbnails under date headers. |
| `IPP_GALLERY_SINGLE_IMAGE` | `false` | true \| false | IPP | Show a gallery page for a single-image share instead of the image file. |
| `IPP_GALLERY_SINGLE_VIDEO` | `true` | true \| false | IPP | Show a gallery page for a single-video share instead of the video file. |
| `IPP_GALLERY_SINGLE_ITEM_AUTO_OPEN` | `true` | true \| false | IPP | Open the lightbox automatically on single-item gallery pages. |
| `IPP_GALLERY_CACHE_TIME` | `300` | number &gt;= 0 | IPP | Seconds browsers and CDNs may cache the gallery page. |

## Lightbox

| Variable | Default | Accepts | App | Description |
|---|---|---|---|---|
| `IPP_LIGHTBOX_SHOW_ARROWS` | `true` | true \| false | IPP | Show prev/next arrows on desktop. |
| `IPP_LIGHTBOX_MOBILE_ARROWS` | `false` | true \| false | IPP | Show prev/next arrows on mobile (under 640px wide). |
| `IPP_LIGHTBOX_SHOW_DOWNLOAD` | `true` | true \| false | IPP | Show a download button in the lightbox toolbar (needs downloads allowed). |
| `IPP_LIGHTBOX_AUTO_PLAY_VIDEOS` | `false` | true \| false | IPP | Autoplay videos when their slide opens (falls back to muted if blocked). |
| `IPP_LIGHTBOX_OPTIONS` | `{}` | JSON object | IPP | Extra PhotoSwipe options, e.g. {"wheelToZoom": true}. |

## Upload service

| Variable | Default | Accepts | App | Description |
|---|---|---|---|---|
| `IPP_UPLOAD_MAX_FILE_SIZE` | `500` | number &gt;= 1 | Upload | Largest single file accepted, in MB. |
| `IPP_UPLOAD_CHUNK_SIZE` | `0` | number &gt;= 0 | Upload | Send larger files in chunks of this many MB (for proxies with request limits). 0 = off. |
| `IPP_UPLOAD_RATE_LIMIT` | `60` | number &gt;= 0 | Upload | Files per minute per visitor address per share. 0 = no limit. |
| `IPP_UPLOAD_BYTE_BUDGET` | `10240` | number &gt;= 0 | Upload | MB accepted per share per hour, all visitors together. 0 = no limit. |
| `IPP_UPLOAD_FILENAME_PREFIX` | `ipp_upload_` | text | Upload | Prefix added to every stored filename. |
| `IPP_UPLOAD_NOTICE` | `Uploaded photos may not appear in the gallery immediately.` | text | Upload | Text shown below the upload area. Empty hides it. |
| `IPP_UPLOAD_ASK_NAME` | `true` | true \| false | Upload | Show the optional "Your name" field; the name goes into the stored filename. |
| `IPP_UPLOAD_FIELD_SEPARATOR` | `,` | text | Upload | Single character that ends each visitor field in a stored filename. |
| `IPP_UPLOAD_NOTIFY_URL` | *(empty)* | text | Upload | URL that receives a JSON POST per stored file. Empty = off. |
| `IPP_UPLOAD_NOTIFY_HEADERS` | `{}` | JSON object | Upload | Extra headers for notifications, e.g. {"Authorization": "Bearer ..."}. |
| `IPP_UPLOAD_NOTIFY_TIMEOUT` | `10000` | number &gt;= 0 | Upload | Milliseconds to wait for the notification URL. |

## Logging

Lines look like `2026-12-01 20:45:12.345 -05:00 INFO  [share] Viewed share abc123… "Summer 2026" (42 items) from 203.0.113.7 - Mozilla/5.0 …`.
Set `TZ` for local timestamps. Share keys are always shortened in logs, since a full key opens the share.

| `LOG_LEVEL` | Adds |
|---|---|
| `error` | Failures only: Immich unreachable (explained once per outage), crashes, fatal config errors. |
| `warn` | Immich connection retries, wrong passwords, Immich errors, invalid config values, dropped uploads. |
| `info` | Startup summary, `Connected to Immich` (after retries, with attempt count), `Immich is reachable again`, one line per share or upload page opened (time, visitor IP, share, album, items, browser), zip downloads, uploads stored. |
| `debug` | One line per request (method, path, status, time, size, client), full effective config, Immich response bodies, stack traces. |
| `trace` | Every Immich API call and healthcheck requests. |

## Behind a VPS reverse proxy over WireGuard

- **Visitor IP:** have the VPS *reverse-proxy* (Caddy `reverse_proxy`, nginx `proxy_pass`) to IPP's WireGuard address.
  The proxy adds `X-Forwarded-For`, and its tunnel address (10.x / 172.16-31.x / 192.168.x / fd00::/8) is private, so
  the default `IPP_TRUST_PROXY` trusts it. Rootless Podman's port forwarder shows up as loopback or a private
  address, which is trusted too.
- **Don't DNAT/masquerade the HTTP port** straight through the tunnel (socat or iptables): then there is no
  `X-Forwarded-For`, every visitor appears as the VPS, and the upload and password limits apply to everyone at once.
- **Check it:** with `LOG_LEVEL=debug`, the `[http]` access lines should show public visitor IPs, not 10.x.
- **HSTS / TLS:** set at the VPS proxy (Caddy does TLS automatically; add
  `header Strict-Transport-Security "max-age=31536000"`).

## Behind Cloudflare (Tunnel or proxied DNS)

- **Upload size:** Cloudflare caps each request body at 100 MB on Free/Pro plans, tunnels included. If visitors
  upload through it, set `IPP_UPLOAD_CHUNK_SIZE=90` so larger files are sent in chunks under the cap.
- **Visitor IP:** Cloudflare passes the visitor address in `X-Forwarded-For`. The default `IPP_TRUST_PROXY` trusts it
  when cloudflared reaches IPP from loopback or a private address (same host, Podman network, LAN), which is the
  usual setup; nothing to set. Check with `LOG_LEVEL=debug`: the access log should show public IPs.
- **HSTS:** enable it at Cloudflare (SSL/TLS → Edge Certificates); IPP only ever sees plain HTTP from the tunnel.
- **Videos:** set a Cache Rule to bypass cache for `/share/video/*`, or videos may not play.

## Security headers

Every response carries `X-Content-Type-Options: nosniff`, `Referrer-Policy: same-origin` (a share URL is a
credential, so it is never sent to other sites), `Cross-Origin-Opener-Policy: same-origin`, `X-Frame-Options` and
the `IPP_CONTENT_SECURITY_POLICY`. The default policy allows scripts only from IPP itself; pages can be framed only
by IPP's own origin, and upload pages not at all. To embed galleries on another site, replace `frame-ancestors 'self'`
in the policy with `frame-ancestors https://your-site.example`.

## Migrating from config.json

Each JSON key becomes its dotted path in upper snake case: `ipp.gallery.singleImage` → `IPP_GALLERY_SINGLE_IMAGE`,
`ipp.showMetadata.exif.fileSize` → `IPP_SHOW_METADATA_EXIF_FILE_SIZE`. The container refuses to start if `CONFIG`
or `IPP_CONFIG` is still set, so a leftover config can't be ignored silently.

`IPP_CUSTOM_INVALID_RESPONSE` takes `false`, a status code such as `403`, `drop` (JSON `null`: close the connection),
or an `http(s)://` URL to redirect to. `IPP_GALLERY_GROUP_BY_DATE` takes `false`, `month` or `day` (`true` = `month`).
