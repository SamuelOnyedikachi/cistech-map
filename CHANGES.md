# CHANGES: tier-1 improvements for Safe Corridor

Branch `main`, three commits on top of the code as received. Everything is backward compatible, apart from the admin login now required for the dev console, `/monitor` and submission review. Existing API keys keep working.

## 1. Security (do this first)

| Change | Notes |
|---|---|
| **Admin login** on the dev console, `/monitor` (pages and APIs), `/submissions`, `GET /api/submissions` and `PATCH /api/submissions/:id` | HTTP Basic login from `ADMIN_USER` / `ADMIN_PASSWORD`, or `Authorization: Bearer $ADMIN_TOKEN` for scripts. The existing pages work unchanged, because the browser prompts once. If no admin password is set, these areas return 503. Ten failed logins per IP lock that IP out for 15 minutes. The static copies (`/dev.html`, `/monitor.html`, `/submissions.html`) are protected too. |
| **Hashed API keys** | Keys are stored as `keyHash` (SHA-256, optionally with `API_KEY_PEPPER`) plus `keyPreview`. A plaintext `key` in an existing `data/api-keys.json` is migrated in place at startup. New keys are shown once; the dev console now has **Rotate**, backed by `POST /<DEV_PATH>/api/keys/:id/rotate`. |
| **`rateLimit` enforced** | Counted per key and per client IP over `RATE_LIMIT_WINDOW_SEC` (default 60 s). Over the limit, the API returns 429 with `Retry-After` and sets the `X-RateLimit-*` headers. |
| **`allowedOrigins` enforced** | Checked for browser requests via `Origin` or `Referer`. Rules can be `https://host`, `host` or `*.domain`. Server-to-server calls without an Origin are allowed, unless the key sets `"strictOrigins": true`. |
| **Secrets moved to env** | `DEV_PATH` replaces `devPath` in `config/app.json`, which is now a placeholder. `data/api-keys.json` is untracked and git-ignored; a fresh volume bootstraps it with only the public demo key, on the free tier. |
| **No secrets in logs** | The access log masks the dev path and `api_key=` values. The startup banner no longer prints the dev path. |
| **CORS** | CORS is now applied to `/api` only. Admin areas send no CORS headers. |
| Usage counters | Batched and flushed every 10 s, instead of rewriting the keys file on every request. |
| `trust proxy` | Set by `TRUST_PROXY` (default 1) so limits see real client IPs behind Coolify or Cloudflare. |

**You still need to do these by hand:**

1. **Rotate every API key that was ever in git**, using the dev console's Rotate button, and give clients the new keys. The old secrets are in the original repository history.
2. **Choose a new `DEV_PATH`.** The old one was committed.
3. Consider downgrading the public demo key `mahp_live_demo_abc123xyz789`. It is embedded in the front end and is currently **enterprise tier with `allowedOrigins: *`**. Set it to the free tier and restrict it to your map domains.
4. On the server, set `ADMIN_PASSWORD`, `DEV_PATH`, and optionally `API_KEY_PEPPER` before first start. **Setting the pepper later invalidates every key.**

## 2. Road snapping and route deviation (for Safe Corridor)

| Endpoint | Purpose |
|---|---|
| `GET /api/route` | Unchanged response shape. It now uses `OSRM_URL` instead of the hard-coded public demo server. |
| `POST /api/snap` | Body: `{ points: [{lat, lon, ts?, accuracy?}] }`, 2–100 points. Uses OSRM map matching. Returns `confidence`, the snapped geometry, and for each point the snapped position, its distance from the raw fix and the road name. If OSRM is unreachable it returns `snapped: false` with the raw points. |
| `POST /api/deviation` | Body: `{ route: [[lon,lat],…] or {from, to}, points or point, bufferM? = 1000, snap? }`. For each point it returns `distanceM`, `offRoute` and `progress` (0–1) along the route, plus the nearest point on it. With `from`/`to`, the route comes from OSRM, falling back to a straight line. With `snap: true`, the points are snapped first. |

All three accept keys that have `route` or `api_route`, so existing keys work. `api_snap` and `api_deviation` can also be granted on their own.

