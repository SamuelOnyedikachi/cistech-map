const test = require('node:test');
const assert = require('node:assert');
const http = require('http');
const { startServer } = require('./helpers');
const { distanceToLine } = require('../src/lib/routing');

const KEY = { 'X-API-Key': 'mahp_live_legacy_plaintext_key_1', 'Content-Type': 'application/json' };
const line = [[3.3792, 6.5244], [3.6476, 6.8322], [3.947, 7.3775]];

// A tiny fake OSRM so tests do not depend on the public demo server.
let fake, fakeUrl, seen = [];
test.before(async () => {
  fake = http.createServer((req, res) => {
    seen.push(req.url);
    res.setHeader('content-type', 'application/json');
    if (req.url.startsWith('/match/')) {
      const coords = req.url.split('/match/v1/driving/')[1].split('?')[0].split(';').map(c => c.split(',').map(Number));
      return res.end(JSON.stringify({ code: 'Ok', matchings: [{ confidence: 0.9, distance: 1234, geometry: { type: 'LineString', coordinates: coords.map(c => [c[0] + 0.0001, c[1]]) } }],
        tracepoints: coords.map(c => ({ location: [c[0] + 0.0001, c[1]], name: 'Lagos-Ibadan Expressway' })) }));
    }
    if (req.url.startsWith('/route/')) return res.end(JSON.stringify({ code: 'Ok', routes: [{ distance: 120000, duration: 7200, geometry: { type: 'LineString', coordinates: line } }] }));
    res.statusCode = 404; res.end('{}');
  });
  await new Promise(r => fake.listen(0, '127.0.0.1', r));
  fakeUrl = `http://127.0.0.1:${fake.address().port}`;
});
test.after(() => fake.close());

test('distanceToLine geometry', () => {
  assert.ok(distanceToLine([3.6476, 6.8322], line).distanceM < 2);
  const off = distanceToLine([3.75, 6.8322], line);
  assert.ok(off.distanceM > 5000 && off.distanceM < 20000);
  assert.ok(distanceToLine([3.947, 7.3775], line).progress > 0.99);
});

test('snap and deviation against a configurable OSRM_URL', async () => {
  const s = await startServer({ OSRM_URL: fakeUrl });
  try {
    const snap = await (await fetch(s.base + '/api/snap', { method: 'POST', headers: KEY, body: JSON.stringify({ points: [{ lat: 6.6, lon: 3.45, ts: 1764576000 }, { lat: 6.7, lon: 3.55, ts: 1764576060 }] }) })).json();
    assert.strictEqual(snap.snapped, true);
    assert.strictEqual(snap.points[0].road, 'Lagos-Ibadan Expressway');
    assert.ok(seen.some(u => u.startsWith('/match/') && u.includes('timestamps=1764576000;1764576060')));

    const dev = await (await fetch(s.base + '/api/deviation', { method: 'POST', headers: KEY, body: JSON.stringify({ route: { from: { lat: 6.5244, lon: 3.3792 }, to: { lat: 7.3775, lon: 3.947 } }, points: [{ lat: 6.8322, lon: 3.6476 }, { lat: 6.8322, lon: 3.75 }], bufferM: 1000 }) })).json();
    assert.strictEqual(dev.routeSource, 'osrm');
    assert.strictEqual(dev.points[0].offRoute, false);
    assert.strictEqual(dev.offRoute, true);

    const r = await (await fetch(s.base + '/api/route?from_lat=6.5244&from_lon=3.3792&to_lat=7.3775&to_lon=3.947', { headers: KEY })).json();
    assert.strictEqual(r.distance_km, 120);
    assert.strictEqual(r.properties.note, 'OSRM driving route');
  } finally { s.stop(); }
});

test('graceful fallbacks when OSRM is down', async () => {
  const s = await startServer({ OSRM_URL: 'http://127.0.0.1:9' });
  try {
    const snap = await (await fetch(s.base + '/api/snap', { method: 'POST', headers: KEY, body: JSON.stringify({ points: [{ lat: 6.6, lon: 3.45 }, { lat: 6.7, lon: 3.55 }] }) })).json();
    assert.strictEqual(snap.snapped, false);
    const dev = await (await fetch(s.base + '/api/deviation', { method: 'POST', headers: KEY, body: JSON.stringify({ route: line, point: { lat: 6.8322, lon: 3.75 } }) })).json();
    assert.strictEqual(dev.routeSource, 'given'); assert.strictEqual(dev.offRoute, true);
    const r = await (await fetch(s.base + '/api/route?from_lat=6.5&from_lon=3.3&to_lat=7.3&to_lon=3.9', { headers: KEY })).json();
    assert.strictEqual(r.properties.note, 'Straight-line fallback');
    const bad = await fetch(s.base + '/api/snap', { method: 'POST', headers: KEY, body: JSON.stringify({ points: [{ lat: 'x' }] }) });
    assert.strictEqual(bad.status, 400);
    const nokey = await fetch(s.base + '/api/deviation', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' });
    assert.strictEqual(nokey.status, 401);
  } finally { s.stop(); }
});
