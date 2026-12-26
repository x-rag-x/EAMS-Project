/**
 * public/js/pages/admin.record.js
 * The parts that the department, class, subject and teacher popups share: the key facts come first, then the details,
 * then the lists. Everything a person can do stands in one "Actions" menu in the head (<details class="rec-menu">).
 *
 * A control carries data-rec="<action>" (and data-id); the page says what each action does:
 *   MusterRec.on('m-cls-detail', { edit: function () { switchClassTab('edit'); } })
 */
(function (w) {
  'use strict';

  var actions = {};
  function esc(v) {
    return String(v == null ? '' : v).replace(/[&<>"']/g, function (c) { return '&#' + c.charCodeAt(0) + ';'; });
  }
  function has(v) { return v != null && v !== '' && v !== '—' && v !== '-'; }

  // [{ n, label, id, act }] with act = the action that a press starts
  function facts(list) {
    return '<div class="rec-facts">' + list.map(function (f) {
      var inner = '<b' + (f.id ? ' id="' + f.id + '"' : '') + '>' + esc(has(f.n) ? f.n : '—') + '</b><span>' + esc(f.label) + '</span>';
      return f.act ? '<button type="button" data-rec="' + f.act + '">' + inner + '</button>' : '<div>' + inner + '</div>';
    }).join('') + '</div>';
  }

  // [{ label, value, id, sub, subId }]
  function pairs(list) {
    return '<dl class="rec-dl">' + list.map(function (p) {
      return '<div><dt>' + esc(p.label) + '</dt><dd><span' + (p.id ? ' id="' + p.id + '"' : '') + '>' + esc(has(p.value) ? p.value : 'Not set') + '</span>' +
        (p.sub || p.subId ? '<small' + (p.subId ? ' id="' + p.subId + '"' : '') + '>' + esc(p.sub || '') + '</small>' : '') + '</dd></div>';
    }).join('') + '</dl>';
  }

  // { title, rows: [{ title, code, sub, right, act, id }], all: action, max, empty, add: { act, label } }
  function part(o) {
    var rows = o.rows || [], max = o.max || 6;
    var body = rows.length
      ? '<ul class="rec-list">' + rows.slice(0, max).map(function (r) {
          var inner = '<div><b>' + esc(r.title) + (has(r.code) ? ' <code>' + esc(r.code) + '</code>' : '') + '</b>' + (r.sub ? '<small>' + esc(r.sub) + '</small>' : '') + '</div>' +
            (r.right ? '<span class="rec-right">' + esc(r.right) + '</span>' : '');
          return '<li>' + (r.act ? '<button type="button" data-rec="' + r.act + '" data-id="' + esc(r.id) + '">' + inner + '</button>' : inner) + '</li>';
        }).join('') + '</ul>'
      : none(o.empty, o.add);
    return '<section class="rec-part"><header><h4>' + esc(o.title) + '</h4>' +
      (o.all && rows.length ? '<button type="button" class="rec-all" data-rec="' + o.all + '">' + (rows.length > max ? 'See all ' + rows.length : 'Open the list') + '</button>' : '') +
      '</header>' + body + '</section>';
  }

  // The empty state of a list: none('No classes yet.', { act: 'add-class', label: 'Add a class' })
  function none(text, add) {
    return '<div class="rec-none"><p>' + esc(text) + '</p>' + (add ? '<button type="button" class="btn-out btn-sm" data-rec="' + add.act + '">' + esc(add.label) + '</button>' : '') + '</div>';
  }

  // table(['Class', 'Students', ''], rows): a cell is a text, or { t, code, sub, act, id, label, del }.
  // With label it is a button ("Open"), with del it is the red remove button and del says what it removes.
  function table(heads, rows) {
    return '<table><thead><tr>' + heads.map(function (h) { return h ? '<th scope="col">' + esc(h) + '</th>' : '<th scope="col" aria-label="Actions"></th>'; }).join('') + '</tr></thead><tbody>' +
      rows.map(function (cells) {
        return '<tr>' + cells.map(function (x) {
          if (x === null || typeof x !== 'object') return '<td>' + esc(has(x) ? x : '—') + '</td>';
          if (x.del) return '<td class="rec-end"><button type="button" class="rec-del" data-rec="' + x.act + '" data-id="' + esc(x.id) + '" title="' + esc(x.del) + '" aria-label="' + esc(x.del) + '"><re-icon icon="trash2" size="15"></re-icon></button></td>';
          if (x.label) return '<td class="rec-end"><button type="button" class="btn-out btn-sm" data-rec="' + x.act + '" data-id="' + esc(x.id) + '">' + esc(x.label) + '</button></td>';
          return '<td><b>' + esc(x.t) + '</b>' + (has(x.code) || x.sub ? '<small>' + (has(x.code) ? '<code>' + esc(x.code) + '</code> ' : '') + esc(x.sub || '') + '</small>' : '') + '</td>';
        }).join('') + '</tr>';
      }).join('') + '</tbody></table>';
  }

  // The foot belongs to the tab: <div class="rec-foot" data-foot="edit"> shows with the tab "edit" only
  function tab(popId, name) {
    var pop = document.getElementById(popId);
    if (!pop) return;
    var foot = pop.querySelector('.rec-ft'), any = false;
    if (foot) {
      foot.querySelectorAll('[data-foot]').forEach(function (g) { g.hidden = g.dataset.foot !== name; any = any || !g.hidden; });
      foot.hidden = !any;
    }
    var bar = pop.querySelector('.pop-tabs');
    bar.querySelectorAll(':scope > button').forEach(function (b) {
      var on = b.classList.contains('act');
      b.setAttribute('aria-pressed', String(on));
      if (on) bar.scrollLeft = b.offsetLeft - bar.offsetLeft - (bar.clientWidth - b.offsetWidth) / 2; // on a phone the tabs scroll sideways
    });
    var mid = pop.querySelector('.mp-bd');
    if (mid) mid.scrollTop = 0;
  }

  function closeMenus(but) {
    document.querySelectorAll('details.rec-menu[open]').forEach(function (d) { if (d !== but) d.open = false; });
  }

  document.addEventListener('click', function (e) {
    var menu = e.target.closest && e.target.closest('details.rec-menu');
    closeMenus(menu);
    var b = e.target.closest && e.target.closest('[data-rec]');
    if (!b) return;
    var pop = b.closest('.modal-bg'), set = pop && actions[pop.id], run = set && set[b.dataset.rec];
    if (menu) {                              // the entry goes out of sight, so the menu button gets the focus back
      menu.open = false;
      menu.querySelector('summary').focus();
    }
    if (run) run(b.dataset.id, b);
  });

  // Escape closes the menu first, and the popup with the next press. Up and down move in the menu.
  document.addEventListener('keydown', function (e) {
    var menu = e.target.closest && e.target.closest('details.rec-menu[open]');
    if (!menu) return;
    if (e.key === 'Escape') {
      e.stopPropagation();
      e.preventDefault();
      menu.open = false;
      menu.querySelector('summary').focus();
    } else if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      var items = Array.from(menu.querySelectorAll('.rec-items button')).filter(function (x) { return x.offsetParent; });
      var at = items.indexOf(document.activeElement) + (e.key === 'ArrowDown' ? 1 : -1);
      if (items.length) items[(at + items.length) % items.length].focus();
    }
  }, true);

  w.MusterRec = {
    facts: facts, pairs: pairs, part: part, none: none, table: table, tab: tab,
    on: function (popId, set) { actions[popId] = Object.assign(actions[popId] || {}, set); }
  };
})(window);