**Production:** run your own OSRM with a Nigeria extract (Geofabrik `nigeria-latest.osm.pbf`, `osrm-backend` image) and set `OSRM_URL`. The public demo server is rate-limited and not for production.

## Tests

`npm test` runs Node's built-in test runner. There are 10 tests:

- admin auth
- key migration, creation and rotation
- origins
- rate limit
- log redaction
- snap and deviation against a fake OSRM
- fallbacks when OSRM is down

The tests use a temporary keys file and never touch `data/api-keys.json`. `/api/snap` was also checked against the public OSRM: a real trace on the Lagos–Ibadan Expressway matched with confidence 0.98.

## Not changed (next tier)

- Esri satellite tiles: check the licence, or replace them.
- Self-hosted vector tiles (OpenFreeMap or Protomaps for Nigeria).
- Search is still a substring match over places.json; a proper index is still needed.
- WebSocket share-screen auth.
- Storage is still JSON files, with no database.


## v0.0.2: home map without an API key (hotfix)

**Symptom on https://maps.collab.name.ng/:** the home page showed "Invalid API key / Invalid or inactive API key", and the dev console said no API keys had been created.

**Root cause.** v0.0.1 stopped shipping `data/api-keys.json` and bootstraps it on first start, but the front end still sent the hard-coded demo key on every call. When the keys file could not be written (a data volume not writable by the container's `nodejs` user, uid 1001), `loadKeys()` threw on the bootstrap or migration write and silently returned an empty key list. So the demo key did not exist (home page: "Invalid or inactive API key") and the console listed nothing. The console also showed "No API keys yet" for any failed load (for example `/dev.html` opened directly, whose relative API calls 404). Reproduced locally with a read-only data directory.

| Change | Notes |
|---|---|
| **Keyless first-party "site" client** | Calls from the map's own pages with no key (`Sec-Fetch-Site: same-origin`, or an Origin/Referer on this host or `SITE_ORIGINS`) are served with `SITE_TIER` features (default free) and a per-IP limit `SITE_RATE_LIMIT` (default 600 per window). Explicit keys, even empty or wrong ones, are validated as before. Calls from other sites or servers without a key still get 401. Premium features (e.g. measure, mark area, share-screen create) return 403 "This feature needs an API key". `SITE_CLIENT_ENABLED=false` turns it off. |
| **No hard-coded demo key in the front end** | `core/features.js` and `embed.html` send `api_key` only when the page URL has one. `/api/docs` example uses `YOUR_API_KEY`. |
| **Keys storage never fails silently** | Reads and writes are separate. If the file cannot be written, keys (including newly created ones) are kept in memory, the log says why, `GET /<DEV_PATH>/api/keys` returns `storage: {path, persisted, error}`, and the console shows a red notice. Writes are atomic (temp file + rename, falling back to an in-place write for single-file mounts). A corrupt file is never overwritten. |
| **Docker volume fix** | New `docker-entrypoint.sh`: starts as root, seeds missing bundled files from `/app/data-seed` into `/app/data`, `chown`s it (and `API_KEYS_PATH`'s folder) to `nodejs`, then runs the server as `nodejs` via su-exec. `.dockerignore` excludes `data/api-keys.json`. |
| **Dev console** | Shows an error instead of "No API keys yet" when the list fails to load; warns when a key was saved in memory only. `/dev.html` redirects to the dev path. |
| `DEMO_KEY_ENABLED` | `false` starts a fresh install with no keys at all. |
| Tests | `test/site.test.js` (6 tests): keyless home calls, gating, rate limit, tier and off switch, fresh install key creation, `DEMO_KEY_ENABLED=false`, unwritable volume. |

**New env vars (all optional):** `SITE_CLIENT_ENABLED`, `SITE_TIER`, `SITE_RATE_LIMIT`, `SITE_ORIGINS`, `DEMO_KEY_ENABLED`.

**Redeploy:** rebuild the image in Coolify (the Dockerfile changed). The existing volume is kept; its ownership is fixed on start. Check the log for `[keys] N key(s) from /app/data/api-keys.json` with no "NOT WRITABLE".
