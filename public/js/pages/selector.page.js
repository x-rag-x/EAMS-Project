/**
 * public/js/pages/selector.page.js
 * /home, the workspace hub: who you are today, what waits for you, and every workspace you may open.
 *
 * What a person may open comes from /api/auth/access and the portal switches in Settings. Nothing here is a security
 * check: every page and every route checks again on the server.
 * Words, pictures and addresses: selector.data.js. Movement: selector.motion.js.
 */
var HOME = window.MusterHome;
var MOTION = window.MusterHomeMotion;

var currentUser = getUser() || {};
var currentAccess = readSaved('eams_access');
var portalPagesState = {};      // Settings > Pages: 'enabled' | 'disabled' | 'hidden' for each portal

var hub = {
  spaces: {},     // workspace id -> { state: 'open' | 'locked' | 'shut', page, until, granted }
  roles: [],      // roles this person holds, in the order of the strip
  decks: {},      // role -> workspace ids
  role: '',       // the role on screen
  acts: [],       // quick actions on screen
  work: null,     // what /api/home/work said: counts, now, due, notes, links, off. The last visit's until the new one arrives
  counts: null,   // kind -> how many there are; null until the new answer arrives, so an old number is never shown
  day: null,      // today's classes of this teacher
  board: null,    // live board figures (HOD and principal)
  asked: {},      // workspace id -> request that waits for approval
  draft: {},      // workspace id -> { days, why } while a request is being written
  extend: '',     // workspace whose card shows the request form although it is open
  shown: '',      // what the page was last drawn from, so an unchanged answer redraws nothing
  dealt: false
};

var ROLE_RANK = ['sudo', 'super', 'principal', 'hod', 'ttc', 'sub', 'warden', 'faculty'];
var WHOLE_COLLEGE = ['control', 'settings', 'logs', 'rooms', 'hostel'];
var SPANS = [[1, '1 day'], [7, '1 week'], [30, '1 month'], [90, '90 days']];
var DAY_MS = 86400000;
var SOON_DAYS = 3;
var WORK_KEY = 'muster_home_work';
var CROSS = 'M6 6l12 12M18 6L6 18';
var TICK = 'M5 13l4.5 5L19 6';

function readSaved(key) {
  try { return JSON.parse(sessionStorage.getItem(key) || 'null'); } catch (e) { return null; }
}
function byId(id) { return document.getElementById(id); }

/** One call to the server. Rejects with the server's own message. */
function callApi(method, path, body) {
  var headers = { 'Authorization': 'Bearer ' + getToken(), 'Cache-Control': 'no-cache' };
  if (body) headers['Content-Type'] = 'application/json';
  return fetch('/api' + path, { method: method, headers: headers, body: body ? JSON.stringify(body) : undefined }).then(function (res) {
    return res.json().catch(function () { return {}; }).then(function (data) {
      if (!res.ok || data.error) throw new Error(data.error || 'The server did not answer');
      return data;
    });
  });
}

// ── Access: who this person is and what they may open ───────────────────────────────────────────

function hasSpecial(user, option) {
  return Array.isArray(user.specials) && user.specials.some(function (s) { return s && s.option === option && s.value !== false && s.value !== 'false'; });
}

function readFlags(access, user) {
  var flags = (access && access.flags) || {}, tier = (access && access.accessRole) || '';
  var controller = ((access && access.pages) || {}).controller;
  var sudo = Boolean(flags.isSudo || tier === 'sudoAdmin' || isSudoAdmin(user));
  return {
    sudo: sudo,
    super: Boolean(flags.isSuper || tier === 'superAdmin'),
    sub: Boolean(flags.isSub || tier === 'subAdmin'),
    principal: !sudo && Boolean(flags.isPrincipal || user.isPrincipal || user.adminFlag === 'principal'),
    hod: Boolean(flags.isHod || flags.isActingHod || user.isHod || user.isActingHod || (controller && controller.via === 'acting-hod')),
    ttc: Boolean(flags.isTimeTableCoordinator || user.isTimeTableCoordinator || hasSpecial(user, 'isTimeTableCoordinator')),
    advisor: hasSpecial(user, 'isClassAdvisor') || hasSpecial(user, 'isSecondaryClassAdvisor') || Boolean(hub.work && hub.work.advisor),
    warden: Boolean(flags.isWarden || hasSpecial(user, 'isWarden') || /warden/i.test(String(user.designation || ''))),
    admin: Boolean(flags.isAdmin || user.isAdmin || user.isSuperAdmin || user.role === 'admin' || user.role === 'sudo')
  };
}

/** 'hidden' hides a portal for everyone; 'disabled' closes it for everyone except Sudo Admins. */
function portalSwitch(key, isSudo) {
  var value = portalPagesState[key];
  if (value === false) return 'hidden';
  var text = String(value || 'enabled').toLowerCase();
  if (text === 'hidden') return 'hidden';
  return text === 'disabled' && !isSudo ? 'shut' : 'open';
}

function readSpaces(access, user, is) {
  var pages = (access && access.pages) || {}, grants = (access && Array.isArray(access.grants)) ? access.grants : [], spaces = {};
  function grantOf(id) { return grants.find(function (g) { return g && (g.page === id || g.page === '*'); }); }
  function add(id, setting, allowed, locked) {
    var sw = setting ? portalSwitch(setting, is.sudo) : 'open';
    if (!allowed || sw === 'hidden') return;
    var grant = grantOf(id), until = grant && grant.enabled !== false && grant.validTo ? new Date(grant.validTo) : null;
    spaces[id] = {
      state: sw === 'shut' ? 'shut' : locked ? 'locked' : 'open',
      page: pages[id === 'share' ? 'timetable-share' : id] || null,
      granted: Boolean(grant),
      until: until && !isNaN(until) ? until : null
    };
  }
  var bulkGrant = grantOf('bulk'), bulkOff = Boolean(bulkGrant && !bulkGrant.enabled), shareEdit = Boolean(pages.timetable && pages.timetable.via === 'share:edit');

  add('teacher', 'pageTeachers', user.role === 'teacher' || !is.sudo);
  add('controller', 'pageController', !is.sudo && (is.principal || is.hod || pages.controller));
  add('admin', '', is.sudo || is.super || pages.admin);
  add('manage', 'pageManage', is.sudo || pages.manage);
  add('timetable', 'pageTimeTable', is.sudo || pages.timetable || is.ttc);
  add('share', 'pageTimeTable', pages['timetable-share'] && !(is.sudo || is.ttc || (pages.timetable && !shareEdit)));
  add('bulk', 'pageBulk', is.sudo || pages.bulk || is.super || bulkOff, !is.sudo && !pages.bulk);
  add('export', 'pageExport', is.sudo || pages.export);
  add('control', 'pageControl', is.sudo || pages.control);
  add('settings', '', is.sudo || pages.settings);
  add('logs', 'pageLogs', is.sudo || pages.logs);
  add('rooms', 'pageRooms', is.sudo || pages.rooms);
  add('hostel', 'pageHostel', is.sudo || is.warden || pages.hostel);
  return spaces;
}

/** Which workspaces each role shows. One that belongs to none of the person's roles goes to their main role. */
function readDecks(spaces, is) {
  var granted = Object.keys(spaces).some(function (id) { return spaces[id].granted && spaces[id].state === 'open'; });
  var holds = { sudo: is.sudo, super: is.super && !is.sudo, principal: is.principal, hod: is.hod, ttc: is.ttc, sub: !is.sudo && !is.super && (is.sub || granted), warden: is.warden, faculty: Boolean(spaces.teacher) };
  function belongs(role, id) {
    var via = (spaces[id].page || {}).via;
    if (role === 'faculty' && (id === 'timetable' || id === 'bulk')) return ['share:edit', 'advisor', 'shared'].indexOf(via) > -1;
    if (role === 'sub') return id === 'teacher' || spaces[id].granted;
    return true;
  }
  var roles = Object.keys(HOME.ROLES).filter(function (role) { return holds[role]; }), decks = {}, placed = {};
  roles.forEach(function (role) {
    decks[role] = HOME.ROLES[role].cards.filter(function (id) { return spaces[id] && belongs(role, id); });
    decks[role].forEach(function (id) { placed[id] = true; });
  });
  var main = mainRole(roles);
  if (main) decks[main] = decks[main].concat(Object.keys(spaces).filter(function (id) { return !placed[id]; }));
  return { roles: roles.filter(function (role) { return decks[role].length; }), decks: decks };
}

function mainRole(roles) { return ROLE_RANK.find(function (role) { return roles.indexOf(role) > -1; }) || ''; }

/** The controller lives at /hod for an HOD and at /controller for everyone else who has it. */
function addressOf(path) { return readFlags(currentAccess, currentUser).hod ? path : path.replace(/^\/hod(?=\/|\?|$)/, '/controller'); }

