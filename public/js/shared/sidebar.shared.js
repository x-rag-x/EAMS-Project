/**
 * public/js/shared/sidebar.shared.js
 * Behaviour of the shared Muster sidebar (open drawer, 70px rail, selected-tab pill) and account menu.
 * It never creates or re-orders nav items: pages and guard.js keep owning them. It only adds the rail
 * tooltip and dot to each item, and follows whichever item the page marks act / active / on.
 * No inline handlers (student.html runs with script-src-attr 'none'), and user data goes in with textContent.
 */
/* global getUserRoleCategory */ // js/core/session.js, loaded first where present
(function () {
  'use strict';

  var STORE_KEY = 'muster_sb_collapsed';
  var ACTIVE = ['act', 'active', 'on'];
  var config = { profile: null, home: null, logout: null, notifications: null };
  var navs = [];
  var ripFlip = false;
  var SHORTCUT_PAGE_ROUTES = {
    selector: '/home',
    teacher: '/teacher',
    controller: '/controller',
    admin: '/admin',
    control: '/control',
    manage: '/manage',
    timetable: '/timetable/dashboard',
    'timetable-share': '/timetable/share',
    bulk: '/bulk',
    export: '/export',
    logs: '/logs',
    rooms: '/rooms',
    settings: '/settings',
    hostel: '/hostel'
  };
  var SHORTCUT_SETTING_KEYS = {
    selector: 'pageSelector',
    teacher: 'pageTeachers',
    controller: 'pageController',
    control: 'pageControl',
    manage: 'pageManage',
    timetable: 'pageTimeTable',
    'timetable-share': 'pageTimeTable',
    bulk: 'pageBulk',
    export: 'pageExport',
    logs: 'pageLogs',
    rooms: 'pageRooms',
    hostel: 'pageHostel'
  };

  // ── pure rules (tests/sidebar.test.js) ─────────────────────────────────────

  function badgeKind(text) {
    var t = String(text || '').trim();
    if (!t) return '';
    if (/^\d+\+?$/.test(t)) return parseInt(t, 10) > 0 ? 'count' : '';
    return 'tag';
  }

  /** What the rail shows for one item: tooltip text, tooltip tag, red dot. */
  function tipParts(label, badges, opts) {
    var o = opts || {};
    var text = String(label || '').trim();
    var tag = '';
    var dot = false;
    (badges || []).forEach(function (raw) {
      var value = String(raw || '').trim();
      var kind = badgeKind(value);
      if (kind === 'count') {
        text += ' · ' + value;
        if (o.countDots !== false) dot = true;
      } else if (kind === 'tag') {
        tag = value;
        if (o.live) dot = true;
      }
    });
    return { text: text, tag: tag, dot: dot };
  }

  function initial(name) {
    var words = String(name || '').trim().split(/\s+/).filter(function (w) {
      return w && !/^(dr|prof|mr|mrs|ms|er)\.?$/i.test(w);
    });
    return words.length ? words[0].charAt(0).toUpperCase() : '?';
  }

  function isAdmin(user) {
    if (!user) return false;
    return typeof isAdminUser === 'function' ? isAdminUser(user) : ['admin', 'sudo'].indexOf(user.role) !== -1;
  }

  function accessFlags() {
    var live = window.Guard && window.Guard.access && window.Guard.access.flags;
    if (live) return live;
    try {
      return JSON.parse(sessionStorage.getItem('eams_access') || '{}').flags || null;
    } catch (e) {
      return null;
    }
  }

  function isTtCoordinator(user) {
    return Boolean(user.isTimeTableCoordinator || user.isTTC || (Array.isArray(user.specials) && user.specials.some(function (s) {
      return s && s.option === 'isTimeTableCoordinator' && s.value !== false;
    })));
  }

  /** The only role names the account row shows: Sudo Admin, Super Admin, TT Coor, Teacher, Student. */
  function roleLabel(user) {
    if (!user) return '';
    if (user.role === 'student') return 'Student';
    var flags = accessFlags() || {};
    var known = Object.keys(flags).length > 0;
    // the server's access flags decide; the cached user is only a fallback until they arrive
    var category = !known && typeof getUserRoleCategory === 'function' ? getUserRoleCategory(user) : '';
    if (flags.isSudo || category === 'sudo') return 'Sudo Admin';
    if (flags.isSuper || category === 'super') return 'Super Admin';
    if (flags.isPrincipal || user.isPrincipal || user.role === 'principal') return 'Principal';
    if (flags.isActingHod || user.isActingHod) return 'Acting HOD';
    if (flags.isHod || user.isHod || user.role === 'hod') return 'HOD';
    if (flags.isTimeTableCoordinator || isTtCoordinator(user)) return 'TT Coor';
    return 'Teacher';
  }

  /** Only a plain local page name may be used as a landing (never a URL from storage). */
  function localPage(value) {
    return /^[a-z0-9_-]+\.html(\?[a-z0-9_=&%-]*)?$/i.test(String(value || '')) ? value : '';
  }

  function accessLanding() {
    var live = window.Guard && window.Guard.access && window.Guard.access.landing;
    if (localPage(live)) return live;
    try {
      return localPage(JSON.parse(sessionStorage.getItem('eams_access') || '{}').landing);
    } catch (e) {
      return '';
    }
  }

  function isSelectorHidden() {
    var pub = window._pubSettings || (window.Guard && window.Guard.publicSettings);
    var p = pub && pub.pages && pub.pages.pageSelector;
    return p === false || String(p || '').toLowerCase() === 'hidden';
  }

  function homeTarget(user) {
    if (!user) return '/index.html';
    if (user.role === 'student') return '/student';
    if (isAdmin(user)) return isSelectorHidden() ? '/admin' : '/home';
    var landing = accessLanding();
    // the server still names landings by file (teacher.html); navigate to the new address (URL plan Task 4)
    if (landing) {
      if (isSelectorHidden() && (landing === 'selector.html' || landing === '/home')) {
        return '/teacher';
      }
      return window.MusterRoute ? window.MusterRoute.toAddress(landing) : landing;
    }
    if (user.role === 'teacher') return '/teacher';
    return '/index.html';
  }

  function profileTarget(user) {
    if (!user) return '/index.html';
    if (user.role === 'teacher') return '/teacher/profile';
    if (user.role === 'student') return '/student/profile';
    if (isAdmin(user)) return '/admin/profile';
    return '/teacher/profile';
  }

  function currentAccessObj() {
    if (window.Guard && window.Guard.access) return window.Guard.access;
    try {
      return JSON.parse(sessionStorage.getItem('eams_access') || 'null');
    } catch (e) {
      return null;
    }
  }

  function currentPubSettings() {
    return window._pubSettings || (window.Guard && window.Guard.publicSettings) || null;
  }

  function shortcutTarget(user, accessObj, pubSettings) {
    if (!user || user.role === 'student' || user.role === 'board') return null;
    var acc = accessObj || currentAccessObj() || {};
    var pub = pubSettings || currentPubSettings() || {};
    var sc = (user.preferences && user.preferences.profileShortcut) ||
      (acc.user && acc.user.preferences && acc.user.preferences.profileShortcut) || null;
    if (!sc || typeof sc !== 'object') return null;
    var label = String(sc.label || '').trim().slice(0, 20);
    var page = String(sc.page || '').trim().toLowerCase();
    if (!label || !page || !SHORTCUT_PAGE_ROUTES[page]) return null;

    var flags = acc.flags || {};
    var pages = acc.pages || user.pages || {};
    var isSudo = Boolean(flags.isSudo || (typeof isSudoAdmin === 'function' && isSudoAdmin(user)));
    var settingKey = SHORTCUT_SETTING_KEYS[page];
    if (settingKey && pub && pub.pages) {
      var st = pub.pages[settingKey];
      if (st === false || String(st || '').toLowerCase() === 'hidden') return null;
      if (!isSudo && String(st || '').toLowerCase() === 'disabled') return null;
    }

    var isWarden = Boolean(user.isWarden || (Array.isArray(user.specials) && user.specials.some(function (s) {
      return s && s.option === 'isWarden' && s.value !== false && s.value !== 'false';
    })));
    var isHodRole = Boolean(flags.isHod || flags.isPrincipal || user.isHOD || user.isHod || user.isPrincipal);
    var hasPagesMap = Object.keys(pages).length > 0;
    var allowed = false;
    if (isSudo) {
      allowed = page !== 'timetable-share';
    } else if (page === 'hostel') {
      allowed = Boolean(pages.hostel || isWarden);
    } else if (page === 'timetable') {
      allowed = Boolean(pages.timetable || isTtCoordinator(user));
    } else if (page === 'controller') {
      allowed = Boolean(pages.controller || isHodRole);
    } else if (hasPagesMap) {
      allowed = Boolean(pages[page]);
    } else {
      allowed = page === 'teacher' || page === 'selector';
    }
    if (!allowed) return null;

    var href = SHORTCUT_PAGE_ROUTES[page];
    if (page === 'timetable' && pages.timetable && pages.timetable.via === 'share:edit') {
      href = '/timetable/grid';
    }
    return { label: label, page: page, href: href };
  }

  /** Item height and gap that let every rail icon show: 42px, shrinking to 28px in short windows. */
  function fitItems(available, count, breaks) {
    var gap = 2;
    var height = Math.floor((available - (count - 1 + breaks) * gap) / count);
    if (height < 34) { gap = 0; height = Math.floor(available / count); }
    return { height: Math.max(28, Math.min(42, height)), gap: gap };
  }

  // ── helpers ────────────────────────────────────────────────────────────────

  function currentUserData() {
    return typeof getUser === 'function' ? getUser() : null;
  }

  function each(list, fn) { Array.prototype.forEach.call(list, fn); }

  function all(selector, root) { return Array.prototype.slice.call((root || document).querySelectorAll(selector)); }

  function isPhone() { return window.matchMedia('(max-width: 768px)').matches; }

  /** Closed, or on its way there. */
  function isCollapsed() { return isRail() || document.documentElement.classList.contains('msb-closing'); }

  /** The rail's layout is in place. */
  function isRail() { return document.documentElement.classList.contains('msb-collapsed') && !isPhone(); }

  function setClass(el, name, on) {
    if (el.classList.contains(name) !== !!on) el.classList.toggle(name, !!on);
  }

  function setAttr(el, name, value) {
    if (value === null) { if (el.hasAttribute(name)) el.removeAttribute(name); }
    else if (el.getAttribute(name) !== value) el.setAttribute(name, value);
  }

  function setText(el, value) {
    if (el.textContent !== value) el.textContent = value;
  }

  function create(tag, className) {
    var el = document.createElement(tag);
    el.className = className;
    el.setAttribute('aria-hidden', 'true');
    return el;
  }

  function child(parent, className) {
    var found = null;
    each(parent.children, function (c) { if (!found && c.classList.contains(className)) found = c; });
    return found;
  }

  // ── nav: tooltips, dots, sections, pill ────────────────────────────────────

  function ownDisplayShown(el) {
    return !el.hidden && getComputedStyle(el).display !== 'none';
  }

  /** Shown, including every wrapper up to the track (a folded or hidden group hides its items). */
  function shownInTrack(el, track) {
    for (var node = el; node && node !== track; node = node.parentElement) {
      if (!ownDisplayShown(node)) return false;
    }
    return true;
  }

  function isActive(item) {
    return ACTIVE.some(function (name) { return item.classList.contains(name); });
  }

  function decorate(state, item) {
    var ico = item.querySelector('.msb-ico');
    var lbl = item.querySelector('.msb-lbl');
    var label = (lbl ? lbl.textContent : item.textContent).replace(/\s+/g, ' ').trim();
    var live = false;
    var texts = [];
    var kinds = [];
    var locked = false;
    all('.msb-badge, .muster-lock-pill', item).forEach(function (badge) {
      var shown = !badge.hidden && badge.style.display !== 'none';
      var text = shown ? badge.textContent.trim() : '';
      var kind = badgeKind(text);
      var isLockPill = badge.classList.contains('muster-lock-pill');
      if (badge.classList.contains('live')) live = true;
      if (!isLockPill) setClass(badge, 'msb-badge--tag', kind === 'tag');
      else if (text) locked = true;
      if (text) {
        texts.push(text);
        if (!isLockPill && kind) kinds.push(kind);
      }
    });
    setClass(item, 'msb-has-tag', kinds.indexOf('tag') !== -1);
    setClass(item, 'msb-has-count', kinds.indexOf('tag') === -1 && kinds.length > 0 && !locked);
    setClass(item, 'msb-has-lock', locked);

    var parts = tipParts(label, texts, { countDots: state.countDots, live: live });

    var tip = child(item, 'msb-tip');
    if (!tip) {
      tip = create('span', 'msb-tip');
      tip.appendChild(document.createElement('span'));
      var tag = document.createElement('em');
      tag.className = 'msb-tip-tag';
      tip.appendChild(tag);
      item.appendChild(tip);
    }
    setText(tip.firstChild, parts.text);
    setText(tip.lastChild, parts.tag);
    setAttr(tip.lastChild, 'hidden', parts.tag ? null : '');

    if (ico) {
      var dot = child(ico, 'msb-dot');
      if (!dot) { dot = create('span', 'msb-dot'); ico.appendChild(dot); }
    }
    setClass(item, 'msb-has-dot', parts.dot);

    // The visible label is invisible (not removed) in the rail, so it stays the accessible name.
  }

  /** A section label with no item left under it is hidden, and the first visible one gets no top gap. */
  function refreshSections(state) {
    var firstSeen = false;
    var anyItemBefore = false;
    all('.msb-sec, .msb-item', state.track).forEach(function (node) {
      if (node.classList.contains('msb-item')) {
        if (shownInTrack(node, state.track)) anyItemBefore = true;
        return;
      }
      var empty = true;
      // stop at the next label, whether it is a sibling or sits inside a wrapper (teacher advisor / role tools)
      for (var next = node.nextElementSibling; next && !next.classList.contains('msb-sec') && !next.querySelector('.msb-sec'); next = next.nextElementSibling) {
        var items = next.classList.contains('msb-item') ? [next] : all('.msb-item', next);
        if (items.some(ownDisplayShown)) { empty = false; break; }
      }
      setClass(node, 'msb-sec--empty', empty);
      var visible = !empty && shownInTrack(node.parentElement, state.track);
      var first = visible && !firstSeen && !anyItemBefore;
      if (visible) firstSeen = true;
      setClass(node, 'msb-sec--first', first);
    });
  }

  function offsetWithin(el, ancestor) {
    var y = 0;
    for (var node = el; node && node !== ancestor; node = node.offsetParent) y += node.offsetTop;
    return y;
  }

  /** The rail's icon size. 42px and 2px are what the stylesheet uses by itself, so those are not written. */
  function setRailSize(state, size) {
    var style = state.aside.style;
    function put(name, value, usual) {
      if (!size || value === usual) { if (style.getPropertyValue(name)) style.removeProperty(name); }
      else if (style.getPropertyValue(name) !== value + 'px') style.setProperty(name, value + 'px');
    }
    put('--msb-item-h', size && size.height, 42);
    put('--msb-gap', size && size.gap, 2);
  }

  function fitRail(state) {
    var available = state.nav ? state.nav.clientHeight - 20 : 0; // 10px above the first icon, 10px below the last
    var count = all('.msb-item', state.track).filter(function (item) { return shownInTrack(item, state.track); }).length;
    if (!isRail() || available <= 0 || !count) { setRailSize(state, null); return; }
    var breaks = all('.msb-sec', state.track).filter(function (sec) { return shownInTrack(sec, state.track); }).length;
    state.railSize = fitItems(available, count, breaks);
    setRailSize(state, state.railSize);
  }

  function movePill(state, item) {
    var pill = state.pill;
    if (!pill) return;
    if (!item || !item.offsetHeight) {
      setClass(pill, 'msb-pill--off', true);
      state.lastTop = null;
      return;
    }
    var top = offsetWithin(item, state.track);
    var bottom = state.track.offsetHeight - top - item.offsetHeight;
    var jump = state.lastTop === null;
    setClass(pill, 'msb-pill--jump', jump);
    if (!jump && top !== state.lastTop) setClass(pill, 'go-up', top < state.lastTop);
    pill.style.top = top + 'px';
    pill.style.bottom = bottom + 'px';
    if (jump) void pill.offsetHeight; // place without animating before transitions come back
    setClass(pill, 'msb-pill--off', false);
    if (top !== state.lastTop) keepInView(state, top, item.offsetHeight);
    state.lastTop = top;
  }

  /** A long nav scrolls on short screens: bring a newly selected item into it (never scrolls the page). */
  function keepInView(state, top, height) {
    var nav = state.nav;
    if (!nav || nav.scrollHeight <= nav.clientHeight + 1) return;
    var y = state.track.offsetTop + top;
    if (y < nav.scrollTop) nav.scrollTop = Math.max(0, y - 40);
    else if (y + height > nav.scrollTop + nav.clientHeight) nav.scrollTop = y + height - nav.clientHeight + 12;
  }

  function activeItem(state) {
    return all('.msb-item', state.track).filter(function (item) { return isActive(item) && shownInTrack(item, state.track); })[0] || null;
  }

  function refresh(state) {
    if (motion && activeItem(state) !== state.current) settle(); // another tab was picked while the sidebar was moving
    if (state.observer) state.observer.disconnect();

    all('.sb-item', state.track).forEach(function (item) { setClass(item, 'msb-item', true); });
    all('.msb-item', state.track).forEach(function (item) {
      var on = isActive(item);
      setClass(item, 'msb-on', on);
      if (on) setAttr(item, 'aria-current', 'page');
      else if (item.getAttribute('aria-current') === 'page') item.removeAttribute('aria-current');
      decorate(state, item);
    });
    place(state);
    watch(state);
  }

  /** What depends on the layout: the gaps between sections, the size of the rail icons, the pill. */
  function place(state) {
    refreshSections(state);
    fitRail(state);
    state.current = activeItem(state);
    movePill(state, state.current);

    if (state.nav) {
      var overflows = isRail() && state.track.offsetHeight + 10 > state.nav.clientHeight + 1 && state.nav.clientHeight > 0;
      setClass(state.nav, 'msb-scroll', overflows);
    }
    state.size = sizeOf(state);
  }

  function sizeOf(state) {
    return [state.track, state.nav].map(function (el) { return el ? el.clientWidth + 'x' + el.clientHeight : ''; }).join(' ');
  }

  function watch(state) {
    if (!state.observer) return;
    state.observer.takeRecords();
    state.observer.observe(state.track, {
      subtree: true, childList: true, characterData: true,
      attributes: true, attributeFilter: ['class', 'style', 'hidden']
    });
  }

  function refreshAll() { navs.forEach(refresh); }

  function placeTip(item) {
    var tip = child(item, 'msb-tip');
    if (!tip || !isRail()) return;
    var rect = item.getBoundingClientRect();
    tip.style.left = (rect.right + 14) + 'px';
    tip.style.top = (rect.top + rect.height / 2) + 'px';
  }

  function ripple(item) {
    ripFlip = !ripFlip;
    item.classList.remove('msb-rip-a', 'msb-rip-b');
    item.classList.add(ripFlip ? 'msb-rip-a' : 'msb-rip-b');
  }

  function initNav(aside) {
    var track = aside.querySelector('.msb-track');
    if (!track) return;
    var state = {
      aside: aside,
      track: track,
      nav: aside.querySelector('.msb-nav'),
      pill: track.querySelector('.msb-pill'),
      countDots: aside.getAttribute('data-msb-count-dots') !== 'off',
      lastTop: null,
      current: null, // the selected item the pill is on
      size: '',
      railSize: null, // icon height and gap that fit this window
      folded: [], // while opening or closing: the pieces that move, and what puts them where the rail has them
      ghosts: [],
      panel: null,
      observer: null
    };
    navs.push(state);

    if (typeof MutationObserver === 'function') {
      state.observer = new MutationObserver(function () { refresh(state); });
    }
    if (typeof ResizeObserver === 'function') {
      // also covers the first paint of shells that start hidden behind a loader
      var sizes = new ResizeObserver(function () { if (!motion && sizeOf(state) !== state.size) refresh(state); });
      sizes.observe(track);
      if (state.nav) sizes.observe(state.nav); // the room left for icons changes with the window height
    }

    function itemFrom(event) {
      var item = event.target.closest && event.target.closest('.msb-item');
      return item && aside.contains(item) ? item : null;
    }
    track.addEventListener('pointerover', function (e) { if (e.pointerType !== 'mouse') return; var item = itemFrom(e); if (item) placeTip(item); });
    track.addEventListener('pointerdown', function (e) { var item = itemFrom(e); if (item) ripple(item); });
    // capture phase: pages may stop propagation in their own handlers
    track.addEventListener('click', function (e) {
      if (itemFrom(e) && isPhone()) setDrawer(false);
    }, true);
    aside.addEventListener('transitionend', function (e) {
      if (e.target === state.panel && e.propertyName === 'transform') settle(); // the panel has arrived
    });

    refresh(state);
  }

  // ── opening and closing (wide windows) ─────────────────────────────────────
  // The layout is switched once. After that the pieces only glide to it (css/sidebar.css, "opening and closing"),
  // which needs no page layout, so a heavy page cannot make the sidebar stutter.
  // On <html>: msb-collapsed = the rail is in place, msb-closing = on its way there, neither = the drawer.

  var CONTENT = '.mc, .app > .main, .bulk-app .main'; // what sits beside the sidebar, and takes --sb-w
  var motion = null; // { timer } while the sidebar is opening or closing
  var ownResize = false;

  function rectOf(el) { return el && el.getClientRects().length ? el.getBoundingClientRect() : null; }

  /** How far the middle of a is from the middle of b. */
  function between(a, b) {
    if (!a || !b) return { x: 0, y: 0 };
    return { x: a.left + a.width / 2 - b.left - b.width / 2, y: a.top + a.height / 2 - b.top - b.height / 2 };
  }

  function rowsOf(state) { return all('.msb-sec, .msb-item', state.track); }

  /** Where every piece is in the layout that is showing now. */
  function measure(state) {
    return {
      aside: rectOf(state.aside),
      track: rectOf(state.track),
      pill: rectOf(state.pill),
      foot: rectOf(state.aside.querySelector('.msb-foot')),
      avatar: rectOf(state.aside.querySelector('.msb-foot .msb-av')),
      logo: all('.msb-logo', state.aside).map(rectOf).filter(Boolean)[0],
      rows: rowsOf(state).map(function (row) { return rectOf(row.querySelector('.msb-ico') || row); })
    };
  }

  function translate(x, y) { return 'translate(' + x + 'px, ' + y + 'px)'; }

  /** What each piece needs to look, from the drawer's layout, as it does in the rail. */
  function foldedStyles(state, rail, drawer) {
    var list = [];
    function add(el, styles) { if (el) list.push({ el: el, styles: styles }); }

    var move = { x: 0, y: 0 };
    var rows = rowsOf(state);
    for (var i = rows.length - 1; i >= 0; i--) { // from below, so a heading travels with the tab under it
      if (rail.rows[i] && drawer.rows[i] && rows[i].classList.contains('msb-item')) move = between(rail.rows[i], drawer.rows[i]);
      add(rows[i], { transform: translate(move.x, move.y) });
    }
    if (rail.pill && drawer.pill) {
      var cutX = Math.max(0, drawer.pill.width - rail.pill.width);
      var cutY = Math.max(0, (drawer.pill.height - rail.pill.height) / 2);
      add(state.pill, {
        transform: translate(rail.pill.left - drawer.pill.left, between(rail.pill, drawer.pill).y),
        'clip-path': 'inset(' + cutY + 'px ' + cutX + 'px ' + cutY + 'px 0 round 16px)'
      });
    }
    var logo = between(rail.logo, drawer.logo);
    all('.msb-logo', state.aside).forEach(function (el) { add(el, { transform: translate(logo.x, 9 + logo.y) }); }); // 9px: its place beside the two lines
    var avatar = between(rail.avatar, drawer.avatar);
    add(state.aside.querySelector('.msb-foot .msb-av'), { transform: translate(avatar.x, avatar.y) });
    add(state.aside.querySelector('.msb-prof--unread .msb-pbtn'), { '--msb-dot-x': avatar.x - 2 + 'px', '--msb-dot-y': avatar.y - 4 + 'px' });
    return list;
  }

  /** Stand-ins for the drawer's panel and for the two boxes only the rail has, at their places in the window. */
  function addGhosts(state, rail, drawer) {
    function ghost(name, box) {
      var el = create('span', 'msb-ghost msb-ghost--' + name);
      if (box) {
        el.style.left = box.left - drawer.aside.left + 'px';
        el.style.top = box.top - drawer.aside.top + 'px';
        el.style.width = box.width + 'px';
        el.style.height = box.height + 'px';
      }
      state.aside.insertBefore(el, state.aside.firstChild);
      return el;
    }
    state.ghosts = [];
    if (rail.foot) state.ghosts.push(ghost('pod', rail.foot));
    // the capsule reaches 4px past the icons at the sides and 10px below them
    state.ghosts.push(ghost('capsule', { left: rail.track.left - 4, top: rail.track.top, width: rail.track.width + 8, height: rail.track.height + 10 }));
    state.panel = ghost('panel');
    if (drawer.foot) state.panel.style.setProperty('--msb-foot-y', drawer.foot.top - drawer.aside.top + 'px');
    state.ghosts.push(state.panel);
  }

  function setFold(state, on) {
    setClass(state.aside, 'msb-fold', on);
    state.folded.forEach(function (piece) {
      Object.keys(piece.styles).forEach(function (name) {
        if (on) piece.el.style.setProperty(name, piece.styles[name]);
        else piece.el.style.removeProperty(name);
      });
    });
  }

  /** Runs fn (our own class and style changes) without the nav watcher answering to it. */
  function quietly(fn) {
    navs.forEach(function (state) {
      if (state.observer) state.observer.disconnect();
      fn(state);
      watch(state);
    });
  }

  /** Switches between the rail's and the drawer's layout. The icon size goes with it, so that one restyle does both. */
  function showRail(on) {
    document.documentElement.classList.toggle('msb-collapsed', on);
    navs.forEach(function (state) { setRailSize(state, on ? state.railSize : null); });
  }

  /** place(), with the pill put on its tab instead of gliding to it. */
  function placeAtOnce(state) {
    state.lastTop = null;
    place(state);
  }

  /** Lays the drawer out and puts its pieces where they are now: in the rail (opening) or in the drawer (closing). */
  function setStage(closing) {
    var now = navs.map(measure);
    var scrolled = navs.map(function (state) { return state.nav ? state.nav.scrollTop : 0; });
    showRail(closing);
    quietly(placeAtOnce);
    var other = navs.map(measure);
    if (closing) { // the drawer's layout is the one whose pieces move, so back to that
      showRail(false);
      document.documentElement.classList.add('msb-closing');
    }
    quietly(function (state) {
      var i = navs.indexOf(state);
      var rail = closing ? other[i] : now[i];
      var drawer = closing ? now[i] : other[i];
      if (closing) {
        placeAtOnce(state);
        if (state.nav) state.nav.scrollTop = scrolled[i];
      }
      if (state.nav) setClass(state.nav, 'msb-scrolled', state.nav.scrollTop > 0);
      state.folded = foldedStyles(state, rail, drawer);
      addGhosts(state, rail, drawer);
      setClass(state.aside, 'msb-stage', true);
      setFold(state, !closing);
      void state.aside.offsetWidth; // the look the glide starts from
    });
  }

  /** The end of a move, or a cut to it: the drawer or the rail takes over from the moving pieces. */
  function settle() {
    if (!motion) return;
    clearTimeout(motion.timer);
    motion = null;
    var closed = document.documentElement.classList.contains('msb-closing');
    showRail(closed);
    document.documentElement.classList.remove('msb-closing');
    quietly(function (state) {
      ['msb-stage', 'msb-glide'].forEach(function (name) { setClass(state.aside, name, false); });
      setFold(state, false);
      if (state.nav) setClass(state.nav, 'msb-scrolled', false);
      state.ghosts.forEach(function (el) { el.remove(); });
      if (closed) placeAtOnce(state);
    });
  }

  function motionWanted() {
    return !isPhone() && !document.hidden && typeof Element.prototype.animate === 'function' &&
      !window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  }

  function canGlide() {
    return motionWanted() && navs.length > 0 && navs.every(function (state) { return state.aside.offsetWidth > 0 && state.track.offsetHeight > 0; });
  }

  /** A bar pinned to the window (such as "3 selected") would leave its place while the content around it is scaled. */
  function hasPinnedBar(el) {
    return all('*', el).some(function (node) {
      if (node.offsetParent !== null || !node.getClientRects().length) return false; // null: fixed, or not shown at all
      var style = getComputedStyle(node);
      return style.visibility !== 'hidden' && Number(style.opacity) > 0;
    });
  }

  /**
   * Runs `change`, which gives the content beside the sidebar another width. The content takes the new width at once,
   * is drawn as wide as it was, and glides to its real size with its right edge standing still.
   */
  function glide(change) {
    var boxes = all(CONTENT).filter(function (el) { return el.offsetWidth && !el.parentElement.closest(CONTENT); })
      .map(function (el) { return { el: el, width: el.getBoundingClientRect().width }; });
    change();
    var aside = document.querySelector('.msb');
    if (!aside || !motionWanted()) return;
    var timing = getComputedStyle(aside);
    var options = { duration: parseFloat(timing.getPropertyValue('--msb-move')) || 380, easing: timing.getPropertyValue('--ease').trim() || 'ease-out' };
    boxes.forEach(function (box) {
      if (box.el._msbGlide) box.el._msbGlide.cancel();
      var width = box.el.offsetWidth;
      var from = box.width / width;
      if (!width || Math.abs(from - 1) < .002 || hasPinnedBar(box.el)) return;
      box.el._msbGlide = box.el.animate([
        { transform: 'translateX(' + (1 - from) * width / 2 + 'px) scaleX(' + from + ')' },
        { transform: 'translateX(0) scaleX(1)' }
      ], options);
    });
  }

  /**
   * Page grids and sliding tab markers measure themselves again (our own resize handler does not have to). On some
   * pages that takes longer than all of the above, so it waits until the move is on screen.
   */
  function tellPage() {
    requestAnimationFrame(function () {
      setTimeout(function () {
        ownResize = true;
        window.dispatchEvent(new Event('resize'));
        ownResize = false;
      });
    });
  }

  function setCollapsed(value) {
    try { localStorage.setItem(STORE_KEY, value ? '1' : '0'); } catch (e) { /* storage blocked */ }
    closeMenus();
    if (value === isCollapsed()) { syncToggles(); refreshAll(); return; }

    glide(function () {
      if (!canGlide()) {
        settle();
        showRail(value);
        quietly(placeAtOnce);
      } else if (motion) {
        document.documentElement.classList.toggle('msb-closing', value); // turned round half-way
      } else {
        setStage(value);
        motion = {};
      }
      syncToggles();
      tellPage();
    });
    if (!motion) return;
    quietly(function (state) {
      setClass(state.aside, 'msb-glide', true);
      setFold(state, value);
    });
    clearTimeout(motion.timer);
    motion.timer = setTimeout(settle, 1000); // normally the panel's transitionend settles it
  }

  // ── collapse / expand / phone drawer ───────────────────────────────────────

  function sidebars() { return all('.sb.msb'); }

  function drawerOpen() {
    return sidebars().some(function (sb) { return sb.classList.contains('sb-mobile-open'); });
  }

  function setDrawer(open) {
    sidebars().forEach(function (sb) { setClass(sb, 'sb-mobile-open', open); });
    all('.sb-overlay, #sb-backdrop').forEach(function (scrim) {
      setClass(scrim, 'visible', open);
      scrim.classList.remove('show');
    });
    if (!open) closeMenus();
    syncToggles();
  }

  function syncToggles() {
    var phone = isPhone();
    var expanded = phone ? drawerOpen() : !isCollapsed();
    var label = phone
      ? (expanded ? 'Close sidebar' : 'Open sidebar')
      : (expanded ? 'Collapse sidebar' : 'Expand sidebar');
    all('.msb-toggle').forEach(function (button) {
      button.setAttribute('aria-expanded', String(expanded));
      button.setAttribute('aria-label', label);
      var tip = button.querySelector('.msb-tip');
      if (tip) tip.textContent = label;
    });
  }

  function collapse() { if (isPhone()) setDrawer(false); else setCollapsed(true); }
  function expand() { if (isPhone()) setDrawer(true); else setCollapsed(false); }
  function toggle() { if (isPhone()) setDrawer(!drawerOpen()); else setCollapsed(!isCollapsed()); }

  // ── account menu ───────────────────────────────────────────────────────────

  function triggerOf(prof) { return prof.querySelector('.msb-pbtn'); }

  function inRail(prof) { return isRail() && !!prof.closest('.sb.msb'); }

  function syncExpanded(prof) {
    var open = prof.classList.contains('is-open');
    if (!open && inRail(prof) && !prof.classList.contains('is-dismissed')) {
      open = prof.matches(':hover') || prof.contains(document.activeElement);
    }
    triggerOf(prof).setAttribute('aria-expanded', String(open));
  }

  /** Pages write their own wording into the role line; keep it to the five names. */
  function showRole(prof) {
    var role = prof.querySelector('.msb-role');
    var user = currentUserData();
    if (role && user) setText(role, roleLabel(user));
  }

  /** Extract full display name (only name) for the hover tooltip. */
  function nameTipText(raw) {
    var clean = String(raw || '').replace(/\s+/g, ' ').trim();
    return clean && clean !== '—' ? clean : '';
  }

  function syncNameTip(prof) {
    var trigger = triggerOf(prof);
    var name = prof.querySelector('.msb-name');
    if (!trigger || !name) return;
    var tip = child(trigger, 'msb-name-tip');
    if (!tip) {
      tip = create('span', 'msb-name-tip');
      trigger.appendChild(tip);
    }
    setText(tip, nameTipText(name.textContent));
  }

  function syncMenuHead(prof) {
    showRole(prof);
    syncNameTip(prof);
    var name = prof.querySelector('.msb-name');
    var role = prof.querySelector('.msb-role');
    var head = prof.querySelector('.msb-menu-name');
    if (head) {
      head.textContent = [name && name.textContent.trim(), role && role.textContent.trim()]
        .filter(function (part) { return part && part !== '—'; }).join(' · ');
    }
    var home = prof.querySelector('a[data-msb="home"]');
    if (home) {
      var u = currentUserData();
      if (u && u.role === 'student') {
        home.remove();
      } else if (home.getAttribute('aria-current') !== 'page') {
        var customHome = typeof config.homeUrl === 'function' ? config.homeUrl(u) : config.homeUrl;
        home.setAttribute('href', customHome || homeTarget(u));
      }
    }
    syncShortcut(prof);
  }

  function syncShortcut(prof) {
    var menu = prof.querySelector('.msb-menu');
    if (!menu) return;
    var existing = menu.querySelector('.msb-mi--shortcut');
    var target = shortcutTarget(currentUserData());
    if (!target) {
      if (existing) existing.remove();
      return;
    }
    if (!existing) {
      existing = document.createElement('a');
      existing.className = 'msb-mi msb-mi--shortcut';
      existing.setAttribute('role', 'menuitem');
      existing.setAttribute('data-msb', 'shortcut');

      var svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
      svg.setAttribute('class', 'msb-mi-ic');
      svg.setAttribute('viewBox', '0 0 24 24');
      svg.setAttribute('width', '18');
      svg.setAttribute('height', '18');
      svg.setAttribute('aria-hidden', 'true');
      var path = document.createElementNS('http://www.w3.org/2000/svg', 'path');
      path.setAttribute('d', 'm19 21-7-4-7 4V5a2 2 0 0 1 2-2h10a2 2 0 0 1 2 2v16z');
      svg.appendChild(path);

      var lbl = document.createElement('span');
      lbl.className = 'msb-mi-lbl';

      var badge = document.createElement('span');
      badge.className = 'msb-mi-shortcut-tag';
      badge.textContent = 'Pinned';

      existing.appendChild(svg);
      existing.appendChild(lbl);
      existing.appendChild(badge);

      var sep = menu.querySelector('.msb-sep');
      if (sep) menu.insertBefore(existing, sep);
      else menu.appendChild(existing);
    }
    existing.setAttribute('href', target.href);
    existing.setAttribute('title', target.label + ' (' + target.href + ')');
    var lblNode = existing.querySelector('.msb-mi-lbl');
    if (lblNode) setText(lblNode, target.label);
  }

  function menuItems(prof) {
    return all('.msb-mi', prof).filter(function (el) { return el.getAttribute('aria-current') !== 'page' && !el.hidden; });
  }

  function openMenu(prof) {
    syncMenuHead(prof);
    prof.classList.remove('is-dismissed');
    prof.classList.add('is-open');
    syncExpanded(prof);
  }

  function closeMenu(prof, returnFocus) {
    prof.classList.remove('is-open');
    // In the rail the menu also follows :hover / :focus-within, so an explicit close has to override them.
    prof.classList.add('is-dismissed');
    if (returnFocus) triggerOf(prof).focus();
    syncExpanded(prof);
  }

  function closeMenus() {
    all('.msb-prof').forEach(function (prof) {
      if (prof.classList.contains('is-open')) closeMenu(prof);
    });
  }

  function menuShowing(prof) { return triggerOf(prof).getAttribute('aria-expanded') === 'true'; }

  function runAction(action, event) {
    if (action === 'profile') {
      if (config.profile) config.profile(); else openProfile();
    } else if (action === 'logout') {
      if (config.logout) config.logout();
      else if (typeof window.doLogout === 'function') window.doLogout('manual', 'success', '7000');
    } else if (action === 'notifications') {
      var openNotifications = config.notifications ||
        (typeof window.toggleNotificationDropdown === 'function' ? window.toggleNotificationDropdown : null);
      if (openNotifications) {
        // after this click has finished, so the page's "click outside closes it" handler does not shut it again
        setTimeout(openNotifications, 0);
      }
    } else if (action === 'home' && config.home) {
      event.preventDefault();
      config.home();
    }
  }

  function initProfile(prof) {
    var trigger = triggerOf(prof);
    if (!trigger || prof.getAttribute('data-msb-ready')) return;
    prof.setAttribute('data-msb-ready', '1');
    syncNameTip(prof);

    trigger.addEventListener('click', function () {
      if (prof.classList.contains('is-open')) closeMenu(prof); else openMenu(prof);
    });

    prof.addEventListener('click', function (e) {
      var item = e.target.closest('.msb-mi');
      if (!item || !prof.contains(item)) return;
      if (item.getAttribute('aria-current') === 'page') { e.preventDefault(); return; }
      closeMenu(prof);
      if (isPhone() && prof.closest('.sb.msb')) setDrawer(false);
      runAction(item.getAttribute('data-msb'), e);
    });

    prof.addEventListener('keydown', function (e) {
      var items = menuItems(prof);
      var index = items.indexOf(document.activeElement);
      var next = null;
      if (e.key === 'ArrowDown') next = index < 0 ? 0 : (index + 1) % items.length;
      else if (e.key === 'ArrowUp') next = index < 0 ? items.length - 1 : (index - 1 + items.length) % items.length;
      else if (e.key === 'Home' && index >= 0) next = 0;
      else if (e.key === 'End' && index >= 0) next = items.length - 1;
      else if (e.key === 'Escape' && menuShowing(prof)) {
        e.preventDefault();
        e.stopPropagation();
        closeMenu(prof, true);
        return;
      }
      if (next === null || !items.length) return;
      e.preventDefault();
      openMenu(prof);
      items[next].focus();
    });

    prof.addEventListener('mouseenter', function () { syncMenuHead(prof); syncExpanded(prof); });
    prof.addEventListener('mouseleave', function () { prof.classList.remove('is-dismissed'); syncExpanded(prof); });
    prof.addEventListener('focusin', function () { syncMenuHead(prof); syncExpanded(prof); });
    prof.addEventListener('focusout', function (e) {
      if (prof.contains(e.relatedTarget)) return;
      prof.classList.remove('is-dismissed');
      triggerOf(prof).setAttribute('aria-expanded', String(prof.classList.contains('is-open')));
    });
  }

  /** Mirror the page's own unread badge (the bell in the topbar) into the account menu. */
  function mirrorUnread(prof) {
    var item = prof.querySelector('[data-msb-count]');
    var source = item && document.getElementById(item.getAttribute('data-msb-count'));
    var out = item && item.querySelector('.msb-mi-count');
    if (!source || !out) return;
    function sync() {
      var shown = !source.hidden && source.style.display !== 'none';
      var count = shown && badgeKind(source.textContent) === 'count' ? source.textContent.trim() : '';
      out.textContent = count;
      out.hidden = !count;
      prof.classList.toggle('msb-prof--unread', !!count);
    }
    if (typeof MutationObserver === 'function') {
      new MutationObserver(sync).observe(source, { childList: true, characterData: true, subtree: true, attributes: true });
    }
    sync();
  }

  function initDocumentListeners() {
    // scrims without their own handler (pages that never had a phone drawer scrim)
    all('[data-msb-scrim]').forEach(function (scrim) {
      scrim.addEventListener('click', function () { setDrawer(false); });
    });
    // a section header that folds its group (teacher "Role Tools") also works from the keyboard
    all('.msb-sec--toggle').forEach(function (header) {
      header.addEventListener('keydown', function (e) {
        if (e.key !== 'Enter' && e.key !== ' ') return;
        e.preventDefault();
        header.click();
      });
      header.addEventListener('click', function () {
        var group = header.nextElementSibling;
        if (group) header.setAttribute('aria-expanded', String(group.style.display !== 'none'));
      });
    });
    document.addEventListener('mousedown', function (e) {
      all('.msb-prof.is-open').forEach(function (prof) {
        if (!prof.contains(e.target)) { prof.classList.remove('is-open'); syncExpanded(prof); }
      });
    });
    document.addEventListener('keydown', function (e) {
      if (e.key !== 'Escape') return;
      var open = all('.msb-prof.is-open');
      if (open.length) { open.forEach(function (prof) { closeMenu(prof, true); }); return; }
      if (isPhone() && drawerOpen()) setDrawer(false);
    });
  }

  // ── user data ──────────────────────────────────────────────────────────────

  function fillEmpty(el, value) {
    var now = el.textContent.trim();
    if (value && (!now || now === '—')) el.textContent = value;
  }

  function fillUser() {
    var user = currentUserData();
    if (!user) return;
    all('.msb-prof').forEach(function (prof) {
      var name = prof.querySelector('.msb-name');
      var role = prof.querySelector('.msb-role');
      var avatar = prof.querySelector('.msb-av');
      var mail = prof.querySelector('.msb-menu-mail');
      if (name) fillEmpty(name, user.name || user.username);
      if (avatar) fillEmpty(avatar, initial(user.name || user.username));
      if (mail) mail.textContent = user.email || user.username || user.regNo || '';
      syncMenuHead(prof);
    });
    if (typeof window.applyUserRoleBadgeStyling === 'function') window.applyUserRoleBadgeStyling(user);
  }

  function openProfile() { window.location.href = profileTarget(currentUserData()); }

  function goHome() {
    if (config.home) config.home();
    else window.location.href = homeTarget(currentUserData());
  }

  function configure(options) {
    Object.keys(options || {}).forEach(function (name) { config[name] = options[name]; });
  }

  // ── init ───────────────────────────────────────────────────────────────────

  var started = false;

  function init() {
    if (started) return;
    started = true;
    sidebars().forEach(initNav);
    all('.msb-prof').forEach(initProfile);
    all('.msb-prof').forEach(mirrorUnread);
    all('.msb-prof').forEach(function (prof) {
      var role = prof.querySelector('.msb-role');
      if (role && typeof MutationObserver === 'function') {
        new MutationObserver(function () { showRole(prof); }).observe(role, { childList: true, characterData: true, subtree: true });
      }
      var name = prof.querySelector('.msb-name');
      if (name && typeof MutationObserver === 'function') {
        new MutationObserver(function () { syncNameTip(prof); }).observe(name, { childList: true, characterData: true, subtree: true });
      }
    });
    window.addEventListener('muster:profile-updated', function () { fillUser(); });
    all('.msb-toggle').forEach(function (button) { button.addEventListener('click', toggle); });
    initDocumentListeners();
    fillUser();
    syncToggles();

    var phoneQuery = window.matchMedia('(max-width: 768px)');
    var onBreakpoint = function () {
      settle();
      document.documentElement.classList.toggle('msb-collapsed', !phoneQuery.matches && readSaved());
      setDrawer(false);
      refreshAll();
    };
    if (phoneQuery.addEventListener) phoneQuery.addEventListener('change', onBreakpoint);
    window.addEventListener('resize', function () {
      if (ownResize) return;
      settle();
      refreshAll();
    });
    window.addEventListener('eams:guard:ready', function (e) {
      try {
        var accUser = e && e.detail && e.detail.user;
        if (accUser && accUser.preferences) {
          var cur = currentUserData();
          if (cur && typeof cur === 'object') {
            cur.preferences = Object.assign({}, cur.preferences || {}, accUser.preferences);
            sessionStorage.setItem('eams_user', JSON.stringify(cur));
          }
        }
      } catch (err) {}
      fillUser();
      refreshAll();
    });
    window.addEventListener('load', function () { fillUser(); refreshAll(); });
    if (document.fonts && document.fonts.ready) document.fonts.ready.then(refreshAll);
  }

  function readSaved() {
    try { return localStorage.getItem(STORE_KEY) === '1'; } catch (e) { return false; }
  }

  window.MusterSidebar = {
    configure: configure,
    toggle: toggle,
    collapse: collapse,
    expand: expand,
    closeDrawer: function () { setDrawer(false); },
    glide: glide,
    refresh: refreshAll,
    sync: refreshAll,
    openProfile: openProfile,
    goHome: goHome,
    badgeKind: badgeKind,
    fitItems: fitItems,
    tipParts: tipParts,
    nameTipText: nameTipText,
    initial: initial,
    roleLabel: roleLabel,
    homeTarget: homeTarget,
    profileTarget: profileTarget,
    shortcutTarget: shortcutTarget
  };

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
  else init();
})();
