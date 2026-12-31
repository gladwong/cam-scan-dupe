'use strict';
const app = document.getElementById('app');
// Served by server.js, scans are kept on the computer. Hosted anywhere else, they stay on the phone.
const LOCAL = !('server' in document.documentElement.dataset);
const HOME = LOCAL ? 'this phone' : 'your computer';
const FILTERS = [['magic', 'Color'], ['gray', 'Gray'], ['bw', 'B&W'], ['original', 'Original']];
const FULL = [{ x: 0, y: 0 }, { x: 1, y: 0 }, { x: 1, y: 1 }, { x: 0, y: 1 }];
const ORIGINAL_SIDE = 3200; // longest side kept for the untouched photo
const SCAN_SIDE = 2400;

/* ---------- helpers ---------- */

function el(tag, props = {}, ...children) {
  const node = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (v === undefined || v === null) continue;
    if (k.startsWith('on')) node.addEventListener(k.slice(2), v);
    else if (k in node && k !== 'list') node[k] = v;
    else node.setAttribute(k, v);
  }
  node.append(...children.flat().filter((c) => c !== null && c !== undefined && c !== false));
  return node;
}

const ICONS = {
  back: 'M15 5l-7 7 7 7', close: 'M6 6l12 12M18 6L6 18', camera: 'M4 8h3l2-3h6l2 3h3v11H4zM12 16.5a3.5 3.5 0 100-7 3.5 3.5 0 000 7z',
  share: 'M12 15V3M8 7l4-4 4 4M6 11H5v10h14V11h-1', photos: 'M4 5h16v14H4zM4 16l5-5 4 4 2-2 5 5M15.5 9.5h.01',
  more: 'M5 12h.01M12 12h.01M19 12h.01', trash: 'M5 7h14M10 7V4h4v3M7 7l1 13h8l1-13', left: 'M19 12H5M11 6l-6 6 6 6', right: 'M5 12h14M13 6l6 6-6 6',
  rotate: 'M20 5v5h-5M19.5 10A8 8 0 1020 14', auto: 'M4 9V4h5M15 4h5v5M20 15v5h-5M9 20H4v-5M9 9h6v6H9z', full: 'M4 9V4h5M15 4h5v5M20 15v5h-5M9 20H4v-5',
};
function icon(name) {
  const NS = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(NS, 'svg'), path = document.createElementNS(NS, 'path');
  svg.setAttribute('class', 'i'); svg.setAttribute('viewBox', '0 0 24 24'); svg.setAttribute('aria-hidden', 'true');
  path.setAttribute('d', ICONS[name]);
  if (name === 'more') path.setAttribute('stroke-width', '3');
  svg.append(path);
  return svg;
}
const iconButton = (name, label, onclick) => el('button', { type: 'button', 'aria-label': label, onclick }, icon(name));

const prefs = {
  get(k, fallback) { try { return localStorage.getItem(k) ?? fallback; } catch { return fallback; } },
  set(k, v) { try { localStorage.setItem(k, v); } catch { /* private browsing */ } },
};

let toastTimer;
function toast(message, action) {
  const box = document.getElementById('toast');
  clearTimeout(toastTimer);
  box.replaceChildren(message);
  if (action) box.append(el('button', { type: 'button', onclick: () => { box.hidden = true; action.run(); } }, action.label));
  else toastTimer = setTimeout(() => { box.hidden = true; if (queue.failed.length) toastFailed(); }, 3500);
  box.hidden = false;
}

// Runs a button's async work, showing any failure instead of swallowing it.
const run = (fn) => async (event) => {
  const button = event?.currentTarget;
  if (button) button.disabled = true;
  try { await fn(event); } catch (e) { if (e.status !== 401) toast(e.message); } finally { if (button) button.disabled = false; }
};

async function api(path, options = {}) {
  if (LOCAL) return LocalStore.api(path, options);
  const { method = 'GET', body, blob } = options;
  let res;
  try {
    res = await fetch(`/api${path}`, {
      method,
      headers: blob ? { 'Content-Type': 'image/jpeg' } : body ? { 'Content-Type': 'application/json' } : {},
      body: blob || (body && JSON.stringify(body)),
    });
  } catch { throw new Error('Can’t reach your computer. Is Cam Scan still running?'); }
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    if (res.status === 401) showLogin();
    throw Object.assign(new Error(data.error || 'Something went wrong'), { status: res.status });
  }
  return data;
}

async function fetchBlob(url) {
  const res = await fetch(url).catch(() => null);
  if (!res?.ok) throw new Error('Couldn’t load that page');
  return res.blob();
}
const pageUrl = (docId, page, kind) => `/api/docs/${docId}/pages/${page.id}/${kind}?v=${page.v}`;
const pageBlob = (docId, page, kind) => (LOCAL ? LocalStore.pageBlob(docId, page, kind) : fetchBlob(pageUrl(docId, page, kind)));
const pdfBlob = (doc, size) => (LOCAL ? LocalStore.pdf(doc, size) : fetchBlob(`/api/docs/${doc.id}/pdf?size=${size}`));

