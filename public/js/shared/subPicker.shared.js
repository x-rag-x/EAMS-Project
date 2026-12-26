/**
 * public/js/shared/subPicker.shared.js
 * The list of free teachers in every "Assign substitute" popup (Controller, Teacher, Timetable):
 * the best match stands first and is marked, and each teacher shows how many classes they already have that day.
 *
 *   MusterSubPicker.rows([{ id, name, detail, today, week, tags: [], warn: [] }], { best: true, label: 'Assign' })
 *
 * The button of a row carries data-sub="<id>"; the page decides what it does.
 */
(function (w) {
  'use strict';

  function esc(v) {
    return String(v == null ? '' : v).replace(/[&<>"']/g, function (c) { return '&#' + c.charCodeAt(0) + ';'; });
  }

  function initials(name) {
    var words = String(name || '').replace(/^(dr|mr|mrs|ms|prof)\.?\s+/i, '').trim().split(/\s+/);
    return ((words[0] || '?')[0] + (words.length > 1 ? words[words.length - 1][0] : '')).toUpperCase();
  }

  function loadText(n) {
    if (n == null || !isFinite(Number(n))) return '';
    n = Number(n);
    return n === 0 ? 'No classes that day' : n + (n === 1 ? ' class' : ' classes') + ' that day';
  }

  function rows(list, o) {
    o = o || {};
    return '<ul class="sub-list">' + (list || []).map(function (t, i) {
      var best = o.best !== false && i === 0;
      var chips = [loadText(t.today), t.week].filter(Boolean).map(function (x) { return '<span class="sub-load">' + esc(x) + '</span>'; })
        .concat((t.tags || []).map(function (x) { return '<span>' + esc(x) + '</span>'; }))
        .concat((t.warn || []).map(function (x) { return '<span class="is-warn">' + esc(x) + '</span>'; }));
      return '<li class="sub-row' + (best ? ' is-best' : '') + '">' +
        '<span class="sub-av" aria-hidden="true">' + esc(initials(t.name)) + '</span>' +
        '<div class="sub-who"><b>' + esc(t.name) + (best ? ' <em>Best match</em>' : '') + '</b>' +
          (t.detail ? '<small>' + esc(t.detail) + '</small>' : '') +
          (chips.length ? '<div class="sub-chips">' + chips.join('') + '</div>' : '') + '</div>' +
        '<button type="button" class="btn-pri sub-go" data-sub="' + esc(t.id) + '" aria-label="' + esc((o.label || 'Assign') + ' ' + t.name) + '">' + esc(o.label || 'Assign') + '</button></li>';
    }).join('') + '</ul>';
  }

  function note(text, kind) {
    return '<p class="sub-none' + (kind ? ' is-' + kind : '') + '">' + esc(text) + '</p>';
  }

  w.MusterSubPicker = { rows: rows, note: note };
})(typeof window !== 'undefined' ? window : this);
