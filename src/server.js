const http = require('http');
const express = require('express');
const cors = require('cors');
const helmet = require('helmet');
const morgan = require('morgan');
const path = require('path');
const fs = require('fs');
const bodyParser = require('body-parser');

const appConfig = require('../config/app.json');
const mapStyle = require('../data/map-style.json');

const apiRoutes = require('./routes/api');
const devRoutes = require('./routes/dev');
const monitorRoutes = require('./routes/monitor');
const { attachWebSocketServer } = require('./lib/wsServer');

const { requireAdmin } = require('./lib/adminAuth');
const { loadKeys, storageStatus } = require('./lib/apiKeys');

const app = express();
const server = http.createServer(app);
const PORT = process.env.PORT || appConfig.port;

// Secret dev-console path comes from the environment; config/app.json only holds a placeholder.
const DEV_PATH = String(process.env.DEV_PATH || appConfig.devPath || 'dev').replace(/^\/+|\/+$/g, '');
appConfig.devPath = DEV_PATH;
if (!process.env.DEV_PATH) console.warn('[security] DEV_PATH not set; using the path from config/app.json. Set DEV_PATH in the environment.');
if (!process.env.ADMIN_PASSWORD && !process.env.ADMIN_TOKEN && process.env.ADMIN_AUTH_DISABLED !== 'true') {
  console.warn('[security] ADMIN_PASSWORD not set: dev console, /monitor and submission review are disabled.');
}
// Behind Coolify/Traefik or Cloudflare Tunnel: trust the first proxy so rate limits see real client IPs.
app.set('trust proxy', process.env.TRUST_PROXY != null ? (isNaN(+process.env.TRUST_PROXY) ? process.env.TRUST_PROXY : +process.env.TRUST_PROXY) : 1);

// Middleware
app.use(helmet({
  contentSecurityPolicy: false, // Allow MapLibre and CDN scripts
  crossOriginEmbedderPolicy: false
}));
// Public API: CORS open, but each key's allowedOrigins is enforced in validateApiKey.
// Admin areas get no CORS headers.
const apiCors = cors();
// Access log without secrets: hides the dev-console path and API keys passed in query strings.
morgan.token('safe-url', (req) => String(req.originalUrl || req.url)
  .split('/' + DEV_PATH).join('/<dev>')
  .replace(/([?&](?:api_key|key)=)[^&]*/gi, '$1***'));
app.use(morgan(':method :safe-url :status :response-time ms - :res[content-length]'));
app.use(bodyParser.json());
app.use(bodyParser.urlencoded({ extended: true }));

// Admin pages are also reachable as static files; protect them too.
app.use(['/dev.html', '/monitor.html', '/submissions.html'], requireAdmin);
// The dev console only works under its own path (its API calls are relative to it).
app.get('/dev.html', (req, res) => res.redirect(302, '/' + DEV_PATH + '/'));

// Serve static files
app.use(express.static(path.join(__dirname, '../public')));

// Make config available
app.locals.appConfig = appConfig;
app.locals.mapStyle = mapStyle;

// Helper to reload config (for live style updates)
app.locals.reloadStyle = () => {
  try {
    delete require.cache[require.resolve('../data/map-style.json')];
    app.locals.mapStyle = require('../data/map-style.json');
    return true;
  } catch (e) {
    return false;
  }
};

app.locals.reloadKeys = () => loadKeys();
loadKeys(); // migrates any plaintext keys to hashes at startup
{
  const st = storageStatus();
  console.log('[keys] ' + loadKeys().keys.length + ' key(s) from ' + st.path + (st.persisted ? '' : ' (NOT WRITABLE: ' + st.error + ')'));
  console.log('[site] home page API access without a key: ' + (process.env.SITE_CLIENT_ENABLED === 'false' ? 'off' : 'on, tier ' + (process.env.SITE_TIER || 'free')));
}

// Routes
// Lightweight request tracking for monitor
app.use((req, res, next) => {
  const start = Date.now();
  try { monitorRoutes.trackRequest && monitorRoutes.trackRequest(req); } catch (_) {}
  const origEnd = res.end;
  res.end = function (...args) {
    try {
      const ms = Date.now() - start;
      monitorRoutes.recordResponseTime && monitorRoutes.recordResponseTime(ms);
      const len = parseInt(res.getHeader('content-length') || '0', 10) || 0;
      const ip = (req.headers['x-forwarded-for'] || '').split(',')[0].trim() || req.socket.remoteAddress;
      monitorRoutes.recordBytes && monitorRoutes.recordBytes(ip, len);
    } catch (_) {}
    return origEnd.apply(this, args);
  };
  next();
});

app.use('/api', apiCors, apiRoutes);
app.use(`/${DEV_PATH}`, requireAdmin, devRoutes);
app.use('/monitor', requireAdmin, monitorRoutes);

// Main map page
app.get('/', (req, res) => {
  res.sendFile(path.join(__dirname, '../public/index.html'));
});

// View map alias
app.get('/view-map', (req, res) => {
  res.sendFile(path.join(__dirname, '../public/index.html'));
});

const {
  resolveKeyFeatures,
  keyWasProvided
} = require('./lib/apiKeys');

// Embed endpoint — serves the SAME app as the main map (index.html + map.js),
// not a separate hand-built widget. This is what makes an enterprise key
// show the full toolbar/UI in the iframe, exactly like the standalone app —
// map.js already reads enabledFeatures and shows/hides everything from
// there, so a free/pro key naturally gets a reduced UI here too, with no
// second copy of the feature logic to maintain or drift out of sync.
app.get('/embed', (req, res) => {
  const { key, features, valid } = resolveKeyFeatures(req);
  // Explicit but invalid/empty key → hard reject (never free-tier fallback)
  if (keyWasProvided(req) && !valid) {
    return res.status(403).send('Invalid or inactive API key.');
  }
  if (key && valid && !(features.includes('share_embed') || features.includes('embed'))) {
    return res.status(403).send('This API key is not authorized to embed this map.');
  }
  res.removeHeader('X-Frame-Options');
  res.setHeader('Content-Security-Policy', "frame-ancestors *");
  res.sendFile(path.join(__dirname, '../public/index.html'));
});

// Admin submissions review page
app.get('/submissions', requireAdmin, (req, res) => {
  res.sendFile(path.join(__dirname, '../public/submissions.html'));
});

// Health
app.get('/health', (req, res) => {
  res.json({ status: 'ok', service: 'Mahp', version: '1.0.0' });
});

// 404
app.use((req, res) => {
  res.status(404).json({ error: 'Not found' });
});

// WebSocket for share-screen realtime (/ws/share-screen)
attachWebSocketServer(server, () => app.locals.appConfig);

server.listen(PORT, () => {
  console.log(`\n🗺️  Mahp Map Service running`);
  console.log(`   Local:    http://localhost:${PORT}`);
  console.log(`   Map:      http://localhost:${PORT}/`);
  console.log(`   Dev:      http://localhost:${PORT}/<DEV_PATH>  (admin login)`);
  console.log(`   Monitor:  http://localhost:${PORT}/monitor  (admin login)`);
  console.log(`   Embed:    http://localhost:${PORT}/embed`);
  console.log(`   WS:       ws://localhost:${PORT}/ws/share-screen`);
  console.log(`\n   Cloudflare Tunnel target: map.collab.name.ng → localhost:${PORT}\n`);
});
