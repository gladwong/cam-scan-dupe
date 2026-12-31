'use strict';
const crypto = require('crypto');
const fs = require('fs');
const { spawn } = require('child_process');
const http = require('http');
const https = require('https');
const os = require('os');
const path = require('path');
const { loadCert } = require('./lib/cert');
const { buildPdf } = require('./public/pdf');
const { Store, HttpError } = require('./lib/store');

const PUBLIC = path.join(__dirname, 'public');
const STATIC = {
  '/': ['index.html', 'text/html; charset=utf-8'],
  '/app.js': ['app.js', 'text/javascript; charset=utf-8'],
  '/local.js': ['local.js', 'text/javascript; charset=utf-8'],
  '/pdf.js': ['pdf.js', 'text/javascript; charset=utf-8'],
  '/cv.js': ['cv.js', 'text/javascript; charset=utf-8'],
  '/worker.js': ['worker.js', 'text/javascript; charset=utf-8'],
  '/style.css': ['style.css', 'text/css; charset=utf-8'],
  '/icon.png': ['icon.png', 'image/png'],
  '/manifest.webmanifest': ['manifest.webmanifest', 'application/manifest+json'],
};
for (const f of fs.readdirSync(path.join(PUBLIC, 'fonts')).filter((n) => n.endsWith('.woff2'))) STATIC[`/fonts/${f}`] = [`fonts/${f}`, 'font/woff2'];
const MAX_IMAGE = 30 * 1024 * 1024;
const MAX_JSON = 64 * 1024;

function lanAddresses() {
  const virtual = /^(veth|docker|br-|vmnet|vboxnet|utun|tun|tap|vethernet|virtualbox)/i;
  return Object.entries(os.networkInterfaces())
    .filter(([name]) => !virtual.test(name))
    .flatMap(([, addrs]) => addrs)
    .filter((a) => (a.family === 'IPv4' || a.family === 4) && !a.internal && !a.address.startsWith('169.254.'))
    .map((a) => a.address)
    .sort((a, b) => b.startsWith('192.168.') - a.startsWith('192.168.'));
}

function loadConfig(dir) {
  const file = path.join(dir, 'config.json');
  let config;
  try { config = JSON.parse(fs.readFileSync(file, 'utf8')); } catch (e) { if (e.code !== 'ENOENT') throw e; }
  if (!config) {
    config = { pin: String(crypto.randomInt(1e6)).padStart(6, '0'), secret: crypto.randomBytes(32).toString('hex') };
    fs.writeFileSync(file, JSON.stringify(config, null, 1), { mode: 0o600 });
  }
  return config;
}

function readBody(req, limit) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on('data', (c) => {
      size += c.length;
      if (size > limit) { reject(new HttpError(413, 'File is too large')); chunks.length = 0; } else chunks.push(c);
    });
    req.on('end', () => resolve(Buffer.concat(chunks)));
    req.on('error', reject);
  });
}

async function readJson(req) {
  let value;
  try { value = JSON.parse((await readBody(req, MAX_JSON)).toString()); } catch (e) {
    throw e instanceof HttpError ? e : new HttpError(400, 'Invalid JSON');
  }
  if (!value || typeof value !== 'object') throw new HttpError(400, 'Invalid JSON');
  return value;
}

