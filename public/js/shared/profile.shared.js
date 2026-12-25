/**
 * public/js/shared/profile.shared.js
 * Shared staff profile view used by teacher.html, admin.html and controller.html.
 * Usage: MusterProfile.show('profile-content', { editName: true })
 *
 * Dispatches 'muster:profile-updated' with { name?, preferences? } on save so host pages
 * and MusterSidebar stay synchronized immediately. All server values use textContent / Option.
 */
(function () {
  'use strict';

  var MAX_STRONG = 5;
  var DAYS = [['Mon', 'Monday'], ['Tue', 'Tuesday'], ['Wed', 'Wednesday'], ['Thu', 'Thursday'], ['Fri', 'Friday'], ['Sat', 'Saturday']];

  function field(label, name) {
    return '<div class="field-group"><div class="field-label">' + label + '</div><div class="field-val" data-pf="' + name + '">—</div></div>';
  }

  function section(icon, title, body, extra, rightBadge) {
    return '<div class="prof-section"' + (extra || '') + '>' +
      '<div class="prof-section-hd">' +
        '<div class="prof-section-title"><span class="prof-sec-ico"><re-icon icon="' + icon + '" size="16"></re-icon></span><span>' + title + '</span></div>' +
        (rightBadge || '') +
      '</div>' +
      '<div class="prof-section-body">' + body + '</div>' +
    '</div>';
  }

  var TEMPLATE =
    '<div class="prof-hero">' +
      '<div class="prof-hero-main">' +
        '<div class="prof-hero-av" data-pf="avatar">—</div>' +
        '<div class="prof-hero-info">' +
          '<div class="prof-hero-name" data-pf="name">—</div>' +
          '<div class="prof-hero-reg" data-pf="designation">—</div>' +
          '<div class="prof-hero-tags" data-pf="heroTags"><span class="prof-hero-tag" data-pf="roleTag">Teacher</span></div>' +
        '</div>' +
      '</div>' +
      '<div class="prof-hero-stats">' +
        '<div class="prof-hstat"><span class="prof-hstat-lbl">Total Logins</span><b class="prof-hstat-val" data-pf="statLogins">—</b></div>' +
        '<div class="prof-hstat"><span class="prof-hstat-lbl">Last Sign-In</span><b class="prof-hstat-val" data-pf="statLastLogin">—</b></div>' +
        '<div class="prof-hstat"><span class="prof-hstat-lbl">Workspace Access</span><b class="prof-hstat-val" data-pf="statAccess">—</b></div>' +
      '</div>' +
    '</div>' +

    '<div class="prof-error" role="alert" data-pf="loadError" hidden></div>' +

    '<div class="prof-bento">' +
      section('personalcard', 'Identity &amp; Contact',
        '<div class="fields-grid fields-grid--2">' +
          field('Employee ID', 'employeeNo') +
          field('Username', 'username') +
          field('Email', 'email') +
          field('Joined', 'joiningDate') +
        '</div>' +
        '<div class="prof-name-edit" data-pf="nameEdit" hidden>' +
          '<label class="fl" for="mp-name">Display Name</label>' +
          '<div class="prof-row">' +
            '<input type="text" class="fc2" id="mp-name" placeholder="Your name" autocomplete="name">' +
            '<button type="button" class="btn-form-pri" data-act="saveName"><re-icon icon="save" size="14"></re-icon> Save</button>' +
          '</div>' +
        '</div>') +

      section('graduation-cap', 'Roles &amp; Academic Standing',
        '<div class="fields-grid fields-grid--2">' +
          field('Department', 'department') +
          field('Assigned Classes', 'classes') +
          field('HOD', 'hod') +
          field('Class Advisor', 'advisor') +
          field('Timetable Coordinator', 'ttc') +
          field('Admin Rights', 'admin') +
        '</div>' +
        '<div class="prof-access-wrap" data-pf="accessWrap" hidden>' +
          '<div class="field-label">Accessible Portals</div>' +
          '<div class="prof-portal-pills" data-pf="portalPills"></div>' +
        '</div>') +
    '</div>' +

    section('compass', 'Workspace Routing &amp; Profile Badge Shortcut',
      '<div class="prof-special-grid">' +
        '<div class="prof-special-card">' +
          '<div class="prof-special-head">' +
            '<div class="prof-special-title"><re-icon icon="rocket" size="15"></re-icon> Default Login Page</div>' +
            '<span class="prof-pill-status" data-pf="landingStatus">System Default</span>' +
          '</div>' +
          '<p class="prof-note">Choose which page opens automatically right after you sign in. When changed while logged in, it takes effect on your next sign-in.</p>' +
          '<label class="fl" for="mp-landing">Redirect After Sign-In</label>' +
          '<select class="fc2" id="mp-landing"></select>' +
          '<span class="prof-hint" data-pf="landingHint">Only portals you have active access to are listed.</span>' +
          '<div class="prof-actions">' +
            '<button type="button" class="btn-form-pri" data-act="saveLanding"><re-icon icon="save" size="14"></re-icon> Save Login Page</button>' +
          '</div>' +
        '</div>' +

        '<div class="prof-special-card">' +
          '<div class="prof-special-head">' +
            '<div class="prof-special-title"><re-icon icon="sparkles" size="15"></re-icon> Profile Badge Shortcut Designer</div>' +
            '<span class="prof-char-count" data-pf="scCount">0 / 20</span>' +
          '</div>' +
          '<p class="prof-note">Add an extra custom button inside your sidebar profile menu alongside Notifications, Profile, and Home.</p>' +
          '<div class="prof-sc-designer">' +
            '<div class="prof-sc-inputs">' +
              '<div class="field-group">' +
                '<label class="fl" for="mp-sc-label">Button Name (max 20 chars)</label>' +
                '<input type="text" class="fc2" id="mp-sc-label" maxlength="20" placeholder="e.g. Control Desk" autocomplete="off">' +
              '</div>' +
              '<div class="field-group">' +
                '<label class="fl" for="mp-sc-page">Target Page</label>' +
                '<select class="fc2" id="mp-sc-page"></select>' +
              '</div>' +
              '<div class="prof-actions prof-row">' +
                '<button type="button" class="btn-form-pri" data-act="saveShortcut"><re-icon icon="save" size="14"></re-icon> Save Shortcut</button>' +
                '<button type="button" class="btn-out prof-btn-clear" data-act="clearShortcut" data-pf="clearScBtn" hidden>Remove</button>' +
              '</div>' +
            '</div>' +
            '<div class="prof-sc-preview-wrap">' +
              '<div class="prof-sc-preview-lbl">Sidebar Menu Preview</div>' +
              '<div class="prof-sc-preview" aria-hidden="true">' +
                '<div class="prof-sc-prev-head"><b data-pf="prevName">—</b><span data-pf="prevMail">—</span></div>' +
                '<div class="prof-sc-prev-item">Notifications</div>' +
                '<div class="prof-sc-prev-item">Profile</div>' +
                '<div class="prof-sc-prev-item">Home</div>' +
                '<div class="prof-sc-prev-item is-custom" data-pf="prevCustom" hidden>' +
                  '<span class="prof-sc-prev-dot"></span>' +
                  '<span class="prof-sc-prev-lbl" data-pf="prevCustomLbl">Shortcut</span>' +
                  '<em class="prof-sc-prev-tag">Pinned</em>' +
                '</div>' +
                '<div class="prof-sc-prev-sep"></div>' +
                '<div class="prof-sc-prev-item is-out">Log out</div>' +
              '</div>' +
            '</div>' +
          '</div>' +
        '</div>' +
      '</div>',
      ' data-pf-special hidden',
      '<span class="prof-special-badge"><re-icon icon="shield" size="12"></re-icon> Special Page Access</span>') +

    '<div class="prof-bento" data-pf-faculty>' +
      section('settings', 'Attendance &amp; Prompt Preferences',
        '<label class="fl" for="mp-status">Default Attendance Status on Take Attendance</label>' +
        '<select class="fc2" id="mp-status"><option value="Present">Present (Default All Present)</option><option value="Absent">Absent (Default All Absent)</option><option value="Unmarked">Neutral / Unmarked (Explicit Click)</option></select>' +
        '<span class="prof-hint">Configure your preferred starting status when opening a class attendance roster.</span>' +
        '<label class="prof-check"><input type="checkbox" id="mp-autoprompt"><span>Enable Automatic Attendance Prompts when class starts</span></label>' +
        '<span class="prof-hint">Displays an on-screen prompt when your scheduled period begins to take attendance quickly.</span>' +
        '<label class="fl" for="mp-lead">Prompt Lead Time</label>' +
        '<select class="fc2" id="mp-lead"><option value="0">At class start (0 min)</option><option value="5">5 minutes before class</option><option value="10">10 minutes before class</option></select>' +
        '<span class="prof-hint">How early to notify you before the period commences.</span>' +
        '<div class="prof-actions"><button type="button" class="btn-form-pri" data-act="savePrefs"><re-icon icon="save" size="14"></re-icon> Save Preferences</button></div>') +

      section('book-open', 'Strong Subjects &amp; Specializations',
        '<p class="prof-note">Choose up to 5 subjects you teach best. AutoGen gives you these first, and only uses another teacher when you cannot fit.</p>' +
        '<div class="prof-chips" data-pf="strong"></div>' +
        '<div class="prof-row">' +
          '<select class="fc2 prof-grow" id="mp-subject" aria-label="Subject to add"></select>' +
          '<button type="button" class="btn-out" data-act="addSubject"><re-icon icon="plus" size="13"></re-icon> Add</button>' +
        '</div>' +
        '<div class="prof-actions"><button type="button" class="btn-form-pri" data-act="saveSubjects"><re-icon icon="save" size="13"></re-icon> Save Strong Subjects</button></div>') +
    '</div>' +

    section('calendar-x', 'Unavailable Scheduling Slots',
      '<p class="prof-note">Pick the timing set you teach in, then click the slots you cannot take. Your HOD approves them (a HOD’s own slots count at once), and after that they are kept free in the timetable.</p>' +
      '<div class="prof-slot-tabs" role="group" aria-label="Timing set" data-pf="slotTabs"></div>' +
      '<div class="prof-slot-scroll"><table class="prof-slot-grid" aria-label="Unavailable slots by day and period" data-pf="slotGrid"></table></div>' +
      '<div class="prof-slot-key" aria-hidden="true"><span class="is-new">Selected</span><span class="is-pending">Waiting for approval</span><span class="is-approved">Approved</span><span class="is-covered">Same time, other timing set</span></div>' +
      '<div class="prof-row prof-slot-form">' +
        '<input type="text" class="fc2 prof-grow" id="mp-reason" maxlength="200" placeholder="Reason (for example, research lab)" aria-label="Reason">' +
        '<button type="button" class="btn-form-pri" data-act="sendSlots"><re-icon icon="check" size="13"></re-icon> <span data-pf="slotSend">Send to HOD</span></button>' +
      '</div>' +
      '<div class="prof-slots" data-pf="slots"></div>',
      ' data-pf-faculty') +

    section('shield-lock', 'Security &amp; Change Password',
      '<div class="prof-error" role="alert" data-pf="pwError" hidden></div>' +
      '<form autocomplete="off" data-pf="pwForm" novalidate>' +
        '<input type="text" name="username" autocomplete="username" hidden tabindex="-1" aria-hidden="true">' +
        '<div class="chpw-grid">' +
          '<div class="field-group"><label class="fl" for="mp-pw-cur">Current Password</label><div class="prof-pw-wrap"><input type="password" class="fc2" id="mp-pw-cur" autocomplete="current-password" placeholder="Current password"><button type="button" class="prof-pw-eye" data-pw-toggle="mp-pw-cur" aria-label="Show current password"><re-icon icon="eye" size="15"></re-icon></button></div></div>' +
          '<div class="field-group"><label class="fl" for="mp-pw-new">New Password</label><div class="prof-pw-wrap"><input type="password" class="fc2" id="mp-pw-new" autocomplete="new-password" placeholder="Min 6 characters"><button type="button" class="prof-pw-eye" data-pw-toggle="mp-pw-new" aria-label="Show new password"><re-icon icon="eye" size="15"></re-icon></button></div><div class="prof-strength"><div class="prof-strength-fill" data-pf="pwStrength"></div></div></div>' +
          '<div class="field-group"><label class="fl" for="mp-pw-conf">Confirm New Password</label><div class="prof-pw-wrap"><input type="password" class="fc2" id="mp-pw-conf" autocomplete="new-password" placeholder="Re-enter new password"><button type="button" class="prof-pw-eye" data-pw-toggle="mp-pw-conf" aria-label="Show confirm password"><re-icon icon="eye" size="15"></re-icon></button></div></div>' +
        '</div>' +
        '<div class="prof-actions"><button type="submit" class="btn-form-pri"><re-icon icon="shield-lock" size="14"></re-icon> Update Password</button>' +
        '<button type="button" class="fp-link" data-act="forgotPw">Forgot your current password?</button></div>' +
      '</form>') +

    section('lock', 'Recent sign-ins',
      '<p class="prof-hint">Your last 5 sign-ins. If one was not you, open its menu and choose Unknown login.</p>' +
      '<div data-pf="logins"></div>');

  var state = { root: null, options: {}, strong: [], slots: [], picked: [], dropped: [], sets: [], setCode: '', catalog: [], accessiblePages: [], hasSpecialPageAccess: false, profile: null, ready: false };

  function $(name) { return state.root.querySelector('[data-pf="' + name + '"]'); }
  function byId(id) { return state.root.querySelector('#' + id); }
  function text(name, value) { var el = $(name); if (el) el.textContent = value || '—'; }

  function toast(message, type) {
    if (typeof window.dbToast === 'function') window.dbToast(message, type || 'info');
  }

  function runBtn(btn, opts, fn) {
    if (typeof window.withBtn === 'function' && btn) return window.withBtn(btn, opts, fn);
    return fn();
  }

  function formatShortDate(val) {
    if (!val) return '—';
    var d = new Date(val);
    if (isNaN(d.getTime())) return '—';
    return d.toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' });
  }

  function formatLastLogin(val) {
    if (!val) return 'Current Session';
    var d = new Date(val);
    if (isNaN(d.getTime())) return 'Current Session';
    return d.toLocaleDateString(undefined, { day: 'numeric', month: 'short' }) + ' · ' + d.toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' });
  }

  /** Resolves with the JSON body; rejects with the server's message. Same 401 handling as the pages. */
  function request(method, url, body) {
    var options = { method: method, headers: { Authorization: 'Bearer ' + (typeof getToken === 'function' ? getToken() : '') } };
    if (body !== undefined) {
      options.headers['Content-Type'] = 'application/json';
      options.body = JSON.stringify(body);
    }
    return fetch(url, options).then(function (res) {
      if (res.status === 401 && typeof window.doLogout === 'function') {
        return res.clone().json().catch(function () { return null; }).then(function (d401) {
          var reason = typeof window.resolveAuthLogoutReason === 'function' ? window.resolveAuthLogoutReason(d401) : 'timeout';
          window.doLogout(reason);
          throw new Error((d401 && d401.error) || 'Session expired');
        });
      }
      return res.json().catch(function () { return {}; }).then(function (data) {
        if (!res.ok || (data && data.error)) throw new Error((data && data.error) || 'Request failed (' + res.status + ')');
        return data;
      });
    });
  }

  function announce(detail) {
    try {
      var cur = JSON.parse(sessionStorage.getItem('eams_user') || '{}');
      if (cur && typeof cur === 'object') {
        if (detail.name) cur.name = detail.name;
        if (detail.preferences) cur.preferences = Object.assign({}, cur.preferences || {}, detail.preferences);
        sessionStorage.setItem('eams_user', JSON.stringify(cur));
      }
    } catch (e) {}
    window.dispatchEvent(new CustomEvent('muster:profile-updated', { detail: detail }));
  }

  function badge(name, on, label) {
    var span = document.createElement('span');
    span.className = 'field-badge ' + (on ? 'fb-yes' : 'fb-no');
    span.textContent = on ? (label || 'Yes') : 'No';
    var target = $(name);
    if (target) {
      target.textContent = '';
      target.appendChild(span);
    }
  }

  function renderHeroTags(p) {
    var wrap = $('heroTags');
    if (!wrap) return;
    wrap.textContent = '';
    var roleText = window.MusterSidebar
      ? window.MusterSidebar.roleLabel((typeof getUser === 'function' && getUser()) || p)
      : (p.role || 'Teacher');
    var tags = [{ text: roleText, cls: 'prof-hero-tag' }];
    if (p.isPrincipal) tags.push({ text: 'Principal', cls: 'prof-hero-tag is-gold' });
    if (p.isHod) tags.push({ text: 'HOD' + (p.HoddeptName ? ' · ' + p.HoddeptName : ''), cls: 'prof-hero-tag' });
    if (p.isClassAdvisor) tags.push({ text: 'Class Advisor' + (p.advisorClassName ? ' · ' + p.advisorClassName : ''), cls: 'prof-hero-tag' });
    if (p.isTimeTableCoordinator) tags.push({ text: 'TT Coordinator', cls: 'prof-hero-tag' });
    if (p.isWarden) tags.push({ text: 'Hostel Warden', cls: 'prof-hero-tag' });

    tags.forEach(function (t) {
      var span = document.createElement('span');
      span.className = t.cls;
      span.textContent = t.text;
      wrap.appendChild(span);
    });
  }

  function renderSpecialAccessControls(p) {
    var specialEl = state.root.querySelector('[data-pf-special]');
    var pages = Array.isArray(p.accessiblePages) ? p.accessiblePages : [];
    var hasSpecial = Boolean(p.hasSpecialPageAccess && pages.length > 0);
    state.accessiblePages = pages;
    state.hasSpecialPageAccess = hasSpecial;
    if (specialEl) specialEl.hidden = !hasSpecial;

    var accessWrap = $('accessWrap');
    var portalPills = $('portalPills');
    if (accessWrap && portalPills) {
      portalPills.textContent = '';
      if (hasSpecial && pages.length) {
        accessWrap.hidden = false;
        pages.forEach(function (pg) {
          var pill = document.createElement('span');
          pill.className = 'prof-portal-pill';
          pill.textContent = pg.label;
          portalPills.appendChild(pill);
        });
      } else {
        accessWrap.hidden = true;
      }
    }

    if (!hasSpecial) return;

    var prefs = p.preferences || {};
    var savedLanding = String(prefs.defaultLandingPage || '').trim().toLowerCase();
    var landingSel = byId('mp-landing');
    if (landingSel) {
      landingSel.textContent = '';
      landingSel.appendChild(new Option('Default (Workspace Selector / Role Default)', ''));
      pages.forEach(function (pg) {
        landingSel.appendChild(new Option(pg.label + ' (' + pg.route + ')', pg.key));
      });
      var hasSavedLanding = pages.some(function (pg) { return pg.key === savedLanding; });
      landingSel.value = hasSavedLanding ? savedLanding : '';
    }
    syncLandingStatus(savedLanding, pages);

    var sc = prefs.profileShortcut || {};
    var scLabel = String(sc.label || '').slice(0, 20);
    var scPage = String(sc.page || '').trim().toLowerCase();
    var scLabelInp = byId('mp-sc-label');
    var scPageSel = byId('mp-sc-page');
    if (scLabelInp) scLabelInp.value = scLabel;
    if (scPageSel) {
      scPageSel.textContent = '';
      scPageSel.appendChild(new Option('Select target page…', ''));
      pages.forEach(function (pg) {
        scPageSel.appendChild(new Option(pg.label + ' (' + pg.route + ')', pg.key));
      });
      var hasSavedScPage = pages.some(function (pg) { return pg.key === scPage; });
      scPageSel.value = hasSavedScPage ? scPage : '';
    }
    var clearBtn = $('clearScBtn');
    if (clearBtn) clearBtn.hidden = !(scLabel && scPage);
    updateShortcutDesignerUI();
  }

  function syncLandingStatus(landingKey, pages) {
    var statusEl = $('landingStatus');
    var hintEl = $('landingHint');
    var match = (pages || state.accessiblePages).find(function (pg) { return pg.key === landingKey; });
    if (statusEl) {
      statusEl.textContent = match ? ('Opens: ' + match.label) : 'System Default';
      statusEl.classList.toggle('is-active', !!match);
    }
    if (hintEl) {
      hintEl.textContent = match
        ? ('Next time you sign in, you will be redirected straight to ' + match.route + '.')
        : 'Uses the standard role workspace selector after sign-in.';
    }
  }

  function updateShortcutDesignerUI() {
    var lblInp = byId('mp-sc-label');
    var pageSel = byId('mp-sc-page');
    var countEl = $('scCount');
    var prevCustom = $('prevCustom');
    var prevCustomLbl = $('prevCustomLbl');
    if (!lblInp || !pageSel) return;

    var raw = lblInp.value || '';
    if (raw.length > 20) {
      raw = raw.slice(0, 20);
      lblInp.value = raw;
    }
    var trimmed = raw.trim();
    var pageKey = pageSel.value;

    if (countEl) {
      countEl.textContent = raw.length + ' / 20';
      countEl.classList.toggle('is-near', raw.length >= 17);
    }
    if (prevCustom && prevCustomLbl) {
      var showPrev = Boolean(trimmed || pageKey);
      prevCustom.hidden = !showPrev;
      prevCustomLbl.textContent = trimmed || 'Custom Shortcut';
    }
  }

  function fill(p) {
    state.profile = p;
    var name = p.name || p.fullName || p.username || '';
    var init = window.MusterSidebar ? window.MusterSidebar.initial(name) : name.charAt(0).toUpperCase();
    text('avatar', init || '—');
    text('name', name);
    var subParts = [p.designation || (p.role === 'teacher' ? 'Assistant Professor' : ''), p.department].filter(Boolean);
    text('designation', subParts.join(' · '));
    renderHeroTags(p);

    text('statLogins', String(p.loginCount != null ? p.loginCount : 0));
    text('statLastLogin', formatLastLogin(p.lastLogin));
    var portalCount = Array.isArray(p.accessiblePages) ? p.accessiblePages.length : 0;
    text('statAccess', p.hasSpecialPageAccess ? (portalCount + ' Portals') : 'Faculty Portal');

    text('employeeNo', p.employeeNo);
    text('username', p.username);
    text('email', p.email);
    text('joiningDate', formatShortDate(p.joiningDate || p.createdAt));
    text('department', p.department);
    badge('hod', p.isHod, p.HoddeptName);
    badge('advisor', p.isClassAdvisor, p.advisorClassName || p.className);
    badge('ttc', p.isTimeTableCoordinator, p.TTdeptName);
    badge('admin', p.isAdmin || p.isSudoAdmin || p.isSuperAdmin || p.isSubAdmin, p.isSudoAdmin ? 'Sudo Admin' : (p.isSuperAdmin ? 'Super Admin' : (p.isSubAdmin ? 'Sub-Admin' : 'Yes')));
    byId('mp-name').value = name;

    var roleText = window.MusterSidebar ? window.MusterSidebar.roleLabel((typeof getUser === 'function' && getUser()) || p) : 'Staff';
    text('prevName', name + ' · ' + roleText);
    text('prevMail', p.email || p.username || '');

    var prefs = p.preferences || {};
    byId('mp-status').value = prefs.defaultAttendanceStatus || 'Present';
    byId('mp-autoprompt').checked = prefs.autoAttendancePrompt !== undefined ? Boolean(prefs.autoAttendancePrompt) : true;
    byId('mp-lead').value = String(prefs.promptLeadMinutes !== undefined ? prefs.promptLeadMinutes : 5);

    renderSpecialAccessControls(p);

    var faculty = p.role === 'teacher';
    state.root.querySelectorAll('[data-pf-faculty]').forEach(function (el) { el.hidden = !faculty; });
    state.strong = Array.isArray(p.strongSubjects) ? p.strongSubjects.slice() : [];
    state.slots = Array.isArray(p.unavailableSlots) ? p.unavailableSlots.slice() : [];
    state.picked = [];
    state.dropped = [];
    renderSlots();
    if (faculty) loadSlotSets();
    return faculty;
  }

  function list(data) { return Array.isArray(data) ? data : (data && data.data) || []; }

  function setLoading(on) {
    if (!state.root) return;
    state.root.classList.toggle('is-loading', Boolean(on));
    state.root.setAttribute('aria-busy', on ? 'true' : 'false');
    var classesEl = $('classes');
    if (classesEl) classesEl.classList.toggle('is-loading', Boolean(on));
  }

  function renderLoadingSkeletons() {
    var strongEl = $('strong');
    if (strongEl && !state.profile) {
      strongEl.innerHTML = '<span class="prof-skel prof-skel-pill"></span><span class="prof-skel prof-skel-pill"></span><span class="prof-skel prof-skel-pill"></span>';
    }
    var slotsEl = $('slots');
    if (slotsEl && !state.profile) {
      slotsEl.innerHTML = '<span class="prof-skel prof-skel-slot"></span><span class="prof-skel prof-skel-slot"></span>';
    }
  }

  function load() {
    $('loadError').hidden = true;
    if (!state.profile) {
      setLoading(true);
      renderLoadingSkeletons();
    }
    return request('GET', '/api/profile/me').then(function (profile) {
      var faculty = fill(profile);
      setLoading(false);
      var classesEl = $('classes');
      if (classesEl) classesEl.classList.add('is-loading');
      request('GET', '/api/assignments').then(function (data) {
        if (classesEl) classesEl.classList.remove('is-loading');
        var names = list(data).map(function (a) { return a.className; }).filter(Boolean);
        text('classes', Array.from(new Set(names)).join(', ') || 'None assigned');
      }).catch(function () {
        if (classesEl) classesEl.classList.remove('is-loading');
        text('classes', '—');
      });
      if (!faculty) return null;
      return request('GET', '/api/subjects').then(function (data) {
        state.catalog = list(data);
        state.ready = true;
        renderSubjects();
      });
    }).catch(function (err) {
      setLoading(false);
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
    var full = state.strong.length >= MAX_STRONG;
    select.disabled = full;
    state.root.querySelector('[data-act="addSubject"]').disabled = full;
    select.appendChild(new Option(full ? 'You have chosen 5 subjects' : 'Select subject to add…', ''));
    state.catalog.filter(function (c) { return !chosen.has(String(c._id)); }).forEach(function (c) {
      select.appendChild(new Option((c.code ? c.code + ' - ' : '') + c.name, c._id));
    });
  }

  // ── unavailable slots ──────────────────────────────────────────────────────

  var STATUS_TEXT = { approved: 'Approved', pending: 'Waiting for approval', declined: 'Declined' };

  function slotStatus(s) { return s.status || (s.hodApproved ? 'approved' : 'pending'); }
  function sameSlot(a, b) { return a.day === b.day && Number(a.period) === Number(b.period) && (a.setCode || '') === (b.setCode || ''); }
  function has(rows, slot) { return rows.some(function (s) { return sameSlot(s, slot); }); }
  function currentSet() { return state.sets.find(function (s) { return s.code === state.setCode; }); }

  function loadSlotSets() {
    request('GET', '/api/profile/unavailable-slots').then(function (res) {
      state.sets = res.data.timingSets || [];
      state.slots = res.data.slots || state.slots;
      state.ownDept = res.data.own === true; // a HOD's own slots need no approval
      if (!currentSet() && state.sets.length) state.setCode = state.sets[0].code;
      renderSlots();
    }).catch(function () {
      var box = $('slotGrid');
      if (box) box.textContent = 'Couldn’t load the timing sets. Reload the page to try again.';
    });
  }

  function cellState(slot, period) {
    if (has(state.picked, slot)) return 'new';
    var saved = state.slots.find(function (s) { return sameSlot(s, slot); });
    if (saved && slotStatus(saved) !== 'declined' && !has(state.dropped, slot)) return slotStatus(saved);
    var covered = state.slots.some(function (s) {
      return s.day === slot.day && (s.setCode || '') !== slot.setCode && slotStatus(s) !== 'declined' && !has(state.dropped, s) &&
        s.startMin != null && s.startMin < period.endMin && period.startMin < s.endMin;
    });
    return covered ? 'covered' : '';
  }

  function toggleSlot(slot) {
    var not = function (s) { return !sameSlot(s, slot); };
    if (has(state.picked, slot)) state.picked = state.picked.filter(not);
    else if (has(state.dropped, slot)) state.dropped = state.dropped.filter(not);
    else if (state.slots.some(function (s) { return sameSlot(s, slot) && slotStatus(s) !== 'declined'; })) state.dropped.push(slot);
    else state.picked.push(slot);
    renderSlots(slot);
  }

  function renderSlotGrid(focusSlot) {
    var set = currentSet();
    var tabs = $('slotTabs');
    var grid = $('slotGrid');
    tabs.textContent = '';
    state.sets.forEach(function (s) {
      var tab = document.createElement('button');
      tab.type = 'button';
      tab.className = 'prof-slot-tab' + (s.code === state.setCode ? ' is-on' : '');
      tab.setAttribute('aria-pressed', String(s.code === state.setCode));
      tab.textContent = s.name;
      tab.addEventListener('click', function () { state.setCode = s.code; renderSlots(); });
      tabs.appendChild(tab);
    });
    while (grid.rows.length) grid.deleteRow(0);
    if (!set) return;
    var head = grid.createTHead();
    head.textContent = '';
    var headRow = head.insertRow();
    headRow.appendChild(document.createElement('td'));
    set.periods.forEach(function (p) {
      var th = document.createElement('th');
      th.scope = 'col';
      th.textContent = 'P' + p.period;
      var time = document.createElement('small');
      time.textContent = p.start;
      th.appendChild(time);
      headRow.appendChild(th);
    });
    var body = grid.tBodies[0] || grid.createTBody();
    DAYS.forEach(function (d) {
      var row = body.insertRow();
      var th = document.createElement('th');
      th.scope = 'row';
      th.textContent = d[1];
      row.appendChild(th);
      set.periods.forEach(function (p) {
        var slot = { day: d[0], period: p.period, setCode: set.code };
        var kind = cellState(slot, p);
        var btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'prof-slot-cell' + (kind ? ' is-' + kind : '');
        btn.setAttribute('aria-pressed', String(Boolean(kind) && kind !== 'covered'));
        btn.setAttribute('aria-label', d[1] + ' period ' + p.period + ', ' + p.start + ' to ' + p.end +
          (kind === 'covered' ? ', already covered by your other timing set' : STATUS_TEXT[kind] ? ', ' + STATUS_TEXT[kind] : ''));
        btn.title = p.start + ' to ' + p.end;
        btn.disabled = kind === 'covered';
        btn.addEventListener('click', function () { toggleSlot(slot); });
        row.insertCell().appendChild(btn);
        if (focusSlot && sameSlot(focusSlot, slot)) btn.focus();
      });
    });
  }

  function renderSlots(focusSlot) {
    renderSlotGrid(focusSlot);
    var label = $('slotSend');
    // The busy state replaces the button's content; the label is set again once it is back.
    if (label) {
      label.closest('button').disabled = !(state.picked.length + state.dropped.length);
      label.textContent = state.picked.length
        ? (state.ownDept ? 'Save ' : 'Send ') + state.picked.length + (state.picked.length === 1 ? ' slot' : ' slots') + (state.ownDept ? '' : ' to HOD')
        : (state.dropped.length ? 'Remove ' + state.dropped.length + (state.dropped.length === 1 ? ' slot' : ' slots') : (state.ownDept ? 'Save slots' : 'Send to HOD'));
    }

    var box = $('slots');
    box.textContent = '';
    if (!state.slots.length) { empty(box, 'You have not asked for any slots yet.'); return; }
    var names = {};
    state.sets.forEach(function (s) { names[s.code] = s.name; });
    state.slots.forEach(function (slot) {
      var status = slotStatus(slot);
      var row = document.createElement('div');
      row.className = 'prof-slot';
      var info = document.createElement('div');
      var when = document.createElement('b');
      when.textContent = slot.day + ' period ' + slot.period;
      info.appendChild(when);
      var why = document.createElement('span');
      why.className = 'prof-slot-reason';
      why.textContent = [names[slot.setCode], slot.reason, status === 'declined' && slot.note ? 'HOD: ' + slot.note : ''].filter(Boolean).join(' · ');
      info.appendChild(why);
      var tag = document.createElement('span');
      tag.className = 'prof-status is-' + status;
      tag.textContent = has(state.dropped, slot) ? 'Will be removed' : STATUS_TEXT[status];
      row.appendChild(info);
      row.appendChild(tag);
      box.appendChild(row);
    });
  }

  function saveSlots(reason) {
    var keep = state.slots.filter(function (s) { return slotStatus(s) !== 'declined' && !has(state.dropped, s); });
    var next = keep.concat(state.picked).map(function (s) {
      var out = { day: s.day, period: Number(s.period), setCode: s.setCode || '' };
      if (has(state.picked, s) && reason) out.reason = reason;
      return out;
    });
    return request('PUT', '/api/profile/unavailable-slots', { slots: next }).then(function (res) {
      state.slots = res.data || [];
      state.picked = [];
      state.dropped = [];
      renderSlots();
      return res;
    });
  }

  // ── actions ────────────────────────────────────────────────────────────────

  var actions = {
    forgotPw: function () {
      var p = state.profile || {};
      if (window.MusterForgotPw) window.MusterForgotPw.openDialog({ username: p.username, email: p.email });
    },
    saveName: function (btn) {
      var name = byId('mp-name').value.trim();
      if (!name) { toast('Please enter a name', 'warn'); return; }
      runBtn(btn, { busy: 'Saving…', done: 'Saved' }, function () {
        return request('PUT', '/api/profile/me', { name: name }).then(function (r) {
          text('name', name);
          var init = window.MusterSidebar ? window.MusterSidebar.initial(name) : name.charAt(0).toUpperCase();
          text('avatar', init);
          announce({ name: name });
          toast('Display name updated.', 'success');
          return r;
        });
      }).catch(function () { toast('Couldn’t save your profile. Wait a few seconds and try again.', 'error'); });
    },
    saveLanding: function (btn) {
      var landingVal = byId('mp-landing') ? byId('mp-landing').value : '';
      runBtn(btn, { busy: 'Saving…', done: 'Saved' }, function () {
        return request('PUT', '/api/profile/me', { defaultLandingPage: landingVal }).then(function (r) {
          var nextPrefs = (r && r.preferences) || { defaultLandingPage: landingVal };
          syncLandingStatus(landingVal, state.accessiblePages);
          announce({ preferences: nextPrefs });
          toast(
            landingVal
              ? 'Default login page saved. You will be redirected there on your next sign-in.'
              : 'Default login page reset to system default.',
            'success'
          );
          return r;
        });
      }).catch(function (err) { toast(err.message || 'Could not save default login page.', 'error'); });
    },
    saveShortcut: function (btn) {
      var label = byId('mp-sc-label') ? byId('mp-sc-label').value.trim() : '';
      var page = byId('mp-sc-page') ? byId('mp-sc-page').value.trim() : '';
      if (!label && !page) {
        return actions.clearShortcut(btn);
      }
      if (!label) { toast('Please enter a shortcut button name (up to 20 characters).', 'warn'); return; }
      if (label.length > 20) { toast('Shortcut name must be 20 characters or less.', 'warn'); return; }
      if (!page) { toast('Please choose a target page for your shortcut.', 'warn'); return; }

      runBtn(btn, { busy: 'Saving…', done: 'Saved' }, function () {
        return request('PUT', '/api/profile/me', { profileShortcut: { label: label, page: page } }).then(function (r) {
          var clearBtn = $('clearScBtn');
          if (clearBtn) clearBtn.hidden = false;
          var nextPrefs = (r && r.preferences) || { profileShortcut: { label: label, page: page } };
          announce({ preferences: nextPrefs });
          toast('Sidebar profile badge shortcut saved.', 'success');
          return r;
        });
      }).catch(function (err) { toast(err.message || 'Could not save profile shortcut.', 'error'); });
    },
    clearShortcut: function (btn) {
      runBtn(btn, { busy: 'Removing…', done: 'Removed' }, function () {
        return request('PUT', '/api/profile/me', { profileShortcut: { label: '', page: '' } }).then(function (r) {
          if (byId('mp-sc-label')) byId('mp-sc-label').value = '';
          if (byId('mp-sc-page')) byId('mp-sc-page').value = '';
          var clearBtn = $('clearScBtn');
          if (clearBtn) clearBtn.hidden = true;
          updateShortcutDesignerUI();
          var nextPrefs = (r && r.preferences) || { profileShortcut: { label: '', page: '' } };
          announce({ preferences: nextPrefs });
          toast('Sidebar profile badge shortcut removed.', 'success');
          return r;
        });
      }).catch(function (err) { toast(err.message || 'Could not remove profile shortcut.', 'error'); });
    },
    savePrefs: function (btn) {
      var prefs = {
        defaultAttendanceStatus: byId('mp-status').value,
        autoAttendancePrompt: byId('mp-autoprompt').checked,
        promptLeadMinutes: Number(byId('mp-lead').value)
      };
      runBtn(btn, { busy: 'Saving Preferences…', done: 'Saved Preferences' }, function () {
        return request('PUT', '/api/profile/me', prefs).then(function (r) {
          announce({ preferences: (r && r.preferences) || prefs });
          toast('Attendance preferences saved.', 'success');
          return r;
        });
      }).catch(function () { toast('We couldn’t save your preferences just now. Try again.', 'error'); });
    },
    addSubject: function () {
      var id = byId('mp-subject').value;
      var subject = state.catalog.find(function (c) { return String(c._id) === id; });
      if (!subject || state.strong.length >= MAX_STRONG) return;
      state.strong.push(subject);
      renderSubjects();
    },
    saveSubjects: function (btn) {
      if (!state.ready) { toast('Subjects are still loading', 'warn'); return; }
      runBtn(btn, { busy: 'Saving Strong Subjects…', done: 'Saved Strong Subjects' }, function () {
        return request('PUT', '/api/profile/strong-subjects', { subjectIds: state.strong.map(idOf) }).then(function (r) {
          toast('Strong subjects updated.', 'success');
          return r;
        });
      }).catch(function (err) { toast(err.message || 'Saving your strong subjects didn’t work. Check your connection and try again.', 'error'); });
    },
    sendSlots: function (btn) {
      if (!state.picked.length && !state.dropped.length) return;
      var reason = byId('mp-reason').value.trim();
      if (state.picked.length && !reason) { toast('Write a short reason for your HOD.', 'warn'); byId('mp-reason').focus(); return; }
      runBtn(btn, { busy: 'Sending…', done: 'Sent', onDone: function () { renderSlots(); } }, function () {
        return saveSlots(reason).then(function (res) {
          byId('mp-reason').value = '';
          toast(res.message, 'success');
          return res;
        });
      }).catch(function (err) { toast(err.message || 'We couldn’t send the slots just now. Try again.', 'error'); });
    }
  };

  function updatePasswordStrength() {
    var inp = byId('mp-pw-new');
    var bar = $('pwStrength');
    if (!inp || !bar) return;
    var val = inp.value || '';
    if (bar.parentElement) bar.parentElement.classList.toggle('is-visible', val.length > 0);
    var score = 0;
    if (val.length >= 6) score++;
    if (val.length >= 10) score++;
    if (/[A-Z]/.test(val) && /[a-z]/.test(val)) score++;
    if (/[0-9]/.test(val) && /[^A-Za-z0-9]/.test(val)) score++;
    var widths = ['0%', '28%', '54%', '78%', '100%'];
    var colors = ['transparent', '#dc2626', '#d97706', '#2e7d32', '#16a34a'];
    bar.style.width = widths[score];
    bar.style.background = colors[score];
  }

  function clearPassword() {
    ['mp-pw-cur', 'mp-pw-new', 'mp-pw-conf'].forEach(function (id) {
      var el = byId(id);
      if (el) { el.value = ''; el.type = 'password'; }
    });
    updatePasswordStrength();
    var pwErr = $('pwError');
    if (pwErr) pwErr.hidden = true;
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
    runBtn(pwBtn, { busy: 'Changing Password…', done: 'Changed Password' }, function () {
      return request('POST', '/api/auth/change-password', { currentPassword: current, newPassword: next }).then(function (r) {
        clearPassword();
        sessionStorage.setItem('eams_mustChangePw', '0');
        toast('Password updated successfully.', 'success');
        return r;
      });
    }).catch(function (err) {
      fail(err.message);
      toast('Your password change wasn’t saved. Check your current password and try again.', 'error');
    });
  }

  function mount(root) {
    state.root = root;
    state.ready = false;
    root.classList.add('muster-profile');
    root.innerHTML = TEMPLATE; // static markup only, no data

    root.addEventListener('click', function (e) {
      var eyeBtn = e.target.closest('[data-pw-toggle]');
      if (eyeBtn) {
        var targetInp = byId(eyeBtn.getAttribute('data-pw-toggle'));
        if (targetInp) {
          var showPw = targetInp.type === 'password';
          targetInp.type = showPw ? 'text' : 'password';
          eyeBtn.setAttribute('aria-pressed', String(showPw));
        }
        return;
      }
      var button = e.target.closest('[data-act]');
      if (button && actions[button.getAttribute('data-act')]) actions[button.getAttribute('data-act')](button);
    });

    root.addEventListener('input', function (e) {
      if (e.target && e.target.id === 'mp-sc-label') updateShortcutDesignerUI();
      if (e.target && e.target.id === 'mp-pw-new') updatePasswordStrength();
    });

    root.addEventListener('change', function (e) {
      if (e.target && e.target.id === 'mp-sc-page') updateShortcutDesignerUI();
    });

    $('pwForm').addEventListener('submit', function (e) { e.preventDefault(); changePassword(); });
  }

  function show(containerId, options) {
    var root = document.getElementById(containerId);
    if (!root) return Promise.resolve();
    state.options = options || {};
    // A page may have put a loading skeleton in place of the layout since the last visit
    if (state.root !== root || !root.querySelector('[data-pf="nameEdit"]')) mount(root);
    $('nameEdit').hidden = !state.options.editName;
    clearPassword();
    if (window.MusterRecentLogins) window.MusterRecentLogins.show($('logins'));
    return load();
  }

  window.MusterProfile = { show: show };
})();
