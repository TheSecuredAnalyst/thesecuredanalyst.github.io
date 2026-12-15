'use strict';
/* Bible 2027: small QR code encoder (byte mode, error correction level M, versions 1–15).
   Written for this page so no third-party script is loaded. qrMatrix(text) returns a square
   array of rows of 0/1; qrSvg(text) returns an <svg> element (no inline styles, CSP-safe).
   Layout rules follow ISO/IEC 18004; error correction block table checked against the
   reference qrcode library. */

const QR_BLOCKS = [ // level M per version: [count, total codewords, data codewords, ...]
  [1, 26, 16], [1, 44, 28], [1, 70, 44], [2, 50, 32], [2, 67, 43], [4, 43, 27], [4, 49, 31],
  [2, 60, 38, 2, 61, 39], [3, 58, 36, 2, 59, 37], [4, 69, 43, 1, 70, 44], [1, 80, 50, 4, 81, 51],
  [6, 58, 36, 2, 59, 37], [8, 59, 37, 1, 60, 38], [4, 64, 40, 5, 65, 41], [5, 65, 41, 5, 66, 42]];
const QR_ALIGN = [[], [6, 18], [6, 22], [6, 26], [6, 30], [6, 34], [6, 22, 38], [6, 24, 42], [6, 26, 46],
  [6, 28, 50], [6, 30, 54], [6, 32, 58], [6, 34, 62], [6, 26, 46, 66], [6, 26, 48, 70]];

