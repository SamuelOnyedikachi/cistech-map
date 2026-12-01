const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const { startServer, basic } = require('./helpers');

const admin = { Authorization: basic('admin', 'test-admin-pass'), 'Content-Type': 'application/json' };
const same = { 'Sec-Fetch-Site': 'same-origin' };

test('home page API calls work without a key from the map\'s own pages', async (t) => {
  const s = await startServer({ SITE_RATE_LIMIT: '1000' });
  t.after(() => s.stop());
  for (const p of ['/api/maplibre-style', '/api/style', '/api/search?q=umuahia', '/api/places-geojson', '/api/landmarks/categories']) {
    assert.strictEqual((await fetch(s.base + p, { headers: same })).status, 200, 'same-origin ' + p);
  }
  // Older browsers without Sec-Fetch-Site: a same-host Referer/Origin counts too
  const host = new URL(s.base).host;
  assert.strictEqual((await fetch(s.base + '/api/maplibre-style', { headers: { Referer: `http://${host}/` } })).status, 200);
  const cfg = await (await fetch(s.base + '/api/config', { headers: same })).json();
  assert.strictEqual(cfg.apiKey.id, 'site');
  assert.strictEqual(cfg.tier, 'free');
  assert.ok(Array.isArray(cfg.enabledFeatures) && cfg.enabledFeatures.includes('map') && !cfg.enabledFeatures.includes('measure'));
  // The home page itself loads with no key and no hardcoded demo key in the frontend
  const home = await fetch(s.base + '/');
  assert.strictEqual(home.status, 200);
  const featuresJs = await (await fetch(s.base + '/js/core/features.js')).text();
  assert.ok(!/mahp_live_/.test(featuresJs), 'frontend has no hardcoded key');
});

test('keyless calls from elsewhere, empty or wrong keys and premium features stay gated', async (t) => {
  const s = await startServer();
  t.after(() => s.stop());
  assert.strictEqual((await fetch(s.base + '/api/maplibre-style')).status, 401, 'server-to-server without key');
  assert.strictEqual((await fetch(s.base + '/api/maplibre-style', { headers: { 'Sec-Fetch-Site': 'cross-site', Origin: 'https://other.example' } })).status, 401, 'other website');
  assert.strictEqual((await fetch(s.base + '/api/maplibre-style', { headers: { Origin: 'https://other.example' } })).status, 401, 'foreign Origin');
  assert.strictEqual((await fetch(s.base + '/api/maplibre-style?api_key=wrong', { headers: same })).status, 403, 'wrong key is not downgraded to site');
  assert.strictEqual((await fetch(s.base + '/api/config?api_key=', { headers: same })).status, 403, 'explicit empty key rejected');
  const dist = await fetch(s.base + '/api/distance?lat1=5.5&lon1=7.4&lat2=5.6&lon2=7.5', { headers: same });
  assert.strictEqual(dist.status, 403, 'premium feature needs a key');
  assert.match((await dist.json()).error, /needs an API key/);
  assert.strictEqual((await fetch(s.base + '/api/share-screen', { method: 'POST', headers: { ...same, 'Content-Type': 'application/json' }, body: '{}' })).status, 403);
  // Keyed third-party calls keep working
  assert.strictEqual((await fetch(s.base + '/api/maplibre-style', { headers: { 'X-API-Key': 'mahp_live_legacy_plaintext_key_1' } })).status, 200);
  assert.strictEqual((await fetch(s.base + '/api/distance?lat1=5.5&lon1=7.4&lat2=5.6&lon2=7.5', { headers: { 'X-API-Key': 'mahp_live_legacy_plaintext_key_1' } })).status, 200);
});

test('site client has its own per-IP rate limit, tier is configurable, and it can be switched off', async (t) => {
  const s = await startServer({ SITE_RATE_LIMIT: '3', SITE_TIER: 'pro' });
  t.after(() => s.stop());
  assert.strictEqual((await fetch(s.base + '/api/distance?lat1=5.5&lon1=7.4&lat2=5.6&lon2=7.5', { headers: same })).status, 200, 'pro site tier allows measure');
  await fetch(s.base + '/api/style', { headers: same });
  await fetch(s.base + '/api/style', { headers: same });
  assert.strictEqual((await fetch(s.base + '/api/style', { headers: same })).status, 429);
  const off = await startServer({ SITE_CLIENT_ENABLED: 'false' });
  t.after(() => off.stop());
  assert.strictEqual((await fetch(off.base + '/api/maplibre-style', { headers: same })).status, 401);
});

test('fresh install: keys file is created, listed, and new keys can be created', async (t) => {
  const s = await startServer({}, { fresh: true });
  t.after(() => s.stop());
  assert.ok(fs.existsSync(s.keysPath), 'keys file bootstrapped');
  const list = await (await fetch(s.base + '/secret-console-test/api/keys', { headers: admin })).json();
  assert.strictEqual(list.keys.length, 1);
  assert.strictEqual(list.storage.persisted, true);
  const c = await (await fetch(s.base + '/secret-console-test/api/keys', { method: 'POST', headers: admin, body: JSON.stringify({ name: 'Fresh', tier: 'free' }) })).json();
  assert.ok(c.success && !c.warning);
  assert.strictEqual((await fetch(s.base + '/api/maplibre-style', { headers: { 'X-API-Key': c.key.key } })).status, 200);
  const again = await (await fetch(s.base + '/secret-console-test/api/keys', { headers: admin })).json();
  assert.strictEqual(again.keys.length, 2);
  assert.ok(!fs.readFileSync(s.keysPath, 'utf8').includes(c.key.key), 'only the hash is stored');
});

test('DEMO_KEY_ENABLED=false starts with no keys; home map still works', async (t) => {
  const s = await startServer({ DEMO_KEY_ENABLED: 'false' }, { fresh: true });
  t.after(() => s.stop());
  const list = await (await fetch(s.base + '/secret-console-test/api/keys', { headers: admin })).json();
  assert.strictEqual(list.keys.length, 0);
  assert.strictEqual((await fetch(s.base + '/api/maplibre-style', { headers: same })).status, 200);
});

test('unwritable data volume: keys are kept in memory, console says why, creating a key still works', { skip: process.getuid && process.getuid() === 0 ? 'root can write anywhere' : false }, async (t) => {
  const ro = fs.mkdtempSync(path.join(require('os').tmpdir(), 'cmap-ro-'));
  fs.chmodSync(ro, 0o555);
  const r = await startServer({}, { fresh: true, keysPath: path.join(ro, 'api-keys.json') });
  t.after(() => { r.stop(); fs.chmodSync(ro, 0o755); });
  assert.strictEqual((await fetch(r.base + '/api/maplibre-style', { headers: same })).status, 200);
  const list = await (await fetch(r.base + '/secret-console-test/api/keys', { headers: admin })).json();
  assert.strictEqual(list.keys.length, 1, 'bootstrap key still available in memory');
  assert.strictEqual(list.storage.persisted, false);
  assert.match(list.storage.error, /EACCES|EPERM|EROFS/);
  const c = await (await fetch(r.base + '/secret-console-test/api/keys', { method: 'POST', headers: admin, body: JSON.stringify({ name: 'Mem', tier: 'free' }) })).json();
  assert.ok(c.success);
  assert.match(c.warning, /memory only/);
  assert.strictEqual((await fetch(r.base + '/api/maplibre-style', { headers: { 'X-API-Key': c.key.key } })).status, 200);
  assert.match(r.logs(), /could not write/);
});
