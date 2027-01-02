(function () {
  'use strict';
  var C = window.MusterEventsCore;

  var STEP_META = [
    { key: 'basics', label: 'Basics', next: 'Next: blocks', desc: 'Pick from lists. Type only the name and the description.' },
    { key: 'blocks', label: 'Blocks', next: 'Next: groups', desc: 'Blocks are the times of the event. Add as many as you need.' },
    { key: 'groups', label: 'Groups', next: 'Next: grid', desc: 'Groups are the people. Students and staff can both be members.' },
    { key: 'grid', label: 'Grid', next: 'Next: classes', desc: 'Tick which group is needed in which block. OD and substitutes come only from these ticks.' },
    { key: 'classes', label: 'Classes', next: 'Next: form', desc: 'Say what happens to classes in each block.' },
    { key: 'form', label: 'Form', next: 'Next: preview', desc: 'Build the form students fill in. Registered students join a group by themselves.' },
    { key: 'preview', label: 'Preview', next: 'Submit for approval', desc: 'Check what will change. Nothing has changed yet.' }
  ];

  var Q_TYPES = [
    ['short', 'Short text'], ['long', 'Long text'], ['single', 'One choice'],
    ['multi', 'Several choices'], ['number', 'Number'], ['bool', 'Yes or no']
  ];
  var MONTH_NAMES = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
  var WEEKDAYS = ['Mo', 'Tu', 'We', 'Th', 'Fr', 'Sa', 'Su'];

  function randKey(p) { return p + '_' + Math.random().toString(36).slice(2, 8); }
  function todayYmd() {
    var d = new Date();
    return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');
  }
  function fmtShort(ymd) {
    if (!ymd || !/^\d{4}-\d{2}-\d{2}$/.test(ymd)) return '';
    var p = C.dateTileParts(ymd);
    return p.d + ' ' + p.m;
  }
  function partLabel(b) {
    if (b.afterHours) return 'After hours';
    if (b.coverage === 'fn') return 'Morning (FN)';
    if (b.coverage === 'an') return 'Afternoon (AN)';
    if (b.coverage === 'periods') return (b.periods || []).length ? 'Periods ' + b.periods.join(', ') : 'Periods';
    return b.classRule && b.classRule.mode === 'cancel' && b.classRule.all ? 'No classes' : 'Full day';
  }
  function whenLabel(b) {
    var ds = (b.dates || []).slice().sort();
    if (!ds.length) return 'No dates picked';
    if (ds.length === 1) return fmtShort(ds[0]);
    return fmtShort(ds[0]) + ' to ' + fmtShort(ds[ds.length - 1]);
  }

  function renderBuilder(container, eventDoc, opts) {
    opts = opts || {};
    var evInit = JSON.parse(JSON.stringify(eventDoc || {
      name: '', description: '', venue: '', collegeWide: false, hostDepts: [],
      typeId: null, categoryId: null, subCategoryId: null, levelId: null,
      blocks: [], groups: [], grid: [],
      form: { open: false, seats: 60, closesAt: '', teamMin: 1, teamMax: 1, deptCodes: [], years: [], questions: [] },
      members: []
    }));

    var state = {
      step: 0,
      event: evInit,
      members: Array.isArray(evInit.members) ? evInit.members.slice() : [],
      lists: Array.isArray(opts.lists) ? opts.lists.slice() : [],
      listsLoaded: false,
      options: { departments: [], years: [], periodsPerDay: 0 },
      optionsLoaded: false,
      optionsLoading: false,
      openCombo: null,
      comboQuery: '',
      curBlockKey: (evInit.blocks && evInit.blocks[0] && evInit.blocks[0].key) || null,
      curGroupKey: (evInit.groups && evInit.groups[0] && evInit.groups[0].key) || null,
      staffQuery: '',
      staffResults: [],
      pasteText: '',
      pasteChecked: null,
      preview: null,
      previewLoading: false,
      posterPreviewUrl: '',
      posterUploading: false,
      posterLoadedId: '',
      showLow: false,
      openPastDate: null,
      savedText: evInit.trackId ? 'Saved a moment ago' : 'Not saved yet',
      dirty: false,
      saving: false,
      sent: false
    };

    var today = todayYmd();

    function allEventDates() {
      var ds = [];
      (state.event.blocks || []).forEach(function (b) {
        (b.dates || []).forEach(function (d) { if (d && ds.indexOf(d) === -1) ds.push(d); });
      });
      return ds.sort();
    }

    function totalMembers() {
      var seen = {};
      state.members.forEach(function (m) { if (m.status !== 'removed') seen[m.trackId] = true; });
      return Object.keys(seen).length;
    }

    function isGridOn(gKey, bKey) {
      return (state.event.grid || []).some(function (c) { return c.groupKey === gKey && c.blockKey === bKey; });
    }

    function markDirty() {
      state.dirty = true;
      state.savedText = 'Unsaved edits';
      var sEl = container.querySelector('[data-evx-saved]');
      if (sEl) sEl.textContent = state.savedText;
    }

    async function ensureLists() {
      if (state.listsLoaded) return;
      state.listsLoaded = true;
      try {
        var r = await C.evApi('/lists');
        state.lists = Array.isArray(r.data) ? r.data : [];
        if (state.step === 0) paint();
      } catch (_) {}
    }

    async function ensureOptions() {
      if (state.optionsLoaded) return;
      state.optionsLoading = true;
      try {
        var r = await C.evApi('/options');
        var d = (r && r.data) || {};
        state.options = {
          departments: Array.isArray(d.departments) ? d.departments : [],
          years: Array.isArray(d.years) ? d.years : [],
          periodsPerDay: Math.max(0, Number(d.periodsPerDay) || 0)
        };
      } catch (_) {
        state.options = { departments: [], years: [], periodsPerDay: 0 };
      } finally {
        state.optionsLoading = false;
        state.optionsLoaded = true;
        paint();
      }
    }

    function dbDeptCodes() {
      return (state.options.departments || []).map(function (d) { return d.code; });
    }

    function dbYears() {
      return state.options.years || [];
    }

    function dbPeriodCount() {
      return state.options.periodsPerDay > 0 ? state.options.periodsPerDay : 0;
    }

    async function saveDraft(silent) {
      if (!state.event.name || !state.event.name.trim()) {
        if (!silent) C.toast('Enter an event name first', 'warn');
        return null;
      }
      state.saving = true;
      try {
        var payload = {
          name: state.event.name.trim(),
          description: state.event.description || '',
          venue: state.event.venue || '',
          posterFileId: state.event.posterFileId || '',
          collegeWide: !!state.event.collegeWide,
          hostDepts: state.event.hostDepts || [],
          typeId: state.event.typeId || null,
          categoryId: state.event.categoryId || null,
          subCategoryId: state.event.subCategoryId || null,
          levelId: state.event.levelId || null,
          blocks: state.event.blocks || [],
          groups: state.event.groups || [],
          grid: state.event.grid || []
        };
        var res = state.event.trackId
          ? await C.evApi('/' + encodeURIComponent(state.event.trackId), { method: 'PUT', body: Object.assign({ revision: state.event.revision }, payload) })
          : await C.evApi('/', { method: 'POST', body: payload });
        state.event = Object.assign({}, state.event, res.data);
        state.dirty = false;
        state.savedText = 'Saved a moment ago';
        if (!silent) C.toast('Draft saved', 'success');
        return state.event;
      } catch (e) {
        C.toast(e.message, 'error');
        throw e;
      } finally {
        state.saving = false;
      }
    }

    async function loadPreview() {
      if (!state.event.trackId && state.event.name) {
        try { await saveDraft(true); } catch (_) { return; }
      }
      if (!state.event.trackId) return;
      state.previewLoading = true;
      paint();
      try {
        state.preview = (await C.evApi('/' + encodeURIComponent(state.event.trackId) + '/preview', { method: 'POST' })).data || {};
      } catch (e) { C.toast(e.message, 'error'); }
      finally { state.previewLoading = false; paint(); }
    }

    function makeSoFarAside(includeNote) {
      var aside = C.el('aside', 'evx-sofar');
      aside.setAttribute('aria-label', 'Event so far');
      aside.appendChild(C.el('div', 'evx-sofar-title', 'This event so far'));
      aside.appendChild(C.el('div', 'evx-sofar-sub', 'Nothing changes until it is approved.'));
      var deptText = state.event.collegeWide ? 'Whole college' : ((state.event.hostDepts || []).join(', ') || 'None yet');
      var cancelCount = (state.event.blocks || []).filter(function (b) { return b.classRule && b.classRule.mode === 'cancel'; }).length;
      var ds = allEventDates();
      var rows = [
        ['Name', (state.event.name || '').trim() || 'Untitled'],
        ['Department', deptText],
        ['People', (state.event.groups || []).length ? (state.event.groups.length + ' groups, ' + totalMembers() + ' added') : 'None yet'],
        ['Times', (state.event.blocks || []).length ? (state.event.blocks.length + ' blocks, ' + ds.length + ' days') : 'None yet'],
        ['Classes changed', cancelCount ? (cancelCount + ' block' + (cancelCount === 1 ? '' : 's') + ' off') : 'None']
      ];
      rows.forEach(function (pair) {
        var r = C.el('div', 'evx-sofar-row');
        r.appendChild(C.el('span', '', pair[0]));
        r.appendChild(C.el('b', '', pair[1]));
        aside.appendChild(r);
      });
      if (includeNote) {
        aside.appendChild(C.el('div', 'evx-sofar-note', 'Lists start empty and belong to the college. Anyone on the staff can add to them, and Manage can rename or merge.'));
      }
      return aside;
    }

    function makeCombo(labelText, kind, selectedId, onPick, parentId) {
      var wrap = C.el('div', 'evx-field evx-combo');
      wrap.appendChild(C.el('span', 'evx-label', labelText));
      var cur = state.lists.find(function (x) { return String(x._id) === String(selectedId || ''); });
      var isOpen = state.openCombo === kind;
      var btn = C.el('button', 'evx-combo-btn' + (isOpen ? ' open' : ''));
      btn.type = 'button';
      btn.setAttribute('aria-expanded', isOpen ? 'true' : 'false');
      btn.appendChild(C.el('span', '', cur ? cur.name : 'Choose…'));
      var chev = C.icon('chevDown'); chev.style.color = '#1b5e20'; btn.appendChild(chev);
      btn.addEventListener('click', function () {
        state.openCombo = isOpen ? null : kind;
        state.comboQuery = '';
        paint();
      });
      wrap.appendChild(btn);

      if (isOpen) {
        var pop = C.el('div', 'evx-combo-pop');
        var qIn = C.el('input', 'evx-input sm');
        qIn.placeholder = 'Search or type a new one';
        qIn.value = state.comboQuery;
        qIn.addEventListener('input', function () {
          state.comboQuery = qIn.value;
          paint();
          var nextIn = container.querySelector('.evx-combo-pop input');
          if (nextIn) { nextIn.focus(); nextIn.setSelectionRange(nextIn.value.length, nextIn.value.length); }
        });
        pop.appendChild(qIn);

        var ql = state.comboQuery.trim().toLowerCase();
        var items = state.lists.filter(function (x) {
          if (x.kind !== kind || x.hidden) return false;
          if (kind === 'subCategory' && parentId && String(x.parentId || '') !== String(parentId)) return false;
          return !ql || String(x.name || '').toLowerCase().indexOf(ql) !== -1;
        });
        items.forEach(function (it) {
          var on = String(it._id) === String(selectedId || '');
          var opt = C.el('button', 'evx-combo-opt' + (on ? ' on' : '')); opt.type = 'button';
          opt.appendChild(C.el('span', '', it.name));
          if (on) opt.appendChild(C.icon('checkSm'));
          opt.addEventListener('click', function () {
            onPick(it._id);
            state.openCombo = null;
            markDirty(); paint();
          });
          pop.appendChild(opt);
        });
        if (state.comboQuery.trim() && !items.some(function (x) { return x.name.toLowerCase() === ql; })) {
          var add = C.el('button', 'evx-combo-add'); add.type = 'button';
          add.appendChild(C.icon('plus'));
          add.appendChild(document.createTextNode('Add ' + state.comboQuery.trim()));
          add.addEventListener('click', async function () {
            try {
              var created = (await C.evApi('/lists', { method: 'POST', body: { kind: kind, name: state.comboQuery.trim(), parentId: parentId || null } })).data;
              state.lists.push(created);
              onPick(created._id);
              state.openCombo = null;
              markDirty(); paint();
            } catch (e) { C.toast(e.message, 'error'); }
          });
          pop.appendChild(add);
        }
        wrap.appendChild(pop);
      }
      return wrap;
    }

    // ── STEP 1: BASICS ──
    function paintBasics(body) {
      var split = C.el('div', 'evx-split');
      var main = C.el('div', 'evx-main');

      var card1 = C.el('section', 'evx-card pad');
      var nameLbl = C.el('label', 'evx-field');
      nameLbl.appendChild(C.el('span', 'evx-label', 'Event name'));
      var nameIn = C.el('input', 'evx-input'); nameIn.value = state.event.name || ''; nameIn.placeholder = 'e.g. Pongal celebration';
      nameIn.addEventListener('input', function () { state.event.name = nameIn.value; markDirty(); });
      nameLbl.appendChild(nameIn); card1.appendChild(nameLbl);

      var deptWrap = C.el('div', 'evx-field');
      deptWrap.appendChild(C.el('span', 'evx-label', 'Event department'));
      var dRow = C.el('div', ''); dRow.style.cssText = 'display:flex;align-items:center;flex-wrap:wrap;gap:8px;';
      var wholeBtn = C.el('button', 'evx-pill-dept' + (state.event.collegeWide ? ' on' : ''), 'Whole college'); wholeBtn.type = 'button';
      wholeBtn.setAttribute('aria-pressed', state.event.collegeWide ? 'true' : 'false');
      wholeBtn.addEventListener('click', function () {
        state.event.collegeWide = !state.event.collegeWide;
        var codes = dbDeptCodes();
        if (state.event.collegeWide && !(state.event.hostDepts || []).length && codes.length) {
          state.event.hostDepts = [codes[0]];
        }
        markDirty(); paint();
      });
      dRow.appendChild(wholeBtn);
      if (state.optionsLoading && !state.optionsLoaded) {
        for (var skd = 0; skd < 4; skd++) {
          var sp = C.el('span', 'ev-sk ev-sk-pill'); sp.style.height = '40px'; sp.style.borderRadius = '20px'; dRow.appendChild(sp);
        }
      } else {
        (state.options.departments || []).forEach(function (dept) {
          var code = dept.code;
          var on = !state.event.collegeWide && (state.event.hostDepts || []).indexOf(code) !== -1;
          var db = C.el('button', 'evx-pill-dept' + (on ? ' on' : ''), code); db.type = 'button';
          db.title = dept.name || code;
          db.setAttribute('aria-pressed', on ? 'true' : 'false');
          db.addEventListener('click', function () {
            state.event.collegeWide = false;
            state.event.hostDepts = state.event.hostDepts || [];
            var i = state.event.hostDepts.indexOf(code);
            if (i === -1) state.event.hostDepts.push(code); else state.event.hostDepts.splice(i, 1);
            markDirty(); paint();
          });
          dRow.appendChild(db);
        });
        if (!(state.options.departments || []).length) {
          dRow.appendChild(C.el('span', 'evx-small', 'No departments found in the database.'));
        }
      }
      deptWrap.appendChild(dRow);
      deptWrap.appendChild(C.el('span', 'evx-small', 'Whole college also goes to the Principal for approval.'));
      card1.appendChild(deptWrap);
      main.appendChild(card1);

      var card2 = C.el('section', 'evx-card pad');
      var c2h = C.el('div', ''); c2h.style.cssText = 'display:flex;align-items:center;flex-wrap:wrap;justify-content:space-between;gap:8px;';
      c2h.appendChild(C.el('h2', 'evx-h2', 'What kind of event'));
      c2h.appendChild(C.el('span', 'evx-small', 'If it is not in the list, type it and add it'));
      card2.appendChild(c2h);
      var fGrid = C.el('div', ''); fGrid.style.cssText = 'display:grid;gap:14px;grid-template-columns:repeat(auto-fit,minmax(min(165px,100%),1fr));align-items:start;';
      fGrid.appendChild(makeCombo('Type', 'type', state.event.typeId, function (id) { state.event.typeId = id; }));
      fGrid.appendChild(makeCombo('Category', 'category', state.event.categoryId, function (id) { state.event.categoryId = id; state.event.subCategoryId = null; }));
      fGrid.appendChild(makeCombo('Sub-category', 'subCategory', state.event.subCategoryId, function (id) { state.event.subCategoryId = id; }, state.event.categoryId));
      fGrid.appendChild(makeCombo('Level', 'level', state.event.levelId, function (id) { state.event.levelId = id; }));
      card2.appendChild(fGrid);
      main.appendChild(card2);

      var card3 = C.el('section', 'evx-card pad');
      card3.style.cssText = 'flex-direction:row;flex-wrap:wrap;align-items:flex-start;gap:18px;';

      var MAX_POSTER_BYTES = 2 * 1024 * 1024;
      var posterBox = C.el('div', 'evx-poster' + (state.event.posterFileId && state.posterPreviewUrl ? ' has-img' : ''));
      posterBox.setAttribute('role', 'button');
      posterBox.tabIndex = 0;
      posterBox.setAttribute('aria-label', 'Upload event poster image (PNG, JPG, or WebP, under 2 MB)');

      var fileIn = document.createElement('input');
      fileIn.type = 'file';
      fileIn.accept = 'image/png,image/jpeg,image/webp';
      fileIn.style.display = 'none';

      async function loadPosterPreview(fileId) {
        if (!fileId || state.posterLoadedId === fileId) return;
        state.posterLoadedId = fileId;
        try {
          var tok = '';
          try { tok = (window.getToken && window.getToken()) || sessionStorage.getItem('eams_token') || sessionStorage.getItem('token') || ''; } catch (_) {}
          var hdrs = tok ? { Authorization: 'Bearer ' + tok } : {};
          var resp = await fetch('/api/events/poster/' + encodeURIComponent(fileId), { headers: hdrs });
          if (!resp.ok) return;
          var blob = await resp.blob();
          if (state.posterPreviewUrl) { try { URL.revokeObjectURL(state.posterPreviewUrl); } catch (_) {} }
          state.posterPreviewUrl = URL.createObjectURL(blob);
          paint();
        } catch (_) {}
      }

      async function handlePosterFile(file) {
        if (!file) return;
        var okTypes = ['image/png', 'image/jpeg', 'image/webp'];
        if (okTypes.indexOf(file.type) === -1) {
          C.toast('Only PNG, JPEG, or WebP images are allowed', 'error');
          return;
        }
        if (file.size >= MAX_POSTER_BYTES) {
          C.toast('Image must be smaller than 2 MB', 'error');
          return;
        }
        state.posterUploading = true;
        paint();
        try {
          var tok = '';
          try { tok = (window.getToken && window.getToken()) || sessionStorage.getItem('eams_token') || sessionStorage.getItem('token') || ''; } catch (_) {}
          var fd = new FormData();
          fd.append('file', file);
          var hdrs = tok ? { Authorization: 'Bearer ' + tok } : {};
          var resp = await fetch('/api/events/poster', { method: 'POST', headers: hdrs, body: fd });
          var json = await resp.json();
          if (!resp.ok || !json || !json.ok) {
            throw new Error((json && json.error) || 'Upload failed');
          }
          state.event.posterFileId = json.data.fileId;
          state.posterLoadedId = json.data.fileId;
          if (state.posterPreviewUrl) { try { URL.revokeObjectURL(state.posterPreviewUrl); } catch (_) {} }
          state.posterPreviewUrl = URL.createObjectURL(file);
          markDirty();
          C.toast('Poster uploaded', 'success');
        } catch (err) {
          C.toast(err.message || 'Upload failed', 'error');
        } finally {
          state.posterUploading = false;
          paint();
        }
      }

      if (state.event.posterFileId && !state.posterPreviewUrl && !state.posterUploading) {
        loadPosterPreview(state.event.posterFileId);
      }

      if (state.posterUploading) {
        posterBox.classList.add('is-skeleton');
        posterBox.appendChild(C.el('span', 'ev-sk ev-sk-line short'));
        posterBox.appendChild(C.el('span', 'evx-poster-hint', 'Uploading…'));
      } else if (state.event.posterFileId && state.posterPreviewUrl) {
        var img = document.createElement('img');
        img.src = state.posterPreviewUrl;
        img.alt = 'Event poster preview';
        posterBox.appendChild(img);
        var ov = C.el('div', 'evx-poster-overlay');
        var chgBtn = C.el('button', 'evx-poster-act', 'Change'); chgBtn.type = 'button';
        chgBtn.addEventListener('click', function (ev) { ev.stopPropagation(); fileIn.click(); });
        var rmBtn = C.el('button', 'evx-poster-act del', 'Remove'); rmBtn.type = 'button';
        rmBtn.addEventListener('click', function (ev) {
          ev.stopPropagation();
          if (state.posterPreviewUrl) { try { URL.revokeObjectURL(state.posterPreviewUrl); } catch (_) {} }
          state.event.posterFileId = '';
          state.posterPreviewUrl = '';
          state.posterLoadedId = '';
          markDirty();
          paint();
        });
        ov.appendChild(chgBtn); ov.appendChild(rmBtn);
        posterBox.appendChild(ov);
      } else {
        posterBox.appendChild(C.icon('plus'));
        posterBox.appendChild(C.el('span', '', 'Upload poster'));
        posterBox.appendChild(C.el('span', 'evx-poster-hint', 'PNG, JPG, WebP · under 2 MB'));
      }

      posterBox.addEventListener('click', function () { if (!state.posterUploading) fileIn.click(); });
      posterBox.addEventListener('keydown', function (ev) {
        if ((ev.key === 'Enter' || ev.key === ' ') && !state.posterUploading) {
          ev.preventDefault();
          fileIn.click();
        }
      });
      posterBox.addEventListener('dragover', function (ev) { ev.preventDefault(); posterBox.classList.add('drag'); });
      posterBox.addEventListener('dragleave', function () { posterBox.classList.remove('drag'); });
      posterBox.addEventListener('drop', function (ev) {
        ev.preventDefault();
        posterBox.classList.remove('drag');
        if (ev.dataTransfer && ev.dataTransfer.files && ev.dataTransfer.files[0]) {
          handlePosterFile(ev.dataTransfer.files[0]);
        }
      });
      fileIn.addEventListener('change', function () {
        if (fileIn.files && fileIn.files[0]) handlePosterFile(fileIn.files[0]);
        fileIn.value = '';
      });
      card3.appendChild(fileIn);
      card3.appendChild(posterBox);
      var vCol = C.el('div', ''); vCol.style.cssText = 'display:flex;flex-direction:column;gap:14px;flex:1 1 320px;min-width:0;';
      var vLbl = C.el('label', 'evx-field'); vLbl.appendChild(C.el('span', 'evx-label', 'Venue'));
      var vIn = C.el('input', 'evx-input'); vIn.value = state.event.venue || ''; vIn.placeholder = 'Open Air Theatre, Main Auditorium…';
      vIn.addEventListener('input', function () { state.event.venue = vIn.value; markDirty(); });
      vLbl.appendChild(vIn); vCol.appendChild(vLbl);
      var aLbl = C.el('label', 'evx-field'); aLbl.appendChild(C.el('span', 'evx-label', 'About the event'));
      var aIn = C.el('textarea', 'evx-textarea'); aIn.value = state.event.description || '';
      aIn.addEventListener('input', function () { state.event.description = aIn.value; markDirty(); });
      aLbl.appendChild(aIn); vCol.appendChild(aLbl);
      card3.appendChild(vCol);
      main.appendChild(card3);

      split.appendChild(main);
      split.appendChild(makeSoFarAside(true));
      body.appendChild(split);
    }

    // ── STEP 2: BLOCKS (2-Month Calendar Picker) ──
    function paintMonthCal(year, monthIdx, cur) {
      var wrap = C.el('div', ''); wrap.style.cssText = 'flex:1 1 290px;min-width:0;';
      wrap.appendChild(C.el('div', '', MONTH_NAMES[monthIdx] + ' ' + year)).style.cssText = 'font-size:14px;font-weight:600;margin-bottom:8px;';
      var grid = C.el('div', 'evx-cal-grid');
      WEEKDAYS.forEach(function (w) { grid.appendChild(C.el('span', 'evx-cal-hd', w)); });

      var first = new Date(Date.UTC(year, monthIdx, 1));
      var lead = (first.getUTCDay() + 6) % 7; // Monday = 0
      var daysInMonth = new Date(Date.UTC(year, monthIdx + 1, 0)).getUTCDate();
      for (var i = 0; i < lead; i++) { grid.appendChild(C.el('span', 'evx-cal-cell empty', '')); }
      for (var d = 1; d <= daysInMonth; d++) {
        (function (dayNum) {
          var ymd = year + '-' + String(monthIdx + 1).padStart(2, '0') + '-' + String(dayNum).padStart(2, '0');
          var on = (cur.dates || []).indexOf(ymd) !== -1;
          var past = ymd < today;
          var cb = C.el('button', 'evx-cal-cell' + (on ? ' on' : '') + (past ? ' past' : ''), String(dayNum));
          cb.type = 'button';
          cb.setAttribute('aria-pressed', on ? 'true' : 'false');
          cb.setAttribute('aria-label', ymd);
          cb.addEventListener('click', function () {
            cur.dates = cur.dates || [];
            var idx = cur.dates.indexOf(ymd);
            if (idx === -1) { cur.dates.push(ymd); cur.dates.sort(); } else { cur.dates.splice(idx, 1); }
            markDirty(); paint();
          });
          grid.appendChild(cb);
        })(d);
      }
      wrap.appendChild(grid);
      return wrap;
    }

    function paintBlocks(body) {
      var blocks = state.event.blocks || (state.event.blocks = []);
      if (!blocks.length) {
        blocks.push({ key: randKey('b'), name: 'Practice', venue: '', afterHours: false, dates: [], coverage: 'periods', periods: [6, 7], classRule: { mode: 'run' } });
        state.curBlockKey = blocks[0].key;
      }
      var cur = blocks.find(function (b) { return b.key === state.curBlockKey; }) || blocks[0];
      state.curBlockKey = cur.key;

      var split = C.el('div', 'evx-split');
      var left = C.el('section', 'evx-card pad12'); left.style.cssText = 'flex:1 1 290px;min-width:0;';
      blocks.forEach(function (b) {
        var on = b.key === cur.key;
        var item = C.el('button', 'evx-pick-item' + (on ? ' on' : '')); item.type = 'button';
        item.setAttribute('aria-pressed', on ? 'true' : 'false');
        var top = C.el('span', ''); top.style.cssText = 'display:flex;align-items:center;justify-content:space-between;gap:8px;';
        var nm = C.el('b', '', b.name); nm.style.cssText = 'font-size:14px;font-weight:600;';
        var dc = C.el('span', '', (b.dates || []).length + 'd'); dc.style.cssText = 'font-size:12px;font-weight:600;color:#1b5e20;';
        top.appendChild(nm); top.appendChild(dc); item.appendChild(top);
        item.appendChild(C.el('span', 'evx-muted', whenLabel(b)));
        item.appendChild(C.el('span', 'evx-muted', partLabel(b)));
        item.addEventListener('click', function () { state.curBlockKey = b.key; paint(); });
        left.appendChild(item);
      });
      var addBtn = C.el('button', 'evx-btn-dashed'); addBtn.type = 'button';
      addBtn.appendChild(C.icon('plus')); addBtn.appendChild(document.createTextNode('Add a block'));
      addBtn.addEventListener('click', function () {
        var nb = { key: randKey('b'), name: 'Block ' + (blocks.length + 1), venue: '', afterHours: false, dates: [], coverage: 'full_day', periods: [], classRule: { mode: 'run' } };
        blocks.push(nb); state.curBlockKey = nb.key; markDirty(); paint();
      });
      left.appendChild(addBtn);
      split.appendChild(left);

      var right = C.el('section', 'evx-card pad'); right.style.cssText = 'flex:3 1 560px;min-width:0;padding:20px;gap:18px;';
      var topInputs = C.el('div', ''); topInputs.style.cssText = 'display:flex;align-items:flex-end;flex-wrap:wrap;gap:14px;';
      var bn = C.el('label', 'evx-field'); bn.style.flex = '1 1 220px'; bn.appendChild(C.el('span', 'evx-label', 'Block name'));
      var bnIn = C.el('input', 'evx-input'); bnIn.value = cur.name;
      bnIn.addEventListener('input', function () { cur.name = bnIn.value; markDirty(); });
      bn.appendChild(bnIn); topInputs.appendChild(bn);
      var bp = C.el('label', 'evx-field'); bp.style.flex = '1 1 220px'; bp.appendChild(C.el('span', 'evx-label', 'Place'));
      var bpIn = C.el('input', 'evx-input'); bpIn.value = cur.venue || ''; bpIn.placeholder = state.event.venue || 'Venue';
      bpIn.addEventListener('input', function () { cur.venue = bpIn.value; markDirty(); });
      bp.appendChild(bpIn); topInputs.appendChild(bp);
      if (blocks.length > 1) {
        var delB = C.el('button', 'evx-icon-btn del'); delB.type = 'button'; delB.setAttribute('aria-label', 'Remove block');
        delB.appendChild(C.icon('trash'));
        delB.addEventListener('click', function () {
          state.event.blocks = blocks.filter(function (x) { return x.key !== cur.key; });
          state.event.grid = (state.event.grid || []).filter(function (c) { return c.blockKey !== cur.key; });
          state.curBlockKey = state.event.blocks[0] ? state.event.blocks[0].key : null;
          markDirty(); paint();
        });
        topInputs.appendChild(delB);
      }
      right.appendChild(topInputs);

      var now = new Date();
      var y1 = now.getFullYear(), m1 = now.getMonth();
      var m2 = (m1 + 1) % 12, y2 = m1 === 11 ? y1 + 1 : y1;
      var cals = C.el('div', ''); cals.style.cssText = 'display:flex;align-items:flex-start;flex-wrap:wrap;gap:24px;';
      cals.appendChild(paintMonthCal(y1, m1, cur));
      cals.appendChild(paintMonthCal(y2, m2, cur));
      right.appendChild(cals);

      var calBar = C.el('div', ''); calBar.style.cssText = 'display:flex;align-items:center;flex-wrap:wrap;justify-content:space-between;gap:12px;';
      var cBtns = C.el('div', ''); cBtns.style.cssText = 'display:flex;align-items:center;flex-wrap:wrap;gap:8px;';
      var wkBtn = C.el('button', 'evx-btn-soft', 'Every weekday'); wkBtn.type = 'button';
      wkBtn.addEventListener('click', function () {
        var daysInM = new Date(Date.UTC(y1, m1 + 1, 0)).getUTCDate();
        cur.dates = cur.dates || [];
        for (var d = 1; d <= daysInM; d++) {
          var dt = new Date(Date.UTC(y1, m1, d));
          var dow = dt.getUTCDay();
          if (dow === 0 || dow === 6) continue;
          var ymd = dt.toISOString().slice(0, 10);
          if (cur.dates.indexOf(ymd) === -1) cur.dates.push(ymd);
        }
        cur.dates.sort(); markDirty(); paint();
      });
      var clrBtn = C.el('button', 'evx-btn-ghost sm', 'Clear the dates'); clrBtn.type = 'button';
      clrBtn.addEventListener('click', function () { cur.dates = []; markDirty(); paint(); });
      cBtns.appendChild(wkBtn); cBtns.appendChild(clrBtn);
      calBar.appendChild(cBtns);
      calBar.appendChild(C.el('span', 'evx-small', 'Saturdays and Sundays are left out of “every weekday”'));
      right.appendChild(calBar);

      var partWrap = C.el('div', 'evx-field'); partWrap.appendChild(C.el('span', 'evx-label', 'Part of the day'));
      var seg = C.el('div', 'evx-seg grow');
      var curMode = cur.afterHours ? 'after' : (cur.coverage || 'full_day');
      [['full_day', 'Full day'], ['fn', 'Morning (FN)'], ['an', 'Afternoon (AN)'], ['periods', 'Periods'], ['after', 'After hours']].forEach(function (pair) {
        var pb = C.el('button', curMode === pair[0] ? 'act' : '', pair[1]); pb.type = 'button';
        pb.setAttribute('aria-pressed', curMode === pair[0] ? 'true' : 'false');
        pb.addEventListener('click', function () {
          if (pair[0] === 'after') { cur.afterHours = true; cur.coverage = 'full_day'; }
          else { cur.afterHours = false; cur.coverage = pair[0]; }
          markDirty(); paint();
        });
        seg.appendChild(pb);
      });
      partWrap.appendChild(seg);
      if (curMode === 'periods') {
        var pRow = C.el('div', ''); pRow.style.cssText = 'display:flex;align-items:center;flex-wrap:wrap;gap:8px;margin-top:4px;';
        cur.periods = cur.periods || [];
        var pMax = dbPeriodCount();
        if (!pMax) {
          pRow.appendChild(C.el('span', 'evx-small', state.optionsLoading ? 'Loading periods…' : 'No period count configured in academic settings.'));
        }
        for (var pn = 1; pn <= pMax; pn++) {
          (function (n) {
            var on = cur.periods.indexOf(n) !== -1;
            var pb = C.el('button', 'evx-period-btn' + (on ? ' on' : ''), String(n)); pb.type = 'button';
            pb.setAttribute('aria-pressed', on ? 'true' : 'false');
            pb.addEventListener('click', function () {
              var i = cur.periods.indexOf(n);
              if (i === -1) cur.periods.push(n); else cur.periods.splice(i, 1);
              cur.periods.sort(function (a, b) { return a - b; });
              markDirty(); paint();
            });
            pRow.appendChild(pb);
          })(pn);
        }
        partWrap.appendChild(pRow);
      }
      if (cur.afterHours) {
        partWrap.appendChild(C.el('p', 'evx-muted', 'After college hours is only recorded. It gives no OD and changes no class.'));
      }
      right.appendChild(partWrap);

      var pastDates = (cur.dates || []).filter(function (d) { return d < today; });
      if (pastDates.length && !cur.afterHours) {
        var warn = C.el('div', 'evx-callout amber');
        warn.appendChild(C.icon('alert'));
        var wd = C.el('div', '');
        wd.appendChild(C.el('b', '', pastDates.length + ' of these days are already over. '));
        wd.appendChild(document.createTextNode('Students get OD for them as soon as the event is approved. You can untick anyone who did not come in the last step.'));
        warn.appendChild(wd);
        right.appendChild(warn);
      }

      split.appendChild(right);
      body.appendChild(split);
    }

    // ── STEP 3: GROUPS ──
    function paintGroups(body) {
      var groups = state.event.groups || (state.event.groups = []);
      if (!groups.length) {
        groups.push({ key: randKey('g'), name: 'Faculty in charge', roleId: null, fromRegistration: false });
        state.curGroupKey = groups[0].key;
      }
      var cur = groups.find(function (g) { return g.key === state.curGroupKey; }) || groups[0];
      state.curGroupKey = cur.key;

      var split = C.el('div', 'evx-split');
      var left = C.el('section', 'evx-card pad12'); left.style.cssText = 'flex:1 1 270px;min-width:0;';
      groups.forEach(function (g) {
        var cnt = state.members.filter(function (m) { return m.groupKey === g.key && m.status !== 'removed'; }).length;
        var on = g.key === cur.key;
        var item = C.el('button', 'evx-pick-item row' + (on ? ' on' : '')); item.type = 'button';
        item.setAttribute('aria-pressed', on ? 'true' : 'false');
        var meta = C.el('span', ''); meta.style.cssText = 'display:flex;flex-direction:column;';
        var nm = C.el('b', '', g.name); nm.style.cssText = 'font-size:14px;font-weight:600;';
        meta.appendChild(nm);
        meta.appendChild(C.el('span', 'evx-small', g.fromRegistration ? 'From the form' : 'Picked list'));
        var num = C.el('span', '', String(cnt)); num.style.cssText = 'font-size:15px;font-weight:700;color:#1b5e20;';
        item.appendChild(meta); item.appendChild(num);
        item.addEventListener('click', function () { state.curGroupKey = g.key; state.pasteChecked = null; paint(); });
        left.appendChild(item);
      });
      var addG = C.el('button', 'evx-btn-dashed'); addG.type = 'button';
      addG.appendChild(C.icon('plus')); addG.appendChild(document.createTextNode('Add a group'));
      addG.addEventListener('click', function () {
        var ng = { key: randKey('g'), name: 'Group ' + (groups.length + 1), roleId: null, fromRegistration: false };
        groups.push(ng); state.curGroupKey = ng.key; markDirty(); paint();
      });
      left.appendChild(addG);
      split.appendChild(left);

      var right = C.el('section', 'evx-card pad'); right.style.cssText = 'flex:3 1 560px;min-width:0;padding:20px;gap:16px;';
      var gInputs = C.el('div', ''); gInputs.style.cssText = 'display:flex;align-items:flex-end;flex-wrap:wrap;gap:14px;';
      var gn = C.el('label', 'evx-field'); gn.style.flex = '1 1 220px'; gn.appendChild(C.el('span', 'evx-label', 'Group name'));
      var gnIn = C.el('input', 'evx-input'); gnIn.value = cur.name;
      gnIn.addEventListener('input', function () { cur.name = gnIn.value; markDirty(); });
      gn.appendChild(gnIn); gInputs.appendChild(gn);
      var gr = C.el('div', 'evx-field'); gr.style.flex = '1 1 220px';
      gr.appendChild(makeCombo('Role', 'role', cur.roleId, function (id) { cur.roleId = id; }));
      gInputs.appendChild(gr);
      var fBtn = C.el('button', cur.fromRegistration ? 'evx-pill-dept on' : 'evx-pill-dept', 'From form'); fBtn.type = 'button';
      fBtn.addEventListener('click', function () { cur.fromRegistration = !cur.fromRegistration; markDirty(); paint(); });
      gInputs.appendChild(fBtn);
      if (groups.length > 1) {
        var delG = C.el('button', 'evx-icon-btn del'); delG.type = 'button'; delG.setAttribute('aria-label', 'Remove group');
        delG.appendChild(C.icon('trash'));
        delG.addEventListener('click', function () {
          state.event.groups = groups.filter(function (x) { return x.key !== cur.key; });
          state.event.grid = (state.event.grid || []).filter(function (c) { return c.groupKey !== cur.key; });
          state.curGroupKey = state.event.groups[0] ? state.event.groups[0].key : null;
          markDirty(); paint();
        });
        gInputs.appendChild(delG);
      }
      right.appendChild(gInputs);

      if (cur.fromRegistration) {
        var info = C.el('div', 'evx-callout blue');
        info.appendChild(C.icon('info'));
        var idv = C.el('div', '');
        idv.appendChild(C.el('b', '', 'This group fills itself. '));
        idv.appendChild(document.createTextNode('Students join it when they register with the form in step 6.'));
        info.appendChild(idv); right.appendChild(info);
      } else {
        var grpMembers = state.members.filter(function (m) { return m.groupKey === cur.key && m.status !== 'removed'; });
        var mSplit = C.el('div', ''); mSplit.style.cssText = 'display:flex;flex-wrap:wrap;align-items:flex-start;gap:20px;';

        // Left: In this group
        var colIn = C.el('div', ''); colIn.style.cssText = 'display:flex;flex-direction:column;gap:10px;flex:1 1 250px;min-width:0;';
        var inHd = C.el('div', ''); inHd.style.cssText = 'display:flex;justify-content:space-between;align-items:center;';
        inHd.appendChild(C.el('span', 'evx-label', 'In this group'));
        inHd.appendChild(C.el('span', 'evx-small', grpMembers.length + ' added'));
        colIn.appendChild(inHd);
        if (!grpMembers.length) {
          colIn.appendChild(C.el('div', 'evx-muted', 'Nobody in this group yet.'));
        }
        grpMembers.forEach(function (m) {
          var row = C.el('div', ''); row.style.cssText = 'display:flex;align-items:center;gap:10px;padding:10px;border-radius:14px;background:#f3f8f3;';
          row.appendChild(C.el('span', 'evx-av', C.initials(m.name || m.trackId)));
          var tx = C.el('span', ''); tx.style.cssText = 'flex:1 1 0;min-width:0;';
          var nb = C.el('b', '', m.name || m.trackId); nb.style.cssText = 'font-size:13px;font-weight:600;display:block;';
          tx.appendChild(nb);
          tx.appendChild(C.el('span', 'evx-small', (m.regNo ? m.regNo + ', ' : '') + (m.className || m.deptCode || m.kind)));
          row.appendChild(tx);
          var rmB = C.el('button', 'evx-icon-btn white'); rmB.type = 'button'; rmB.setAttribute('aria-label', 'Remove ' + (m.name || m.trackId));
          rmB.appendChild(C.icon('trash'));
          rmB.addEventListener('click', async function () {
            if (!state.event.trackId) return;
            try {
              await C.evApi('/' + encodeURIComponent(state.event.trackId) + '/members/' + encodeURIComponent(m._id || m.trackId), { method: 'DELETE' });
              state.members = state.members.filter(function (x) { return !(x.groupKey === cur.key && x.trackId === m.trackId); });
              paint();
            } catch (e) { C.toast(e.message, 'error'); }
          });
          row.appendChild(rmB); colIn.appendChild(row);
        });
        mSplit.appendChild(colIn);

        // Right: Find staff & paste students
        var colAdd = C.el('div', ''); colAdd.style.cssText = 'display:flex;flex-direction:column;gap:12px;flex:1.4 1 320px;min-width:0;';
        if (!state.event.trackId) {
          var saveNote = C.el('div', 'evx-callout amber');
          saveNote.appendChild(C.icon('info'));
          saveNote.appendChild(document.createTextNode('Give your event a name and click Next/Back or Save so you can add real students and staff.'));
          colAdd.appendChild(saveNote);
        } else {
          colAdd.appendChild(C.el('span', 'evx-label', 'Find staff'));
          var sBox = C.el('label', 'evx-search md'); sBox.appendChild(C.icon('search'));
          var sIn = C.el('input'); sIn.placeholder = 'Name or department'; sIn.value = state.staffQuery;
          sIn.addEventListener('input', function () { state.staffQuery = sIn.value; });
          sBox.appendChild(sIn);
          var sBtn = C.el('button', 'evx-btn-soft sm', 'Find'); sBtn.type = 'button';
          sBtn.addEventListener('click', async function () {
            var ds = allEventDates();
            if (!ds.length) { C.toast('Add dates in step 2 first', 'warn'); return; }
            try {
              state.staffResults = (await C.evApi('/teachers/availability?dates=' + encodeURIComponent(ds.join(',')) + '&q=' + encodeURIComponent(state.staffQuery))).data || [];
              paint();
            } catch (e) { C.toast(e.message, 'error'); }
          });
          sBox.appendChild(sBtn);
          colAdd.appendChild(sBox);

          state.staffResults.slice(0, 6).forEach(function (t) {
            var sr = C.el('div', ''); sr.style.cssText = 'display:flex;align-items:center;gap:10px;padding:8px 0;border-bottom:1px solid rgba(27,94,32,0.1);';
            var tl = C.el('span', ''); tl.style.cssText = 'flex:1 1 0;min-width:0;';
            var tn = C.el('b', '', t.name); tn.style.cssText = 'font-size:13px;font-weight:600;display:block;';
            tl.appendChild(tn); tl.appendChild(C.el('span', 'evx-small', t.deptCode || 'Staff'));
            var bdCls = t.onLeave ? 'red' : (t.missedClasses > 0 ? 'amber' : 'green');
            var bd = C.el('span', 'evx-badge ' + bdCls, t.label);
            var ab = C.el('button', 'evx-btn-out', 'Add'); ab.type = 'button'; ab.style.cssText = 'height:36px;padding:0 16px;';
            ab.addEventListener('click', async function () {
              if (t.onLeave && !window.confirm(t.name + ' is on approved leave. Add anyway?')) return;
              try {
                var r = (await C.evApi('/' + encodeURIComponent(state.event.trackId) + '/members', {
                  method: 'POST', body: { groupKey: cur.key, members: [{ kind: 'teacher', trackId: t.trackId }] }
                })).data;
                (r.added || []).forEach(function (row) {
                  if (!state.members.some(function (x) { return x.groupKey === cur.key && x.trackId === row.trackId; })) state.members.push(row);
                });
                paint();
              } catch (e) { C.toast(e.message, 'error'); }
            });
            sr.appendChild(tl); sr.appendChild(bd); sr.appendChild(ab); colAdd.appendChild(sr);
          });

          colAdd.appendChild(C.el('span', 'evx-label', 'Or paste student register numbers'));
          var ta = C.el('textarea', 'evx-textarea mono'); ta.placeholder = '714023104001\n714023104002';
          ta.value = state.pasteText;
          ta.addEventListener('input', function () { state.pasteText = ta.value; });
          colAdd.appendChild(ta);

          var chkBtn = C.el('button', 'evx-btn-soft lg', 'Check the numbers'); chkBtn.type = 'button';
          chkBtn.addEventListener('click', async function () {
            var toks = state.pasteText.split(/[\s,;]+/).map(function (s) { return s.trim(); }).filter(Boolean);
            if (!toks.length) return;
            try {
              var r = (await C.evApi('/' + encodeURIComponent(state.event.trackId) + '/members/resolve', { method: 'POST', body: { regNos: toks } })).data;
              state.pasteChecked = r;
              if ((r.found || []).length) {
                var added = (await C.evApi('/' + encodeURIComponent(state.event.trackId) + '/members', {
                  method: 'POST', body: { groupKey: cur.key, members: r.found.map(function (s) { return { kind: 'student', trackId: s.trackId }; }) }
                })).data;
                (added.added || []).forEach(function (row) {
                  if (!state.members.some(function (x) { return x.groupKey === cur.key && x.trackId === row.trackId; })) state.members.push(row);
                });
              }
              paint();
            } catch (e) { C.toast(e.message, 'error'); }
          });
          colAdd.appendChild(chkBtn);

          if (state.pasteChecked) {
            var res = C.el('div', ''); res.style.cssText = 'display:flex;flex-direction:column;gap:6px;padding:12px;border-radius:14px;font-size:13px;background:#f3f8f3;';
            var ok = C.el('span', ''); ok.style.cssText = 'display:flex;align-items:center;gap:8px;color:#1b5e20;font-weight:600;';
            ok.appendChild(C.icon('checkSm')); ok.appendChild(document.createTextNode((state.pasteChecked.found || []).length + ' found and added'));
            res.appendChild(ok);
            if ((state.pasteChecked.notFound || []).length) {
              var bad = C.el('span', ''); bad.style.cssText = 'display:flex;align-items:center;gap:8px;color:#b42318;font-weight:600;';
              bad.appendChild(document.createTextNode((state.pasteChecked.notFound || []).length + ' not found: ' + state.pasteChecked.notFound.join(', ')));
              res.appendChild(bad);
            }
            colAdd.appendChild(res);
          }
        }
        mSplit.appendChild(colAdd);
        right.appendChild(mSplit);
      }

      split.appendChild(right);
      body.appendChild(split);
    }

    // ── STEP 4: GRID ──
    function paintGrid(body) {
      var split = C.el('div', 'evx-split');
      var main = C.el('div', 'evx-main');
      var groups = state.event.groups || [];
      var blocks = state.event.blocks || [];

      var card = C.el('section', 'evx-card pad12');
      if (!groups.length || !blocks.length) {
        card.appendChild(C.el('div', 'evx-muted', 'Add at least one block and one group first.'));
      } else {
        var tw = C.el('div', 'evx-tw');
        var tbl = C.el('table', 'evx-table'); tbl.style.minWidth = '640px';
        var thead = C.el('thead'); var hr = C.el('tr');
        hr.appendChild(C.el('th', '', 'Group'));
        blocks.forEach(function (b) {
          var th = C.el('th', ''); th.style.textAlign = 'center';
          var nm = C.el('div', '', b.name); nm.style.cssText = 'font-size:13px;font-weight:600;color:#1a2e1a;';
          var sb = C.el('div', '', whenLabel(b)); sb.style.cssText = 'font-size:12px;color:#4b664b;font-weight:400;';
          var pt = C.el('div', '', partLabel(b)); pt.style.cssText = 'font-size:12px;color:#4b664b;font-weight:400;';
          th.appendChild(nm); th.appendChild(sb); th.appendChild(pt); hr.appendChild(th);
        });
        thead.appendChild(hr); tbl.appendChild(thead);

        var tbody = C.el('tbody');
        groups.forEach(function (g) {
          var cnt = state.members.filter(function (m) { return m.groupKey === g.key && m.status !== 'removed'; }).length;
          var tr = C.el('tr');
          var rth = C.el('th', '');
          var gn = C.el('div', '', g.name); gn.style.cssText = 'font-size:14px;font-weight:600;';
          var gs = C.el('div', '', g.fromRegistration ? 'From the form' : (cnt + ' added')); gs.style.cssText = 'font-size:12px;color:#4b664b;font-weight:400;';
          rth.appendChild(gn); rth.appendChild(gs); tr.appendChild(rth);

          blocks.forEach(function (b) {
            var td = C.el('td', '');
            var on = isGridOn(g.key, b.key);
            var gb = C.el('button', 'evx-grid-btn' + (on ? ' on' : '')); gb.type = 'button';
            gb.setAttribute('aria-pressed', on ? 'true' : 'false');
            gb.setAttribute('aria-label', g.name + ' in ' + b.name);
            if (on) gb.appendChild(C.icon('check'));
            gb.addEventListener('click', function () {
              state.event.grid = (state.event.grid || []).filter(function (c) { return !(c.groupKey === g.key && c.blockKey === b.key); });
              if (!on) state.event.grid.push({ groupKey: g.key, blockKey: b.key });
              markDirty(); paint();
            });
            td.appendChild(gb); tr.appendChild(td);
          });
          tbody.appendChild(tr);
        });
        tbl.appendChild(tbody); tw.appendChild(tbl); card.appendChild(tw);
      }
      main.appendChild(card);

      // 3 legend cards exactly matching mockup
      var leg = C.el('section', ''); leg.style.cssText = 'display:grid;gap:12px;grid-template-columns:repeat(auto-fit,minmax(min(220px,100%),1fr));';
      [
        ['purple', 'users', 'Classes running', 'Ticked students get OD. Check-in at the block confirms it.'],
        ['green', 'cal', 'No classes that day', 'No OD is needed and no attendance is taken for anyone.'],
        ['gray', 'clock', 'After hours', 'Only recorded. Attendance does not change.']
      ].forEach(function (item) {
        var lc = C.el('div', 'evx-card'); lc.style.cssText = 'padding:16px;display:flex;align-items:flex-start;gap:12px;';
        var ico = C.el('span', 'evx-notice-ico ' + item[0]); ico.appendChild(C.icon(item[1]));
        var dv = C.el('div', ''); dv.style.fontSize = '13px';
        dv.appendChild(C.el('b', '', item[2])); dv.appendChild(document.createElement('br'));
        dv.appendChild(C.el('span', 'evx-muted', item[3]));
        lc.appendChild(ico); lc.appendChild(dv); leg.appendChild(lc);
      });
      main.appendChild(leg);

      split.appendChild(main);
      split.appendChild(makeSoFarAside(false));
      body.appendChild(split);
    }

    // ── STEP 5: CLASSES ──
    function paintClasses(body) {
      var split = C.el('div', 'evx-split');
      var main = C.el('div', 'evx-main');
      var blocks = state.event.blocks || [];

      var card = C.el('section', 'evx-card'); card.style.padding = '8px';
      if (!blocks.length) {
        card.appendChild(C.el('div', 'evx-muted', 'Add blocks in step 2 first.')).style.padding = '14px';
      }
      blocks.forEach(function (b) {
        b.classRule = b.classRule || { mode: 'run', all: false, deptCodes: [], years: [], periods: [] };
        var curRule = b.classRule.mode === 'cancel' ? (b.classRule.all ? 'all' : 'some') : 'run';
        var row = C.el('div', ''); row.style.cssText = 'padding:14px;display:flex;flex-direction:column;gap:14px;border-bottom:1px solid rgba(27,94,32,0.1);';
        var top = C.el('div', ''); top.style.cssText = 'display:flex;align-items:center;flex-wrap:wrap;justify-content:space-between;gap:12px;';
        var lbl = C.el('div', '');
        var nb = C.el('b', '', b.name); nb.style.cssText = 'font-size:14px;font-weight:600;';
        lbl.appendChild(nb); lbl.appendChild(C.el('div', 'evx-muted', whenLabel(b) + ' · ' + partLabel(b)));
        var seg = C.el('div', 'evx-seg');
        [['run', 'Classes run'], ['some', 'Some off'], ['all', 'All off']].forEach(function (pair) {
          var sb = C.el('button', curRule === pair[0] ? 'act' : '', pair[1]); sb.type = 'button';
          sb.setAttribute('aria-pressed', curRule === pair[0] ? 'true' : 'false');
          sb.addEventListener('click', function () {
            if (pair[0] === 'run') { b.classRule.mode = 'run'; b.classRule.all = false; }
            else if (pair[0] === 'all') { b.classRule.mode = 'cancel'; b.classRule.all = true; }
            else { b.classRule.mode = 'cancel'; b.classRule.all = false; }
            markDirty(); paint();
          });
          seg.appendChild(sb);
        });
        top.appendChild(lbl); top.appendChild(seg); row.appendChild(top);

        if (curRule === 'some') {
          var sub = C.el('div', ''); sub.style.cssText = 'background:#f6faf6;border:1px solid rgba(27,94,32,0.12);border-radius:14px;padding:14px;display:flex;flex-direction:column;gap:12px;';
          var dr = C.el('div', ''); dr.style.cssText = 'display:flex;align-items:center;flex-wrap:wrap;gap:8px;';
          var dl = C.el('span', '', 'Departments'); dl.style.cssText = 'font-size:13px;font-weight:600;width:100px;'; dr.appendChild(dl);
          var availDepts = dbDeptCodes();
          if (!availDepts.length) {
            dr.appendChild(C.el('span', 'evx-small', state.optionsLoading ? 'Loading departments…' : 'No departments found in database.'));
          }
          availDepts.forEach(function (code) {
            b.classRule.deptCodes = b.classRule.deptCodes || [];
            var on = b.classRule.deptCodes.indexOf(code) !== -1;
            var pb = C.el('button', 'evx-pill-sm' + (on ? ' on' : ''), code); pb.type = 'button';
            pb.addEventListener('click', function () {
              var i = b.classRule.deptCodes.indexOf(code);
              if (i === -1) b.classRule.deptCodes.push(code); else b.classRule.deptCodes.splice(i, 1);
              markDirty(); paint();
            });
            dr.appendChild(pb);
          });
          sub.appendChild(dr);

          var yr = C.el('div', ''); yr.style.cssText = 'display:flex;align-items:center;flex-wrap:wrap;gap:8px;';
          var yl = C.el('span', '', 'Years'); yl.style.cssText = 'font-size:13px;font-weight:600;width:100px;'; yr.appendChild(yl);
          var availYears = dbYears();
          if (!availYears.length) {
            yr.appendChild(C.el('span', 'evx-small', state.optionsLoading ? 'Loading years…' : 'No active classes found in database.'));
          }
          availYears.forEach(function (y) {
            b.classRule.years = b.classRule.years || [];
            var on = b.classRule.years.indexOf(y) !== -1;
            var pb = C.el('button', 'evx-pill-sm' + (on ? ' on' : ''), 'Year ' + y); pb.type = 'button';
            pb.addEventListener('click', function () {
              var i = b.classRule.years.indexOf(y);
              if (i === -1) b.classRule.years.push(y); else b.classRule.years.splice(i, 1);
              markDirty(); paint();
            });
            yr.appendChild(pb);
          });
          sub.appendChild(yr);
          row.appendChild(sub);
        }
        card.appendChild(row);
      });
      main.appendChild(card);

      // Day strip preview
      var anyCancel = blocks.some(function (b) { return b.classRule && b.classRule.mode === 'cancel'; });
      var stripCard = C.el('section', 'evx-card pad');
      stripCard.appendChild(C.el('h2', 'evx-h2', 'How a class day will look'));
      if (anyCancel) {
        var ban = C.el('div', ''); ban.style.cssText = 'display:flex;align-items:center;gap:10px;padding:12px;border-radius:12px;font-weight:600;font-size:13px;background:#1b5e20;color:#fff;';
        ban.appendChild(C.icon('cal')); ban.appendChild(document.createTextNode('Event: ' + (state.event.name || 'Untitled event')));
        stripCard.appendChild(ban);
      }
      var strip = C.el('div', 'evx-day-strip');
      var stripMax = dbPeriodCount();
      for (var si = 1; si <= stripMax; si++) {
        var cell = C.el('div', 'evx-day-cell' + (anyCancel ? ' off' : ''));
        var pt = C.el('div', '', 'Period ' + si); pt.style.cssText = 'font-size:12px;font-weight:600;';
        var ps = C.el('div', 'subj', anyCancel ? 'Cancelled' : 'Scheduled'); ps.style.fontSize = '12px';
        cell.appendChild(pt); cell.appendChild(ps); strip.appendChild(cell);
      }
      stripCard.appendChild(strip);
      stripCard.appendChild(C.el('p', 'evx-muted', 'Students, teachers, the live board and the smart boards all show the event name instead of the class.'));
      main.appendChild(stripCard);

      var note = C.el('div', 'evx-callout amber'); note.style.borderRadius = '18px';
      note.appendChild(C.icon('alert'));
      var nd = C.el('div', '');
      nd.appendChild(C.el('b', '', 'An event never cancels an exam, or a class whose attendance is already saved. '));
      nd.appendChild(document.createTextNode('Those classes stay as they are, and the preview lists them.'));
      note.appendChild(nd); main.appendChild(note);

      split.appendChild(main);
      split.appendChild(makeSoFarAside(false));
      body.appendChild(split);
    }

    // ── STEP 6: FORM (with live "What students see" preview) ──
    function paintForm(body) {
      var f = state.event.form || (state.event.form = { open: false, seats: 60, closesAt: '', teamMin: 1, teamMax: 1, deptCodes: [], years: [], questions: [] });
      f.questions = f.questions || [];
      var split = C.el('div', 'evx-split');
      var main = C.el('div', 'evx-main');

      var cfg = C.el('section', 'evx-card pad');
      var g4 = C.el('div', ''); g4.style.cssText = 'display:grid;gap:14px;grid-template-columns:repeat(auto-fit,minmax(min(165px,100%),1fr));';

      var fg = C.el('label', 'evx-field'); fg.appendChild(C.el('span', 'evx-label', 'Joins the group'));
      var gSel = C.el('select', 'evx-select');
      (state.event.groups || []).forEach(function (g) {
        var o = C.el('option', '', g.name); o.value = g.key; if (f.groupKey === g.key) o.selected = true; gSel.appendChild(o);
      });
      gSel.addEventListener('change', function () { f.groupKey = gSel.value; });
      fg.appendChild(gSel); g4.appendChild(fg);

      var fs = C.el('label', 'evx-field'); fs.appendChild(C.el('span', 'evx-label', 'Seats'));
      var sIn = C.el('input', 'evx-input'); sIn.type = 'number'; sIn.min = '0'; sIn.value = String(f.seats || 60);
      sIn.addEventListener('input', function () { f.seats = Number(sIn.value) || 0; paint(); });
      fs.appendChild(sIn); g4.appendChild(fs);

      var fc = C.el('label', 'evx-field'); fc.appendChild(C.el('span', 'evx-label', 'Closes on'));
      var cIn = C.el('input', 'evx-input'); cIn.type = 'date'; cIn.value = f.closesAt ? String(f.closesAt).slice(0, 10) : '';
      cIn.addEventListener('input', function () { f.closesAt = cIn.value; paint(); });
      fc.appendChild(cIn); g4.appendChild(fc);

      var ft = C.el('label', 'evx-field'); ft.appendChild(C.el('span', 'evx-label', 'Team size'));
      var tSel = C.el('select', 'evx-select');
      [[1, 'Single'], [2, '2 students'], [3, '3 students'], [4, '4 students']].forEach(function (p) {
        var o = C.el('option', '', p[1]); o.value = String(p[0]); if (Number(f.teamMax || 1) === p[0]) o.selected = true; tSel.appendChild(o);
      });
      tSel.addEventListener('change', function () { f.teamMax = Number(tSel.value) || 1; paint(); });
      ft.appendChild(tSel); g4.appendChild(ft);
      cfg.appendChild(g4);

      var who = C.el('div', ''); who.style.cssText = 'display:flex;align-items:center;flex-wrap:wrap;gap:8px;';
      var wl = C.el('span', '', 'Who can register'); wl.style.cssText = 'font-size:13px;font-weight:600;margin-right:6px;'; who.appendChild(wl);
      var whoDepts = dbDeptCodes();
      if (!whoDepts.length && !state.optionsLoading) {
        who.appendChild(C.el('span', 'evx-small', 'No departments in database.'));
      }
      whoDepts.forEach(function (code) {
        f.deptCodes = f.deptCodes || [];
        var on = f.deptCodes.indexOf(code) !== -1;
        var pb = C.el('button', 'evx-pill-sm' + (on ? ' on' : ''), code); pb.type = 'button';
        pb.addEventListener('click', function () {
          var i = f.deptCodes.indexOf(code);
          if (i === -1) f.deptCodes.push(code); else f.deptCodes.splice(i, 1);
          paint();
        });
        who.appendChild(pb);
      });
      var openBtn = C.el('button', f.open ? 'evx-pill-sm on' : 'evx-pill-sm', f.open ? 'Form is open' : 'Form closed'); openBtn.type = 'button';
      openBtn.addEventListener('click', function () { f.open = !f.open; paint(); });
      who.appendChild(openBtn);
      cfg.appendChild(who);
      main.appendChild(cfg);

      var qCard = C.el('section', 'evx-card pad');
      var qh = C.el('div', ''); qh.style.cssText = 'display:flex;align-items:center;flex-wrap:wrap;justify-content:space-between;gap:8px;';
      qh.appendChild(C.el('h2', 'evx-h2', 'Questions'));
      qh.appendChild(C.el('span', 'evx-small', 'Name, register number, class and phone are filled in from the account'));
      qCard.appendChild(qh);

      f.questions.forEach(function (q, qi) {
        var qr = C.el('div', 'evx-q-row');
        var qIn = C.el('input', 'evx-input sm'); qIn.style.cssText = 'flex:1 1 220px;width:auto;'; qIn.placeholder = 'Question'; qIn.value = q.label || '';
        qIn.addEventListener('input', function () { q.label = qIn.value; });
        var qSel = C.el('select', 'evx-select sm'); qSel.style.flex = '0 1 158px';
        Q_TYPES.forEach(function (pair) {
          var o = C.el('option', '', pair[1]); o.value = pair[0]; if (q.type === pair[0]) o.selected = true; qSel.appendChild(o);
        });
        qSel.addEventListener('change', function () { q.type = qSel.value; paint(); });
        var reqBtn = C.el('button', q.required ? 'evx-btn-soft sm' : 'evx-btn-soft sm gray', q.required ? 'Required' : 'Optional'); reqBtn.type = 'button';
        reqBtn.addEventListener('click', function () { q.required = !q.required; paint(); });
        var delB = C.el('button', 'evx-icon-btn del'); delB.type = 'button'; delB.setAttribute('aria-label', 'Remove question'); delB.appendChild(C.icon('trash'));
        delB.addEventListener('click', function () { f.questions.splice(qi, 1); paint(); });
        qr.appendChild(qIn); qr.appendChild(qSel); qr.appendChild(reqBtn); qr.appendChild(delB);
        if (q.type === 'single' || q.type === 'multi') {
          var optL = C.el('label', ''); optL.style.cssText = 'display:flex;align-items:center;gap:10px;width:100%;font-size:12px;color:#4b664b;';
          optL.appendChild(C.el('span', '', 'Choices, with commas'));
          var oIn = C.el('input', 'evx-input sm'); oIn.value = (q.options || []).join(', ');
          oIn.addEventListener('input', function () { q.options = oIn.value.split(',').map(function (s) { return s.trim(); }).filter(Boolean); });
          optL.appendChild(oIn); qr.appendChild(optL);
        }
        qCard.appendChild(qr);
      });

      var addQ = C.el('button', 'evx-btn-dashed'); addQ.type = 'button';
      addQ.appendChild(C.icon('plus')); addQ.appendChild(document.createTextNode('Add a question'));
      addQ.addEventListener('click', function () { f.questions.push({ key: randKey('q'), label: '', type: 'short', required: false, options: [] }); paint(); });
      qCard.appendChild(addQ);

      if (state.event.trackId) {
        var saveForm = C.el('button', 'evx-btn-soft lg', 'Save form settings'); saveForm.type = 'button';
        saveForm.addEventListener('click', async function () {
          try {
            await C.evApi('/' + encodeURIComponent(state.event.trackId) + '/form', {
              method: 'PUT',
              body: {
                open: !!f.open, seats: f.seats || 0, closesAt: f.closesAt || null,
                teamMin: f.teamMin || 1, teamMax: f.teamMax || 1,
                groupKey: f.groupKey || (state.event.groups[0] && state.event.groups[0].key) || undefined,
                deptCodes: f.deptCodes || [], years: f.years || [],
                questions: f.questions.filter(function (x) { return x.label && x.label.trim(); })
              }
            });
            C.toast('Registration form saved', 'success');
          } catch (e) { C.toast(e.message, 'error'); }
        });
        qCard.appendChild(saveForm);
      }
      main.appendChild(qCard);

      // Right live student preview
      var prevWrap = C.el('section', ''); prevWrap.style.cssText = 'display:flex;flex-direction:column;gap:10px;flex:1.3 1 320px;min-width:0;';
      prevWrap.appendChild(C.el('span', 'evx-label', 'What students see'));
      var pv = C.el('div', 'evx-card clip');
      var ph = C.el('div', 'evx-hero-green');
      ph.appendChild(C.el('div', '', state.event.name || 'Event title')).style.cssText = 'font-size:17px;font-weight:700;';
      ph.appendChild(C.el('div', '', (state.event.venue || 'Campus venue'))).style.cssText = 'font-size:13px;color:#d6ecd7;';
      pv.appendChild(ph);
      var pb = C.el('div', ''); pb.style.cssText = 'padding:18px;display:flex;flex-direction:column;gap:14px;';
      var stuPill = C.el('div', ''); stuPill.style.cssText = 'display:flex;align-items:center;gap:10px;padding:12px;border-radius:14px;background:#f3f8f3;';
      stuPill.appendChild(C.el('span', 'evx-av', 'H'));
      var spTx = C.el('div', ''); spTx.style.fontSize = '13px';
      spTx.appendChild(C.el('b', '', 'Student Name')); spTx.appendChild(document.createElement('br'));
      spTx.appendChild(C.el('span', 'evx-muted', 'Register no, Class (auto-filled)'));
      stuPill.appendChild(spTx); pb.appendChild(stuPill);

      f.questions.forEach(function (q) {
        var qd = C.el('div', 'evx-field');
        qd.appendChild(C.el('span', '', (q.label || 'Untitled question') + (q.required ? ' *' : ''))).style.cssText = 'font-size:13px;font-weight:600;';
        if (q.type === 'single' || q.type === 'multi') {
          var ow = C.el('div', ''); ow.style.cssText = 'display:flex;flex-wrap:wrap;gap:6px;';
          (q.options || ['Option 1', 'Option 2']).forEach(function (o) {
            ow.appendChild(C.el('span', '', o)).style.cssText = 'font-size:13px;padding:7px 14px;border:1px solid #c9d8c9;border-radius:18px;';
          });
          qd.appendChild(ow);
        } else {
          var box = C.el('div', 'evx-input'); box.style.height = q.type === 'long' ? '72px' : '42px'; qd.appendChild(box);
        }
        pb.appendChild(qd);
      });
      var regMock = C.el('div', '', 'Register'); regMock.style.cssText = 'display:flex;align-items:center;justify-content:center;height:48px;border-radius:24px;font-weight:600;font-size:14px;color:#fff;background:linear-gradient(135deg,#2e7d32,#1b5e20);';
      pb.appendChild(regMock);
      pb.appendChild(C.el('div', 'evx-small', (f.seats || 'Unlimited') + ' seats' + (f.closesAt ? '. Closes on ' + f.closesAt : ''))).style.textAlign = 'center';
      pv.appendChild(pb); prevWrap.appendChild(pv);

      split.appendChild(main);
      split.appendChild(prevWrap);
      body.appendChild(split);
    }

    // ── STEP 7: PREVIEW & SUBMIT ──
    function paintPreview(body) {
      if (state.sent) {
        var ban = C.el('div', 'evx-callout green');
        ban.appendChild(C.icon('check'));
        var bd = C.el('div', ''); bd.style.cssText = 'flex:1 1 0;min-width:0;';
        bd.appendChild(C.el('b', '', 'Sent for approval')).style.fontSize = '15px';
        bd.appendChild(C.el('div', '', 'Your HOD(s) have it now. You will get a notice when each one decides.')).style.color = '#d6ecd7';
        ban.appendChild(bd); body.appendChild(ban);
      }

      if (state.previewLoading || !state.preview) {
        var sk = document.createElement('div'); sk.innerHTML = C.skel.stepPreview(); body.appendChild(sk); return;
      }

      var p = state.preview;
      var w = p.warnings || {};
      var students = p.students || [];
      var odTotal = students.reduce(function (n, s) { return n + (s.odPeriodsTotal || 0); }, 0);
      var pastMap = {};
      var pastOdTotal = 0;
      students.forEach(function (s) {
        (s.blocks || []).forEach(function (b) {
          if (!b.isPast || b.skipped) return;
          var cnt = (b.periods || []).length;
          pastOdTotal += cnt;
          if (!pastMap[b.date]) pastMap[b.date] = { date: b.date, periods: [], attendees: [] };
          (b.periods || []).forEach(function (pn) {
            if (pastMap[b.date].periods.indexOf(pn) === -1) pastMap[b.date].periods.push(pn);
          });
          pastMap[b.date].attendees.push({ trackId: s.trackId, name: s.name, className: s.className || '' });
        });
      });
      var pastDays = Object.keys(pastMap).sort().map(function (d) { return pastMap[d]; });

      var kpis = C.el('div', 'evx-kpis five');
      [
        [students.length, 'Students', (state.event.groups || []).length + ' groups'],
        [odTotal, 'OD periods', pastOdTotal > 0 ? (pastOdTotal + ' are for days already over') : 'From ticked blocks'],
        [(p.substituteSlots || []).length, 'Classes to cover', (p.substituteSlots || []).filter(function (sl) { return sl.substitute && sl.substitute.trackId; }).length + ' have a substitute'],
        [(p.cancelledSlots || []).length, 'Classes off', 'Cancelled by event'],
        [(w.belowMinStudents || []).length, 'Below min att.', 'HOD sees a warning']
      ].forEach(function (item) {
        var k = C.el('div', 'evx-kpi-num');
        k.appendChild(C.el('div', 'n', String(item[0])));
        k.appendChild(C.el('div', 'l', item[1]));
        k.appendChild(C.el('div', 's', item[2]));
        kpis.appendChild(k);
      });
      body.appendChild(kpis);

      var split = C.el('div', 'evx-split');
      var main = C.el('div', 'evx-main');

      var look = C.el('section', 'evx-card'); look.style.padding = '18px 20px 8px';
      look.appendChild(C.el('h2', 'evx-h2', 'Look at these first'));

      // Row 1: open slots
      var r1 = C.el('div', ''); r1.style.cssText = 'display:flex;align-items:flex-start;gap:12px;padding:12px 0;border-bottom:1px solid rgba(27,94,32,0.1);';
      var ic1 = C.el('span', 'evx-notice-ico ' + ((w.openSlots || []).length ? 'red' : 'gray')); ic1.appendChild(C.icon('alert'));
      var tx1 = C.el('div', ''); tx1.style.cssText = 'flex:1 1 260px;min-width:0;';
      tx1.appendChild(C.el('div', '', (w.openSlots || []).length ? ((w.openSlots || []).length + ' class(es) have nobody free') : 'All missed classes have options')).style.cssText = 'font-size:14px;font-weight:600;';
      tx1.appendChild(C.el('div', 'evx-muted', (w.openSlots || []).length ? 'The HOD can pick someone, move it or cancel it.' : 'Checked against teacher timetables.'));
      r1.appendChild(ic1); r1.appendChild(tx1); look.appendChild(r1);

      // Row 2: below min attendance (expandable)
      var lowList = w.belowMinStudents || [];
      var r2 = C.el('div', ''); r2.style.cssText = 'display:flex;align-items:flex-start;flex-wrap:wrap;gap:12px;padding:12px 0;border-bottom:1px solid rgba(27,94,32,0.1);';
      var ic2 = C.el('span', 'evx-notice-ico ' + (lowList.length ? 'amber' : 'green')); ic2.appendChild(C.icon('users'));
      var tx2 = C.el('div', ''); tx2.style.cssText = 'flex:1 1 260px;min-width:0;';
      tx2.appendChild(C.el('div', '', lowList.length ? (lowList.length + ' student(s) are below minimum attendance') : 'No students below minimum attendance')).style.cssText = 'font-size:14px;font-weight:600;';
      tx2.appendChild(C.el('div', 'evx-muted', 'They can still get practice OD. Their HOD will see this.'));
      r2.appendChild(ic2); r2.appendChild(tx2);
      if (lowList.length) {
        var togBtn = C.el('button', 'evx-btn-out sm', state.showLowList ? 'Hide list' : 'Show list');
        togBtn.type = 'button';
        togBtn.setAttribute('aria-expanded', state.showLowList ? 'true' : 'false');
        togBtn.addEventListener('click', function () { state.showLowList = !state.showLowList; paint(); });
        r2.appendChild(togBtn);
      }
      look.appendChild(r2);

      if (lowList.length && state.showLowList) {
        var lg = C.el('div', 'evx-low-grid');
        lowList.forEach(function (st) {
          var lc = C.el('div', 'evx-low-card');
          lc.appendChild(C.el('span', '', st.name + (st.className ? ', ' + st.className : '')));
          var rg = C.el('b', 'evx-mono', st.regNo || ''); rg.style.cssText = 'color:#b42318;font-size:12px;';
          lc.appendChild(rg);
          lg.appendChild(lc);
        });
        look.appendChild(lg);
      }

      // Row 3: clashes
      var clashCount = (w.clashes && (w.clashes.exams || []).length) || 0;
      var eventClashCount = (w.clashes && (w.clashes.events || []).length) || 0;
      var r3 = C.el('div', ''); r3.style.cssText = 'display:flex;align-items:flex-start;gap:12px;padding:12px 0;border-bottom:1px solid rgba(27,94,32,0.1);';
      var ic3 = C.el('span', 'evx-notice-ico ' + (clashCount ? 'red' : 'gray')); ic3.appendChild(C.icon('check'));
      var tx3 = C.el('div', ''); tx3.style.cssText = 'flex:1 1 260px;min-width:0;';
      tx3.appendChild(C.el('div', '', clashCount ? (clashCount + ' exam clash(es) detected') : (eventClashCount ? (eventClashCount + ' overlapping event(s) found') : 'No exam and no other event clashes'))).style.cssText = 'font-size:14px;font-weight:600;';
      tx3.appendChild(C.el('div', 'evx-muted', 'Checked for all ' + students.length + ' student(s).'));
      r3.appendChild(ic3); r3.appendChild(tx3); look.appendChild(r3);
      main.appendChild(look);

      // Practice days already over (only when real past days exist)
      if (pastDays.length) {
        var pSec = C.el('section', 'evx-card pad');
        var pHdr = C.el('div', ''); pHdr.style.cssText = 'display:flex;align-items:center;flex-wrap:wrap;justify-content:space-between;gap:8px;';
        var pTitle = C.el('div', '');
        pTitle.appendChild(C.el('h2', 'evx-h2', 'Practice days that are already over'));
        pTitle.appendChild(C.el('div', 'evx-muted', pastDays.length + ' day(s). Tap a day to see who has OD queued for approval.'));
        pHdr.appendChild(pTitle);
        pHdr.appendChild(C.el('span', 'evx-badge purple', 'OD starts at approval'));
        pSec.appendChild(pHdr);

        if (!state.openPastDate || !pastMap[state.openPastDate]) state.openPastDate = pastDays[0].date;
        var grid = C.el('div', 'evx-past-days');
        pastDays.forEach(function (pd) {
          var isOn = state.openPastDate === pd.date;
          var chip = C.el('button', 'evx-day-chip' + (isOn ? ' on' : '')); chip.type = 'button';
          chip.setAttribute('aria-pressed', isOn ? 'true' : 'false');
          chip.appendChild(C.el('span', '', fmtShort(pd.date)));
          chip.appendChild(C.el('span', 'cnt', pd.attendees.length + ' stu'));
          chip.addEventListener('click', function () { state.openPastDate = pd.date; paint(); });
          grid.appendChild(chip);
        });
        pSec.appendChild(grid);

        var cur = pastMap[state.openPastDate];
        if (cur) {
          var box = C.el('div', ''); box.style.cssText = 'background:#f6faf6;border:1px solid rgba(27,94,32,0.12);border-radius:14px;padding:14px;display:flex;flex-direction:column;gap:10px;';
          var bTop = C.el('div', ''); bTop.style.cssText = 'display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap;';
          bTop.appendChild(C.el('b', '', fmtShort(cur.date) + ': periods ' + cur.periods.sort(function (a, b) { return a - b; }).join(', '))).style.fontSize = '13px';
          bTop.appendChild(C.el('span', 'evx-small', cur.attendees.length + ' student(s)'));
          box.appendChild(bTop);
          var chips = C.el('div', ''); chips.style.cssText = 'display:flex;flex-wrap:wrap;gap:6px;';
          cur.attendees.slice(0, 14).forEach(function (at) {
            chips.appendChild(C.el('span', 'evx-chip on', at.name));
          });
          if (cur.attendees.length > 14) {
            chips.appendChild(C.el('span', 'evx-muted', 'and ' + (cur.attendees.length - 14) + ' more'));
          }
          box.appendChild(chips);
          pSec.appendChild(box);
        }
        main.appendChild(pSec);
      }

      // Right aside: Who decides + After approval
      var side = C.el('aside', 'evx-side');
      var wd = C.el('section', 'evx-card'); wd.style.padding = '18px 20px 8px';
      wd.appendChild(C.el('h2', 'evx-h2', 'Who decides'));
      var hostList = (p.depts && p.depts.host && p.depts.host.length) ? p.depts.host : (state.event.hostDepts || []);
      var approvers = [];
      if (state.event.collegeWide) approvers.push(['P', 'Principal', 'Because it is for the whole college']);
      hostList.forEach(function (d) { approvers.push([d.charAt(0), 'HOD, ' + d, 'Host department']); });
      ((p.depts && p.depts.people) || []).filter(function (d) { return hostList.indexOf(d) === -1; }).forEach(function (d) {
        approvers.push([d.charAt(0), 'HOD, ' + d, 'Students, staff or classes in this event']);
      });
      approvers.forEach(function (a) {
        var ar = C.el('div', ''); ar.style.cssText = 'display:flex;align-items:center;gap:12px;padding:10px 0;border-bottom:1px solid rgba(27,94,32,0.1);';
        ar.appendChild(C.el('span', 'evx-av gray', a[0]));
        var at = C.el('div', ''); at.style.cssText = 'flex:1 1 0;min-width:0;';
        at.appendChild(C.el('div', '', a[1])).style.cssText = 'font-size:13px;font-weight:600;';
        at.appendChild(C.el('div', 'evx-small', a[2]));
        ar.appendChild(at);
        ar.appendChild(C.el('span', 'evx-badge amber', state.sent ? 'Waiting' : 'Next'));
        wd.appendChild(ar);
      });
      wd.appendChild(C.el('p', 'evx-small', 'Each HOD decides only for their own people. One slow department does not stop the others.'));
      side.appendChild(wd);

      var aft = C.el('section', 'evx-card pad');
      aft.appendChild(C.el('h2', 'evx-h2', 'After approval'));
      ['Everyone gets one notice, not one for each class', 'Small edits apply at once, bigger ones go back to the HOD', 'If you cancel, classes and substitutes go back to what they were'].forEach(function (txt) {
        var r = C.el('div', ''); r.style.cssText = 'font-size:13px;display:flex;align-items:flex-start;gap:10px;';
        r.appendChild(C.icon('checkSm')); r.appendChild(document.createTextNode(txt)); aft.appendChild(r);
      });
      side.appendChild(aft);

      split.appendChild(main);
      split.appendChild(side);
      body.appendChild(split);
    }

    function paint() {
      container.innerHTML = '';
      var root = C.el('div', 'evx');

      // Back link
      var back = C.el('button', 'evx-back'); back.type = 'button';
      back.appendChild(C.icon('back')); back.appendChild(document.createTextNode('Events'));
      back.addEventListener('click', function () { if (opts.onCancel) opts.onCancel(); });
      root.appendChild(back);

      // Page Header
      var hdr = C.el('div', 'evx-hdr');
      var hl = C.el('div', 'evx-hdr-l');
      var ico = C.el('span', 'evx-hdr-ico'); ico.appendChild(C.icon('cal')); hl.appendChild(ico);
      var htx = C.el('div', '');
      htx.appendChild(C.el('h1', 'evx-h1', (state.event.name && state.event.name.trim()) || 'New event'));
      htx.appendChild(C.el('p', 'evx-p', STEP_META[state.step].desc));
      hl.appendChild(htx); hdr.appendChild(hl); root.appendChild(hdr);

      // Horizontal 7-Step Bar (Exact Mockup)
      var nav = C.el('nav', 'evx-steps'); nav.setAttribute('aria-label', 'Steps');
      STEP_META.forEach(function (st, idx) {
        var done = idx < state.step;
        var act = idx === state.step;
        var sb = C.el('button', 'evx-step' + (act ? ' act' : '') + (done ? ' done' : '')); sb.type = 'button';
        if (act) sb.setAttribute('aria-current', 'step');
        var num = C.el('span', 'evx-step-num');
        if (done) num.appendChild(C.icon('checkSm')); else num.textContent = String(idx + 1);
        sb.appendChild(num); sb.appendChild(document.createTextNode(st.label));
        sb.addEventListener('click', async function () {
          if (state.dirty && state.event.name) { try { await saveDraft(true); } catch (_) { return; } }
          state.openCombo = null;
          state.step = idx;
          if (idx === 6) loadPreview(); else paint();
        });
        nav.appendChild(sb);
      });
      root.appendChild(nav);

      // Step Content
      if (state.step === 0) paintBasics(root);
      else if (state.step === 1) paintBlocks(root);
      else if (state.step === 2) paintGroups(root);
      else if (state.step === 3) paintGrid(root);
      else if (state.step === 4) paintClasses(root);
      else if (state.step === 5) paintForm(root);
      else paintPreview(root);

      // Bottom Footer Bar
      var foot = C.el('div', 'evx-footbar');
      var fLeft = state.step === 0
        ? C.el('button', 'evx-btn-ghost', 'Cancel')
        : C.el('button', 'evx-btn-out');
      fLeft.type = 'button';
      if (state.step > 0) { fLeft.appendChild(C.icon('back')); fLeft.appendChild(document.createTextNode('Back')); }
      fLeft.addEventListener('click', function () {
        if (state.step === 0) { if (opts.onCancel) opts.onCancel(); }
        else { state.step -= 1; paint(); }
      });

      var fRight = C.el('div', ''); fRight.style.cssText = 'display:flex;flex-wrap:wrap;align-items:center;gap:16px;';
      var sav = C.el('span', 'evx-saved'); sav.setAttribute('data-evx-saved', '1');
      sav.appendChild(C.icon('checkSm')); sav.appendChild(document.createTextNode(state.savedText));
      fRight.appendChild(sav);

      var nxt = C.el('button', 'evx-btn-pri'); nxt.type = 'button';
      if (state.step === 6) {
        nxt.appendChild(C.icon('send')); nxt.appendChild(document.createTextNode('Submit for approval'));
        nxt.addEventListener('click', async function () {
          try {
            await saveDraft(true);
            await C.evApi('/' + encodeURIComponent(state.event.trackId) + '/submit', { method: 'POST' });
            state.sent = true;
            C.toast('Event submitted for approval', 'success');
            paint();
          } catch (e) { C.toast(e.message, 'error'); }
        });
      } else {
        nxt.appendChild(document.createTextNode(STEP_META[state.step].next)); nxt.appendChild(C.icon('next'));
        nxt.addEventListener('click', async function () {
          if (state.event.name && state.dirty) { try { await saveDraft(true); } catch (_) { return; } }
          state.step += 1;
          if (state.step === 6) loadPreview(); else paint();
        });
      }
      fRight.appendChild(nxt);
      foot.appendChild(fLeft); foot.appendChild(fRight);
      root.appendChild(foot);

      container.appendChild(root);
    }

    ensureLists();
    ensureOptions();
    paint();
  }

  window.MusterEventsBuilder = { renderBuilder: renderBuilder };
})();
