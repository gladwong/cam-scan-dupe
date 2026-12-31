'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { buildPdf } = require('../public/pdf.js');

const jpeg = (w, h) => Uint8Array.from([0xff, 0xd8, 0xff, 0xc0, 0, 17, 8, h >> 8, h & 255, w >> 8, w & 255, 3, 1, 0x11, 0, 2, 0x11, 1, 3, 0x11, 1, 0xff, 0xd9]);
const make = async (pages, options) => Buffer.from(await buildPdf(pages, options)).toString('latin1');

test('one scan per sheet, turned to suit the scan', async () => {
  const pdf = await make([jpeg(100, 200), jpeg(200, 100)], { title: 'Reçu' });
  assert.match(pdf, /\/Count 2/);
  assert.match(pdf, /MediaBox \[0 0 612 792\]/);
  assert.match(pdf, /MediaBox \[0 0 792 612\]/);
  assert.match(pdf, /\/Title <feff0052006500e70075>/);
  const xref = Number(/startxref\n(\d+)/.exec(pdf)[1]);
  assert.equal(pdf.slice(xref, xref + 4), 'xref');
});
test('several scans share a sheet', async () => {
  const pages = Array.from({ length: 5 }, () => jpeg(100, 130));
  assert.match(await make(pages, { perSheet: 2 }), /\/Count 3/);
  assert.match(await make(pages, { perSheet: 4 }), /\/Count 2/);
});
test('a password hides the title and image data', async () => {
  const pdf = await make([jpeg(100, 200)], { title: 'Secret', password: 'pä55' });
  assert.match(pdf, /\/Encrypt 4 0 R/);
  assert.ok(!pdf.includes('005300650063') && !pdf.includes('\xff\xd8\xff\xc0'));
});
