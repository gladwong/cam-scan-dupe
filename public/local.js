'use strict';
// On-device storage, used when the app is installed from a plain web host instead of
// being served by server.js. Answers the same routes as the server, from IndexedDB.
(function (root) {
  let opening = null;
  function open() {
    opening ||= new Promise((resolve, reject) => {
      const req = indexedDB.open('cam-scan', 1);
      req.onupgradeneeded = () => {
        req.result.createObjectStore('docs', { keyPath: 'id' });
        req.result.createObjectStore('files'); // "<doc>/<page>/<kind>" -> JPEG bytes
      };
      req.onsuccess = () => {
        // iOS can drop the connection while the app is in the background; reopen on next use.
        req.result.onclose = () => { opening = null; };
        req.result.onversionchange = () => { req.result.close(); opening = null; };
        resolve(req.result);
      };
      req.onerror = () => { opening = null; reject(req.error); };
    });
    return opening;
  }

  const wait = (req) => new Promise((resolve, reject) => {
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
  const fail = (status, message) => Object.assign(new Error(message), { status });

  // Runs fn in one transaction and resolves only after it is committed.
  async function transaction(mode, fn, retried) {
    let tx;
    try { tx = (await open()).transaction(['docs', 'files'], mode, { durability: 'strict' }); } catch (e) {
      if (retried) throw e;
      opening = null;
      return transaction(mode, fn, true);
    }
    const done = new Promise((resolve, reject) => {
      tx.oncomplete = resolve;
      tx.onabort = () => reject(tx.error?.name === 'QuotaExceededError' ? new Error('This phone is out of storage')
        : tx.error || new Error('Couldn’t save'));
    });
    done.catch(() => {});
    let value;
    try { value = await fn(tx.objectStore('docs'), tx.objectStore('files')); } catch (e) {
      try { tx.abort(); } catch { /* already aborted */ }
      throw e;
    }
    await done;
    return value;
  }

  const newId = () => [...crypto.getRandomValues(new Uint8Array(8))].map((b) => b.toString(16).padStart(2, '0')).join('');
  async function load(docs, id) {
    const doc = await wait(docs.get(id));
    if (!doc) throw fail(404, 'Document not found');
    return doc;
  }
  async function save(docs, doc) {
    doc.updated = Date.now();
    await wait(docs.put(doc));
    return doc;
  }
  const range = (prefix) => IDBKeyRange.bound(`${prefix}/`, `${prefix}/\uffff`);

  async function api(path, { method = 'GET', body, blob } = {}) {
    const [, , id, , pageId, kind] = path.split('/');
    if (kind) {
      const bytes = await blob.arrayBuffer();
      return transaction('readwrite', async (docs, files) => {
        await load(docs, id);
        await wait(files.put(bytes, `${id}/${pageId}/${kind}`));
      });
    }
    return transaction(method === 'GET' ? 'readonly' : 'readwrite', async (docs, files) => {
      if (!id) {
        if (method === 'GET') return (await wait(docs.getAll())).sort((a, b) => b.updated - a.updated);
        return save(docs, { id: newId(), name: body.name, created: Date.now(), pages: [] });
      }
      const doc = await load(docs, id);
      if (method === 'GET') return doc;
      if (pageId) {
        const at = doc.pages.findIndex((p) => p.id === pageId);
        if (method === 'DELETE') {
          if (at >= 0) doc.pages.splice(at, 1);
          await wait(files.delete(range(`${id}/${pageId}`)));
        } else {
          const page = { ...body, id: pageId, v: Date.now() };
          if (at < 0) doc.pages.push(page); else doc.pages[at] = page;
        }
        return save(docs, doc);
      }
      if (method === 'DELETE') {
        await wait(files.delete(range(id)));
        return wait(docs.delete(id));
      }
      if (body.name) doc.name = body.name;
      if (body.order) {
        const pages = body.order.map((p) => doc.pages.find((q) => q.id === p));
        if (pages.length !== doc.pages.length || pages.includes(undefined)) throw fail(409, 'Pages changed, please try again');
        doc.pages = pages;
      }
      return save(docs, doc);
    });
  }

  async function pageBlob(docId, page, kind) {
    const bytes = await transaction('readonly', (docs, files) => wait(files.get(`${docId}/${page.id}/${kind}`)));
    if (!bytes) throw fail(404, 'Page not found');
    return new Blob([bytes], { type: 'image/jpeg' });
  }

  async function pdf(doc, size) {
    const pages = [];
    for (const p of doc.pages) pages.push(new Uint8Array(await (await pageBlob(doc.id, p, 'scan')).arrayBuffer()));
    return new Blob([root.PDF.buildPdf(pages, { title: doc.name, size })], { type: 'application/pdf' });
  }

  root.LocalStore = { api, pageBlob, pdf };
})(self);