const qrMatrix = (() => {
  const EXP = new Array(512), LOG = new Array(256);
  for (let i = 0, x = 1; i < 255; i++) { EXP[i] = x; LOG[x] = i; x <<= 1; if (x & 256) x ^= 0x11d; }
  for (let i = 255; i < 512; i++) EXP[i] = EXP[i - 255];
  const mul = (a, b) => (a && b ? EXP[LOG[a] + LOG[b]] : 0);
  function ecc(data, n) {
    let g = [1]; // generator polynomial, highest power first
    for (let i = 0; i < n; i++) {
      const ng = new Array(g.length + 1).fill(0);
      g.forEach((c, j) => { ng[j] ^= c; ng[j + 1] ^= mul(c, EXP[i]); });
      g = ng;
    }
    const r = new Array(n).fill(0);
    for (const d of data) {
      const f = d ^ r.shift(); r.push(0);
      for (let j = 0; j < n; j++) r[j] ^= mul(g[j + 1], f);
    }
    return r;
  }
  const bit = (v, i) => ((v >>> i) & 1) === 1;
  const MASKS = [(x, y) => (x + y) % 2 === 0, (x, y) => y % 2 === 0, x => x % 3 === 0, (x, y) => (x + y) % 3 === 0,
    (x, y) => (Math.floor(x / 3) + Math.floor(y / 2)) % 2 === 0, (x, y) => (x * y) % 2 + (x * y) % 3 === 0,
    (x, y) => ((x * y) % 2 + (x * y) % 3) % 2 === 0, (x, y) => ((x + y) % 2 + (x * y) % 3) % 2 === 0];

  return function (text) {
    const bytes = Array.from(new TextEncoder().encode(text));
    let v, blocks, cap;
    for (v = 1; v <= 15; v++) {
      const t = QR_BLOCKS[v - 1]; blocks = [];
      for (let i = 0; i < t.length; i += 3) for (let k = 0; k < t[i]; k++) blocks.push([t[i + 1], t[i + 2]]);
      cap = blocks.reduce((s, b) => s + b[1], 0);
      if (4 + (v < 10 ? 8 : 16) + bytes.length * 8 <= cap * 8) break;
    }
    if (v > 15) throw new Error('Text too long for a QR code');

    // Data bits: mode 0100 (byte), length, bytes, terminator, pad to bytes, pad codewords.
    const bits = [];
    const put = (val, n) => { for (let i = n - 1; i >= 0; i--) bits.push((val >>> i) & 1); };
    put(4, 4); put(bytes.length, v < 10 ? 8 : 16); bytes.forEach(b => put(b, 8));
    put(0, Math.min(4, cap * 8 - bits.length));
    while (bits.length % 8) bits.push(0);
    const data = [];
    for (let i = 0; i < bits.length; i += 8) data.push(bits.slice(i, i + 8).reduce((a, b) => (a << 1) | b, 0));
    for (let p = 0; data.length < cap; p++) data.push(p % 2 ? 0x11 : 0xec);

    // Split into blocks, add error correction, interleave.
    let off = 0; const dB = [], eB = [];
    for (const [tot, dc] of blocks) { const d = data.slice(off, off + dc); off += dc; dB.push(d); eB.push(ecc(d, tot - dc)); }
    const seq = [];
    for (let i = 0; i < Math.max(...dB.map(d => d.length)); i++) for (const d of dB) if (i < d.length) seq.push(d[i]);
    for (let i = 0; i < eB[0].length; i++) for (const e of eB) seq.push(e[i]);

    // Function patterns. M[y][x]; F marks modules that are not data.
    const n = 17 + 4 * v;
    const M = Array.from({ length: n }, () => new Array(n).fill(false));
    const F = Array.from({ length: n }, () => new Array(n).fill(false));
    const set = (x, y, dark) => { M[y][x] = dark; F[y][x] = true; };
    for (let i = 0; i < n; i++) { set(6, i, i % 2 === 0); set(i, 6, i % 2 === 0); }
    for (const [cx, cy] of [[3, 3], [n - 4, 3], [3, n - 4]]) {
      for (let dy = -4; dy <= 4; dy++) for (let dx = -4; dx <= 4; dx++) {
        const x = cx + dx, y = cy + dy, d = Math.max(Math.abs(dx), Math.abs(dy));
        if (x >= 0 && x < n && y >= 0 && y < n) set(x, y, d !== 2 && d !== 4);
      }
    }
    const A = QR_ALIGN[v - 1], na = A.length;
    for (let i = 0; i < na; i++) for (let j = 0; j < na; j++) {
      if ((i === 0 && j === 0) || (i === 0 && j === na - 1) || (i === na - 1 && j === 0)) continue;
      for (let dy = -2; dy <= 2; dy++) for (let dx = -2; dx <= 2; dx++) set(A[i] + dx, A[j] + dy, Math.max(Math.abs(dx), Math.abs(dy)) !== 1);
    }
    const drawFormat = mask => { // level M = 00
      const d = mask; let r = d;
      for (let i = 0; i < 10; i++) r = (r << 1) ^ ((r >>> 9) * 0x537);
      const b = ((d << 10) | r) ^ 0x5412;
      for (let i = 0; i <= 5; i++) set(8, i, bit(b, i));
      set(8, 7, bit(b, 6)); set(8, 8, bit(b, 7)); set(7, 8, bit(b, 8));
      for (let i = 9; i < 15; i++) set(14 - i, 8, bit(b, i));
      for (let i = 0; i < 8; i++) set(n - 1 - i, 8, bit(b, i));
      for (let i = 8; i < 15; i++) set(8, n - 15 + i, bit(b, i));
      set(8, n - 8, true);
    };
    drawFormat(0); // reserve the area
    if (v >= 7) {
      let r = v;
      for (let i = 0; i < 12; i++) r = (r << 1) ^ ((r >>> 11) * 0x1f25);
      const b = (v << 12) | r;
      for (let i = 0; i < 18; i++) { const a = n - 11 + (i % 3), c = Math.floor(i / 3); set(a, c, bit(b, i)); set(c, a, bit(b, i)); }
    }

    // Data in the zigzag order.
    let k = 0;
    for (let right = n - 1; right >= 1; right -= 2) {
      if (right === 6) right = 5;
      for (let vert = 0; vert < n; vert++) for (let j = 0; j < 2; j++) {
        const x = right - j, y = ((right + 1) & 2) === 0 ? n - 1 - vert : vert;
        if (!F[y][x] && k < seq.length * 8) { M[y][x] = bit(seq[k >>> 3], 7 - (k & 7)); k++; }
      }
    }

    // Pick the mask with the lowest penalty (runs, 2x2 blocks, finder look-alikes, balance).
    const penalty = G => {
      let p = 0, dark = 0;
      const lines = [...G, ...G[0].map((_, x) => G.map(r => r[x]))];
      for (const L of lines) {
        let run = 1;
        for (let i = 1; i <= L.length; i++) {
          if (i < L.length && L[i] === L[i - 1]) run++;
          else { if (run >= 5) p += run - 2; run = 1; }
        }
        const s = L.map(Number).join('');
        for (const pat of ['10111010000', '00001011101']) for (let i = s.indexOf(pat); i >= 0; i = s.indexOf(pat, i + 1)) p += 40;
      }
      for (let y = 0; y < n; y++) for (let x = 0; x < n; x++) {
        if (G[y][x]) dark++;
        if (x < n - 1 && y < n - 1 && G[y][x] === G[y][x + 1] && G[y][x] === G[y + 1][x] && G[y][x] === G[y + 1][x + 1]) p += 3;
      }
      return p + Math.floor(Math.abs(dark * 20 - n * n * 10) / (n * n)) * 10;
    };
    let best = null, bestP = Infinity;
    for (let m = 0; m < 8; m++) {
      for (let y = 0; y < n; y++) for (let x = 0; x < n; x++) if (!F[y][x] && MASKS[m](x, y)) M[y][x] = !M[y][x];
      drawFormat(m);
      const p = penalty(M);
      if (p < bestP) { bestP = p; best = M.map(r => r.map(Number)); }
      for (let y = 0; y < n; y++) for (let x = 0; x < n; x++) if (!F[y][x] && MASKS[m](x, y)) M[y][x] = !M[y][x];
    }
    return best;
  };
})();

function qrSvg(text, label) {
  const m = qrMatrix(text), n = m.length, q = 4, NS = 'http://www.w3.org/2000/svg';
  let d = '';
  for (let y = 0; y < n; y++) for (let x = 0; x < n; x++) if (m[y][x]) d += `M${x + q} ${y + q}h1v1h-1z`;
  const svg = document.createElementNS(NS, 'svg');
  svg.setAttribute('viewBox', `0 0 ${n + 2 * q} ${n + 2 * q}`);
  svg.setAttribute('class', 'qr');
  svg.setAttribute('role', 'img');
  svg.setAttribute('aria-label', label || 'QR code');
  svg.setAttribute('shape-rendering', 'crispEdges');
  const bg = document.createElementNS(NS, 'rect');
  bg.setAttribute('width', '100%'); bg.setAttribute('height', '100%'); bg.setAttribute('fill', '#ffffff');
  const p = document.createElementNS(NS, 'path');
  p.setAttribute('d', d); p.setAttribute('fill', '#0d1526');
  svg.append(bg, p);
  return svg;
}