// Stored scans are read only when scrolled into view, so long documents don't exhaust memory.
const lazy = new IntersectionObserver((entries) => {
  for (const { target, isIntersecting } of entries) {
    if (!isIntersecting) continue;
    lazy.unobserve(target);
    target.load();
  }
}, { rootMargin: '300px' });
function scanImage(docId, page) {
  if (!LOCAL) return el('img', { src: pageUrl(docId, page, 'scan'), alt: '', loading: 'lazy' });
  const img = el('img', { alt: '' });
  img.load = async () => {
    const blob = await pageBlob(docId, page, 'scan').catch(() => null);
    if (!blob) return;
    const url = URL.createObjectURL(blob);
    img.onload = img.onerror = () => URL.revokeObjectURL(url);
    img.src = url;
  };
  lazy.observe(img);
  return img;
}
const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;
const newPageId = () => [...crypto.getRandomValues(new Uint8Array(8))].map((b) => b.toString(16).padStart(2, '0')).join('');

/* ---------- dialogs ---------- */

function openDialog(build) {
  return new Promise((resolve) => {
    let result = null;
    const dialog = el('dialog');
    const close = (value) => { result = value; dialog.close(); };
    dialog.append(...build(close));
    dialog.addEventListener('click', (e) => { if (e.target === dialog && e.offsetY < 0) close(null); });
    dialog.addEventListener('close', () => { dialog.remove(); resolve(result); });
    document.body.append(dialog);
    dialog.showModal();
  });
}

const confirmDelete = (title, text) => openDialog((close) => [
  el('h2', {}, title), el('p', {}, text),
  el('div', { className: 'stack' },
    el('button', { type: 'button', className: 'danger', onclick: () => close(true) }, 'Delete'),
    el('button', { type: 'button', className: 'plain', onclick: () => close(null) }, 'Cancel')),
]);

const askName = (value) => openDialog((close) => {
  const input = el('input', { className: 'field', value, maxLength: 120, 'aria-label': 'Document name', autocomplete: 'off' });
  return [el('h2', {}, 'Rename document'),
    el('form', { onsubmit: (e) => { e.preventDefault(); if (input.value.trim()) close(input.value.trim()); } }, input,
      el('div', { className: 'stack' },
        el('button', { className: 'primary' }, 'Rename'),
        el('button', { type: 'button', className: 'plain', onclick: () => close(null) }, 'Cancel')))];
});

/* ---------- images ---------- */

const worker = new Worker('worker.js');
const jobs = new Map();
let jobId = 0;
worker.onmessage = ({ data }) => {
  const job = jobs.get(data.id);
  jobs.delete(data.id);
  if (data.error) job.reject(new Error(data.error)); else job.resolve(data.result);
};
function work(op, image, options) {
  return new Promise((resolve, reject) => {
    const id = ++jobId;
    jobs.set(id, { resolve, reject });
    const { data, width, height } = image;
    worker.postMessage({ id, op, image: { data, width, height }, options }, [data.buffer]);
  });
}

async function loadImage(blob) {
  const url = URL.createObjectURL(blob);
  try {
    const img = new Image();
    img.src = url;
    await img.decode();
    return img;
  } catch { throw new Error('That image couldn’t be opened'); } finally { URL.revokeObjectURL(url); }
}

// Draws an image, video or canvas no larger than maxSide.
function toCanvas(source, maxSide) {
  const w = source.videoWidth || source.naturalWidth || source.width, h = source.videoHeight || source.naturalHeight || source.height;
  const k = Math.min(1, maxSide / Math.max(w, h));
  const canvas = el('canvas', { width: Math.max(1, Math.round(w * k)), height: Math.max(1, Math.round(h * k)) });
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(source, 0, 0, canvas.width, canvas.height);
  return canvas;
}
const pixels = (canvas) => canvas.getContext('2d').getImageData(0, 0, canvas.width, canvas.height);
const release = (canvas) => { canvas.width = canvas.height = 0; }; // Safari is slow to free canvas memory

function toJpeg(canvas, quality) {
  return new Promise((resolve, reject) =>
    canvas.toBlob((b) => (b ? resolve(b) : reject(new Error('Out of memory. Close other tabs and try again.'))), 'image/jpeg', quality));
}

function paint(canvas, { data, width, height }) {
  canvas.width = width; canvas.height = height;
  canvas.getContext('2d').putImageData(new ImageData(data, width, height), 0, 0);
}

async function detect(source) {
  const small = toCanvas(source, 320), data = pixels(small);
  release(small);
  return work('detect', data);
}

async function renderScan(source, options) {
  const canvas = el('canvas');
  paint(canvas, await work('scan', pixels(source), options));
  const blob = await toJpeg(canvas, 0.86);
  release(canvas);
  return blob;
}