/** Some rights cover only certain tabs of a page. A Sudo Admin has them all, also the ones the page list does not name. */
function tabAllowed(space, path) {
  if (readFlags(currentAccess, currentUser).sudo) return true;
  var tabs = space.page && space.page.allowedTabs;
  if (!Array.isArray(tabs) || !tabs.length || tabs.indexOf('*') > -1 || !window.MusterRoute) return true;
  var parts = path.split('?'), at = window.MusterRoute.parse(parts[0], parts[1] ? '?' + parts[1] : '');
  return !at || !at.legacyTab || tabs.indexOf(at.legacyTab) > -1;
}

/** rule: { only, need, right } of an action, see selector.data.js. */
function mayUse(id, path, rule) {
  var space = hub.spaces[id], is = readFlags(currentAccess, currentUser), r = rule || {}, off = (hub.work && hub.work.off) || [];
  if (!space || space.state !== 'open' || !tabAllowed(space, path)) return false;
  if (r.only === 'ttc' && !is.ttc) return false;
  if (r.only === 'hod' && !is.hod && !is.ttc) return false;
  if (r.only === 'advisor' && !is.advisor) return false;
  if (r.right && off.indexOf(r.right) > -1) return false; // switched off for this role under Management > Rights
  return !r.need || is.sudo || !space.page || !Array.isArray(space.page.actions) || space.page.actions.indexOf(r.need) > -1;
}

function pagesOf(id) { return HOME.SPACES[id].pages.filter(function (p) { return mayUse(id, p[1], { only: p[2] }); }); }

function homeOf(id) {
  var page = hub.spaces[id].page;
  return id === 'timetable' && page && page.via === 'share:edit' ? '/timetable/grid' : addressOf(HOME.SPACES[id].to);
}

// ── What waits for this person ───────────────────────────────────────────────────────────────────

function countKinds(kinds) {
  return (kinds || []).reduce(function (sum, kind) { return sum + ((hub.counts || {})[kind] || 0); }, 0);
}

/** [{ n, text }] for one workspace, such as { n: 4, text: '4 leave requests' }. */
function waitingIn(id) {
  var by = {};
  Object.keys(HOME.KINDS).forEach(function (kind) {
    var k = HOME.KINDS[kind], n = countKinds([kind]);
    if (!n || k[0] !== id) return;
    by[k[2]] = by[k[2]] || { n: 0, one: k[1], many: k[2], to: k[3] };
    by[k[2]].n += n;
  });
  return Object.keys(by).map(function (key) {
    var w = by[key];
    return { n: w.n, text: w.n + ' ' + (w.n === 1 ? w.one : w.many), to: w.to, id: id };
  }).sort(function (a, b) { return b.n - a.n; });
}

function daysLeft(date) { return (date.getTime() - Date.now()) / DAY_MS; }
function endsSoon(id) { var s = hub.spaces[id]; return Boolean(s && s.state === 'open' && s.until && daysLeft(s.until) > 0 && daysLeft(s.until) <= SOON_DAYS); }
function shortDate(date) { return date.toLocaleDateString('en-IN', { day: 'numeric', month: 'short', timeZone: 'Asia/Kolkata' }); }

function istNow() {
  var at = new Date().toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit', timeZone: 'Asia/Kolkata' });
  return at === '24:00' ? '00:00' : at;
}

function classesLine() {
  var list = (hub.day || []).filter(function (s) { return ['cancelled', 'holiday', 'exam', 'non_teaching'].indexOf(s.state) < 0; });
  if (!list.length) return { text: 'You have no classes today.' };
  var now = istNow(), take = HOME.MORE_ACTS[0].slice(), see = HOME.MORE_ACTS[1];
  take[3] = linkOf(['myRegister']) || take[3]; // straight to the blank register
  function named(s) { return s.className || 'your class'; }
  function where(s) { return s.room ? ' in ' + s.room : ''; }
  function marked(s) { return s.saved; }
  var here = list.find(function (s) { return s.start <= now && now < s.end; });
  var next = list.find(function (s) { return s.start > now; });
  var blank = list.filter(function (s) { return s.end <= now && !marked(s); });
  if (here && !marked(here)) return { text: named(here) + ' is with you' + where(here) + '. Period ' + here.periodNumber + ' started at ' + here.start + ' and its register is blank.', act: take };
  if (blank.length) return { text: blank.length === 1 ? 'The period ' + blank[0].periodNumber + ' register for ' + named(blank[0]) + ' is still blank.' : blank.length + ' of today’s registers are still blank.', act: take };
  if (next) return { text: (here ? 'This register is saved. ' : '') + 'Your next class is ' + named(next) + ' at ' + next.start + where(next) + '.', act: see };
  return { text: here ? 'This register is saved, and it is your last class today.' : 'Your classes for today are done.', act: see };
}

function boardLine() {
  var k = hub.board, live = HOME.ROLES.hod.acts[0];
  if (!k) return null;
  if (k.overdue) return { text: k.overdue + (k.overdue === 1 ? ' class is' : ' classes are') + ' past the deadline with a blank register.', act: live };
  if (k.needsSub) return { text: k.needsSub + (k.needsSub === 1 ? ' class still needs' : ' classes still need') + ' a substitute today.', act: HOME.ROLES.hod.acts[2] };
  if (k.running) return { text: k.running + (k.running === 1 ? ' class is' : ' classes are') + ' running and no register is overdue.', act: live };
  return null;
}

/** The server's own sentence about an action on screen: level 3 cannot wait, level 1 is only due. */
function noteLine(level) {
  var act = hub.acts.find(function (a) { return a.note && HOME.reason(a, hub.work) === level; });
  return act ? { text: /[.!?]$/.test(act.note) ? act.note : act.note + '.', act: [act.name, act.icon, act.id, act.to] } : null;
}

/** The sentence on the green panel and what its button does. Null while the answers are still on their way. */
function nowLine() {
  var deck = hub.decks[hub.role] || [], ending = deck.find(endsSoon);
  if (ending && !hub.asked[ending]) {
    return { text: 'Your ' + window.MusterLoader.NAMES[ending] + ' access ends on ' + shortDate(hub.spaces[ending].until) + '.', extend: ending };
  }
  if (!hub.counts) return null;
  var line = hub.role === 'faculty' ? classesLine() : hub.role === 'hod' || hub.role === 'principal' ? boardLine() : noteLine(3);
  var waiting = [];
  deck.forEach(function (id) { if (hub.spaces[id].state === 'open') waiting = waiting.concat(waitingIn(id)); });
  waiting = waiting.filter(function (w) { return !/blank register/.test(w.text); }).sort(function (a, b) { return b.n - a.n; });
  var total = waiting.reduce(function (sum, w) { return sum + w.n; }, 0), are = total === 1 ? ' is' : ' are';
  if (line) return { text: line.text + (total ? ' ' + total + (total === 1 ? ' request' : ' requests') + are + ' waiting for you.' : ''), act: line.act };
  if (!total) return noteLine(1) || { text: 'Nothing is waiting for you right now.' };
  return {
    text: waiting.slice(0, 2).map(function (w) { return w.text; }).join(' and ') + are + ' waiting for you.',
    act: ['Answer ' + (total === 1 ? 'it' : 'them') + ' now', '', waiting[0].id, waiting[0].to]
  };
}

/** The address that leads straight to the work, when the server gave one for these kinds. Never an old one. */
function linkOf(kinds) {
  var links = (hub.counts && hub.work && hub.work.links) || {}, kind = (kinds || []).find(function (k) { return links[k]; });
  return kind ? links[kind] : '';
}
function noteOf(kinds) {
  var notes = (hub.counts && hub.work && hub.work.notes) || {};
  return (kinds || []).map(function (k) { return notes[k]; }).filter(Boolean).join('. ');
}

/** Everything a role can do from here: its own actions, then general ones, then pages of the workspaces on screen. */
function allActs(role, pages) {
  var list = [];
  function add(name, icon, id, path, rule) {
    if (!mayUse(id, path, rule)) return;
    var x = rule || {}, base = addressOf(path);
    list.push({ name: name, icon: icon, id: id, base: base, to: linkOf(x.kinds) || base, kinds: x.kinds || [], wait: x.wait, note: noteOf(x.kinds) });
  }
  HOME.ROLES[role].acts.concat(HOME.MORE_ACTS).forEach(function (a) { add(a[0], a[1], a[2], a[3], a[4]); });
  if (pages) hub.decks[role].forEach(function (id) {
    HOME.SPACES[id].pages.forEach(function (p) { add(p[0], HOME.pageIcon(p[0], id), id, p[1], { only: p[2] }); });
  });
  return list;
}
/** The eight that matter most now. */
function actsFor(role) { return HOME.rank(allActs(role, true), hub.work); }

