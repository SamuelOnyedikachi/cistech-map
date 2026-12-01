const path = require('path');
const fs = require('fs');
const crypto = require('crypto');
const { normalizeFeatures, DEFAULT_FEATURES, getTierFeatures } = require('./featureCatalog');

/**
 * API keys are stored HASHED (sha256 with an optional pepper). The plaintext is
 * shown once when a key is created or rotated. Old files with plaintext "key"
 * fields are migrated in place on first load, so existing keys keep working.
 *
 * Env:
 *   API_KEYS_PATH   default data/api-keys.json (on the data volume)
 *   API_KEY_PEPPER  optional secret mixed into the hash (set once; changing it invalidates all keys)
 *   RATE_LIMIT_WINDOW_SEC  window for each key's rateLimit, default 60
 */
const KEYS_PATH = process.env.API_KEYS_PATH || path.join(__dirname, '../../data/api-keys.json');
const PUBLIC_DEMO_KEY = 'mahp_live_demo_abc123xyz789';

function hashKey(raw) {
  return crypto.createHash('sha256').update((process.env.API_KEY_PEPPER || '') + String(raw)).digest('hex');
}
function previewOf(raw) {
  const s = String(raw);
  return s.slice(0, 12) + '...' + s.slice(-4);
}

function bootstrapFile() {
  // Fresh install: only the public demo key, free tier, for backward compatibility with
  // existing embeds and docs. The map's own home page no longer needs it (see the site
  // client below). Set DEMO_KEY_ENABLED=false to start with no keys at all.
  if (process.env.DEMO_KEY_ENABLED === 'false') return { keys: [] };
  const features = getTierFeatures('free');
  return {
    keys: [{
      id: 'demo-key-001', keyHash: hashKey(PUBLIC_DEMO_KEY), keyPreview: previewOf(PUBLIC_DEMO_KEY), name: 'Public demo key (free tier)',
      createdAt: new Date().toISOString(), active: true, tier: 'free', features, permissions: features,
      rateLimit: 600, usage: 0, allowedOrigins: ['*']
    }]
  };
}

let cache = null;
let cacheMtime = 0;
// When the keys file cannot be written (e.g. a data volume owned by root while the
// container runs as uid 1001) the keys are kept in memory so the service keeps
// working, and the dev console shows why nothing is being saved.
let memoryOnly = false;
const storage = { path: KEYS_PATH, persisted: true, error: null };

function migrate(data) {
  let changed = false;
  for (const k of data.keys || []) {
    if (k.key && !k.keyHash) {
      k.keyHash = hashKey(k.key);
      k.keyPreview = previewOf(k.key);
      delete k.key;
      changed = true;
    } else if (k.key && k.keyHash) {
      delete k.key; changed = true;
    }
  }
  return changed;
}

function hint(err) {
  const code = err && err.code;
  if (code === 'EACCES' || code === 'EPERM' || code === 'EROFS') {
    return 'The keys file is not writable by the server user. Make the data volume writable (the Docker image now fixes ownership at start) or set API_KEYS_PATH to a writable file.';
  }
  return 'Check API_KEYS_PATH and the data volume.';
}

/** Write the keys file. Never throws: returns true when saved, false when kept in memory only. */
function persist(data) {
  try {
    fs.mkdirSync(path.dirname(KEYS_PATH), { recursive: true });
    const body = JSON.stringify(data, null, 2);
    const tmp = KEYS_PATH + '.tmp-' + process.pid;
    try {
      fs.writeFileSync(tmp, body);
      fs.renameSync(tmp, KEYS_PATH);
    } catch (e) {
      // A single-file bind mount cannot be replaced by rename; write it in place instead.
      try { fs.unlinkSync(tmp); } catch (_) {}
      fs.writeFileSync(KEYS_PATH, body);
    }
    cacheMtime = fs.statSync(KEYS_PATH).mtimeMs;
    if (memoryOnly) console.log('[keys] keys file is writable again: ' + KEYS_PATH);
    memoryOnly = false;
    storage.persisted = true; storage.error = null;
    return true;
  } catch (e) {
    if (!memoryOnly) console.error('[keys] could not write ' + KEYS_PATH + ': ' + e.message + '. ' + hint(e) + ' Keys are kept in memory until this is fixed.');
    memoryOnly = true;
    storage.persisted = false; storage.error = e.code ? e.code + ': ' + hint(e) : e.message;
    return false;
  }
}