function createHandler({ store, pin, secret, secure }) {
  // Changing the PIN signs every device out.
  const token = crypto.createHmac('sha256', secret).update(`session:${pin}`).digest('hex');
  const same = (a, b) => {
    const h = (s) => crypto.createHash('sha256').update(String(s)).digest();
    return crypto.timingSafeEqual(h(a), h(b));
  };
  const signedIn = (req) => {
    const m = /(?:^|;\s*)scan_session=([a-f0-9]+)/.exec(req.headers.cookie || '');
    return !!m && same(m[1], token);
  };
  const failures = new Map(); // address -> { count, until }

  const json = (res, status, value) => {
    res.writeHead(status, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
    res.end(JSON.stringify(value));
  };

  async function login(req, res) {
    const ip = req.socket.remoteAddress;
    let f = failures.get(ip);
    if (f && f.until < Date.now()) { failures.delete(ip); f = null; }
    if (f && f.count >= 5) throw new HttpError(429, 'Too many tries. Wait a minute.');
    const body = await readJson(req);
    if (!same(body.pin, pin)) {
      failures.set(ip, { count: ((failures.get(ip) || {}).count || 0) + 1, until: Date.now() + 60e3 });
      throw new HttpError(403, 'Wrong PIN');
    }
    failures.delete(ip);
    res.setHeader('Set-Cookie', `scan_session=${token}; HttpOnly; SameSite=Strict; Path=/; Max-Age=31536000${secure ? '; Secure' : ''}`);
    json(res, 200, { ok: true });
  }

  function sendPdf(res, doc, size, download) {
    if (!doc.pages.length) throw new HttpError(409, 'This document has no pages');
    const pdf = buildPdf(doc.pages.map((p) => fs.readFileSync(store.file(doc.id, p.id, 'scan'))), { title: doc.name, size });
    const ascii = doc.name.replace(/[^\w .()-]/g, '_');
    res.writeHead(200, {
      'Content-Type': 'application/pdf',
      'Content-Length': pdf.length,
      'Cache-Control': 'no-store',
      'Content-Disposition': `${download ? 'attachment' : 'inline'}; filename="${ascii}.pdf"; filename*=UTF-8''${encodeURIComponent(doc.name).replace(/['()*]/g, (c) => '%' + c.charCodeAt(0).toString(16))}.pdf`,
    });
    res.end(pdf);
  }

  async function api(req, res, url) {
    const method = req.method;
    if (url.pathname === '/api/login' && method === 'POST') return login(req, res);
    if (!signedIn(req)) throw new HttpError(401, 'Enter the PIN');

    const [, , root, id, sub, pageId, kind, extra] = url.pathname.split('/');
    if (root !== 'docs' || extra !== undefined) throw new HttpError(404, 'Not found');
    if (!id) {
      if (method === 'GET') return json(res, 200, store.list());
      if (method === 'POST') return json(res, 201, store.create((await readJson(req)).name));
    } else if (!sub) {
      if (method === 'GET') return json(res, 200, store.get(id));
      if (method === 'PATCH') return json(res, 200, store.update(id, await readJson(req)));
      if (method === 'DELETE') { store.remove(id); return json(res, 200, { ok: true }); }
    } else if (sub === 'pdf' && !pageId) {
      if (method === 'GET') return sendPdf(res, store.get(id), url.searchParams.get('size') || 'letter', url.searchParams.has('download'));
    } else if (sub === 'pages' && pageId && !kind) {
      if (method === 'PUT') return json(res, 200, store.putPage(id, pageId, await readJson(req)));
      if (method === 'DELETE') return json(res, 200, store.removePage(id, pageId));
    } else if (sub === 'pages' && pageId) {
      if (method === 'PUT') {
        store.file(id, pageId, kind); // validate before reading the upload
        store.putFile(id, pageId, kind, await readBody(req, MAX_IMAGE));
        return json(res, 200, { ok: true });
      }
      if (method === 'GET') {
        let data;
        try { data = fs.readFileSync(store.file(id, pageId, kind)); } catch (e) {
          throw e.code === 'ENOENT' ? new HttpError(404, 'Page not found') : e;
        }
        res.writeHead(200, {
          'Content-Type': 'image/jpeg',
          'Content-Length': data.length,
          'Cache-Control': url.searchParams.has('v') ? 'private, max-age=31536000, immutable' : 'no-store',
        });
        return res.end(data);
      }
    }
    throw new HttpError(405, 'Not allowed');
  }

  return async (req, res) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'no-referrer');
    res.setHeader('Content-Security-Policy', "default-src 'self'; img-src 'self' blob: data:; frame-ancestors 'none'");
    try {
      const url = new URL(req.url, 'http://localhost');
      if (url.pathname.startsWith('/api/')) return await api(req, res, url);
      const entry = STATIC[url.pathname];
      if (!entry || !['GET', 'HEAD'].includes(req.method)) throw new HttpError(404, 'Not found');
      res.writeHead(200, { 'Content-Type': entry[1], 'Cache-Control': 'no-cache' });
      const file = fs.readFileSync(path.join(PUBLIC, entry[0]));
      // The marker tells the page to store scans here rather than on the phone.
      res.end(url.pathname === '/' ? file.toString().replace('<html', '<html data-server') : file);
    } catch (e) {
      if (!(e instanceof HttpError)) console.error(e);
      if (res.headersSent) return res.destroy();
      if (e.status === 413) res.setHeader('Connection', 'close');
      json(res, e.status || 500, { error: e instanceof HttpError ? e.message : 'Something went wrong on the computer' });
    }
  };
}