/* ---------- capture queue: photos are cropped and uploaded in the background, in order ---------- */

const queue = { waiting: [], failed: [], busy: false };

function enqueue(session, blob) {
  queue.waiting.push({ session, blob, pageId: newPageId() });
  session.count++;
  notifyQueue();
  drain();
}

async function drain() {
  if (queue.busy) return;
  queue.busy = true;
  while (queue.waiting.length) {
    const job = queue.waiting[0];
    try {
      await processCapture(job);
      queue.waiting.shift();
    } catch (e) {
      // Hold everything behind the failed page too, so page order survives a retry.
      queue.failed.push(...queue.waiting.splice(0));
      if (e.status === 404) queue.failed = queue.failed.filter((j) => j.session !== job.session); // document was deleted
      if (queue.failed.length) toastFailed(e.message);
    }
    notifyQueue();
  }
  queue.busy = false;
}
function toastFailed(reason) {
  toast(`${plural(queue.failed.length, 'page')} not saved${reason ? `: ${reason}` : ''}`, { label: 'Retry', run: retry });
}
function retry() { queue.waiting.unshift(...queue.failed.splice(0)); notifyQueue(); drain(); }
const notifyQueue = () => window.dispatchEvent(new Event('queue'));
const pending = (docId) => [...queue.failed, ...queue.waiting].filter((j) => j.session.docId === docId).length;

async function processCapture({ session, blob, pageId }) {
  const image = await loadImage(blob);
  const canvas = toCanvas(image, ORIGINAL_SIDE);
  const found = await detect(canvas);
  const settings = { quad: found || FULL, rotation: 0, filter: prefs.get('filter', 'magic'), auto: !!found };
  const original = await toJpeg(canvas, 0.9);
  const scan = await renderScan(canvas, { ...settings, maxSide: SCAN_SIDE });
  release(canvas);
  if (!session.docId) session.docId = (await api('/docs', { method: 'POST', body: { name: defaultName() } })).id;
  const path = `/docs/${session.docId}/pages/${pageId}`;
  await api(`${path}/orig`, { method: 'PUT', blob: original });
  await api(`${path}/scan`, { method: 'PUT', blob: scan });
  await api(path, { method: 'PUT', body: settings });
}

function defaultName() {
  const now = new Date();
  return `Scan ${now.toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' })}, ${now.toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' })}`;
}

window.addEventListener('beforeunload', (e) => { if (queue.waiting.length || queue.failed.length) e.preventDefault(); });

/* ---------- routing ---------- */

let leave = null; // cleanup for the current screen
let screenId = 0;
const go = (hash) => { location.hash = hash; };

function show(node, cleanup) {
  leave?.();
  leave = cleanup || null;
  app.replaceChildren(node);
  window.scrollTo(0, 0);
}

async function route() {
  const mine = ++screenId;
  const current = () => mine === screenId;
  document.querySelectorAll('dialog').forEach((d) => d.close());
  const [, name, docId, pageId] = location.hash.split('/');
  try {
    if (name === 'camera') showCamera(docId);
    else if (name === 'doc') await showDocument(docId, current);
    else if (name === 'edit') await showEditor(docId, pageId, current);
    else await showLibrary(current);
  } catch (e) {
    if (!current() || e.status === 401) return;
    if (e.status === 404 && name) { toast(e.message); return location.replace('#/'); }
    show(el('div', { className: 'page empty' }, el('b', {}, 'Couldn’t load'), e.message, el('p', {}, el('button', { className: 'primary', onclick: route }, 'Try again'))));
  }
}
window.addEventListener('hashchange', route);

/* ---------- login ---------- */

