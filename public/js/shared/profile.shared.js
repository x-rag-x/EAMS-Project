/**
 * public/js/shared/profile.shared.js
 * The one "My Profile" view for staff: used by teacher.html, admin.html and controller.html.
 * (Moved here from the teacher page.) Usage: MusterProfile.show('profile-content', { editName: true })
 *
 * After a change it dispatches 'muster:profile-updated' with { name? , preferences? } so the host page can
 * update its own state. The markup below is static; every value from the server goes in with textContent.
 */
(function () {
  'use strict';

  var PERIODS = [1, 2, 3, 4, 5, 6, 7, 8, 9];
  var DAYS = [['Mon', 'Monday'], ['Tue', 'Tuesday'], ['Wed', 'Wednesday'], ['Thu', 'Thursday'], ['Fri', 'Friday'], ['Sat', 'Saturday']];

  var field = function (label, name) {
    return '<div class="field-group"><div class="field-label">' + label + '</div><div class="field-val" data-pf="' + name + '">—</div></div>';
  };
  var section = function (icon, title, body, extra) {
    return '<div class="prof-section"' + (extra || '') + '><div class="prof-section-hd"><div class="prof-section-title"><re-icon icon="' + icon + '"></re-icon> ' + title + '</div></div><div class="prof-section-body">' + body + '</div></div>';
  };

  var TEMPLATE =
    '<div class="prof-hero"><div class="prof-hero-av" data-pf="avatar">—</div><div class="prof-hero-info">' +
      '<div class="prof-hero-name" data-pf="name">—</div><div class="prof-hero-reg" data-pf="designation">—</div>' +
      '<div class="prof-hero-tags"><span class="prof-hero-tag" data-pf="roleTag">Teacher</span></div>' +
    '</div></div>' +
    '<div class="prof-error" role="alert" data-pf="loadError" hidden></div>' +
    section('personalcard', 'Identity Information',
      '<div class="fields-grid">' + field('Employee ID', 'employeeNo') + field('Username', 'username') + field('Email', 'email') + '</div>' +
      '<div class="prof-name-edit" data-pf="nameEdit" hidden><label class="fl" for="mp-name">Display Name</label><div class="prof-row">' +
        '<input type="text" class="fc2" id="mp-name" placeholder="Your name" autocomplete="name">' +
        '<button type="button" class="btn-form-pri" data-act="saveName">Save</button></div></div>') +
    section('graduation-cap', 'Roles &amp; Academic Details',
      '<div class="fields-grid">' + field('Department', 'department') + field('Assigned Classes', 'classes') + field('HOD', 'hod') +
      field('Class Advisor', 'advisor') + field('Timetable Coordinator', 'ttc') + field('Admin Rights', 'admin') + '</div>') +
    section('settings', 'Preferences &amp; Defaults',
      '<label class="fl" for="mp-status">Default Attendance Status on Take Attendance</label>' +
      '<select class="fc2 prof-narrow" id="mp-status"><option value="Present">Present (Default All Present)</option><option value="Absent">Absent (Default All Absent)</option><option value="Unmarked">Neutral / Unmarked (Explicit Click)</option></select>' +
      '<span class="prof-hint">Configure your preferred default starting status when opening a class attendance roster.</span>' +
      '<label class="prof-check"><input type="checkbox" id="mp-autoprompt"><span>Enable Automatic Attendance Prompts when class starts</span></label>' +
      '<span class="prof-hint">Displays an on-screen prompt when your scheduled period begins to take attendance quickly.</span>' +
      '<label class="fl" for="mp-lead">Prompt Lead Time</label>' +
      '<select class="fc2 prof-narrow" id="mp-lead"><option value="0">At class start (0 min)</option><option value="5">5 minutes before class</option><option value="10">10 minutes before class</option></select>' +
      '<span class="prof-hint">How early to notify you before the period commences.</span>' +
      '<div class="prof-actions"><button type="button" class="btn-form-pri" data-act="savePrefs"><re-icon icon="save" size="14"></re-icon> Save Preferences</button></div>',
      ' data-pf-faculty') +
    section('book-open', 'Academic Specializations &amp; Strong Subjects',
      '<p class="prof-note">Select subjects from the catalog where you possess primary subject matter expertise. The timetable engine factors this into quality allocation scoring.</p>' +
      '<div class="prof-chips" data-pf="strong"></div>' +
      '<div class="prof-row"><select class="fc2 prof-narrow" id="mp-subject" aria-label="Subject to add"></select>' +
      '<button type="button" class="btn-out" data-act="addSubject"><re-icon icon="plus" size="13"></re-icon> Add Subject</button>' +
      '<button type="button" class="btn-form-pri" data-act="saveSubjects"><re-icon icon="save" size="13"></re-icon> Save Strong Subjects</button></div>',
      ' data-pf-faculty') +
    section('calendar-x', 'Unavailable Scheduling Slots',
      '<p class="prof-note">Specify days and periods when you are unavailable due to research or institutional duties. Slots require HOD approval before being enforced.</p>' +
      '<div class="prof-slots" data-pf="slots"></div>' +
      '<div class="prof-row prof-slot-form"><select class="fc2" id="mp-day" aria-label="Day">' + DAYS.map(function (d) { return '<option value="' + d[0] + '">' + d[1] + '</option>'; }).join('') + '</select>' +
      '<select class="fc2" id="mp-period" aria-label="Period">' + PERIODS.map(function (p) { return '<option value="' + p + '">Period ' + p + '</option>'; }).join('') + '</select>' +
      '<input type="text" class="fc2 prof-grow" id="mp-reason" placeholder="Reason (e.g. Research Lab)" aria-label="Reason">' +
      '<button type="button" class="btn-form-pri" data-act="addSlot"><re-icon icon="plus" size="13"></re-icon> Request Slot</button></div>',
      ' data-pf-faculty') +
    section('shield-lock', 'Change Password',
      '<div class="prof-error" role="alert" data-pf="pwError" hidden></div>' +
      '<form autocomplete="off" data-pf="pwForm" novalidate>' +
      '<input type="text" name="username" autocomplete="username" hidden tabindex="-1" aria-hidden="true">' +
      '<div class="chpw-grid">' +
      '<div class="field-group"><label class="fl" for="mp-pw-cur">Current Password</label><input type="password" class="fc2" id="mp-pw-cur" autocomplete="current-password" placeholder="Current password"></div>' +
      '<div class="field-group"><label class="fl" for="mp-pw-new">New Password</label><input type="password" class="fc2" id="mp-pw-new" autocomplete="new-password" placeholder="Min 6 characters"></div>' +
      '<div class="field-group"><label class="fl" for="mp-pw-conf">Confirm New Password</label><input type="password" class="fc2" id="mp-pw-conf" autocomplete="new-password" placeholder="Re-enter new password"></div>' +
      '</div><div class="prof-actions"><button type="submit" class="btn-form-pri">Update Password</button></div></form>');

  var state = { root: null, options: {}, strong: [], slots: [], catalog: [], ready: false };

  function $(name) { return state.root.querySelector('[data-pf="' + name + '"]'); }
  function byId(id) { return state.root.querySelector('#' + id); }
  function text(name, value) { $(name).textContent = value || '—'; }

  function toast(message, type) {
    if (typeof showToast === 'function') showToast(message, type);
  }

  /** Resolves with the JSON body; rejects with the server's message. Same 401 handling as the pages. */
  function request(method, url, body) {
    var options = { method: method, headers: { Authorization: 'Bearer ' + (typeof getToken === 'function' ? getToken() : '') } };
    if (body !== undefined) {
      options.headers['Content-Type'] = 'application/json';
      options.body = JSON.stringify(body);
    }
    return fetch(url, options).then(function (res) {
      if (res.status === 401 && typeof window.doLogout === 'function') { window.doLogout('timeout'); throw new Error('Session expired'); }
      return res.json().catch(function () { return {}; }).then(function (data) {
        if (!res.ok || (data && data.error)) throw new Error((data && data.error) || 'Request failed (' + res.status + ')');
        return data;
      });
    });
  }

  function announce(detail) {
    window.dispatchEvent(new CustomEvent('muster:profile-updated', { detail: detail }));
  }

  function badge(name, on, label) {
    var span = document.createElement('span');
    span.className = 'field-badge ' + (on ? 'fb-yes' : 'fb-no');
    span.textContent = on ? (label || 'Yes') : 'No';
    $(name).textContent = '';
    $(name).appendChild(span);
  }

  function fill(p) {
    var name = p.name || p.fullName || p.username || '';
    text('avatar', name.charAt(0).toUpperCase());
    text('name', name);
    text('designation', p.designation || (p.role === 'teacher' ? 'Assistant Professor' : ''));
    if (window.MusterSidebar) text('roleTag', window.MusterSidebar.roleLabel((typeof getUser === 'function' && getUser()) || p));
    text('employeeNo', p.employeeNo);
    text('username', p.username);
    text('email', p.email);
    text('department', p.department);
    badge('hod', p.isHod, p.HoddeptName);
    badge('advisor', p.isClassAdvisor, p.advisorClassName || p.className);
    badge('ttc', p.isTimeTableCoordinator, p.TTdeptName);
    badge('admin', p.isAdmin || p.isSudoAdmin);
    byId('mp-name').value = name;

    var prefs = p.preferences || {};
    byId('mp-status').value = prefs.defaultAttendanceStatus || 'Present';
    byId('mp-autoprompt').checked = prefs.autoAttendancePrompt !== undefined ? Boolean(prefs.autoAttendancePrompt) : true;
    byId('mp-lead').value = String(prefs.promptLeadMinutes !== undefined ? prefs.promptLeadMinutes : 5);

    var faculty = p.role === 'teacher';
    state.root.querySelectorAll('[data-pf-faculty]').forEach(function (el) { el.hidden = !faculty; });
    state.strong = Array.isArray(p.strongSubjects) ? p.strongSubjects.slice() : [];
    state.slots = Array.isArray(p.unavailableSlots) ? p.unavailableSlots.slice() : [];
    renderSlots();
    return faculty;
  }

  function list(data) { return Array.isArray(data) ? data : (data && data.data) || []; }

  function load() {
    $('loadError').hidden = true;
    return request('GET', '/api/profile/me').then(function (profile) {
      var faculty = fill(profile);
      request('GET', '/api/assignments').then(function (data) {
        var names = list(data).map(function (a) { return a.className; }).filter(Boolean);
        text('classes', Array.from(new Set(names)).join(', ') || 'None assigned');
      }).catch(function () { text('classes', '—'); });
      if (!faculty) return null;
      // Subjects can only be saved once the current list and the catalog are both loaded.
      return request('GET', '/api/subjects').then(function (data) {
        state.catalog = list(data);
        state.ready = true;
        renderSubjects();
      });
    }).catch(function (err) {
      $('loadError').textContent = 'Could not load your profile: ' + err.message;
      $('loadError').hidden = false;
    });
  }

  // ── strong subjects ────────────────────────────────────────────────────────

  function idOf(s) { return String(typeof s === 'object' && s ? s._id : s); }

  function subjectOf(s) {
    if (typeof s === 'object' && s && s.name) return s;
    return state.catalog.find(function (c) { return String(c._id) === idOf(s); });
  }

  function empty(container, message) {
    var span = document.createElement('span');
    span.className = 'prof-hint';
    span.textContent = message;
    container.appendChild(span);
  }

  function renderSubjects() {
    var chips = $('strong');
    chips.textContent = '';
    if (!state.strong.length) empty(chips, 'No strong subjects selected yet.');
    state.strong.forEach(function (s) {
      var subject = subjectOf(s);
      var label = subject ? (subject.shortName || subject.code || subject.name) : 'Subject';
      var chip = document.createElement('span');
      chip.className = 'prof-chip';
      chip.appendChild(document.createTextNode(label));
      var remove = document.createElement('button');
      remove.type = 'button';
      remove.textContent = '×';
      remove.setAttribute('aria-label', 'Remove ' + label);
      remove.addEventListener('click', function () {
        state.strong = state.strong.filter(function (x) { return idOf(x) !== idOf(s); });
        renderSubjects();
      });
      chip.appendChild(remove);
      chips.appendChild(chip);
    });

    var select = byId('mp-subject');
    var chosen = new Set(state.strong.map(idOf));
    select.textContent = '';
    select.appendChild(new Option('Select subject to add…', ''));
    state.catalog.filter(function (c) { return !chosen.has(String(c._id)); }).forEach(function (c) {
      select.appendChild(new Option((c.code ? c.code + ' - ' : '') + c.name, c._id));
    });
  }

  // ── unavailable slots ──────────────────────────────────────────────────────

  function renderSlots() {
    var box = $('slots');
    box.textContent = '';
    if (!state.slots.length) empty(box, 'No unavailable slot requests logged.');
    state.slots.forEach(function (slot, index) {
      var row = document.createElement('div');
      row.className = 'prof-slot';
      var info = document.createElement('div');
      var when = document.createElement('b');
      when.textContent = slot.day + ' Period ' + slot.period;
      info.appendChild(when);
      if (slot.reason) {
        var why = document.createElement('span');
        why.className = 'prof-slot-reason';
        why.textContent = '(' + slot.reason + ')';
        info.appendChild(why);
      }
      var side = document.createElement('div');
      side.className = 'prof-row';
      var status = document.createElement('span');
      status.className = 'prof-status' + (slot.hodApproved ? ' is-approved' : '');
      status.textContent = slot.hodApproved ? 'HOD Approved' : 'Pending Approval';
      var remove = document.createElement('button');
      remove.type = 'button';
      remove.className = 'btn-out prof-remove';
      remove.textContent = 'Remove';
      remove.addEventListener('click', function () {
        withBtn(remove, { busy: 'Removing…', done: 'Removed' }, function () {
          return saveSlots(state.slots.filter(function (_, i) { return i !== index; }));
        }).catch(function () {
          if (typeof window.dbToast === 'function') window.dbToast('Couldn’t remove that slot right now. Please try again.', 'error');
        });
      });
      side.appendChild(status);
      side.appendChild(remove);
      row.appendChild(info);
      row.appendChild(side);
      box.appendChild(row);
    });
  }

  /** The list on screen only changes once the server has accepted it. */
  function saveSlots(next) {
    return request('PUT', '/api/profile/unavailable-slots', { slots: next }).then(function () {
      state.slots = next;
      renderSlots();
      return true;
    });
  }

  // ── actions ────────────────────────────────────────────────────────────────

  var actions = {
    saveName: function (btn) {
      var name = byId('mp-name').value.trim();
      if (!name) { toast('Please enter a name', 'warn'); return; }
      withBtn(btn, { busy: 'Saving…', done: 'Saved' }, function () {
        return request('PUT', '/api/profile/me', { name: name }).then(function (r) {
          text('name', name);
          text('avatar', name.charAt(0).toUpperCase());
          announce({ name: name });
          return r;
        });
      }).catch(function () { if (typeof window.dbToast === 'function') window.dbToast('Couldn’t save your profile. Wait a few seconds and try again.', 'error'); });
    },
    savePrefs: function (btn) {
      var prefs = {
        defaultAttendanceStatus: byId('mp-status').value,
        autoAttendancePrompt: byId('mp-autoprompt').checked,
        promptLeadMinutes: Number(byId('mp-lead').value)
      };
      withBtn(btn, { busy: 'Saving Preferences…', done: 'Saved Preferences' }, function () {
        return request('PUT', '/api/profile/me', prefs).then(function (r) {
          announce({ preferences: prefs });
          return r;
        });
      }).catch(function () { if (typeof window.dbToast === 'function') window.dbToast('We couldn’t save your profile just now. Try again, or reload the page if it keeps happening.', 'error'); });
    },
    addSubject: function () {
      var id = byId('mp-subject').value;
      var subject = state.catalog.find(function (c) { return String(c._id) === id; });
      if (!subject) return;
      state.strong.push(subject);
      renderSubjects();
    },
    saveSubjects: function (btn) {
      if (!state.ready) { toast('Subjects are still loading', 'warn'); return; }
      withBtn(btn, { busy: 'Saving Strong Subjects…', done: 'Saved Strong Subjects' }, function () {
        return request('PUT', '/api/profile/strong-subjects', { subjectIds: state.strong.map(idOf) });
      }).catch(function () { if (typeof window.dbToast === 'function') window.dbToast('Saving your strong subjects didn’t work. Check your connection and try again.', 'error'); });
    },
    addSlot: function (btn) {
      var slot = { day: byId('mp-day').value, period: Number(byId('mp-period').value) || 1, reason: byId('mp-reason').value, hodApproved: false };
      withBtn(btn, { busy: 'Requesting Slot…', done: 'Requested Slot' }, function () {
        return saveSlots(state.slots.concat([slot]), '').then(function (ok) {
          if (ok) byId('mp-reason').value = '';
          return ok;
        });
      }).catch(function () { if (typeof window.dbToast === 'function') window.dbToast('We couldn’t send the slot request just now. Try again, or reload the page if it keeps happening.', 'error'); });
    }
  };

  function clearPassword() {
    ['mp-pw-cur', 'mp-pw-new', 'mp-pw-conf'].forEach(function (id) { byId(id).value = ''; });
    $('pwError').hidden = true;
  }

  function changePassword() {
    var current = byId('mp-pw-cur').value.trim();
    var next = byId('mp-pw-new').value.trim();
    var confirm = byId('mp-pw-conf').value.trim();
    var error = $('pwError');
    var fail = function (message) { error.textContent = message; error.hidden = false; };
    error.hidden = true;
    if (!current || !next || !confirm) return fail('Please fill all password fields.');
    if (next.length < 6) return fail('New password must be at least 6 characters.');
    if (next !== confirm) return fail('Passwords do not match.');
    var pwBtn = $('pwForm') ? $('pwForm').querySelector('button[type="submit"]') : null;
    withBtn(pwBtn, { busy: 'Changing Password…', done: 'Changed Password' }, function () {
      return request('POST', '/api/auth/change-password', { currentPassword: current, newPassword: next }).then(function (r) {
        clearPassword();
        sessionStorage.setItem('eams_mustChangePw', '0');
        return r;
      });
    }).catch(function (err) {
      fail(err.message);
      if (typeof window.dbToast === 'function') window.dbToast('Your password change wasn’t saved. Check your current password and try again.', 'error');
    });
  }

  function mount(root) {
    state.root = root;
    state.ready = false;
    root.classList.add('muster-profile');
    root.innerHTML = TEMPLATE; // static markup only, no data
    root.addEventListener('click', function (e) {
      var button = e.target.closest('[data-act]');
      if (button && actions[button.getAttribute('data-act')]) actions[button.getAttribute('data-act')](button);
    });
    $('pwForm').addEventListener('submit', function (e) { e.preventDefault(); changePassword(); });
  }

  function show(containerId, options) {
    var root = document.getElementById(containerId);
    if (!root) return Promise.resolve();
    state.options = options || {};
    if (state.root !== root || !root.firstChild) mount(root);
    $('nameEdit').hidden = !state.options.editName;
    clearPassword();
    return load();
  }

  window.MusterProfile = { show: show };
})();