// ── Drawing ──────────────────────────────────────────────────────────────────────────────────────

function icon(path, size, width) {
  return '<svg viewBox="0 0 24 24" width="' + size + '" height="' + size + '" fill="none" stroke="currentColor" stroke-width="' + (width || 2) +
    '" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="' + path + '"></path></svg>';
}
var tickSvg = '<svg class="hb-tk" viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path pathLength="100" d="' + TICK + '"></path></svg>';

function hydrateUserHeader(user) {
  var name = user.name || user.fullName || user.username || 'User';
  byId('u-av').textContent = (name.charAt(0) || 'U').toUpperCase();
  byId('u-name').textContent = name;
  if (window.MusterSidebar) byId('u-role').textContent = window.MusterSidebar.roleLabel(user);
  greet(firstNameOf(name));
}

/** 'Dr. S. RAGHAVAN' -> 'Raghavan': no title, no initials, no capitals. */
function firstNameOf(name) {
  var words = String(name).trim().split(/[\s.]+/).filter(Boolean).filter(function (w) { return !/^(dr|prof|mr|mrs|ms|miss|er)$/i.test(w); });
  var word = words.find(function (w) { return w.length > 2 || (w.length === 2 && w !== w.toUpperCase()); }) || words[0] || String(name);
  return word.length > 2 && word === word.toUpperCase() ? word.charAt(0) + word.slice(1).toLowerCase() : word;
}

function greet(name) {
  var h = Number(istNow().slice(0, 2)), hello = h < 12 ? 'Good morning' : h < 17 ? 'Good afternoon' : 'Good evening', title = byId('welcome-title');
  if (title.getAttribute('aria-label') === hello + ', ' + name) return;
  title.setAttribute('aria-label', hello + ', ' + name);
  title.innerHTML = hello + ',<span class="hb-name" aria-hidden="true">' + Array.from(name).map(function (ch, i) { return '<span style="--i:' + i + '">' + escapeHtml(ch) + '</span>'; }).join('') + '</span>';
}

function roleHasWaiting(role) {
  var deck = hub.decks[role] || [];
  return deck.some(function (id) {
    return hub.spaces[id] && hub.spaces[id].state === 'open' && waitingIn(id).length > 0;
  });
}

function drawRoles() {
  var strip = byId('hb-strip');
  strip.parentElement.hidden = hub.roles.length < 2 && !(window.matchMedia && window.matchMedia('(max-width:768px)').matches);
  strip.innerHTML = '<span class="hb-pill" aria-hidden="true"></span>' + hub.roles.map(function (role) {
    var dot = roleHasWaiting(role) ? '<em class="hb-role-dot" aria-label="has requests waiting"></em>' : '';
    return '<button class="hb-lab" type="button" data-role="' + role + '" aria-pressed="' + (role === hub.role) + '">' + escapeHtml(HOME.ROLES[role].name) + dot + '</button>';
  }).join('');
  MOTION.slideMarker(strip);
}

function drawNow(moving) {
  var line = nowLine(), say = byId('hb-now'), btn = byId('hb-go'), first = hub.acts[0];
  var text = line ? line.text : '';
  if (say.textContent !== text) {
    say.textContent = text;
    say.classList.remove('is-in');
    if (text) { void say.offsetWidth; say.classList.add('is-in'); }
  } else if (moving && text) { say.classList.remove('is-in'); void say.offsetWidth; say.classList.add('is-in'); }

  var act = line && line.act && mayUse(line.act[2], line.act[3]) ? { name: line.act[0], id: line.act[2], to: addressOf(line.act[3]) } : first;
  var extend = line && line.extend;
  btn.hidden = !act && !extend;
  if (btn.hidden) return;
  btn.querySelector('.hb-lb').textContent = extend ? 'Ask to extend' : act.name;
  btn.dataset.extend = extend || '';
  btn.dataset.go = extend ? '' : act.id;
  btn.href = extend ? '#' + extend : act.to;
}

function actFace(act, old) {
  var n = countKinds(act.kinds), path = HOME.ICONS[act.icon];
  return '<span class="hb-side' + (old ? ' hb-side--old' : '') + (n ? ' has-n' : '') + '"' + (old ? ' aria-hidden="true"' : '') + '><span class="hb-flood"></span>' +
    '<span class="hb-qtop"><span class="hb-tile"><svg viewBox="0 0 24 24" width="24" height="24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
    '<path class="i1" pathLength="100" d="' + path + '"></path><path class="i2" pathLength="100" stroke-width="3" d="' + TICK + '"></path></svg></span>' +
    '<span class="hb-cnt"' + (n ? '' : ' hidden') + '>' + n + '</span></span><span class="hb-qn">' + escapeHtml(act.name) + '</span></span>';
}
function actLabel(act) { var n = countKinds(act.kinds); return act.name + (n ? ', ' + n + ' waiting' : '') + (act.note ? '. ' + act.note : ''); }

/** old: the action this tile turns over from. */
function actHtml(act, i, old) {
  var wave = ((i % 4) + Math.floor(i / 4) * 1.6) * 64;
  return '<a class="hb-qa' + (old ? ' is-spin' : '') + '" href="' + escapeHtml(act.to) + '" data-go="' + act.id + '" data-act="' + i + '" aria-label="' + escapeHtml(actLabel(act)) +
    '"' + (act.note ? ' title="' + escapeHtml(act.note) + '"' : '') + ' aria-keyshortcuts="' + (i + 1) + '" style="--wave:' + Math.round(wave) + 'ms"><span class="hb-turn">' + actFace(act) + (old ? actFace(old, true) : '') + '</span></a>';
}
function endTurns() {
  document.querySelectorAll('.hb-side--old').forEach(function (el) { el.remove(); });
  document.querySelectorAll('.hb-qa.is-spin').forEach(function (el) { el.classList.remove('is-spin'); });
}

/** before: the actions of the role that leaves; each tile turns over from the old one to the new one. */
function drawActs(before) {
  hub.acts = actsFor(hub.role);
  byId('hb-acts').innerHTML = hub.acts.map(function (act, i) { return actHtml(act, i, before && (before[i] || before[0])); }).join('');
  var n = hub.acts.length;
  byId('hb-keyed').textContent = n > 1 ? 'Press 1 to ' + n + ' to run one' : '';
}

/** New answers can change which eight are shown. Only the tiles that differ turn over, and none while somebody is pointing at them. */
function updateActs() {
  var box = byId('hb-acts'), next = actsFor(hub.role), shown = hub.acts;
  var same = next.length === shown.length && next.every(function (act, i) { return act.base === shown[i].base && act.name === shown[i].name; });
  if (!same && (running || box.matches(':hover, :focus-within'))) {
    hub.actsWait = true; // drawn once the pointer or the focus has left
    next = shown.map(function (old) { return next.find(function (act) { return act.name === old.name; }) || old; });
  } else hub.actsWait = false;
  if (next.length !== shown.length) { drawActs(shown); setTimeout(endTurns, 1300); return; }
  hub.acts = next;
  var turned = false;
  box.querySelectorAll('.hb-qa').forEach(function (el, i) {
    var act = next[i], old = shown[i];
    if (act.name !== old.name) { box.classList.remove('is-first'); turned = true; el.outerHTML = actHtml(act, i, old); return; }
    el.setAttribute('href', act.to);
    if (act.note) el.title = act.note; else el.removeAttribute('title');
  });
  if (turned) setTimeout(endTurns, 1300);
}

/** Cards that take two columns, so the last row is never left with a gap. */
function wideCards(n) {
  if (n === 1) return [0];
  return [[], [0], [0, n - 1], [0, n - 2, n - 1]][(4 - n % 4) % 4];
}

function scopeText(id) {
  var page = hub.spaces[id].page || {}, is = readFlags(currentAccess, currentUser);
  if (id === 'teacher') return 'Your own classes';
  if (id === 'share') return 'View and comment';
  if (page.scope === 'shared') return 'Only what was shared with you';
  if (page.scope === 'own') return 'Your own classes';
  if (page.scope === 'institution' || (!page.scope && (is.sudo || is.principal || WHOLE_COLLEGE.indexOf(id) > -1))) return 'Whole college';
  var dept = page.dept || currentUser.dept || currentUser.department || '';
  return dept ? dept + ' only' : 'Your department only';
}