function showLogin() {
  screenId++;
  const error = el('p', { className: 'error', role: 'alert' });
  const input = el('input', { className: 'field', inputMode: 'numeric', autocomplete: 'off', maxLength: 6, 'aria-label': 'PIN' });
  const submit = async (e) => {
    e?.preventDefault();
    error.textContent = '';
    try {
      const res = await fetch('/api/login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ pin: input.value }) });
      if (res.ok) return route();
      error.textContent = (await res.json()).error;
    } catch { error.textContent = 'Can’t reach your computer.'; }
    input.value = '';
    input.focus();
  };
  input.addEventListener('input', () => { if (input.value.length === 6) submit(); });
  show(el('form', { className: 'login', onsubmit: submit },
    el('img', { src: 'icon.png', alt: '' }), el('h1', {}, 'Enter PIN'),
    el('p', { className: 'meta' }, 'It’s shown in the window running Cam Scan on your computer.'),
    input, error));
  input.focus();
}

/* ---------- library ---------- */

async function showLibrary(current) {
  const docs = await api('/docs');
  if (!current()) return;
  const list = el('ul', { className: 'docs' });
  const nothing = el('div', { className: 'empty' });
  const search = el('input', { className: 'field', type: 'search', placeholder: 'Search', 'aria-label': 'Search documents', oninput: draw });

  function draw() {
    const term = search.value.trim().toLowerCase();
    const found = docs.filter((d) => d.name.toLowerCase().includes(term));
    list.replaceChildren(...found.map((d) => el('li', {},
      el('button', { type: 'button', className: 'doc', onclick: () => go(`/doc/${d.id}`) },
        d.pages[0] ? scanImage(d.id, d.pages[0]) : el('span', { className: 'blank' }),
        el('span', {}, el('b', {}, d.name),
          el('span', { className: 'meta' }, `${plural(d.pages.length, 'page')} · ${new Date(d.updated).toLocaleDateString(undefined, { month: 'short', day: 'numeric' })}`))),
      iconButton('more', `Options for ${d.name}`, run(() => documentMenu(d))))));
    list.hidden = !found.length;
    nothing.hidden = !!found.length;
    nothing.replaceChildren(...(docs.length ? [`Nothing named “${search.value.trim()}”`] : [el('b', {}, 'No scans yet'), 'Tap Scan and point your camera at a page.']));
  }
  // Safari and the Home Screen app keep separate storage, so ask people to install before scanning.
  const install = LOCAL && navigator.standalone === false && el('div', { className: 'install' },
    el('b', {}, 'Install the app first'),
    'In Safari, tap Share, then “Add to Home Screen”. Open it from the new icon. Scans made here in Safari won’t move over.');
  search.hidden = !docs.length;
  draw();
  show(el('div', { className: 'page' }, 
    el('div', { className: 'brand' }, el('span', {}, 'GW'), el('span', {}, 'Cam Scan')),
    el('div', { className: 'hero' }, el('h1', {}, 'Scans'), el('p', { className: 'tagline' }, 'Paper in. PDF out.')),
    install, el('div', { className: 'label' }, el('b', {}, String(docs.length).padStart(2, '0')), docs.length === 1 ? 'Document' : 'Documents'), search, list, nothing,
    el('div', { className: 'dock' }, el('button', { type: 'button', className: 'primary', onclick: () => go('/camera') }, icon('camera'), 'Scan'))));
}

async function documentMenu(doc) {
  const choice = await openDialog((close) => [el('h2', {}, doc.name), el('div', { className: 'stack' },
    doc.pages.length > 0 && el('button', { type: 'button', className: 'primary', onclick: () => close('share') }, 'Share'),
    el('button', { type: 'button', className: 'plain', onclick: () => close('rename') }, 'Rename'),
    el('button', { type: 'button', className: 'danger', onclick: () => close('delete') }, 'Delete'),
    el('button', { type: 'button', className: 'plain', onclick: () => close(null) }, 'Cancel'))]);
  if (choice === 'share') return shareDialog(doc);
  if (choice === 'rename') {
    const name = await askName(doc.name);
    if (!name) return;
    await api(`/docs/${doc.id}`, { method: 'PATCH', body: { name } });
    return route();
  }
  if (choice === 'delete' && await confirmDelete('Delete this document?', `“${doc.name}” and its ${plural(doc.pages.length, 'page')} will be removed from ${HOME}.`)) {
    await api(`/docs/${doc.id}`, { method: 'DELETE' });
    if (location.hash.length > 2) location.replace('#/'); else await route();
  }
}

/* ---------- sharing ---------- */

function shareDialog(doc) {
  const canShare = !!navigator.canShare;
  let ticket = 0;
  return openDialog((close) => {
    const size = el('select', { className: 'field', 'aria-label': 'Paper size', onchange: () => { prefs.set('paper', size.value); prepare(); } },
      [['letter', 'US Letter'], ['a4', 'A4'], ['fit', 'Match the scan']].map(([v, t]) => el('option', { value: v }, t)));
    size.value = prefs.get('paper', 'letter');
    const sharePdf = el('button', { type: 'button', className: 'primary' }, 'Share PDF');
    const shareImages = el('button', { type: 'button', className: 'plain' }, 'Share as images');
    const download = el('a', { className: canShare ? 'plain' : 'primary' }, 'Download PDF');
    const safe = doc.name.replace(/[\\/:*?"<>|]/g, '-');

    // Files are fetched before the tap: Safari only opens its share sheet directly from a tap.
    const named = (blob, name, type) => new File([blob], name, { type });
    let link = null;
    const arm = async (button, load) => {
      const mine = ticket;
      button.disabled = true;
      try {
        const files = await load();
        if (mine !== ticket) return;
        if (!navigator.canShare({ files })) { button.hidden = true; return; }
        button.onclick = () => navigator.share({ files }).then(() => close(null), (e) => { if (e.name !== 'AbortError') toast('Sharing failed. Try Download PDF.'); });
        button.disabled = false;
      } catch (e) { toast(e.message); }
    };
    const prepare = () => {
      const mine = ++ticket;
      const pdf = pdfBlob(doc, size.value);
      if (canShare) arm(sharePdf, async () => [named(await pdf, `${safe}.pdf`, 'application/pdf')]);
      if (!LOCAL) { download.href = `/api/docs/${doc.id}/pdf?size=${size.value}&download`; return pdf.catch(() => {}); }
      return pdf.then((blob) => {
        if (mine !== ticket) return;
        if (link) URL.revokeObjectURL(link);
        link = URL.createObjectURL(blob);
        download.href = link; download.download = `${safe}.pdf`;
      }, (e) => toast(e.message));
    };
    prepare();
    if (canShare) arm(shareImages, () => Promise.all(doc.pages.map(async (p, i) => named(await pageBlob(doc.id, p, 'scan'), `${safe} ${i + 1}.jpg`, 'image/jpeg'))));
    return [el('h2', {}, 'Share'), el('p', {}, plural(doc.pages.length, 'page')), size,
      el('div', { className: 'stack' }, canShare && sharePdf, canShare && shareImages, download,
        el('button', { type: 'button', className: 'plain', onclick: () => close(null) }, 'Cancel'))];
  });
}

/* ---------- document ---------- */

async function showDocument(docId, current) {
  let doc = await api(`/docs/${docId}`);
  if (!current()) return;
  let arranging = false;
  const title = el('h1', {}), grid = el('div', { className: 'pages' });
  const arrange = el('button', { type: 'button', className: 'link', onclick: () => { arranging = !arranging; draw(); } });
  const share = el('button', { type: 'button', className: 'primary', onclick: run(() => shareDialog(doc)) }, icon('share'), 'Share');

  const move = (i, by) => run(async () => {
    const order = doc.pages.map((p) => p.id);
    [order[i], order[i + by]] = [order[i + by], order[i]];
    doc = await api(`/docs/${docId}`, { method: 'PATCH', body: { order } });
    draw();
  });
  const remove = (page, i) => run(async () => {
    if (!await confirmDelete(`Delete page ${i + 1}?`, 'This can’t be undone.')) return;
    doc = await api(`/docs/${docId}/pages/${page.id}`, { method: 'DELETE' });
    draw();
  });

  function draw() {
    const waiting = pending(docId);
    title.textContent = doc.name;
    arrange.textContent = arranging ? 'Done' : 'Arrange';
    arrange.hidden = !doc.pages.length;
    share.disabled = !doc.pages.length || waiting > 0;
    grid.replaceChildren(
      ...doc.pages.map((p, i) => {
        const back = iconButton('left', `Move page ${i + 1} earlier`, move(i, -1)), next = iconButton('right', `Move page ${i + 1} later`, move(i, 1));
        back.disabled = i === 0; next.disabled = i === doc.pages.length - 1;
        return el('div', { className: 'sheet-page' },
          el('button', { type: 'button', 'aria-label': `Edit page ${i + 1}`, onclick: () => go(`/edit/${docId}/${p.id}`) },
            scanImage(docId, p)),
          !p.auto && el('span', { className: 'badge' }, 'Check crop'),
          arranging ? el('div', { className: 'tools' }, back, iconButton('trash', `Delete page ${i + 1}`, remove(p, i)), next)
            : el('div', { className: 'num' }, String(i + 1)));
      }),
      ...Array.from({ length: waiting }, () => el('div', { className: 'sheet-page' }, el('div', { className: 'working' }, queue.failed.length ? 'Not saved yet' : 'Processing…'))));
    if (!doc.pages.length && !waiting) grid.replaceChildren(el('p', { className: 'meta' }, 'No pages yet.'));
  }
  const onQueue = run(async () => {
    const fresh = await api(`/docs/${docId}`);
    if (current()) { doc = fresh; draw(); }
  });
  window.addEventListener('queue', onQueue);
  draw();
  show(el('div', { className: 'page' },
    el('div', { className: 'bar' },
      el('button', { type: 'button', className: 'link', onclick: () => go('/') }, icon('back'), 'Scans'),
      el('div', { className: 'bar' }, arrange, iconButton('more', 'Document options', run(() => documentMenu(doc))))),
    title, grid,
    el('div', { className: 'dock' },
      el('button', { type: 'button', className: 'primary second', onclick: () => go(`/camera/${docId}`) }, icon('camera'), 'Add pages'), share)),
  () => window.removeEventListener('queue', onQueue));
}

/* ---------- camera ---------- */

function showCamera(docId) {
  const session = { docId, count: 0 };
  let stream = null, stopped = false, busy = false, auto = prefs.get('auto', '0') === '1';
  let quad = null, steady = 0, misses = 0, lastShot = null;

  const video = el('video', { autoplay: true, muted: true, playsInline: true });
  const overlay = el('canvas'), hint = el('div', { className: 'hint', hidden: true });
  const stage = el('div', { className: 'stage' }, video, overlay, hint);
  const count = el('button', { type: 'button', className: 'link', onclick: run(finish) });
  const autoButton = el('button', { type: 'button', className: 'pill', onclick: () => {
    auto = !auto; steady = 0; lastShot = null; prefs.set('auto', auto ? '1' : '0'); drawButtons();
  } }, 'Auto');
  const shutter = el('button', { type: 'button', className: 'shutter', 'aria-label': 'Take photo', onclick: run(shoot) });

  const picker = (label, name, capture) => {
    const input = el('input', { type: 'file', accept: 'image/*', multiple: !capture, hidden: true, onchange: () => {
      for (const file of input.files) enqueue(session, file);
      input.value = '';
      if (session.count) finish();
    } });
    if (capture) input.setAttribute('capture', 'environment');
    return { input, button: el('button', { type: 'button', className: 'icon-label', onclick: () => input.click() }, icon(name), label) };
  };
  const photos = picker('Photos', 'photos', false), native = picker('iOS camera', 'camera', true);

  function drawButtons() {
    autoButton.setAttribute('aria-pressed', auto);
    count.textContent = session.count ? `Done (${session.count})` : '';
    count.hidden = !session.count;
  }

  async function finish() {
    if (!session.count) return;
    while (!session.docId) { // the document is created with its first page
      if (stopped) return;
      if (queue.failed.length) throw new Error('Pages not saved yet');
      hint.textContent = 'Saving…'; hint.hidden = false;
      await new Promise((r) => window.addEventListener('queue', r, { once: true }));
    }
    if (!stopped) location.replace(`#/doc/${session.docId}`);
  }

  async function shoot() {
    if (!video.videoWidth || busy) return;
    busy = true;
    try {
      const canvas = toCanvas(video, ORIGINAL_SIDE);
      const flash = el('div', { className: 'flash', onanimationend: () => flash.remove() });
      stage.append(flash);
      const blob = await toJpeg(canvas, 0.92);
      release(canvas);
      lastShot = quad;
      steady = 0;
      enqueue(session, blob);
      drawButtons();
    } finally { busy = false; }
  }

  const shift = (a, b) => Math.max(...a.map((p, i) => Math.hypot(p.x - b[i].x, p.y - b[i].y)));

  function drawOverlay() {
    const dpr = window.devicePixelRatio || 1, W = stage.clientWidth, H = stage.clientHeight;
    overlay.width = W * dpr; overlay.height = H * dpr;
    if (!quad || !video.videoWidth) return;
    const ctx = overlay.getContext('2d');
    const k = Math.min(W / video.videoWidth, H / video.videoHeight), vw = video.videoWidth * k, vh = video.videoHeight * k;
    ctx.scale(dpr, dpr);
    ctx.translate((W - vw) / 2, (H - vh) / 2);
    ctx.beginPath();
    quad.forEach((p, i) => ctx[i ? 'lineTo' : 'moveTo'](p.x * vw, p.y * vh));
    ctx.closePath();
    ctx.fillStyle = 'rgba(255,90,31,.16)'; ctx.fill();
    ctx.lineWidth = 3; ctx.lineJoin = 'round'; ctx.strokeStyle = '#ff5a1f'; ctx.stroke();
  }

  async function watch() {
    while (!stopped) {
      if (video.videoWidth && !document.hidden && !queue.waiting.length) {
        const next = await detect(video).catch(() => null);
        if (stopped) return;
        if (next) {
          steady = quad && shift(quad, next) < 0.02 ? steady + 1 : 0;
          quad = next; misses = 0;
        } else if (++misses > 2) { quad = null; steady = 0; lastShot = null; }
        // Auto mode waits for a different page before firing again.
        if (lastShot && quad && shift(lastShot, quad) > 0.1) lastShot = null;
        hint.hidden = false;
        hint.textContent = !quad ? 'Looking for a page' : !auto ? 'Page found' : lastShot ? 'Next page' : 'Hold still';
        drawOverlay();
        if (auto && quad && !lastShot && steady >= 6) await shoot().catch((e) => toast(e.message));
      }
      await new Promise((r) => setTimeout(r, 140));
    }
  }

  async function open() {
    let problem = 'Live camera needs the https address.';
    if (navigator.mediaDevices?.getUserMedia) {
      try {
        const s = await navigator.mediaDevices.getUserMedia({ audio: false, video: { facingMode: { ideal: 'environment' }, width: { ideal: 3840 }, height: { ideal: 2160 } } });
        if (stopped) return s.getTracks().forEach((t) => t.stop());
        stream = s;
        video.srcObject = s;
        await video.play().catch(() => {});
        return watch();
      } catch (e) {
        problem = e.name === 'NotAllowedError' ? 'Camera access is off. Allow it from Safari’s page menu, under Website Settings.' : 'No live camera available.';
      }
    }
    if (stopped) return;
    shutter.disabled = autoButton.disabled = true;
    stage.append(el('div', { className: 'nocam' }, el('p', {}, problem, ' You can still take photos with the iOS camera.'),
      el('button', { type: 'button', className: 'primary', onclick: () => native.input.click() }, icon('camera'), 'Open iOS camera')));
  }

  if (LOCAL) navigator.storage?.persist?.().catch(() => {});
  drawButtons();
  show(el('div', { className: 'dark' },
    el('div', { className: 'bar' }, iconButton('close', 'Close camera', () => (session.count ? run(finish)() : go(docId ? `/doc/${docId}` : '/'))), autoButton, el('div', { className: 'end' }, count)),
    stage,
    el('div', { className: 'controls' }, el('div', { className: 'side' }, photos.button), shutter, el('div', { className: 'side' }, native.button)),
    photos.input, native.input),
  () => { stopped = true; stream?.getTracks().forEach((t) => t.stop()); video.srcObject = null; });
  open();
}

/* ---------- editor ---------- */

async function showEditor(docId, pageId, current) {
  const doc = await api(`/docs/${docId}`);
  const page = doc.pages.find((p) => p.id === pageId);
  if (!page) throw Object.assign(new Error('Page not found'), { status: 404 });
  const photo = toCanvas(await loadImage(await pageBlob(docId, page, 'orig')), ORIGINAL_SIDE);
  if (!current()) return release(photo);
  const small = toCanvas(photo, 1100), tiny = toCanvas(photo, 260);

  let quad = page.quad.map((p) => ({ ...p })), { rotation, filter } = page;
  let mode = page.auto ? 'filter' : 'crop', drag = null, ticket = 0;

  const crop = el('canvas', { className: 'crop', role: 'img', 'aria-label': 'Photo with draggable corners' });
  const preview = el('canvas', { className: 'preview', role: 'img', 'aria-label': 'Scan preview' });
  const stage = el('div', { className: 'stage' }, crop, preview);
  const tray = el('div', { className: 'row' });
  const tab = (value, label) => el('button', { type: 'button', onclick: () => setMode(value), 'data-mode': value }, label);
  const tabs = el('div', { className: 'tabs' }, tab('crop', 'Crop'), tab('filter', 'Filter'));

  const chips = FILTERS.map(([value, label]) => ({ value, canvas: el('canvas'), label }));
  const chipRow = chips.map((c) => (c.button = el('button', { type: 'button', onclick: () => { filter = c.value; prefs.set('filter', filter); refresh(); } }, c.canvas, c.label)));
  const action = (name, label, fn) => el('button', { type: 'button', className: 'icon-label', onclick: run(fn) }, icon(name), label);
  const turn = () => { rotation = (rotation + 90) % 360; setMode('filter'); };

  function setMode(next) {
    mode = next;
    crop.style.display = mode === 'crop' ? '' : 'none';
    preview.style.display = mode === 'crop' ? 'none' : '';
    tabs.querySelectorAll('button').forEach((b) => b.setAttribute('aria-pressed', b.dataset.mode === mode));
    tray.classList.toggle('filters', mode === 'filter');
    tray.replaceChildren(...(mode === 'crop' ? [
      action('auto', 'Find page', async () => {
        const found = await detect(photo);
        if (!found) return toast('No page edges found. Drag the corners.');
        quad = found; drawCrop();
      }),
      action('full', 'Whole photo', () => { quad = FULL.map((p) => ({ ...p })); drawCrop(); }),
    ] : [...chipRow, action('rotate', 'Rotate', turn)]));
    if (mode === 'crop') drawCrop();
    else { refresh(); thumbnails(); }
  }

  async function refresh() {
    chips.forEach((c) => c.button.setAttribute('aria-pressed', c.value === filter));
    const mine = ++ticket;
    const image = await work('scan', pixels(small), { quad, rotation, filter, maxSide: 1100 });
    if (mine === ticket && current()) paint(preview, image);
  }
  async function thumbnails() {
    for (const c of chips) {
      const image = await work('scan', pixels(tiny), { quad, rotation, filter: c.value, maxSide: 180 });
      if (!current()) return;
      paint(c.canvas, image);
    }
  }

  const frame = () => { // where the photo sits inside the stage
    const W = stage.clientWidth, H = stage.clientHeight, pad = 24;
    const k = Math.min((W - pad * 2) / small.width, (H - pad * 2) / small.height);
    const w = small.width * k, h = small.height * k;
    return { W, H, w, h, x: (W - w) / 2, y: (H - h) / 2 };
  };

  function drawCrop() {
    const f = frame(), dpr = window.devicePixelRatio || 1;
    crop.width = f.W * dpr; crop.height = f.H * dpr;
    const ctx = crop.getContext('2d');
    ctx.scale(dpr, dpr);
    ctx.drawImage(small, f.x, f.y, f.w, f.h);
    const pts = quad.map((p) => ({ x: f.x + p.x * f.w, y: f.y + p.y * f.h }));
    const trace = () => { pts.forEach((p, i) => ctx[i ? 'lineTo' : 'moveTo'](p.x, p.y)); ctx.closePath(); };
    ctx.beginPath(); ctx.rect(f.x, f.y, f.w, f.h); trace();
    ctx.fillStyle = 'rgba(0,0,0,.5)'; ctx.fill('evenodd');
    ctx.beginPath(); trace();
    ctx.lineWidth = 2.5; ctx.strokeStyle = '#ff5a1f'; ctx.stroke();
    pts.forEach((p) => {
      ctx.beginPath(); ctx.arc(p.x, p.y, 11, 0, 7);
      ctx.fillStyle = '#fff'; ctx.fill(); ctx.lineWidth = 3; ctx.stroke();
    });
    if (!drag) return;
    // Magnifier, kept on the side away from the finger.
    const p = quad[drag.i], at = pts[drag.i], r = 56, zoom = 2.4;
    const cx = at.x < f.W / 2 ? f.W - r - 10 : r + 10, cy = r + 10;
    ctx.save();
    ctx.beginPath(); ctx.arc(cx, cy, r, 0, 7); ctx.fillStyle = '#000'; ctx.fill(); ctx.clip();
    ctx.drawImage(photo, cx - p.x * f.w * zoom, cy - p.y * f.h * zoom, f.w * zoom, f.h * zoom);
    ctx.beginPath();
    for (const q of [quad[(drag.i + 3) % 4], quad[(drag.i + 1) % 4]]) {
      ctx.moveTo(cx, cy); ctx.lineTo(cx + (q.x - p.x) * f.w * zoom, cy + (q.y - p.y) * f.h * zoom);
    }
    ctx.lineWidth = 2; ctx.stroke();
    ctx.restore();
    ctx.beginPath(); ctx.arc(cx, cy, r, 0, 7); ctx.lineWidth = 3; ctx.strokeStyle = '#fff'; ctx.stroke();
  }

  const convex = (q) => q.every((c, i) => {
    const p = q[(i + 3) % 4], n = q[(i + 1) % 4];
    return (c.x - p.x) * (n.y - c.y) - (c.y - p.y) * (n.x - c.x) > 0.002;
  });
  crop.addEventListener('pointerdown', (e) => {
    const f = frame();
    let best = 48, i = -1;
    quad.forEach((p, n) => { const d = Math.hypot(f.x + p.x * f.w - e.offsetX, f.y + p.y * f.h - e.offsetY); if (d < best) { best = d; i = n; } });
    if (i < 0 || drag) return;
    crop.setPointerCapture(e.pointerId);
    drag = { i, id: e.pointerId, x: e.offsetX, y: e.offsetY, from: { ...quad[i] } };
    drawCrop();
  });
  crop.addEventListener('pointermove', (e) => {
    if (!drag || e.pointerId !== drag.id) return;
    const f = frame(), clamp = (v) => Math.min(1, Math.max(0, v));
    const next = quad.slice();
    next[drag.i] = { x: clamp(drag.from.x + (e.offsetX - drag.x) / f.w), y: clamp(drag.from.y + (e.offsetY - drag.y) / f.h) };
    if (convex(next)) { quad = next; drawCrop(); }
  });
  const drop = () => { drag = null; if (mode === 'crop') drawCrop(); };
  crop.addEventListener('pointerup', drop);
  crop.addEventListener('pointercancel', drop);

  const save = el('button', { type: 'button', className: 'link', onclick: run(async () => {
    save.textContent = 'Saving…';
    try {
      const settings = { quad, rotation, filter };
      const scan = await renderScan(photo, { ...settings, maxSide: SCAN_SIDE });
      const path = `/docs/${docId}/pages/${pageId}`;
      await api(`${path}/scan`, { method: 'PUT', blob: scan });
      await api(path, { method: 'PUT', body: { ...settings, auto: true } });
      if (current()) go(`/doc/${docId}`);
    } finally { save.textContent = 'Save'; }
  }) }, 'Save');

  const onResize = () => { if (mode === 'crop') drawCrop(); };
  window.addEventListener('resize', onResize);
  show(el('div', { className: 'dark' },
    el('div', { className: 'bar' },
      el('button', { type: 'button', className: 'link', onclick: () => go(`/doc/${docId}`) }, 'Cancel'),
      el('span', {}, `Page ${doc.pages.indexOf(page) + 1}`), save),
    stage, el('div', { className: 'tray' }, tray, tabs)),
  () => { window.removeEventListener('resize', onResize); [photo, small, tiny].forEach(release); });
  setMode(mode);
}

if (LOCAL && 'serviceWorker' in navigator) navigator.serviceWorker.register('sw.js').catch(() => {});
route();
