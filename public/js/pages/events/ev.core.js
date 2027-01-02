(function () {
  'use strict';

  var ICO = {
    cal: '<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="4" width="18" height="18" rx="2"/><path d="M16 2v4M8 2v4M3 10h18"/></svg>',
    plus: '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round"><path d="M12 5v14M5 12h14"/></svg>',
    copy: '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="9" y="9" width="13" height="13" rx="2"/><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"/></svg>',
    back: '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="m15 18-6-6 6-6"/></svg>',
    next: '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="m9 18 6-6-6-6"/></svg>',
    check: '<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.8" stroke-linecap="round" stroke-linejoin="round"><path d="M20 6 9 17l-5-5"/></svg>',
    checkSm: '<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.8" stroke-linecap="round" stroke-linejoin="round"><path d="M20 6 9 17l-5-5"/></svg>',
    search: '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><circle cx="11" cy="11" r="8"/><path d="m21 21-4.3-4.3"/></svg>',
    chevDown: '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="m6 9 6 6 6-6"/></svg>',
    trash: '<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M3 6h18M8 6V4h8v2M19 6l-1 14H6L5 6"/></svg>',
    alert: '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 9v4M12 17h.01M10.3 3.9 1.8 18a2 2 0 0 0 1.7 3h17a2 2 0 0 0 1.7-3L13.7 3.9a2 2 0 0 0-3.4 0Z"/></svg>',
    info: '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="10"/><path d="M12 16v-4M12 8h.01"/></svg>',
    clock: '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="10"/><path d="M12 6v6l4 2"/></svg>',
    doc: '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/><path d="M14 2v6h6M8 13h8M8 17h5"/></svg>',
    users: '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2"/><circle cx="9" cy="7" r="4"/><path d="M22 21v-2a4 4 0 0 0-3-3.87M16 3.13a4 4 0 0 1 0 7.75"/></svg>',
    ban: '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="10"/><path d="m4.9 4.9 14.2 14.2"/></svg>',
    send: '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="m22 2-7 20-4-9-9-4Z"/><path d="M22 2 11 13"/></svg>',
    wifiOff: '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="m2 2 20 20M8.5 16.5a5 5 0 0 1 7 0M2 8.82a15 15 0 0 1 4.17-2.65M10.66 5c4.01-.36 8.14.9 11.34 3.76M16.85 11.25a10 10 0 0 1 2.22 1.68M5 12.85a10 10 0 0 1 5.17-2.69M12 20h.01"/></svg>',
    wifi: '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M5 12.55a11 11 0 0 1 14.08 0M1.42 9a16 16 0 0 1 21.16 0M8.53 16.11a6 6 0 0 1 6.95 0M12 20h.01"/></svg>'
  };

  function esc(s) {
    return String(s == null ? '' : s)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function tokenHeader() {
    var tok = '';
    try { tok = (window.getToken && window.getToken()) || sessionStorage.getItem('eams_token') || sessionStorage.getItem('token') || ''; } catch (_) {}
    var h = { 'Content-Type': 'application/json' };
    if (tok) h.Authorization = 'Bearer ' + tok;
    return h;
  }

  async function evApi(path, opts) {
    opts = opts || {};
    var res = await fetch('/api/events' + path, {
      method: opts.method || 'GET',
      headers: Object.assign(tokenHeader(), opts.headers || {}),
      body: opts.body !== undefined ? JSON.stringify(opts.body) : undefined
    });
    var ct = res.headers.get('content-type') || '';
    var data = ct.indexOf('application/json') !== -1 ? await res.json() : await res.text();
    if (!res.ok || (data && data.error)) {
      var err = new Error((data && data.error) || ('Request failed (' + res.status + ')'));
      err.status = res.status;
      err.details = data && data.details;
      throw err;
    }
    return data;
  }

  function toast(msg, kind) {
    if (window.showToast) return window.showToast(msg, kind || 'info');
    if (window.actionToast) return window.actionToast(msg);
    console.log('[Events]', msg);
  }

  function badge(status) {
    var s = String(status || 'draft').toLowerCase();
    var lbl = s === 'pending' ? 'Waiting for HOD' : s.charAt(0).toUpperCase() + s.slice(1);
    return '<span class="evx-badge ' + esc(s) + '">' + esc(lbl) + '</span>';
  }

  function dateTileParts(ymd) {
    if (!ymd || !/^\d{4}-\d{2}-\d{2}$/.test(ymd)) return { m: '—', d: '—', w: '' };
    var dt = new Date(ymd + 'T00:00:00Z');
    var ms = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
    var ws = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
    return { m: ms[dt.getUTCMonth()], d: String(dt.getUTCDate()), w: ws[dt.getUTCDay()] };
  }

  function shortDateRange(ev) {
    if (!ev.firstDate) return 'No dates';
    return ev.lastDate && ev.lastDate !== ev.firstDate ? ev.firstDate + ' to ' + ev.lastDate : ev.firstDate;
  }

  function el(tag, cls, text) {
    var node = document.createElement(tag);
    if (cls) node.className = cls;
    if (text !== undefined) node.textContent = text;
    return node;
  }

  function icon(name) {
    var s = document.createElement('span');
    s.style.display = 'inline-flex';
    s.setAttribute('aria-hidden', 'true');
    s.innerHTML = ICO[name] || '';
    return s;
  }

  function initials(name) {
    var parts = String(name || '?').trim().split(/\s+/);
    return ((parts[0] || '?').charAt(0) + (parts.length > 1 ? parts[parts.length - 1].charAt(0) : '')).toUpperCase();
  }

  function skelHeader(opts) {
    opts = opts || {};
    var acts = '';
    for (var i = 0; i < (opts.actions || 0); i++) {
      acts += '<span class="ev-sk ev-sk-btn"></span>';
    }
    return (opts.back ? '<span class="ev-sk ev-sk-back"></span>' : '')
      + '<div class="evx-hdr"><div class="evx-hdr-l">'
      + '<span class="ev-sk ev-sk-ico"></span>'
      + '<div class="ev-sk-stack"><span class="ev-sk ev-sk-title"></span><span class="ev-sk ev-sk-sub"></span></div>'
      + '</div>' + (acts ? '<div class="ev-sk-acts">' + acts + '</div>' : '') + '</div>';
  }

  function skelList(opts) {
    opts = opts || {};
    var count = opts.count || 4;
    var kpis = '';
    if (opts.kpis !== false) {
      for (var k = 0; k < 4; k++) {
        kpis += '<div class="evx-kpi is-skeleton" style="--ev-sk-i:' + k + '">'
          + '<span class="ev-sk ev-sk-ico"></span>'
          + '<div class="ev-sk-stack"><span class="ev-sk ev-sk-kpi-lbl"></span><span class="ev-sk ev-sk-kpi-val"></span></div>'
          + '</div>';
      }
    }
    var rows = '';
    for (var i = 0; i < count; i++) {
      rows += '<div class="ev-sk-row">'
        + '<span class="ev-sk ev-sk-tile"></span>'
        + '<div class="ev-sk-stack" style="flex:1;"><span class="ev-sk ev-sk-card-title"></span><span class="ev-sk ev-sk-line mid"></span><span class="ev-sk ev-sk-line short"></span></div>'
        + '<span class="ev-sk ev-sk-badge"></span>'
        + '</div>';
    }
    return '<div class="evx is-skeleton" aria-busy="true">'
      + '<span class="ev-sr-only">Loading events…</span>'
      + skelHeader({ actions: 2 })
      + (kpis ? '<div class="evx-kpis">' + kpis + '</div>' : '')
      + '<div class="evx-split">'
      + '<div class="evx-card clip is-skeleton ev-sk-main" style="--ev-sk-i:1">'
      + '<div class="ev-sk-row-between"><div class="ev-sk-acts"><span class="ev-sk ev-sk-tab"></span><span class="ev-sk ev-sk-tab"></span><span class="ev-sk ev-sk-tab"></span></div><span class="ev-sk ev-sk-search"></span></div>'
      + rows
      + '</div>'
      + '<aside class="evx-side">'
      + '<div class="evx-card pad18 is-skeleton" style="--ev-sk-i:2"><span class="ev-sk ev-sk-card-title"></span><div class="ev-sk-row" style="padding:8px 0;border:0;"><span class="ev-sk ev-sk-ico-sm"></span><div class="ev-sk-stack" style="flex:1;"><span class="ev-sk ev-sk-line"></span><span class="ev-sk ev-sk-line short"></span></div></div></div>'
      + '<div class="evx-card pad18 is-skeleton" style="--ev-sk-i:3"><span class="ev-sk ev-sk-card-title"></span><span class="ev-sk ev-sk-line"></span><span class="ev-sk ev-sk-line short"></span></div>'
      + '</aside>'
      + '</div>'
      + '</div>';
  }

  function skelStudent() {
    var list = '';
    for (var i = 0; i < 3; i++) {
      list += '<div class="evx-card pad12 is-skeleton" style="--ev-sk-i:' + i + ';display:flex;align-items:center;gap:14px;">'
        + '<span class="ev-sk ev-sk-tile-sm"></span>'
        + '<div class="ev-sk-stack" style="flex:1;"><span class="ev-sk ev-sk-card-title"></span><span class="ev-sk ev-sk-line short"></span><span class="ev-sk ev-sk-badge"></span></div>'
        + '</div>';
    }
    return '<div class="evx is-skeleton" aria-busy="true">'
      + '<span class="ev-sr-only">Loading events…</span>'
      + skelHeader({ actions: 1 })
      + '<div class="evx-split">'
      + '<section class="ev-sk-stu-list">' + list + '</section>'
      + '<section class="evx-card clip is-skeleton ev-sk-main" style="--ev-sk-i:2">'
      + '<span class="ev-sk ev-sk-hero"></span>'
      + '<div class="evx-card pad" style="border:0;box-shadow:none;">'
      + '<div class="ev-sk-stack"><span class="ev-sk ev-sk-line"></span><span class="ev-sk ev-sk-line mid"></span></div>'
      + '<div class="ev-sk-stack"><span class="ev-sk ev-sk-kpi-lbl"></span><span class="ev-sk ev-sk-input"></span></div>'
      + '<div class="ev-sk-stack"><span class="ev-sk ev-sk-kpi-lbl"></span><span class="ev-sk ev-sk-input"></span></div>'
      + '<div class="ev-sk-row-between" style="padding:12px 0 0;"><span class="ev-sk ev-sk-line short"></span><span class="ev-sk ev-sk-btn"></span></div>'
      + '</div></section>'
      + '</div>'
      + '</div>';
  }

  function skelDetail() {
    var rows = '';
    for (var i = 0; i < 3; i++) {
      rows += '<div class="ev-sk-row-between">'
        + '<div class="ev-sk-stack" style="width:110px;"><span class="ev-sk ev-sk-line"></span><span class="ev-sk ev-sk-line short"></span></div>'
        + '<div class="ev-sk-stack" style="flex:1;"><span class="ev-sk ev-sk-card-title"></span><span class="ev-sk ev-sk-line short"></span></div>'
        + '<span class="ev-sk ev-sk-badge"></span>'
        + '</div>';
    }
    return '<div class="evx is-skeleton" aria-busy="true">'
      + '<span class="ev-sr-only">Loading event details…</span>'
      + skelHeader({ back: true, actions: 3 })
      + '<div class="evx-seg is-skeleton"><span class="ev-sk ev-sk-tab"></span><span class="ev-sk ev-sk-tab"></span><span class="ev-sk ev-sk-tab"></span></div>'
      + '<div class="evx-split">'
      + '<div class="evx-main">'
      + '<div class="evx-card clip is-skeleton" style="--ev-sk-i:1">' + rows + '</div>'
      + '<div class="evx-card pad is-skeleton" style="--ev-sk-i:2"><span class="ev-sk ev-sk-card-title"></span><span class="ev-sk ev-sk-line"></span><span class="ev-sk ev-sk-bar"></span></div>'
      + '</div>'
      + '<aside class="evx-side">'
      + '<div class="evx-card pad18 is-skeleton" style="--ev-sk-i:2"><span class="ev-sk ev-sk-card-title"></span><span class="ev-sk ev-sk-line"></span><span class="ev-sk ev-sk-line mid"></span><span class="ev-sk ev-sk-line short"></span></div>'
      + '<div class="evx-card pad18 is-skeleton" style="--ev-sk-i:3"><span class="ev-sk ev-sk-card-title"></span><div class="ev-sk-row" style="padding:4px 0;border:0;"><span class="ev-sk ev-sk-av"></span><div class="ev-sk-stack" style="flex:1;"><span class="ev-sk ev-sk-line"></span><span class="ev-sk ev-sk-line short"></span></div></div></div>'
      + '</aside>'
      + '</div>'
      + '</div>';
  }

  function skelCheckin() {
    var rows = '';
    for (var i = 0; i < 6; i++) {
      rows += '<div class="ev-sk-row">'
        + '<span class="ev-sk ev-sk-reg"></span>'
        + '<span class="ev-sk ev-sk-row-lbl" style="flex:1;"></span>'
        + '<span class="ev-sk ev-sk-btn-sm"></span>'
        + '</div>';
    }
    return '<div class="evx is-skeleton" aria-busy="true">'
      + '<span class="ev-sr-only">Loading check-in roster…</span>'
      + skelHeader({ back: true })
      + '<div class="ev-sk-row-between" style="padding:0;border:0;"><div class="evx-seg is-skeleton"><span class="ev-sk ev-sk-tab"></span><span class="ev-sk ev-sk-tab"></span></div><span class="ev-sk ev-sk-btn-sm"></span></div>'
      + '<div class="evx-split">'
      + '<section class="evx-card clip is-skeleton ev-sk-main" style="--ev-sk-i:1">'
      + '<div class="ev-sk-row-between"><span class="ev-sk ev-sk-title"></span><span class="ev-sk ev-sk-search"></span></div>'
      + '<span class="ev-sk ev-sk-bar"></span>'
      + rows
      + '</section>'
      + '<aside class="evx-side">'
      + '<div class="evx-card pad is-skeleton" style="--ev-sk-i:2;align-items:center;"><span class="ev-sk ev-sk-kpi-lbl"></span><span class="ev-sk ev-sk-code"></span><span class="ev-sk ev-sk-line short"></span></div>'
      + '<div class="evx-card pad18 is-skeleton" style="--ev-sk-i:3"><span class="ev-sk ev-sk-card-title"></span><span class="ev-sk ev-sk-line"></span><span class="ev-sk ev-sk-line mid"></span></div>'
      + '</aside>'
      + '</div>'
      + '</div>';
  }

  function skelManage() {
    var kinds = '';
    for (var k = 0; k < 5; k++) {
      kinds += '<span class="ev-sk ev-sk-input"></span>';
    }
    var rows = '';
    for (var i = 0; i < 5; i++) {
      rows += '<div class="ev-sk-row-between"><span class="ev-sk ev-sk-row-lbl"></span><span class="ev-sk ev-sk-line short" style="max-width:120px;"></span><div class="ev-sk-acts"><span class="ev-sk ev-sk-action"></span><span class="ev-sk ev-sk-action"></span><span class="ev-sk ev-sk-action"></span></div></div>';
    }
    return '<div class="evx is-skeleton" aria-busy="true">'
      + '<span class="ev-sr-only">Loading event lists…</span>'
      + skelHeader({})
      + '<div class="evx-split">'
      + '<div class="evx-card pad12 is-skeleton ev-sk-rail" style="--ev-sk-i:1">' + kinds + '</div>'
      + '<div class="evx-card clip is-skeleton ev-sk-wide" style="--ev-sk-i:2">'
      + '<div class="ev-sk-row-between"><span class="ev-sk ev-sk-input" style="flex:1 1 240px;width:auto;"></span><span class="ev-sk ev-sk-btn"></span></div>'
      + rows
      + '</div>'
      + '</div>'
      + '</div>';
  }

  function skelStepPreview() {
    var kpis = '';
    for (var k = 0; k < 5; k++) {
      kpis += '<div class="evx-kpi-num is-skeleton" style="--ev-sk-i:' + k + '">'
        + '<span class="ev-sk ev-sk-kpi-val"></span>'
        + '<span class="ev-sk ev-sk-kpi-lbl"></span>'
        + '<span class="ev-sk ev-sk-kpi-sub"></span>'
        + '</div>';
    }
    var warns = '';
    for (var w = 0; w < 3; w++) {
      warns += '<div class="ev-sk-row"><span class="ev-sk ev-sk-ico-sm"></span><div class="ev-sk-stack" style="flex:1;"><span class="ev-sk ev-sk-card-title"></span><span class="ev-sk ev-sk-line mid"></span></div></div>';
    }
    var decs = '';
    for (var d = 0; d < 3; d++) {
      decs += '<div class="ev-sk-row"><span class="ev-sk ev-sk-av"></span><div class="ev-sk-stack" style="flex:1;"><span class="ev-sk ev-sk-line"></span><span class="ev-sk ev-sk-line short"></span></div><span class="ev-sk ev-sk-badge"></span></div>';
    }
    return '<div class="evx is-skeleton" aria-busy="true">'
      + '<span class="ev-sr-only">Calculating preview…</span>'
      + '<div class="evx-kpis five">' + kpis + '</div>'
      + '<div class="evx-split">'
      + '<div class="evx-main"><div class="evx-card clip is-skeleton" style="--ev-sk-i:2"><div class="ev-sk-row" style="border:0;"><span class="ev-sk ev-sk-card-title" style="width:160px;"></span></div>' + warns + '</div></div>'
      + '<aside class="evx-side">'
      + '<div class="evx-card clip is-skeleton" style="--ev-sk-i:3"><div class="ev-sk-row" style="border:0;"><span class="ev-sk ev-sk-card-title" style="width:130px;"></span></div>' + decs + '</div>'
      + '<div class="evx-card pad18 is-skeleton" style="--ev-sk-i:4"><span class="ev-sk ev-sk-card-title"></span><span class="ev-sk ev-sk-line"></span><span class="ev-sk ev-sk-line mid"></span><span class="ev-sk ev-sk-line short"></span></div>'
      + '</aside>'
      + '</div>'
      + '</div>';
  }

  function skelPreview() {
    var kpis = '';
    for (var i = 0; i < 4; i++) {
      kpis += '<div class="ev-kpi"><span class="ev-sk ev-sk-kpi-val"></span><span class="ev-sk ev-sk-kpi-lbl" style="margin-top:6px;"></span></div>';
    }
    return '<div class="ev-inbox-preview" aria-busy="true">'
      + '<span class="ev-sr-only">Loading preview…</span>'
      + '<div class="ev-kpi-row">' + kpis + '</div>'
      + '<div class="ev-tabs"><span class="ev-sk ev-sk-action"></span><span class="ev-sk ev-sk-action"></span><span class="ev-sk ev-sk-btn"></span></div>'
      + '</div>';
  }

  window.MusterEventsCore = {
    ICO: ICO,
    esc: esc,
    evApi: evApi,
    toast: toast,
    badge: badge,
    dateTileParts: dateTileParts,
    shortDateRange: shortDateRange,
    el: el,
    icon: icon,
    initials: initials,
    skel: {
      list: skelList,
      student: skelStudent,
      detail: skelDetail,
      checkin: skelCheckin,
      manage: skelManage,
      stepPreview: skelStepPreview,
      preview: skelPreview
    }
  };
})();
