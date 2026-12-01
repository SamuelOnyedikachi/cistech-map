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
  // Fresh install: only the public demo key, free tier. Real keys are created in the dev console.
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

function loadKeys() {
  try {
    if (!fs.existsSync(KEYS_PATH)) {
      const fresh = bootstrapFile();
      fs.mkdirSync(path.dirname(KEYS_PATH), { recursive: true });
      fs.writeFileSync(KEYS_PATH, JSON.stringify(fresh, null, 2));
      console.log('[keys] created ' + KEYS_PATH + ' with the public demo key only');
    }
    const st = fs.statSync(KEYS_PATH);
    if (cache && st.mtimeMs === cacheMtime) return cache;
    const data = JSON.parse(fs.readFileSync(KEYS_PATH, 'utf8'));
    if (!Array.isArray(data.keys)) data.keys = [];
    if (migrate(data)) {
      fs.writeFileSync(KEYS_PATH, JSON.stringify(data, null, 2));
      console.log('[keys] migrated plaintext API keys to hashes in ' + KEYS_PATH);
    }
    cache = data;
    cacheMtime = fs.statSync(KEYS_PATH).mtimeMs;
    return data;
  } catch (e) {
    console.error('[keys] could not load keys file:', e.message);
    return { keys: [] };
  }
}

function saveKeys(data) {
  migrate(data);
  fs.writeFileSync(KEYS_PATH, JSON.stringify(data, null, 2));
  cache = data;
  try { cacheMtime = fs.statSync(KEYS_PATH).mtimeMs; } catch (_) {}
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

/** Resolve the requesting key + its normalized feature list, without side effects. */
function resolveKeyFeatures(req) {
  const key = keyFromRequest(req);
  if (!key) return { key: null, features: null, valid: false, tier: null };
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
    if (!key) return next();
    const features = req.apiKeyFeatures || resolveKeyFeatures(req).features || [];
    const ok = features.includes('all') || ids.some(id => features.includes(id));
    if (!ok) {
      return res.status(403).json({
        error: 'Feature not allowed for this API key',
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
