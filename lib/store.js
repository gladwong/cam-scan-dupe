'use strict';
// Documents on disk: <root>/<docId>/doc.json plus <pageId>.orig.jpg and <pageId>.scan.jpg.
// Metadata updates are synchronous, so concurrent requests cannot interleave them.
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');

const ID = /^[a-f0-9]{16}$/;
const FILTERS = ['magic', 'gray', 'bw', 'original'];

class HttpError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}
const newId = () => crypto.randomBytes(8).toString('hex');

function writeAtomic(file, data) {
  const tmp = `${file}.${newId()}.tmp`;
  fs.writeFileSync(tmp, data);
  fs.renameSync(tmp, file);
}

// A signature: centre, width and shape as fractions of the page, plus pen strokes.
function cleanSign({ x, y, w, ratio, strokes }) {
  const ok = [x, y, w, ratio].every((v) => Number.isFinite(v) && v >= 0 && v <= 10) && Array.isArray(strokes) &&
    strokes.every((s) => Array.isArray(s) && s.every(Number.isFinite)) && strokes.reduce((n, s) => n + s.length, 0) <= 20000;
  if (!ok) throw new HttpError(400, 'Invalid signature');
  return { x, y, w, ratio, strokes };
}

class Store {
  constructor(root) {
    this.root = root;
    fs.mkdirSync(root, { recursive: true });
  }

  dir(id) {
    if (!ID.test(id)) throw new HttpError(404, 'Document not found');
    return path.join(this.root, id);
  }

  get(id) {
    try {
      return JSON.parse(fs.readFileSync(path.join(this.dir(id), 'doc.json'), 'utf8'));
    } catch (e) {
      if (e.code === 'ENOENT') throw new HttpError(404, 'Document not found');
      throw e;
    }
  }

  save(doc) {
    doc.updated = Date.now();
    writeAtomic(path.join(this.dir(doc.id), 'doc.json'), JSON.stringify(doc, null, 1));
    return doc;
  }

  list() {
    const docs = [];
    for (const id of fs.readdirSync(this.root)) {
      if (!ID.test(id)) continue;
      try { docs.push(this.get(id)); } catch (e) { console.error(`Skipping unreadable document ${id}: ${e.message}`); }
    }
    return docs.sort((a, b) => b.updated - a.updated);
  }

  cleanName(name) {
    const s = typeof name === 'string' ? name.replace(/[\u0000-\u001f]/g, ' ').trim().slice(0, 120) : '';
    if (!s) throw new HttpError(400, 'Name is required');
    return s;
  }

  create(name) {
    const doc = { id: newId(), name: this.cleanName(name), created: Date.now(), pages: [] };
    fs.mkdirSync(this.dir(doc.id));
    return this.save(doc);
  }

  update(id, { name, order }) {
    const doc = this.get(id);
    if (name !== undefined) doc.name = this.cleanName(name);
    if (order !== undefined) {
      const byId = new Map(doc.pages.map((p) => [p.id, p]));
      if (!Array.isArray(order) || order.length !== byId.size || new Set(order).size !== order.length ||
          !order.every((p) => byId.has(p))) {
        throw new HttpError(409, 'Pages changed, please try again');
      }
      doc.pages = order.map((p) => byId.get(p));
    }
    return this.save(doc);
  }

  remove(id) {
    this.get(id);
    fs.rmSync(this.dir(id), { recursive: true, force: true });
  }

  file(id, pageId, kind) {
    if (!ID.test(pageId) || !['orig', 'scan'].includes(kind)) throw new HttpError(404, 'Page not found');
    return path.join(this.dir(id), `${pageId}.${kind}.jpg`);
  }

  putFile(id, pageId, kind, buf) {
    this.get(id);
    if (buf.length < 4 || buf[0] !== 0xff || buf[1] !== 0xd8) throw new HttpError(415, 'Expected a JPEG');
    writeAtomic(this.file(id, pageId, kind), buf);
  }

  // Registers a page once its files are uploaded, or updates its edit settings.
  putPage(id, pageId, body) {
    const doc = this.get(id);
    for (const kind of ['orig', 'scan']) {
      if (!fs.existsSync(this.file(id, pageId, kind))) throw new HttpError(409, `Missing ${kind} image`);
    }
    const { quad, rotation, filter, auto, sign, text } = body;
    const quadOk = Array.isArray(quad) && quad.length === 4 && quad.every((p) =>
      p && Number.isFinite(p.x) && Number.isFinite(p.y) && p.x >= 0 && p.x <= 1 && p.y >= 0 && p.y <= 1);
    if (!quadOk || ![0, 90, 180, 270].includes(rotation) || !FILTERS.includes(filter)) {
      throw new HttpError(400, 'Invalid page settings');
    }
    const page = { id: pageId, quad: quad.map(({ x, y }) => ({ x, y })), rotation, filter, auto: !!auto, v: Date.now() };
    if (sign) page.sign = cleanSign(sign);
    if (typeof text === 'string') page.text = text.slice(0, 100000);
    const at = doc.pages.findIndex((p) => p.id === pageId);
    if (at < 0) doc.pages.push(page); else doc.pages[at] = page;
    return this.save(doc);
  }

  removePage(id, pageId) {
    const doc = this.get(id);
    if (!doc.pages.some((p) => p.id === pageId)) throw new HttpError(404, 'Page not found');
    doc.pages = doc.pages.filter((p) => p.id !== pageId);
    this.save(doc);
    for (const kind of ['orig', 'scan']) fs.rmSync(this.file(id, pageId, kind), { force: true });
    return doc;
  }
}

module.exports = { Store, HttpError };
