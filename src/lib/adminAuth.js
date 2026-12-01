const crypto = require('crypto');

/**
 * Admin protection for the dev console, /monitor and submission review.
 * HTTP Basic (browser prompt, works with the existing pages unchanged) or
 * "Authorization: Bearer <ADMIN_TOKEN>" for scripts.
 *
 * Env:
 *   ADMIN_USER           default "admin"
 *   ADMIN_PASSWORD       required; without it admin routes return 503
 *   ADMIN_TOKEN          optional bearer token
 *   ADMIN_AUTH_DISABLED  "true" only for local development
 */
const failures = new Map(); // ip -> { n, until }
const MAX_FAILS = 10;
const LOCK_MS = 15 * 60 * 1000;

function safeEqual(a, b) {
  const ha = crypto.createHash('sha256').update(String(a)).digest();
  const hb = crypto.createHash('sha256').update(String(b)).digest();
  return crypto.timingSafeEqual(ha, hb);
}

function clientIp(req) {
  return req.ip || (req.socket && req.socket.remoteAddress) || 'unknown';
}

function isAdmin(req) {
  const h = req.headers.authorization || '';
  const user = process.env.ADMIN_USER || 'admin';
  const pass = process.env.ADMIN_PASSWORD || '';
  const token = process.env.ADMIN_TOKEN || '';
  if (h.startsWith('Bearer ') && token) return safeEqual(h.slice(7).trim(), token);
  if (h.startsWith('Basic ') && pass) {
    const decoded = Buffer.from(h.slice(6), 'base64').toString('utf8');
    const i = decoded.indexOf(':');
    if (i < 0) return false;
    return safeEqual(decoded.slice(0, i), user) & safeEqual(decoded.slice(i + 1), pass) ? true : false;
  }
  return false;
}

function requireAdmin(req, res, next) {
  if (process.env.ADMIN_AUTH_DISABLED === 'true') return next();
  if (!process.env.ADMIN_PASSWORD && !process.env.ADMIN_TOKEN) {
    return res.status(503).json({ error: 'Admin area disabled', message: 'Set ADMIN_PASSWORD (and optionally ADMIN_USER / ADMIN_TOKEN) to enable it.' });
  }
  const ip = clientIp(req);
  const f = failures.get(ip);
  if (f && f.until > Date.now() && f.n >= MAX_FAILS) {
    res.setHeader('Retry-After', Math.ceil((f.until - Date.now()) / 1000));
    return res.status(429).json({ error: 'Too many failed logins. Try again later.' });
  }
  if (isAdmin(req)) { failures.delete(ip); return next(); }
  if (req.headers.authorization) {
    const cur = f && f.until > Date.now() ? f : { n: 0, until: Date.now() + LOCK_MS };
    cur.n += 1; failures.set(ip, cur);
  }
  res.setHeader('WWW-Authenticate', 'Basic realm="CISTECH Map admin", charset="UTF-8"');
  res.setHeader('Cache-Control', 'no-store');
  return res.status(401).json({ error: 'Admin authentication required' });
}

module.exports = { requireAdmin, isAdmin };