function loadKeys() {
  if (memoryOnly && cache) return cache;
  let data;
  try {
    if (!fs.existsSync(KEYS_PATH)) {
      data = bootstrapFile();
      cache = data;
      if (persist(data)) console.log('[keys] created ' + KEYS_PATH + (data.keys.length ? ' with the public demo key' : ' (empty)'));
      return cache;
    }
    const st = fs.statSync(KEYS_PATH);
    if (cache && st.mtimeMs === cacheMtime) return cache;
    data = JSON.parse(fs.readFileSync(KEYS_PATH, 'utf8'));
  } catch (e) {
    console.error('[keys] could not read ' + KEYS_PATH + ': ' + e.message);
    storage.persisted = false; storage.error = (e.code ? e.code + ': ' : '') + 'could not read the keys file. ' + hint(e);
    // Keep serving the last good copy; on a first start fall back to the bootstrap keys in memory.
    if (cache) return cache;
    memoryOnly = true;
    cache = bootstrapFile();
    return cache;
  }
  if (!Array.isArray(data.keys)) data.keys = [];
  cache = data;
  cacheMtime = fs.statSync(KEYS_PATH).mtimeMs;
  if (migrate(data) && persist(data)) console.log('[keys] migrated plaintext API keys to hashes in ' + KEYS_PATH);
  return cache;
}

/** Saves the keys. Returns { persisted, error } so callers can warn when the file is not writable. */
function saveKeys(data) {
  migrate(data);
  cache = data;
  const ok = persist(data);
  return { persisted: ok, error: ok ? null : storage.error };
}

function storageStatus() {
  return { path: KEYS_PATH, persisted: storage.persisted, error: storage.error };
}

/** Creates a new random key; returns { plaintext, record } (record holds only the hash). */
function newKeyMaterial() {
  const plaintext = 'mahp_live_' + crypto.randomBytes(18).toString('hex');
  return { plaintext, keyHash: hashKey(plaintext), keyPreview: previewOf(plaintext) };
}

// Usage counters are batched and flushed every 10 s instead of rewriting the file on every request.
const pendingUsage = new Map();
setInterval(() => {
  if (!pendingUsage.size) return;
  try {
    const data = loadKeys();
    for (const [id, n] of pendingUsage) {
      const k = data.keys.find(x => x.id === id);
      if (k) k.usage = (k.usage || 0) + n;
    }
    pendingUsage.clear();
    saveKeys(data);
  } catch (_) { /* keep counting */ }
}, 10000).unref();

function keyFromRequest(req) {
  const raw =
    req.headers['x-api-key'] ||
    req.query.api_key ||
    req.query.key ||
    null;
  if (raw == null) return null;
  const trimmed = String(raw).trim();
  return trimmed || null;
}

/** True when the client explicitly supplied a key param/header (even if empty/invalid). */
function keyWasProvided(req) {
  if (req.headers['x-api-key'] != null && String(req.headers['x-api-key']).length > 0) return true;
  if (Object.prototype.hasOwnProperty.call(req.query || {}, 'api_key')) return true;
  if (Object.prototype.hasOwnProperty.call(req.query || {}, 'key')) return true;
  return false;
}

function findActiveKey(rawKey) {
  if (!rawKey) return null;
  const h = Buffer.from(hashKey(rawKey), 'hex');
  const data = loadKeys();
  return data.keys.find(k => {
    if (!k.active || !k.keyHash) return false;
    const kh = Buffer.from(k.keyHash, 'hex');
    return kh.length === h.length && crypto.timingSafeEqual(kh, h);
  }) || null;
}

