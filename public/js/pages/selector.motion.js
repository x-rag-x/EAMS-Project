/**
 * public/js/pages/selector.motion.js
 * How /home moves: pointer effects, the role strip's marker, cards dealt from the register, and a card growing into the
 * loader of the page it opens. Nothing here decides what is shown. With reduced motion every part is skipped.
 */
(function (global) {
  'use strict';

  var doc = global.document;
  var Loader = global.MusterLoader;
  var GROW_MS = 700;      // the card has filled the screen after this (hb-open in selector.css)
  var still = Loader.still;

  function px(v) { return Math.round(v * 10) / 10 + 'px'; }
  function setVars(el, vars) { Object.keys(vars).forEach(function (k) { el.style.setProperty(k, vars[k]); }); }
  function centre(b) { return { x: b.left + b.width / 2, y: b.top + b.height / 2 }; }

  // ── pointer: colour spreads from where it enters, buttons lean toward it, cards tilt ────────────

  function spread(el, e) {
    var b = el.getBoundingClientRect();
    setVars(el, { '--bx': px(e.clientX - b.left), '--by': px(e.clientY - b.top) });
  }
  function lean(el, e) {
    var b = el.getBoundingClientRect();
    setVars(el, { '--tx': (((e.clientX - b.left) / b.width - 0.5) * 12).toFixed(1) + 'px', '--ty': (((e.clientY - b.top) / b.height - 0.5) * 10).toFixed(1) + 'px' });
  }
  function tilt(el, e) {
    var b = el.getBoundingClientRect(), x = (e.clientX - b.left) / b.width, y = (e.clientY - b.top) / b.height;
    setVars(el, {
      '--ry': ((x - 0.5) * 12).toFixed(2) + 'deg', '--rx': ((0.5 - y) * 10).toFixed(2) + 'deg',
      '--mx': (x * 100).toFixed(1) + '%', '--my': (y * 100).toFixed(1) + '%',
      '--ax': ((x - 0.5) * 20).toFixed(1) + 'px', '--ay': ((y - 0.5) * 14).toFixed(1) + 'px'
    });
  }
  /** The register on the green panel opens a little further toward the pointer. */
  function openRegister(hero, e) {
    var b = hero.querySelector('.hb-reg').getBoundingClientRect(), c = centre(b);
    var t = Math.min(1, Math.max(0, (e.clientX - b.left) / b.width));
    var near = Math.max(0, 1 - Math.hypot(e.clientX - c.x, e.clientY - c.y) / 480);
    setVars(hero, { '--pl': ((36 * (1 - t) + 6) * near).toFixed(1) + 'deg', '--pr': (-(36 * t + 6) * near).toFixed(1) + 'deg' });
  }

  function wire(root) {
    root.addEventListener('mouseover', function (e) {
      var el = e.target.closest('.hb-btn,.hb-qa');
      if (el && !el.contains(e.relatedTarget)) spread(el, e);
    });
    root.addEventListener('mouseout', function (e) {
      var el = e.target.closest('.hb-btn,.hb-qa,.hb-card,.hb-hero');
      while (el) { // the pointer can leave a button and the panel around it at once
        if (!el.contains(e.relatedTarget)) {
          if (el.matches('.hb-btn,.hb-qa')) { spread(el, e); setVars(el, { '--tx': '0px', '--ty': '0px' }); }
          else if (el.matches('.hb-card')) setVars(el, { '--ry': '0deg', '--rx': '0deg', '--ax': '0px', '--ay': '0px' });
          else setVars(el, { '--pl': '0deg', '--pr': '0deg' });
        }
        el = el.parentElement && el.parentElement.closest('.hb-card,.hb-hero');
      }
    });
    root.addEventListener('mousemove', function (e) {
      if (still()) return;
      var button = e.target.closest('.hb-btn'), card = e.target.closest('.hb-card'), hero = e.target.closest('.hb-hero');
      if (button) lean(button, e);
      if (card) tilt(card, e);
      if (hero) openRegister(hero, e);
    });
  }

  // ── the marker behind the roles: its leading edge moves first, so it stretches and then catches up ─────────

  var lastX = null;
  function slideMarker(strip) {
    var on = strip.querySelector('[aria-pressed="true"]');
    if (!on || !on.offsetWidth) return;
    var x = on.offsetLeft;
    if (lastX !== null && x !== lastX) {
      var ahead = x > lastX;
      setVars(strip, { '--dl': ahead ? '.58s' : '.3s', '--dr': ahead ? '.3s' : '.58s' });
    }
    setVars(strip, { '--px': x + 'px', '--pr': strip.clientWidth - x - on.offsetWidth + 'px', '--py': on.offsetTop + 'px', '--ph': on.offsetHeight + 'px' });
    lastX = x;
  }

  // ── the deck: cards both roles share travel to their new place, new ones are dealt from the register ───────

  function spots(deck) {
    var at = {};
    deck.querySelectorAll('.hb-slot').forEach(function (el) { at[el.dataset.id] = el.getBoundingClientRect(); });
    return at;
  }
  function fly(deck, from) {
    if (still()) return;
    deck.querySelectorAll('.hb-slot').forEach(function (el) {
      var a = from[el.dataset.id], b = el.getBoundingClientRect();
      if (!a || !el.animate || Math.abs(a.left - b.left) + Math.abs(a.top - b.top) + Math.abs(a.width - b.width) < 2) return;
      el.animate([
        { transform: 'translate(' + px(a.left - b.left) + ',' + px(a.top - b.top) + ')', width: px(a.width), zIndex: 3 },
        { transform: 'none', width: px(b.width), zIndex: 3 }
      ], { duration: 780, easing: 'cubic-bezier(.35,1.2,.4,1)' });
    });
  }
  /** Deals the cards in `ids` out of the register, one after the other, starting after `wait` ms. */
  function deal(deck, register, ids, wait) {
    if (still() || !ids.length) return;
    var home = centre(register.getBoundingClientRect());
    var fresh = Array.from(deck.querySelectorAll('.hb-slot')).filter(function (el) { return ids.indexOf(el.dataset.id) > -1; });
    var places = fresh.map(function (el) { return centre(el.getBoundingClientRect()); });
    fresh.forEach(function (el, n) {
      setVars(el, {
        '--dx': Math.round(home.x - places[n].x) + 'px', '--dy': Math.max(-1000, Math.round(home.y - places[n].y)) + 'px',
        '--turn': n % 2 ? '24deg' : '-24deg', '--t': wait + n * 80 + 'ms'
      });
      el.classList.add('is-fresh');
      el.querySelector('.hb-card').classList.replace('live', 'play');
    });
    setTimeout(function () {
      fresh.forEach(function (el) {
        el.classList.remove('is-fresh');
        el.querySelector('.hb-card').classList.replace('play', 'live');
      });
    }, wait + fresh.length * 80 + 2100);
  }

  // ── opening: the card itself grows to fill the screen and becomes that page's loader ───────────────────

  var sheet = null, timer = null, moved = [];

  /** Everything else gives way as the card grows. */
  function part(host) {
    var c = centre(host.getBoundingClientRect());
    moved = Array.from(doc.querySelectorAll('.hb-slot,.hb-qa,.hb-hero')).filter(function (el) { return el.animate && !el.contains(host); }).map(function (el) {
      var b = centre(el.getBoundingClientRect()), dx = b.x - c.x, dy = b.y - c.y, far = Math.hypot(dx, dy) || 1, k = 36 + 110 * Math.exp(-far / 520);
      return el.animate([{ transform: 'none' }, { transform: 'translate(' + px(dx / far * k) + ',' + px(dy / far * k) + ') scale(.95)' }],
        { duration: 640, easing: 'cubic-bezier(.3,0,.1,1)', fill: 'forwards' });
    });
  }
  /** Moves `el` from where the card showed it (left, top, scale) to its place in the loader. */
  function settle(el, left, top, scale, delay) {
    if (!el || !el.animate) return;
    var b = el.getBoundingClientRect();
    el.animate([{ transformOrigin: '0 0', transform: 'translate(' + px(left - b.left) + ',' + px(top - b.top) + ') scale(' + scale + ')' }, { transformOrigin: '0 0', transform: 'none' }],
      { duration: 760, delay: delay, easing: 'cubic-bezier(.55,0,.12,1.1)', fill: 'backwards' });
  }

  function timetableSheet(card) {
    var html = '<div class="hb-lift">';
    if (card) {
      var art = card.art.getBoundingClientRect(), title = card.title.getBoundingClientRect();
      html += '<span class="hb-lift-art" style="left:' + px(art.left) + ';top:' + px(art.top) + ';width:' + px(art.width) + ';height:' + px(art.height) + '">' + card.art.innerHTML + '</span>' +
        '<span class="hb-ttl hb-lift-name" style="left:' + px(title.left) + ';top:' + px(title.top) + ';width:' + px(title.width + 2) + '">' + card.title.innerHTML + '</span>';
    }
    return html + '</div>'; // then the dark screen the timetable's own loader starts on
  }

  function reset() {
    clearTimeout(timer);
    moved.forEach(function (a) { a.cancel(); });
    moved = [];
    if (sheet) sheet.remove();
    sheet = null;
    doc.querySelectorAll('.hb-qa.is-done').forEach(function (el) { el.classList.remove('is-done'); });
  }

  /** Opens `href`, a page of workspace `id`. `el` is what was pressed. */
  function launch(id, href, el) {
    if (sheet) return;
    if (still()) { global.location.href = href; return; }
    var card = el.closest('.hb-card'), host = card || el.closest('.hb-qa') || el, b = host.getBoundingClientRect();
    var fromCard = el.classList.contains('hb-open');
    var face = fromCard ? { art: card.querySelector('.hb-art'), title: card.querySelector('.hb-ttl') } : null;
    var mode = fromCard ? 'card' : 'load';
    var place = face && { art: face.art.getBoundingClientRect(), title: face.title.getBoundingClientRect() };

    sheet = doc.createElement('div');
    sheet.setAttribute('role', 'status');
    sheet.setAttribute('aria-label', 'Opening ' + Loader.NAMES[id]);
    sheet.className = 'hb-sheet ws-' + id + (id === 'timetable' ? ' hb-sheet--tt' : ' plr pl-' + id + ' pl-' + mode);
    sheet.innerHTML = id === 'timetable' ? timetableSheet(face) : Loader.html(id);
    setVars(sheet, { '--ct': px(b.top), '--cr': px(global.innerWidth - b.right), '--cb': px(global.innerHeight - b.bottom), '--cl': px(b.left), '--w': '.2s' });
    part(host);
    doc.body.appendChild(sheet);
    if (place && id !== 'timetable') {
      var pic = sheet.querySelector('.pl-pic'), name = sheet.querySelector('.pl-name');
      var w = Math.min(place.art.width, place.art.height * 1.25); // the drawing keeps its 5:4 shape inside the space it gets
      settle(pic, place.art.right - w, place.art.top, w / pic.offsetWidth, 0);
      settle(name, place.title.left, place.title.top, 25 / parseFloat(global.getComputedStyle(name).fontSize), 30);
    }
    if (id !== 'timetable') Loader.handoff(id, mode, Date.now());
    timer = setTimeout(function () { global.location.href = href; }, GROW_MS);
  }

  global.addEventListener('pageshow', function (e) { if (e.persisted) reset(); }); // back to a page the browser kept
  doc.addEventListener('keydown', function (e) { if (e.key === 'Escape' && sheet) { reset(); global.stop(); } });

  global.MusterHomeMotion = { wire: wire, slideMarker: slideMarker, spots: spots, fly: fly, deal: deal, launch: launch, still: still };
})(window);
