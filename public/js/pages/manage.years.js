/* global fmtDate, isManageReadOnly, setManageSkeleton, clearManageBusy, skelTableRowsHtml, skelCurrentYearHtml, loadRegulations, regulationsData, yearsData, populateExamFilterAcYears */ // manage.page.js
// Manage > Years: where each batch stands, the semester dates (one row for each semester, saved one by one)
// and the academic years. A semester is never chosen here: the server fills it in from the batch.
(function () {
  'use strict';

  var $ = function (id) { return document.getElementById(id); };
  var ROMAN = ['', 'I', 'II', 'III', 'IV', 'V', 'VI', 'VII', 'VIII'];
  var STATUS = { planned: 'Planned', scheduled: 'Booked', active: 'Running', correcting: 'Open for correction', closed: 'Closed' };
  var COLS = 7;
  var body = document.getElementById('term-dates-tbody');
  var batches = null;

  function message(text, color) {
    body.innerHTML = '<tr><td colspan="' + COLS + '" style="text-align:center;color:' + color + ';padding:18px;">' + text + '</td></tr>';
  }

  function dateCell(row, field, label, open) {
    if (!open) return '<td>' + (row[field] ? fmtDate(row[field]) : '—') + '</td>';
    return '<td><input type="date" class="yr-input" data-field="' + field + '" value="' + escapeHtml(row[field]) + '" aria-label="' + escapeHtml(label) + '" style="width:150px;"></td>';
  }

  function rowHtml(batch, row, index) {
    var name = batch.batch + ', semester ' + ROMAN[row.semester];
    var open = !isManageReadOnly() && (!row.status || row.status === 'planned');
    var running = !row.trackId && row.semester === batch.current;
    return '<tr data-batch="' + escapeHtml(batch.batch) + '" data-semester="' + row.semester + '" data-id="' + escapeHtml(row.trackId || '') + '">' +
      '<td>' + (index ? '' : '<strong>' + escapeHtml(batch.batch) + '</strong>') + '</td>' +
      '<td>' + ROMAN[row.semester] + '</td>' +
      dateCell(row, 'startDate', 'Effective from, ' + name, open) +
      dateCell(row, 'plannedEnd', 'Last teaching day, ' + name, open) +
      '<td>' + (row.registers === null || row.status === 'planned' ? '—' : row.registers.toLocaleString('en-IN')) + '</td>' +
      '<td>' + escapeHtml(statusText(row, running)) + '</td>' +
      '<td style="text-align:right;"><div class="yr-tbl-actions">' + ((row.history || []).length ? historyButton(name) : '') + switchButton(batch, row) +
      (open ? '<button type="button" class="yr-pill-out" data-save aria-label="Save the dates of ' + escapeHtml(name) + '">Save</button>' : '') + '</div></td></tr>';
  }

  function isSudo() {
    try { return Boolean(((JSON.parse(sessionStorage.getItem('eams_access')) || {}).flags || {}).isSudo); } catch (_) { return false; }
  }
  function statusText(row, running) {
    if (row.switch && row.switch.status === 'blocked') return 'Blocked';
    if (row.status === 'scheduled' && row.switch && row.switch.closesAt) return 'Booked, ' + window.termClock(row.switch.closesAt);
    return STATUS[row.status] || (row.startDate ? 'Date from the academic year' : running ? 'Running, date missing' : 'No date');
  }
  /** Book the switch of the next semester, or change the dates of a booked or running one. */
  function switchButton(batch, row) {
    var name = escapeHtml(batch.batch + ', semester ' + ROMAN[row.semester]);
    if (isManageReadOnly()) return '';
    if (row.status === 'planned' && row.semester === batch.current + 1) return '<button type="button" class="yr-pill-out" data-book aria-label="Book the switch of ' + name + '">Book switch</button>';
    if ((row.status === 'scheduled' && row.switch) || (row.movable && isSudo())) return '<button type="button" class="yr-pill-out" data-change aria-label="Change the dates of ' + name + '">Change</button>';
    return '';
  }

  function historyButton(name) {
    return '<button type="button" class="yr-icon-btn" data-history title="History" aria-expanded="false" aria-label="History of ' + escapeHtml(name) + '"><re-icon icon="clock" size="15"></re-icon></button>';
  }

  /** Opens or closes the list of changes under a row: who, when, the old and the new value. */
  function toggleHistory(button, lines) {
    var tr = button.closest('tr');
    var open = tr.nextElementSibling && tr.nextElementSibling.classList.contains('yr-history');
    button.setAttribute('aria-expanded', String(!open));
    if (open) { tr.nextElementSibling.remove(); return; }
    tr.insertAdjacentHTML('afterend', '<tr class="yr-history"><td colspan="' + tr.cells.length + '"><ul>' + lines.map(function (l) {
      return '<li>' + [fmtDate(String(l.at).slice(0, 10)), l.by, l.what, l.from ? l.from + ' to ' + l.to : l.to, l.reason].filter(Boolean).map(escapeHtml).join(' · ') + '</li>';
    }).join('') + '</ul></td></tr>');
  }
  var shownDate = function (v) { return /^\d{4}-\d{2}-\d{2}$/.test(v || '') ? fmtDate(v) : v || ''; };

  /** The next semester of a batch, as one line. */
  function nextLine(batch) {
    if (batch.current >= 8) return 'Last semester. The batch goes to the archive after it.';
    var next = batch.rows.find(function (r) { return r.semester === batch.current + 1; });
    if (!next || !next.startDate) return 'Next: semester ' + (batch.current + 1) + ', no date yet';
    return 'Next: semester ' + next.semester + ' on ' + fmtDate(next.startDate) + ', ' + (next.status === 'scheduled' ? 'booked' : 'planned');
  }

  function renderBatches() {
    var box = $('current-year-display');
    clearManageBusy('current-year-display');
    box.innerHTML = !batches.length ? '<div style="text-align:center;color:var(--tdi);padding:24px 16px;font-size:13px;">No classes yet.</div>'
      : '<div class="yr-cur-grid">' + batches.map(function (b) {
        return '<div class="yr-batch-card" data-batch="' + escapeHtml(b.batch) + '"><div class="yr-batch-top"><div class="yr-batch-top-left"><span class="yr-level-pill">Year ' + ROMAN[Math.ceil(b.current / 2)] +
          '</span><span class="yr-batch-range">' + escapeHtml(b.batch) + '</span></div><span class="yr-batch-state"></span></div>' +
          '<div class="yr-batch-sem">Semester <strong>' + b.current + '</strong> of 8</div><div class="yr-seg-track" aria-hidden="true">' +
          Array.from({ length: 8 }, function (_, i) { return '<span class="yr-seg' + (i < b.current ? ' done' : '') + '"></span>'; }).join('') + '</div>' +
          '<div class="yr-batch-next">' + escapeHtml(b.mixed ? 'The classes of this batch are in different semesters.' : nextLine(b)) + '</div></div>';
      }).join('') + '</div>';
  }

  function render() {
    body.innerHTML = batches.map(function (batch) {
      return batch.rows.map(function (row, i) { return rowHtml(batch, row, i); }).join('');
    }).join('');
  }

  // The rights can arrive after the table: a person who may only look then loses the fields, a sudo admin gets a button
  window.addEventListener('eams:guard:ready', function () {
    if (isManageReadOnly()) { if (batches) render(); if (yearsData.length) renderYears(); return; }
    (batches || []).forEach(function (batch) {
      batch.rows.filter(function (row) { return row.movable; }).forEach(function (row) {
        var tr = body.querySelector('tr[data-id="' + row.trackId + '"]');
        if (tr && !tr.querySelector('[data-change]')) tr.querySelector('.yr-tbl-actions').insertAdjacentHTML('beforeend', switchButton(batch, row));
      });
    });
  });

  window.loadTermDates = function () {
    setManageSkeleton('term-dates-tbody', skelTableRowsHtml(COLS, 4));
    return apiCall('GET', '/terms/dates').then(function (res) {
      clearManageBusy('term-dates-tbody');
      batches = window.termBatches = res.data;
      renderBatches();
      window.loadSwitches();
      if (!res.data.length) return message('No classes yet. The semesters of a batch appear here with its first class.', 'var(--tdi)');
      render();
    }).catch(function (err) {
      console.error('Error loading semester dates:', err);
      clearManageBusy('term-dates-tbody');
      clearManageBusy('current-year-display');
      $('current-year-display').innerHTML = '<div style="text-align:center;color:#dc2626;padding:20px;font-size:12px;">Failed to load the batches.</div>';
      message('Failed to load the semester dates.', '#dc2626');
    });
  };

  body.addEventListener('click', function (event) {
    var clock = event.target.closest('[data-history]');
    if (clock) {
      var own = clock.closest('tr').dataset;
      var entry = batches.find(function (b) { return b.batch === own.batch; }).rows.find(function (r) { return r.trackId === own.id; });
      toggleHistory(clock, entry.history.slice().reverse().map(function (h) { return { at: h.at, by: h.by, what: h.change, from: shownDate(h.from), to: shownDate(h.to), reason: h.reason }; }));
      return;
    }
    var button = event.target.closest('[data-save], [data-book], [data-change]');
    if (!button) return;
    var tr = button.closest('tr');
    var batch = batches.find(function (b) { return b.batch === tr.dataset.batch; });
    var row = batch.rows.find(function (r) { return r.semester === Number(tr.dataset.semester); });
    if (button.hasAttribute('data-book')) { window.openSwitchForm(batch.batch); return; }
    if (button.hasAttribute('data-change')) { window.openDateChange(batch.batch, row); return; }
    var dates = { startDate: tr.querySelector('[data-field="startDate"]').value, plannedEnd: tr.querySelector('[data-field="plannedEnd"]').value };
    if (!dates.startDate) { dbToast('Enter the first day of the semester', 'warn'); return; }
    withBtn(button, { busy: 'Saving…', done: 'Saved' }, function () {
      return tr.dataset.id
        ? apiCall('PATCH', '/terms/' + encodeURIComponent(tr.dataset.id) + '/dates', dates)
        : apiCall('POST', '/terms', Object.assign({ batch: tr.dataset.batch, semester: Number(tr.dataset.semester) }, dates));
    }).then(function (res) {
      if (!res || !res.data) return;
      // Only this row changes: dates typed in other rows stay
      tr.dataset.id = res.data.trackId;
      tr.cells[5].textContent = STATUS[res.data.status];
      ['trackId', 'status', 'startDate', 'plannedEnd'].forEach(function (k) { row[k] = res.data[k]; });
      if (!tr.querySelector('[data-book]')) button.insertAdjacentHTML('beforebegin', switchButton(batch, row));
    }).catch(function (err) { dbToast('The dates were not saved', 'error', err); });
  });

  // ---- Academic years ----

  var yearRows = $('years-tbody');
  var form = $('year-modal-bg');
  var rows = $('ym-batch-rows');
  var saveBtn = $('ym-save-btn');

  window.loadYears = function () {
    setManageSkeleton('current-year-display', skelCurrentYearHtml());
    setManageSkeleton('years-tbody', skelTableRowsHtml(6, 4));
    loadRegulations();
    window.loadTermDates();
    return apiCall('GET', '/year').then(function (data) {
      window.yearsData = Array.isArray(data) ? data : [];
      populateExamFilterAcYears();
      renderYears();
    }).catch(function (err) {
      console.error('Error loading academic years:', err);
      clearManageBusy('years-tbody');
      yearRows.innerHTML = '<tr><td colspan="6" style="text-align:center;color:#dc2626;padding:24px;">Failed to load academic years.</td></tr>';
    });
  };

  function renderYears() {
    clearManageBusy('years-tbody');
    var current = yearsData.find(function (y) { return y.isCurrent; });
    $('current-year-name').textContent = current ? 'The running semester of every batch. The academic year is ' + current.academicYear + '.' : 'The running semester of every batch';
    if (!yearsData.length) {
      yearRows.innerHTML = '<tr><td colspan="6" style="text-align:center;color:var(--tdi);padding:24px;">No academic years yet. Use <strong>+ Add academic year</strong>.</td></tr>';
      return;
    }
    var edit = !isManageReadOnly();
    yearRows.innerHTML = yearsData.slice().sort(function (a, b) {
      return (a.hidden || 0) - (b.hidden || 0) || b.academicYear.localeCompare(a.academicYear);
    }).map(function (y) {
      var name = escapeHtml(y.academicYear);
      var status = y.isCurrent ? '<span class="yr-cur-badge">Current</span>' : y.hidden ? 'Hidden' : current && y.academicYear > current.academicYear ? 'Planned' : 'Past';
      return '<tr data-id="' + escapeHtml(y._id) + '"' + (y.hidden ? ' style="opacity:.6;"' : '') + '><td><strong>' + name + '</strong></td><td>' + y.batches.length + (y.batches.length === 1 ? ' batch' : ' batches') + '</td>' +
        '<td>' + (y.effectiveFrom ? fmtDate(y.effectiveFrom) : '—') + '</td><td>' + status + '</td><td>' + escapeHtml(y.createdBy || '—') + '</td><td style="text-align:right;"><div class="yr-tbl-actions">' +
        ((y.history || []).length ? historyButton(y.academicYear) : '') +
        (edit && !y.isCurrent ? '<button type="button" class="yr-icon-btn" data-hide title="' + (y.hidden ? 'Show' : 'Hide') + '" aria-label="' + (y.hidden ? 'Show ' : 'Hide ') + name + '"><re-icon icon="' + (y.hidden ? 'eye' : 'eye-off') + '" size="15"></re-icon></button>' : '') +
        (edit ? '<button type="button" class="yr-icon-btn" data-edit title="Edit academic year" aria-label="Edit ' + name + '"><re-icon icon="edit" size="15"></re-icon></button>' : '') + '</div></td></tr>';
    }).join('');
  }

  var FIELD = { effectiveFrom: 'effective date', isCurrent: 'current year', academicYear: 'name', semesterDates: 'semester dates' };
  yearRows.addEventListener('click', function (event) {
    var button = event.target.closest('button');
    if (!button) return;
    var year = yearsData.find(function (y) { return y._id === button.closest('tr').dataset.id; });
    if (button.hasAttribute('data-edit')) return window.openYearModal(year._id);
    if (button.hasAttribute('data-history')) {
      return toggleHistory(button, year.history.slice().reverse().map(function (h) {
        return { at: h.updatedAt, by: h.updatedBy, what: FIELD[h.field] || h.field.replace(/^batches\.TR-BATCH-(\d\d)(\d\d)\.current/, 'batch 20$1-20$2, '), from: shownDate(h.oldValue), to: shownDate(h.newValue) };
      }));
    }
    withBtn(button, { iconOnly: true }, function () { return apiCall('PUT', '/year/' + year._id, { hidden: !year.hidden }); })
      .then(window.loadYears).catch(function (err) { dbToast('The academic year was not changed', 'error', err); });
  });

  /** First and last calendar year of a range that is so many years long, or null. */
  function range(text, length) {
    var m = /^(\d{4})-(\d{4})$/.exec(text.trim());
    return m && Number(m[2]) - Number(m[1]) === length ? [Number(m[1]), Number(m[2])] : null;
  }

  function nextAcademicYear() {
    var starts = yearsData.map(function (y) { return parseInt(y.academicYear, 10) || 0; });
    var start = Math.max.apply(null, starts.concat(0)) + 1;
    if (start === 1) start = new Date().getFullYear();
    return start + '-' + (start + 1);
  }

  window.openYearModal = function (yearId) {
    var year = yearsData.find(function (y) { return y._id === yearId; });
    $('ym-title').textContent = year ? 'Edit academic year' : 'Add academic year';
    $('ym-sub').textContent = year ? 'Change its start date, batches and regulations' : 'A coming year with its start date and batches';
    $('ym-id').value = year ? year._id : '';
    $('ym-delete-btn').style.display = year && !year.isCurrent ? '' : 'none';
    $('ym-acad-year').value = year ? year.academicYear : nextAcademicYear();
    $('ym-effective').value = year ? year.effectiveFrom || '' : $('ym-acad-year').value.slice(0, 4) + '-07-01';
    $('ym-effective').disabled = Boolean(year && year.isCurrent);
    rows.innerHTML = '';
    if (year) year.batches.forEach(addBatchRow);
    else {
      // The batches of that year: those running now, and the new Year I
      var first = Number($('ym-acad-year').value.slice(0, 4));
      var known = (yearsData.find(function (y) { return y.isCurrent; }) || { batches: [] }).batches;
      [3, 2, 1, 0].forEach(function (back) {
        var name = (first - back) + '-' + (first - back + 4);
        var old = known.find(function (b) { return b.batch === name; });
        if (old || !back) addBatchRow(old || { batch: name });
      });
    }
    check();
    openModal('year-modal-bg');
  };

  function addBatchRow(b) {
    var codes = regulationsData.map(function (r) { return String(r.code); });
    if (b.regulation && codes.indexOf(b.regulation) < 0) codes.push(b.regulation);
    rows.insertAdjacentHTML('beforeend', '<div class="batch-row" data-track="' + escapeHtml(b.batchTrackId || '') + '" data-saved="' + escapeHtml(b.batch || '') + '"><div class="ym-batch-grid">' +
      '<label class="fg"><span class="ym-mini-lbl">Batch</span><input type="text" class="yr-input batch-name" placeholder="2026-2030" maxlength="9" value="' + escapeHtml(b.batch || '') + '"></label>' +
      '<label class="fg"><span class="ym-mini-lbl">Regulation</span><select class="yr-input batch-regulation"><option value="">Not chosen</option>' + codes.map(function (c) {
        return '<option value="' + escapeHtml(c) + '"' + (c === b.regulation ? ' selected' : '') + '>' + escapeHtml(c) + '</option>';
      }).join('') + '</select></label>' +
      '<button type="button" class="yr-icon-btn danger" data-remove title="Remove batch" aria-label="Remove batch ' + escapeHtml(b.batch || '') + '"><re-icon icon="trash2" size="15"></re-icon></button></div></div>');
  }

  function readForm() {
    return {
      academicYear: $('ym-acad-year').value.trim(),
      effectiveFrom: $('ym-effective').value,
      batches: Array.from(rows.querySelectorAll('.batch-row'), function (row) {
        var batch = row.querySelector('.batch-name').value.trim();
        var out = { batch: batch, regulation: row.querySelector('.batch-regulation').value };
        if (row.dataset.track && batch === row.dataset.saved) out.batchTrackId = row.dataset.track;
        return out;
      })
    };
  }

  /** What stops the form from being saved, or ''. */
  function check() {
    var f = readForm();
    var names = f.batches.map(function (b) { return b.batch; });
    var yearOk = range(f.academicYear, 1);
    $('ym-acad-check').className = 'field-check' + (f.academicYear && !yearOk ? ' bad' : '');
    $('ym-acad-check').textContent = f.academicYear && !yearOk ? 'Two years in a row, for example 2027-2028.' : '';
    $('ym-batch-count').textContent = names.length + (names.length === 1 ? ' batch' : ' batches');
    var why = !yearOk ? 'Enter the academic year, for example 2027-2028.'
      : !f.effectiveFrom && !$('ym-effective').disabled ? 'Enter the day the academic year starts.'
        : !names.length ? 'Add at least one batch.'
          : names.some(function (n) { return !range(n, 4); }) ? 'A batch is four years long, for example 2026-2030.'
            : new Set(names).size < names.length ? 'A batch is in the list twice.' : '';
    saveBtn.disabled = Boolean(why);
    saveBtn.title = why;
    return why;
  }

  form.addEventListener('input', check);
  $('ym-add-batch').addEventListener('click', function () { addBatchRow({}); check(); rows.lastElementChild.querySelector('input').focus(); });
  $('ym-quick-row').addEventListener('click', function (event) {
    var level = Number((event.target.closest('[data-level]') || { dataset: {} }).dataset.level);
    var year = range($('ym-acad-year').value, 1);
    if (!level) return;
    if (!year) { dbToast('Enter the academic year first', 'warn'); return; }
    var name = (year[0] - level + 1) + '-' + (year[0] - level + 5);
    if (readForm().batches.some(function (b) { return b.batch === name; })) { dbToast(name + ' is already in the list', 'warn'); return; }
    addBatchRow({ batch: name });
    check();
  });
  rows.addEventListener('click', function (event) {
    var button = event.target.closest('[data-remove]');
    if (button) { button.closest('.batch-row').remove(); check(); }
  });

  function done(result) {
    if (!result) return;
    closeModal('year-modal-bg');
    window.loadYears();
  }
  saveBtn.addEventListener('click', function () {
    var id = $('ym-id').value;
    var data = readForm();
    if (check()) return;
    if (!data.effectiveFrom) delete data.effectiveFrom;
    withBtn(saveBtn, { busy: 'Saving…', done: 'Saved' }, function () { return apiCall(id ? 'PUT' : 'POST', id ? '/year/' + id : '/year', data); })
      .then(done).catch(function (err) { dbToast('The academic year was not saved', 'error', err); });
  });
  $('ym-delete-btn').addEventListener('click', async function () {
    if (!await showConfirm('This also removes the batches set up for this year. It moves no class.', 'Delete academic year', null, null, { danger: true, confirmText: 'Delete year' })) return;
    withBtn($('ym-delete-btn'), { busy: 'Deleting…', done: 'Deleted' }, function () { return apiCall('DELETE', '/year/' + $('ym-id').value); })
      .then(done).catch(function (err) { dbToast('The academic year was not deleted', 'error', err); });
  });
}());