// ---- First-party "site" client ----
// The map's own pages (/, /view-map, /embed) call /api from the same origin. Those calls
// need no API key: they are treated as an internal "site" client with SITE_TIER features
// (default free) and a per-IP rate limit. A request counts as first-party when the browser
// marks it Sec-Fetch-Site: same-origin, or its Origin/Referer host is this server's host
// or one of SITE_ORIGINS. Any explicit key (even an empty or wrong one) skips this and is
// validated as before, and premium features stay key-gated.
// Env: SITE_CLIENT_ENABLED (default true), SITE_TIER (free|pro|enterprise, default free),
//      SITE_RATE_LIMIT (requests per IP per RATE_LIMIT_WINDOW_SEC, default 600),
//      SITE_ORIGINS (extra comma-separated hosts, e.g. maps.collab.name.ng,map.collab.name.ng)
function siteClient() {
  const tier = isPresetTier(process.env.SITE_TIER) ? process.env.SITE_TIER : 'free';
  const features = getTierFeatures(tier);
  return {
    id: 'site', name: 'Map website (first-party, no key)', tier, features, permissions: features,
    rateLimit: Number(process.env.SITE_RATE_LIMIT) || 600, allowedOrigins: ['*'], site: true
  };
}
function isPresetTier(t) { return t && t !== 'custom' && !!getTierFeatures(t); }

function hostOf(u) { try { return new URL(u).host.toLowerCase(); } catch (_) { return null; } }

