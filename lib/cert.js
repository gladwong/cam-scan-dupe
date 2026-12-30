'use strict';
// Self-signed HTTPS certificate, built by hand so no openssl install is needed.
// iPhone Safari only exposes the live camera on HTTPS pages.
const crypto = require('crypto');
const fs = require('fs');
const net = require('net');
const path = require('path');

const DAY = 86400e3;

function der(tag, ...parts) {
  const body = Buffer.concat(parts);
  let len;
  if (body.length < 128) len = Buffer.from([body.length]);
  else {
    const bytes = [];
    for (let n = body.length; n > 0; n >>= 8) bytes.unshift(n & 255);
    len = Buffer.from([0x80 | bytes.length, ...bytes]);
  }
  return Buffer.concat([Buffer.from([tag]), len, body]);
}
const seq = (...p) => der(0x30, ...p);
const octets = (b) => der(0x04, b);
const TRUE = der(0x01, Buffer.from([0xff]));

function oid(str) {
  const [a, b, ...rest] = str.split('.').map(Number);
  const out = [a * 40 + b];
  for (const n of rest) {
    const chunk = [n & 127];
    for (let v = n >>> 7; v > 0; v >>>= 7) chunk.unshift((v & 127) | 128);
    out.push(...chunk);
  }
  return der(0x06, Buffer.from(out));
}

function utcTime(date) {
  const s = date.toISOString().replace(/[-:T]/g, '').slice(2, 14) + 'Z';
  return der(0x17, Buffer.from(s));
}

function createCert(hosts, now = Date.now()) {
  const { publicKey, privateKey } = crypto.generateKeyPairSync('ec', { namedCurve: 'P-256' });
  const algorithm = seq(oid('1.2.840.10045.4.3.2')); // ecdsa-with-SHA256
  const name = seq(der(0x31, seq(oid('2.5.4.3'), der(0x0c, Buffer.from('Cam Scan (local)')))));
  const serial = crypto.randomBytes(16);
  serial[0] = (serial[0] & 0x7f) | 0x40; // positive, no leading zero

  const san = hosts.map((h) =>
    net.isIPv4(h) ? der(0x87, Buffer.from(h.split('.').map(Number))) : der(0x82, Buffer.from(h)));
  const extensions = seq(
    seq(oid('2.5.29.19'), TRUE, octets(seq())), // basicConstraints: not a CA
    seq(oid('2.5.29.15'), TRUE, octets(der(0x03, Buffer.from([7, 0x80])))), // digitalSignature
    seq(oid('2.5.29.37'), octets(seq(oid('1.3.6.1.5.5.7.3.1')))), // serverAuth
    seq(oid('2.5.29.17'), octets(seq(...san))),
  );
  const tbs = seq(
    der(0xa0, der(0x02, Buffer.from([2]))),
    der(0x02, serial),
    algorithm,
    name,
    seq(utcTime(new Date(now - DAY)), utcTime(new Date(now + 396 * DAY))),
    name,
    publicKey.export({ type: 'spki', format: 'der' }),
    der(0xa3, extensions),
  );
  const signature = crypto.sign('sha256', tbs, privateKey);
  const cert = seq(tbs, algorithm, der(0x03, Buffer.from([0]), signature));
  return {
    key: privateKey.export({ type: 'pkcs8', format: 'pem' }),
    cert: `-----BEGIN CERTIFICATE-----\n${cert.toString('base64').match(/.{1,64}/g).join('\n')}\n-----END CERTIFICATE-----\n`,
  };
}

function covers(pem, hosts) {
  const x = new crypto.X509Certificate(pem);
  return Date.parse(x.validTo) > Date.now() + 7 * DAY &&
    hosts.every((h) => (net.isIPv4(h) ? x.checkIP(h) : x.checkHost(h)));
}

// Reuses the saved certificate until it nears expiry or the computer's address changes.
function loadCert(dir, hosts) {
  const file = path.join(dir, 'cert.json');
  try {
    const saved = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (covers(saved.cert, hosts)) return saved;
  } catch { /* missing or unreadable: make a new one */ }
  const fresh = createCert(hosts);
  fs.writeFileSync(file, JSON.stringify(fresh), { mode: 0o600 });
  return fresh;
}

module.exports = { createCert, loadCert };
