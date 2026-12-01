const { spawn } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');

/** Starts the server on a random port with a temp keys file. Never touches data/api-keys.json. */
async function startServer(env = {}, opts = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cmap-'));
  const keysPath = opts.keysPath || path.join(dir, 'api-keys.json');
  if (opts.setup) opts.setup(dir);
  if (!opts.fresh) fs.writeFileSync(keysPath, JSON.stringify({ keys: [
    { id: 'legacy', key: 'mahp_live_legacy_plaintext_key_1', name: 'Legacy plaintext', active: true, tier: 'enterprise', features: ['all'], rateLimit: 1000, usage: 0, allowedOrigins: ['*'] },
    { id: 'limited', key: 'mahp_live_limited_key_2', name: 'Limited', active: true, tier: 'custom', features: ['map', 'api_style', 'route', 'api_route'], rateLimit: 3, usage: 0, allowedOrigins: ['https://sc.beuden.com.ng', '*.example.ng'] }
  ] }, null, 2));
  const port = 40000 + Math.floor(Math.random() * 20000);
  const child = spawn(process.execPath, ['src/server.js'], {
    cwd: path.join(__dirname, '..'),
    env: { ...process.env, PORT: String(port), API_KEYS_PATH: keysPath, DEV_PATH: 'secret-console-test', ADMIN_USER: 'admin', ADMIN_PASSWORD: 'test-admin-pass', OSRM_URL: 'http://127.0.0.1:9', ...env },
    stdio: ['ignore', 'pipe', 'pipe']
  });
  let out = '';
  child.stdout.on('data', d => { out += d; });
  child.stderr.on('data', d => { out += d; });
  const base = `http://127.0.0.1:${port}`;
  for (let i = 0; i < 50; i++) {
    try { const r = await fetch(base + '/health'); if (r.ok) break; } catch (_) {}
    await new Promise(r => setTimeout(r, 100));
  }
  return { base, keysPath, dir, stop: () => child.kill(), logs: () => out };
}

const basic = (u, p) => 'Basic ' + Buffer.from(`${u}:${p}`).toString('base64');
module.exports = { startServer, basic };