function isFirstParty(req) {
  if (process.env.SITE_CLIENT_ENABLED === 'false') return false;
  const sfs = req.headers['sec-fetch-site'];
  if (sfs === 'same-origin') return true;
  if (sfs && sfs !== 'none') return false; // cross-site / same-site: a browser told us it is not ours
  const from = hostOf(req.headers.origin) || hostOf(req.headers.referer);
  if (!from) return false; // no browser context: server-to-server callers need a key
  const own = new Set();
  const h = req.headers.host; if (h) own.add(String(h).toLowerCase());
  const xf = req.headers['x-forwarded-host']; if (xf) own.add(String(xf).split(',')[0].trim().toLowerCase());
  for (const o of String(process.env.SITE_ORIGINS || '').split(',')) {
    const v = o.trim().toLowerCase().replace(/^https?:\/\//, '').replace(/\/$/, '');
    if (v) own.add(v);
  }
  return own.has(from) || own.has(from.split(':')[0]);
}

/** The site client when this request is a keyless first-party call, else null. */
function siteClientFor(req) {
  if (keyWasProvided(req)) return null;
  return isFirstParty(req) ? siteClient() : null;
}

/** Resolve the requesting key + its normalized feature list, without side effects. */
function resolveKeyFeatures(req) {
  const key = keyFromRequest(req);
  if (!key) {
    const site = siteClientFor(req);
    if (site) return { key: null, features: site.features.slice(), valid: true, tier: site.tier, site: true, keyMeta: { id: site.id, name: site.name, tier: site.tier } };
    return { key: null, features: null, valid: false, tier: null };
  }
  const found = findActiveKey(key);
  if (!found) return { key, features: null, valid: false, tier: null };
  const features = normalizeFeatures(found.features || found.permissions || DEFAULT_FEATURES);
  return {
    key,
    features,
    valid: true,
    tier: found.tier || null,
    keyMeta: { id: found.id, name: found.name, tier: found.tier || null }
  };
}

// ---- allowedOrigins ----
function originAllowed(found, req) {
  const list = Array.isArray(found.allowedOrigins) ? found.allowedOrigins : ['*'];
  if (!list.length || list.includes('*')) return true;
  let origin = req.headers.origin || null;
  if (!origin && req.headers.referer) { try { origin = new URL(req.headers.referer).origin; } catch (_) {} }
  // Server-to-server calls send no Origin/Referer. They are allowed unless the key sets strictOrigins.
  if (!origin) return !found.strictOrigins;
  let host;
  try { host = new URL(origin).host.toLowerCase(); } catch (_) { return false; }
  return list.some(rule => {
    const r = String(rule).trim().toLowerCase().replace(/\/$/, '');
    if (!r) return false;
    if (r.startsWith('http://') || r.startsWith('https://')) return r === origin.toLowerCase();
    if (r.startsWith('*.')) return host === r.slice(2) || host.endsWith(r.slice(1));
    return host === r || host.split(':')[0] === r;
  });
}

// ---- rateLimit (requests per key per client IP per window) ----
const windows = new Map();
setInterval(() => { const now = Date.now(); for (const [k, w] of windows) if (w.reset < now) windows.delete(k); }, 60000).unref();
function rateCheck(found, req, res) {
  const limit = Number(found.rateLimit) || 0;
  if (limit <= 0) return true;
  const winMs = (Number(process.env.RATE_LIMIT_WINDOW_SEC) || 60) * 1000;
  const ip = req.ip || (req.socket && req.socket.remoteAddress) || 'unknown';
  const id = found.id + '|' + ip;
  const now = Date.now();
  let w = windows.get(id);
  if (!w || w.reset < now) { w = { n: 0, reset: now + winMs }; windows.set(id, w); }
  w.n += 1;
  res.setHeader('X-RateLimit-Limit', String(limit));
  res.setHeader('X-RateLimit-Remaining', String(Math.max(0, limit - w.n)));
  if (w.n > limit) {
    res.setHeader('Retry-After', String(Math.ceil((w.reset - now) / 1000)));
    return false;
  }
  return true;
}

/** Express middleware: require a valid API key on the request. */
function validateApiKey(req, res, next) {
  const key = keyFromRequest(req);
  if (!key) {
    const site = siteClientFor(req);
    if (site) {
      if (!rateCheck(site, req, res)) return res.status(429).json({ error: 'Rate limit exceeded' });
      req.apiKey = site;
      req.apiKeyFeatures = site.features.slice();
      return next();
    }
    return res.status(401).json({
      error: 'API key required',
      message: 'Provide X-API-Key header or api_key query parameter',
      docs: '/api/docs'
    });
  }
  const found = findActiveKey(key);
  if (!found) {
    return res.status(403).json({ error: 'Invalid or inactive API key' });
  }
  if (!originAllowed(found, req)) {
    return res.status(403).json({ error: 'Origin not allowed for this API key' });
  }
  if (!rateCheck(found, req, res)) {
    return res.status(429).json({ error: 'Rate limit exceeded for this API key' });
  }
  pendingUsage.set(found.id, (pendingUsage.get(found.id) || 0) + 1);
  req.apiKey = found;
  req.apiKeyFeatures = normalizeFeatures(found.features || found.permissions || DEFAULT_FEATURES);
  next();
}

/**
 * Enforce that the requesting key includes at least one of the given feature
 * ids. Pass a single id or an array (any-of match) — useful when a route is
 * reachable both as a first-party UI feature (e.g. "search") and as a raw
 * headless API feature (e.g. "api_search"), since either grant should work.
 * Only enforced when an API key is actually present on the request, so
 * server-to-server/internal calls without a key are unaffected.
 */
function requireKeyFeature(featureIds) {
  const ids = Array.isArray(featureIds) ? featureIds : [featureIds];
  return (req, res, next) => {
    const key = keyFromRequest(req);
    if (!key && !(req.apiKey && req.apiKey.site)) return next();
    const features = req.apiKeyFeatures || resolveKeyFeatures(req).features || [];
    const ok = features.includes('all') || ids.some(id => features.includes(id));
    if (!ok) {
      return res.status(403).json({
        error: req.apiKey && req.apiKey.site ? 'This feature needs an API key' : 'Feature not allowed for this API key',
        feature: ids.length === 1 ? ids[0] : ids
      });
    }
    next();
  };
}

module.exports = {
  KEYS_PATH,
  PUBLIC_DEMO_KEY,
  loadKeys,
  saveKeys,
  storageStatus,
  isFirstParty,
  siteClientFor,
  hashKey,
  previewOf,
  newKeyMaterial,
  keyFromRequest,
  keyWasProvided,
  findActiveKey,
  resolveKeyFeatures,
  originAllowed,
  validateApiKey,
  requireKeyFeature
};