function chipOf(id, wide) {
  var space = hub.spaces[id];
  if (hub.asked[id]) return ['Requested'];
  if (space.state === 'locked') return ['Locked'];
  if (space.state === 'shut') return ['Closed'];
  if (endsSoon(id)) return ['Ends ' + shortDate(space.until)];
  var list = waitingIn(id);
  if (!list.length) return [];
  if (wide) return list.slice(0, 2).map(function (w) { return w.text; });
  return [list.reduce(function (sum, w) { return sum + w.n; }, 0) + ' waiting'];
}
function chipHtml(id, wide) {
  var parts = chipOf(id, wide);
  return '<span class="hb-chip"' + (parts.length ? '' : ' hidden') + '>' + escapeHtml(parts[0] || '') + (parts[1] ? '<span class="hb-more">, ' + escapeHtml(parts[1]) + '</span>' : '') + '</span>';
}
function openLabel(id) {
  var space = hub.spaces[id], name = window.MusterLoader.NAMES[id];
  if (space.state === 'locked') return name + ', locked. Ask for access';
  if (space.state === 'shut') return name + ', closed for maintenance';
  var parts = chipOf(id, true);
  return 'Open ' + name + (parts.length ? ', ' + parts.join(', ') : '');
}

function artHtml(id) {
  return '<svg viewBox="0 0 200 160" preserveAspectRatio="xMaxYMin meet">' + HOME.ART[id].map(function (s) {
    return '<path class="m ' + s[2] + '" pathLength="100" d="' + s[0] + '" fill="' + s[1] + '"' + (s[4] ? ' stroke="' + s[4] + '" stroke-width="' + s[5] + '" stroke-linecap="round" stroke-linejoin="round"' : '') + ' style="--d:' + s[3] + 'ms"></path>';
  }).join('') + '</svg>';
}

function backBody(id) {
  var space = hub.spaces[id], asked = hub.asked[id];
  if (asked) {
    var next = asked.status === 'pending_hod' ? 'Your HOD reviews it first, then a Sudo Admin confirms it.' : 'A Sudo Admin reviews it next.';
    return '<div class="hb-sent" role="status"><p><strong>Your request is in.</strong> ' + next + '</p><button class="hb-pg" type="button" data-do="withdraw">Withdraw request</button></div>';
  }
  if (space.state === 'locked' || hub.extend === id) {
    var draft = hub.draft[id] || (hub.draft[id] = { days: 7, why: '' });
    return '<form class="hb-form" data-ask="' + id + '" novalidate><fieldset class="hb-spans"><legend class="hb-sr">How long do you need it?</legend>' + SPANS.map(function (s) {
      return '<label><input type="radio" name="span-' + id + '" value="' + s[0] + '"' + (s[0] === draft.days ? ' checked' : '') + '><span>' + s[1] + '</span></label>';
    }).join('') + '</fieldset><input class="hb-why" id="hb-why-' + id + '" aria-label="What is it for?" placeholder="What is it for?" autocomplete="off" maxlength="500" value="' + escapeHtml(draft.why) + '">' +
      '<button class="hb-btn hb-btn--ask" type="submit"><span class="hb-lb">Ask for access</span>' + tickSvg + '</button></form>';
  }
  var soon = endsSoon(id), pages = pagesOf(id).slice(0, soon ? 4 : 6);
  return '<div class="hb-pages">' + pages.map(function (p, i) {
    return '<a class="hb-pg" href="' + escapeHtml(addressOf(p[1])) + '" data-go="' + id + '" style="--i:' + i + '">' + escapeHtml(p[0]) + '</a>';
  }).join('') + (soon ? '<button class="hb-pg hb-pg--wide" type="button" data-do="extend" style="--i:' + pages.length + '">Ask to extend</button>' : '') + '</div>';
}

function backHead(id) {
  var space = hub.spaces[id], until = space.state === 'open' && space.until;
  return '<div class="hb-bkhead"><div><h3>' + escapeHtml(window.MusterLoader.NAMES[id]) + '</h3><p>' +
    escapeHtml(space.state === 'locked' ? 'You don’t have access yet' : scopeText(id) + (until ? ', until ' + shortDate(until) : '')) + '</p></div>' +
    '<button class="hb-fb" type="button" data-do="turn" aria-label="Turn the card back">' + icon(CROSS, 19, 2.5) + '</button></div>';
}

function cardHtml(id, wide) {
  var space = hub.spaces[id], name = window.MusterLoader.NAMES[id], off = space.state !== 'open', shut = space.state === 'shut';
  var open = off
    ? '<button class="hb-open" type="button" data-do="' + (shut ? 'shut' : 'turn') + '" aria-label="' + escapeHtml(openLabel(id)) + '"></button>'
    : '<a class="hb-open" href="' + escapeHtml(homeOf(id)) + '" data-go="' + id + '" aria-label="' + escapeHtml(openLabel(id)) + '"></a>';
  return '<div class="hb-slot ws-' + id + (wide ? ' is-wide' : '') + (off ? ' is-off' : '') + '" data-id="' + id + '"><div class="hb-card live"><div class="hb-in">' +
    '<div class="hb-face hb-ft"><span class="hb-art" aria-hidden="true">' + artHtml(id) + '</span><span class="hb-shine" aria-hidden="true"></span>' + open +
    '<div class="hb-txt"><h3 class="hb-ttl">' + escapeHtml(name) + '</h3><p>' + escapeHtml(shut ? 'Closed for maintenance. It opens again when the admin finishes.' : HOME.SPACES[id].about) + '</p></div>' + chipHtml(id, wide) +
    (shut ? '' : '<button class="hb-fb hb-fb--turn" type="button" data-do="turn" aria-label="' + escapeHtml(off ? 'Ask for access to ' + name : 'Pages in ' + name) + '">' + icon(off ? HOME.ICONS.lock : HOME.ICONS.turn, 21, 2.3) + '</button>') +
    '</div><div class="hb-face hb-bk"><span class="hb-mback" aria-hidden="true"><svg viewBox="416 584 1215 961" width="116" height="92"><use href="#hb-left"></use><use href="#hb-right"></use><use href="#hb-tick"></use></svg></span>' +
    (shut ? '' : backHead(id) + '<div class="hb-body">' + backBody(id) + '</div>') + '</div></div></div></div>';
}

function drawDeck() {
  var ids = hub.decks[hub.role], wide = wideCards(ids.length);
  byId('hb-deck').innerHTML = ids.map(function (id, i) { return cardHtml(id, wide.indexOf(i) > -1); }).join('');
}

function drawEmpty(title, text, retry) {
  byId('hb-acts').innerHTML = '';
  byId('hb-keyed').textContent = '';
  byId('hb-quick').hidden = true;
  byId('hb-now').textContent = '';
  byId('hb-go').hidden = true;
  byId('hb-deck').innerHTML = '<div class="hb-empty"><h3>' + title + '</h3><p>' + text + '</p>' + (retry ? '<button class="hb-btn hb-btn--ask" type="button" data-do="retry"><span class="hb-lb">Try again</span>' + tickSvg + '</button>' : '') + '</div>';
}

/** New numbers: the badges change, and an action that became more pressing may take the place of another. */
function drawCounts() {
  updateActs();
  document.querySelectorAll('.hb-qa').forEach(function (el) {
    var act = hub.acts[el.dataset.act], n = act ? countKinds(act.kinds) : 0, badge = el.querySelector('.hb-cnt');
    if (Number(badge.textContent) === n && badge.hidden === !n) return;
    badge.textContent = n;
    badge.hidden = !n;
    el.querySelector('.hb-side').classList.toggle('has-n', n > 0);
    el.setAttribute('aria-label', actLabel(act));
  });
  document.querySelectorAll('.hb-slot').forEach(function (el) {
    var id = el.dataset.id, chip = el.querySelector('.hb-chip');
    var html = chipHtml(id, el.classList.contains('is-wide'));
    if (chip.outerHTML !== html) chip.outerHTML = html;
    el.querySelector('.hb-open').setAttribute('aria-label', openLabel(id));
  });
  document.querySelectorAll('#hb-strip .hb-lab').forEach(function (btn) {
    var role = btn.dataset.role, hasDot = roleHasWaiting(role), existing = btn.querySelector('.hb-role-dot');
    if (hasDot && !existing) {
      var dot = document.createElement('em');
      dot.className = 'hb-role-dot';
      dot.setAttribute('aria-label', 'has requests waiting');
      btn.appendChild(dot);
    } else if (!hasDot && existing) existing.remove();
  });
  drawNow();
}

/** Draws the page from currentAccess. Called again whenever access or the portal switches may have changed. */
function drawHub() {
  var is = readFlags(currentAccess, currentUser), spaces = readSpaces(currentAccess, currentUser, is), found = readDecks(spaces, is);
  hydrateUserHeader(currentUser);
  var sign = JSON.stringify([spaces, found]);
  if (sign === hub.shown) return;
  var again = Boolean(hub.shown);
  hub.shown = sign;
  hub.spaces = spaces;
  hub.roles = found.roles;
  hub.decks = found.decks;
  if (!hub.roles.length) {
    byId('hb-strip').parentElement.hidden = true;
    drawEmpty('No active workspaces assigned', 'Please contact your system administrator for access permissions.');
    return;
  }
  var last = again ? hub.role : sessionStorage.getItem('muster_home_role');
  hub.role = hub.roles.indexOf(last) > -1 ? last : mainRole(hub.roles);
  byId('hb-quick').hidden = false;
  drawRoles();
  drawActs();
  byId('hb-acts').classList.toggle('is-first', !again);
  drawDeck();
  drawNow();
  if (!hub.dealt) MOTION.deal(byId('hb-deck'), byId('hb-reg'), hub.decks[hub.role], 560);
  hub.dealt = true;
}