function openBrowser(url) {
  const [cmd, args] = process.platform === 'win32' ? ['cmd', ['/c', 'start', '', url]]
    : process.platform === 'darwin' ? ['open', [url]] : ['xdg-open', [url]];
  spawn(cmd, args, { stdio: 'ignore', detached: true }).on('error', () => console.log(`  Open ${url} in your browser.`)).unref();
}

function start({ dataDir, port, plain, open }) {
  fs.mkdirSync(dataDir, { recursive: true });
  const config = loadConfig(dataDir);
  const store = new Store(path.join(dataDir, 'scans'));
  const handler = createHandler({ store, ...config, secure: !plain });
  const ips = lanAddresses();
  const fail = (e) => {
    console.error(e.code === 'EADDRINUSE' ? `Port ${e.port} is busy. Try: node server.js --port 9000` : e.message);
    process.exit(1);
  };

  if (plain) {
    http.createServer(handler).on('error', fail).listen(port);
  } else {
    const tls = loadCert(dataDir, ['localhost', '127.0.0.1', ...ips]);
    https.createServer(tls, handler).on('error', fail).listen(port + 1);
    // Browsers trust localhost without HTTPS, so this computer skips the certificate warning.
    // Everyone else is forwarded to the HTTPS address.
    const local = createHandler({ store, ...config, secure: false });
    const loopback = /^(::1|(::ffff:)?127\.)/;
    http.createServer((req, res) => {
      if (loopback.test(req.socket.remoteAddress) && /^(localhost|127\.0\.0\.1)(:\d+)?$/.test(req.headers.host || '')) return local(req, res);
      const host = (req.headers.host || 'localhost').replace(/:\d+$/, '');
      if (!/^[\w.-]+$/.test(host)) { res.writeHead(400); return res.end(); }
      res.writeHead(302, { Location: `https://${host}:${port + 1}/` });
      res.end();
    }).on('error', fail).listen(port);
  }

  console.log('\n  Cam Scan is running\n');
  if (!ips.length) console.log('  No Wi-Fi/LAN address found. Connect this computer to your network and restart.');
  for (const ip of ips) console.log(`  On your iPhone, open   http://${ip}:${port}`);
  console.log(`  On this computer       http://localhost:${port}`);
  console.log(`\n  PIN                    ${config.pin}`);
  console.log(`  Scans are saved in     ${path.join(dataDir, 'scans')}\n`);
  if (!plain) console.log('  iPhone Safari will warn about the certificate: tap Show Details, then "visit this website".\n');
  if (open) openBrowser(`http://localhost:${port}`);
}

if (require.main === module) {
  const args = process.argv.slice(2);
  const option = (name, fallback) => (args.includes(name) ? args[args.indexOf(name) + 1] : fallback);
  const port = Number(option('--port', process.env.PORT || 8080));
  if (!Number.isInteger(port) || port < 1 || port > 65534) {
    console.error('--port must be a number from 1 to 65534');
    process.exit(1);
  }
  start({ port, plain: args.includes('--http'), open: args.includes('--open'), dataDir: path.resolve(option('--data', path.join(__dirname, 'data'))) });
}

module.exports = { createHandler };
