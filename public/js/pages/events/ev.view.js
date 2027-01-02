(function () {
  'use strict';
  var C = window.MusterEventsCore;
  var B = window.MusterEventsBuilder;

  function getEventsPageState() {
    var pub = window._pubSettings || {};
    var pages = pub.pages || {};
    if (window.Guard && typeof window.Guard.isPageHidden === 'function' && window.Guard.isPageHidden('pageEvents')) {
      return 'hidden';
    }
    var raw = String(pages.pageEvents || 'enabled').toLowerCase();
    if (raw === 'hidden' || raw === 'disabled') return raw;
    return 'enabled';
  }

  function renderPageLocked(container, state) {
    container.innerHTML = '';
    var root = C.el('div', 'evx');
    var card = C.el('section', 'evx-card pad');
    var box = C.el('div', state === 'hidden' ? 'evx-callout amber' : 'evx-callout blue');
    box.appendChild(C.icon(state === 'hidden' ? 'ban' : 'alert'));
    var tx = C.el('div', '');
    tx.appendChild(C.el('b', '', state === 'hidden' ? 'Events is hidden' : 'Events is temporarily disabled'));
    tx.appendChild(document.createElement('br'));
    tx.appendChild(document.createTextNode(
      state === 'hidden'
        ? 'An administrator has hidden the Events module.'
        : 'An administrator has paused Events for maintenance. Please try again later.'
    ));
    box.appendChild(tx);
    card.appendChild(box);
    root.appendChild(card);
    container.appendChild(root);
  }

  // ── TEACHER: Events Home, Event Page, Check-in ──
  async function mountTeacher(container) {
    if (!container) return;
    var pState = getEventsPageState();
    if (pState !== 'enabled') { renderPageLocked(container, pState); return; }
    var activeScope = 'mine';
    var searchQ = '';
    var allItems = [];

    async function loadList() {
      container.innerHTML = C.skel.list();
      try {
        var res = await C.evApi('/?scope=' + encodeURIComponent(activeScope));
        allItems = res.data || [];
        paintList();
      } catch (e) {
        container.innerHTML = '<div class="evx"><div class="evx-callout amber">' + C.esc(e.message) + '</div></div>';
      }
    }

    function paintList() {
      container.innerHTML = '';
      var root = C.el('div', 'evx');

      // Header
      var hdr = C.el('div', 'evx-hdr');
      var hl = C.el('div', 'evx-hdr-l');
      var hi = C.el('span', 'evx-hdr-ico'); hi.appendChild(C.icon('cal')); hl.appendChild(hi);
      var ht = C.el('div', '');
      ht.appendChild(C.el('h1', 'evx-h1', 'Events'));
      ht.appendChild(C.el('p', 'evx-p', 'OD, substitutes and cancelled classes, all from one event.'));
      hl.appendChild(ht); hdr.appendChild(hl);

      var hBtns = C.el('div', ''); hBtns.style.cssText = 'display:flex;flex-wrap:wrap;gap:10px;';
      var copyBtn = C.el('button', 'evx-btn-out'); copyBtn.type = 'button';
      copyBtn.appendChild(C.icon('copy')); copyBtn.appendChild(document.createTextNode('Copy an old event'));
      copyBtn.addEventListener('click', function () {
        if (!allItems.length) { C.toast('No event to copy yet', 'info'); return; }
        C.evApi('/' + encodeURIComponent(allItems[0].trackId) + '/copy', { method: 'POST', body: {} })
          .then(function (r) { C.toast('Copied as ' + r.data.trackId, 'success'); loadList(); })
          .catch(function (e) { C.toast(e.message, 'error'); });
      });
      var newBtn = C.el('button', 'evx-btn-pri'); newBtn.type = 'button';
      newBtn.appendChild(C.icon('plus')); newBtn.appendChild(document.createTextNode('New event'));
      newBtn.addEventListener('click', function () { B.renderBuilder(container, null, { onCancel: loadList, onDone: loadList }); });
      hBtns.appendChild(copyBtn); hBtns.appendChild(newBtn); hdr.appendChild(hBtns);
      root.appendChild(hdr);

      // 4 KPI Cards
      var drafts = allItems.filter(function (e) { return e.status === 'draft' || e.status === 'returned'; }).length;
      var waiting = allItems.filter(function (e) { return e.status === 'pending'; }).length;
      var approved = allItems.filter(function (e) { return e.status === 'approved'; }).length;
      var kpis = C.el('div', 'evx-kpis');
      [
        ['gray', 'doc', 'Drafts', drafts],
        ['amber', 'clock', 'Waiting for the HOD', waiting],
        ['green', 'check', 'Approved, coming up', approved],
        ['purple', 'users', 'Events listed', allItems.length]
      ].forEach(function (k) {
        var card = C.el('div', 'evx-kpi');
        var ic = C.el('span', 'evx-kpi-ico ' + k[0]); ic.appendChild(C.icon(k[1]));
        var tx = C.el('div', '');
        tx.appendChild(C.el('div', 'evx-kpi-lbl', k[2]));
        tx.appendChild(C.el('div', 'evx-kpi-val', String(k[3])));
        card.appendChild(ic); card.appendChild(tx); kpis.appendChild(card);
      });
      root.appendChild(kpis);

      // Main list + Right rail
      var split = C.el('div', 'evx-split');
      var listCard = C.el('section', 'evx-card clip'); listCard.style.cssText = 'flex:3 1 560px;min-width:0;';
      var bar = C.el('div', ''); bar.style.cssText = 'display:flex;align-items:center;flex-wrap:wrap;justify-content:space-between;gap:12px;padding:16px;border-bottom:1px solid rgba(27,94,32,0.1);';
      var seg = C.el('div', 'evx-seg');
      [['mine', 'My events'], ['dept', 'Department'], ['upcoming', 'Upcoming']].forEach(function (pair) {
        var tb = C.el('button', activeScope === pair[0] ? 'act' : '', pair[1]); tb.type = 'button';
        tb.setAttribute('aria-pressed', activeScope === pair[0] ? 'true' : 'false');
        tb.addEventListener('click', function () { activeScope = pair[0]; loadList(); });
        seg.appendChild(tb);
      });
      var srch = C.el('label', 'evx-search'); srch.style.flex = '0 1 280px'; srch.appendChild(C.icon('search'));
      var sIn = C.el('input'); sIn.placeholder = 'Search events'; sIn.value = searchQ;
      sIn.addEventListener('input', function () { searchQ = sIn.value; paintRows(); });
      srch.appendChild(sIn);
      bar.appendChild(seg); bar.appendChild(srch); listCard.appendChild(bar);

      var rowsBox = C.el('div', ''); listCard.appendChild(rowsBox);
      function paintRows() {
        rowsBox.innerHTML = '';
        var ql = searchQ.trim().toLowerCase();
        var filtered = allItems.filter(function (e) { return !ql || String(e.name || '').toLowerCase().indexOf(ql) !== -1; });
        if (!filtered.length) {
          rowsBox.appendChild(C.el('div', 'evx-muted', ql ? 'No event with that name here.' : 'No events here yet. Create your first event.')).style.cssText = 'text-align:center;padding:32px;';
          return;
        }
        filtered.forEach(function (ev) {
          var row = C.el('button', 'evx-row-link'); row.type = 'button';
          var tp = C.dateTileParts(ev.firstDate);
          var tile = C.el('div', 'evx-date-tile');
          tile.appendChild(C.el('div', 'm', tp.m));
          tile.appendChild(C.el('div', 'd', tp.d));
          tile.appendChild(C.el('div', 'w', tp.w));
          row.appendChild(tile);

          var mid = C.el('div', ''); mid.style.cssText = 'flex:1 1 0;min-width:0;';
          var topLine = C.el('div', ''); topLine.style.cssText = 'display:flex;align-items:center;flex-wrap:wrap;gap:8px;';
          topLine.appendChild(C.el('span', '', ev.name)).style.cssText = 'font-size:15px;font-weight:600;';
          var bdWrap = document.createElement('span'); bdWrap.innerHTML = C.badge(ev.status); topLine.appendChild(bdWrap);
          mid.appendChild(topLine);
          mid.appendChild(C.el('div', 'evx-muted', ev.trackId + (ev.venue ? ' · ' + ev.venue : '') + ' · ' + C.shortDateRange(ev)));
          var nextTxt = ev.status === 'draft' ? 'Continue editing to submit for approval' : (ev.status === 'pending' ? 'Waiting for HOD decision' : (ev.status === 'approved' ? 'Open to manage check-in and report' : 'View event details'));
          var nx = C.el('div', '', nextTxt); nx.style.cssText = 'font-size:13px;margin-top:4px;color:' + (ev.status === 'pending' ? '#7a3608' : '#1b5e20') + ';';
          mid.appendChild(nx);
          row.appendChild(mid);

          var chv = C.icon('next'); chv.style.color = '#1b5e20'; row.appendChild(chv);
          row.addEventListener('click', function () {
            if (ev.status === 'draft' || ev.status === 'returned') {
              C.evApi('/' + encodeURIComponent(ev.trackId)).then(function (r) {
                B.renderBuilder(container, r.data, { onCancel: loadList, onDone: loadList });
              }).catch(function (e) { C.toast(e.message, 'error'); });
            } else {
              openDetail(ev.trackId);
            }
          });
          rowsBox.appendChild(row);
        });
      }
      paintRows();
      split.appendChild(listCard);

      // Right Rail: Needs you + My event duty
      var aside = C.el('aside', 'evx-side');
      var needs = C.el('div', 'evx-card pad18');
      needs.appendChild(C.el('h2', 'evx-h2', 'Needs you'));
      if (drafts > 0) {
        var nr = C.el('div', ''); nr.style.cssText = 'display:flex;align-items:flex-start;gap:12px;';
        var ni = C.el('span', 'evx-notice-ico amber'); ni.appendChild(C.icon('alert'));
        var nt = C.el('div', '');
        nt.appendChild(C.el('div', '', drafts + ' draft' + (drafts === 1 ? ' is' : 's are') + ' not submitted')).style.cssText = 'font-size:13px;font-weight:600;';
        nt.appendChild(C.el('div', 'evx-small', 'Finish and send to your HOD before the event begins.'));
        nr.appendChild(ni); nr.appendChild(nt); needs.appendChild(nr);
      } else {
        needs.appendChild(C.el('div', 'evx-small', 'All clear. Nothing waiting on you right now.'));
      }
      aside.appendChild(needs);

      var duty = C.el('div', 'evx-card pad18');
      duty.appendChild(C.el('h2', 'evx-h2', 'My event duty'));
      duty.appendChild(C.el('p', 'evx-small', 'Event duty is not leave. Your leave balance stays the same.'));
      aside.appendChild(duty);

      split.appendChild(aside);
      root.appendChild(split);
      container.appendChild(root);
    }

    async function openDetail(trackId) {
      container.innerHTML = C.skel.detail();
      try {
        var ev = (await C.evApi('/' + encodeURIComponent(trackId))).data;
        paintDetail(ev);
      } catch (e) { C.toast(e.message, 'error'); loadList(); }
    }

    function paintDetail(ev) {
      var activeTab = 'overview';
      var askingCancel = false;
      var regData = null;
      var regDept = 'All';

      function renderDetail() {
        container.innerHTML = '';
        var root = C.el('div', 'evx');
        var back = C.el('button', 'evx-back'); back.type = 'button';
        back.appendChild(C.icon('back')); back.appendChild(document.createTextNode('Events'));
        back.addEventListener('click', loadList); root.appendChild(back);

        var hdr = C.el('div', 'evx-hdr');
        var hl = C.el('div', 'evx-hdr-l');
        var hi = C.el('span', 'evx-hdr-ico'); hi.appendChild(C.icon('cal')); hl.appendChild(hi);
        var ht = C.el('div', '');
        var titleRow = C.el('div', ''); titleRow.style.cssText = 'display:flex;align-items:center;flex-wrap:wrap;gap:8px;';
        titleRow.appendChild(C.el('h1', 'evx-h1', ev.name));
        var bd = document.createElement('span'); bd.innerHTML = C.badge(ev.status); titleRow.appendChild(bd);
        ht.appendChild(titleRow);
        ht.appendChild(C.el('p', 'evx-p', C.shortDateRange(ev) + (ev.venue ? ', ' + ev.venue : '') + ' · ' + ev.trackId));
        hl.appendChild(ht); hdr.appendChild(hl);

        var acts = C.el('div', ''); acts.style.cssText = 'display:flex;flex-wrap:wrap;gap:10px;';
        if (ev.status === 'approved' || ev.status === 'pending') {
          var cancelB = C.el('button', 'evx-btn-danger-out'); cancelB.type = 'button'; cancelB.style.height = '44px';
          cancelB.appendChild(C.icon('ban')); cancelB.appendChild(document.createTextNode('Cancel event'));
          cancelB.addEventListener('click', function () { askingCancel = !askingCancel; renderDetail(); });
          acts.appendChild(cancelB);
        }
        var copyB = C.el('button', 'evx-btn-out'); copyB.type = 'button';
        copyB.appendChild(C.icon('copy')); copyB.appendChild(document.createTextNode('Copy'));
        copyB.addEventListener('click', function () {
          C.evApi('/' + encodeURIComponent(ev.trackId) + '/copy', { method: 'POST', body: {} })
            .then(function (r) { C.toast('Copied as ' + r.data.trackId, 'success'); loadList(); })
            .catch(function (e) { C.toast(e.message, 'error'); });
        });
        acts.appendChild(copyB);

        var checkinBlocks = (ev.blocks || []).filter(function (blk) {
          return !(blk.classRule && blk.classRule.mode === 'cancel' && blk.classRule.all);
        });
        if (ev.status === 'approved' && checkinBlocks.length) {
          var firstBlk = checkinBlocks[0];
          var openCi = C.el('button', 'evx-btn-pri'); openCi.type = 'button';
          openCi.appendChild(C.icon('check')); openCi.appendChild(document.createTextNode('Open check-in'));
          openCi.addEventListener('click', function () { openCheckin(ev, firstBlk.key, (firstBlk.dates && firstBlk.dates[0]) || ''); });
          acts.appendChild(openCi);
        }
        hdr.appendChild(acts); root.appendChild(hdr);

        // Inline cancel confirmation banner (exact mockup)
        if (askingCancel) {
          var cb = C.el('div', 'evx-callout red');
          cb.appendChild(C.icon('alert'));
          var cTx = C.el('div', ''); cTx.style.cssText = 'font-size:13px;flex:1 1 360px;';
          var cTitle = C.el('b', '', 'Cancel ' + ev.name + '?'); cTitle.style.cssText = 'font-size:14px;color:#b42318;';
          cTx.appendChild(cTitle); cTx.appendChild(document.createElement('br'));
          cTx.appendChild(document.createTextNode('Future OD ends, substitutes are released and classes go back to the first teacher. Days that are over stay as they are.'));
          cb.appendChild(cTx);
          var keepB = C.el('button', 'evx-btn-out', 'Keep it'); keepB.type = 'button'; keepB.style.height = '40px';
          keepB.addEventListener('click', function () { askingCancel = false; renderDetail(); });
          var doCancelB = C.el('button', 'evx-btn-danger-sol', 'Cancel the event'); doCancelB.type = 'button';
          doCancelB.addEventListener('click', function () {
            C.evApi('/' + encodeURIComponent(ev.trackId) + '/cancel', { method: 'POST', body: { note: 'Cancelled by owner' } })
              .then(function () { C.toast('Event cancelled', 'success'); loadList(); })
              .catch(function (e) { C.toast(e.message, 'error'); });
          });
          cb.appendChild(keepB); cb.appendChild(doCancelB); root.appendChild(cb);
        }

        // Segmented tabs (Overview, Registrations, Substitutes)
        var seg = C.el('div', 'evx-seg'); seg.style.alignSelf = 'flex-start';
        [
          ['overview', 'Overview'],
          ['registrations', 'Registrations'],
          ['substitutes', 'Substitutes']
        ].forEach(function (pair) {
          var tb = C.el('button', activeTab === pair[0] ? 'act' : '', pair[1]); tb.type = 'button';
          tb.setAttribute('aria-pressed', activeTab === pair[0] ? 'true' : 'false');
          tb.addEventListener('click', function () {
            activeTab = pair[0];
            if (activeTab === 'registrations' && !regData) {
              C.evApi('/' + encodeURIComponent(ev.trackId) + '/registrations')
                .then(function (r) { regData = (r.data && r.data.registrations) || []; renderDetail(); })
                .catch(function (e) { regData = []; C.toast(e.message, 'error'); renderDetail(); });
            } else {
              renderDetail();
            }
          });
          seg.appendChild(tb);
        });
        root.appendChild(seg);

        if (activeTab === 'overview') {
          var split = C.el('div', 'evx-split');
          var main = C.el('div', 'evx-main');

          // Blocks card
          var bCard = C.el('section', 'evx-card'); bCard.style.padding = '18px 20px 8px';
          bCard.appendChild(C.el('h2', 'evx-h2', 'Blocks'));
          if (!(ev.blocks || []).length) {
            bCard.appendChild(C.el('p', 'evx-muted', 'No blocks defined yet.'));
          } else {
            (ev.blocks || []).forEach(function (blk) {
              var br = C.el('div', ''); br.style.cssText = 'display:flex;align-items:center;flex-wrap:wrap;gap:14px;padding:12px 0;border-bottom:1px solid rgba(27,94,32,0.1);';
              var dw = C.el('div', ''); dw.style.cssText = 'flex:none;width:120px;';
              var dStr = (blk.dates && blk.dates.length) ? (blk.dates.length === 1 ? blk.dates[0] : blk.dates[0] + ' +' + (blk.dates.length - 1)) : 'No dates';
              dw.appendChild(C.el('b', '', dStr)).style.fontSize = '13px';
              dw.appendChild(C.el('div', 'evx-small', blk.afterHours ? 'After hours' : (blk.coverage === 'fn' ? 'Morning (FN)' : (blk.coverage === 'an' ? 'Afternoon (AN)' : (blk.coverage === 'periods' ? 'Periods ' + (blk.periods || []).join(', ') : 'Full day')))));
              var mid = C.el('div', ''); mid.style.cssText = 'flex:1 1 200px;min-width:0;';
              mid.appendChild(C.el('b', '', blk.name)).style.fontSize = '14px';
              if (blk.venue) mid.appendChild(C.el('div', 'evx-muted', blk.venue));
              br.appendChild(dw); br.appendChild(mid);
              if (blk.afterHours) {
                br.appendChild(C.el('span', 'evx-badge gray', 'Recorded only'));
              } else if (blk.classRule && blk.classRule.mode === 'cancel') {
                br.appendChild(C.el('span', 'evx-badge amber', blk.classRule.all ? 'No classes' : 'Some classes off'));
              } else {
                br.appendChild(C.el('span', 'evx-badge green', 'Classes run'));
              }
              if (ev.status === 'approved' && !(blk.classRule && blk.classRule.mode === 'cancel' && blk.classRule.all)) {
                var ciBtn = C.el('button', 'evx-btn-soft sm', 'Check-in'); ciBtn.type = 'button';
                ciBtn.addEventListener('click', function () { openCheckin(ev, blk.key, (blk.dates && blk.dates[0]) || ''); });
                br.appendChild(ciBtn);
              }
              bCard.appendChild(br);
            });
          }
          main.appendChild(bCard);

          // Registration card
          if (ev.form && (ev.form.open || (ev.form.takenSeats || 0) > 0)) {
            var rCard = C.el('section', 'evx-card pad');
            var rTop = C.el('div', ''); rTop.style.cssText = 'display:flex;align-items:center;justify-content:space-between;flex-wrap:wrap;gap:8px;';
            rTop.appendChild(C.el('h2', 'evx-h2', 'Registration'));
            if (ev.form.closesAt) rTop.appendChild(C.el('span', 'evx-muted', 'Closes ' + String(ev.form.closesAt).slice(0, 10)));
            rCard.appendChild(rTop);
            var taken = ev.form.takenSeats || 0;
            var seats = ev.form.seats || 0;
            var rStats = C.el('div', ''); rStats.style.cssText = 'display:flex;align-items:center;justify-content:space-between;font-size:13px;';
            var lSt = C.el('span', '');
            lSt.appendChild(C.el('b', '', String(taken))).style.cssText = 'font-size:20px;font-weight:700;color:#1b5e20;';
            lSt.appendChild(document.createTextNode(seats > 0 ? (' of ' + seats + ' seats') : ' registered'));
            rStats.appendChild(lSt);
            if (seats > 0) rStats.appendChild(C.el('span', 'evx-muted', Math.max(0, seats - taken) + ' left'));
            rCard.appendChild(rStats);
            if (seats > 0) {
              var pg = C.el('div', 'evx-prog-lg');
              var pf = C.el('div', ''); pf.style.width = Math.min(100, Math.round((taken / seats) * 100)) + '%';
              pg.appendChild(pf); rCard.appendChild(pg);
            }
            main.appendChild(rCard);
          }

          split.appendChild(main);

          // Aside: Decisions + Helpers
          var aside = C.el('aside', 'evx-side');
          var dCard = C.el('section', 'evx-card'); dCard.style.padding = '18px 20px 8px';
          dCard.appendChild(C.el('h2', 'evx-h2', 'Decisions'));
          var decs = ev.decisions || [];
          if (!decs.length) {
            dCard.appendChild(C.el('p', 'evx-small', 'No approval decisions recorded yet.'));
          } else {
            decs.forEach(function (d) {
              var dr = C.el('div', ''); dr.style.cssText = 'display:flex;align-items:center;justify-content:space-between;gap:10px;padding:8px 0;border-bottom:1px solid rgba(27,94,32,0.1);font-size:13px;';
              dr.appendChild(C.el('span', '', d.scope === 'principal' ? 'Principal' : ('HOD, ' + (d.deptCode || ''))));
              var bdg = document.createElement('span'); bdg.innerHTML = C.badge(d.status || 'pending');
              dr.appendChild(bdg);
              dCard.appendChild(dr);
            });
          }
          aside.appendChild(dCard);

          var hCard = C.el('section', 'evx-card pad');
          hCard.appendChild(C.el('h2', 'evx-h2', 'Helpers'));
          if (!(ev.helpers || []).length) {
            hCard.appendChild(C.el('div', 'evx-small', 'No extra helpers added.'));
          } else {
            ev.helpers.forEach(function (h) {
              var hr = C.el('div', ''); hr.style.cssText = 'display:flex;align-items:center;gap:10px;';
              hr.appendChild(C.el('span', 'evx-av', C.initials(h.name || h.trackId)));
              var htx = C.el('div', ''); htx.style.cssText = 'font-size:13px;flex:1;min-width:0;';
              htx.appendChild(C.el('b', '', h.name || h.trackId));
              htx.appendChild(document.createElement('br'));
              htx.appendChild(C.el('span', 'evx-small', (h.can || []).join(', ') || h.kind));
              hr.appendChild(htx); hCard.appendChild(hr);
            });
          }
          aside.appendChild(hCard);
          split.appendChild(aside);
          root.appendChild(split);
        } else if (activeTab === 'registrations') {
          var regCard = C.el('section', 'evx-card clip');
          var rBar = C.el('div', ''); rBar.style.cssText = 'display:flex;align-items:center;flex-wrap:wrap;justify-content:space-between;gap:10px;padding:16px;border-bottom:1px solid rgba(27,94,32,0.1);';
          var dPills = C.el('div', ''); dPills.style.cssText = 'display:flex;flex-wrap:wrap;gap:8px;';
          var rows = regData || [];
          var deptOpts = ['All'];
          rows.forEach(function (r) { if (r.deptCode && deptOpts.indexOf(r.deptCode) === -1) deptOpts.push(r.deptCode); });
          deptOpts.forEach(function (dp) {
            var pb = C.el('button', 'evx-chip' + (regDept === dp ? ' on' : ''), dp); pb.type = 'button';
            pb.setAttribute('aria-pressed', regDept === dp ? 'true' : 'false');
            pb.addEventListener('click', function () { regDept = dp; renderDetail(); });
            dPills.appendChild(pb);
          });
          var csvBtn = C.el('button', 'evx-btn-out sm'); csvBtn.type = 'button';
          csvBtn.appendChild(C.icon('doc')); csvBtn.appendChild(document.createTextNode('Download as a spreadsheet'));
          csvBtn.addEventListener('click', async function () {
            try {
              var csvText = await C.evApi('/' + encodeURIComponent(ev.trackId) + '/registrations?format=csv');
              var blob = new Blob([String(csvText)], { type: 'text/csv;charset=utf-8;' });
              var url = URL.createObjectURL(blob);
              var a = document.createElement('a'); a.href = url; a.download = 'event-' + ev.trackId + '-registrations.csv';
              document.body.appendChild(a); a.click(); a.remove(); URL.revokeObjectURL(url);
            } catch (e) { C.toast(e.message, 'error'); }
          });
          rBar.appendChild(dPills); rBar.appendChild(csvBtn); regCard.appendChild(rBar);

          var fRows = rows.filter(function (r) { return regDept === 'All' || r.deptCode === regDept; });
          var tw = C.el('div', 'evx-tw');
          var tbl = C.el('table', 'evx-table'); tbl.style.minWidth = '720px';
          var thead = C.el('thead'); var htr = C.el('tr');
          ['Student', 'Class', 'Team', 'Status'].forEach(function (h) { htr.appendChild(C.el('th', '', h)); });
          thead.appendChild(htr); tbl.appendChild(thead);
          var tb = C.el('tbody');
          if (!fRows.length && regData === null) {
            for (var si = 0; si < 4; si++) {
              var sr = C.el('tr');
              ['ev-sk-row-lbl', 'ev-sk-badge', 'ev-sk-line short', 'ev-sk-badge'].forEach(function (cls) {
                var std = C.el('td', ''); std.appendChild(C.el('span', 'ev-sk ' + cls)); sr.appendChild(std);
              });
              tb.appendChild(sr);
            }
          } else if (!fRows.length) {
            var er = C.el('tr'); var ed = C.el('td', 'evx-muted', 'No registrations yet.');
            ed.colSpan = 4; ed.style.cssText = 'text-align:center;padding:24px;'; er.appendChild(ed); tb.appendChild(er);
          } else {
            fRows.forEach(function (r) {
              var tr = C.el('tr');
              tr.appendChild(C.el('th', '', r.studentName || r.studentTrackId));
              tr.appendChild(C.el('td', '', r.className || r.deptCode || '—'));
              tr.appendChild(C.el('td', '', r.teamName || '—'));
              var std = C.el('td', ''); var sbd = document.createElement('span'); sbd.innerHTML = C.badge(r.status || 'confirmed'); std.appendChild(sbd); tr.appendChild(std);
              tb.appendChild(tr);
            });
          }
          tbl.appendChild(tb); tw.appendChild(tbl); regCard.appendChild(tw);
          root.appendChild(regCard);
        } else {
          // Substitutes tab
          var sCard = C.el('section', 'evx-card clip');
          var stw = C.el('div', 'evx-tw');
          var stbl = C.el('table', 'evx-table'); stbl.style.minWidth = '720px';
          var sthead = C.el('thead'); var shtr = C.el('tr');
          ['When', 'Class', 'Teacher on duty', 'Substitute', 'Status'].forEach(function (h) { shtr.appendChild(C.el('th', '', h)); });
          sthead.appendChild(shtr); stbl.appendChild(sthead);
          var stb = C.el('tbody');
          var slots = ev.slots || [];
          if (!slots.length) {
            var ser = C.el('tr'); var sed = C.el('td', 'evx-muted', 'No substitute or cancelled class slots.');
            sed.colSpan = 5; sed.style.cssText = 'text-align:center;padding:24px;'; ser.appendChild(sed); stb.appendChild(ser);
          } else {
            slots.forEach(function (sl) {
              var tr = C.el('tr');
              tr.appendChild(C.el('th', '', (sl.date || '') + ', P' + ((sl.periods || []).join(', ') || '—')));
              tr.appendChild(C.el('td', '', (sl.classNames || []).join(', ') + (sl.subject ? ', ' + sl.subject : '')));
              tr.appendChild(C.el('td', '', (sl.teacher && sl.teacher.name) || '—'));
              var subTd = C.el('td', '');
              if (sl.action === 'cancel') subTd.textContent = 'Class off';
              else if (sl.substitute && sl.substitute.name) subTd.textContent = sl.substitute.name;
              else { var nb = C.el('span', '', 'Nobody yet'); nb.style.cssText = 'color:#b42318;font-weight:600;'; subTd.appendChild(nb); }
              tr.appendChild(subTd);
              var statTd = C.el('td', '');
              statTd.appendChild(C.el('span', 'evx-badge ' + (sl.substitute && sl.substitute.name ? 'green' : (sl.action === 'cancel' ? 'gray' : 'red')), sl.action === 'cancel' ? 'Cancelled' : (sl.substitute && sl.substitute.name ? 'Fixed' : 'With the HOD')));
              tr.appendChild(statTd);
              stb.appendChild(tr);
            });
          }
          stbl.appendChild(stb); stw.appendChild(stbl); sCard.appendChild(stw);
          root.appendChild(sCard);
        }

        container.appendChild(root);
      }

      renderDetail();
    }

    // ── EVENT CHECK-IN (Exact Mockup) ──
    async function openCheckin(ev, blockKey, date) {
      container.innerHTML = C.skel.checkin();
      try {
        var roster = (await C.evApi('/' + encodeURIComponent(ev.trackId) + '/checkin/roster?blockKey=' + encodeURIComponent(blockKey) + (date ? '&date=' + encodeURIComponent(date) : ''))).data;
        var qr = (await C.evApi('/' + encodeURIComponent(ev.trackId) + '/checkin/qr?blockKey=' + encodeURIComponent(blockKey) + (date ? '&date=' + encodeURIComponent(date) : ''))).data;
        paintCheckin(ev, roster, qr);
      } catch (e) { C.toast(e.message, 'error'); openDetail(ev.trackId); }
    }

    function paintCheckin(ev, roster, qr) {
      var qStr = '';
      var offline = false;
      var queued = [];

      function renderCi() {
        container.innerHTML = '';
        var root = C.el('div', 'evx');
        var back = C.el('button', 'evx-back'); back.type = 'button';
        back.appendChild(C.icon('back')); back.appendChild(document.createTextNode(ev.name));
        back.addEventListener('click', function () { openDetail(ev.trackId); }); root.appendChild(back);

        var hdr = C.el('div', 'evx-hdr');
        var hl = C.el('div', 'evx-hdr-l');
        var hi = C.el('span', 'evx-hdr-ico'); hi.appendChild(C.icon('check')); hl.appendChild(hi);
        var ht = C.el('div', '');
        ht.appendChild(C.el('h1', 'evx-h1', 'Check-in: ' + ev.name));
        ht.appendChild(C.el('p', 'evx-p', 'Tick students as they arrive. This confirms their OD.'));
        hl.appendChild(ht); hdr.appendChild(hl); root.appendChild(hdr);

        // Block selector tabs + Offline toggle pill
        var ctrlRow = C.el('div', ''); ctrlRow.style.cssText = 'display:flex;align-items:center;flex-wrap:wrap;justify-content:space-between;gap:12px;';
        var bSeg = C.el('div', 'evx-seg');
        (ev.blocks || []).forEach(function (blk) {
          if (blk.classRule && blk.classRule.mode === 'cancel' && blk.classRule.all) return;
          var isOn = blk.key === roster.blockKey;
          var bt = C.el('button', isOn ? 'act' : '', blk.name); bt.type = 'button';
          bt.setAttribute('aria-pressed', isOn ? 'true' : 'false');
          bt.addEventListener('click', function () { if (!isOn) openCheckin(ev, blk.key, (blk.dates && blk.dates[0]) || ''); });
          bSeg.appendChild(bt);
        });
        var netBtn = C.el('button', 'evx-net-pill' + (offline ? ' off' : '')); netBtn.type = 'button';
        netBtn.setAttribute('aria-pressed', offline ? 'true' : 'false');
        netBtn.appendChild(C.icon(offline ? 'wifiOff' : 'wifi'));
        netBtn.appendChild(document.createTextNode(offline ? ('Offline (' + queued.length + ' kept)') : 'Online'));
        netBtn.addEventListener('click', async function () {
          offline = !offline;
          if (!offline && queued.length) {
            var toFlush = queued.slice(); queued = [];
            for (var i = 0; i < toFlush.length; i++) {
              try {
                await C.evApi('/' + encodeURIComponent(ev.trackId) + '/checkin', { method: 'POST', body: toFlush[i] });
              } catch (_) { queued.push(toFlush[i]); }
            }
            if (!queued.length) C.toast('Synced offline ticks', 'success');
          }
          renderCi();
        });
        ctrlRow.appendChild(bSeg); ctrlRow.appendChild(netBtn); root.appendChild(ctrlRow);

        if (offline) {
          var offBan = C.el('div', 'evx-callout amber');
          offBan.appendChild(C.icon('wifiOff'));
          var oTx = C.el('div', '');
          oTx.appendChild(C.el('b', '', 'No network. ' + queued.length + ' tick(s) are kept on this computer. '));
          oTx.appendChild(document.createTextNode('Go on ticking. They are sent when the network is back.'));
          offBan.appendChild(oTx); root.appendChild(offBan);
        }

        var split = C.el('div', 'evx-split');
        var listCard = C.el('section', 'evx-card clip'); listCard.style.cssText = 'flex:3 1 560px;min-width:0;';
        var students = roster.students || [];
        var inCount = students.filter(function (s) { return s.state === 'in'; }).length;
        var top = C.el('div', ''); top.style.cssText = 'display:flex;align-items:center;flex-wrap:wrap;justify-content:space-between;gap:12px;padding:16px;border-bottom:1px solid rgba(27,94,32,0.1);';
        var cnt = C.el('div', '');
        var bNum = C.el('b', '', String(inCount)); bNum.style.cssText = 'font-size:22px;font-weight:700;color:#1b5e20;';
        cnt.appendChild(bNum); cnt.appendChild(C.el('span', 'evx-muted', ' of ' + students.length + ' are here'));
        var srch = C.el('label', 'evx-search'); srch.style.flex = '0 1 320px'; srch.appendChild(C.icon('search'));
        var sIn = C.el('input'); sIn.placeholder = 'Name or register number'; sIn.value = qStr;
        sIn.setAttribute('aria-label', 'Name or register number');
        sIn.addEventListener('input', function () { qStr = sIn.value; renderRows(); });
        srch.appendChild(sIn);
        top.appendChild(cnt); top.appendChild(srch); listCard.appendChild(top);

        var prog = C.el('div', 'evx-prog');
        var fill = C.el('div', ''); fill.style.width = (students.length ? Math.round((inCount / students.length) * 100) : 0) + '%';
        prog.appendChild(fill); listCard.appendChild(prog);

        var rowsBox = C.el('div', ''); listCard.appendChild(rowsBox);
        function renderRows() {
          rowsBox.innerHTML = '';
          var ql = qStr.trim().toLowerCase();
          var filtered = students.filter(function (s) {
            return !ql || String(s.name || '').toLowerCase().indexOf(ql) !== -1 || String(s.regNo || s.studentTrackId || '').toLowerCase().indexOf(ql) !== -1;
          });
          filtered.forEach(function (s) {
            var isHere = s.state === 'in';
            var row = C.el('div', isHere ? 'evx-row-here' : ''); row.style.cssText = 'display:flex;align-items:center;gap:12px;padding:10px 16px;border-bottom:1px solid rgba(27,94,32,0.1);';
            var reg = C.el('span', 'evx-mono', s.regNo || s.studentTrackId); reg.style.cssText = 'font-size:12px;color:#4b664b;flex:none;width:118px;';
            var tx = C.el('span', ''); tx.style.cssText = 'flex:1 1 0;min-width:0;';
            tx.appendChild(C.el('b', '', s.name)).style.fontSize = '14px';
            tx.appendChild(C.el('span', 'evx-muted', ' ' + (s.className || '')));
            var btn = C.el('button', isHere ? 'evx-btn-pri' : 'evx-btn-out', isHere ? 'Here' : 'Mark here'); btn.type = 'button'; btn.style.width = '112px';
            btn.setAttribute('aria-pressed', isHere ? 'true' : 'false');
            btn.addEventListener('click', async function () {
              var next = isHere ? 'absent' : 'in';
              var payload = { blockKey: roster.blockKey, date: roster.date, studentTrackId: s.studentTrackId, state: next, via: 'list' };
              if (offline) {
                s.state = next; queued.push(payload); renderCi(); return;
              }
              try {
                await C.evApi('/' + encodeURIComponent(ev.trackId) + '/checkin', { method: 'POST', body: payload });
                s.state = next; renderCi();
              } catch (e) { C.toast(e.message, 'error'); }
            });
            row.appendChild(reg); row.appendChild(tx); row.appendChild(btn); rowsBox.appendChild(row);
          });
          var foot = C.el('div', 'evx-muted', 'Showing ' + filtered.length + ' of ' + students.length);
          foot.style.cssText = 'text-align:center;padding:16px;';
          rowsBox.appendChild(foot);
        }
        renderRows();
        split.appendChild(listCard);

        var aside = C.el('aside', 'evx-side');
        var codeCard = C.el('section', 'evx-card pad'); codeCard.style.textAlign = 'center';
        codeCard.appendChild(C.el('span', 'evx-muted', 'Students type this code'));
        var fmtCode = String(qr.code || '------');
        if (fmtCode.length === 6) fmtCode = fmtCode.slice(0, 3) + ' ' + fmtCode.slice(3);
        codeCard.appendChild(C.el('b', 'evx-code-lg', fmtCode));
        var expTxt = qr.expiresAt ? ('Works until ' + new Date(qr.expiresAt).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })) : 'The QR token rotates every 15 seconds.';
        codeCard.appendChild(C.el('span', 'evx-small', expTxt));
        aside.appendChild(codeCard);

        var whatCard = C.el('section', 'evx-card pad18');
        whatCard.appendChild(C.el('h2', 'evx-h2', 'What a tick does'));
        ['Here: OD is confirmed and counts as present.', 'Not here: OD is removed after the grace window, and the class mark counts.'].forEach(function (t, i) {
          var wr = C.el('div', ''); wr.style.cssText = 'display:flex;align-items:flex-start;gap:10px;font-size:13px;';
          wr.appendChild(C.icon(i === 0 ? 'checkSm' : 'info'));
          wr.appendChild(document.createTextNode(t));
          whatCard.appendChild(wr);
        });
        aside.appendChild(whatCard);
        split.appendChild(aside);

        root.appendChild(split);
        container.appendChild(root);
      }

      renderCi();
    }

    loadList();
  }

  // ── MANAGE: Event Lists (Exact Mockup) ──
  async function mountManageLists(container) {
    if (!container) return;
    var pState = getEventsPageState();
    if (pState !== 'enabled') { renderPageLocked(container, pState); return; }
    var activeKind = 'type';
    var addText = '';
    var mergingItem = null;
    var editingId = null;
    var editText = '';
    var KINDS = [
      ['type', 'Type'], ['category', 'Category'], ['subCategory', 'Sub-category'],
      ['level', 'Level'], ['role', 'Group role']
    ];

    async function load() {
      container.innerHTML = C.skel.manage();
      try {
        var all = (await C.evApi('/lists?includeHidden=1')).data || [];
        paint(all);
      } catch (e) {
        container.innerHTML = '<div class="evx"><div class="evx-callout amber">' + C.esc(e.message) + '</div></div>';
      }
    }

    function paint(all) {
      container.innerHTML = '';
      var root = C.el('div', 'evx');
      var hdr = C.el('div', 'evx-hdr');
      var hl = C.el('div', 'evx-hdr-l');
      var hi = C.el('span', 'evx-hdr-ico'); hi.appendChild(C.icon('doc')); hl.appendChild(hi);
      var ht = C.el('div', '');
      ht.appendChild(C.el('h1', 'evx-h1', 'Event lists'));
      ht.appendChild(C.el('p', 'evx-p', 'The choices staff see when they make an event. Nothing here is fixed by Muster.'));
      hl.appendChild(ht); hdr.appendChild(hl); root.appendChild(hdr);

      var split = C.el('div', 'evx-split');
      var left = C.el('section', 'evx-card pad12'); left.style.cssText = 'flex:1 1 230px;min-width:0;';
      KINDS.forEach(function (pair) {
        var cnt = all.filter(function (x) { return x.kind === pair[0] && !x.mergedInto; }).length;
        var kb = C.el('button', 'evx-kind-btn' + (activeKind === pair[0] ? ' on' : '')); kb.type = 'button';
        kb.setAttribute('aria-pressed', activeKind === pair[0] ? 'true' : 'false');
        kb.appendChild(C.el('span', '', pair[1]));
        kb.appendChild(C.el('span', '', String(cnt)));
        kb.addEventListener('click', function () { activeKind = pair[0]; mergingItem = null; editingId = null; paint(all); });
        left.appendChild(kb);
      });
      split.appendChild(left);

      var right = C.el('section', 'evx-card clip'); right.style.cssText = 'flex:4 1 560px;min-width:0;';
      var addBar = C.el('div', ''); addBar.style.cssText = 'display:flex;align-items:center;flex-wrap:wrap;gap:10px;padding:16px;border-bottom:1px solid rgba(27,94,32,0.1);';
      var aIn = C.el('input', 'evx-input md'); aIn.style.cssText = 'flex:1 1 240px;width:auto;'; aIn.placeholder = 'Add to this list'; aIn.value = addText;
      aIn.addEventListener('input', function () { addText = aIn.value; });
      var aBtn = C.el('button', 'evx-btn-pri'); aBtn.type = 'button';
      aBtn.appendChild(C.icon('plus')); aBtn.appendChild(document.createTextNode('Add'));
      aBtn.addEventListener('click', async function () {
        if (!addText.trim()) return;
        try {
          await C.evApi('/lists', { method: 'POST', body: { kind: activeKind, name: addText.trim() } });
          addText = ''; C.toast('Added', 'success'); load();
        } catch (e) { C.toast(e.message, 'error'); }
      });
      addBar.appendChild(aIn); addBar.appendChild(aBtn); right.appendChild(addBar);

      var items = all.filter(function (x) { return x.kind === activeKind && !x.mergedInto; });
      var tw = C.el('div', 'evx-tw');
      var tbl = C.el('table', 'evx-table'); tbl.style.minWidth = '640px';
      var thead = C.el('thead'); var hr = C.el('tr');
      ['Name', 'Added by', 'Change'].forEach(function (h) { hr.appendChild(C.el('th', '', h)); });
      thead.appendChild(hr); tbl.appendChild(thead);

      var tbody = C.el('tbody');
      if (!items.length) {
        var er = C.el('tr'); var ed = C.el('td', 'evx-muted', 'Empty list. Staff can add items here or while creating an event.'); ed.colSpan = 3; ed.style.textAlign = 'center'; ed.style.padding = '28px'; er.appendChild(ed); tbody.appendChild(er);
      }
      items.forEach(function (it) {
        var tr = C.el('tr');
        var rth = C.el('th', '');
        if (editingId === it._id) {
          var eIn = C.el('input', 'evx-input sm'); eIn.value = editText;
          eIn.addEventListener('input', function () { editText = eIn.value; });
          rth.appendChild(eIn);
        } else {
          var nm = C.el('span', '', it.name); if (it.hidden) nm.style.color = '#6f846f';
          rth.appendChild(nm);
          if (it.hidden) { var hb = C.el('span', 'evx-badge', 'Hidden'); hb.style.marginLeft = '8px'; rth.appendChild(hb); }
        }
        tr.appendChild(rth);
        tr.appendChild(C.el('td', 'evx-muted', (it.createdBy && it.createdBy.name) || 'Staff'));
        var ctd = C.el('td', '');
        var acts = C.el('div', ''); acts.style.cssText = 'display:flex;align-items:center;flex-wrap:wrap;gap:6px;';
        var renB = C.el('button', 'evx-btn-soft sm', editingId === it._id ? 'Save' : 'Rename'); renB.type = 'button';
        renB.addEventListener('click', async function () {
          if (editingId === it._id) {
            try { await C.evApi('/lists/' + encodeURIComponent(it._id), { method: 'PUT', body: { name: editText.trim() } }); editingId = null; load(); }
            catch (e) { C.toast(e.message, 'error'); }
          } else { editingId = it._id; editText = it.name; paint(all); }
        });
        var mrgB = C.el('button', 'evx-btn-soft sm', 'Merge'); mrgB.type = 'button';
        mrgB.addEventListener('click', function () { mergingItem = it; paint(all); });
        var hidB = C.el('button', 'evx-btn-soft sm gray', it.hidden ? 'Show' : 'Hide'); hidB.type = 'button';
        hidB.addEventListener('click', async function () {
          try { await C.evApi('/lists/' + encodeURIComponent(it._id), { method: 'PUT', body: { hidden: !it.hidden } }); load(); }
          catch (e) { C.toast(e.message, 'error'); }
        });
        acts.appendChild(renB); acts.appendChild(mrgB); acts.appendChild(hidB); ctd.appendChild(acts); tr.appendChild(ctd);
        tbody.appendChild(tr);
      });
      tbl.appendChild(tbody); tw.appendChild(tbl); right.appendChild(tw);

      if (mergingItem) {
        var others = items.filter(function (x) { return x._id !== mergingItem._id; });
        var mBar = C.el('div', ''); mBar.style.cssText = 'display:flex;align-items:center;flex-wrap:wrap;gap:12px;padding:16px;border-top:1px solid rgba(27,94,32,0.1);background:#f3f8f3;';
        var mTx = C.el('div', ''); mTx.style.cssText = 'font-size:13px;flex:1 1 280px;';
        mTx.appendChild(C.el('b', '', 'Merge “' + mergingItem.name + '” into'));
        mTx.appendChild(document.createElement('br'));
        mTx.appendChild(C.el('span', 'evx-small', 'Old events move to the name you pick. Nothing is deleted.'));
        var sel = C.el('select', 'evx-select md'); sel.style.cssText = 'flex:0 1 200px;width:auto;';
        others.forEach(function (o) { var op = C.el('option', '', o.name); op.value = o._id; sel.appendChild(op); });
        var doM = C.el('button', 'evx-btn-pri', 'Merge'); doM.type = 'button';
        doM.addEventListener('click', async function () {
          if (!sel.value) return;
          try { await C.evApi('/lists/' + encodeURIComponent(mergingItem._id), { method: 'PUT', body: { mergeIntoId: sel.value } }); mergingItem = null; load(); }
          catch (e) { C.toast(e.message, 'error'); }
        });
        var noM = C.el('button', 'evx-btn-ghost', 'Not now'); noM.type = 'button';
        noM.addEventListener('click', function () { mergingItem = null; paint(all); });
        mBar.appendChild(mTx); mBar.appendChild(sel); mBar.appendChild(doM); mBar.appendChild(noM);
        right.appendChild(mBar);
      }

      split.appendChild(right);
      root.appendChild(split);
      container.appendChild(root);
    }

    load();
  }

  // ── STUDENT: Events & My Events and OD (Exact Mockup, Zero inline handlers) ──
  async function mountStudent(container) {
    if (!container) return;
    var pState = getEventsPageState();
    if (pState !== 'enabled') { renderPageLocked(container, pState); return; }
    container.innerHTML = C.skel.student();
    try {
      var res = await C.evApi('/?scope=student');
      var items = res.data || [];
      var active = items[0] || null;
      var view = 'open';
      var draftTeam = '';
      var draftAnswers = {};
      var draftInvite = '';

      function paint() {
        container.innerHTML = '';
        var root = C.el('div', 'evx');
        if (view === 'my') {
          var back = C.el('button', 'evx-back'); back.type = 'button';
          back.appendChild(C.icon('back')); back.appendChild(document.createTextNode('Events'));
          back.addEventListener('click', function () { view = 'open'; paint(); });
          root.appendChild(back);
        }

        var hdr = C.el('div', 'evx-hdr');
        var hl = C.el('div', 'evx-hdr-l');
        var hi = C.el('span', 'evx-hdr-ico'); hi.appendChild(C.icon('cal')); hl.appendChild(hi);
        var ht = C.el('div', '');
        ht.appendChild(C.el('h1', 'evx-h1', view === 'my' ? 'My events and OD' : 'Events'));
        ht.appendChild(C.el('p', 'evx-p', view === 'my' ? 'Every event you are in, and what it does to your attendance.' : 'Register here. Your details are filled in already.'));
        hl.appendChild(ht); hdr.appendChild(hl);

        if (view === 'open') {
          var sw = C.el('button', 'evx-btn-out', 'My events and OD'); sw.type = 'button';
          sw.addEventListener('click', function () { view = 'my'; paint(); });
          hdr.appendChild(sw);
        }
        root.appendChild(hdr);

        if (!items.length) {
          root.appendChild(C.el('div', 'evx-card pad evx-muted', 'No open or upcoming events right now.')).style.textAlign = 'center';
          container.appendChild(root); return;
        }

        if (view === 'my') {
          var mine = items.filter(function (e) { return e.isMember || (e.registration && e.registration.status !== 'cancelled'); });
          var confirmedCount = mine.filter(function (e) { return e.registration && e.registration.status === 'confirmed'; }).length;
          var waitingCount = mine.filter(function (e) { return e.registration && e.registration.status === 'waiting'; }).length;
          var blocksTotal = mine.reduce(function (n, e) { return n + ((e.blocks || []).length); }, 0);

          var kpis = C.el('div', 'evx-kpis');
          [
            ['green', 'check', 'Events joined', mine.length],
            ['purple', 'clock', 'Confirmed', confirmedCount],
            ['amber', 'alert', 'Waiting list', waitingCount],
            ['gray', 'cal', 'Blocks listed', blocksTotal]
          ].forEach(function (k) {
            var card = C.el('div', 'evx-kpi');
            var ic = C.el('span', 'evx-kpi-ico ' + k[0]); ic.appendChild(C.icon(k[1]));
            var tx = C.el('div', '');
            tx.appendChild(C.el('div', 'evx-kpi-lbl', k[2]));
            tx.appendChild(C.el('div', 'evx-kpi-val', String(k[3])));
            card.appendChild(ic); card.appendChild(tx); kpis.appendChild(card);
          });
          root.appendChild(kpis);

          if (!mine.length) {
            root.appendChild(C.el('div', 'evx-card pad evx-muted', 'You have not joined any events yet.')).style.textAlign = 'center';
          }
          mine.forEach(function (ev) {
            var card = C.el('section', 'evx-card clip');
            var ch = C.el('div', ''); ch.style.cssText = 'display:flex;align-items:center;flex-wrap:wrap;justify-content:space-between;gap:10px;padding:18px;border-bottom:1px solid rgba(27,94,32,0.1);';
            var ct = C.el('div', '');
            ct.appendChild(C.el('h2', 'evx-h2-lg', ev.name));
            var subLine = (ev.registration && ev.registration.teamName ? ('Team ' + ev.registration.teamName + '. ') : '') + C.shortDateRange(ev);
            ct.appendChild(C.el('div', 'evx-muted', subLine));
            var rActs = C.el('div', ''); rActs.style.cssText = 'display:flex;align-items:center;flex-wrap:wrap;gap:10px;';
            var bd = document.createElement('span'); bd.innerHTML = C.badge(ev.registration ? ev.registration.status : 'approved');
            rActs.appendChild(bd);
            if (ev.registration && ev.registration.status !== 'cancelled') {
              var giveUp = C.el('button', 'evx-btn-danger-out', 'Give up my seat'); giveUp.type = 'button';
              giveUp.addEventListener('click', async function () {
                try {
                  await C.evApi('/' + encodeURIComponent(ev.trackId) + '/register', { method: 'DELETE' });
                  ev.registration = null;
                  C.toast('Seat released', 'info');
                  paint();
                } catch (e) { C.toast(e.message, 'error'); }
              });
              rActs.appendChild(giveUp);
            }
            ch.appendChild(ct); ch.appendChild(rActs); card.appendChild(ch);

            if ((ev.blocks || []).length) {
              var tw = C.el('div', 'evx-tw');
              var tbl = C.el('table', 'evx-table'); tbl.style.minWidth = '640px';
              var thead = C.el('thead'); var htr = C.el('tr');
              ['Day', 'Block', 'Periods', 'OD'].forEach(function (h) { htr.appendChild(C.el('th', '', h)); });
              thead.appendChild(htr); tbl.appendChild(thead);
              var tb = C.el('tbody');
              ev.blocks.forEach(function (blk) {
                var tr = C.el('tr');
                tr.appendChild(C.el('th', '', (blk.dates && blk.dates[0]) || '—'));
                tr.appendChild(C.el('td', '', blk.name));
                tr.appendChild(C.el('td', '', blk.coverage === 'fn' ? 'FN' : (blk.coverage === 'an' ? 'AN' : (blk.coverage === 'periods' ? 'Selected' : 'Full day'))));
                var otd = C.el('td', '');
                otd.appendChild(C.el('span', 'evx-badge purple', 'Waits for check-in'));
                tr.appendChild(otd);
                tb.appendChild(tr);
              });
              tbl.appendChild(tb); tw.appendChild(tbl); card.appendChild(tw);
            }
            root.appendChild(card);
          });
          container.appendChild(root); return;
        }

        var split = C.el('div', 'evx-split');
        var list = C.el('section', ''); list.style.cssText = 'display:flex;flex-direction:column;gap:10px;flex:1 1 290px;min-width:0;';
        items.forEach(function (ev) {
          var on = active && active.trackId === ev.trackId;
          var btn = C.el('button', 'evx-pick-item row' + (on ? ' on' : '')); btn.type = 'button'; btn.style.justifyContent = 'flex-start'; btn.style.gap = '14px';
          var tp = C.dateTileParts(ev.firstDate);
          var tile = C.el('div', 'evx-date-tile'); tile.style.width = '54px';
          tile.appendChild(C.el('div', 'm', tp.m)); tile.appendChild(C.el('div', 'd', tp.d));
          var tx = C.el('div', ''); tx.style.cssText = 'flex:1;min-width:0;';
          tx.appendChild(C.el('b', '', ev.name)).style.fontSize = '14px';
          tx.appendChild(C.el('div', 'evx-small', ev.venue || C.shortDateRange(ev)));
          var seats = (ev.form && ev.form.seats) || 0;
          var left = seats > 0 ? Math.max(0, seats - ((ev.form && ev.form.takenSeats) || 0)) : null;
          var bdText = ev.registration ? ev.registration.status : (left === 0 ? 'Full, join the waiting list' : (left !== null ? left + ' seats left' : 'Open'));
          var bd = document.createElement('span'); bd.className = 'evx-badge ' + (ev.registration ? 'green' : (left === 0 ? 'gray' : (left !== null && left <= 10 ? 'amber' : 'green'))); bd.textContent = bdText;
          tx.appendChild(bd); btn.appendChild(tile); btn.appendChild(tx);
          btn.addEventListener('click', function () { active = ev; draftTeam = ''; draftAnswers = {}; draftInvite = ''; paint(); });
          list.appendChild(btn);
        });
        split.appendChild(list);

        if (active) {
          var panel = C.el('section', 'evx-card clip'); panel.style.cssText = 'flex:3 1 560px;min-width:0;';
          var seatsA = (active.form && active.form.seats) || 0;
          var leftA = seatsA > 0 ? Math.max(0, seatsA - ((active.form && active.form.takenSeats) || 0)) : null;
          var hero = C.el('div', 'evx-hero-green lg');
          var hLeft = C.el('div', '');
          hLeft.appendChild(C.el('h2', '', active.name)).style.cssText = 'margin:0;font-size:22px;font-weight:700;';
          hLeft.appendChild(C.el('div', '', C.shortDateRange(active) + (active.venue ? ', ' + active.venue : ''))).style.cssText = 'font-size:14px;color:#cfe6d0;';
          hero.appendChild(hLeft);
          if (leftA !== null) {
            var hRight = C.el('div', ''); hRight.style.textAlign = 'right';
            hRight.appendChild(C.el('b', '', String(leftA))).style.cssText = 'font-size:22px;font-weight:700;';
            hRight.appendChild(C.el('div', '', 'seats left' + (active.form && active.form.closesAt ? (', closes ' + String(active.form.closesAt).slice(0, 10)) : ''))).style.cssText = 'font-size:13px;color:#cfe6d0;';
            hero.appendChild(hRight);
          }
          panel.appendChild(hero);

          var body = C.el('div', ''); body.style.cssText = 'padding:24px;display:flex;flex-direction:column;gap:20px;';
          if (active.registration && active.registration.status !== 'cancelled') {
            var doneBox = C.el('div', ''); doneBox.style.cssText = 'padding:16px 0;display:flex;flex-direction:column;gap:14px;align-items:center;text-align:center;';
            var circ = C.el('span', 'evx-done-circle'); circ.appendChild(C.icon('check'));
            doneBox.appendChild(circ);
            doneBox.appendChild(C.el('h3', '', active.registration.status === 'waiting' ? 'You are on the waiting list' : 'You are registered')).style.cssText = 'margin:0;font-size:20px;font-weight:700;';
            doneBox.appendChild(C.el('p', 'evx-muted', 'Your OD waits for check-in. Scan the code at the venue when you arrive. If you do not come, the mark from your class counts.')).style.maxWidth = '460px';
            var unreg = C.el('button', 'evx-btn-danger-out', 'Give up my seat'); unreg.type = 'button';
            unreg.addEventListener('click', async function () {
              try {
                await C.evApi('/' + encodeURIComponent(active.trackId) + '/register', { method: 'DELETE' });
                active.registration = null;
                C.toast('Seat released', 'info');
                paint();
              } catch (e) { C.toast(e.message, 'error'); }
            });
            doneBox.appendChild(unreg);
            body.appendChild(doneBox);
          } else {
            if (active.description) body.appendChild(C.el('p', 'evx-muted', active.description));

            if (active.form && active.form.open) {
              var isTeam = (active.form.teamMax || 1) > 1;
              if (isTeam) {
                var tWrap = C.el('label', ''); tWrap.style.cssText = 'display:flex;flex-direction:column;gap:6px;';
                tWrap.appendChild(C.el('span', '', 'Team name')).style.cssText = 'font-size:13px;font-weight:600;';
                var tIn = C.el('input', 'evx-input'); tIn.value = draftTeam; tIn.placeholder = 'Enter team name';
                tIn.addEventListener('input', function () { draftTeam = tIn.value; });
                tWrap.appendChild(tIn);
                body.appendChild(tWrap);

                var mWrap = C.el('label', ''); mWrap.style.cssText = 'display:flex;flex-direction:column;gap:6px;';
                mWrap.appendChild(C.el('span', '', 'Invite teammates (register numbers, comma separated)')).style.cssText = 'font-size:13px;font-weight:600;';
                var mIn = C.el('input', 'evx-input evx-mono'); mIn.value = draftInvite; mIn.placeholder = 'e.g. 714023104022, 714023104023';
                mIn.addEventListener('input', function () { draftInvite = mIn.value; });
                mWrap.appendChild(mIn);
                body.appendChild(mWrap);
              }

              ((active.form && active.form.questions) || []).forEach(function (q, idx) {
                var qKey = q.key || ('q' + idx);
                var qw = C.el('div', ''); qw.style.cssText = 'display:flex;flex-direction:column;gap:6px;';
                var ql = C.el('span', '', q.label + (q.required ? ' *' : '')); ql.style.cssText = 'font-size:13px;font-weight:600;';
                qw.appendChild(ql);
                if (q.type === 'bool') {
                  var br = C.el('div', ''); br.style.cssText = 'display:flex;gap:8px;flex-wrap:wrap;';
                  ['Yes', 'No'].forEach(function (yn) {
                    var on = draftAnswers[qKey] === yn;
                    var yb = C.el('button', 'evx-chip' + (on ? ' on' : ''), yn); yb.type = 'button';
                    yb.setAttribute('aria-pressed', on ? 'true' : 'false');
                    yb.addEventListener('click', function () { draftAnswers[qKey] = yn; paint(); });
                    br.appendChild(yb);
                  });
                  qw.appendChild(br);
                } else if (q.type === 'single' && (q.options || []).length) {
                  var sel = C.el('select', 'evx-select');
                  var blank = C.el('option', '', 'Choose…'); blank.value = ''; sel.appendChild(blank);
                  q.options.forEach(function (opTxt) {
                    var op = C.el('option', '', opTxt); op.value = opTxt;
                    if (draftAnswers[qKey] === opTxt) op.selected = true;
                    sel.appendChild(op);
                  });
                  sel.addEventListener('change', function () { draftAnswers[qKey] = sel.value; });
                  qw.appendChild(sel);
                } else if (q.type === 'long') {
                  var ta = C.el('textarea', 'evx-textarea'); ta.rows = 3; ta.value = draftAnswers[qKey] || '';
                  ta.addEventListener('input', function () { draftAnswers[qKey] = ta.value; });
                  qw.appendChild(ta);
                } else {
                  var inp = C.el('input', 'evx-input'); inp.type = q.type === 'number' ? 'number' : 'text'; inp.value = draftAnswers[qKey] || '';
                  inp.addEventListener('input', function () { draftAnswers[qKey] = inp.value; });
                  qw.appendChild(inp);
                }
                body.appendChild(qw);
              });

              var foot = C.el('div', ''); foot.style.cssText = 'display:flex;align-items:center;flex-wrap:wrap;justify-content:space-between;gap:14px;border-top:1px solid rgba(27,94,32,0.1);padding-top:18px;';
              foot.appendChild(C.el('span', 'evx-muted', leftA === 0 ? 'Event is full. You will join the waiting list.' : 'Your details are filled in from your Muster profile.'));
              var regBtn = C.el('button', 'evx-btn-pri'); regBtn.type = 'button';
              regBtn.appendChild(C.icon('check')); regBtn.appendChild(document.createTextNode(leftA === 0 ? 'Join waiting list' : 'Register'));
              regBtn.addEventListener('click', async function () {
                try {
                  var qList = (active.form && active.form.questions) || [];
                  var answersArr = qList.map(function (q, idx) {
                    var k = q.key || ('q' + idx);
                    return { key: k, value: draftAnswers[k] !== undefined ? draftAnswers[k] : '' };
                  });
                  var payload = { answers: answersArr };
                  if (draftTeam.trim()) payload.teamName = draftTeam.trim();
                  if (draftInvite.trim()) {
                    payload.inviteRegNos = draftInvite.split(/[,\s]+/).map(function (x) { return x.trim(); }).filter(Boolean);
                  }
                  var out = await C.evApi('/' + encodeURIComponent(active.trackId) + '/register', { method: 'POST', body: payload });
                  active.registration = out.data.registration;
                  C.toast(out.message || 'Registered', 'success');
                  paint();
                } catch (e) { C.toast(e.message, 'error'); }
              });
              foot.appendChild(regBtn);
              body.appendChild(foot);
            }
          }
          panel.appendChild(body); split.appendChild(panel);
        }

        root.appendChild(split);
        container.appendChild(root);
      }
      paint();
    } catch (e) {
      container.innerHTML = '<div class="evx"><div class="evx-callout amber">' + C.esc(e.message) + '</div></div>';
    }
  }

  window.MusterEventsView = { mountTeacher: mountTeacher, mountManageLists: mountManageLists, mountStudent: mountStudent };
})();