// ── Changing role: the register riffles, the actions turn over, the cards are dealt again ─────────────

var roleRun = 0;
function setRole(role) {
  if (role === hub.role || !hub.decks[role]) return;
  var run = ++roleRun, before = hub.acts, calm = MOTION.still(), strip = byId('hb-strip'), deck = byId('hb-deck'), reg = byId('hb-reg');
  hub.role = role;
  hub.extend = '';
  try { sessionStorage.setItem('muster_home_role', role); } catch (e) { /* the choice just is not kept */ }
  strip.querySelectorAll('.hb-lab').forEach(function (el) { el.setAttribute('aria-pressed', String(el.dataset.role === role)); });
  MOTION.slideMarker(strip);
  byId('hb-acts').classList.remove('is-first');
  drawActs(calm ? null : before);
  drawNow(true);
  if (calm) { drawDeck(); return; }

  riffle(reg);
  deck.querySelectorAll('.hb-slot').forEach(function (el) { if (hub.decks[role].indexOf(el.dataset.id) < 0) el.classList.add('is-bye'); });
  setTimeout(function () {
    if (run !== roleRun) return;
    var from = MOTION.spots(deck);
    drawDeck();
    MOTION.fly(deck, from);
    MOTION.deal(deck, reg, hub.decks[role].filter(function (id) { return !from[id]; }), 60);
  }, 200);
  setTimeout(function () {
    if (run !== roleRun) return;
    endTurns();
  }, 1300);
}

function riffle(reg) {
  reg.querySelectorAll('.hb-leaf').forEach(function (el) { el.remove(); });
  var leaves = [0, 1, 2].map(function (i) {
    return '<div class="hb-leaf" style="--i:' + i + ';--z:' + (3 - i) + 'px"><span><svg viewBox="1023.5 584 607.5 961"><use href="#hb-right"></use>' + (i ? '' : '<use href="#hb-tick"></use>') + '<use class="hb-shade" href="#hb-pageR"></use></svg></span><span class="hb-rev"><svg viewBox="416 584 607.5 961"><use href="#hb-left"></use><use class="hb-shade" href="#hb-pageL"></use></svg></span></div>';
  });
  reg.insertAdjacentHTML('beforeend', leaves.join(''));
  var tick = reg.querySelector('.hb-regtick'), again = tick.cloneNode(true);
  again.style.animationDelay = '.9s';
  tick.replaceWith(again);
  setTimeout(function () { reg.querySelectorAll('.hb-leaf').forEach(function (el) { el.remove(); }); }, 1300);
}

// ── Cards that turn: pages on the back, or a request for access ─────────────────────────────────────

function turnCard(slot, flip) {
  var id = slot.dataset.id, on = flip === undefined ? !slot.classList.contains('is-flipped') : flip;
  document.querySelectorAll('.hb-slot.is-flipped').forEach(function (el) { if (el !== slot) el.classList.remove('is-flipped'); });
  slot.classList.toggle('is-flipped', on);
  setTimeout(function () { // the other side can take the focus once the card is past half way
    if (!slot.isConnected || slot.classList.contains('is-flipped') !== on) return;
    var target = on ? slot.querySelector('.hb-form input:checked, .hb-body a, .hb-body button') || slot.querySelector('.hb-bk .hb-fb') : slot.querySelector('.hb-fb--turn');
    if (target) target.focus({ preventScroll: true });
    if (!on && hub.extend === id) { hub.extend = ''; redrawBack(id); }
  }, MOTION.still() ? 0 : 440);
}
function redrawBack(id) {
  var slot = document.querySelector('.hb-slot[data-id="' + id + '"]');
  if (slot) slot.querySelector('.hb-body').innerHTML = backBody(id);
}
function askToExtend(id) {
  var slot = document.querySelector('.hb-slot[data-id="' + id + '"]');
  if (!slot) return;
  hub.extend = id;
  redrawBack(id);
  slot.scrollIntoView({ block: 'nearest', behavior: MOTION.still() ? 'auto' : 'smooth' });
  if (slot.classList.contains('is-flipped')) slot.querySelector('.hb-form input:checked').focus({ preventScroll: true });
  else turnCard(slot, true);
}

function sendRequest(form) {
  var id = form.dataset.ask, draft = hub.draft[id], why = form.querySelector('.hb-why'), btn = form.querySelector('.hb-btn');
  draft.why = why.value.trim();
  if (!draft.why) {
    why.setAttribute('aria-invalid', 'true');
    why.placeholder = 'Add a reason so it can be decided';
    why.focus();
    return;
  }
  var is = readFlags(currentAccess, currentUser);
  btn.disabled = true;
  btn.querySelector('.hb-lb').textContent = 'Sending…';
  callApi('POST', '/access-requests', { page: id, scope: is.sudo || is.principal ? 'institution' : 'department', durationDays: draft.days, reason: draft.why }).then(function (data) {
    hub.asked[id] = { requestId: data.requestId, status: data.status };
    hub.extend = '';
    delete hub.draft[id];
    redrawBack(id);
    drawCounts();
  }).catch(function (err) {
    btn.disabled = false;
    btn.querySelector('.hb-lb').textContent = 'Ask for access';
    dbToast('Unable to send your access request right now', 'error', err);
  });
}
function withdrawRequest(id, btn) {
  btn.disabled = true;
  callApi('POST', '/access-requests/' + encodeURIComponent(hub.asked[id].requestId) + '/withdraw').then(function () {
    delete hub.asked[id];
    redrawBack(id);
    drawCounts();
    var first = document.querySelector('.hb-slot[data-id="' + id + '"] .hb-body input, .hb-slot[data-id="' + id + '"] .hb-body a');
    if (first) first.focus({ preventScroll: true });
  }).catch(function (err) {
    btn.disabled = false;
    dbToast('Unable to withdraw your request right now', 'error', err);
  });
}

// ── Find a page or action ────────────────────────────────────────────────────────────────────────────

var find = { hits: [], at: 0 };

function findHits(words) {
  var all = [], names = window.MusterLoader.NAMES, deck = hub.decks[hub.role] || [];
  // The eight on screen first, then every other action of this person's roles
  var known = {};
  hub.acts.concat.apply(hub.acts, [hub.role].concat(hub.roles).map(function (role) { return allActs(role); })).forEach(function (a) {
    if (known[a.name] || (a.wait && !HOME.reason(a, hub.work))) return;
    known[a.name] = true;
    all.push({ name: a.name, sub: 'Quick action', id: a.id, icon: a.icon, to: a.to });
  });
  Object.keys(HOME.SPACES).forEach(function (id) {
    var space = hub.spaces[id];
    if (!space || (space.state === 'locked' && deck.indexOf(id) < 0)) return;
    all.push({ name: names[id], sub: space.state === 'locked' ? 'Ask for access' : space.state === 'shut' ? 'Closed for now' : 'Workspace', id: id, icon: HOME.SPACES[id].icon, to: space.state === 'open' ? homeOf(id) : '' });
  });
  Object.keys(HOME.SPACES).forEach(function (id) {
    if (hub.spaces[id]) pagesOf(id).forEach(function (p) { all.push({ name: p[0], sub: names[id], id: id, icon: HOME.pageIcon(p[0], id), to: addressOf(p[1]) }); });
  });
  return all.filter(function (h) {
    var text = (h.name + ' ' + h.sub).toLowerCase();
    return words.every(function (w) { return text.indexOf(w) > -1; });
  }).slice(0, 8);
}
function drawFind() {
  var words = byId('hb-find-in').value.trim().toLowerCase().split(/\s+/).filter(Boolean);
  find.hits = findHits(words);
  find.at = 0;
  byId('hb-find-list').innerHTML = find.hits.map(function (h, i) {
    return '<a class="hb-hit" id="hb-hit-' + i + '" role="option" tabindex="-1" data-hit="' + i + '"' + (h.to ? ' href="' + escapeHtml(h.to) + '"' : '') + ' style="--i:' + i + '"><span class="hb-hit-ic ws-' + h.id + '" aria-hidden="true">' + icon(HOME.ICONS[h.icon], 20) + '</span>' +
      '<span class="hb-hit-n">' + escapeHtml(h.name) + '</span><span class="hb-hit-s">' + escapeHtml(h.sub) + '</span></a>';
  }).join('');
  byId('hb-find-none').hidden = find.hits.length > 0;
  markHit();
}
function markHit() {
  var list = byId('hb-find-list');
  list.style.setProperty('--at', find.at);
  list.classList.toggle('is-empty', !find.hits.length);
  list.querySelectorAll('.hb-hit').forEach(function (el, i) { el.setAttribute('aria-selected', String(i === find.at)); });
  if (find.hits.length) {
    byId('hb-find-in').setAttribute('aria-activedescendant', 'hb-hit-' + find.at);
    byId('hb-hit-' + find.at).scrollIntoView({ block: 'nearest' });
  } else byId('hb-find-in').removeAttribute('aria-activedescendant');
}
function openFind() {
  var box = byId('hb-find-box'), at = byId('hb-find').getBoundingClientRect();
  if (box.open || !hub.roles.length) return;
  box.style.setProperty('--fx', Math.round(at.left + at.width / 2 - window.innerWidth / 2) + 'px');
  box.style.setProperty('--fy', Math.round(at.top - 78) + 'px');
  byId('hb-find-in').value = '';
  box.showModal();
  drawFind();
  byId('hb-find-in').focus();
}
function useHit(i) {
  var hit = find.hits[i], box = byId('hb-find-box');
  if (!hit) return;
  if (hit.to) { MOTION.launch(hit.id, hit.to, byId('hb-hit-' + i)); box.close(); return; }
  box.close();
  if (hub.spaces[hit.id].state === 'shut') sayShut(hit.id);
  else {
    var slot = document.querySelector('.hb-slot[data-id="' + hit.id + '"]');
    slot.scrollIntoView({ block: 'nearest' });
    turnCard(slot, true);
  }
}

