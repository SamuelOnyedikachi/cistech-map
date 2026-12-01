# Mahp — Modern Customizable Map Service

Self-hosted map platform with:

- Modern thicker roads & customizable style (forest, road, street, building colors…)
- Collapsible left navigation (Saved, Recents, Contributions, Timeline, Share/Embed, etc.)
- Secret developer console for API keys + style editing
- Public embeddable map + REST API (search, distance, routes)
- Font Awesome icons for POI types
- Cloudflare Tunnel ready (`map.collab.name.ng`)

Default center: **Umuahia, Nigeria**.

---

## Quick Start

```bash
cd mahp-final   # or whatever you named the folder
npm install
npm start
```

| URL | Purpose |
|-----|---------|
| http://localhost:3847/ | Main map |
| http://localhost:3847/monitor | Usage monitor |
| http://localhost:3847/embed | Embeddable map |
| http://localhost:3847/api/docs | API docs |

The home page (`/`, `/view-map`, `/embed`) needs **no API key**: its own same-origin calls are served as the first-party "site" client (free tier by default, see `SITE_*` below). API keys are for other apps and websites calling `/api`.

Legacy public demo key (free tier, created on fresh installs unless `DEMO_KEY_ENABLED=false`): `mahp_live_demo_abc123xyz789`

---

## Cloudflare Tunnel → map.collab.name.ng

```bash
cloudflared tunnel login
cloudflared tunnel create mahp-map
cloudflared tunnel route dns mahp-map map.collab.name.ng
cloudflared tunnel run --url http://localhost:3847 mahp-map
```

---

## Security configuration (required)

Set these in the environment (Coolify → Environment Variables). See `.env.example`.

| Variable | Purpose |
|---|---|
| `DEV_PATH` | Secret path of the developer console. Replaces `devPath` in `config/app.json`, which now holds only a placeholder. |
| `ADMIN_USER` / `ADMIN_PASSWORD` | HTTP Basic login for the dev console, `/monitor` and submission review. **Without `ADMIN_PASSWORD` these areas are disabled (503).** |
| `ADMIN_TOKEN` | Optional `Authorization: Bearer` token for scripts. |
| `API_KEY_PEPPER` | Optional secret mixed into key hashes. Set once before first start. |
| `RATE_LIMIT_WINDOW_SEC` | Window for each key's `rateLimit` (default 60 s, counted per key per client IP). |
| `TRUST_PROXY` | Proxy hops to trust for client IPs (default 1). |
| `OSRM_URL` | Routing engine for `/api/route`, `/api/snap`, `/api/deviation`. |
| `SITE_CLIENT_ENABLED` | `true` (default): the map's own pages call `/api` without a key. `false` turns this off. |
| `SITE_TIER` | Features for the keyless home page: `free` (default), `pro` or `enterprise`. |
| `SITE_RATE_LIMIT` | Keyless home-page requests per client IP per `RATE_LIMIT_WINDOW_SEC` (default 600). |
| `SITE_ORIGINS` | Extra hosts counted as first-party, comma-separated (e.g. `maps.collab.name.ng,map.collab.name.ng`). The request's own host always counts. |
| `DEMO_KEY_ENABLED` | `false` starts a fresh install with no keys (no public demo key). |
| `API_KEYS_PATH` | Keys file (default `data/api-keys.json` on the data volume). |

- API keys are stored **hashed** in `data/api-keys.json` on the data volume. Plaintext keys in an existing file are migrated automatically on first start. A new or rotated key is shown once in the dev console.
- `data/api-keys.json` is no longer tracked in git. A fresh install creates it with only the public demo key, on the free tier.
- **Data volume:** the Docker image starts as root only to seed missing bundled files into `/app/data` and `chown` it to the `nodejs` user, then drops privileges (su-exec). If the keys file still cannot be written, keys are kept in memory, the server logs `[keys] could not write ...`, and the dev console shows a red notice instead of an empty list.
- Each key's `allowedOrigins` is enforced for browser requests (`Origin`/`Referer`). Entries can be `https://host`, `host` or `*.domain`. Requests with no Origin are server-to-server and are allowed, unless the key has `"strictOrigins": true`.
- **Rotate every key that was ever committed to git**, and change the old dev path. Both were in the repository history.

---

## API (like a normal map API)

```
Header:  X-API-Key: your_key
Query:   ?api_key=your_key
```

| Endpoint | Auth | Description |
|----------|------|-------------|
| GET /api/config | No | Center, zoom, icons |
| GET /api/style | No | Colors + icons |
| GET /api/maplibre-style | No | Full MapLibre style |
| GET /api/search?q= | Yes | Place search |
| GET /api/distance?lat1&lon1&lat2&lon2 | Yes | Distance |
| GET /api/route?from_lat&from_lon&to_lat&to_lon | Yes | Simple route |
| GET /api/docs | No | Docs |

**Embed example:**

```html
<iframe
  src="https://map.collab.name.ng/embed?api_key=YOUR_KEY&features=search,zoom,routes"
  width="100%" height="500">
</iframe>
```

Features: `search`, `zoom`, `routes`, `measure`, `menu`, `fullscreen`

---

## Project layout

```
mahp-final/
├── config/app.json          # Port, secret path, center
├── data/
│   ├── api-keys.json
│   └── map-style.json       # Colors, icons, road widths
├── public/
│   ├── index.html           # Full map + left menu
│   ├── embed.html
│   ├── dev.html             # Developer console
│   ├── monitor.html
│   ├── css/map.css
│   └── js/map.js
└── src/
    ├── server.js
    └── routes/
        ├── api.js
        ├── dev.js
        └── monitor.js
```
