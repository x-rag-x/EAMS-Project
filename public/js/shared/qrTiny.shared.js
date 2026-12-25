/**
 * public/js/shared/qrTiny.shared.js
 * Draws a QR code on the device itself (byte mode, level L or M, up to version 25), so a phone or a teacher's
 * screen can show one with no network. Compared with the server's QR library in tests/01-unit/qr-tiny.test.js.
 *   MusterQr.svg(text, { level: 'M', size: 300 }) -> '<svg ...>'
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.MusterQr = factory();
}(typeof self !== 'undefined' ? self : this, function () {
  'use strict';
  // Index 0 is unused; one entry per version 1 to 25 (ISO 18004, table 9)
  var EC_PER_BLOCK = {
    L: [0, 7, 10, 15, 20, 26, 18, 20, 24, 30, 18, 20, 24, 26, 30, 22, 24, 28, 30, 28, 28, 28, 28, 30, 30, 26],
    M: [0, 10, 16, 26, 18, 24, 16, 18, 22, 22, 26, 30, 22, 22, 24, 24, 28, 28, 26, 26, 26, 26, 28, 28, 28, 28]
  };
  var BLOCKS = {
    L: [0, 1, 1, 1, 1, 1, 2, 2, 2, 2, 4, 4, 4, 4, 4, 6, 6, 6, 6, 7, 8, 8, 9, 9, 10, 12],
    M: [0, 1, 1, 1, 2, 2, 4, 4, 4, 5, 5, 5, 8, 9, 9, 10, 10, 11, 13, 14, 16, 17, 17, 18, 20, 21]
  };
  var MAX_VERSION = 25;

  // Galois field used by the error correction
  var EXP = [], LOG = [];
  for (var i = 0, x = 1; i < 255; i++) { EXP[i] = x; LOG[x] = i; x <<= 1; if (x & 256) x ^= 285; }
  function mul(a, b) { return a && b ? EXP[(LOG[a] + LOG[b]) % 255] : 0; }

  function divisor(degree) {
    var out = [1];
    for (var d = 0; d < degree; d++) {
      var next = out.concat(0);
      for (var k = 0; k < out.length; k++) next[k + 1] ^= mul(out[k], EXP[d]);
      out = next;
    }
    return out.slice(1);
  }
  function remainder(data, div) {
    var out = div.map(function () { return 0; });
    data.forEach(function (b) {
      var f = b ^ out.shift(); out.push(0);
      div.forEach(function (c, k) { out[k] ^= mul(c, f); });
    });
    return out;
  }

  /** All bits that are not finder, timing, alignment, format or version marks. */
  function rawBits(v) {
    var n = (16 * v + 128) * v + 64;
    if (v >= 2) { var a = Math.floor(v / 7) + 2; n -= (25 * a - 10) * a - 55; if (v >= 7) n -= 36; }
    return n;
  }
  function dataBytes(v, level) { return Math.floor(rawBits(v) / 8) - EC_PER_BLOCK[level][v] * BLOCKS[level][v]; }

  function utf8(text) { return Array.from(unescape(encodeURIComponent(text)), function (c) { return c.charCodeAt(0); }); }

  function codewords(bytes, v, level) {
    var bits = [], cap = dataBytes(v, level) * 8;
    function put(val, len) { for (var b = len - 1; b >= 0; b--) bits.push((val >>> b) & 1); }
    put(4, 4); put(bytes.length, v < 10 ? 8 : 16); bytes.forEach(function (b) { put(b, 8); });
    put(0, Math.min(4, cap - bits.length)); while (bits.length % 8) bits.push(0);
    for (var pad = 236; bits.length < cap; pad ^= 253) put(pad, 8);
    var data = []; for (var i = 0; i < bits.length; i += 8) data.push(parseInt(bits.slice(i, i + 8).join(''), 2));

    var total = Math.floor(rawBits(v) / 8), n = BLOCKS[level][v], ec = EC_PER_BLOCK[level][v];
    var shortCount = n - total % n, shortLen = Math.floor(total / n) - ec, div = divisor(ec), blocks = [], at = 0;
    for (var k = 0; k < n; k++) {
      var d = data.slice(at, at + shortLen + (k < shortCount ? 0 : 1)); at += d.length;
      blocks.push({ d: d, e: remainder(d, div) });
    }
    var out = [];
    for (var c = 0; c <= shortLen; c++) blocks.forEach(function (b) { if (c < b.d.length) out.push(b.d[c]); });
    for (var q = 0; q < ec; q++) blocks.forEach(function (b) { out.push(b.e[q]); });
    return out;
  }

  function alignAt(v) {
    if (v === 1) return [];
    var n = Math.floor(v / 7) + 2, step = Math.ceil((v * 4 + 4) / (n * 2 - 2)) * 2, out = [6];
    for (var p = v * 4 + 10; out.length < n; p -= step) out.splice(1, 0, p);
    return out;
  }
  var MASKS = [
    function (x, y) { return (x + y) % 2; }, function (x, y) { return y % 2; }, function (x) { return x % 3; },
    function (x, y) { return (x + y) % 3; }, function (x, y) { return (Math.floor(x / 3) + Math.floor(y / 2)) % 2; },
    function (x, y) { return x * y % 2 + x * y % 3; }, function (x, y) { return (x * y % 2 + x * y % 3) % 2; },
    function (x, y) { return ((x + y) % 2 + x * y % 3) % 2; }
  ];

  /** @returns {{ version:number, size:number, rows:number[][] }} 1 is dark */
  function make(text, level, forceMask) {
    level = level === 'M' ? 'M' : 'L';
    var bytes = utf8(text), v = 1;
    while (v <= MAX_VERSION && 4 + (v < 10 ? 8 : 16) + bytes.length * 8 > dataBytes(v, level) * 8) v++;
    if (v > MAX_VERSION) throw new Error('Too long for a QR code');
    var size = v * 4 + 17, m = [], fixed = [];
    for (var r = 0; r < size; r++) { m.push(new Array(size).fill(0)); fixed.push(new Array(size).fill(0)); }
    function set(x, y, on) { if (x < 0 || y < 0 || x >= size || y >= size) return; m[y][x] = on ? 1 : 0; fixed[y][x] = 1; }

    for (var t = 0; t < size; t++) { set(6, t, t % 2 === 0); set(t, 6, t % 2 === 0); }
    [[3, 3], [size - 4, 3], [3, size - 4]].forEach(function (c) {
      for (var dy = -4; dy <= 4; dy++) for (var dx = -4; dx <= 4; dx++) { var d = Math.max(Math.abs(dx), Math.abs(dy)); set(c[0] + dx, c[1] + dy, d !== 2 && d !== 4); }
    });
    var al = alignAt(v), last = al.length - 1;
    al.forEach(function (ay, a) {
      al.forEach(function (ax, b) {
        if ((a === 0 && b === 0) || (a === 0 && b === last) || (a === last && b === 0)) return;
        for (var dy = -2; dy <= 2; dy++) for (var dx = -2; dx <= 2; dx++) set(ax + dx, ay + dy, Math.max(Math.abs(dx), Math.abs(dy)) !== 1);
      });
    });
    function format(mask) {
      var d = (level === 'L' ? 1 : 0) << 3 | mask, rem = d;
      for (var i = 0; i < 10; i++) rem = (rem << 1) ^ ((rem >>> 9) * 0x537);
      var f = (d << 10 | rem) ^ 0x5412, bit = function (i) { return (f >>> i) & 1; };
      for (var a = 0; a <= 5; a++) set(8, a, bit(a));
      set(8, 7, bit(6)); set(8, 8, bit(7)); set(7, 8, bit(8));
      for (var b = 9; b < 15; b++) set(14 - b, 8, bit(b));
      for (var c = 0; c < 8; c++) set(size - 1 - c, 8, bit(c));
      for (var e = 8; e < 15; e++) set(8, size - 15 + e, bit(e));
      set(8, size - 8, 1);
    }
    format(0);
    if (v >= 7) {
      var rem = v; for (var i = 0; i < 12; i++) rem = (rem << 1) ^ ((rem >>> 11) * 0x1F25);
      var info = v << 12 | rem;
      for (var k = 0; k < 18; k++) { var on = (info >>> k) & 1, p = size - 11 + k % 3, q = Math.floor(k / 3); set(p, q, on); set(q, p, on); }
    }

    var words = codewords(bytes, v, level), n = 0;
    for (var right = size - 1; right >= 1; right -= 2) {
      if (right === 6) right = 5;
      for (var vert = 0; vert < size; vert++) for (var j = 0; j < 2; j++) {
        var x = right - j, y = ((right + 1) & 2) === 0 ? size - 1 - vert : vert;
        if (!fixed[y][x] && n < words.length * 8) { m[y][x] = (words[n >>> 3] >>> (7 - (n & 7))) & 1; n++; }
      }
    }
    function flip(mask) { for (var y = 0; y < size; y++) for (var x = 0; x < size; x++) if (!fixed[y][x] && MASKS[mask](x, y) === 0) m[y][x] ^= 1; }

    var best = forceMask;
    if (best === undefined) {
      var low = Infinity;
      for (var mk = 0; mk < 8; mk++) { flip(mk); format(mk); var s = score(m, size); if (s < low) { low = s; best = mk; } flip(mk); }
    }
    flip(best); format(best);
    return { version: v, size: size, mask: best, rows: m };
  }

  function score(m, size) {
    var s = 0, dark = 0, line = function (get) {
      for (var a = 0; a < size; a++) {
        var run = 0, was = -1, text = '';
        for (var b = 0; b < size; b++) { var c = get(a, b); text += c; if (c === was) { run++; if (run === 5) s += 3; else if (run > 5) s++; } else { run = 1; was = c; } }
        for (var at = 0; at + 11 <= size; at++) { var w = text.substr(at, 11); if (w === '10111010000' || w === '00001011101') s += 40; }
      }
    };
    line(function (a, b) { return m[a][b]; }); line(function (a, b) { return m[b][a]; });
    for (var y = 0; y < size; y++) for (var x = 0; x < size; x++) {
      dark += m[y][x];
      if (x && y && m[y][x] === m[y][x - 1] && m[y][x] === m[y - 1][x] && m[y][x] === m[y - 1][x - 1]) s += 3;
    }
    return s + Math.floor(Math.abs(dark * 20 - size * size * 10) / (size * size)) * 10;
  }

  function svg(text, opts) {
    opts = opts || {};
    var q = make(text, opts.level), edge = 2, path = '';
    q.rows.forEach(function (row, y) {
      for (var x = 0; x < q.size; x++) if (row[x]) { var w = 1; while (row[x + w]) w++; path += 'M' + (x + edge) + ' ' + (y + edge) + 'h' + w + 'v1h-' + w + 'z'; x += w; }
    });
    var side = q.size + edge * 2, px = opts.size || 300;
    return '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ' + side + ' ' + side + '" width="' + px + '" height="' + px + '" shape-rendering="crispEdges" role="img" aria-label="QR code"><path fill="#fff" d="M0 0h' + side + 'v' + side + 'H0z"/><path fill="#000" d="' + path + '"/></svg>';
  }

  return { make: make, svg: svg };
}));
