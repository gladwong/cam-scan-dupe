'use strict';
const test = require('node:test');
const assert = require('node:assert');
const crypto = require('crypto');
const fs = require('fs');
const http = require('http');
const os = require('os');
const path = require('path');
const { createHandler } = require('../server');
const { createCert } = require('../lib/cert');
const { Store } = require('../lib/store');

const quad = [{ x: 0, y: 0 }, { x: 1, y: 0 }, { x: 1, y: 1 }, { x: 0, y: 1 }];
// Header-only JPEG, 200 x 100: enough for the size parser.
const jpeg = Buffer.from([0xff, 0xd8, 0xff, 0xc0, 0, 17, 8, 0, 100, 0, 200, 3, 1, 0x11, 0, 2, 0x11, 1, 3, 0x11, 1, 0xff, 0xd9]);

async function setup(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'camscan-'));
  const server = http.createServer(createHandler({ store: new Store(dir), pin: '123456', secret: 's', secure: false }));
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  t.after(() => { server.closeAllConnections(); server.close(); fs.rmSync(dir, { recursive: true }); });
  let cookie = '';
  const call = async (method, url, body) => {
    const res = await fetch(`http://127.0.0.1:${server.address().port}${url}`, {
      method, headers: { cookie }, body: body === undefined ? undefined : Buffer.isBuffer(body) ? body : JSON.stringify(body),
    });
    if (res.headers.get('set-cookie')) cookie = res.headers.get('set-cookie').split(';')[0];
    return res;
  };
  return { call, dir };
}
const addPage = async (call, doc, id) => {
  for (const kind of ['orig', 'scan']) assert.equal((await call('PUT', `/api/docs/${doc}/pages/${id}/${kind}`, jpeg)).status, 200);
  return call('PUT', `/api/docs/${doc}/pages/${id}`, { quad, rotation: 0, filter: 'magic', auto: true });
};

test('everything but login needs the PIN, and guesses are limited', async (t) => {
  const { call } = await setup(t);
  assert.equal((await call('GET', '/api/docs')).status, 401);
  for (let i = 0; i < 5; i++) assert.equal((await call('POST', '/api/login', { pin: '000000' })).status, 403);
  assert.equal((await call('POST', '/api/login', { pin: '123456' })).status, 429);
});

test('document lifecycle', async (t) => {
  const { call, dir } = await setup(t);
  assert.equal((await call('POST', '/api/login', { pin: '123456' })).status, 200);
  const { id } = await (await call('POST', '/api/docs', { name: 'Reçu / 1' })).json();
  assert.equal((await call('GET', `/api/docs/${id}/pdf`)).status, 409);
  const a = 'a'.repeat(16), b = 'b'.repeat(16);
  await addPage(call, id, a);
  assert.equal((await (await addPage(call, id, b)).json()).pages.length, 2);

  const sorted = await (await call('PATCH', `/api/docs/${id}`, { order: [b, a] })).json();
  assert.deepEqual(sorted.pages.map((p) => p.id), [b, a]);
  assert.equal((await call('PATCH', `/api/docs/${id}`, { order: [b, b] })).status, 409);

  const res = await call('GET', `/api/docs/${id}/pdf?size=letter`);
  const pdf = Buffer.from(await res.arrayBuffer()).toString('latin1');
  assert.match(res.headers.get('content-disposition'), /Re%C3%A7u%20%2F%201\.pdf/);
  assert.match(pdf, /\/Count 2/);
  assert.match(pdf, /MediaBox \[0 0 792 612\]/); // wide scans get a landscape sheet
  const xref = Number(/startxref\n(\d+)/.exec(pdf)[1]);
  assert.equal(pdf.slice(xref, xref + 4), 'xref');

  assert.equal((await (await call('DELETE', `/api/docs/${id}/pages/${a}`)).json()).pages.length, 1);
  assert.equal((await call('DELETE', `/api/docs/${id}`)).status, 200);
  assert.deepEqual(fs.readdirSync(dir), []);
});

test('rejects bad input', async (t) => {
  const { call } = await setup(t);
  await call('POST', '/api/login', { pin: '123456' });
  const { id } = await (await call('POST', '/api/docs', { name: 'x' })).json();
  assert.equal((await call('POST', '/api/docs', { name: '  ' })).status, 400);
  assert.equal((await call('GET', '/api/docs/..%2f..%2fetc')).status, 404);
  assert.equal((await call('PUT', `/api/docs/${id}/pages/..%2fdoc/scan`, jpeg)).status, 404);
  assert.equal((await call('PUT', `/api/docs/${id}/pages/${'c'.repeat(16)}/scan`, Buffer.from('nope'))).status, 415);
  assert.equal((await call('PUT', `/api/docs/${id}/pages/${'c'.repeat(16)}`, { quad, rotation: 0, filter: 'magic' })).status, 409);
  assert.equal((await call('GET', '/../server.js')).status, 404);
});

test('certificate is valid for the given addresses', () => {
  const x = new crypto.X509Certificate(createCert(['localhost', '192.168.1.20']).cert);
  assert.ok(x.verify(x.publicKey));
  assert.ok(x.checkIP('192.168.1.20'));
  assert.ok(x.checkHost('localhost'));
  assert.ok(!x.checkIP('192.168.1.21'));
});
