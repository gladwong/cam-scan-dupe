'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { detectDocument, scan, rotate } = require('../public/cv.js');

// Deterministic noise so failures reproduce.
function rng(seed) { return () => ((seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff); }

function photo(w, h, quad, { page = 225, desk = 95, noise = 12, table = false } = {}) {
  const rand = rng(7), data = new Uint8ClampedArray(w * h * 4);
  const q = quad.map((p) => ({ x: p.x * w, y: p.y * h }));
  const edge = (a, b, x, y) => ((b.x - a.x) * (y - a.y) - (b.y - a.y) * (x - a.x)) / Math.hypot(b.x - a.x, b.y - a.y);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const d = q.map((p, i) => edge(p, q[(i + 1) % 4], x, y)), min = Math.min(...d);
    let v = desk;
    if (min > 0) {
      v = page;
      if (d[0] % 9 < 2 && min > 20 && (x * 7 % 11) > 3) v = 60; // broken "text" lines
      if (table && min > 34 && min < 36.5) v = 30; // a printed box inside the page
    }
    v += (rand() - 0.5) * noise + (x / w) * 20;
    data.set([v, v, v, 255], (y * w + x) * 4);
  }
  return { data, width: w, height: h };
}
const near = (got, want, tol) => {
  assert.ok(got, 'no page found');
  got.forEach((p, i) => assert.ok(Math.hypot(p.x - want[i].x, p.y - want[i].y) < tol, `corner ${i}: ${JSON.stringify(p)} vs ${JSON.stringify(want[i])}`));
};
const tilted = [{ x: 0.2, y: 0.14 }, { x: 0.84, y: 0.2 }, { x: 0.9, y: 0.86 }, { x: 0.1, y: 0.8 }];

test('finds a tilted page', () => near(detectDocument(photo(240, 320, tilted)), tilted, 0.012));
test('finds a low-contrast page', () => near(detectDocument(photo(240, 320, tilted, { page: 215, desk: 180 })), tilted, 0.02));
test('finds a dark page on a light desk', () => near(detectDocument(photo(240, 320, tilted, { page: 70, desk: 210 })), tilted, 0.012));
test('prefers the page over a box printed on it', () => near(detectDocument(photo(240, 320, tilted, { table: true })), tilted, 0.012));
test('returns null when there is no page', () => {
  const blank = photo(240, 320, tilted, { page: 120, desk: 120 });
  for (let i = 0; i < blank.data.length; i++) if (i % 4 !== 3) blank.data[i] = 120 + (i * 31 % 9);
  assert.equal(detectDocument(blank), null);
});

test('scan recovers the paper shape from perspective', () => {
  // Project an 8.5 x 11 sheet through a pinhole camera tilted on both axes.
  const w = 900, h = 1200, f = 1100, a = 0.5, b = 0.35;
  const quad = [[-4.25, -5.5], [4.25, -5.5], [4.25, 5.5], [-4.25, 5.5]].map(([X, Y]) => {
    const x1 = X * Math.cos(b), z1 = -X * Math.sin(b);
    const y2 = Y * Math.cos(a) - z1 * Math.sin(a), z2 = Y * Math.sin(a) + z1 * Math.cos(a) + 16;
    return { x: (f * x1 / z2 + w / 2) / w, y: (f * y2 / z2 + h / 2) / h };
  });
  const out = scan(photo(w, h, quad), { quad, filter: 'original' });
  assert.ok(Math.abs(out.width / out.height - 8.5 / 11) < 0.01, `ratio ${out.width / out.height}`);
});

test('filters whiten shadowed paper and keep ink dark', () => {
  for (const filter of ['magic', 'gray', 'bw']) {
    const w = 400, h = 500, data = new Uint8ClampedArray(w * h * 4), ink = (x, y) => y % 40 < 4 && x > 40 && x < 360;
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
      const light = 230 - 110 * (x / w); // strong shadow to the right
      const v = ink(x, y) ? light * 0.25 : light;
      data.set([v, v, v * 0.9, 255], (y * w + x) * 4);
    }
    const quad = [{ x: 0, y: 0 }, { x: 1, y: 0 }, { x: 1, y: 1 }, { x: 0, y: 1 }];
    const out = scan({ data, width: w, height: h }, { quad, filter, maxSide: 500 });
    const at = (x, y) => out.data[(y * out.width + x) * 4];
    for (const x of [60, 200, 350]) {
      assert.ok(at(x, 100) > 245, `${filter} paper at ${x}: ${at(x, 100)}`);
      assert.ok(at(x, 82) < 70, `${filter} ink at ${x}: ${at(x, 82)}`);
    }
  }
});

test('rotate turns clockwise and four turns restore the image', () => {
  const img = { width: 3, height: 2, data: Uint8ClampedArray.from({ length: 24 }, (_, i) => i) };
  const r = rotate(img, 90);
  assert.deepEqual([r.width, r.height], [2, 3]);
  assert.deepEqual([...r.data.slice(4, 8)], [0, 1, 2, 3]); // top-left moves to top-right
  assert.deepEqual([...rotate(rotate(r, 180), 90).data], [...img.data]);
  assert.deepEqual([...rotate(r, 270).data], [...img.data]);
});

test('small captures are enlarged, but never past the limit', () => {
  const quad = [{ x: 0, y: 0 }, { x: 1, y: 0 }, { x: 1, y: 1 }, { x: 0, y: 1 }];
  const img = photo(300, 400, tilted);
  assert.equal(scan(img, { quad, filter: 'original' }).height, 800);
  assert.equal(scan(img, { quad, filter: 'original', maxSide: 200 }).height, 200);
});
