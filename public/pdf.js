'use strict';
// Minimal PDF writer: one JPEG per page, embedded without re-compression.
// Works on Uint8Arrays so the server and the installed app can share it.
(function (root) {

const SIZES = { letter: [612, 792], a4: [595.28, 841.89] };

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

function layout(img, size) {
  const long = Math.max(img.width, img.height);
  if (!SIZES[size]) { // "fit": the PDF page takes the shape of the scan
    const k = 792 / long;
    const w = img.width * k, h = img.height * k;
    return { pw: w, ph: h, x: 0, y: 0, w, h };
  }
  let [pw, ph] = SIZES[size];
  if (img.width > img.height) [pw, ph] = [ph, pw];
  const k = Math.min(pw / img.width, ph / img.height);
  const w = img.width * k, h = img.height * k;
  return { pw, ph, x: (pw - w) / 2, y: (ph - h) / 2, w, h };
}

function textString(s) {
  return `<FEFF${Array.from({ length: s.length }, (_, i) => s.charCodeAt(i).toString(16).padStart(4, '0')).join('')}>`;
}

const latin1 = (s) => Uint8Array.from(s, (c) => c.charCodeAt(0));

function buildPdf(jpegs, { title = 'Scan', size = 'letter' } = {}) {
  const chunks = [];
  const offsets = [];
  let pos = 0;
  const put = (d) => { const b = typeof d === 'string' ? latin1(d) : d; chunks.push(b); pos += b.length; };
  const obj = (id, head, stream) => {
    offsets[id] = pos;
    put(`${id} 0 obj\n${head}\n`);
    if (stream) { put('stream\n'); put(stream); put('\nendstream\n'); }
    put('endobj\n');
  };
  const n = (v) => +v.toFixed(2);

  put('%PDF-1.4\n%\xe2\xe3\xcf\xd3\n');
  obj(1, '<< /Type /Catalog /Pages 2 0 R >>');
  obj(2, `<< /Type /Pages /Count ${jpegs.length} /Kids [${jpegs.map((_, i) => `${4 + i * 3} 0 R`).join(' ')}] >>`);
  obj(3, `<< /Title ${textString(title)} /Producer (Cam Scan) >>`);
  jpegs.forEach((jpeg, i) => {
    const id = 4 + i * 3;
    const img = jpegSize(jpeg);
    const l = layout(img, size);
    const draw = latin1(`q ${n(l.w)} 0 0 ${n(l.h)} ${n(l.x)} ${n(l.y)} cm /Im Do Q`);
    obj(id, `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${n(l.pw)} ${n(l.ph)}] /Contents ${id + 1} 0 R /Resources << /XObject << /Im ${id + 2} 0 R >> >> >>`);
    obj(id + 1, `<< /Length ${draw.length} >>`, draw);
    obj(id + 2, `<< /Type /XObject /Subtype /Image /Width ${img.width} /Height ${img.height} /ColorSpace /${img.channels === 1 ? 'DeviceGray' : 'DeviceRGB'} /BitsPerComponent 8 /Filter /DCTDecode /Length ${jpeg.length} >>`, jpeg);
  });
  const xref = pos;
  put(`xref\n0 ${offsets.length}\n0000000000 65535 f \n`);
  for (let i = 1; i < offsets.length; i++) put(`${String(offsets[i]).padStart(10, '0')} 00000 n \n`);
  put(`trailer\n<< /Size ${offsets.length} /Root 1 0 R /Info 3 0 R >>\nstartxref\n${xref}\n%%EOF\n`);
  const out = new Uint8Array(pos);
  let at = 0;
  for (const c of chunks) { out.set(c, at); at += c.length; }
  return out;
}

if (typeof module !== 'undefined' && module.exports) module.exports = { buildPdf }; else root.PDF = { buildPdf };
})(typeof self !== 'undefined' ? self : this);
