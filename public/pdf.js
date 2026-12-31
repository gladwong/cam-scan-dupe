'use strict';
// Minimal PDF writer: scans are embedded as JPEGs without re-compression.
// Optional password protection uses AES-256 (PDF 2.0 security handler, revision 6).
(function (root) {
  const SIZES = { letter: [612, 792], a4: [595.28, 841.89] };
  const webcrypto = root.crypto?.subtle ? root.crypto : typeof require === 'function' ? require('crypto').webcrypto : root.crypto;

  const latin1 = (s) => Uint8Array.from(s, (c) => c.charCodeAt(0));
  const hex = (b) => Array.from(b, (v) => v.toString(16).padStart(2, '0')).join('');
  const random = (n) => webcrypto.getRandomValues(new Uint8Array(n));
  function join(...parts) {
    const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
    let at = 0;
    for (const p of parts) { out.set(p, at); at += p.length; }
    return out;
  }

  function jpegSize(buf) {
    if (buf.length < 4 || buf[0] !== 0xff || buf[1] !== 0xd8) throw new Error('Not a JPEG');
    const u16 = (at) => (buf[at] << 8) | buf[at + 1];
    let i = 2;
    while (i + 9 < buf.length) {
      if (buf[i] !== 0xff) { i++; continue; }
      const marker = buf[i + 1];
      if (marker === 0xff) { i++; continue; }
      if (marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker)) {
        return { height: u16(i + 5), width: u16(i + 7), channels: buf[i + 9] };
      }
      i += 2 + u16(i + 2);
    }
    throw new Error('JPEG has no size header');
  }

  // Places a group of scans on one sheet.
  function layout(images, size, perSheet) {
    if (perSheet === 1 && !SIZES[size]) { // "fit": the PDF page takes the shape of the scan
      const [{ width, height }] = images, k = 792 / Math.max(width, height);
      return { pw: width * k, ph: height * k, spots: [{ x: 0, y: 0, w: width * k, h: height * k }] };
    }
    let [pw, ph] = SIZES[size] || SIZES.letter;
    if (perSheet === 2 || (perSheet === 1 && images[0].width > images[0].height)) [pw, ph] = [ph, pw];
    const cols = perSheet === 1 ? 1 : 2, rows = perSheet === 4 ? 2 : 1, gap = perSheet === 1 ? 0 : 18;
    const cw = (pw - gap * (cols + 1)) / cols, ch = (ph - gap * (rows + 1)) / rows;
    return { pw, ph, spots: images.map((img, i) => {
      const k = Math.min(cw / img.width, ch / img.height), w = img.width * k, h = img.height * k;
      const col = i % cols, row = Math.floor(i / cols);
      return { x: gap + col * (cw + gap) + (cw - w) / 2, y: ph - (gap + row * (ch + gap)) - ch + (ch - h) / 2, w, h };
    }) };
  }

  /* ---------- password protection ---------- */

  async function aes(key, iv, data, pad) { // AES-CBC; without padding, data must be whole blocks
    const k = await webcrypto.subtle.importKey('raw', key, 'AES-CBC', false, ['encrypt']);
    const out = new Uint8Array(await webcrypto.subtle.encrypt({ name: 'AES-CBC', iv }, k, data));
    return pad ? out : out.subarray(0, data.length);
  }
  const sha = async (bits, data) => new Uint8Array(await webcrypto.subtle.digest(`SHA-${bits}`, data));

  async function passwordHash(password, salt, extra) { // ISO 32000-2, algorithm 2.B
    let k = await sha(256, join(password, salt, extra)), e = [0];
    for (let i = 0; i < 64 || e[e.length - 1] > i - 32; i++) {
      const block = join(password, k, extra), repeated = new Uint8Array(block.length * 64);
      for (let j = 0; j < 64; j++) repeated.set(block, j * block.length);
      e = await aes(k.slice(0, 16), k.slice(16, 32), repeated, false);
      k = await sha([256, 384, 512][e.subarray(0, 16).reduce((s, v) => s + v, 0) % 3], e);
    }
    return k.slice(0, 32);
  }

  async function protect(password) {
    const pw = new TextEncoder().encode(password.normalize('NFKC')).slice(0, 127);
    const fileKey = random(32), zero = new Uint8Array(16), none = new Uint8Array(0);
    const entry = async (extra) => {
      const check = random(8), salt = random(8);
      return [join(await passwordHash(pw, check, extra), check, salt), await aes(await passwordHash(pw, salt, extra), zero, fileKey, false)];
    };
    const [U, UE] = await entry(none);
    const [O, OE] = await entry(U);
    const perms = await aes(fileKey, zero, join([0xfc, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff], latin1('Tadb'), random(4)), false);
    return {
      encrypt: async (data) => { const iv = random(16); return join(iv, await aes(fileKey, iv, data, true)); },
      dict: `<< /Filter /Standard /V 5 /R 6 /Length 256 /P -4 /CF << /StdCF << /CFM /AESV3 /AuthEvent /DocOpen /Length 32 >> >> /StmF /StdCF /StrF /StdCF /U <${hex(U)}> /UE <${hex(UE)}> /O <${hex(O)}> /OE <${hex(OE)}> /Perms <${hex(perms)}> >>`,
    };
  }

  async function buildPdf(jpegs, { title = 'Scan', size = 'letter', perSheet = 1, password = '' } = {}) {
    const lock = password ? await protect(password) : null;
    const seal = async (data) => (lock ? lock.encrypt(data) : data);
    const chunks = [], offsets = [];
    let pos = 0;
    const put = (d) => { const b = typeof d === 'string' ? latin1(d) : d; chunks.push(b); pos += b.length; };
    const obj = (id, head, stream) => {
      offsets[id] = pos;
      put(`${id} 0 obj\n${head}\n`);
      if (stream) { put('stream\n'); put(stream); put('\nendstream\n'); }
      put('endobj\n');
    };
    const n = (v) => +v.toFixed(2);
    const text = async (bytes) => `<${hex(await seal(bytes))}>`;

    const images = jpegs.map(jpegSize), sheets = [];
    for (let i = 0; i < images.length; i += perSheet) sheets.push({ first: i, ...layout(images.slice(i, i + perSheet), size, perSheet) });
    const imageId = (i) => 5 + i, pageId = (i) => 5 + images.length + i * 2;
    const utf16 = [0xfe, 0xff, ...Array.from({ length: title.length }, (_, i) => title.charCodeAt(i)).flatMap((c) => [c >> 8, c & 255])];

    put('%PDF-1.7\n%\xe2\xe3\xcf\xd3\n');
    obj(1, '<< /Type /Catalog /Pages 2 0 R >>');
    obj(2, `<< /Type /Pages /Count ${sheets.length} /Kids [${sheets.map((_, i) => `${pageId(i)} 0 R`).join(' ')}] >>`);
    obj(3, `<< /Title ${await text(Uint8Array.from(utf16))} /Producer ${await text(latin1('Cam Scan'))} >>`);
    obj(4, lock ? lock.dict : 'null');
    for (let i = 0; i < images.length; i++) {
      const img = images[i], data = await seal(jpegs[i]);
      obj(imageId(i), `<< /Type /XObject /Subtype /Image /Width ${img.width} /Height ${img.height} /ColorSpace /${img.channels === 1 ? 'DeviceGray' : 'DeviceRGB'} /BitsPerComponent 8 /Filter /DCTDecode /Length ${data.length} >>`, data);
    }
    for (let i = 0; i < sheets.length; i++) {
      const s = sheets[i], id = pageId(i);
      const draw = await seal(latin1(s.spots.map((p, j) => `q ${n(p.w)} 0 0 ${n(p.h)} ${n(p.x)} ${n(p.y)} cm /Im${j} Do Q`).join('\n')));
      obj(id, `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${n(s.pw)} ${n(s.ph)}] /Contents ${id + 1} 0 R /Resources << /XObject << ${s.spots.map((_, j) => `/Im${j} ${imageId(s.first + j)} 0 R`).join(' ')} >> >> >>`);
      obj(id + 1, `<< /Length ${draw.length} >>`, draw);
    }
    const xref = pos, fileId = hex(random(16));
    put(`xref\n0 ${offsets.length}\n0000000000 65535 f \n`);
    for (let i = 1; i < offsets.length; i++) put(`${String(offsets[i]).padStart(10, '0')} 00000 n \n`);
    put(`trailer\n<< /Size ${offsets.length} /Root 1 0 R /Info 3 0 R /ID [<${fileId}> <${fileId}>]${lock ? ' /Encrypt 4 0 R' : ''} >>\nstartxref\n${xref}\n%%EOF\n`);
    return join(...chunks);
  }

  if (typeof module !== 'undefined' && module.exports) module.exports = { buildPdf }; else root.PDF = { buildPdf };
})(typeof self !== 'undefined' ? self : globalThis);