// ── Pressing things ───────────────────────────────────────────────────────────────────────────────────

function sayShut(id) { dbToast(window.MusterLoader.NAMES[id] + ' is currently disabled by administrator for maintenance.', 'warn'); }

var running = false;
/** A quick action shows its tick for a moment, then opens. */
function runAct(el) {
  if (running) return;
  running = true;
  el.classList.add('is-done');
  setTimeout(function () { running = false; MOTION.launch(el.dataset.go, el.getAttribute('href'), el); }, MOTION.still() ? 0 : 380);
}

function plainClick(e) { return e.button === 0 && !e.ctrlKey && !e.metaKey && !e.shiftKey && !e.altKey; }

// This page has the strict security rule, so no inline handlers
document.addEventListener('click', function (e) {
  var el = e.target.closest('[data-role],[data-do],[data-hit],[data-go],#hb-find,#hb-dock-find,#hb-find-close,#hb-find-box');
  if (!el) return;
  var slot = el.closest('.hb-slot');
  if (el.id === 'hb-find' || el.id === 'hb-dock-find') { openFind(); return; }
  if (el.id === 'hb-find-close') { byId('hb-find-box').close(); return; }
  if (el.id === 'hb-find-box') { if (e.target === el) el.close(); return; } // outside the panel
  if (el.dataset.role) { setRole(el.dataset.role); return; }
  if (el.dataset.do) {
    switch (el.dataset.do) {
      case 'turn': turnCard(slot); break;
      case 'shut': sayShut(slot.dataset.id); break;
      case 'extend': askToExtend(slot.dataset.id); break;
      case 'withdraw': withdrawRequest(slot.dataset.id, el); break;
      case 'retry': window.location.reload(); break;
    }
    return;
  }
  if (!plainClick(e)) return; // a new tab or window works as on any link
  e.preventDefault();
  if (el.dataset.hit) useHit(Number(el.dataset.hit));
  else if (el.dataset.extend) askToExtend(el.dataset.extend);
  else if (el.classList.contains('hb-qa')) runAct(el);
  else if (el.dataset.go) MOTION.launch(el.dataset.go, el.getAttribute('href'), el);
});
document.addEventListener('submit', function (e) {
  if (!e.target.dataset.ask) return;
  e.preventDefault();
  sendRequest(e.target);
});
document.addEventListener('input', function (e) {
  if (e.target.id === 'hb-find-in') { drawFind(); return; }
  var form = e.target.closest('.hb-form');
  if (!form) return;
  var draft = hub.draft[form.dataset.ask];
  if (e.target.type === 'radio') draft.days = Number(e.target.value);
  else { draft.why = e.target.value; e.target.removeAttribute('aria-invalid'); }
});
byId('hb-find-list').addEventListener('mousemove', function (e) {
  var hit = e.target.closest('.hb-hit');
  if (hit && Number(hit.dataset.hit) !== find.at) { find.at = Number(hit.dataset.hit); markHit(); }
});
document.addEventListener('keydown', function (e) {
  var box = byId('hb-find-box');
  if ((e.ctrlKey || e.metaKey) && !e.altKey && e.key.toLowerCase() === 'k') { e.preventDefault(); openFind(); return; }
  if (box.open) {
    var n = find.hits.length;
    if (n && (e.key === 'ArrowDown' || e.key === 'ArrowUp')) { e.preventDefault(); find.at = (find.at + (e.key === 'ArrowDown' ? 1 : n - 1)) % n; markHit(); }
    else if (e.key === 'Enter') { e.preventDefault(); useHit(find.at); }
    return;
  }
  if (e.key === 'Escape') {
    var flipped = document.querySelector('.hb-slot.is-flipped');
    if (flipped && !document.querySelector('.msb-prof.is-open')) turnCard(flipped, false);
    return;
  }
  if (e.ctrlKey || e.metaKey || e.altKey || e.target.closest('input,textarea,select,[contenteditable]') || document.querySelector('.msb-prof.is-open,.hb-sheet')) return;
  if (e.key === '/') { e.preventDefault(); openFind(); return; }
  if (/^[1-8]$/.test(e.key)) {
    var act = document.querySelector('.hb-qa[data-act="' + (e.key - 1) + '"]');
    if (act) runAct(act);
  }
});
window.addEventListener('resize', function () { MOTION.slideMarker(byId('hb-strip')); });

// ── Loading ─────────────────────────────────────────────────────────────────────────────────────────────

function fetchAccessAuthority() {
  if (!getToken()) return Promise.resolve(null);
  return callApi('GET', '/auth/access?_t=' + Date.now()).then(function (data) {
    if (!data.ok && !data.pages && !data.accessRole) return null;
    try { sessionStorage.setItem('eams_access', JSON.stringify(data)); } catch (e) { /* storage full or blocked: only this page needs it */ }
    return data;
  });
}

function onAccessReceived(access) {
  if (!access) return;
  if (access.mustChangePassword || access.code === 'PASSWORD_CHANGE_REQUIRED' || (access.user && access.user.mustChangePassword)) {
    if (window.Guard && typeof window.Guard.redirectToPasswordChange === 'function' && window.Guard.redirectToPasswordChange(access)) return;
  }
  if (access.kind === 'student' || access.accessRole === 'student' || (access.user && access.user.role === 'student')) {
    window.location.replace('/student');
    return;
  }
  currentAccess = access;
  currentUser = getUser() || {};
  if (access.user) {
    currentUser = Object.assign({}, currentUser, {
      name: access.user.name || access.user.fullName || currentUser.name,
      username: access.user.username || currentUser.username,
      dept: access.user.department || currentUser.dept || '',
      deptId: access.user.deptId || currentUser.deptId,
      role: access.user.role || currentUser.role,
      accessRole: access.accessRole || access.user.accessRole
    });
  }
  drawHub();
}

function fetchPortalStatus() {
  return fetch('/api/settings/public?_t=' + Date.now()).then(function (r) { return r.json(); }).then(function (pub) {
    if (!pub) return;
    var inst = pub.institution || {}, line = byId('sel-inst-sub');
    document.title = 'Workspace Hub · ' + (inst.institutionShort || 'Muster');
    line.textContent = inst.institutionName || '';
    line.hidden = !inst.institutionName;
    if (!pub.pages) return;
    portalPagesState = pub.pages;
    window._pubSettings = pub;
    if (!leaveIfClosed() && currentAccess) drawHub();
  });
}

/** Settings can hide the hub for everyone, or close it for teachers with no other role. */
function leaveIfClosed() {
  var is = readFlags(currentAccess, currentUser), own = portalPagesState.pageSelector;
  if (own === 'hidden' || own === false) {
    var landing = currentAccess && currentAccess.landing, to = '/teacher';
    if (is.sudo || is.super || is.sub || is.admin) to = '/admin';
    else if (landing && landing !== 'selector.html') to = window.MusterRoute ? window.MusterRoute.toAddress(landing) : '/' + String(landing).replace(/^\/+/, '');
    window.location.replace(to);
    return true;
  }
  if (own === 'disabled' && !is.sudo && !is.admin && !is.hod && !is.ttc && currentUser.role === 'teacher') {
    window.location.replace('/teacher');
    return true;
  }
  return false;
}

