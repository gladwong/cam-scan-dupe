'use strict';
// Document detection, perspective correction and scan filters in plain JavaScript.
// Shared by the web worker and the Node tests. Images are { data: RGBA bytes, width, height };
// quads are four {x, y} points in order: top-left, top-right, bottom-right, bottom-left.
(function (root) {
  const DEG = Math.PI / 180;

  function blur(src, w, h, r) { // separable box blur with clamped edges
    const tmp = new Float32Array(w * h), out = new Float32Array(w * h), k = 1 / (2 * r + 1);
    const pass = (from, to, n, m, step, stride) => {
      for (let j = 0; j < m; j++) {
        const o = j * stride;
        let sum = 0;
        for (let i = -r; i <= r; i++) sum += from[o + Math.min(n - 1, Math.max(0, i)) * step];
        for (let i = 0; i < n; i++) {
          to[o + i * step] = sum * k;
          sum += from[o + Math.min(n - 1, i + r + 1) * step] - from[o + Math.max(0, i - r) * step];
        }
      }
    };
    pass(src, tmp, w, h, 1, w);
    pass(tmp, out, h, w, w, 1);
    return out;
  }

  // Thinned edge map. angle holds the gradient direction, pointing toward the brighter side.
  function findEdges({ data, width: w, height: h }) {
    const mag = new Float32Array(w * h), angle = new Float32Array(w * h);
    for (let c = 0; c < 3; c++) {
      let ch = new Float32Array(w * h);
      for (let i = 0; i < ch.length; i++) ch[i] = data[i * 4 + c];
      ch = blur(blur(ch, w, h, 1), w, h, 1);
      for (let y = 1; y < h - 1; y++) {
        for (let x = 1; x < w - 1; x++) {
          const i = y * w + x;
          const a = ch[i - w - 1], b = ch[i - w], d = ch[i - w + 1], e = ch[i - 1];
          const f = ch[i + 1], g = ch[i + w - 1], k = ch[i + w], l = ch[i + w + 1];
          const gx = (d + 2 * f + l - a - 2 * e - g) / 8, gy = (g + 2 * k + l - a - 2 * b - d) / 8;
          const m = Math.hypot(gx, gy);
          if (m > mag[i]) { mag[i] = m; angle[i] = Math.atan2(gy, gx); }
        }
      }
    }
    const sorted = Float32Array.from(mag).sort();
    const threshold = Math.max(1.5, sorted[Math.floor(sorted.length * 0.99)] * 0.12);
    const edge = new Uint8Array(w * h);
    for (let y = 1; y < h - 1; y++) {
      for (let x = 1; x < w - 1; x++) {
        const i = y * w + x;
        if (mag[i] < threshold) continue;
        const o = Math.round(Math.sin(angle[i])) * w + Math.round(Math.cos(angle[i]));
        if (mag[i] >= mag[i + o] && mag[i] > mag[i - o]) edge[i] = 1;
      }
    }
    return { edge, angle, w, h };
  }

  // Strongest straight lines, as x*cos(theta) + y*sin(theta) = rho.
  function findLines({ edge, angle, w, h }, limit) {
    const T = 180, R = Math.ceil(Math.hypot(w, h)) + 2, W = 2 * R + 1;
    const cos = [], sin = [];
    for (let t = 0; t < T; t++) { cos.push(Math.cos(t * DEG)); sin.push(Math.sin(t * DEG)); }
    const acc = new Float32Array(T * W);
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        const i = y * w + x;
        if (!edge[i]) continue;
        const t0 = Math.round(angle[i] / DEG);
        for (let d = -5; d <= 5; d++) {
          const t = (t0 + d + 360) % 180;
          const rho = Math.round(x * cos[t] + y * sin[t]) + R;
          acc[t * W + rho] += 1;
          acc[t * W + rho - 1] += 0.5;
          acc[t * W + rho + 1] += 0.5;
        }
      }
    }
    const lines = [];
    const minVotes = Math.min(w, h) * 0.15;
    while (lines.length < limit) {
      let best = 0, at = -1;
      for (let i = 0; i < acc.length; i++) if (acc[i] > best) { best = acc[i]; at = i; }
      if (best < minVotes) break;
      const t = Math.floor(at / W), rho = (at % W) - R;
      lines.push({ c: cos[t], s: sin[t], rho, t });
      for (let d = -7; d <= 7; d++) { // suppress near-duplicates
        let tt = t + d, r = rho;
        if (tt < 0) { tt += T; r = -rho; } else if (tt >= T) { tt -= T; r = -rho; }
        const from = Math.max(0, r + R - 5), to = Math.min(W - 1, r + R + 5);
        acc.fill(0, tt * W + from, tt * W + to + 1);
      }
    }
    return lines;
  }

  function intersect(a, b) {
    const det = a.c * b.s - a.s * b.c;
    if (Math.abs(det) < 1e-6) return null;
    return { x: (a.rho * b.s - b.rho * a.s) / det, y: (a.c * b.rho - b.c * a.rho) / det };
  }

  const dist = (a, b) => Math.hypot(a.x - b.x, a.y - b.y);

  function quadArea(q) {
    let s = 0;
    for (let i = 0; i < 4; i++) { const a = q[i], b = q[(i + 1) % 4]; s += a.x * b.y - b.x * a.y; }
    return s / 2;
  }

  function isConvex(q) { // clockwise on screen, every corner between roughly 40 and 140 degrees
    for (let i = 0; i < 4; i++) {
      const p = q[(i + 3) % 4], c = q[i], n = q[(i + 1) % 4];
      const ax = c.x - p.x, ay = c.y - p.y, bx = n.x - c.x, by = n.y - c.y;
      if (ax * by - ay * bx < 0.64 * Math.hypot(ax, ay) * Math.hypot(bx, by)) return false;
    }
    return true;
  }

  // How much of a side lies on real edges, and how often the inside is the brighter part.
  function sideSupport({ edge, angle, w, h }, a, b) {
    const len = dist(a, b), n = 32;
    const nx = -(b.y - a.y) / len, ny = (b.x - a.x) / len; // inward normal for clockwise quads
    let hits = 0, inward = 0;
    for (let i = 0; i < n; i++) {
      const f = (i + 0.5) / n, px = a.x + (b.x - a.x) * f, py = a.y + (b.y - a.y) * f;
      for (const o of [0, -1, 1, -2, 2]) {
        const x = Math.round(px + nx * o), y = Math.round(py + ny * o);
        if (x < 0 || y < 0 || x >= w || y >= h || !edge[y * w + x]) continue;
        const align = Math.cos(angle[y * w + x]) * nx + Math.sin(angle[y * w + x]) * ny;
        if (Math.abs(align) < 0.88) continue;
        hits++;
        if (align > 0) inward++;
        break;
      }
    }
    return { support: hits / n, inward: hits ? inward / hits : 0 };
  }

  // Least-squares fit of a side to the edge pixels beside it.
  function refineSide({ edge, angle, w, h }, a, b) {
    const len = dist(a, b), nx = -(b.y - a.y) / len, ny = (b.x - a.x) / len;
    let n = 0, sx = 0, sy = 0, sxx = 0, syy = 0, sxy = 0;
    for (let i = Math.ceil(len * 0.04); i < len * 0.96; i++) {
      const px = a.x + (b.x - a.x) * i / len, py = a.y + (b.y - a.y) * i / len;
      for (const o of [0, -1, 1, -2, 2, -3, 3]) {
        const x = Math.round(px + nx * o), y = Math.round(py + ny * o);
        if (x < 0 || y < 0 || x >= w || y >= h || !edge[y * w + x]) continue;
        if (Math.abs(Math.cos(angle[y * w + x]) * nx + Math.sin(angle[y * w + x]) * ny) < 0.88) continue;
        n++; sx += x; sy += y; sxx += x * x; syy += y * y; sxy += x * y;
        break;
      }
    }
    if (n < 10) return { c: nx, s: ny, rho: a.x * nx + a.y * ny };
    const mx = sx / n, my = sy / n;
    const dir = 0.5 * Math.atan2(2 * (sxy / n - mx * my), (sxx / n - mx * mx) - (syy / n - my * my));
    const c = -Math.sin(dir), s = Math.cos(dir);
    return { c, s, rho: mx * c + my * s };
  }

  // Finds the page in a small image (about 320 px on the long side works best).
  // Returns corners as 0..1 fractions of the image, or null when nothing looks like a page.
  function detectDocument(img) {
    const { width: w, height: h } = img;
    const map = findEdges(img);
    const lines = findLines(map, 28);
    const across = [], down = [];
    for (const l of lines) {
      const y = (l.rho - l.c * w / 2) / l.s, x = (l.rho - l.s * h / 2) / l.c;
      if (l.t > 40 && l.t < 140) across.push({ ...l, at: y });
      if (l.t < 50 || l.t > 130) down.push({ ...l, at: x });
    }
    across.sort((a, b) => a.at - b.at);
    down.sort((a, b) => a.at - b.at);

    const mx = w * 0.02, my = h * 0.02;
    const inside = (p) => p && p.x >= -mx && p.y >= -my && p.x <= w + mx && p.y <= h + my;
    let best = null, bestScore = 0;
    for (let t = 0; t < across.length; t++) for (let l = 0; l < down.length; l++) {
      const tl = intersect(across[t], down[l]);
      if (!inside(tl)) continue;
      for (let r = l + 1; r < down.length; r++) {
        const tr = intersect(across[t], down[r]);
        if (!inside(tr)) continue;
        for (let b = t + 1; b < across.length; b++) {
          const q = [tl, tr, intersect(across[b], down[r]), intersect(across[b], down[l])];
          if (!inside(q[2]) || !inside(q[3]) || !isConvex(q)) continue;
          const area = quadArea(q) / (w * h);
          if (area < 0.1) continue;
          const sizeScore = Math.pow(area, 0.6);
          if (sizeScore <= bestScore) continue;
          let total = 0, min = 1, inward = 0;
          for (let i = 0; i < 4; i++) {
            const s = sideSupport(map, q[i], q[(i + 1) % 4]);
            total += s.support / 4; inward += s.inward / 4; min = Math.min(min, s.support);
          }
          if (min < 0.4 || total < 0.62) continue;
          const score = Math.pow(total, 1.5) * sizeScore * (0.8 + 0.2 * inward);
          if (score > bestScore) { bestScore = score; best = q; }
        }
      }
    }
    if (!best) return null;
    const sides = best.map((p, i) => refineSide(map, p, best[(i + 1) % 4]));
    const refined = best.map((p, i) => {
      const r = intersect(sides[(i + 3) % 4], sides[i]);
      return r && dist(r, p) < 0.04 * Math.max(w, h) ? r : p;
    });
    // Pull corners in a hair so no sliver of the desk shows.
    const cx = refined.reduce((s, p) => s + p.x / 4, 0), cy = refined.reduce((s, p) => s + p.y / 4, 0);
    const inset = (v, c) => v + (c - v) * 0.008;
    const unit = (v) => Math.min(1, Math.max(0, v));
    return refined.map((p) => ({ x: unit((inset(p.x, cx) + 0.5) / w), y: unit((inset(p.y, cy) + 0.5) / h) }));
  }

  // Projective map from the unit square to a quad.
  function squareToQuad([p0, p1, p2, p3]) {
    const dx1 = p1.x - p2.x, dx2 = p3.x - p2.x, dy1 = p1.y - p2.y, dy2 = p3.y - p2.y;
    const sx = p0.x - p1.x + p2.x - p3.x, sy = p0.y - p1.y + p2.y - p3.y;
    const det = dx1 * dy2 - dx2 * dy1 || 1e-9;
    const g = (sx * dy2 - dx2 * sy) / det, h = (dx1 * sy - sx * dy1) / det;
    return [p1.x - p0.x + g * p1.x, p3.x - p0.x + h * p3.x, p0.x,
      p1.y - p0.y + g * p1.y, p3.y - p0.y + h * p3.y, p0.y, g, h];
  }

  // True width/height of the photographed rectangle, recovered from its perspective
  // (assumes square pixels and a lens centred on the image).
  function pageAspect(q, w, h) {
    const simple = (dist(q[0], q[1]) + dist(q[3], q[2])) / (dist(q[0], q[3]) + dist(q[1], q[2]));
    const m = squareToQuad(q.map((p) => ({ x: p.x - w / 2, y: p.y - h / 2 })));
    const [a, b, , d, e, , g, k] = m;
    if (Math.abs(g * k) < 1e-3) return simple; // nearly head-on: the lens cannot be recovered
    const f2 = -(a * b + d * e) / (g * k), size = Math.max(w, h);
    if (!(f2 > 0.25 * size * size && f2 < 9 * size * size)) return simple;
    const ratio = Math.sqrt(((a * a + d * d) / f2 + g * g) / ((b * b + e * e) / f2 + k * k));
    return ratio > simple / 1.6 && ratio < simple * 1.6 ? ratio : simple;
  }

  // Bicubic (Catmull-Rom) sampling: visibly crisper than bilinear for text.
  function warpSmooth(data, w, h, m, ow, oh) {
    const out = new Uint8ClampedArray(ow * oh * 4), wx = new Float32Array(4), wy = new Float32Array(4), xs = new Int32Array(4);
    const weights = (t, a) => {
      a[0] = ((-0.5 * t + 1) * t - 0.5) * t; a[1] = (1.5 * t - 2.5) * t * t + 1;
      a[2] = ((-1.5 * t + 2) * t + 0.5) * t; a[3] = (0.5 * t - 0.5) * t * t;
    };
    for (let y = 0, o = 0; y < oh; y++) for (let x = 0; x < ow; x++, o += 4) {
      const u = (x + 0.5) / ow, v = (y + 0.5) / oh, z = m[6] * u + m[7] * v + 1;
      const sx = Math.min(w - 1, Math.max(0, (m[0] * u + m[1] * v + m[2]) / z - 0.5));
      const sy = Math.min(h - 1, Math.max(0, (m[3] * u + m[4] * v + m[5]) / z - 0.5));
      const x0 = sx | 0, y0 = sy | 0;
      weights(sx - x0, wx); weights(sy - y0, wy);
      for (let i = 0; i < 4; i++) xs[i] = Math.min(w - 1, Math.max(0, x0 - 1 + i)) * 4;
      let r = 0, g = 0, b = 0;
      for (let j = 0; j < 4; j++) {
        const row = Math.min(h - 1, Math.max(0, y0 - 1 + j)) * w * 4;
        for (let i = 0; i < 4; i++) {
          const k = wx[i] * wy[j], p = row + xs[i];
          r += data[p] * k; g += data[p + 1] * k; b += data[p + 2] * k;
        }
      }
      out[o] = r; out[o + 1] = g; out[o + 2] = b; out[o + 3] = 255;
    }
    return out;
  }

  function warp(img, unitQuad, maxSide) {
    const { data, width: w, height: h } = img;
    const q = unitQuad.map((p) => ({ x: p.x * w, y: p.y * h }));
    const aspect = Math.min(20, Math.max(0.05, pageAspect(q, w, h)));
    const wide = Math.max(dist(q[0], q[1]), dist(q[3], q[2]));
    const tall = Math.max(dist(q[0], q[3]), dist(q[1], q[2]));
    let oh = Math.max(tall, wide / aspect), ow = oh * aspect;
    // Small captures are enlarged (up to 2x) so letters keep smooth edges when sharpened.
    const k = Math.min(2, Math.min(maxSide, Math.max(2000, ow, oh)) / Math.max(ow, oh));
    ow = Math.max(8, Math.round(ow * k)); oh = Math.max(8, Math.round(oh * k));
    const m = squareToQuad(q), out = new Uint8ClampedArray(ow * oh * 4);
    // When shrinking a lot, average several samples per pixel to keep text smooth.
    const shrink = Math.max(wide / ow, tall / oh), n = shrink > 1.4 ? Math.min(4, Math.ceil(shrink)) : 1, share = 1 / (n * n);
    if (n === 1) return { data: warpSmooth(data, w, h, m, ow, oh), width: ow, height: oh };
    for (let y = 0, o = 0; y < oh; y++) {
      for (let x = 0; x < ow; x++, o += 4) {
        let r = 0, g = 0, b = 0;
        for (let j = 0; j < n; j++) for (let i = 0; i < n; i++) {
          const u = (x + (i + 0.5) / n) / ow, v = (y + (j + 0.5) / n) / oh, z = m[6] * u + m[7] * v + 1;
          const sx = Math.min(w - 1.001, Math.max(0, (m[0] * u + m[1] * v + m[2]) / z - 0.5));
          const sy = Math.min(h - 1.001, Math.max(0, (m[3] * u + m[4] * v + m[5]) / z - 0.5));
          const x0 = sx | 0, y0 = sy | 0, fx = sx - x0, fy = sy - y0, p = (y0 * w + x0) * 4, d = p + w * 4;
          const A = (1 - fx) * (1 - fy), B = fx * (1 - fy), C = (1 - fx) * fy, D = fx * fy;
          r += data[p] * A + data[p + 4] * B + data[d] * C + data[d + 4] * D;
          g += data[p + 1] * A + data[p + 5] * B + data[d + 1] * C + data[d + 5] * D;
          b += data[p + 2] * A + data[p + 6] * B + data[d + 2] * C + data[d + 6] * D;
        }
        out[o] = r * share; out[o + 1] = g * share; out[o + 2] = b * share; out[o + 3] = 255;
      }
    }
    return { data: out, width: ow, height: oh };
  }

  function rotate(img, degrees) {
    if (!degrees) return img;
    const { width: w, height: h } = img, turn = degrees % 180 !== 0;
    const ow = turn ? h : w, oh = turn ? w : h;
    const src = new Uint32Array(img.data.buffer, img.data.byteOffset, w * h), out = new Uint32Array(w * h);
    for (let y = 0, i = 0; y < h; y++) for (let x = 0; x < w; x++, i++) {
      const at = degrees === 90 ? x * ow + (h - 1 - y) : degrees === 180 ? (h - 1 - y) * ow + (w - 1 - x) : (w - 1 - x) * ow + y;
      out[at] = src[i];
    }
    return { data: new Uint8ClampedArray(out.buffer), width: ow, height: oh };
  }

  // Coarse map of the blank-paper brightness, so shadows can be divided out.
  function paperMap(channel, w, h) {
    const cell = Math.max(1, Math.round(Math.max(w, h) / 120));
    const gw = Math.ceil(w / cell), gh = Math.ceil(h / cell);
    let grid = new Float32Array(gw * gh);
    const hist = new Uint16Array(256);
    for (let gy = 0; gy < gh; gy++) for (let gx = 0; gx < gw; gx++) {
      hist.fill(0);
      let n = 0;
      for (let y = gy * cell; y < Math.min(h, (gy + 1) * cell); y++)
        for (let x = gx * cell; x < Math.min(w, (gx + 1) * cell); x++) { hist[channel[y * w + x]]++; n++; }
      let v = 255;
      for (let left = n * 0.2; v > 0 && (left -= hist[v]) > 0;) v--; // 80th percentile
      grid[gy * gw + gx] = v;
    }
    // Grow bright areas over text and small pictures, then shrink back so shadow edges stay put.
    const r = 4;
    const spread = (src, dx, dy, pick, start) => {
      const out = new Float32Array(src.length);
      for (let y = 0; y < gh; y++) for (let x = 0; x < gw; x++) {
        let v = start;
        for (let i = -r; i <= r; i++) {
          const xx = x + i * dx, yy = y + i * dy;
          if (xx >= 0 && yy >= 0 && xx < gw && yy < gh) v = pick(v, src[yy * gw + xx]);
        }
        out[y * gw + x] = v;
      }
      return out;
    };
    grid = spread(spread(grid, 1, 0, Math.max, 0), 0, 1, Math.max, 0);
    grid = spread(spread(grid, 1, 0, Math.min, 255), 0, 1, Math.min, 255);
    grid = blur(grid, gw, gh, 1);
    return { grid, gw, gh, cell };
  }

  function flatten(channel, w, h) { // brightness relative to the paper, 0..~1.2
    const { grid, gw, gh, cell } = paperMap(channel, w, h), out = new Float32Array(w * h);
    for (let y = 0, i = 0; y < h; y++) {
      const gy = Math.min(gh - 1, Math.max(0, (y + 0.5) / cell - 0.5)), y0 = gy | 0, y1 = Math.min(gh - 1, y0 + 1), fy = gy - y0;
      for (let x = 0; x < w; x++, i++) {
        const gx = Math.min(gw - 1, Math.max(0, (x + 0.5) / cell - 0.5)), x0 = gx | 0, x1 = Math.min(gw - 1, x0 + 1), fx = gx - x0;
        const top = grid[y0 * gw + x0] * (1 - fx) + grid[y0 * gw + x1] * fx;
        const low = grid[y1 * gw + x0] * (1 - fx) + grid[y1 * gw + x1] * fx;
        out[i] = channel[i] / Math.max(40, top * (1 - fy) + low * fy);
      }
    }
    return out;
  }

  // Unsharp mask: boosts pen and print edges, ignoring faint paper grain.
  function sharpen(flat, w, h) {
    const calm = blur(flat, w, h, 1), r = Math.max(1, Math.round(Math.max(w, h) / 500));
    const soft = blur(blur(calm, w, h, r), w, h, r);
    for (let i = 0; i < flat.length; i++) {
      const d = calm[i] - soft[i];
      flat[i] = calm[i] + d * 2.5 * Math.min(1, Math.abs(d) / 0.06);
    }
    return flat;
  }

  const ramp = (v, lo, hi) => { const t = Math.min(1, Math.max(0, (v - lo) / (hi - lo))); return t * t * (3 - 2 * t); };
  const level = (v, lo, hi) => 255 * Math.min(1, Math.max(0, (v - lo) / (hi - lo)));

  function applyFilter(img, filter) {
    const { data, width: w, height: h } = img, n = w * h;
    if (filter === 'original') return img;
    const channel = new Uint8Array(n);
    if (filter === 'magic') {
      for (let c = 0; c < 3; c++) {
        for (let i = 0; i < n; i++) channel[i] = data[i * 4 + c];
        const flat = sharpen(flatten(channel, w, h), w, h);
        for (let i = 0; i < n; i++) data[i * 4 + c] = level(flat[i], 0.24, 0.9);
      }
      return img;
    }
    for (let i = 0; i < n; i++) channel[i] = 0.299 * data[i * 4] + 0.587 * data[i * 4 + 1] + 0.114 * data[i * 4 + 2];
    const flat = sharpen(flatten(channel, w, h), w, h);
    for (let i = 0; i < n; i++) {
      const v = filter === 'bw' ? 255 * ramp(flat[i], 0.5, 0.72) : level(flat[i], 0.18, 0.92);
      data[i * 4] = data[i * 4 + 1] = data[i * 4 + 2] = v;
    }
    return img;
  }

  function scan(img, { quad, rotation = 0, filter = 'magic', maxSide = 2400 }) {
    return applyFilter(rotate(warp(img, quad, maxSide), rotation), filter);
  }

  const api = { detectDocument, scan, warp, rotate, applyFilter, isConvex };
  if (typeof module !== 'undefined' && module.exports) module.exports = api; else root.CV = api;
})(typeof self !== 'undefined' ? self : this);
