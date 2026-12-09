/**
 * public/js/pages/timetableNotif.module.js
 * Topbar Notification Bell for Timetable Workspace (Phase 2 Task 9).
 * Renders purely with createElement/textContent (XSS-safe), polls every 30s only while visible,
 * degrades silently if modelNotifications returns 403, and uses zero Web Storage APIs.
 */
(function (root) {
  'use strict';

  var POLL_MS = 30000;
  var _pollTimer = null;
  var _initialized = false;
  var _disabled = false;
  var _isOpen = false;
  var _items = [];
  var _lastFetchedAt = 0;
  var _onDocClick = null;
  var _onDocKeyDown = null;
  var _onVisChange = null;
  var _onPageHide = null;

  function authToken() {
    try {
      if (typeof root.getToken === 'function') return root.getToken() || '';
    } catch (_) {}
    return '';
  }

  function safeInternalLink(raw) {
    if (!raw || typeof raw !== 'string') return '';
    var trimmed = raw.trim();
    if (trimmed.indexOf('//') === 0) return '';
    if (/^(?:javascript|data|vbscript):/i.test(trimmed)) return '';
    if (trimmed.charAt(0) === '/') return trimmed;
    if (typeof root.safeHref === 'function') {
      var checked = root.safeHref(trimmed);
      return checked && checked !== '#' ? checked : '';
    }
    return '';
  }

  function formatTimeLabel(val) {
    if (!val) return '';
    var d = new Date(val);
    if (isNaN(d.getTime())) return '';
    var diffMs = Date.now() - d.getTime();
    if (diffMs >= 0 && diffMs < 60000) return 'Just now';
    if (diffMs >= 0 && diffMs < 3600000) return Math.floor(diffMs / 60000) + 'm ago';
    if (diffMs >= 0 && diffMs < 86400000) return Math.floor(diffMs / 3600000) + 'h ago';
    try {
      return d.toLocaleDateString('en-IN', { day: 'numeric', month: 'short' });
    } catch (_) {
      return d.toISOString().slice(0, 10);
    }
  }

  async function requestJson(method, url, body) {
    if (typeof root.fetch !== 'function') return { status: 0, ok: false, data: null };
    var tok = authToken();
    var headers = { 'Accept': 'application/json' };
    if (tok) headers['Authorization'] = 'Bearer ' + tok;
    if (body !== undefined) headers['Content-Type'] = 'application/json';
    var res = await root.fetch(url, {
      method: method,
      headers: headers,
      body: body !== undefined ? JSON.stringify(body) : undefined
    });
    if (res.status === 401 || res.status === 403) {
      return { status: res.status, ok: false, data: null };
    }
    var data = null;
    try {
      data = await res.json();
    } catch (_) {
      data = null;
    }
    return { status: res.status, ok: res.ok, data: data };
  }

  function ensureWrap() {
    if (typeof document === 'undefined') return null;
    var existing = document.getElementById('tt-notif-wrap');
    if (existing) return existing;
    var host = document.querySelector('.topbar-right');
    if (!host) return null;

    var wrap = document.createElement('div');
    wrap.id = 'tt-notif-wrap';
    wrap.className = 'tt-notif-wrap';

    var btn = document.createElement('button');
    btn.type = 'button';
    btn.id = 'tt-notif-btn';
    btn.className = 'tt-notif-btn';
    btn.setAttribute('aria-label', 'Notifications');
    btn.setAttribute('aria-haspopup', 'true');
    btn.setAttribute('aria-expanded', 'false');
    btn.setAttribute('aria-controls', 'tt-notif-popover');
    btn.title = 'Notifications';

    var iconWrap = document.createElement('span');
    iconWrap.className = 'tt-notif-ico';
    iconWrap.innerHTML = '<re-icon icon="bell" size="18"></re-icon>';

    var badge = document.createElement('span');
    badge.id = 'tt-notif-badge';
    badge.className = 'tt-notif-badge';
    badge.style.display = 'none';
    badge.textContent = '0';

    btn.appendChild(iconWrap);
    btn.appendChild(badge);
    btn.addEventListener('click', function (e) {
      e.stopPropagation();
      togglePopover();
    });

    var pop = document.createElement('div');
    pop.id = 'tt-notif-popover';
    pop.className = 'tt-notif-popover';
    pop.setAttribute('role', 'region');
    pop.setAttribute('aria-label', 'Notifications');
    pop.hidden = true;

    wrap.appendChild(btn);
    wrap.appendChild(pop);
    host.appendChild(wrap);
    return wrap;
  }

  function hideWrap() {
    if (typeof document === 'undefined') return;
    var wrap = document.getElementById('tt-notif-wrap');
    if (wrap) wrap.style.display = 'none';
  }

  function renderBell() {
    if (_disabled || typeof document === 'undefined') return;
    var wrap = ensureWrap();
    if (!wrap) return;
    wrap.style.display = '';

    var unread = 0;
    for (var i = 0; i < _items.length; i++) {
      if (!_items[i] || !_items[i].read) unread++;
    }
    var btn = document.getElementById('tt-notif-btn');
    var badge = document.getElementById('tt-notif-badge');
    if (badge) {
      if (unread > 0) {
        badge.textContent = unread > 99 ? '99+' : String(unread);
        badge.style.display = 'inline-flex';
      } else {
        badge.textContent = '0';
        badge.style.display = 'none';
      }
    }
    if (btn) {
      btn.setAttribute('aria-label', unread > 0 ? ('Notifications (' + unread + ' unread)') : 'Notifications');
      btn.setAttribute('aria-expanded', _isOpen ? 'true' : 'false');
    }
    renderPopover();
  }

  function navigateFromNotification(link) {
    var safe = safeInternalLink(link);
    if (!safe) return;
    try {
      var parsed = new URL(safe, root.location ? root.location.origin : 'http://localhost');
      if (parsed.pathname === '/timetable/autogen' && root.TTAutogen && typeof root.switchTab === 'function') {
        var runId = parsed.searchParams.get('runId') || '';
        if (root.history && typeof root.history.pushState === 'function') {
          root.history.pushState({}, '', parsed.pathname + parsed.search);
        }
        setPopoverOpen(false);
        root.switchTab('autogen');
        if (runId && typeof root.TTAutogen.openRun === 'function') {
          root.TTAutogen.openRun(runId);
        }
        return;
      }
      if (root.location) {
        root.location.assign(parsed.pathname + parsed.search);
      }
    } catch (_) {
      if (root.location) root.location.assign(safe);
    }
  }

  function renderPopover() {
    if (typeof document === 'undefined') return;
    var pop = document.getElementById('tt-notif-popover');
    if (!pop) return;
    pop.hidden = !_isOpen;
    if (!_isOpen) return;

    while (pop.firstChild) pop.removeChild(pop.firstChild);

    var header = document.createElement('div');
    header.className = 'tt-notif-pop-hd';

    var title = document.createElement('strong');
    title.textContent = 'Notifications';
    header.appendChild(title);

    var unreadCount = _items.filter(function (it) { return it && !it.read; }).length;
    if (unreadCount > 0) {
      var markAllBtn = document.createElement('button');
      markAllBtn.type = 'button';
      markAllBtn.className = 'tt-notif-markall';
      markAllBtn.textContent = 'Mark all read';
      markAllBtn.addEventListener('click', function (e) {
        e.stopPropagation();
        markAllRead();
      });
      header.appendChild(markAllBtn);
    }
    pop.appendChild(header);

    var body = document.createElement('div');
    body.className = 'tt-notif-list';

    if (!_items.length) {
      var empty = document.createElement('div');
      empty.className = 'tt-notif-empty';
      empty.textContent = 'No recent notifications.';
      body.appendChild(empty);
      pop.appendChild(body);
      return;
    }

    var shown = _items.slice(0, 20);
    for (var i = 0; i < shown.length; i++) {
      (function (item) {
        if (!item) return;
        var row = document.createElement('button');
        row.type = 'button';
        row.className = 'tt-notif-item' + (item.read ? ' is-read' : ' is-unread');
        row.setAttribute('data-notif-id', String(item._id || ''));

        var icoBox = document.createElement('span');
        icoBox.className = 'tt-notif-item-ico' + (item.type === 'timetable-autogen' ? ' is-autogen' : '');
        var iconName = item.type === 'timetable-autogen'
          ? 'sparkles'
          : (item.priority === 'Urgent' ? 'alert-triangle' : 'bell');
        icoBox.innerHTML = '<re-icon icon="' + iconName + '" size="14"></re-icon>';

        var copy = document.createElement('div');
        copy.className = 'tt-notif-item-copy';

        var msgEl = document.createElement('div');
        msgEl.className = 'tt-notif-item-msg';
        msgEl.textContent = String(item.message || 'Notification');

        var metaEl = document.createElement('div');
        metaEl.className = 'tt-notif-item-meta';
        var timeTxt = formatTimeLabel(item.time || item.createdAt);
        var fromTxt = item.from ? String(item.from) : '';
        metaEl.textContent = fromTxt && timeTxt ? (fromTxt + ' · ' + timeTxt) : (timeTxt || fromTxt || 'System');

        copy.appendChild(msgEl);
        copy.appendChild(metaEl);

        if (safeInternalLink(item.link)) {
          var actionEl = document.createElement('div');
          actionEl.className = 'tt-notif-item-link';
          actionEl.textContent = item.type === 'timetable-autogen' ? 'Open AutoGen Options' : 'Open';
          copy.appendChild(actionEl);
        }

        row.appendChild(icoBox);
        row.appendChild(copy);

        if (!item.read) {
          var dot = document.createElement('span');
          dot.className = 'tt-notif-unread-dot';
          dot.setAttribute('aria-hidden', 'true');
          row.appendChild(dot);
        }

        row.addEventListener('click', function (e) {
          e.stopPropagation();
          onItemClick(item, row);
        });
        body.appendChild(row);
      })(shown[i]);
    }
    pop.appendChild(body);
  }

  async function onItemClick(item, btn) {
    if (!item) return;
    if (!item.read && item._id) {
      await markRead(item._id, btn);
    }
    if (item.link) {
      navigateFromNotification(item.link);
    }
  }

  function setPopoverOpen(next) {
    _isOpen = Boolean(next);
    renderBell();
    if (_isOpen && Date.now() - _lastFetchedAt > 10000) {
      refresh();
    }
  }

  function togglePopover() {
    setPopoverOpen(!_isOpen);
  }

  async function refresh() {
    if (_disabled) return false;
    var tok = authToken();
    if (!tok) return false;
    try {
      var res = await requestJson('GET', '/api/notifications');
      if (res.status === 401 || res.status === 403) {
        _disabled = true;
        stopPolling();
        hideWrap();
        return false;
      }
      if (!res.ok) return false;
      var list = Array.isArray(res.data) ? res.data : (Array.isArray(res.data && res.data.data) ? res.data.data : []);
      _items = list;
      _lastFetchedAt = Date.now();
      renderBell();
      return true;
    } catch (_) {
      return false;
    }
  }

  async function markRead(id, btn) {
    if (!id || _disabled) return false;
    var targetBtn = btn || (typeof document !== 'undefined' ? document.querySelector('[data-notif-id="' + String(id) + '"]') : null);
    var task = async function () {
      var res = await requestJson('PUT', '/api/notifications/' + encodeURIComponent(String(id)), { read: true });
      if (!res.ok) throw new Error('Mark read failed');
      return res;
    };
    try {
      if (typeof withBtn === 'function') {
        await withBtn(targetBtn, { busy: 'Opening…', done: 'Read' }, task);
      } else {
        await task();
      }
      for (var i = 0; i < _items.length; i++) {
        if (_items[i] && String(_items[i]._id) === String(id)) {
          _items[i].read = true;
        }
      }
      renderBell();
      return true;
    } catch (_) {
      if (typeof dbToast === 'function') dbToast('Something went wrong while marking the notification as read. Check your connection and try again.', 'error');
      return false;
    }
  }

  async function markAllRead() {
    if (_disabled) return false;
    for (var i = 0; i < _items.length; i++) {
      if (_items[i]) _items[i].read = true;
    }
    renderBell();
    try {
      var res = await requestJson('PUT', '/api/notifications/read-all');
      return res.ok;
    } catch (_) {
      return false;
    }
  }

  function startPolling() {
    stopPolling();
    if (_disabled) return;
    if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return;
    _pollTimer = setInterval(function () {
      if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return;
      refresh();
    }, POLL_MS);
  }

  function stopPolling() {
    if (_pollTimer) {
      clearInterval(_pollTimer);
      _pollTimer = null;
    }
  }

  function init() {
    if (_initialized || typeof document === 'undefined') return;
    _initialized = true;
    ensureWrap();

    _onDocClick = function (e) {
      if (!_isOpen) return;
      var wrap = document.getElementById('tt-notif-wrap');
      if (wrap && !wrap.contains(e.target)) {
        setPopoverOpen(false);
      }
    };
    _onDocKeyDown = function (e) {
      if (e.key === 'Escape' && _isOpen) {
        setPopoverOpen(false);
        var btn = document.getElementById('tt-notif-btn');
        if (btn) btn.focus();
      }
    };
    _onVisChange = function () {
      if (document.visibilityState === 'hidden') {
        stopPolling();
      } else if (!_disabled) {
        if (Date.now() - _lastFetchedAt >= POLL_MS) refresh();
        startPolling();
      }
    };
    _onPageHide = function () {
      stopPolling();
    };

    document.addEventListener('click', _onDocClick);
    document.addEventListener('keydown', _onDocKeyDown);
    document.addEventListener('visibilitychange', _onVisChange);
    if (typeof root.addEventListener === 'function') {
      root.addEventListener('pagehide', _onPageHide);
    }

    refresh();
    startPolling();
  }

  function destroy() {
    stopPolling();
    if (typeof document !== 'undefined') {
      if (_onDocClick) document.removeEventListener('click', _onDocClick);
      if (_onDocKeyDown) document.removeEventListener('keydown', _onDocKeyDown);
      if (_onVisChange) document.removeEventListener('visibilitychange', _onVisChange);
    }
    if (_onPageHide && typeof root.removeEventListener === 'function') {
      root.removeEventListener('pagehide', _onPageHide);
    }
    _initialized = false;
    _isOpen = false;
  }

  var api = {
    init: init,
    destroy: destroy,
    refresh: refresh,
    renderBell: renderBell,
    markRead: markRead,
    markAllRead: markAllRead,
    togglePopover: togglePopover,
    _setStateForTest: function (items, disabled) {
      if (Array.isArray(items)) _items = items;
      if (typeof disabled === 'boolean') _disabled = disabled;
    },
    _getStateForTest: function () {
      return { items: _items, disabled: _disabled, isOpen: _isOpen };
    }
  };

  if (typeof module === 'object' && module.exports) {
    module.exports = api;
  }
  root.TTNotif = api;

  if (typeof document !== 'undefined') {
    if (document.readyState === 'loading') {
      document.addEventListener('DOMContentLoaded', init);
    } else {
      init();
    }
  }
})(typeof globalThis !== 'undefined' ? globalThis : this);