function myTrackId() { return (currentAccess && currentAccess.user && currentAccess.user.trackId) || currentUser.trackId || ''; }

/** What waits for this person, in one small answer (services/homeWork.js). Without it the page still works, with the usual actions. */
var workAt = 0;
function fetchWork() {
  if (Date.now() - workAt < 30000) return;
  workAt = Date.now();
  var spaces = hub.spaces;
  function quiet(path) { return callApi('GET', path).catch(function () { return null; }); }
  var none = Promise.resolve(null);
  var asks = Object.keys(spaces).some(function (id) { return spaces[id].state === 'locked' || endsSoon(id); });
  Promise.all([
    quiet('/home/work'),
    asks ? quiet('/access-requests?status=pending_hod') : none,
    asks ? quiet('/access-requests?status=pending_sudo') : none
  ]).then(function (got) {
    var work = got[0] && got[0].data, me = myTrackId(), asked = {};
    if (work) {
      hub.work = work;
      hub.counts = work.counts || {};
      hub.day = work.day || [];
      hub.board = work.board;
      // Kept so that the next visit starts with the right eight. Names of classes and people are not kept.
      try { sessionStorage.setItem(WORK_KEY, JSON.stringify({ me: me, work: { counts: work.counts, now: work.now, due: work.due, off: work.off, advisor: work.advisor } })); } catch (e) { /* storage full or blocked */ }
    } else workAt = 0; // try again the next time the page gets the focus
    [].concat((got[1] && got[1].requests) || [], (got[2] && got[2].requests) || []).forEach(function (r) {
      if (!me || (r.requestedBy || {}).trackId !== me || (r.forTeacherTrackId && r.forTeacherTrackId !== me)) return;
      (r.pages || []).forEach(function (id) { asked[id] = { requestId: r.requestId, status: r.status }; });
    });
    if (got[1] && got[2]) {
      hub.asked = asked;
      Object.keys(asked).forEach(redrawBack);
    }
    if (hub.roles.length) drawCounts();
  });
}
/** The answer of the last visit in this tab, for the order of the actions only. */
function recallWork() {
  var kept = readSaved(WORK_KEY);
  if (kept && kept.work && kept.me && kept.me === myTrackId()) hub.work = kept.work;
}
['pointerleave', 'focusout'].forEach(function (type) {
  byId('hb-acts').addEventListener(type, function () { if (hub.actsWait) setTimeout(function () { if (hub.actsWait) drawCounts(); }, 200); });
});

(function startHome() {
  if (currentUser.role === 'student') {
    window.location.replace('/student');
    return;
  }
  if (window.PageRoutes) window.PageRoutes.start();
  if (!getToken() && !currentUser.username && !currentUser.trackId) return; // guard.js sends them to the sign-in page

  MOTION.wire(document);
  hydrateUserHeader(currentUser);
  byId('app-shell').classList.add('vis');
  if (typeof flushToastQueue === 'function') flushToastQueue();
  recallWork();
  if (currentAccess) onAccessReceived(currentAccess);

  function sync() {
    return Promise.all([
      fetchAccessAuthority().catch(function (err) { console.warn('[Home] access:', err.message); return null; }),
      fetchPortalStatus().catch(function (err) { console.warn('[Home] settings:', err.message); })
    ]).then(function (got) {
      var access = got[0] || (window.Guard && window.Guard.getAccess()) || currentAccess;
      if (access) { onAccessReceived(access); fetchWork(); }
      else drawEmpty('Your workspaces did not load', 'Check the connection, then try again.', true);
    });
  }
  sync();
  if (window.Guard && typeof window.Guard.onReady === 'function') window.Guard.onReady(onAccessReceived);
  window.addEventListener('eams:guard:ready', function (e) { onAccessReceived(e.detail); });
  window.addEventListener('focus', sync);
  window.addEventListener('storage', function (e) { // signed in as someone else, or rights changed, in another tab
    if (e.key === 'eams_access' && e.newValue) onAccessReceived(readSaved('eams_access'));
  });
})();

function openUserProfile() { if (window.MusterSidebar) window.MusterSidebar.openProfile(); }
window.openUserProfile = openUserProfile;
if (window.MusterSidebar) window.MusterSidebar.configure({ profile: openUserProfile });

