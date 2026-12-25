/**
 * public/js/shared/pageLoader.shared.js
 * The page loader of every staff portal. Each one is the picture of its card on /home, brought to life.
 * Styles: pageLoader.css. The timetable has its own loader (ttLoader.shared.js).
 *
 * In a page, at the top of <body>, loaded synchronously so it is drawn on first paint:
 *   <div id="page-loader" class="plr pl-load pl-teacher ws-teacher" data-portal="teacher" role="status" aria-label="..."></div>
 *   <script src="/js/shared/pageLoader.shared.js"></script>
 *
 *   MusterLoader.done()        the page is ready: the loader opens onto it like a book. Safe to call more than once.
 *   MusterLoader.hide()        removes the loader at once (access denied, errors)
 *   MusterLoader.handoff(...)  /home calls it as it leaves, so the next page carries on with the same loader
 *   MusterLoader.html(id)      the markup inside a loader, for the one /home grows out of a card
 *
 * Safety: a hard timer removes the loader even if nobody calls done().
 */
(function (global) {
  'use strict';

  var doc = global.document;
  var KEY = 'muster_loader';          // sessionStorage: { id, mode, at } left by /home
  var SEEN = 'muster_loader_seen';
  var EXIT_MS = 1080;                 // length of .pl-out in pageLoader.css
  var SAFETY_MS = 20000;

  var NAMES = {
    teacher: 'Teacher Portal', controller: 'Controller Portal', admin: 'Admin Console', manage: 'Data & Exam Management',
    timetable: 'Timetable Management', share: 'Shared Timetables', bulk: 'Bulk Upload & Operations', export: 'Export & Report Center',
    control: 'Control Dashboard', settings: 'System Settings', logs: 'Activity Logs', rooms: 'Room & Board Manager',
    hostel: 'Hostel Management Portal'
  };

  // ── shapes ─────────────────────────────────────────────────────────────────

  // K dark, P white, T coral, S yellow, B blue, PK pink
  var K = '#15173D', P = '#FFFFFF', T = '#FF5B3D', S = '#FFC72E', B = '#2B3BF0', PK = '#FF9ECB';

  /** Rounded rectangle. */
  function rr(x, y, w, h, r) {
    return 'M' + (x + r) + ' ' + y + 'h' + (w - 2 * r) + 'a' + r + ' ' + r + ' 0 0 1 ' + r + ' ' + r + 'v' + (h - 2 * r) +
      'a' + r + ' ' + r + ' 0 0 1 -' + r + ' ' + r + 'h-' + (w - 2 * r) + 'a' + r + ' ' + r + ' 0 0 1 -' + r + ' -' + r +
      'v-' + (h - 2 * r) + 'a' + r + ' ' + r + ' 0 0 1 ' + r + ' -' + r + 'z';
  }
  /** Circle. */
  function cc(x, y, r) {
    return 'M' + (x - r) + ' ' + y + 'a' + r + ' ' + r + ' 0 1 0 ' + 2 * r + ' 0a' + r + ' ' + r + ' 0 1 0 -' + 2 * r + ' 0z';
  }
  /** Squares of a grid; list holds their [column, row]. */
  function cells(x, y, s, g, r, list) {
    return list.map(function (c) { return rr(x + c[0] * (s + g), y + c[1] * (s + g), s, s, r); }).join('');
  }
  function block(c, r) {
    return Array.from({ length: c * r }, function (_, i) { return [i % c, Math.floor(i / c)]; });
  }
  function tick(x, y) { return 'M' + (x + 8) + ' ' + (y + 15) + 'l5 6 8-12'; }
  function star(x, y, r) {
    return 'M' + x + ' ' + (y - r) + 'Q' + x + ' ' + y + ' ' + (x + r) + ' ' + y + 'Q' + x + ' ' + y + ' ' + x + ' ' + (y + r) +
      'Q' + x + ' ' + y + ' ' + (x - r) + ' ' + y + 'Q' + x + ' ' + y + ' ' + x + ' ' + (y - r) + 'z';
  }

  // ── the pictures ───────────────────────────────────────────────────────────
  // A loader is two stacks of parts: pic (the card's picture, on a 200 x 160 stage) and bg (the same idea, giant, behind it).
  // part: q(class, [x, y, w, h], shapes, delay in ms, number). shape: [path, fill, line colour, line width, class, background, corner, viewBox]

  function q(c, b, s, d, a) { return { c: c, b: b, s: s || [], d: d || 0, a: a || 0 }; }
  function bx(g, r, c) { return ['', 'none', 'none', 0, c || '', g, r]; }
  function ln(d, s, w, c, vb) { return [d, 'none', s, w, c || '', '', 0, vb]; }
  function fl(d, f, c, vb) { return [d, f, 'none', 0, c || '', '', 0, vb]; }
  function has(list, i, j) { return list.indexOf('' + i + j) > -1; }

  function person(fill, c) {
    return q('a-p ' + c, [54, 52, 94, 106], [fl('M54 158a47 47 0 0 1 94 0z', fill), fl(cc(101, 78, 26), fill, 'a-h')]);
  }
  function leaf(i, j, c) {
    var sheet = 'M28 56h146v78a18 18 0 0 1-18 18H46a18 18 0 0 1-18-18z';
    return q('m-leaf ' + c, [28, 56, 146, 96], [
      fl(sheet, P),
      fl(cells(45, 70, 17, 10, 5, block(5, 3)), '#BFE0F9'),
      fl(cells(45, 70, 17, 10, 5, [[i, j]]), T),
      ln('M' + (29 + 27 * i) + ' ' + (78 + 27 * j) + 'a24 24 0 1 0 48-1 24 22 0 0 0-46-6', T, 5, 'm-ring'),
      fl(sheet, '#CFE3F5', 'm-back')
    ]);
  }
  function logRow(n, len) {
    return q('l-r l-k' + n, [14, 126, 172, 24], [
      ln('M58 138h' + len, K, 13, 'l-n'), ln('M58 138h' + len, T, 13, 'l-o'),
      fl(cc(26, 138, 12), '#9AA0D6', 'l-d'), fl(cc(26, 138, 12), T, 'l-e')
    ]);
  }

  var DRAW = {
    teacher: function () {
      return {
        pic: block(5, 4).map(function (c) {
          var i = c[0], j = c[1], x = 14 + 36 * i, y = 8 + 36 * j;
          var on = [tick(x, y), 'none', K, 4.5, '', P, 8], off = bx('rgba(255,255,255,.36)', 8);
          return q('t-tile', [x, y, 29, 29], (i + j) % 2 ? [off, on] : [on, off], (i + j) * 75);
        }),
        bg: [['-5%', '-10%', 0], ['20%', '80%', 620], ['80%', '-13%', 430], ['91%', '38%', 860], ['-8%', '50%', 360], ['64%', '86%', 960], ['42%', '-18%', 240]]
          .map(function (t, i) { return q('zt', [t[0], t[1], '27cqmin', '27cqmin'], i % 2 ? [] : [ln(tick(0, 0), 'var(--c)', 4.5, '', '0 0 29 29')], t[2]); })
      };
    },
    controller: function () {
      return {
        pic: [[14, 46, K], [44, 74, K], [74, 58, T], [104, 102, K], [134, 86, K], [164, 128, K]]
          .map(function (b) { return q('c-bar', [b[0], 150 - b[1], 22, b[1]], [bx(b[2], 7)], Math.round((b[0] + 8) * 5.2)); })
          .concat([
            q('c-win', [3, 12, 180, 92], [ln('M10 72h22l14-34 20 46 18-32 16 14 20-46 16 20h40', P, 7, 'c-in')]),
            q('c-ring', [166, 30, 20, 20], [bx(P, '50%')]),
            q('c-dot', [2, 64, 16, 16], [bx(P, '50%')])
          ]),
        bg: [66, 48, 74, 56, 38, 26, 18, 22, 16, 30, 46, 70, 54, 78]
          .map(function (h, i) { return q('zc', [i * 7.25 + '%', 102 - h + '%', '4.6%', h + '%'], [], i * 68); })
      };
    },
    admin: function () {
      return {
        pic: [person('#9AD4FF', 'a-1'), person(PK, 'a-2'), person(S, 'a-0'), q('a-win', [83, 122, 38, 33], [ln('M88 138l10 11 18-21', K, 8, 'a-in')])],
        bg: [0, 1, 2, 3, 4, 5, 6].map(function (i) {
          return q('za', [i * 15 - 3.5 + '%', 'calc(100cqh - ' + (i % 2 ? 15 : 12) + 'cqw)', '17cqw', '20.8cqw'],
            [fl('M0 93a38 38 0 0 1 76 0z' + cc(38, 21, 21), 'var(--s1)', '', '0 0 76 93')], i * 170);
        })
      };
    },
    manage: function () {
      return {
        pic: [q('', [28, 16, 146, 136], [bx(P, 18), fl('M28 57v-23a18 18 0 0 1 18-18h110a18 18 0 0 1 18 18v23z', K)]),
          leaf(2, 1, 'm-3'), leaf(1, 0, 'm-2'), leaf(3, 2, 'm-1'), leaf(2, 1, 'm-0')],
        bg: [q('zm', ['0%', '0%', '100%', '100%'], [bx('rgba(255,255,255,.34)', 0, 'zml')])]
      };
    },
    share: function () {
      return {
        pic: [
          q('s-a', [16, 30, 98, 116], [bx(P, 16), ln('M34 58h50M34 80h34', '#FFB48F', 8)]),
          q('s-b', [88, 12, 98, 116], [bx(K, 16)]),
          q('s-dot', [110, 80, 64, 64], [bx(T, '50%'), ln('M128 106h28', P, 6, 's-t1'), ln('M128 120h16', P, 6, 's-t2')])
        ],
        bg: [['-7%', '6%', -14, 0], ['9%', '62%', 9, 500], ['82%', '-9%', 12, 260], ['88%', '46%', -8, 760], ['64%', '80%', 16, 1000], ['30%', '-24%', -10, 620]]
          .map(function (t, i) { return q('zs' + (i % 2 ? ' zsb' : ''), [t[0], t[1], '33cqmin', '40cqmin'], [], t[3], t[2]); })
      };
    },
    bulk: function () {
      return {
        pic: [5, 4, 3, 2, 1, 0].map(function (n) { return q('b-s b-k' + n, [48, 4, 104, 26], [bx(n % 2 ? T : P, 8)]); })
          .concat([q('b-tray', [14, 88, 172, 70], [ln('M22 96v34a20 20 0 0 0 20 20h116a20 20 0 0 0 20-20V96', K, 15)])]),
        bg: block(14, 1).map(function (n) {
          var i = n[0], c = i % 7, far = c % 3 === 1, time = far ? 9.4 : 5.8 + (c * 1.3) % 2.2;
          return q('zb' + (far ? ' zbs' : ''), [c * 14.6 - 1 + (far ? 2 : 0) + '%', '-14cqh', far ? '8cqw' : '12.4cqw', far ? '2.6cqw' : '4cqw'], [],
            -Math.round((((c * 0.37) % 1) + (i > 6 ? 0.5 : 0)) * time * 1000), time);
        })
      };
    },
    export: function () {
      return {
        pic: [
          q('e-page', [34, 8, 104, 134], [bx(P, 14), ln('M54 40h64', '#B5A3F5', 9, 'e-l1'), ln('M54 62h64', '#B5A3F5', 9, 'e-l2'), ln('M54 84h38', '#B5A3F5', 9, 'e-l3')]),
          q('e-disc', [105, 75, 74, 74], [bx(K, '50%'), ln('M142 92v36M126 114l16 16 16-16', S, 8, 'e-arr')])
        ],
        bg: [0, 1, 2, 3, 4].map(function (i) { return q('ze', ['8%', i * 20 - 6 + '%', '84cqw', '24cqw'], [ln('M4 4L50 24L96 4', 'var(--s1)', 5, '', '0 0 100 28.6')], i * 230); })
      };
    },
    control: function () {
      var arc = 'M30 130a70 70 0 0 1 140 0';
      return {
        pic: [
          q('', [18, 48, 164, 94], [ln(arc, 'rgba(255,255,255,.22)', 23)]),
          q('', [18.5, 118.5, 23, 23], [bx(PK, '50%')]),
          q('o-win', [18.5, 48.5, 163, 81.5], [ln(arc, PK, 23, 'o-arc', '18.5 48.5 163 163')]),
          q('o-pulse', [85, 111, 30, 30], [bx('rgba(255,255,255,.55)', '50%')]),
          q('o-nd', [94, 76, 45, 56], [ln('M100 126L133 82', P, 11)]),
          q('o-hub', [85, 111, 30, 30], [bx(P, '50%')])
        ],
        bg: [[62, 'zo1', 'M10 50a40 40 0 1 1 40 40'], [86, 'zo2', 'M50 8a42 42 0 1 1-42 42'], [112, 'zo3', 'M92 50a42 42 0 1 1-72-29']].map(function (o) {
          var at = 'calc(50% - ' + o[0] / 2 + 'cqmin)';
          return q('zo ' + o[1], [at, at, o[0] + 'cqmin', o[0] + 'cqmin'], [ln(o[2], 'var(--s1)', 560 / o[0], '', '0 0 100 100')]);
        })
      };
    },
    settings: function () {
      var pic = [], bg = [];
      [[34, 120, T], [82, 68, P], [130, 146, B]].forEach(function (r, i) {
        pic.push(q('g-win', [15, r[0] - 7, 170, 14], [bx(K, 0, 'g-b g-b' + i)], i * 150), q('g-k g-k' + i, [r[1] - 20, r[0] - 20, 40, 40], [bx(r[2], '50%')], i * 150));
      });
      [[9, 22, 0], [29, 70, 300], [71, 34, 600], [91, 62, 900]].forEach(function (r, i) {
        bg.push(q('zg', ['-6%', r[0] - 3 + '%', '112%', '6cqh']), q('zk zk' + (i % 2), [r[1] + '%', 'calc(' + r[0] + '% - 7.5cqh)', '15cqh', '15cqh'], [], r[2]));
      });
      return { pic: pic, bg: bg };
    },
    logs: function () {
      var lines = [0, 1].map(function (h) {
        return [62, 38, 84, 50, 72, 30, 90, 56, 44, 78].map(function (w, i) {
          return rr(0, i * 10 + h * 100 + 2.6, 4.8, 4.8, 2.3) + rr(8, i * 10 + h * 100 + 3, w, 4, 1.9);
        }).join('');
      }).join('');
      return {
        pic: [logRow(4, 96), logRow(3, 122), logRow(2, 88), logRow(1, 108), logRow(0, 62)],
        bg: [q('zl', ['4cqw', '0%', 'max(92cqw, 104cqh)', 'calc(max(92cqw, 104cqh)*2)'], [fl(lines, 'var(--s2)', '', '0 0 100 200')])]
      };
    },
    rooms: function () {
      var lit = [[0, 1], [6, 0], [7, 2], [1, 3], [5, 4], [2, 0], [0, 4], [7, 5], [3, 5], [1, 7], [6, 8]];
      return {
        pic: [q('', [18, 12, 116, 142], [bx(K, 14), fl(cells(34, 28, 22, 11, 5, block(3, 3)), '#3A3E78')])]
          .concat(block(3, 3).map(function (c) {
            return q('r-w ' + (has(['00', '21', '10', '02'], c[0], c[1]) ? 'r-on' : 'r-off'), [34 + 33 * c[0], 28 + 33 * c[1], 22, 22], [bx(S, 5)], ((c[0] * 2 + c[1] * 3) % 5) * 130);
          }), [
            q('', [122.5, 56.5, 61, 97], [bx('#FFD97A', 10), fl(rr(132, 76, 41, 29, 4), K, 'r-tv'), ln('M152.5 107v13M142 122h21', K, 4)]),
            q('r-door', [122, 56, 62, 98], [bx(P, 10), fl(cc(138, 108, 5), T)])
          ]),
        bg: [q('zr', ['0%', '0%', '100cqw', '220cqw'], [fl(cells(2.25, 2.25, 8, 4.5, 1.8, block(8, 17)), 'var(--s2)', '', '0 0 100 220')])]
          .concat(lit.map(function (c, n) { return q('zw', [2.25 + 12.5 * c[0] + 'cqw', 2.25 + 12.5 * c[1] + 'cqw', '8cqw', '8cqw'], [], (n * 7 % 11) * 330); }))
      };
    },
    hostel: function () {
      var stars = [[30, 22, 13, 0], [66, 6, 9, 700], [98, 26, 11, 1500], [160, 108, 12, 1100], [186, 130, 8, 400]];
      var windows = [[4, 16], [20.5, 9], [24.5, 14], [33.5, 17], [62, 11], [70.5, 6], [75, 11], [70.5, 16], [89, 17], [94, 22]];
      var sky = [[7, 12], [17, 34], [26, 9], [36, 24], [47, 7], [58, 18], [67, 40], [76, 10], [84, 30], [93, 16], [11, 58], [90, 54]];
      var town = rr(-2, 12, 17, 20, 1.6) + rr(17, 5, 13, 26, 1.6) + rr(32, 15, 19, 16, 1.6) + rr(53, 9, 12, 22, 1.6) + rr(67, 2, 15, 30, 1.6) + rr(84, 13, 19, 20, 1.6);
      return {
        pic: [q('', [18, 48, 118, 106], [bx('#4A5CE0', 14), fl(cells(36, 64, 21, 10, 5, block(3, 2)), '#2B3A9E')])]
          .concat(block(3, 2).map(function (c) {
            return q('h-w ' + (has(['10', '01', '20'], c[0], c[1]) ? 'h-on' : 'h-off') + ' h-n' + (c[1] * 3 + c[0]), [36 + 31 * c[0], 64 + 31 * c[1], 21, 21], [bx(S, 5)]);
          }), [
            q('', [66, 126, 22, 28], [bx(P, 6)]),
            q('h-moon', [120, 8, 76, 76], [fl('M158 12a34 34 0 1 0 32 46 28 28 0 0 1-32-46z', S)])
          ], stars.map(function (s) { return q('h-star', [s[0] - s[2], s[1] - s[2], 2 * s[2], 2 * s[2]], [fl(star(s[0], s[1], s[2]), P)], s[3]); })),
        bg: [q('zh', ['0%', 'calc(100cqh - 27cqw)', '100cqw', '27cqw'], [fl(town, 'var(--s1)', '', '0 0 100 27')])]
          .concat(windows.map(function (c, n) { return q('zv', [c[0] + 'cqw', 'calc(100cqh - ' + (27 - c[1]) + 'cqw)', '2.3cqw', '2.3cqw'], [], (n * 3 % 10) * 420); }),
            sky.map(function (c, n) { var size = 3.4 + n % 3 * 1.3 + 'cqmin'; return q('h-star', [c[0] + '%', c[1] + '%', size, size], [fl(star(5, 5, 5), 'rgba(255,255,255,.8)', '', '0 0 10 10')], n * 5 % 12 * 210); }))
      };
    }
  };

  // ── markup (every value below comes from this file) ─────────────────────────

  function r2(v) { return Math.round(v * 100) / 100; }
  function pc(v, of) { return typeof v === 'number' ? r2(v / of * 100) + '%' : v; }

  function partHtml(a) {
    var x = a.b[0], y = a.b[1], w = a.b[2], h = a.b[3], num = typeof x === 'number';
    var style = 'left:' + pc(x, 200) + ';top:' + pc(y, 160) + ';width:' + pc(w, 200) + ';height:' + pc(h, 160) +
      ';--d:' + a.d + 'ms;--a:' + a.a + ';--fx:' + (num ? r2(100 - x - w / 2) : 0) + ';--fy:' + (num ? r2(88 - y - h / 2) : 0);
    return '<span class="plq ' + a.c + '" style="' + style + '">' + a.s.map(function (k) {
      var corner = typeof k[6] === 'number' ? (k[6] ? 'calc(var(--u)*' + k[6] + ')' : '0') : k[6];
      var box = k[7] || (num ? [x, y, w, h].join(' ') : '0 0 100 100');
      return '<svg class="' + k[4] + '" viewBox="' + box + '" style="background:' + (k[5] || 'none') + ';border-radius:' + corner + '">' +
        (k[0] ? '<path d="' + k[0] + '" fill="' + k[1] + '" stroke="' + k[2] + '" stroke-width="' + k[3] + '" stroke-linecap="round" stroke-linejoin="round"></path>' : '') + '</svg>';
    }).join('') + '</span>';
  }

  /** A name as words of letters, so a long one only breaks between words. */
  function nameHtml(name) {
    var i = 0;
    return name.split(' ').map(function (word) {
      return '<span class="pl-wd">' + word.split('').map(function (t) { return '<span style="--i:' + (i++) + '">' + (t === '&' ? '&amp;' : t) + '</span>'; }).join('') + '</span>';
    }).join('');
  }

  var MARK = (function () {
    var left = '<svg viewBox="416 584 607.5 961"><polygon points="444,612.1 963,936.4 963,1517 444,1517" fill="#FFFFFF" stroke="#FFFFFF" stroke-width="56" stroke-linejoin="round"></polygon><path class="ink" d="M576 1108.5H831M576 1300.5H831" stroke="#66BB6A" stroke-width="74" stroke-linecap="round"></path></svg>';
    var right = '<svg viewBox="1023.5 584 607.5 961"><polygon points="1603,612.1 1084,936.4 1084,1517 1603,1517" fill="#A5D6A7" stroke="#A5D6A7" stroke-width="56" stroke-linejoin="round"></polygon><path class="ink" d="M1213 1212 1318 1346 1495 1085" fill="none" stroke="#1B5E20" stroke-width="90" stroke-linecap="round" stroke-linejoin="round"></path></svg>';
    return '<div class="plm"><span class="mk-b"><span class="mk-p">' + left + '</span><span class="mk-p mk-r">' + right + '</span><span class="mk-p mk-t">' + right + left + '</span></span><span class="mk-w">Muster</span></div>';
  })();
  var HALVES = '<span class="pl-h pl-hl"><span class="pl-ln"></span><span class="pl-ln"></span></span><span class="pl-h pl-hr"><span class="pl-tk"><svg viewBox="1160 1035 390 365"><path d="M1213 1212 1318 1346 1495 1085" fill="none" stroke="#0C3311" stroke-width="90" stroke-linecap="round" stroke-linejoin="round"></path></svg></span></span>';

  function html(id) {
    var draw = DRAW[id]();
    return '<div class="pl-b" aria-hidden="true">' + HALVES +
      '<div class="pl-bg">' + draw.bg.map(partHtml).join('') + '</div>' +
      '<div class="pl-mid"><div class="pl-pic' + (id === 'admin' || id === 'share' ? ' pl-3d' : '') + '">' + draw.pic.map(partHtml).join('') + '</div>' +
      '<p class="pl-name">' + nameHtml(NAMES[id]) + '</p></div>' + MARK + '</div>';
  }

  // ── this page's loader ─────────────────────────────────────────────────────

  function store(key, value) {
    try {
      if (value === undefined) return global.sessionStorage.getItem(key);
      if (value === null) global.sessionStorage.removeItem(key);
      else global.sessionStorage.setItem(key, value);
    } catch (e) { /* storage blocked: the loader just plays from the start */ }
    return null;
  }
  function still() { return !!(global.matchMedia && global.matchMedia('(prefers-reduced-motion: reduce)').matches); }

  /** /home is leaving with this loader on screen since `at` (ms). mode: 'card' or 'load', as in pageLoader.css. */
  function handoff(id, mode, at) { store(KEY, JSON.stringify({ id: id, mode: mode, at: at })); }

  function takeHandoff(id) {
    var left = null;
    try { left = JSON.parse(store(KEY) || 'null'); } catch (e) { left = null; }
    store(KEY, null);
    var age = left ? Date.now() - left.at : -1;
    return left && left.id === id && age >= 0 && age < 10000 ? { mode: left.mode, age: age } : null;
  }

  var host = doc.querySelector('#page-loader[data-portal]');
  var gone = !host;
  var leaving = false;
  var started = Date.now();
  var introMs = 0;

  function teardown() {
    if (gone) return;
    gone = true;
    if (host.parentNode) host.parentNode.removeChild(host);
    if (typeof global.flushToastQueue === 'function') global.flushToastQueue(); // messages held back while it covered the page
  }

  /** Nobody said the page is ready: show what there is rather than a loader that never ends. */
  function giveUp() {
    if (gone || leaving) return;
    var shell = doc.getElementById('app-shell');
    if (shell) shell.classList.add('vis');
    teardown();
  }

  function done() {
    if (gone || leaving) return;
    leaving = true;
    // let the picture finish coming together first; a loader cut off half way looks broken
    setTimeout(function () {
      host.classList.add('pl-out', 'loader-fade'); // loader-fade: toast.js reads it as "the loader is leaving"
      setTimeout(teardown, still() ? 220 : EXIT_MS);
    }, Math.max(0, introMs - (Date.now() - started)));
  }

  (function start() {
    if (gone) return;
    var id = host.getAttribute('data-portal');
    if (!DRAW[id]) { teardown(); return; }
    var from = takeHandoff(id);
    var seen = store(SEEN) === '1';
    store(SEEN, '1');
    if (from) {
      // carry on exactly where /home left off
      host.classList.remove('pl-load');
      host.classList.add('pl-' + from.mode, 'pl-cont');
      if (from.mode === 'card') host.style.setProperty('--go', (0.84 - from.age / 1000) + 's');
      else host.style.setProperty('--w', (0.2 - from.age / 1000) + 's');
      introMs = from.mode === 'card' ? 0 : 1550 - from.age;
    } else {
      if (seen) host.style.setProperty('--w', '-.35s'); // later pages of a visit start with the register already up
      introMs = seen ? 1000 : 1350;
    }
    if (still()) introMs = 0;
    host.innerHTML = html(id);
    setTimeout(giveUp, SAFETY_MS);
  })();

  global.MusterLoader = { done: done, hide: teardown, handoff: handoff, html: html, still: still, NAMES: NAMES,
    shapes: { rr: rr, cc: cc, cells: cells, block: block, tick: tick } };
})(window);
