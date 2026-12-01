/**
 * Routing helpers against a configurable OSRM server (OSRM_URL).
 * Default is the public OSRM demo server, which is for light testing only;
 * production should run its own OSRM with a Nigeria extract.
 */
const OSRM_URL = () => String(process.env.OSRM_URL || 'https://router.project-osrm.org').replace(/\/$/, '');
const TIMEOUT_MS = () => Number(process.env.OSRM_TIMEOUT_MS) || 8000;

async function osrm(path) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), TIMEOUT_MS());
  try {
    const resp = await fetch(OSRM_URL() + path, { signal: ctrl.signal, headers: { 'User-Agent': 'Mahp-Maps/1.1' } });
    if (!resp.ok) return null;
    return await resp.json();
  } catch (_) {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

const R = 6371008.8;
const rad = d => d * Math.PI / 180;
function haversineM(a, b) {
  const dLat = rad(b[1] - a[1]), dLon = rad(b[0] - a[0]);
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(rad(a[1])) * Math.cos(rad(b[1])) * Math.sin(dLon / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(h));
}

/** Distance from point p to a LineString (array of [lon,lat]); also where along the line it projects. */
function distanceToLine(p, line) {
  if (!Array.isArray(line) || line.length === 0) return null;
  if (line.length === 1) return { distanceM: Math.round(haversineM(p, line[0])), progress: 0, nearest: line[0], alongM: 0 };
  const kx = Math.cos(rad(p[1])) * 111320, ky = 110540;
  const segLens = [];
  for (let i = 0; i < line.length - 1; i++) segLens.push(haversineM(line[i], line[i + 1]));
  let best = { d: Infinity, along: 0, nearest: line[0] };
  let acc = 0;
  for (let i = 0; i < line.length - 1; i++) {
    const a = line[i], b = line[i + 1];
    const ax = (a[0] - p[0]) * kx, ay = (a[1] - p[1]) * ky, bx = (b[0] - p[0]) * kx, by = (b[1] - p[1]) * ky;
    const dx = bx - ax, dy = by - ay, L = dx * dx + dy * dy;
    const t = L ? Math.max(0, Math.min(1, -(ax * dx + ay * dy) / L)) : 0;
    const d = Math.hypot(ax + t * dx, ay + t * dy);
    if (d < best.d) best = { d, along: acc + t * segLens[i], nearest: [a[0] + t * (b[0] - a[0]), a[1] + t * (b[1] - a[1])] };
    acc += segLens[i];
  }
  return { distanceM: Math.round(best.d), progress: acc ? +(best.along / acc).toFixed(4) : 0, nearest: best.nearest.map(v => +v.toFixed(6)), alongM: Math.round(best.along) };
}

async function route(a, b) {
  const data = await osrm(`/route/v1/driving/${a[0]},${a[1]};${b[0]},${b[1]}?overview=full&geometries=geojson`);
  const r = data && data.routes && data.routes[0];
  if (!r || !r.geometry) return null;
  return { geometry: r.geometry, distance_km: Math.round(r.distance / 10) / 100, duration_min: Math.round(r.duration / 6) / 10 };
}

function unixSeconds(ts) {
  if (typeof ts === 'number') return ts > 1e11 ? Math.floor(ts / 1000) : Math.floor(ts);
  const ms = Date.parse(ts);
  return Number.isFinite(ms) ? Math.floor(ms / 1000) : null;
}

/** Snap a GPS trace to roads with OSRM map matching. Points: [{lat, lon, ts?, accuracy?}] (max 100). */
async function snap(points) {
  const coords = points.map(p => `${(+p.lon).toFixed(6)},${(+p.lat).toFixed(6)}`).join(';');
  const params = ['geometries=geojson', 'overview=full', 'gaps=split', 'tidy=true'];
  const ts = points.map(p => (p.ts != null ? unixSeconds(p.ts) : null));
  if (ts.every(t => t != null)) {
    for (let i = 1; i < ts.length; i++) if (ts[i] <= ts[i - 1]) ts[i] = ts[i - 1] + 1;
    params.push('timestamps=' + ts.join(';'));
  }
  params.push('radiuses=' + points.map(p => Math.min(100, Math.max(10, Number(p.accuracy) || 25))).join(';'));
  const data = await osrm(`/match/v1/driving/${coords}?${params.join('&')}`);
  if (!data || data.code !== 'Ok' || !Array.isArray(data.matchings) || !data.matchings.length) return null;
  const tps = data.tracepoints || [];
  return {
    confidence: +(data.matchings.reduce((s, m) => s + (m.confidence || 0), 0) / data.matchings.length).toFixed(3),
    geometry: data.matchings.length === 1 ? data.matchings[0].geometry : { type: 'MultiLineString', coordinates: data.matchings.map(m => m.geometry.coordinates) },
    distance_km: Math.round(data.matchings.reduce((s, m) => s + m.distance, 0) / 10) / 100,
    points: points.map((p, i) => {
      const tp = tps[i];
      if (!tp) return { lat: +p.lat, lon: +p.lon, snapped: false };
      return { lat: +p.lat, lon: +p.lon, snapped: true, snappedLat: tp.location[1], snappedLon: tp.location[0], distanceM: Math.round(haversineM([+p.lon, +p.lat], tp.location)), road: tp.name || null };
    })
  };
}

module.exports = { OSRM_URL, osrm, route, snap, distanceToLine, haversineM };
