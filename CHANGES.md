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
