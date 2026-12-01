const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const { startServer, basic } = require('./helpers');

let s;
test.before(async () => { s = await startServer(); });
test.after(() => s.stop());

test('plaintext keys are migrated to hashes and still work', async () => {
  const file = JSON.parse(fs.readFileSync(s.keysPath, 'utf8'));
  assert.ok(file.keys.every(k => !k.key && /^[0-9a-f]{64}$/.test(k.keyHash)), 'no plaintext left on disk');
  const r = await fetch(s.base + '/api/maplibre-style', { headers: { 'X-API-Key': 'mahp_live_legacy_plaintext_key_1' } });
  assert.strictEqual(r.status, 200);
  const bad = await fetch(s.base + '/api/maplibre-style', { headers: { 'X-API-Key': 'mahp_live_wrong' } });
  assert.strictEqual(bad.status, 403);
});

test('dev console, monitor and submission review require admin login', async () => {
  for (const p of ['/secret-console-test/', '/secret-console-test/api/keys', '/monitor', '/monitor/api/stats', '/submissions', '/api/submissions', '/dev.html', '/monitor.html']) {
    const r = await fetch(s.base + p);
    assert.strictEqual(r.status, 401, p);
  }
  const wrong = await fetch(s.base + '/monitor/api/stats', { headers: { Authorization: basic('admin', 'nope') } });
  assert.strictEqual(wrong.status, 401);
  const ok = await fetch(s.base + '/secret-console-test/api/keys', { headers: { Authorization: basic('admin', 'test-admin-pass') } });
  assert.strictEqual(ok.status, 200);
  const body = await ok.json();
  assert.ok(body.keys.every(k => !k.key && !k.keyHash && k.keyPreview), 'list never exposes secrets or hashes');
  const sub = await fetch(s.base + '/api/submissions', { headers: { Authorization: basic('admin', 'test-admin-pass') } });
  assert.strictEqual(sub.status, 200);
});

test('created and rotated keys are shown once, then work', async () => {
  const auth = { Authorization: basic('admin', 'test-admin-pass'), 'Content-Type': 'application/json' };
  const c = await (await fetch(s.base + '/secret-console-test/api/keys', { method: 'POST', headers: auth, body: JSON.stringify({ name: 'Safe Corridor', tier: 'pro' }) })).json();
  assert.match(c.key.key, /^mahp_live_[0-9a-f]{36}$/);
  assert.strictEqual((await fetch(s.base + '/api/route?from_lat=6.5&from_lon=3.3&to_lat=7.3&to_lon=3.9', { headers: { 'X-API-Key': c.key.key } })).status, 200);
  const one = await (await fetch(s.base + '/secret-console-test/api/keys/' + c.key.id, { headers: auth })).json();
  assert.strictEqual(one.key.key, null);
  const rot = await (await fetch(s.base + '/secret-console-test/api/keys/' + c.key.id + '/rotate', { method: 'POST', headers: auth })).json();
  assert.notStrictEqual(rot.key.key, c.key.key);
  assert.strictEqual((await fetch(s.base + '/api/maplibre-style', { headers: { 'X-API-Key': c.key.key } })).status, 403);
  assert.strictEqual((await fetch(s.base + '/api/maplibre-style', { headers: { 'X-API-Key': rot.key.key } })).status, 200);
});

test('allowedOrigins is enforced for browser requests', async () => {
  const k = 'mahp_live_limited_key_2';
  const h = o => ({ 'X-API-Key': k, ...(o ? { Origin: o } : {}) });
  assert.strictEqual((await fetch(s.base + '/api/maplibre-style', { headers: h('https://evil.example.com') })).status, 403);
  assert.strictEqual((await fetch(s.base + '/api/maplibre-style', { headers: h('https://sc.beuden.com.ng') })).status, 200);
  assert.strictEqual((await fetch(s.base + '/api/maplibre-style', { headers: h('https://maps.example.ng') })).status, 200);
});

test('rateLimit is enforced per key and client', async () => {
  const k = 'mahp_live_limited_key_2';
  let last;
  for (let i = 0; i < 4; i++) last = await fetch(s.base + '/api/maplibre-style?api_key=' + k);
  assert.strictEqual(last.status, 429);
  assert.ok(last.headers.get('retry-after'));
});

test('admin area is disabled when no admin password is configured', async () => {
  const s2 = await startServer({ ADMIN_PASSWORD: '', ADMIN_TOKEN: '' });
  try { assert.strictEqual((await fetch(s2.base + '/monitor')).status, 503); } finally { s2.stop(); }
});

test('the secret dev path is not printed at startup', () => {
  assert.ok(!s.logs().includes('secret-console-test'));
});
