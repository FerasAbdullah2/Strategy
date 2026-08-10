'use strict';

/**
 * HTTP server (node:http, zero dependencies).
 *
 *   - serves the SPA from /public
 *   - exposes the JSON API under /api
 *   - manages the session cookie
 *   - global error handling (never leaks stack traces to the client)
 *   - boots the DB, seeds dev data and starts the background workers
 */

const http = require('http');
const fs = require('fs');
const path = require('path');
const { URL } = require('url');

const config = require('./config');
const db = require('./db/db');
const seed = require('./db/seed');
const auth = require('./services/authService');
const email = require('./services/emailService');
const reminder = require('./services/reminderJob');
const api = require('./routes/api');
const httpLib = require('./lib/http');

const PUBLIC_DIR = path.join(__dirname, '..', 'public');
const MIME = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8', '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml', '.png': 'image/png', '.ico': 'image/x-icon',
};

function boot() {
  db.init();
  const res = seed.seed();
  // eslint-disable-next-line no-console
  console.log(res.skipped ? '[boot] database already seeded' : '[boot] seeded development data');
  email.startWorker();
  reminder.start();
}

const server = http.createServer(async (req, res) => {
  try {
    const url = new URL(req.url, config.server.applicationUrl);
    const pathname = decodeURIComponent(url.pathname);

    if (pathname.startsWith('/api/')) return await handleApi(req, res, url, pathname);
    return serveStatic(res, pathname);
  } catch (err) {
    // eslint-disable-next-line no-console
    console.error('[server] unhandled:', err);
    httpLib.json(res, 500, { error: 'خطأ داخلي في الخادم' });
  }
});

async function handleApi(req, res, url, pathname) {
  const cookies = httpLib.parseCookies(req);
  const token = cookies[config.auth.sessionCookie] || null;
  const user = auth.userFromToken(token);

  let body = {};
  if (['POST', 'PUT', 'PATCH', 'DELETE'].includes(req.method)) {
    try { body = await httpLib.readBody(req); }
    catch (e) { return httpLib.json(res, 400, { error: e.message }); }
  }

  const query = Object.fromEntries(url.searchParams.entries());
  const ctx = {
    method: req.method, pathname, query, body, user, token,
    ip: httpLib.clientIp(req),
    setSession(t) { setSessionCookie(res, t); },
    clearSession() { clearSessionCookie(res); },
  };

  try {
    const { handled, result } = await api.dispatch(ctx);
    if (!handled) return httpLib.json(res, 404, { error: 'المسار غير موجود' });
    return httpLib.json(res, 200, result === undefined ? { ok: true } : result);
  } catch (err) {
    if (err instanceof httpLib.HttpError) {
      return httpLib.json(res, err.status, { error: err.message, code: err.code });
    }
    // eslint-disable-next-line no-console
    console.error('[api] error:', err);
    return httpLib.json(res, 500, { error: 'حدث خطأ غير متوقع' });
  }
}

function setSessionCookie(res, token) {
  const maxAge = config.auth.sessionTtlHours * 3600;
  res.setHeader('Set-Cookie', `${config.auth.sessionCookie}=${token}; HttpOnly; SameSite=Lax; Path=/; Max-Age=${maxAge}`);
}
function clearSessionCookie(res) {
  res.setHeader('Set-Cookie', `${config.auth.sessionCookie}=; HttpOnly; SameSite=Lax; Path=/; Max-Age=0`);
}

function serveStatic(res, pathname) {
  let rel = pathname === '/' ? '/index.html' : pathname;
  let filePath = path.normalize(path.join(PUBLIC_DIR, rel));
  // Prevent path traversal.
  if (!filePath.startsWith(PUBLIC_DIR)) { res.writeHead(403); return res.end('Forbidden'); }
  if (!fs.existsSync(filePath) || fs.statSync(filePath).isDirectory()) {
    // SPA fallback to index.html for client-side routing.
    filePath = path.join(PUBLIC_DIR, 'index.html');
  }
  const ext = path.extname(filePath).toLowerCase();
  fs.readFile(filePath, (err, data) => {
    if (err) { res.writeHead(404); return res.end('Not found'); }
    res.writeHead(200, { 'Content-Type': MIME[ext] || 'application/octet-stream' });
    res.end(data);
  });
}

if (require.main === module) {
  boot();
  server.listen(config.server.port, config.server.host, () => {
    // eslint-disable-next-line no-console
    console.log(`\n  Annual Planning Hub (MVP) — ${config.environment}`);
    console.log(`  AUTH_MODE=${config.auth.mode}  EMAIL_MODE=${config.email.mode}`);
    console.log(`  Listening on http://localhost:${config.server.port}\n`);
  });
}

module.exports = { server, boot };