// ── Medium Notifications Popup on Selector Page ─────────────────────────────────────────────────
(function initSelectorNotifications() {
  var modal = byId('m-sel-notifications');
  var bellBtn = byId('hb-bell');
  var bodyEl = byId('hb-ntf-body');
  var subEl = byId('hb-ntf-sub');
  var closeX = byId('hb-ntf-x');
  var closeBtn = byId('hb-ntf-close');
  var readAllBtn = byId('hb-ntf-readall');
  var openAllLink = byId('hb-ntf-open-all');
  var unreadN = byId('hb-ntf-unread-n');
  var actN = byId('hb-ntf-act-n');
  if (!modal || !bellBtn || !bodyEl) return;

  var LIMIT = 25;
  var CAT_ICONS = {
    leave: 'send', att: 'check-circle', tt: 'calendar', sub: 'repeat',
    ann: 'info', grv: 'ticket', acc: 'key', sec: 'lock', bulk: 'upload', sys: 'settings'
  };
  var CAT_LABELS = {
    leave: 'Leave & OD', att: 'Attendance', tt: 'Timetable', sub: 'Substitutions',
    ann: 'Announcement', grv: 'Grievance', acc: 'Access', sec: 'Security', bulk: 'Bulk upload', sys: 'System'
  };
  var st = { open: false, tab: 'all', page: 1, total: 0, rows: [], home: '/teacher/notifications', unread: 0, needsYou: 0, loading: false, loadingMore: false, error: '', seq: 0 };

  function el(tag, cls, text) {
    var n = document.createElement(tag);
    if (cls) n.className = cls;
    if (text !== undefined && text !== null) n.textContent = String(text);
    return n;
  }

  function formatWhen(iso) {
    if (!iso) return '';
    var d = new Date(iso);
    if (isNaN(d)) return '';
    var now = new Date();
    var start = function (x) { return new Date(x.getFullYear(), x.getMonth(), x.getDate()).getTime(); };
    var days = Math.round((start(now) - start(d)) / 86400000);
    var t = d.toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' });
    if (days <= 0) return 'Today, ' + t;
    if (days === 1) return 'Yesterday';
    return d.toLocaleDateString('en-GB', { day: 'numeric', month: 'short' });
  }

  function inboxCall(method, path, body) {
    var headers = { 'Authorization': 'Bearer ' + getToken(), 'Cache-Control': 'no-cache', 'X-Background-Request': method === 'GET' ? 'true' : 'false' };
    if (body) headers['Content-Type'] = 'application/json';
    return fetch('/api/inbox' + path, { method: method, cache: 'no-store', headers: headers, body: body ? JSON.stringify(body) : undefined }).then(function (r) {
      return r.json().catch(function () { return {}; }).then(function (data) {
        if (!r.ok || data.error) throw new Error(data.error || 'Could not load notifications');
        return data;
      });
    });
  }

  function syncBellCount(count) {
    var badge = byId('mbell-count');
    if (badge) {
      badge.textContent = count > 99 ? '99+' : String(count);
      badge.hidden = !count;
    }
    bellBtn.setAttribute('aria-label', count ? 'Notifications, ' + count + ' unread' : 'Notifications');
  }

  function renderHeader() {
    var parts = [];
    if (st.unread > 0) parts.push(st.unread + ' unread');
    else parts.push('All caught up');
    if (st.needsYou > 0) parts.push(st.needsYou + ' need' + (st.needsYou === 1 ? 's' : '') + ' action');
    if (subEl) subEl.textContent = parts.join(' · ');
    if (unreadN) { unreadN.textContent = st.unread > 99 ? '99+' : String(st.unread); unreadN.hidden = !st.unread; }
    if (actN) { actN.textContent = st.needsYou > 99 ? '99+' : String(st.needsYou); actN.hidden = !st.needsYou; }
    if (readAllBtn) readAllBtn.hidden = st.unread <= 0;
    if (openAllLink && st.home) openAllLink.setAttribute('href', st.home);
    modal.querySelectorAll('[data-ntf-tab]').forEach(function (b) {
      var on = b.getAttribute('data-ntf-tab') === st.tab;
      b.classList.toggle('act', on);
      b.setAttribute('aria-pressed', String(on));
    });
  }

  function renderBody() {
    bodyEl.replaceChildren();
    if (st.loading) {
      var sk = el('div', 'hb-ntf-skel');
      for (var i = 0; i < 4; i++) {
        var row = el('div', 'hb-ntf-skel-row');
        row.appendChild(el('span', 'hb-ntf-skel-ic'));
        var lines = el('span', 'hb-ntf-skel-lines');
        lines.appendChild(el('i'));
        lines.appendChild(el('i'));
        row.appendChild(lines);
        sk.appendChild(row);
      }
      bodyEl.appendChild(sk);
      return;
    }
    if (st.error) {
      var errBox = el('div', 'hb-ntf-empty');
      var eic = el('span', 'hb-ntf-eic');
      var ic = document.createElement('re-icon'); ic.setAttribute('icon', 'alert-circle'); ic.setAttribute('size', '22'); eic.appendChild(ic);
      errBox.appendChild(eic);
      errBox.appendChild(el('b', '', 'Notifications did not load'));
      errBox.appendChild(el('span', '', st.error));
      var retry = el('button', 'btn-out btn-sm', 'Try again');
      retry.type = 'button';
      retry.addEventListener('click', function () { load(1, false); });
      errBox.appendChild(retry);
      bodyEl.appendChild(errBox);
      return;
    }
    if (!st.rows.length) {
      var empty = el('div', 'hb-ntf-empty');
      var emIc = el('span', 'hb-ntf-eic');
      var bIc = document.createElement('re-icon'); bIc.setAttribute('icon', 'bell'); bIc.setAttribute('size', '22'); emIc.appendChild(bIc);
      empty.appendChild(emIc);
      empty.appendChild(el('b', '', st.tab === 'unread' ? 'You’re all caught up' : st.tab === 'action' ? 'Nothing needs your action' : 'No notifications yet'));
      empty.appendChild(el('span', '', st.tab === 'unread' ? 'New notices appear here.' : st.tab === 'action' ? 'Requests waiting for your decision appear here.' : 'Notices addressed to you appear here.'));
      bodyEl.appendChild(empty);
      return;
    }
    var list = el('ul', 'hb-ntf-list');
    st.rows.forEach(function (r) {
      var li = el('li', 'hb-ntf-item');
      var unread = r.state === 'unread';
      var urgent = r.priority === 'Urgent';
      var needsAct = Array.isArray(r.actions) && r.actions.length > 0;
      var btn = el('button', 'hb-ntf-row' + (unread ? ' is-unread' : '') + (urgent ? ' is-urgent' : ''));
      btn.type = 'button';

      var icWrap = el('span', 'hb-ntf-ic');
      var ri = document.createElement('re-icon');
      ri.setAttribute('icon', CAT_ICONS[r.category] || 'bell');
      ri.setAttribute('size', '17');
      ri.setAttribute('aria-hidden', 'true');
      icWrap.appendChild(ri);

      var main = el('span', 'hb-ntf-main');
      var top = el('span', 'hb-ntf-top');
      top.appendChild(el('b', 'hb-ntf-title', r.title || 'Notification'));
      var when = el('span', 'hb-ntf-when', formatWhen(r.createdAt));
      if (unread) when.appendChild(el('span', 'hb-ntf-dot'));
      top.appendChild(when);
      main.appendChild(top);

      if (r.body) main.appendChild(el('p', 'hb-ntf-prev', r.body));

      var tags = el('span', 'hb-ntf-tags');
      if (urgent) tags.appendChild(el('span', 'hb-ntf-tag is-urgent', 'Urgent'));
      if (needsAct) tags.appendChild(el('span', 'hb-ntf-tag is-action', 'Needs action'));
      if (CAT_LABELS[r.category]) tags.appendChild(el('span', 'hb-ntf-tag', CAT_LABELS[r.category]));
      if (tags.childNodes.length) main.appendChild(tags);

      btn.appendChild(icWrap);
      btn.appendChild(main);
      btn.addEventListener('click', function () { openItem(r); });
      li.appendChild(btn);
      list.appendChild(li);
    });
    bodyEl.appendChild(list);

    if (st.rows.length < st.total) {
      var moreWrap = el('div', 'hb-ntf-more');
      var moreBtn = el('button', 'btn-out btn-sm', st.loadingMore ? 'Loading…' : 'Load more (' + (st.total - st.rows.length) + ' left)');
      moreBtn.type = 'button';
      moreBtn.disabled = st.loadingMore;
      moreBtn.addEventListener('click', function () { load(st.page + 1, true); });
      moreWrap.appendChild(moreBtn);
      bodyEl.appendChild(moreWrap);
    }
  }

  function load(page, append) {
    var seq = ++st.seq;
    st.error = '';
    if (append) st.loadingMore = true;
    else { st.loading = true; st.page = 1; }
    renderHeader();
    renderBody();
    var asks = [inboxCall('GET', '?tab=' + encodeURIComponent(st.tab) + '&page=' + page + '&limit=' + LIMIT)];
    if (!append) asks.push(inboxCall('GET', '/summary'));
    return Promise.all(asks).then(function (got) {
      if (seq !== st.seq) return;
      var data = got[0].data || [];
      st.total = (got[0].meta && got[0].meta.total) != null ? got[0].meta.total : data.length;
      st.page = page;
      if (append) {
        var seen = {};
        st.rows.forEach(function (x) { seen[x.id] = true; });
        st.rows = st.rows.concat(data.filter(function (x) { return !seen[x.id]; }));
      } else {
        st.rows = data;
      }
      if (got[1] && got[1].data) {
        st.unread = Number(got[1].data.unread) || 0;
        st.needsYou = Number(got[1].data.needsYou) || 0;
        if (got[1].data.home) st.home = got[1].data.home;
        syncBellCount(st.unread);
      }
    }).catch(function (err) {
      if (seq !== st.seq) return;
      if (!append) st.error = err.message || 'Check your connection and try again.';
      else if (window.dbToast) window.dbToast('Could not load more notifications', 'error');
    }).then(function () {
      if (seq !== st.seq) return;
      st.loading = false;
      st.loadingMore = false;
      renderHeader();
      renderBody();
    });
  }

  function openItem(row) {
    if (row.state === 'unread') {
      row.state = 'read';
      st.unread = Math.max(0, st.unread - 1);
      syncBellCount(st.unread);
      renderHeader();
      inboxCall('POST', '/read', { ids: [row.id] }).catch(function () {});
    }
    var fallback = (st.home || '/teacher/notifications') + (row.id ? '?n=' + encodeURIComponent(row.id) : '');
    inboxCall('GET', '/' + encodeURIComponent(row.id) + '/open').then(function (out) {
      var target = out && out.data && out.data.path;
      var safe = window.MusterRoute && typeof window.MusterRoute.safeReturn === 'function' ? window.MusterRoute.safeReturn(target) : null;
      window.location.assign(safe && safe !== '#' ? safe : fallback);
    }).catch(function () {
      window.location.assign(fallback);
    });
  }

  function openPopup() {
    if (st.open) return;
    st.open = true;
    modal.classList.add('open');
    document.body.classList.add('modal-open');
    load(1, false);
    if (closeX) closeX.focus();
  }

  function closePopup() {
    if (!st.open) return;
    st.open = false;
    modal.classList.remove('open');
    document.body.classList.remove('modal-open');
    bellBtn.focus();
  }

  // Intercept left-clicks on selector header bell (capture phase beats notifications.page.js); profile menu link navigates directly to Notifications
  document.addEventListener('click', function (e) {
    var target = e.target.closest && e.target.closest('#hb-bell');
    if (!target) return;
    if (e.metaKey || e.ctrlKey || e.shiftKey || e.button === 1) return;
    e.preventDefault();
    e.stopPropagation();
    var pbtn = document.querySelector('.msb-pbtn[aria-expanded="true"]');
    if (pbtn) pbtn.click();
    openPopup();
  }, true);

  modal.addEventListener('click', function (e) {
    if (e.target === modal) { closePopup(); return; }
    var tabBtn = e.target.closest && e.target.closest('[data-ntf-tab]');
    if (tabBtn) {
      var nextTab = tabBtn.getAttribute('data-ntf-tab');
      if (nextTab !== st.tab) { st.tab = nextTab; load(1, false); }
    }
  });
  if (closeX) closeX.addEventListener('click', closePopup);
  if (closeBtn) closeBtn.addEventListener('click', closePopup);
  if (readAllBtn) {
    readAllBtn.addEventListener('click', function () {
      readAllBtn.disabled = true;
      inboxCall('POST', '/read', {}).then(function () {
        st.rows.forEach(function (r) { r.state = 'read'; });
        st.unread = 0;
        syncBellCount(0);
        if (window.dbToast) window.dbToast('All notifications marked as read', 'success');
        load(1, false);
      }).catch(function () {
        if (window.dbToast) window.dbToast('Could not mark all as read', 'error');
      }).then(function () {
        readAllBtn.disabled = false;
      });
    });
  }
  document.addEventListener('keydown', function (e) {
    if (e.key === 'Escape' && st.open) { e.preventDefault(); closePopup(); }
  });
  window.addEventListener('muster:inbox-update', function () {
    if (st.open) load(1, false);
  });
})();
