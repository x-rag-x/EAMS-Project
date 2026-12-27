/**
 * public/js/pages/admin.roles.js
 * Executive Roles & Access Management Module
 * Single Source of Truth for Institutional Leaders, Department Roles, Class Advisors, and Wardens.
 */

(function (window, document) {
  'use strict';

  var _rolesState = {
    departments: [],
    filter: 'all',
    search: '',
    currentTab: 'departments',
    activeDeptId: null,
    activeDeptData: null,
    activeAdvisorsClasses: [],
    activeAdvisorsDept: null,
    targetRole: null,
    targetScopeId: null,
    targetScopeLabel: '',
    targetContextSub: '',
    expectedCurrentTeacherId: null,
    expectedCurrentTeacherName: '',
    selectedTeacherId: null,
    pickerRequestSeq: 0,
    pickerSubmitting: false,
    wardens: [],
    history: [],
    eligibleStaff: []
  };

  function getToken() {
    return sessionStorage.getItem('eams_token') || '';
  }

  function isCurrentUserSudo() {
    try {
      if (typeof window.isSudoAdmin === 'function') {
        var user = JSON.parse(sessionStorage.getItem('eams_user') || '{}');
        if (window.isSudoAdmin(user)) return true;
      }
      var access = JSON.parse(sessionStorage.getItem('eams_access') || '{}');
      if (access && access.flags && access.flags.isSudo) return true;
      if (access && access.tier === 'sudoAdmin') return true;
      var user = JSON.parse(sessionStorage.getItem('eams_user') || '{}');
      return Boolean(user && (user.isSudoAdmin || user.role === 'sudo' || user.accessRole === 'sudoAdmin'));
    } catch (e) {
      return false;
    }
  }

  function isSudoAdmin() {
    return isCurrentUserSudo();
  }

  function isCurrentUserSuperAdmin() {
    try {
      if (typeof window.isCurrentUserSuperAdmin === 'function') {
        return window.isCurrentUserSuperAdmin();
      }
      var access = JSON.parse(sessionStorage.getItem('eams_access') || '{}');
      if (access && access.flags && access.flags.isSuper) return true;
      if (access && (access.tier === 'superAdmin' || access.accessRole === 'superAdmin')) return true;
      var user = JSON.parse(sessionStorage.getItem('eams_user') || '{}');
      return Boolean(user && user.isSuperAdmin);
    } catch (e) {
      return false;
    }
  }

  var MDG_PAGE_SETTING_MAP = {
    manage: 'pageManage',
    timetable: 'pageTimeTable',
    bulk: 'pageBulk',
    export: 'pageExport',
    control: 'pageControl',
    rooms: 'pageRooms',
    logs: 'pageLogs',
    hostel: 'pageHostel',
    trust: 'pageTrust',
    students: 'pageStudents',
    teachers: 'pageTeachers',
    controller: 'pageController'
  };

  function isPublicPageHidden(settingKey) {
    if (!settingKey) return false;
    var pub = window._pubSettings || (window.DB && DB.get('settings') && DB.get('settings').pages ? { pages: DB.get('settings').pages } : null);
    var raw = pub && pub.pages ? pub.pages[settingKey] : undefined;
    if (raw === undefined && window.Guard && typeof window.Guard.isPageHidden === 'function') {
      return window.Guard.isPageHidden(settingKey);
    }
    return raw === false || String(raw || '').toLowerCase() === 'hidden';
  }

  function syncGrantModalPageOptions() {
    document.querySelectorAll('.mdg-page-chk').forEach(function (chk) {
      var settingKey = MDG_PAGE_SETTING_MAP[chk.value];
      var hidden = isPublicPageHidden(settingKey);
      var lbl = chk.closest('label');
      if (hidden) {
        chk.checked = false;
        chk.disabled = true;
        if (lbl) {
          lbl.hidden = true;
          lbl.style.display = 'none';
        }
      } else {
        chk.disabled = false;
        if (lbl) {
          lbl.hidden = false;
          lbl.style.display = 'flex';
        }
      }
    });
    var singleSel = document.getElementById('mdg-page-select');
    if (singleSel && singleSel.options) {
      Array.prototype.forEach.call(singleSel.options, function (opt) {
        var settingKey = MDG_PAGE_SETTING_MAP[opt.value];
        var hidden = isPublicPageHidden(settingKey);
        opt.hidden = hidden;
        opt.disabled = hidden;
        if (hidden && opt.selected) opt.selected = false;
      });
    }
  }

  function getHostelPortalState() {
    var pub = window._pubSettings || (window.DB && DB.get('settings') && DB.get('settings').pages ? { pages: DB.get('settings').pages } : null);
    var pageHostel = (pub && pub.pages && pub.pages.pageHostel !== undefined) ? pub.pages.pageHostel : (window._pubSettings ? 'enabled' : 'hidden');
    var norm = String(pageHostel).toLowerCase();
    if (norm === 'hidden' || pageHostel === false) return 'hidden';
    if (norm === 'disabled') return 'disabled';
    return 'enabled';
  }

  function applyWardenTabState(wardenBtn, hostelState) {
    if (!wardenBtn) return;
    var isDisabled = hostelState === 'disabled';
    wardenBtn.classList.toggle('is-disabled', isDisabled);
    wardenBtn.setAttribute('aria-disabled', isDisabled ? 'true' : 'false');
    wardenBtn.title = isDisabled ? 'Hostel & Warden portal is currently disabled in Pages & Portal Access Control.' : '';
    var badge = document.getElementById('badge-wardens-disabled');
    if (badge) badge.style.display = isDisabled ? 'inline-flex' : 'none';
  }

  function updateExecutiveRolesTabVisibility() {
    var isSudo = isCurrentUserSudo();
    var isSuper = isCurrentUserSuperAdmin();
    var canRolesTab = (window.Guard && typeof window.Guard.canTab === 'function') ? window.Guard.canTab('admin', 'roles') : false;
    var wardenBtn = document.getElementById('rtab-btn-wardens');
    var reqBtn = document.getElementById('rtab-btn-requests');
    var portalAdminsBtn = document.getElementById('rtab-btn-portal-admins');
    var wardenSec = document.getElementById('role-sec-wardens');
    var reqSec = document.getElementById('role-sec-requests');
    var portalAdminsSec = document.getElementById('role-sec-portal-admins');

    if (!window._pubSettings && typeof fetch === 'function') {
      fetch('/api/settings/public?_t=' + Date.now(), { cache: 'no-store' })
        .then(function(r) { return r.json(); })
        .then(function(pub) {
          window._pubSettings = pub;
          if (window.Guard && typeof window.Guard.applyHiddenPagePolicies === 'function') {
            window.Guard.applyHiddenPagePolicies(pub);
          }
          updateExecutiveRolesTabVisibility();
        })
        .catch(function() {});
    }

    var hostelState = getHostelPortalState();
    var isHostelHidden = hostelState === 'hidden';
    var isHostelDisabled = hostelState === 'disabled';

    if (!isSudo || isHostelHidden) {
      if (wardenBtn) {
        wardenBtn.hidden = true;
        wardenBtn.style.display = 'none';
      }
      if (wardenSec) {
        wardenSec.hidden = true;
        wardenSec.style.display = 'none';
      }
      applyWardenTabState(wardenBtn, 'enabled');
    } else {
      if (wardenBtn) {
        wardenBtn.hidden = false;
        wardenBtn.style.display = '';
      }
      applyWardenTabState(wardenBtn, hostelState);
      if (isHostelDisabled && wardenSec) {
        wardenSec.hidden = true;
        wardenSec.style.display = 'none';
      } else if (wardenSec) {
        wardenSec.hidden = false;
      }
    }

    if (!isSudo) {
      if (reqBtn) {
        reqBtn.hidden = true;
        reqBtn.style.display = 'none';
      }
      if (reqSec) {
        reqSec.hidden = true;
        reqSec.style.display = 'none';
      }
    } else {
      if (reqBtn) {
        reqBtn.hidden = false;
        reqBtn.style.display = '';
      }
      if (reqSec) reqSec.hidden = false;
    }

    if (portalAdminsBtn) {
      var showPortalAdmins = Boolean(isSudo || isSuper || canRolesTab);
      portalAdminsBtn.hidden = !showPortalAdmins;
      portalAdminsBtn.style.display = showPortalAdmins ? '' : 'none';
    }
    if (!(isSudo || isSuper || canRolesTab) && portalAdminsSec) {
      portalAdminsSec.hidden = true;
      portalAdminsSec.style.display = 'none';
    } else if (portalAdminsSec) {
      portalAdminsSec.hidden = false;
    }

    if (((!isSudo || isHostelHidden || isHostelDisabled) && _rolesState.currentTab === 'wardens') ||
        (!isSudo && _rolesState.currentTab === 'requests') ||
        (!(isSudo || isSuper || canRolesTab) && _rolesState.currentTab === 'portal-admins')) {
      switchExecutiveTab('departments');
      return;
    }

    if (typeof updateExecutiveTabIndicator === 'function') {
      updateExecutiveTabIndicator(false);
    }
  }

  function getCurrentUserDeptId() {
    try {
      var access = JSON.parse(sessionStorage.getItem('eams_access') || '{}');
      if (access && access.pages && access.pages.admin && access.pages.admin.deptId) {
        return String(access.pages.admin.deptId);
      }
      var user = JSON.parse(sessionStorage.getItem('eams_user') || '{}');
      return user.deptId ? String(user.deptId) : null;
    } catch (e) {
      return null;
    }
  }

  function apiCall(url, options) {
    options = options || {};
    var headers = options.headers || {};
    headers['Authorization'] = 'Bearer ' + getToken();
    headers['Accept'] = 'application/json';
    if (options.body && typeof options.body === 'object' && !(options.body instanceof FormData)) {
      headers['Content-Type'] = 'application/json';
      options.body = JSON.stringify(options.body);
    }
    options.headers = headers;

    return fetch(url, options).then(function (res) {
      return res.json().then(function (data) {
        if (!res.ok) {
          var err = new Error(data.error || 'Request failed with status ' + res.status);
          err.status = res.status;
          err.code = data.code;
          err.data = data;
          throw err;
        }
        return data;
      });
    });
  }

  // ── OVERVIEW & CARDS ──

  function _rolesSkeletonCards(count) {
    var cards = [];
    for (var i = 0; i < (count || 6); i++) {
      cards.push(
        '<div class="ui-skeleton-card" aria-hidden="true">'
        + '<div class="ui-skeleton-header">'
        + '<div class="ui-skeleton ui-skeleton-avatar"></div>'
        + '<div style="flex:1;min-width:0;">'
        + '<div class="ui-skeleton ui-skeleton-title" style="width:' + (64 + (i % 3) * 10) + '%;"></div>'
        + '<div class="ui-skeleton ui-skeleton-line" style="width:' + (40 + (i % 2) * 15) + '%;"></div>'
        + '</div>'
        + '</div>'
        + '<div class="ui-skeleton-pills">'
        + '<div class="ui-skeleton ui-skeleton-pill"></div>'
        + '<div class="ui-skeleton ui-skeleton-pill"></div>'
        + '</div>'
        + '<div class="ui-skeleton ui-skeleton-btn"></div>'
        + '</div>'
      );
    }
    return '<div class="ui-skeleton-grid" style="grid-column:1/-1;" aria-busy="true" aria-label="Loading">' + cards.join('') + '</div>';
  }

  function _rolesSkeletonList(count) {
    var rows = [];
    for (var i = 0; i < (count || 5); i++) {
      rows.push(
        '<div class="ui-skeleton-row" aria-hidden="true">'
        + '<div class="ui-skeleton ui-skeleton-avatar" style="width:36px;height:36px;"></div>'
        + '<div style="flex:1;min-width:0;">'
        + '<div class="ui-skeleton ui-skeleton-title" style="width:' + (42 + (i % 3) * 12) + '%;height:13px;"></div>'
        + '<div class="ui-skeleton ui-skeleton-line" style="width:' + (26 + (i % 2) * 10) + '%;height:10px;"></div>'
        + '</div>'
        + '<div class="ui-skeleton ui-skeleton-line" style="width:80px;height:26px;border-radius:8px;"></div>'
        + '</div>'
      );
    }
    return '<div class="ui-skeleton-list" aria-busy="true" aria-label="Loading">' + rows.join('') + '</div>';
  }

  function loadExecutiveRolesOverview() {
    var btn = (typeof event !== 'undefined' && event && event.type === 'click' && event.target && event.target.closest)
      ? event.target.closest('button[onclick*="loadExecutiveRolesOverview"]')
      : null;
    updateExecutiveRolesTabVisibility();
    var gridEl = document.getElementById('roles-dept-grid');
    if (gridEl) {
      gridEl.innerHTML = _rolesSkeletonCards(6);
    }

    return withBtn(btn, { busy: 'Refreshing…', done: 'Refreshed' }, function () {
      return apiCall('/api/roles/overview')
        .then(function (data) {
          _rolesState.departments = Array.isArray(data) ? data : [];
          renderDepartmentCards();
          setTimeout(function () { updateExecutiveTabIndicator(false); }, 30);

          // ── SYNC HOD STATE INTO LOCAL DEPTS FOR DEPARTMENT CARDS ──
          if (Array.isArray(data) && typeof DB !== 'undefined') {
            var localDepts = DB.get('depts') || [];
            var changed = false;
            data.forEach(function (rd) {
              var ld = localDepts.find(function (x) { return String(x._id) === String(rd._id); });
              if (ld) {
                var newHodName = rd.hod ? rd.hod.name : '';
                var newHodId = rd.hod ? rd.hod.teacherId : null;
                if (ld.hodName !== newHodName || String(ld.hodId || '') !== String(newHodId || '')) {
                  ld.hodName = newHodName;
                  ld.hodId = newHodId;
                  changed = true;
                }
              }
            });
            if (changed && window._currentPage === 'depts' && typeof renderDepartments === 'function') {
              renderDepartments();
            }
          }
          return data;
        });
    }).catch(function (err) {
      console.error('[loadExecutiveRolesOverview error]:', err);
      if (gridEl) {
        gridEl.innerHTML = '<div style="grid-column:1/-1;text-align:center;padding:40px;color:#ef4444;"><re-icon icon="alert-circle" size="24"></re-icon><div style="margin-top:8px;">Unable to load roles and access right now.</div></div>';
      }
      if (typeof window.dbToast === 'function') window.dbToast('Loading roles and access didn’t work. Give it another try.', 'error');
    });
  }

    function getInitials(name) {
    if (!name) return '??';
    var parts = String(name).trim().split(/\s+/).filter(Boolean);
    if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
    return (parts[0][0] + parts[parts.length - 1][0]).toUpperCase();
  }

  function updateExecutiveTabIndicator(animate) {
    var switcher = document.getElementById('exec-roles-switcher');
    if (!switcher) return;
    var ind = document.getElementById('exec-tab-ind');
    if (!ind) return;
    var actBtn = switcher.querySelector('.exec-tab-btn.act') || switcher.querySelector('.tab.act');
    if (!actBtn || actBtn.offsetWidth === 0) return;

    var x = actBtn.offsetLeft;
    var w = actBtn.offsetWidth;

    if (animate === false) {
      ind.classList.add('no-anim');
    } else {
      ind.classList.remove('no-anim');
    }

    ind.style.transform = 'translateX(' + x + 'px)';
    ind.style.width = w + 'px';

    if (animate === false) {
      void ind.offsetWidth;
      requestAnimationFrame(function () {
        ind.classList.remove('no-anim');
      });
    }
  }
  window.updateExecutiveTabIndicator = updateExecutiveTabIndicator;

  window.addEventListener('resize', function () {
    updateExecutiveTabIndicator(false);
  });

  function renderExecutiveCard(d) {
    var isSupporting = (d.category === 'supporting' || d.category === 'service') ||
      ['MAB', 'PHY', 'CHY', 'ENG', 'S&H', 'MATH', 'MATHS'].includes(String(d.code || '').toUpperCase()) ||
      /mathematics|physics|chemistry|humanities/i.test(String(d.name || ''));
    var totalAdv = d.advisors ? d.advisors.total : 0;
    var assignedAdv = d.advisors ? d.advisors.assigned : 0;
    var secAdv = d.advisors ? (d.advisors.secondaryAssigned || 0) : 0;
    var openAdv = d.advisors ? d.advisors.open : 0;

    var reqRoles = ['hod', 'superAdmin', 'ttCoordinator'];
    var filledCount = 0;
    if (d.hod) filledCount++;
    if (d.superAdmin) filledCount++;
    if (d.ttCoordinator) filledCount++;

    var isComplete = (filledCount === reqRoles.length);
    var barsHtml = reqRoles.map(function (r, idx) {
      var isFilled = (idx === 0 && d.hod) || (idx === 1 && d.superAdmin) || (idx === 2 && d.ttCoordinator);
      return '<i class="' + (isFilled ? 'on' : '') + '"></i>';
    }).join('');

    var coverageHtml = '' +
      '<div class="cv' + (isComplete ? '' : ' w') + '">' +
        '<div>' + barsHtml + '</div>' +
        filledCount + ' of ' + reqRoles.length + ' roles filled' +
      '</div>';

    var hodHtml = d.hod
      ? '<span class="as"><span class="pp"><i>' + escapeHtml(getInitials(d.hod.name)) + '</i><b>' + escapeHtml(d.hod.name) + '</b></span></span>'
      : '<span class="as"><span class="wn"><svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 3l10 18H2z"></path><path d="M12 10v5M12 18h.01"></path></svg> Unassigned</span><button type="button" class="ad" onclick="openManagePrivilegesDrawer(\'' + d._id + '\', \'hod\')">Assign</button></span>';

    var secHodHtml = d.secondaryHod
      ? '<div class="rw card-role-row"><i class="ri"><svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 8l4 4 5-7 5 7 4-4-2 11H5z"></path></svg></i><span class="rl role-lbl">Sec. HOD</span><span class="as"><span class="pp"><i>' + escapeHtml(getInitials(d.secondaryHod.name)) + '</i><b style="color:var(--pri,#1b5e20);">' + escapeHtml(d.secondaryHod.name) + '</b></span></span></div>'
      : '';

    var superHtml = d.superAdmin
      ? '<span class="as"><span class="pp"><i>' + escapeHtml(getInitials(d.superAdmin.name)) + '</i><b>' + escapeHtml(d.superAdmin.name) + '</b></span></span>'
      : '<span class="as"><span class="wn"><svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 3l10 18H2z"></path><path d="M12 10v5M12 18h.01"></path></svg> Unassigned</span><button type="button" class="ad" onclick="openManagePrivilegesDrawer(\'' + d._id + '\', \'superAdmin\')">Assign</button></span>';

    var ttVal = d.ttCoordinator
      ? '<span class="as"><span class="pp"><i>' + escapeHtml(getInitials(d.ttCoordinator.name)) + '</i><b>' + escapeHtml(d.ttCoordinator.name) + '</b></span></span>'
      : '<span class="as"><span class="wn"><svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 3l10 18H2z"></path><path d="M12 10v5M12 18h.01"></path></svg> Unassigned</span><button type="button" class="ad" onclick="openManagePrivilegesDrawer(\'' + d._id + '\', \'ttCoordinator\')">Assign</button></span>';
    var ttHtml = '<div class="rw card-role-row"><i class="ri"><svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="4" y="5" width="16" height="15" rx="2"></rect><path d="M4 10h16M9 3v4M15 3v4"></path></svg></i><span class="rl role-lbl">TT Coord.</span>' + ttVal + '</div>';

    var secTtHtml = d.secondaryTtCoordinator
      ? '<div class="rw card-role-row"><i class="ri"><svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="4" y="5" width="16" height="15" rx="2"></rect><path d="M4 10h16M9 3v4M15 3v4"></path></svg></i><span class="rl role-lbl">Sec. TTC</span><span class="as"><span class="pp"><i>' + escapeHtml(getInitials(d.secondaryTtCoordinator.name)) + '</i><b style="color:var(--pri,#1b5e20);">' + escapeHtml(d.secondaryTtCoordinator.name) + '</b></span></span></div>'
      : '';

    var actingHtml = '';
    if (d.actingHod && d.actingHod.name) {
      actingHtml = '<div class="rw card-role-row acting-row" style="background:#fffbeb;border-radius:10px;padding:8px 12px;margin:4px 0;"><i class="ri" style="background:#fef3c7;color:#b45309;"><svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="10"></circle><polyline points="12 6 12 12 16 14"></polyline></svg></i><span class="rl role-lbl" style="color:#b45309;font-weight:600;">Acting HOD</span><span class="as"><span class="wn" style="background:#fef3c7;border-color:#fde68a;color:#92400e;font-weight:600;">' + escapeHtml(d.actingHod.name) + ' (Active)</span></span></div>';
    }

    var advisorsRow = '';
    if (totalAdv > 0) {
      var advVal = assignedAdv + ' / ' + totalAdv + ' assigned' +
        (secAdv > 0 ? ' · ' + secAdv + ' dual' : '') +
        (openAdv > 0 ? ' · <span class="wn" style="padding:2px 8px;font-size:11px;">⚠ ' + openAdv + ' open</span>' : '');
      advisorsRow = '<div class="rw card-role-row"><i class="ri"><svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="9" cy="8" r="4"></circle><path d="M2 21c0-4 3-6 7-6s7 2 7 6M17 11a4 4 0 0 0 0-7"></path></svg></i><span class="rl role-lbl">Advisors</span><span class="as" style="font-size:13px;font-weight:500;color:#33463a;">' + advVal + '</span></div>';
    }

    var supportingBanner = '';
    if (isSupporting) {
      supportingBanner = '<div class="sv"><svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M5 12h14M13 6l6 6-6 6"></path></svg> Serves programme departments <i>CSE</i> <i>ECE</i> <i>MECH</i></div>';
    }

    var metaPills = '<span>' + escapeHtml(d.threeLetterCode || d.code) + (d.number ? ' · ' + escapeHtml(d.number) : '') + '</span>' +
      '<span><svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="9" cy="8" r="4"></circle><path d="M2 21c0-4 3-6 7-6s7 2 7 6M17 11a4 4 0 0 0 0-7"></path></svg> ' + (d.staffCount || 0) + ' staff</span>' +
      (!isSupporting && d.classCount ? '<span><svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3" y="4" width="18" height="16" rx="2"></rect><path d="M3 10h18"></path></svg> ' + d.classCount + ' classes</span>' : '');

    var advisorsBtn = (!isSupporting || totalAdv > 0)
      ? '<button type="button" class="bt btn-sm btn-out" onclick="openManageAdvisorsDrawer(\'' + d._id + '\')"><svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="9" cy="8" r="4"></circle><path d="M2 21c0-4 3-6 7-6s7 2 7 6M17 11a4 4 0 0 0 0-7"></path></svg> Manage Advisors</button>'
      : '';

    return '' +
      '<article class="ec dept-role-card' + (isSupporting ? ' sp' : '') + '" id="dcard-' + d._id + '">' +
        '<div class="hd card-top">' +
          '<i class="ib"><svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 21V5l8-3v19M12 9h8v12M2 21h20M8 8h1M8 12h1M8 16h1"></path></svg></i>' +
          '<div>' +
            '<small class="ey">' + (isSupporting ? 'SERVICE DEPARTMENT' : 'PROGRAMME DEPARTMENT') + '</small>' +
            '<h3 class="dept-name">' + escapeHtml(d.name) + '</h3>' +
          '</div>' +
        '</div>' +
        '<div class="mt dept-sub">' + metaPills + '</div>' +
        coverageHtml +
        '<div class="rs card-body-roles">' +
          '<div class="rw card-role-row"><i class="ri"><svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 8l4 4 5-7 5 7 4-4-2 11H5z"></path></svg></i><span class="rl role-lbl">HOD</span>' + hodHtml + '</div>' +
          secHodHtml +
          '<div class="rw card-role-row"><i class="ri"><svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 3l8 3v6c0 5-3.5 8-8 9-4.5-1-8-4-8-9V6z"></path></svg></i><span class="rl role-lbl">Super Admin</span>' + superHtml + '</div>' +
          ttHtml +
          secTtHtml +
          advisorsRow +
          actingHtml +
        '</div>' +
        supportingBanner +
        '<div class="ft card-actions">' +
          '<button type="button" class="bt p btn-sm btn-pri" onclick="openManagePrivilegesDrawer(\'' + d._id + '\')"><svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="8" cy="15" r="4"></circle><path d="M11 12l9-9M16 7l3 3"></path></svg> Manage Privileges</button>' +
          advisorsBtn +
        '</div>' +
      '</article>';
  }

  function renderDepartmentCards() {
    var gridEl = document.getElementById('roles-dept-grid');
    if (!gridEl) return;

    var depts = _rolesState.departments || [];
    var search = (_rolesState.search || '').toLowerCase().trim();
    var filter = _rolesState.filter || 'all';

    var filtered = depts.filter(function (d) {
      if (search) {
        var matchName = (d.name || '').toLowerCase().includes(search);
        var matchCode = (d.code || '').toLowerCase().includes(search);
        var matchNum = (d.number || '').toLowerCase().includes(search);
        if (!matchName && !matchCode && !matchNum) return false;
      }
      if (filter === 'missing-hod') return !d.hod;
      if (filter === 'missing-super') return !d.superAdmin;
      if (filter === 'open-advisors') return d.advisors && d.advisors.open > 0;
      return true;
    });

    if (filtered.length === 0) {
      gridEl.innerHTML = '<div style="grid-column:1/-1;text-align:center;padding:48px 24px;color:var(--tmu);background:#fff;border-radius:18px;border:1px solid #d9e6d6;"><re-icon icon="search" size="32" style="opacity:0.35;margin-bottom:12px;"></re-icon><div style="font-size:15px;font-weight:600;color:#14281c;">No departments matching current search or filters.</div><div style="font-size:13px;color:#5f7264;margin-top:4px;">Try clearing search keywords or selecting another filter.</div></div>';
      return;
    }

    gridEl.innerHTML = filtered.map(renderExecutiveCard).join('');
  }

  function filterExecutiveCards() {
    var searchInput = document.getElementById('roles-search-input');
    _rolesState.search = searchInput ? searchInput.value : '';
    renderDepartmentCards();
  }

  function setExecutiveFilter(filter) {
    _rolesState.filter = filter || 'all';
    ['all', 'missing-hod', 'missing-super', 'open-advisors'].forEach(function (f) {
      var btn = document.getElementById('rchip-' + f);
      if (btn) btn.classList.toggle('act', f === _rolesState.filter);
    });
    renderDepartmentCards();
  }

  var _portalAdminsCache = [];
  var _teachersForPortalAdmin = [];
  var _pamEventsBound = false;
  var _paSearchTimer = null;
  var _paDefaultPreviewCount = 25;
  var _paState = {
    view: 'people',
    data: null,
    pages: [],
    departments: [],
    summary: null,
    pageFilter: '',
    deptFilter: '',
    catFilter: '',
    search: '',
    collapsed: {},
    expandedUsers: {}
  };

  try {
    var savedPaView = (typeof sessionStorage !== 'undefined' && sessionStorage.getItem)
      ? sessionStorage.getItem('muster_pa_view')
      : '';
    if (['people', 'table', 'normal'].indexOf(savedPaView) !== -1) _paState.view = savedPaView;
  } catch (e) {}

  var PA_PAGE_ICONS = {
    admin: 'shield',
    manage: 'calendar',
    control: 'shield-halved',
    settings: 'settings',
    bulk: 'upload',
    export: 'download',
    logs: 'file-text',
    rooms: 'building2',
    timetable: 'calendar-days',
    'timetable-share': 'eye',
    controller: 'lock',
    teacher: 'users',
    selector: 'grid',
    hostel: 'home',
    student: 'users',
    attendance: 'clipboard-list',
    board: 'monitor'
  };

  var PA_STATUS_LABELS = {
    enabled: 'Enabled',
    disabled: 'Disabled',
    readonly: 'Read-only',
    maintenance: 'Maintenance',
    hidden: 'Hidden'
  };

  var PA_NON_SUDO_DELEGABLE = ['admin', 'manage', 'export', 'timetable'];

  var PA_ACTION_LABELS = {
    view: 'View',
    create: 'Create',
    edit: 'Edit',
    delete: 'Delete',
    export: 'Export',
    download: 'Download',
    assign: 'Assign',
    change: 'Change',
    approve: 'Approve',
    publish: 'Publish'
  };

  var PA_GRANTABLE_PAGES = [
    {
      key: 'admin',
      name: 'Admin Dashboard',
      route: '/admin',
      category: 'management',
      desc: 'Departments, structure, students, faculty, roles, reports, logs, trust & grievances.',
      tabs: [
        ['dash', 'Dashboard'],
        ['depts', 'Departments'],
        ['struct', 'Structure'],
        ['students', 'Students'],
        ['teachers', 'Teachers'],
        ['roles', 'Roles & Access'],
        ['reports', 'Reports'],
        ['logs', 'Logs'],
        ['trust', 'Trust & Devices'],
        ['grievance', 'Grievances']
      ],
      actions: ['view', 'create', 'edit', 'delete', 'assign', 'export']
    },
    {
      key: 'manage',
      name: 'Manage Portal',
      route: '/manage',
      category: 'management',
      desc: 'Overview, college calendar days, exams, subjects manager & academic years.',
      tabs: [
        ['overview', 'Overview'],
        ['calendar', 'College Days'],
        ['exam', 'Exam Schedule'],
        ['subjects', 'Subjects Manager'],
        ['years', 'Academic Years']
      ],
      actions: ['view', 'create', 'edit', 'export', 'change', 'publish']
    },
    {
      key: 'control',
      name: 'Control Panel',
      route: '/control',
      category: 'system',
      desc: 'System overview, user grid, broadcasts, backups, recycle bin, archive & data health.',
      tabs: [
        ['overview', 'Overview'],
        ['usergrid', 'User Grid'],
        ['broadcasts', 'Broadcasts'],
        ['data-safety', 'Data Safety'],
        ['data', 'Data'],
        ['backup', 'Backup'],
        ['drive', 'Drive Sync'],
        ['undo', 'Undo'],
        ['maintenance', 'Maintenance'],
        ['recycle-bin', 'Recycle Bin'],
        ['archive', 'Archive'],
        ['data-health', 'Data Health']
      ],
      actions: ['view', 'create', 'edit', 'delete', 'export', 'change']
    },
    {
      key: 'bulk',
      name: 'Bulk Upload',
      route: '/bulk',
      category: 'operations',
      desc: 'Batch import departments, teachers, classes, subjects, students & restore.',
      tabs: [
        ['dept', 'Departments'],
        ['teacher', 'Teachers'],
        ['class', 'Classes'],
        ['subject', 'Subjects'],
        ['student', 'Students'],
        ['restore', 'Restore']
      ],
      actions: ['view', 'create', 'approve']
    },
    {
      key: 'export',
      name: 'Export Center',
      route: '/export',
      category: 'operations',
      desc: 'Generate and download student, class, teacher, dept, timetable & scheduled exports.',
      tabs: [
        ['dash', 'Dashboard'],
        ['student', 'Students'],
        ['class', 'Classes'],
        ['subject', 'Subjects'],
        ['teacher', 'Teachers'],
        ['dept', 'Departments'],
        ['bulk', 'Bulk'],
        ['tt', 'Timetable'],
        ['scheduled', 'Scheduled'],
        ['templates', 'Templates'],
        ['history', 'History'],
        ['authorize', 'Authorize']
      ],
      actions: ['view', 'create', 'export', 'download']
    },
    {
      key: 'logs',
      name: 'Activity Logs',
      route: '/logs',
      category: 'system',
      desc: 'Audit overview, security, system, auth, user, attendance, export & error logs.',
      tabs: [
        ['overview', 'Overview'],
        ['security', 'Security'],
        ['system', 'System'],
        ['auth', 'Auth'],
        ['user', 'User'],
        ['attendance', 'Attendance'],
        ['export', 'Export'],
        ['error', 'Error']
      ],
      actions: ['view', 'edit', 'export']
    },
    {
      key: 'rooms',
      name: 'Room & Board Manager',
      route: '/rooms',
      category: 'operations',
      desc: 'Hall explorer, smart boards, maintenance & room audit.',
      tabs: [
        ['explorer', 'Explorer'],
        ['boards', 'Smart Boards'],
        ['maintenance', 'Maintenance'],
        ['audit', 'Audit']
      ],
      actions: ['view', 'create', 'edit', 'export', 'change', 'publish']
    },
    {
      key: 'settings',
      name: 'System Settings',
      route: '/settings',
      category: 'system',
      desc: 'Institution, pages, attendance, models, academic, security, broadcast & trust settings.',
      tabs: [
        ['institution', 'Institution'],
        ['pages', 'Pages'],
        ['attendance', 'Attendance'],
        ['models', 'Models'],
        ['academic', 'Academic'],
        ['security', 'Security'],
        ['broadcast', 'Broadcast'],
        ['history', 'History'],
        ['advanced', 'Advanced'],
        ['trust', 'Trust & Devices']
      ],
      actions: ['view', 'create', 'edit', 'change', 'publish']
    },
    {
      key: 'timetable',
      name: 'Timetable Manager',
      route: '/timetable',
      category: 'academic',
      desc: 'Workspaces, grid, editor, workload, faculty, free hours, rooms, approvals & rulebook.',
      tabs: [
        ['dashboard', 'Dashboard'],
        ['production', 'Production'],
        ['grid', 'Grid'],
        ['editor', 'Editor'],
        ['workload', 'Workload'],
        ['faculty', 'Faculty'],
        ['free', 'Free Slots'],
        ['rooms', 'Rooms'],
        ['exports', 'Exports'],
        ['approvals', 'Approvals'],
        ['subjects', 'Subjects'],
        ['history', 'History'],
        ['attendance', 'Attendance'],
        ['rulebook', 'Rulebook']
      ],
      actions: ['view', 'create', 'edit', 'delete', 'export', 'change', 'approve', 'publish']
    }
  ];

  var _pamModalState = {
    mode: 'create',
    editGrantId: '',
    editTeacherId: '',
    editPageKey: '',
    expanded: {},
    pages: {}
  };

  function paFormatDate(val) {
    if (!val) return '';
    try {
      var d = new Date(val);
      if (isNaN(d.getTime())) return '';
      return d.toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric' });
    } catch (e) {
      return '';
    }
  }

  function paSyncViewToggle() {
    var wrap = document.getElementById('pa-view-toggle');
    if (!wrap) return;
    var card = wrap.closest('.pa-shell-card');
    if (card) card.classList.toggle('is-people', _paState.view === 'people');
    ['people', 'normal', 'table'].forEach(function (view) {
      var on = _paState.view === view;
      wrap.classList.toggle('is-' + view, on);
      var btn = document.getElementById('pa-view-' + view);
      if (btn) { btn.classList.toggle('act', on); btn.setAttribute('aria-pressed', on ? 'true' : 'false'); }
    });
  }

  function setPageAccessView(mode) {
    _paState.view = mode === 'table' || mode === 'people' ? mode : 'normal';
    try {
      if (typeof sessionStorage !== 'undefined' && sessionStorage.setItem) {
        sessionStorage.setItem('muster_pa_view', _paState.view);
      }
    } catch (e) {}
    paSyncViewToggle();
    // The by-page data is only asked for when one of its two views is open.
    if (_paState.view === 'people' || !_paState.pages.length) return loadExecutivePortalAdmins();
    renderPortalAdminsList();
  }

  function populatePortalAdminDeptFilter() {
    var sel = document.getElementById('pa-dept-filter');
    if (!sel) return Promise.resolve();
    var depts = (Array.isArray(_paState.departments) && _paState.departments.length)
      ? _paState.departments
      : (Array.isArray(_rolesState.departments) ? _rolesState.departments : []);
    if (depts.length === 0 && typeof apiCall === 'function') {
      return apiCall('/api/roles/overview')
        .then(function (data) {
          if (Array.isArray(data)) _rolesState.departments = data;
          populatePortalAdminDeptFilter();
        })
        .catch(function () {});
    }
    var cur = _paState.deptFilter || sel.value || '';
    var opts = ['<option value="">All Departments</option>'];
    depts.forEach(function (d) {
      var label = (d.name || d.code || 'Department') + (d.code ? ' (' + d.code + ')' : '');
      var val = d.name || d.code || '';
      opts.push('<option value="' + escapeHtml(val) + '">' + escapeHtml(label) + '</option>');
    });
    sel.innerHTML = opts.join('');
    if (cur) sel.value = cur;
    return Promise.resolve();
  }

  function populatePageAccessPageFilter() {
    var sel = document.getElementById('pa-page-filter');
    if (!sel) return;
    var cur = _paState.pageFilter || sel.value || '';
    var opts = ['<option value="">All Pages (' + (_paState.pages.length || 0) + ')</option>'];
    _paState.pages.forEach(function (p) {
      var count = Array.isArray(p.users) ? p.users.length : 0;
      opts.push('<option value="' + escapeHtml(p.key) + '">' + escapeHtml(p.name + ' (' + count + ')') + '</option>');
    });
    sel.innerHTML = opts.join('');
    sel.value = cur;
  }

  function paGetUserMatchesDept(u, deptFilter) {
    if (!deptFilter) return true;
    return String(u.department || '').trim().toLowerCase() === deptFilter;
  }

  function paGetUserMatchesSearch(p, u, q) {
    if (!q) return true;
    var fields = [
      p.name, p.key, p.route, p.category, p.status,
      u.name, u.username, u.email, u.department, u.meta,
      u.roleLabel, u.accessSource, u.scopeLabel, u.accountStatus, u.addedBy, u.note
    ];
    if (Array.isArray(u.roles)) fields = fields.concat(u.roles);
    if (Array.isArray(u.allowedTabs)) fields = fields.concat(u.allowedTabs);
    if (Array.isArray(u.actions)) fields = fields.concat(u.actions);
    var haystack = fields.filter(Boolean).join(' ').toLowerCase();
    return haystack.indexOf(q) !== -1;
  }

  function paGetFilteredPages() {
    var deptFilter = String(_paState.deptFilter || '').trim().toLowerCase();
    var q = String(_paState.search || '').trim().toLowerCase();
    var pageFilter = String(_paState.pageFilter || '').trim();
    var catFilter = String(_paState.catFilter || '').trim().toLowerCase();

    return _paState.pages.reduce(function (acc, p) {
      if (pageFilter && p.key !== pageFilter) return acc;
      if (catFilter && String(p.category || '').toLowerCase() !== catFilter) return acc;
      var pageSelfMatch = q && (
        String(p.name || '').toLowerCase().indexOf(q) !== -1 ||
        String(p.key || '').toLowerCase().indexOf(q) !== -1 ||
        String(p.route || '').toLowerCase().indexOf(q) !== -1 ||
        String(p.category || '').toLowerCase().indexOf(q) !== -1 ||
        String(p.status || '').toLowerCase().indexOf(q) !== -1
      );
      var users = (Array.isArray(p.users) ? p.users : []).filter(function (u) {
        if (!paGetUserMatchesDept(u, deptFilter)) return false;
        if (!q || pageSelfMatch) return true;
        return paGetUserMatchesSearch(p, u, q);
      });
      if (q && !pageSelfMatch && users.length === 0) return acc;
      acc.push({ page: p, users: users });
      return acc;
    }, []);
  }

  function paRenderStatusPill(status) {
    var st = String(status || 'enabled').toLowerCase();
    var lbl = PA_STATUS_LABELS[st] || st;
    return '<span class="pa-state-pill is-' + escapeHtml(st) + '">' + escapeHtml(lbl) + '</span>';
  }

  function paRenderRoleBadge(u) {
    var lbl = escapeHtml(u.roleLabel || 'Faculty');
    if (u.isFullAdmin) {
      return '<span class="pa-role-full"><re-icon icon="shield" size="11"></re-icon> ' + lbl + '</span>';
    }
    if (u.userType === 'student') {
      return '<span class="pa-role-student">' + lbl + '</span>';
    }
    if (u.userType === 'board') {
      return '<span class="pa-role-board">' + lbl + '</span>';
    }
    if (u.accessTier === 'superAdmin' || u.accessTier === 'principal' || u.accessTier === 'subAdmin') {
      return '<span class="pa-role-leader"><re-icon icon="shield" size="11"></re-icon> ' + lbl + '</span>';
    }
    return '<span class="pa-role-faculty">' + lbl + '</span>';
  }

  function paRenderAccountStatus(u) {
    var st = String(u.accountStatus || 'active').toLowerCase();
    var isOk = st === 'active' && u.enabled !== false;
    var label = isOk ? 'Active' : (st.charAt(0).toUpperCase() + st.slice(1));
    return '<span class="' + (isOk ? 'pa-status-active' : 'pa-status-inactive') + '">' + escapeHtml(label) + '</span>';
  }

  function paRenderAvatarClass(u, baseCls) {
    if (u.isFullAdmin) return baseCls;
    if (u.userType === 'student') return baseCls + ' is-student';
    if (u.userType === 'board') return baseCls + ' is-board';
    return baseCls + ' is-faculty';
  }

  function paFormatValidity(u) {
    if (u.validTo) {
      var toStr = paFormatDate(u.validTo);
      if (toStr) return 'Until ' + toStr;
    }
    if (u.validFrom) {
      var fromStr = paFormatDate(u.validFrom);
      if (fromStr) return 'From ' + fromStr;
    }
    return 'Permanent';
  }

  function paRenderManageActions(p, u) {
    var openBtn = u.userType === 'board' ? '' : '<button type="button" class="btn-out btn-xs pa-open-btn" data-kind="' + (u.userType === 'student' ? 'student' : 'teacher') + '" data-id="' + escapeHtml(String(u.userId || '')) + '">Open account</button>';
    return paManageNote(p, u) + openBtn;
  }

  function paManageNote(p, u) {
    if (u.isFullAdmin) return '<span class="pa-full-badge">Full Access</span>';
    var canEdit = Boolean(u.canEditGrant || (p.key === 'manage' && u.canEditManage));
    var canRevoke = Boolean(u.canRevokeGrant || (p.key === 'manage' && u.canRevokeManage));
    if (canEdit) {
      var grantId = String(u.grantId || '');
      var teacherId = String(u.teacherId || u.userId || '');
      var revokeId = grantId || teacherId;
      var safeName = escapeHtml(u.name || 'User');
      var editLbl = p.key === 'manage' && !grantId ? 'Edit Modules' : 'Edit Access';
      return '<div class="pa-right-btns">' +
        '<button type="button" class="btn-out btn-xs pa-edit-btn" data-teacher-id="' + escapeHtml(teacherId) + '" data-page-key="' + escapeHtml(p.key) + '" data-grant-id="' + escapeHtml(grantId) + '">' + editLbl + '</button>' +
        (canRevoke
          ? '<button type="button" class="btn-out btn-xs pa-btn-revoke pa-revoke-btn" data-revoke-id="' + escapeHtml(revokeId) + '" data-teacher-id="' + escapeHtml(teacherId) + '" data-admin-name="' + safeName + '"><re-icon icon="trash2" size="12"></re-icon> Revoke</button>'
          : '') +
      '</div>';
    }
    if (u.userType === 'student') return '<span class="pa-full-badge">Student Default</span>';
    if (u.userType === 'board') return '<span class="pa-full-badge">Board Device</span>';
    if (u.accessSource === 'Default Staff') return '<span class="pa-full-badge">Staff Default</span>';
    return '<span class="pa-full-badge">' + escapeHtml(u.accessSource || 'Role Access') + '</span>';
  }

  function paRenderTabsMarkup(p, u, compact) {
    var pageTabs = Array.isArray(p.tabs) ? p.tabs : [];
    if (!pageTabs.length) return compact ? '<span class="pa-tbl-sub">Single-view page</span>' : '';
    var allowed = Array.isArray(u.allowedTabs) ? u.allowedTabs : [];
    if (u.hasAllTabs) {
      if (compact) {
        return '<span class="pa-perm-chip" title="' + escapeHtml(pageTabs.join(', ')) + '">All Tabs (' + pageTabs.length + ')</span>';
      }
      var allHtml = pageTabs.map(function (tb) {
        return '<span class="pa-perm-chip">' + escapeHtml(tb) + '</span>';
      }).join('');
      return '<div class="pa-chip-group"><span class="pa-chip-lbl">Tabs</span>' + allHtml + '</div>';
    }
    if (!allowed.length) return compact ? '<span class="pa-tbl-sub">None</span>' : '';
    var chips = allowed.map(function (tb) {
      return '<span class="pa-perm-chip">' + escapeHtml(tb) + '</span>';
    }).join('');
    if (compact) return '<div class="pa-tbl-chips">' + chips + '</div>';
    return '<div class="pa-chip-group"><span class="pa-chip-lbl">Tabs</span>' + chips + '</div>';
  }

  function paRenderActionsMarkup(u, compact) {
    var actions = Array.isArray(u.actions) && u.actions.length ? u.actions : ['view'];
    var chips = actions.map(function (act) {
      return '<span class="pa-action-chip">' + escapeHtml(act) + '</span>';
    }).join('');
    if (compact) return '<div class="pa-tbl-chips">' + chips + '</div>';
    return '<div class="pa-chip-group"><span class="pa-chip-lbl">Access</span>' + chips + '</div>';
  }

  function paUpdateCollapseAllButton(filtered) {
    var btn = document.getElementById('pa-toggle-all-btn');
    if (!btn) return;
    if (!filtered || !filtered.length) {
      btn.disabled = true;
      btn.textContent = 'Collapse All';
      btn.setAttribute('aria-pressed', 'false');
      return;
    }
    btn.disabled = false;
    var anyExpanded = filtered.some(function (entry) { return !_paState.collapsed[entry.page.key]; });
    btn.textContent = anyExpanded ? 'Collapse All' : 'Expand All';
    btn.setAttribute('aria-pressed', anyExpanded ? 'true' : 'false');
  }

  function paRenderSummaryAndPills(filtered) {
    var strip = document.getElementById('pa-summary-strip');
    var pillsEl = document.getElementById('pa-page-pills');
    var sum = _paState.summary || {};

    if (strip) {
      var visibleEntries = filtered.reduce(function (tot, e) { return tot + e.users.length; }, 0);
      var kpis = [
        { val: filtered.length + ' / ' + (sum.totalPages || _paState.pages.length), lbl: 'Pages Listed' },
        { val: sum.enabledPages != null ? sum.enabledPages : '—', lbl: 'Enabled Portals' },
        { val: sum.totalStaff != null ? sum.totalStaff : '—', lbl: 'Staff Accounts' },
        { val: sum.totalStudents != null ? sum.totalStudents : '—', lbl: 'Student Accounts' },
        { val: visibleEntries, lbl: 'Access Entries' }
      ];
      if ((sum.totalBoards || 0) > 0) {
        kpis.push({ val: sum.totalBoards, lbl: 'Smart Boards' });
      }
      if ((sum.hiddenPages || 0) > 0) {
        kpis.push({ val: sum.hiddenPages, lbl: 'Hidden Pages' });
      }
      strip.innerHTML = kpis.map(function (k) {
        return '<div class="pa-kpi"><span class="pa-kpi-val">' + escapeHtml(String(k.val)) + '</span><span class="pa-kpi-lbl">' + escapeHtml(k.lbl) + '</span></div>';
      }).join('');
    }

    if (pillsEl) {
      var deptFilter = String(_paState.deptFilter || '').trim().toLowerCase();
      var pills = ['<button type="button" class="pa-jump-pill' + (!_paState.pageFilter ? ' act' : '') + '" data-pa-jump="">All Pages <span class="pa-jump-count">' + _paState.pages.length + '</span></button>'];
      _paState.pages.forEach(function (p) {
        var count = paTotalOf(p, (Array.isArray(p.users) ? p.users : []).filter(function (u) {
          return paGetUserMatchesDept(u, deptFilter);
        }));
        var isAct = _paState.pageFilter === p.key;
        var cls = 'pa-jump-pill' + (isAct ? ' act' : '') + (p.status === 'hidden' ? ' is-hidden' : '');
        pills.push('<button type="button" class="' + cls + '" data-pa-jump="' + escapeHtml(p.key) + '">' + escapeHtml(p.name) + ' <span class="pa-jump-count">' + count + '</span></button>');
      });
      pillsEl.innerHTML = pills.join('');
    }
  }

  function paRenderUserCard(p, u) {
    var safeName = escapeHtml(u.name || 'User');
    var safeUser = u.username ? '@' + escapeHtml(u.username) : '';
    var safeDept = u.department ? escapeHtml(u.department) : '';
    var safeMeta = u.meta ? escapeHtml(u.meta) : '';
    var safeEmail = u.email ? escapeHtml(u.email) : '';
    var subParts = [safeUser, safeDept, safeMeta, safeEmail].filter(Boolean);
    var initial = String(u.name || 'U').trim().charAt(0).toUpperCase() || 'U';
    var scopeCls = 'pa-scope-pill' + (u.scope === 'own' ? ' is-own' : '');
    var validity = paFormatValidity(u);
    var addedLine = (u.addedBy ? 'Added by ' + escapeHtml(u.addedBy) + ' · ' : '') + escapeHtml(validity);

    return '' +
      '<div class="pa-admin-card">' +
        '<div class="' + paRenderAvatarClass(u, 'pa-admin-av') + '">' + escapeHtml(initial) + '</div>' +
        '<div class="pa-admin-info">' +
          '<div class="pa-admin-name">' +
            safeName + ' ' +
            paRenderRoleBadge(u) + ' ' +
            paRenderAccountStatus(u) + ' ' +
            '<span class="pa-source-pill">' + escapeHtml(u.accessSource || 'Access') + '</span>' +
          '</div>' +
          '<div class="pa-admin-meta">' + subParts.join(' · ') + '</div>' +
          paRenderTabsMarkup(p, u, false) +
          paRenderActionsMarkup(u, false) +
          (u.note ? '<div class="pa-note-line">' + escapeHtml(u.note) + '</div>' : '') +
        '</div>' +
        '<div class="pa-right">' +
          '<span class="' + scopeCls + '">' + escapeHtml(u.scopeLabel || u.scope || 'Department') + '</span>' +
          paRenderManageActions(p, u) +
          '<div class="pa-added-by">' + addedLine + '</div>' +
        '</div>' +
      '</div>';
  }

  /** Pages everybody has come with a few names; the true total is in userCount. */
  function paTotalOf(p, users) {
    var filtered = _paState.search || _paState.deptFilter;
    return !filtered && p.userCount > users.length ? p.userCount : users.length;
  }

  function paRenderNormalView(filtered) {
    return filtered.map(function (entry) {
      var p = entry.page;
      var users = entry.users;
      var icon = PA_PAGE_ICONS[p.key] || 'layers';
      var isCollapsed = Boolean(_paState.collapsed[p.key]);
      var showAll = Boolean(_paState.expandedUsers[p.key]) || Boolean(_paState.search);
      var visibleUsers = showAll ? users : users.slice(0, _paDefaultPreviewCount);
      var hiddenCount = Math.max(0, users.length - visibleUsers.length);
      var tabsMeta = (Array.isArray(p.tabs) && p.tabs.length)
        ? ('Tabs (' + p.tabs.length + '): ' + p.tabs.join(', '))
        : 'Single-view page';
      var total = paTotalOf(p, users);
      var countLabel = total === 1 ? '1 user' : (total + ' users');

      var bodyHtml = '';
      if (!users.length) {
        bodyHtml = '<div class="pa-empty">' +
          (_paState.deptFilter || _paState.search
            ? 'No users match the current filter for ' + escapeHtml(p.name) + '.'
            : 'No users currently have access to ' + escapeHtml(p.name) + '.') +
          '</div>';
      } else {
        bodyHtml = visibleUsers.map(function (u) {
          return paRenderUserCard(p, u);
        }).join('');
        if (hiddenCount > 0) {
          bodyHtml += '<div class="pa-more-row">' +
            '<span>Showing ' + visibleUsers.length + ' of ' + users.length + ' users</span>' +
            '<button type="button" class="btn-out btn-xs" data-pa-show-all="' + escapeHtml(p.key) + '">Show all ' + users.length + ' users</button>' +
          '</div>';
        } else if (total > users.length) {
          bodyHtml += '<div class="pa-more-row"><span>Showing ' + users.length + ' of ' + total + ' users. Find anyone else in People.</span></div>';
        } else if (users.length > _paDefaultPreviewCount && !_paState.search) {
          bodyHtml += '<div class="pa-more-row">' +
            '<span>Showing all ' + users.length + ' users</span>' +
            '<button type="button" class="btn-out btn-xs" data-pa-show-all="' + escapeHtml(p.key) + '">Show first ' + _paDefaultPreviewCount + '</button>' +
          '</div>';
        }
      }

      return '' +
        '<section class="pa-page-card' + (isCollapsed ? ' is-collapsed' : '') + (p.status === 'hidden' ? ' is-hidden-page' : '') + '" id="pa-page-' + escapeHtml(p.key) + '">' +
          '<div class="pa-page-hd">' +
            '<div class="pa-page-hd-left">' +
              '<div class="pa-page-icon" aria-hidden="true"><re-icon icon="' + escapeHtml(icon) + '" size="18"></re-icon></div>' +
              '<div style="min-width:0;">' +
                '<div class="pa-page-title-row">' +
                  '<h3 class="pa-page-name">' + escapeHtml(p.name) + '</h3>' +
                  '<span class="pa-route-pill">' + escapeHtml(p.route || '') + '</span>' +
                  '<span class="pa-cat-pill">' + escapeHtml(p.category || 'page') + '</span>' +
                  paRenderStatusPill(p.status) +
                '</div>' +
                '<div class="pa-page-tabs-meta">' + escapeHtml(tabsMeta) + '</div>' +
              '</div>' +
            '</div>' +
            '<div class="pa-page-hd-right">' +
              '<span class="pa-count-pill">' + escapeHtml(countLabel) + '</span>' +
              ((p.kind === 'grant' && (isCurrentUserSudo() || PA_NON_SUDO_DELEGABLE.indexOf(p.key) !== -1))
                ? '<button type="button" class="btn-pri btn-xs" data-pa-add-page="' + escapeHtml(p.key) + '"><re-icon icon="plus" size="12"></re-icon> Give access</button>'
                : '') +
              '<button type="button" class="pa-toggle-btn" data-pa-toggle-page="' + escapeHtml(p.key) + '" aria-expanded="' + (!isCollapsed ? 'true' : 'false') + '">' +
                (isCollapsed ? 'Expand' : 'Collapse') +
              '</button>' +
            '</div>' +
          '</div>' +
          '<div class="pa-page-body">' + bodyHtml + '</div>' +
        '</section>';
    }).join('');
  }

  function paRenderTableView(filtered) {
    var rows = [];
    filtered.forEach(function (entry) {
      var p = entry.page;
      var users = entry.users;
      var icon = PA_PAGE_ICONS[p.key] || 'layers';
      var isCollapsed = Boolean(_paState.collapsed[p.key]);
      var showAll = Boolean(_paState.expandedUsers[p.key]) || Boolean(_paState.search);
      var visibleUsers = showAll ? users : users.slice(0, _paDefaultPreviewCount);
      var hiddenCount = Math.max(0, users.length - visibleUsers.length);
      var total = paTotalOf(p, users);
      var countLabel = total === 1 ? '1 user' : (total + ' users');

      rows.push(
        '<tr class="pa-tbl-group" id="pa-page-' + escapeHtml(p.key) + '">' +
          '<td colspan="7">' +
            '<div class="pa-tbl-group-bar">' +
              '<div class="pa-tbl-group-left">' +
                '<re-icon icon="' + escapeHtml(icon) + '" size="15" style="color:var(--gD);"></re-icon>' +
                '<strong>' + escapeHtml(p.name) + '</strong>' +
                '<span class="pa-route-pill">' + escapeHtml(p.route || '') + '</span>' +
                '<span class="pa-cat-pill">' + escapeHtml(p.category || 'page') + '</span>' +
                paRenderStatusPill(p.status) +
                '<span class="pa-count-pill">' + escapeHtml(countLabel) + '</span>' +
              '</div>' +
              '<div class="pa-page-hd-right">' +
                ((p.kind === 'grant' && (isCurrentUserSudo() || PA_NON_SUDO_DELEGABLE.indexOf(p.key) !== -1))
                  ? '<button type="button" class="btn-pri btn-xs" data-pa-add-page="' + escapeHtml(p.key) + '"><re-icon icon="plus" size="12"></re-icon> Give access</button>'
                  : '') +
                '<button type="button" class="pa-toggle-btn" data-pa-toggle-page="' + escapeHtml(p.key) + '" aria-expanded="' + (!isCollapsed ? 'true' : 'false') + '">' +
                  (isCollapsed ? 'Expand' : 'Collapse') +
                '</button>' +
              '</div>' +
            '</div>' +
          '</td>' +
        '</tr>'
      );

      if (isCollapsed) return;

      if (!users.length) {
        rows.push('<tr class="pa-tbl-empty"><td colspan="7">No users currently match filters for ' + escapeHtml(p.name) + '.</td></tr>');
        return;
      }

      visibleUsers.forEach(function (u) {
        var safeName = escapeHtml(u.name || 'User');
        var safeSub = [u.username ? '@' + u.username : '', u.department || '', u.meta || ''].filter(Boolean).map(escapeHtml).join(' · ');
        var initial = String(u.name || 'U').trim().charAt(0).toUpperCase() || 'U';
        var scopeCls = 'pa-scope-pill' + (u.scope === 'own' ? ' is-own' : '');
        var validity = paFormatValidity(u);

        rows.push(
          '<tr>' +
            '<td>' +
              '<div class="pa-tbl-user">' +
                '<div class="' + paRenderAvatarClass(u, 'pa-tbl-av') + '">' + escapeHtml(initial) + '</div>' +
                '<div>' +
                  '<div class="pa-tbl-name">' + safeName + '</div>' +
                  '<div class="pa-tbl-sub">' + safeSub + '</div>' +
                  (u.email ? '<div class="pa-tbl-sub">' + escapeHtml(u.email) + '</div>' : '') +
                  (u.note ? '<div class="pa-note-line">' + escapeHtml(u.note) + '</div>' : '') +
                '</div>' +
              '</div>' +
            '</td>' +
            '<td>' +
              '<div class="pa-tbl-stack">' +
                paRenderRoleBadge(u) +
                paRenderAccountStatus(u) +
                '<span class="pa-source-pill">' + escapeHtml(u.accessSource || 'Access') + '</span>' +
              '</div>' +
            '</td>' +
            '<td><span class="' + scopeCls + '">' + escapeHtml(u.scopeLabel || u.scope || 'Department') + '</span></td>' +
            '<td>' + paRenderTabsMarkup(p, u, true) + '</td>' +
            '<td>' + paRenderActionsMarkup(u, true) + '</td>' +
            '<td>' +
              '<div class="pa-tbl-stack">' +
                '<span class="pa-tbl-sub">' + escapeHtml(u.addedBy ? ('By ' + u.addedBy) : 'System') + '</span>' +
                '<span class="pa-tbl-sub">' + escapeHtml(validity) + '</span>' +
              '</div>' +
            '</td>' +
            '<td>' + paRenderManageActions(p, u) + '</td>' +
          '</tr>'
        );
      });

      if (hiddenCount > 0) {
        rows.push(
          '<tr class="pa-tbl-more"><td colspan="7">' +
            '<span class="pa-tbl-sub">Showing ' + visibleUsers.length + ' of ' + users.length + ' users · </span>' +
            '<button type="button" class="btn-out btn-xs" data-pa-show-all="' + escapeHtml(p.key) + '">Show all ' + users.length + ' users</button>' +
          '</td></tr>'
        );
      } else if (total > users.length) {
        rows.push('<tr class="pa-tbl-more"><td colspan="7"><span class="pa-tbl-sub">Showing ' + users.length + ' of ' + total + ' users. Find anyone else in People.</span></td></tr>');
      } else if (users.length > _paDefaultPreviewCount && !_paState.search) {
        rows.push(
          '<tr class="pa-tbl-more"><td colspan="7">' +
            '<span class="pa-tbl-sub">Showing all ' + users.length + ' users · </span>' +
            '<button type="button" class="btn-out btn-xs" data-pa-show-all="' + escapeHtml(p.key) + '">Show first ' + _paDefaultPreviewCount + '</button>' +
          '</td></tr>'
        );
      }
    });

    return '' +
      '<div class="pa-table-wrap">' +
        '<table class="pa-tbl">' +
          '<thead>' +
            '<tr>' +
              '<th>User</th>' +
              '<th>Role &amp; Status</th>' +
              '<th>Scope</th>' +
              '<th>Tabs / Modules</th>' +
              '<th>Actions Allowed</th>' +
              '<th>Granted By / Validity</th>' +
              '<th>Manage</th>' +
            '</tr>' +
          '</thead>' +
          '<tbody>' + rows.join('') + '</tbody>' +
        '</table>' +
      '</div>';
  }

  function renderPortalAdminsList() {
    var container = document.getElementById('exec-portal-admins-list');
    if (!container) return;
    paSyncViewToggle();

    var filtered = paGetFilteredPages();
    paRenderSummaryAndPills(filtered);
    paUpdateCollapseAllButton(filtered);

    if (!filtered.length) {
      container.innerHTML = '<div class="pa-empty">No pages or users match the current search and filters.</div>';
      return;
    }

    container.innerHTML = _paState.view === 'table'
      ? paRenderTableView(filtered)
      : paRenderNormalView(filtered);
  }

  function loadExecutivePortalAdmins() {
    initPortalAdminsBindings();
    paSyncViewToggle();
    var btn = (typeof event !== 'undefined' && event && event.type === 'click' && event.target && event.target.closest)
      ? event.target.closest('#pa-refresh-btn')
      : null;
    if (_paState.view === 'people' && window.AdminAccounts) {
      return withBtn(btn, { busy: 'Refreshing…', done: 'Refreshed' }, window.AdminAccounts.show);
    }
    var container = document.getElementById('exec-portal-admins-list');
    if (container) {
      container.innerHTML = _rolesSkeletonList(5);
    }

    return withBtn(btn, { busy: 'Refreshing…', done: 'Refreshed' }, function () {
      return apiCall('/api/roles/page-access?_t=' + Date.now())
        .then(function (resp) {
          var payload = (resp && resp.data) ? resp.data : (resp || {});
          _paState.data = payload;
          _paState.pages = Array.isArray(payload.pages) ? payload.pages : [];
          _paState.departments = Array.isArray(payload.departments) ? payload.departments : [];
          _paState.summary = payload.summary || null;

          // Keep _portalAdminsCache populated with Manage Portal entries for Edit/Revoke modal
          var managePage = _paState.pages.find(function (p) { return p.key === 'manage'; });
          _portalAdminsCache = (managePage && Array.isArray(managePage.users))
            ? managePage.users.map(function (u) {
              return {
                _id: u.grantId || u.teacherId || u.userId,
                grantId: u.grantId || '',
                teacherId: u.teacherId || u.userId,
                name: u.name,
                username: u.username,
                email: u.email,
                department: u.department,
                active: u.accountStatus !== 'inactive' && u.enabled !== false,
                isFullAdmin: Boolean(u.isFullAdmin),
                permissions: Array.isArray(u.allowedTabs) && u.allowedTabs.length ? u.allowedTabs : ['calendar', 'exam', 'attendance', 'subjects', 'years'],
                addedBy: u.addedBy || ''
              };
            })
            : [];

          populatePortalAdminDeptFilter();
          populatePageAccessPageFilter();
          renderPortalAdminsList();
          return resp;
        });
    }).catch(function (err) {
      console.error('[loadExecutivePortalAdmins error]:', err);
      if (container) {
        container.innerHTML = '<div class="pa-empty" style="color:var(--danger);border-color:#fecaca;background:#fef2f2;">Unable to load page access directory right now.</div>';
      }
      if (typeof window.dbToast === 'function') window.dbToast('Unable to load page access directory right now. Please try again.', 'error', err);
    });
  }

  function filterPortalAdminsList() {
    var deptFilter = document.getElementById('pa-dept-filter');
    var pageFilter = document.getElementById('pa-page-filter');
    var catFilter = document.getElementById('pa-category-filter');
    var searchInput = document.getElementById('pa-search-input');
    _paState.deptFilter = deptFilter ? deptFilter.value : '';
    _paState.pageFilter = pageFilter ? pageFilter.value : '';
    _paState.catFilter = catFilter ? catFilter.value : '';
    _paState.search = searchInput ? searchInput.value : '';
    renderPortalAdminsList();
  }

  function syncPortalAdminChipStyles() {
    document.querySelectorAll('#pam-perms-wrap .pa-mod-chip').forEach(function (lbl) {
      var cb = lbl.querySelector('input[type="checkbox"]');
      if (cb) lbl.classList.toggle('is-checked', Boolean(cb.checked));
    });
  }

  function setPortalAdminPreview(details) {
    var prev = document.getElementById('pam-teacher-preview');
    var hidId = document.getElementById('pam-teacher-id');
    if (!details || !details.teacherId) {
      if (hidId) hidId.value = '';
      if (prev) prev.style.display = 'none';
      return;
    }
    if (hidId) hidId.value = details.teacherId;
    var n = document.getElementById('pam-prev-name');
    var u = document.getElementById('pam-prev-user');
    var d = document.getElementById('pam-prev-dept');
    var e = document.getElementById('pam-prev-email');
    if (n) n.textContent = details.name || '—';
    if (u) u.textContent = details.username ? '@' + details.username : '—';
    if (d) d.textContent = details.department || 'Faculty';
    if (e) e.textContent = details.email || '—';
    if (prev) prev.style.display = 'block';
  }

  function loadTeachersForPortalAdminModal() {
    var sel = document.getElementById('pam-teacher-select');
    if (!sel) return Promise.resolve();
    sel.innerHTML = '<option value="">— Loading Faculty Members… —</option>';
    return apiCall('/api/teachers')
      .then(function (data) {
        _teachersForPortalAdmin = Array.isArray(data) ? data : (data && Array.isArray(data.data) ? data.data : []);
        var opts = ['<option value="">Choose a teacher</option>'];
        _teachersForPortalAdmin.forEach(function (t) {
          var name = t.name || t.fullName || 'Teacher';
          var dept = t.dept || t.department || 'Faculty';
          var user = t.username || '';
          opts.push(
            '<option value="' + escapeHtml(String(t._id)) + '" data-name="' + escapeHtml(name) + '" data-user="' + escapeHtml(user) + '" data-email="' + escapeHtml(t.email || '') + '" data-dept="' + escapeHtml(dept) + '">' +
              escapeHtml(name + ' (' + dept + ') · @' + user) +
            '</option>'
          );
        });
        sel.innerHTML = opts.join('');
      })
      .catch(function () {
        sel.innerHTML = '<option value="">— Could not load faculty list —</option>';
      });
  }

  function onPortalAdminTeacherSelect() {
    var sel = document.getElementById('pam-teacher-select');
    var opt = sel && sel.selectedIndex >= 0 ? sel.options[sel.selectedIndex] : null;
    if (opt && opt.value) {
      setPortalAdminPreview({
        teacherId: opt.value,
        name: opt.getAttribute('data-name') || '',
        username: opt.getAttribute('data-user') || '',
        department: opt.getAttribute('data-dept') || 'Faculty',
        email: opt.getAttribute('data-email') || '—'
      });
    } else {
      setPortalAdminPreview(null);
    }
  }

  function pamFormatLocalDateTime(val) {
    if (!val) return '';
    try {
      var d = val instanceof Date ? val : new Date(val);
      if (isNaN(d.getTime())) return '';
      if (typeof collegeTime === 'function') return collegeTime(d);
      var pad = function (n) { return String(n).padStart(2, '0'); };
      return d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate()) + 'T' + pad(d.getHours()) + ':' + pad(d.getMinutes());
    } catch (_) {
      return '';
    }
  }

  function pamGetPageDef(pageKey) {
    for (var i = 0; i < PA_GRANTABLE_PAGES.length; i++) {
      if (PA_GRANTABLE_PAGES[i].key === pageKey) return PA_GRANTABLE_PAGES[i];
    }
    return null;
  }

  function pamIsPageAllowedForCaller(pageKey) {
    return isCurrentUserSudo() || PA_NON_SUDO_DELEGABLE.indexOf(pageKey) !== -1;
  }

  function pamFindGrantUser(pageKey, teacherId, grantId) {
    var pageObj = _paState.pages.find(function (p) { return p.key === pageKey; });
    if (!pageObj || !Array.isArray(pageObj.users)) return null;
    if (grantId) {
      var byGrant = pageObj.users.find(function (u) {
        return String(u.grantId || '') === String(grantId) && (!teacherId || String(u.teacherId || u.userId) === String(teacherId));
      });
      if (byGrant) return byGrant;
    }
    return pageObj.users.find(function (u) {
      return String(u.teacherId || u.userId) === String(teacherId);
    }) || null;
  }

  function pamInitPageState(def, selected, existing) {
    var allTabKeys = def.tabs.map(function (t) { return t[0]; });
    var tabs = allTabKeys.slice();
    var actions = def.actions.slice();
    if (existing) {
      if (Array.isArray(existing.allowedTabs) && existing.allowedTabs.length) {
        var norm = existing.allowedTabs.filter(function (tb) { return tb === '*' || allTabKeys.indexOf(tb) !== -1; });
        if (norm.indexOf('*') !== -1) tabs = allTabKeys.slice();
        else if (norm.length) tabs = norm;
      }
      if (Array.isArray(existing.actions) && existing.actions.length) {
        actions = existing.actions.filter(function (a) { return def.actions.indexOf(a) !== -1; });
        if (actions.indexOf('view') === -1) actions.unshift('view');
      }
    }
    return {
      selected: Boolean(selected),
      tabs: tabs,
      actions: actions
    };
  }

  function pamSerializeModule(def, tabKeys) {
    var allCount = def.tabs.length;
    if (!allCount || tabKeys.length >= allCount) return '*';
    return tabKeys.map(function (t) { return '+' + t; }).join(',');
  }

  function pamUpdateSummary() {
    var selCount = 0;
    var tabCount = 0;
    var list = _pamModalState.mode === 'edit' && _pamModalState.editPageKey
      ? PA_GRANTABLE_PAGES.filter(function (p) { return p.key === _pamModalState.editPageKey; })
      : PA_GRANTABLE_PAGES;
    list.forEach(function (def) {
      var st = _pamModalState.pages[def.key];
      if (st && st.selected) {
        selCount++;
        tabCount += st.tabs.length;
      }
    });
    var badge = document.getElementById('pam-selected-count');
    if (badge) badge.textContent = selCount + ' selected';
    var ft = document.getElementById('pam-ft-summary');
    if (ft) {
      ft.textContent = selCount
        ? (selCount + (selCount === 1 ? ' page' : ' pages') + ' · ' + tabCount + (tabCount === 1 ? ' tab' : ' tabs'))
        : 'Select at least one page';
    }
    var saveLbl = document.getElementById('pam-save-lbl');
    if (saveLbl) {
      saveLbl.textContent = _pamModalState.mode === 'edit'
        ? 'Save access'
        : (selCount > 1 ? 'Give access (' + selCount + ' pages)' : 'Give access');
    }
  }

  function pamRenderPagesList() {
    var wrap = document.getElementById('pam-pages-list');
    if (!wrap) return;
    var isEdit = _pamModalState.mode === 'edit';
    var defs = isEdit && _pamModalState.editPageKey
      ? PA_GRANTABLE_PAGES.filter(function (p) { return p.key === _pamModalState.editPageKey; })
      : PA_GRANTABLE_PAGES;

    wrap.innerHTML = defs.map(function (def) {
      var st = _pamModalState.pages[def.key] || pamInitPageState(def, false, null);
      var allowed = pamIsPageAllowedForCaller(def.key);
      var locked = !allowed && !isEdit;
      var expanded = Boolean(_pamModalState.expanded[def.key]);
      var icon = PA_PAGE_ICONS[def.key] || 'layers';
      var totalTabs = def.tabs.length;
      var tabSummary = st.tabs.length >= totalTabs ? ('All tabs (' + totalTabs + ')') : (st.tabs.length + '/' + totalTabs + ' tabs');
      var actSummary = st.actions.length >= def.actions.length ? 'All actions' : (st.actions.length + '/' + def.actions.length + ' actions');
      var cardCls = 'pam-page-card' + (st.selected ? ' is-selected' : '') + (expanded ? ' is-expanded' : '') + (locked ? ' is-locked' : '');

      var tabChips = def.tabs.map(function (pair) {
        var tKey = pair[0];
        var tLbl = pair[1];
        var checked = st.tabs.indexOf(tKey) !== -1;
        return '<label class="pa-mod-chip' + (checked ? ' is-checked' : '') + '" title="' + escapeHtml(tKey) + '">' +
          '<input type="checkbox" data-pam-tab="' + escapeHtml(def.key) + '" value="' + escapeHtml(tKey) + '"' + (checked ? ' checked' : '') + (locked ? ' disabled' : '') + '>' +
          '<span>' + escapeHtml(tLbl) + '</span>' +
        '</label>';
      }).join('');

      var actChips = def.actions.map(function (act) {
        var isView = act === 'view';
        var checked = isView || st.actions.indexOf(act) !== -1;
        var aLbl = PA_ACTION_LABELS[act] || act;
        return '<label class="pa-mod-chip' + (checked ? ' is-checked' : '') + (isView ? ' is-always' : '') + '" title="' + escapeHtml(act) + '">' +
          '<input type="checkbox" data-pam-act="' + escapeHtml(def.key) + '" value="' + escapeHtml(act) + '"' + (checked ? ' checked' : '') + ((isView || locked) ? ' disabled' : '') + '>' +
          '<span>' + escapeHtml(isView ? 'View (always)' : aLbl) + '</span>' +
        '</label>';
      }).join('');

      return '<div class="' + cardCls + '" data-pam-page-card="' + escapeHtml(def.key) + '">' +
        '<div class="pam-page-head" data-pam-toggle-expand="' + escapeHtml(def.key) + '">' +
          '<input type="checkbox" class="pam-page-chk" data-pam-page-chk="' + escapeHtml(def.key) + '"' +
            (st.selected ? ' checked' : '') + ((locked || isEdit) ? ' disabled' : '') + ' aria-label="Select ' + escapeHtml(def.name) + '">' +
          '<div class="pam-page-ic" aria-hidden="true"><re-icon icon="' + escapeHtml(icon) + '" size="16"></re-icon></div>' +
          '<div class="pam-page-info">' +
            '<div class="pam-page-title-row">' +
              '<span class="pam-page-name">' + escapeHtml(def.name) + '</span>' +
              '<span class="pa-route-pill">' + escapeHtml(def.route) + '</span>' +
              '<span class="pa-cat-pill">' + escapeHtml(def.category) + '</span>' +
              (locked ? '<span class="pam-sudo-pill">Sudo only</span>' : '') +
            '</div>' +
            '<div class="pam-page-desc">' + escapeHtml(def.desc) + '</div>' +
          '</div>' +
          '<div class="pam-page-right">' +
            '<span class="pam-summary-pill">' + escapeHtml(tabSummary + ' · ' + actSummary) + '</span>' +
            '<button type="button" class="pam-expand-btn" data-pam-expand-btn="' + escapeHtml(def.key) + '" aria-label="Toggle ' + escapeHtml(def.name) + ' details" aria-expanded="' + (expanded ? 'true' : 'false') + '">' +
              '<re-icon icon="chevron-down" size="14"></re-icon>' +
            '</button>' +
          '</div>' +
        '</div>' +
        '<div class="pam-page-detail">' +
          '<div class="pam-detail-group">' +
            '<div class="pam-detail-head">' +
              '<span class="pam-detail-lbl">Allowed tabs <code>module</code></span>' +
              (locked ? '' : '<div class="pop-quick">' +
                '<button type="button" data-pam-tabs-all="' + escapeHtml(def.key) + '">All tabs</button>' +
                '<button type="button" data-pam-tabs-none="' + escapeHtml(def.key) + '">Clear</button>' +
              '</div>') +
            '</div>' +
            '<div class="pam-detail-chip-row">' + tabChips + '</div>' +
          '</div>' +
          '<div class="pam-detail-group">' +
            '<div class="pam-detail-head">' +
              '<span class="pam-detail-lbl">Allowed actions <code>actions</code></span>' +
              (locked ? '' : '<div class="pop-quick">' +
                '<button type="button" data-pam-acts-all="' + escapeHtml(def.key) + '">All actions</button>' +
                '<button type="button" data-pam-acts-view="' + escapeHtml(def.key) + '">View only</button>' +
              '</div>') +
            '</div>' +
            '<div class="pam-detail-chip-row">' + actChips + '</div>' +
          '</div>' +
        '</div>' +
      '</div>';
    }).join('');

    pamUpdateSummary();
  }

  function pamSetDatePreset(days) {
    var toEl = document.getElementById('pam-valid-to');
    if (!toEl) return;
    if (!days) {
      if (!isCurrentUserSudo()) {
        if (typeof dbToast === 'function') dbToast('Super Admins must set an expiry date (max 90 days).', 'warn');
        return;
      }
      toEl.value = '';
      return;
    }
    var target = new Date(Date.now() + Number(days) * 24 * 60 * 60 * 1000);
    toEl.value = pamFormatLocalDateTime(target);
  }

  function openPortalAdminModal(teacherId, presetPageKey, grantId) {
    initPortalAdminsBindings();
    var isSudo = isCurrentUserSudo();
    var existing = (teacherId && presetPageKey)
      ? pamFindGrantUser(presetPageKey, teacherId, grantId)
      : (teacherId ? pamFindGrantUser('manage', teacherId, grantId) : null);
    var isEdit = Boolean(teacherId && existing && existing.grantId);
    var editPageKey = isEdit ? String(presetPageKey || 'manage') : '';

    _pamModalState = {
      mode: isEdit ? 'edit' : 'create',
      editGrantId: isEdit ? String(existing.grantId || '') : '',
      editTeacherId: isEdit ? String(existing.teacherId || teacherId || '') : '',
      editPageKey: editPageKey,
      expanded: {},
      pages: {}
    };

    PA_GRANTABLE_PAGES.forEach(function (def) {
      var isPre = isEdit ? (def.key === editPageKey) : (Boolean(presetPageKey) && def.key === presetPageKey && pamIsPageAllowedForCaller(def.key));
      _pamModalState.pages[def.key] = pamInitPageState(def, isPre, isEdit && def.key === editPageKey ? existing : null);
      if (isPre) _pamModalState.expanded[def.key] = true;
    });

    var titleEl = document.getElementById('pam-title');
    var subEl = document.getElementById('pam-sub');
    var selWrap = document.getElementById('pam-teacher-sel-wrap');
    var grantInp = document.getElementById('pam-grant-id');
    var pageInp = document.getElementById('pam-edit-page');
    var revokeBtn = document.getElementById('pam-revoke-btn');
    var quickWrap = document.getElementById('pam-pages-quick-actions');
    var nonSudoNote = document.getElementById('pam-non-sudo-note');
    var scopeSel = document.getElementById('pam-scope-select');
    var scopeInstOpt = document.getElementById('pam-scope-inst-opt');
    var validFromEl = document.getElementById('pam-valid-from');
    var validToEl = document.getElementById('pam-valid-to');
    var validToReq = document.getElementById('pam-valid-to-req');
    var permBtn = document.getElementById('pam-perm-btn');
    var reasonEl = document.getElementById('pam-reason');

    if (grantInp) grantInp.value = _pamModalState.editGrantId;
    if (pageInp) pageInp.value = _pamModalState.editPageKey;
    var editDef = editPageKey ? pamGetPageDef(editPageKey) : null;
    if (titleEl) titleEl.textContent = isEdit ? ('Edit access: ' + (editDef ? editDef.name : editPageKey)) : 'Give page access';
    if (subEl) subEl.textContent = isEdit
      ? 'Update tabs, actions, expiry, and audit note for this pageRights grant.'
      : 'Choose a teacher, select pages, and configure detailed tabs, actions, scope, and validity.';
    if (selWrap) selWrap.style.display = isEdit ? 'none' : '';
    if (quickWrap) quickWrap.style.display = isEdit ? 'none' : '';
    if (nonSudoNote) nonSudoNote.style.display = (!isSudo && !isEdit) ? '' : 'none';
    if (revokeBtn) revokeBtn.style.display = (isEdit && !existing.isFullAdmin) ? '' : 'none';

    if (scopeInstOpt) scopeInstOpt.disabled = !isSudo;
    if (scopeSel) {
      scopeSel.value = isEdit && existing.scope === 'institution' && isSudo ? 'institution' : 'department';
      scopeSel.disabled = isEdit || !isSudo;
    }
    if (validFromEl) {
      validFromEl.value = isEdit && existing.validFrom ? pamFormatLocalDateTime(existing.validFrom) : '';
      validFromEl.disabled = isEdit;
    }
    if (validToEl) {
      validToEl.value = isEdit && existing.validTo
        ? pamFormatLocalDateTime(existing.validTo)
        : (isSudo ? '' : pamFormatLocalDateTime(new Date(Date.now() + 30 * 24 * 60 * 60 * 1000)));
    }
    if (validToReq) validToReq.style.display = isSudo ? 'none' : '';
    if (permBtn) permBtn.style.display = isSudo ? '' : 'none';
    if (reasonEl) reasonEl.value = '';

    pamRenderPagesList();

    if (isEdit) {
      setPortalAdminPreview({
        teacherId: existing.teacherId || teacherId,
        name: existing.name,
        username: existing.username,
        department: existing.department,
        email: existing.email
      });
    } else {
      setPortalAdminPreview(null);
      loadTeachersForPortalAdminModal();
    }

    if (typeof openModal === 'function') openModal('modal-portal-admin');
    else {
      var m = document.getElementById('modal-portal-admin');
      if (m) openModal(m);
    }
  }

  function closePortalAdminModal() {
    if (typeof closeModal === 'function') closeModal('modal-portal-admin');
    else {
      var m = document.getElementById('modal-portal-admin');
      if (m) closeModal(m);
    }
  }

  function savePortalAdmin() {
    var isSudo = isCurrentUserSudo();
    var teacherIdEl = document.getElementById('pam-teacher-id');
    var teacherId = (teacherIdEl ? teacherIdEl.value.trim() : '') || _pamModalState.editTeacherId;
    if (!teacherId) {
      if (typeof dbToast === 'function') dbToast('Please select a faculty member from the list', 'warn');
      return;
    }

    var scopeSel = document.getElementById('pam-scope-select');
    var validFromEl = document.getElementById('pam-valid-from');
    var validToEl = document.getElementById('pam-valid-to');
    var reasonEl = document.getElementById('pam-reason');
    var scope = isSudo && scopeSel ? (scopeSel.value === 'institution' ? 'institution' : 'department') : 'department';
    var validFromRaw = validFromEl ? validFromEl.value.trim() : '';
    var validToRaw = validToEl ? validToEl.value.trim() : '';
    var reason = reasonEl ? reasonEl.value.trim() : '';

    if (!isSudo && !validToRaw) {
      if (typeof dbToast === 'function') dbToast('Please set an expiry date (valid until, max 90 days).', 'warn');
      return;
    }

    var saveBtn = document.getElementById('pam-save-btn');
    var isEdit = _pamModalState.mode === 'edit' && Boolean(_pamModalState.editGrantId);

    if (isEdit) {
      var editDef = pamGetPageDef(_pamModalState.editPageKey);
      var editSt = _pamModalState.pages[_pamModalState.editPageKey];
      if (!editDef || !editSt || !editSt.tabs.length) {
        if (typeof dbToast === 'function') dbToast('Select at least one allowed tab.', 'warn');
        return;
      }
      var patchBody = {
        tabs: editSt.tabs.slice(),
        actions: editSt.actions.length ? editSt.actions.slice() : ['view'],
        validTo: validToRaw ? new Date(validToRaw).toISOString() : null
      };
      if (reason) patchBody.reason = reason;
      withBtn(saveBtn, {
        busy: 'Saving Access…',
        done: 'Access Saved'
      }, function () {
        return apiCall('/api/roles/grants/' + encodeURIComponent(teacherId) + '/' + encodeURIComponent(_pamModalState.editGrantId), {
          method: 'PATCH',
          body: patchBody
        }).then(function () {
          closePortalAdminModal();
          loadExecutivePortalAdmins();
        });
      }).catch(function (err) {
        if (typeof window.dbToast === 'function') window.dbToast('Couldn’t update page access', 'error', err);
      });
      return;
    }

    var chosen = [];
    for (var i = 0; i < PA_GRANTABLE_PAGES.length; i++) {
      var def = PA_GRANTABLE_PAGES[i];
      var st = _pamModalState.pages[def.key];
      if (!st || !st.selected) continue;
      if (!st.tabs.length) {
        _pamModalState.expanded[def.key] = true;
        pamRenderPagesList();
        if (typeof dbToast === 'function') dbToast('Select at least one tab for ' + def.name + '.', 'warn');
        return;
      }
      chosen.push({ def: def, st: st });
    }
    if (!chosen.length) {
      if (typeof dbToast === 'function') dbToast('Select at least one page to grant access.', 'warn');
      return;
    }

    var saved = [];
    var failed = null;
    withBtn(saveBtn, {
      busy: chosen.length > 1 ? ('Granting ' + chosen.length + ' Pages…') : 'Granting Access…',
      done: 'Access Granted'
    }, function () {
      var chain = Promise.resolve();
      chosen.forEach(function (item) {
        chain = chain.then(function () {
          if (failed) return;
          var body = {
            teacherId: teacherId,
            page: item.def.key,
            module: pamSerializeModule(item.def, item.st.tabs),
            scope: scope,
            actions: item.st.actions.length ? item.st.actions.slice() : ['view'],
            validFrom: validFromRaw ? new Date(validFromRaw).toISOString() : null,
            validTo: validToRaw ? new Date(validToRaw).toISOString() : null
          };
          if (reason) body.reason = reason;
          return apiCall('/api/roles/grants', {
            method: 'POST',
            body: body
          }).then(function () {
            saved.push(item.def.name);
          }).catch(function (err) {
            failed = { page: item.def.name, err: err };
          });
        });
      });
      return chain.then(function () {
        if (failed) {
          if (saved.length) loadExecutivePortalAdmins();
          var msg = saved.length
            ? ('Granted ' + saved.join(', ') + ', but failed on ' + failed.page)
            : ('Couldn’t grant access to ' + failed.page);
          if (typeof window.dbToast === 'function') window.dbToast(msg, 'error', failed.err);
          throw failed.err;
        }
        closePortalAdminModal();
        loadExecutivePortalAdmins();
      });
    }).catch(function () {});
  }

  async function revokePortalAdminDirect(id, name, teacherId) {
    if (!id) return;
    var btn = (typeof event !== 'undefined' && event && event.target && event.target.closest)
      ? event.target.closest('button')
      : document.querySelector('[onclick*="revokePortalAdminDirect"]');
    var ok = typeof showConfirm === 'function'
      ? await showConfirm('Remove this page access grant for ' + (name || 'this user') + '?', 'Revoke Page Access', null, null, { danger: true, confirmText: 'Revoke Access' })
      : false;
    if (!ok) return;

    var url = (teacherId && id && teacherId !== id)
      ? ('/api/roles/grants/' + encodeURIComponent(teacherId) + '/' + encodeURIComponent(id))
      : ('/api/manage-admins/' + encodeURIComponent(id));

    withBtn(btn, {
      busy: 'Revoking Access…',
      done: 'Access Revoked'
    }, function () {
      return apiCall(url, { method: 'DELETE' })
        .then(function () {
          closePortalAdminModal();
          loadExecutivePortalAdmins();
        });
    }).catch(function (err) {
      if (typeof window.dbToast === 'function') window.dbToast('Couldn’t revoke page access', 'error', err);
    });
  }

  function initPortalAdminsBindings() {
    if (_pamEventsBound || typeof document === 'undefined' || typeof document.getElementById !== 'function') return;
    var deptFilter = document.getElementById('pa-dept-filter');
    var pageFilter = document.getElementById('pa-page-filter');
    var catFilter = document.getElementById('pa-category-filter');
    var searchInput = document.getElementById('pa-search-input');
    var viewNormalBtn = document.getElementById('pa-view-normal');
    var viewTableBtn = document.getElementById('pa-view-table');
    var toggleAllBtn = document.getElementById('pa-toggle-all-btn');
    var pillsEl = document.getElementById('pa-page-pills');
    var refreshBtn = document.getElementById('pa-refresh-btn');
    var addBtn = document.getElementById('pa-add-admin-btn');
    var listEl = document.getElementById('exec-portal-admins-list');
    var teacherSel = document.getElementById('pam-teacher-select');
    var pagesList = document.getElementById('pam-pages-list');
    var allBtn = document.getElementById('pam-mods-all-btn');
    var clrBtn = document.getElementById('pam-mods-clear-btn');
    var saveBtn = document.getElementById('pam-save-btn');
    var cancelBtn = document.getElementById('pam-cancel-btn');
    var closeBtn = document.getElementById('pam-close-btn');
    var revokeBtn = document.getElementById('pam-revoke-btn');
    var modalEl = document.getElementById('modal-portal-admin');

    if (!listEl && !addBtn) return;
    _pamEventsBound = true;

    if (deptFilter) deptFilter.addEventListener('change', filterPortalAdminsList);
    if (pageFilter) pageFilter.addEventListener('change', filterPortalAdminsList);
    if (catFilter) catFilter.addEventListener('change', filterPortalAdminsList);
    if (searchInput) {
      searchInput.addEventListener('input', function () {
        if (_paSearchTimer) clearTimeout(_paSearchTimer);
        _paSearchTimer = setTimeout(filterPortalAdminsList, 120);
      });
    }
    var viewPeopleBtn = document.getElementById('pa-view-people');
    if (viewPeopleBtn) viewPeopleBtn.addEventListener('click', function () { setPageAccessView('people'); });
    if (viewNormalBtn) viewNormalBtn.addEventListener('click', function () { setPageAccessView('normal'); });
    if (viewTableBtn) viewTableBtn.addEventListener('click', function () { setPageAccessView('table'); });
    if (toggleAllBtn) {
      toggleAllBtn.addEventListener('click', function () {
        var filtered = paGetFilteredPages();
        var anyExpanded = filtered.some(function (e) { return !_paState.collapsed[e.page.key]; });
        filtered.forEach(function (e) {
          if (anyExpanded) _paState.collapsed[e.page.key] = true;
          else delete _paState.collapsed[e.page.key];
        });
        renderPortalAdminsList();
      });
    }
    if (pillsEl) {
      pillsEl.addEventListener('click', function (e) {
        var btn = e.target && e.target.closest ? e.target.closest('[data-pa-jump]') : null;
        if (!btn) return;
        var targetKey = btn.getAttribute('data-pa-jump') || '';
        _paState.pageFilter = (_paState.pageFilter === targetKey && targetKey) ? '' : targetKey;
        var pf = document.getElementById('pa-page-filter');
        if (pf) pf.value = _paState.pageFilter;
        if (targetKey) delete _paState.collapsed[targetKey];
        renderPortalAdminsList();
      });
    }
    if (refreshBtn) refreshBtn.addEventListener('click', loadExecutivePortalAdmins);
    if (addBtn) addBtn.addEventListener('click', function () { openPortalAdminModal(null, null, null); });
    if (teacherSel) teacherSel.addEventListener('change', onPortalAdminTeacherSelect);
    if (saveBtn) saveBtn.addEventListener('click', savePortalAdmin);
    if (cancelBtn) cancelBtn.addEventListener('click', closePortalAdminModal);
    if (closeBtn) closeBtn.addEventListener('click', closePortalAdminModal);
    if (revokeBtn) {
      revokeBtn.addEventListener('click', function () {
        var gEl = document.getElementById('pam-grant-id');
        var nEl = document.getElementById('pam-prev-name');
        revokePortalAdminDirect(gEl ? gEl.value : '', nEl ? nEl.textContent : 'this user', _pamModalState.editTeacherId);
      });
    }
    if (modalEl) {
      modalEl.addEventListener('click', function (e) {
        var presetBtn = e.target && e.target.closest ? e.target.closest('[data-pam-days]') : null;
        if (presetBtn) {
          pamSetDatePreset(Number(presetBtn.getAttribute('data-pam-days') || 0));
        }
      });
    }
    if (allBtn) {
      allBtn.addEventListener('click', function () {
        PA_GRANTABLE_PAGES.forEach(function (def) {
          if (!pamIsPageAllowedForCaller(def.key)) return;
          if (!_pamModalState.pages[def.key]) _pamModalState.pages[def.key] = pamInitPageState(def, true, null);
          _pamModalState.pages[def.key].selected = true;
        });
        pamRenderPagesList();
      });
    }
    if (clrBtn) {
      clrBtn.addEventListener('click', function () {
        PA_GRANTABLE_PAGES.forEach(function (def) {
          if (_pamModalState.pages[def.key]) _pamModalState.pages[def.key].selected = false;
        });
        pamRenderPagesList();
      });
    }
    if (pagesList) {
      pagesList.addEventListener('click', function (e) {
        var target = e.target;
        if (!target || !target.closest) return;
        if (target.closest('[data-pam-page-chk]')) return;
        var allTabsBtn = target.closest('[data-pam-tabs-all]');
        if (allTabsBtn) {
          var k1 = allTabsBtn.getAttribute('data-pam-tabs-all');
          var d1 = pamGetPageDef(k1);
          if (d1 && _pamModalState.pages[k1]) {
            _pamModalState.pages[k1].tabs = d1.tabs.map(function (p) { return p[0]; });
            pamRenderPagesList();
          }
          return;
        }
        var noneTabsBtn = target.closest('[data-pam-tabs-none]');
        if (noneTabsBtn) {
          var k2 = noneTabsBtn.getAttribute('data-pam-tabs-none');
          if (_pamModalState.pages[k2]) {
            _pamModalState.pages[k2].tabs = [];
            pamRenderPagesList();
          }
          return;
        }
        var allActsBtn = target.closest('[data-pam-acts-all]');
        if (allActsBtn) {
          var k3 = allActsBtn.getAttribute('data-pam-acts-all');
          var d3 = pamGetPageDef(k3);
          if (d3 && _pamModalState.pages[k3]) {
            _pamModalState.pages[k3].actions = d3.actions.slice();
            pamRenderPagesList();
          }
          return;
        }
        var viewActsBtn = target.closest('[data-pam-acts-view]');
        if (viewActsBtn) {
          var k4 = viewActsBtn.getAttribute('data-pam-acts-view');
          if (_pamModalState.pages[k4]) {
            _pamModalState.pages[k4].actions = ['view'];
            pamRenderPagesList();
          }
          return;
        }
        var head = target.closest('[data-pam-toggle-expand]');
        if (head) {
          var k5 = head.getAttribute('data-pam-toggle-expand');
          if (_pamModalState.expanded[k5]) delete _pamModalState.expanded[k5];
          else _pamModalState.expanded[k5] = true;
          pamRenderPagesList();
        }
      });
      pagesList.addEventListener('change', function (e) {
        var el = e.target;
        if (!el) return;
        var pChk = el.getAttribute('data-pam-page-chk');
        if (pChk && _pamModalState.pages[pChk]) {
          _pamModalState.pages[pChk].selected = Boolean(el.checked);
          if (el.checked) _pamModalState.expanded[pChk] = true;
          pamRenderPagesList();
          return;
        }
        var tPage = el.getAttribute('data-pam-tab');
        if (tPage && _pamModalState.pages[tPage]) {
          var tabs = _pamModalState.pages[tPage].tabs;
          var idx = tabs.indexOf(el.value);
          if (el.checked && idx === -1) tabs.push(el.value);
          else if (!el.checked && idx !== -1) tabs.splice(idx, 1);
          pamRenderPagesList();
          return;
        }
        var aPage = el.getAttribute('data-pam-act');
        if (aPage && _pamModalState.pages[aPage] && el.value !== 'view') {
          var acts = _pamModalState.pages[aPage].actions;
          var aIdx = acts.indexOf(el.value);
          if (el.checked && aIdx === -1) acts.push(el.value);
          else if (!el.checked && aIdx !== -1) acts.splice(aIdx, 1);
          if (acts.indexOf('view') === -1) acts.unshift('view');
          pamRenderPagesList();
        }
      });
    }
    if (listEl) {
      listEl.addEventListener('click', function (e) {
        var toggleBtn = e.target && e.target.closest ? e.target.closest('[data-pa-toggle-page]') : null;
        if (toggleBtn) {
          var pKey = toggleBtn.getAttribute('data-pa-toggle-page');
          if (_paState.collapsed[pKey]) delete _paState.collapsed[pKey];
          else _paState.collapsed[pKey] = true;
          renderPortalAdminsList();
          return;
        }
        var showAllBtn = e.target && e.target.closest ? e.target.closest('[data-pa-show-all]') : null;
        if (showAllBtn) {
          var sKey = showAllBtn.getAttribute('data-pa-show-all');
          if (_paState.expandedUsers[sKey]) delete _paState.expandedUsers[sKey];
          else _paState.expandedUsers[sKey] = true;
          renderPortalAdminsList();
          return;
        }
        var addPageBtn = e.target && e.target.closest ? e.target.closest('[data-pa-add-page]') : null;
        if (addPageBtn) {
          openPortalAdminModal(null, addPageBtn.getAttribute('data-pa-add-page'), null);
          return;
        }
        var addManageBtn = e.target && e.target.closest ? e.target.closest('[data-pa-add-manage]') : null;
        if (addManageBtn) {
          openPortalAdminModal(null, 'manage', null);
          return;
        }
        var editBtn = e.target && e.target.closest ? e.target.closest('.pa-edit-btn') : null;
        if (editBtn) {
          openPortalAdminModal(
            editBtn.getAttribute('data-teacher-id'),
            editBtn.getAttribute('data-page-key') || 'manage',
            editBtn.getAttribute('data-grant-id') || ''
          );
          return;
        }
        var openBtn = e.target && e.target.closest ? e.target.closest('.pa-open-btn') : null;
        if (openBtn) {
          (openBtn.getAttribute('data-kind') === 'student' ? window.openStudentAccount : window.openTeacherAccount)(openBtn.getAttribute('data-id'));
          return;
        }
        var revBtn = e.target && e.target.closest ? e.target.closest('.pa-revoke-btn') : null;
        if (revBtn) {
          revokePortalAdminDirect(
            revBtn.getAttribute('data-revoke-id'),
            revBtn.getAttribute('data-admin-name'),
            revBtn.getAttribute('data-teacher-id')
          );
        }
      });
    }
  }

  function switchExecutiveTab(tab) {
    var isSudo = isCurrentUserSudo();
    var isSuper = isCurrentUserSuperAdmin();
    var canRolesTab = (window.Guard && typeof window.Guard.canTab === 'function') ? window.Guard.canTab('admin', 'roles') : false;
    var hostelState = getHostelPortalState();
    var isHostelHidden = hostelState === 'hidden';
    var isHostelDisabled = hostelState === 'disabled';

    if ((!isSudo || isHostelHidden || isHostelDisabled) && tab === 'wardens') {
      tab = 'departments';
      if (isHostelDisabled && typeof dbToast === 'function') {
        dbToast('Hostel & Warden portal is currently disabled in Pages & Portal Access Control.', 'warn');
      }
    }
    if (!isSudo && tab === 'requests') {
      tab = 'departments';
    }
    if (!(isSudo || isSuper || canRolesTab) && tab === 'portal-admins') {
      tab = 'departments';
    }
    _rolesState.currentTab = tab || 'departments';

    ['departments', 'wardens', 'institution', 'requests', 'portal-admins'].forEach(function (t) {
      var btn = document.getElementById('rtab-btn-' + t);
      if (btn) {
        if ((t === 'wardens' && (!isSudo || isHostelHidden)) || (t === 'requests' && !isSudo) || (t === 'portal-admins' && !(isSudo || isSuper || canRolesTab))) {
          btn.hidden = true;
          btn.style.display = 'none';
        } else {
          btn.hidden = false;
          btn.style.display = '';
        }
        if (t === 'wardens') applyWardenTabState(btn, hostelState);
        btn.classList.toggle('act', t === _rolesState.currentTab);
      }

      var sec = document.getElementById('role-sec-' + t);
      if (sec) {
        if ((t === 'wardens' && (!isSudo || isHostelHidden || isHostelDisabled)) || (t === 'requests' && !isSudo) || (t === 'portal-admins' && !(isSudo || isSuper || canRolesTab))) {
          sec.hidden = true;
          sec.style.display = 'none';
        } else {
          var isActSec = (t === _rolesState.currentTab);
          sec.hidden = !isActSec;
          sec.style.display = isActSec ? 'block' : 'none';
        }
      }
    });

    var deptControls = document.getElementById('roles-dept-controls');
    if (deptControls) {
      deptControls.style.display = (_rolesState.currentTab === 'departments') ? 'flex' : 'none';
    }

    setTimeout(function () { updateExecutiveTabIndicator(true); }, 20);

    if (_rolesState.currentTab === 'departments') {
      loadExecutiveRolesOverview();
    } else if (_rolesState.currentTab === 'wardens') {
      if (isSudo) loadWardensOverview();
    } else if (_rolesState.currentTab === 'institution') {
      loadInstitutionOverview();
    } else if (_rolesState.currentTab === 'requests') {
      if (isSudo) loadAccessRequests();
    } else if (_rolesState.currentTab === 'portal-admins') {
      if (isSudo || isSuper || canRolesTab) loadExecutivePortalAdmins();
    }
  }

  // ── MANAGE PRIVILEGES DRAWER ──

  function openManagePrivilegesDrawer(deptId, autoOpenRole) {
    _rolesState.activeDeptId = deptId;
    openModal('drawer-backdrop-privileges');

    var titleEl = document.getElementById('dpriv-title');
    var metaEl = document.getElementById('dpriv-sub');
    if (titleEl) titleEl.textContent = 'Roles and access';
    if (metaEl) metaEl.textContent = 'Loading department roles and grants…';

    apiCall('/api/roles/departments/' + deptId)
      .then(function (data) {
        _rolesState.activeDeptData = data;
        renderPrivilegesDrawerContent(data);
        if (autoOpenRole && (isCurrentUserSudo() || ['ttCoordinator', 'secondaryTtCoordinator', 'placementCoordinator'].includes(autoOpenRole))) {
          var roles = data.roles || {};
          var holder = roles[autoOpenRole];
          openStaffPickerForRole(
            autoOpenRole,
            holder ? holder.teacherId : '',
            holder ? holder.teacherName : ''
          );
        }
      })
      .catch(function (err) {
        console.error('[openManagePrivilegesDrawer error]:', err);
        if (typeof window.dbToast === 'function') window.dbToast('Couldn’t load the department roles', 'error', err);
      });
  }

  function closeManagePrivilegesDrawer() {
    closeModal('drawer-backdrop-privileges');
  }

  function renderPrivilegesDrawerContent(data) {
    var dept = data.department;
    var roles = data.roles || {};
    var isSudo = isCurrentUserSudo();
    var privStaff = data.privilegedStaff || [];

    // ── Header: title + subtitle
    var titleEl = document.getElementById('dpriv-title');
    var metaEl  = document.getElementById('dpriv-sub');
    if (titleEl) titleEl.textContent = 'Roles and access';
    if (metaEl)  metaEl.textContent  = dept.name + (dept.code ? ' (' + dept.code + ')' : '');

    // ── Sidebar: dept badge chip
    var badgeEl = document.getElementById('dpriv-dept-badge');
    if (badgeEl) {
      if (dept.isSupporting) {
        badgeEl.textContent = 'Service department';
        badgeEl.style.display = '';
      } else {
        badgeEl.style.display = 'none';
      }
    }

    // ── Sidebar: avatar initials + name + meta
    var avatarEl = document.getElementById('dpriv-avatar-initials');
    var dNameEl  = document.getElementById('dpriv-dept-name');
    var dMetaEl  = document.getElementById('dpriv-dept-meta');
    var dChipEl  = document.getElementById('dpriv-dept-type-chip');
    if (avatarEl) {
      var initials = (dept.name || '').split(' ').slice(0, 2).map(function(w){ return w[0] || ''; }).join('').toUpperCase() || '\u2014';
      avatarEl.textContent = initials;
    }
    if (dNameEl) dNameEl.textContent = dept.name || '\u2014';
    if (dMetaEl) dMetaEl.textContent = [dept.code, dept.number].filter(Boolean).join(' \u00b7 ');
    if (dChipEl) {
      if (dept.isSupporting) { dChipEl.textContent = 'Service'; dChipEl.style.display = ''; }
      else { dChipEl.style.display = 'none'; }
    }

    // ── Sidebar: role summary audit rows
    function setSidebarAudit(id, holder, isOptional) {
      var el = document.getElementById(id);
      if (!el) return;
      if (holder) { el.textContent = holder.teacherName; el.className = ''; }
      else { el.textContent = isOptional ? 'None' : 'Unassigned'; el.className = 'dsa-pending'; }
    }
    setSidebarAudit('dsa-hod', roles.hod, false);
    setSidebarAudit('dsa-sa',  roles.superAdmin, false);
    setSidebarAudit('dsa-ttc', roles.ttCoordinator, false);
    var subEl = document.getElementById('dsa-sub');
    if (subEl) { subEl.textContent = privStaff.length; subEl.className = ''; }

    // ── Roles Section: 3-column card grid
    function renderRoleCard(roleKey, iconSvg, roleTitle, primaryHolder, primaryIsLocked, primaryIsRequired, secondaryHolder, secondaryKey, hasSecondary) {
      // Primary slot
      var primarySlotHtml;
      if (primaryHolder) {
        var changeBtn = primaryIsLocked
          ? '<span style="color:var(--tmu,#64748b);font-size:11.5px;display:flex;align-items:center;gap:4px;"><re-icon icon="lock" size="13"></re-icon> Locked</span>'
          : '<button class="dpriv-assign-btn" onclick="openStaffPickerForRole(\'' + roleKey + '\',\'' + _escJsArg(primaryHolder.teacherId) + '\',\'' + _escJsArg(primaryHolder.teacherName) + '\')">Change</button>';
        primarySlotHtml =
          '<div class="dpriv-slot">' +
            '<div class="dpriv-slot-header"><span>Primary</span><span>' + (primaryIsRequired ? 'Required' : 'Optional') + '</span></div>' +
            '<div class="dpriv-slot-row"><div><div class="dpriv-assigned-name">' + escapeHtml(primaryHolder.teacherName) + '</div>' +
            '<div class="dpriv-assigned-meta">' + escapeHtml(primaryHolder.teacherTrackId || '') + '</div></div>' + changeBtn + '</div>' +
          '</div>';
      } else {
        var assignBtn = primaryIsLocked
          ? '<span style="color:var(--tmu,#64748b);font-size:11.5px;display:flex;align-items:center;gap:4px;"><re-icon icon="lock" size="13"></re-icon> Locked</span>'
          : '<button class="dpriv-assign-btn" onclick="openStaffPickerForRole(\'' + roleKey + '\',\'\',\'\')">Assign</button>';
        primarySlotHtml =
          '<div class="dpriv-slot dpriv-slot-rq">' +
            '<div class="dpriv-slot-header"><span>Primary</span><span>' + (primaryIsRequired ? 'Required' : 'Optional') + '</span></div>' +
            '<div class="dpriv-slot-row">' +
              '<span class="dpriv-warn-badge"><svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 3l10 18H2z"/><path d="M12 10v5M12 18h.01"/></svg> Not assigned</span>' +
              assignBtn +
            '</div>' +
          '</div>';
      }

      // Secondary slot (optional)
      var secondarySlotHtml = '';
      if (hasSecondary) {
        if (secondaryHolder) {
          var secRemoveBtn = '<button class="btn-sm btn-ghost text-danger" style="margin-left:4px;" onclick="removeDepartmentRole(\'' + secondaryKey + '\')" title="Remove"><re-icon icon="x" size="13"></re-icon></button>';
          secondarySlotHtml =
            '<div class="dpriv-slot">' +
              '<div class="dpriv-slot-header"><span>Secondary</span><span>Optional</span></div>' +
              '<div class="dpriv-slot-row">' +
                '<div><div class="dpriv-assigned-name">' + escapeHtml(secondaryHolder.teacherName) + '</div>' +
                '<div class="dpriv-assigned-meta">' + escapeHtml(secondaryHolder.teacherTrackId || '') + '</div></div>' +
                '<button class="dpriv-assign-btn" onclick="openStaffPickerForRole(\'' + secondaryKey + '\',\'' + _escJsArg(secondaryHolder.teacherId) + '\',\'' + _escJsArg(secondaryHolder.teacherName) + '\')">Change</button>' +
                secRemoveBtn +
              '</div>' +
            '</div>';
        } else {
          secondarySlotHtml =
            '<div class="dpriv-slot">' +
              '<div class="dpriv-slot-header"><span>Secondary</span><span>Optional</span></div>' +
              '<div class="dpriv-slot-row">' +
                '<span class="dpriv-optional-nt">None (optional)</span>' +
                '<button class="dpriv-assign-btn" onclick="openStaffPickerForRole(\'' + secondaryKey + '\',\'\',\'\')">Assign</button>' +
              '</div>' +
            '</div>';
        }
      }

      return '<div class="dpriv-role-gc">' +
        '<div class="dpriv-role-gh"><i>' + iconSvg + '</i>' + roleTitle + '</div>' +
        primarySlotHtml + secondarySlotHtml +
      '</div>';
    }

    var hodIcon = '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 8l4 4 5-7 5 7 4-4-2 11H5z"/></svg>';
    var saIcon  = '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polygon points="7.86 2 16.14 2 22 7.86 22 16.14 16.14 22 7.86 22 2 16.14 2 7.86 7.86 2"/></svg>';
    var ttcIcon = '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3" y="4" width="18" height="18" rx="2" ry="2"/><line x1="16" y1="2" x2="16" y2="6"/><line x1="8" y1="2" x2="8" y2="6"/><line x1="3" y1="10" x2="21" y2="10"/></svg>';

    var rolesContainer = document.getElementById('dpriv-roles-list');
    if (rolesContainer) {
      rolesContainer.innerHTML =
        renderRoleCard('hod',           hodIcon,  'Head of Department',    roles.hod,            !isSudo, true,  roles.secondaryHod,           'secondaryHod',           true)  +
        renderRoleCard('superAdmin',    saIcon,   'Super Administrator',   roles.superAdmin,      !isSudo, true,  null,                         null,                     false) +
        renderRoleCard('ttCoordinator', ttcIcon,  'Timetable Coordinator', roles.ttCoordinator,   false,   true,  roles.secondaryTtCoordinator,  'secondaryTtCoordinator',  true);
    }

    // ── Privileged Staff Section
    var staffListEl = document.getElementById('dpriv-staff-list');
    if (staffListEl) {
      if (privStaff.length === 0) {
        staffListEl.className = 'dpriv-empty-row';
        staffListEl.innerHTML =
          '<i class="dpriv-empty-icon"><svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M20 21v-2a4 4 0 0 0-4-4H8a4 4 0 0 0-4 4v2"/><circle cx="12" cy="7" r="4"/></svg></i>' +
          'Nobody has extra access in this department.';
      } else {
        staffListEl.className = '';
        staffListEl.innerHTML = privStaff.map(function(ps) {
          var grantsHtml = (ps.grants || []).map(function(g) {
            var actionsStr = (g.actions || []).join(', ');
            var toStr = g.validTo ? 'until ' + new Date(g.validTo).toLocaleDateString('en-IN', { day: 'numeric', month: 'short' }) : 'permanent';
            return '<div style="font-size:11.5px;color:var(--td,#1e293b);margin-top:2px;">\u2022 <strong>' + escapeHtml(g.page) + '</strong> (' + escapeHtml(actionsStr) + ') \u00b7 <span style="color:var(--tmu,#64748b);">' + toStr + '</span> ' +
              '<button class="btn-xs btn-ghost text-danger" onclick="revokeStaffGrant(\'' + ps._id + '\', \'' + g._id + '\')" title="Revoke"><re-icon icon="trash2" size="11"></re-icon></button></div>';
          }).join('');
          return '<div class="priv-staff-item">' +
            '<div style="display:flex;justify-content:space-between;align-items:flex-start;">' +
              '<div><div style="font-weight:700;font-size:13px;color:var(--td,#1e293b);">' + escapeHtml(ps.fullName) + '</div>' +
              '<div style="font-size:11px;color:var(--tmu,#64748b);">' + escapeHtml(ps.employeeNo || '') + ' \u00b7 ' + escapeHtml(ps.designation || 'Faculty') + '</div></div>' +
            '</div>' +
            '<div style="margin-top:6px;padding-left:4px;">' + grantsHtml + '</div>' +
          '</div>';
        }).join('');
      }
    }

    // ── Bulk Permissions (Sudo only, hidden when pageBulk is 'hidden')
    var bulkWrap = document.getElementById('dpriv-bulk-wrap');
    var bulkChk  = document.getElementById('dpriv-bulk-chk');
    var bulkTag  = document.getElementById('dpriv-bulk-dept-tag');
    var bulkHidden = isPublicPageHidden('pageBulk');
    if (bulkTag && dept && dept.code) {
      bulkTag.textContent = dept.code + ' only';
    }
    if (bulkWrap) {
      var showBulkWrap = Boolean(isSudo && !bulkHidden);
      bulkWrap.hidden = !showBulkWrap;
      bulkWrap.style.display = showBulkWrap ? '' : 'none';
      if (showBulkWrap && bulkChk && roles.superAdmin) {
        bulkChk.checked = Boolean(data.superAdminSettings && data.superAdminSettings.bulkUploadsAllowed);
        bulkChk.onchange = function() { toggleSuperAdminBulk(roles.superAdmin.teacherId, bulkChk.checked); };
      }
    }

    // ── Class advisors can use Bulk imports (Sudo only, per department)
    var advChk = document.getElementById('dpriv-adv-chk');
    var advTag = document.getElementById('dpriv-adv-dept-tag');
    if (advTag && dept && dept.code) advTag.textContent = dept.code;
    if (advChk && dept && dept._id) {
      advChk.checked = Boolean(dept.bulkAdvisorAccess && dept.bulkAdvisorAccess.enabled);
      advChk.disabled = !isSudo;
      advChk.onchange = function () { toggleAdvisorBulkAccess(dept._id, advChk); };
    }

    // ── History Section
    var histList = document.getElementById('dpriv-history-list');
    var history  = data.history || [];
    var HIST_ROLE_LABELS = {
      hod: 'Head of Department',
      secondaryHod: 'Secondary HOD',
      superAdmin: 'Super Administrator',
      ttCoordinator: 'Timetable Coordinator',
      secondaryTtCoordinator: 'Secondary TT Coordinator',
      placementCoordinator: 'Placement Coordinator',
      classAdvisor: 'Class Advisor',
      secondaryClassAdvisor: 'Secondary Class Advisor',
      subAdmin: 'Sub-Admin Access',
      bulkUpload: 'Bulk Upload Permission',
      bulkAdvisorAccess: 'Advisor Bulk Access'
    };
    var HIST_BADGES = {
      assigned: { label: 'Assigned', cls: 'assigned' },
      replaced: { label: 'Replaced', cls: 'replaced' },
      removed: { label: 'Removed', cls: 'removed' },
      granted: { label: 'Delegated', cls: 'granted' },
      updated: { label: 'Updated', cls: 'updated' },
      revoked: { label: 'Revoked', cls: 'removed' },
      permission: { label: 'Permission', cls: 'updated' }
    };
    if (histList) {
      if (history.length === 0) {
        histList.className = 'dpriv-empty-row';
        histList.innerHTML =
          '<i class="dpriv-empty-icon"><svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="10"/><polyline points="12 6 12 12 16 14"/></svg></i>' +
          'No previous role changes recorded.';
      } else {
        histList.className = 'dpriv-hist-list';
        histList.innerHTML = history.slice(0, 15).map(function(h) {
          var rawDate = h.createdAt || h.to || h.from;
          var dateStr = rawDate ? new Date(rawDate).toLocaleString('en-IN', { day: 'numeric', month: 'short', year: 'numeric', hour: 'numeric', minute: '2-digit' }) : '';
          var actionType = h.actionType || (h.active === false ? 'removed' : 'assigned');
          var badge = HIST_BADGES[actionType] || { label: 'Updated', cls: 'updated' };
          var roleLabel = HIST_ROLE_LABELS[h.role] || h.role || 'Role';
          var summary = h.summary || (
            actionType === 'removed'
              ? (roleLabel + ' removed from ' + (h.teacherName || 'faculty'))
              : (roleLabel + ' assigned to ' + (h.teacherName || 'faculty') + (h.previousTeacherName ? ' (replacing ' + h.previousTeacherName + ')' : ''))
          );
          var metaParts = [];
          if (h.actorName) metaParts.push('by ' + escapeHtml(h.actorName));
          if (dateStr) metaParts.push(escapeHtml(dateStr));
          if (h.reason || h.endReason) metaParts.push(escapeHtml(h.reason || h.endReason));
          return '<div class="dpriv-hist-row">' +
            '<span class="dpriv-hist-badge ' + badge.cls + '">' + escapeHtml(badge.label) + '</span>' +
            '<div class="dpriv-hist-body">' +
              '<div class="dpriv-hist-summary">' + escapeHtml(summary) + '</div>' +
              (metaParts.length ? '<div class="dpriv-hist-meta">' + metaParts.join(' \u00b7 ') + '</div>' : '') +
            '</div>' +
          '</div>';
        }).join('');
      }
    }
  }

  // ── MANAGE ADVISORS DRAWER

  var _advisorsLoadSeq = 0;

  function renderAdvisorsLoadingState() {
    var listEl = document.getElementById('dadv-classes-list');
    if (!listEl) return;

    var cardHtml =
      '<div class="dpriv-role-gc dadv-skel-card">' +
        '<div class="dpriv-role-gh">' +
          '<span class="dadv-skel-box" style="width:28px;height:28px;border-radius:8px;flex:none;"></span>' +
          '<span class="dadv-skel-box" style="width:46%;height:15px;"></span>' +
          '<span class="dadv-skel-box" style="width:74px;height:13px;margin-left:auto;border-radius:99px;"></span>' +
        '</div>' +
        '<div class="dpriv-slot">' +
          '<div class="dpriv-slot-header"><span>Primary</span><span>Required</span></div>' +
          '<div class="dpriv-slot-row">' +
            '<div style="flex:1;display:flex;flex-direction:column;gap:6px;">' +
              '<span class="dadv-skel-box" style="width:58%;height:14px;"></span>' +
              '<span class="dadv-skel-box" style="width:38%;height:11px;"></span>' +
            '</div>' +
            '<span class="dadv-skel-box dadv-skel-btn"></span>' +
          '</div>' +
        '</div>' +
        '<div class="dpriv-slot">' +
          '<div class="dpriv-slot-header"><span>Secondary</span><span>Optional</span></div>' +
          '<div class="dpriv-slot-row">' +
            '<span class="dadv-skel-box" style="width:44%;height:13px;"></span>' +
            '<span class="dadv-skel-box dadv-skel-btn"></span>' +
          '</div>' +
        '</div>' +
      '</div>';

    listEl.innerHTML =
      '<div class="dadv-skel-batch" aria-busy="true" aria-label="Loading classes and advisor assignments">' +
        '<div class="ui-ldb" aria-hidden="true" style="margin-bottom:12px;"></div>' +
        '<div class="dadv-skel-heading">' +
          '<span class="dadv-skel-box" style="width:116px;height:12px;"></span>' +
          '<span class="dadv-skel-box" style="width:68px;height:18px;border-radius:99px;"></span>' +
        '</div>' +
        '<div class="dadv-classes-grid">' +
          cardHtml + cardHtml + cardHtml + cardHtml +
        '</div>' +
      '</div>';
  }

  function openManageAdvisorsDrawer(deptId) {
    _rolesState.activeDeptId = deptId;
    var seq = ++_advisorsLoadSeq;
    openModal('drawer-backdrop-advisors');

    var deptInfo = (_rolesState.overview || []).find(function (d) { return String(d._id) === String(deptId); }) ||
      ((typeof DB !== 'undefined' && Array.isArray(DB.get('depts'))) ? DB.get('depts').find(function (d) { return String(d._id) === String(deptId); }) : null);
    var titleEl = document.getElementById('dadv-title');
    var metaEl = document.getElementById('dadv-sub');
    var badgeEl = document.getElementById('dadv-dept-badge');
    if (titleEl) titleEl.textContent = 'Class advisors';
    if (metaEl) metaEl.textContent = (deptInfo && deptInfo.name) || 'Loading the classes…';
    if (badgeEl) badgeEl.style.display = 'none';
    renderAdvisorsLoadingState();

    apiCall('/api/roles/departments/' + deptId + '/advisors')
      .then(function (classes) {
        if (seq !== _advisorsLoadSeq) return;
        renderAdvisorsDrawerContent(classes, deptInfo);
      })
      .catch(function (err) {
        if (seq !== _advisorsLoadSeq) return;
        console.error('[openManageAdvisorsDrawer error]:', err);
        if (metaEl) metaEl.textContent = (deptInfo && deptInfo.code ? deptInfo.code + ' \u00b7 ' : '') + 'Unable to load advisor assignments';
        var listEl = document.getElementById('dadv-classes-list');
        if (listEl) {
          listEl.innerHTML =
            '<div class="dadv-error-box" role="alert">' +
              '<re-icon icon="alert-circle" size="18"></re-icon>' +
              '<span>Unable to load class advisors right now.</span>' +
            '</div>';
        }
        if (typeof window.dbToast === 'function') window.dbToast('Couldn’t load the class advisors. Please try again.', 'error');
      });
  }

  function closeManageAdvisorsDrawer() {
    closeModal('drawer-backdrop-advisors');
  }

  function _escJsArg(v) {
    return escapeHtml(String(v || '').replace(/\\/g, '\\\\').replace(/'/g, "\\'"));
  }

  function _batchSortScore(batchLabel) {
    var m = String(batchLabel || '').match(/(\d{4})/);
    return m ? parseInt(m[1], 10) : -1;
  }

  function renderAdvisorsDrawerContent(classes, deptInfo) {
    var listEl = document.getElementById('dadv-classes-list');
    if (!listEl) return;

    var list = Array.isArray(classes) ? classes : [];
    _rolesState.activeAdvisorsClasses = list;
    _rolesState.activeAdvisorsDept = deptInfo || null;
    var metaEl = document.getElementById('dadv-sub');
    var badgeEl = document.getElementById('dadv-dept-badge');
    var totalCount = list.length;
    var assignedCount = list.filter(function (c) { return Boolean(c.advisor); }).length;

    if (metaEl) {
      metaEl.textContent = [deptInfo && deptInfo.name, totalCount ? totalCount + (totalCount === 1 ? ' class' : ' classes') : 'no classes yet'].filter(Boolean).join(', ');
    }
    if (badgeEl) {
      if (totalCount > 0) {
        badgeEl.textContent = assignedCount === totalCount ? 'Every class has an advisor' : assignedCount + ' of ' + totalCount + ' with an advisor';
        badgeEl.style.display = '';
      } else {
        badgeEl.style.display = 'none';
      }
    }

    if (list.length === 0) {
      listEl.innerHTML =
        '<div class="dpriv-empty-row">' +
          '<i class="dpriv-empty-icon"><svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="9" cy="8" r="4"/><path d="M2 21c0-4 3-6 7-6s7 2 7 6"/></svg></i>' +
          'No classes registered in this department.' +
        '</div>';
      return;
    }

    // Group classes by batch (newest batch first; unassigned last)
    var groupsMap = Object.create(null);
    list.forEach(function (c) {
      var batchKey = String(c.batch || '').trim() || 'Unassigned Batch';
      if (!groupsMap[batchKey]) groupsMap[batchKey] = [];
      groupsMap[batchKey].push(c);
    });

    var batchKeys = Object.keys(groupsMap).sort(function (a, b) {
      if (a === 'Unassigned Batch') return 1;
      if (b === 'Unassigned Batch') return -1;
      var sa = _batchSortScore(a);
      var sb = _batchSortScore(b);
      if (sa !== sb) return sb - sa;
      return b.localeCompare(a);
    });

    var classIcon = '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M22 10v6M2 10l10-5 10 5-10 5z"/><path d="M6 12v5c0 2 3 3 6 3s6-1 6-3v-5"/></svg>';
    var warnIcon = '<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 3l10 18H2z"/><path d="M12 10v5M12 18h.01"/></svg>';
    var removeXIcon = '<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" aria-hidden="true"><path d="M18 6L6 18M6 6l12 12"/></svg>';

    listEl.innerHTML = batchKeys.map(function (batchKey) {
      var batchClasses = groupsMap[batchKey].slice().sort(function (a, b) {
        var ya = Number(a.year) || 0;
        var yb = Number(b.year) || 0;
        if (ya !== yb) return ya - yb;
        var sa = String(a.section || '');
        var sb = String(b.section || '');
        if (sa !== sb) return sa.localeCompare(sb);
        return String(a.name || '').localeCompare(String(b.name || ''));
      });
      var batchAssigned = batchClasses.filter(function (c) { return Boolean(c.advisor); }).length;
      var headingLabel = batchKey === 'Unassigned Batch' ? 'UNASSIGNED BATCH' : ('BATCH ' + escapeHtml(batchKey));

      var cardsHtml = batchClasses.map(function (c) {
        var hasAdvisor = Boolean(c.advisor);
        var hasSecAdvisor = Boolean(c.secondaryAdvisor);
        var subMeta = [c.year ? ('Year ' + c.year) : '', c.section ? ('Sec ' + c.section) : ''].filter(Boolean).join(' \u00b7 ');

        var primarySlotHtml;
        if (hasAdvisor) {
          primarySlotHtml =
            '<div class="dpriv-slot">' +
              '<div class="dpriv-slot-header"><span>Primary</span><span>Required</span></div>' +
              '<div class="dpriv-slot-row">' +
                '<div>' +
                  '<div class="dpriv-assigned-name">' + escapeHtml(c.advisor.fullName) + '</div>' +
                  '<div class="dpriv-assigned-meta">' + escapeHtml([c.advisor.employeeNo, c.advisor.designation].filter(Boolean).join(' \u00b7 ')) + '</div>' +
                '</div>' +
                '<div class="dadv-slot-actions">' +
                  '<button type="button" class="dpriv-assign-btn" onclick="openStaffPickerForClassAdvisor(\'' + _escJsArg(c._id) + '\', \'' + _escJsArg(c.advisor._id) + '\', \'' + _escJsArg(c.advisor.fullName) + '\')">Change</button>' +
                  '<button type="button" class="dadv-remove-btn" onclick="removeClassAdvisor(\'' + _escJsArg(c._id) + '\')" title="Remove primary advisor" aria-label="Remove primary advisor">' + removeXIcon + '</button>' +
                '</div>' +
              '</div>' +
            '</div>';
        } else {
          primarySlotHtml =
            '<div class="dpriv-slot dpriv-slot-rq">' +
              '<div class="dpriv-slot-header"><span>Primary</span><span>Required</span></div>' +
              '<div class="dpriv-slot-row">' +
                '<span class="dpriv-warn-badge">' + warnIcon + ' Not assigned</span>' +
                '<button type="button" class="dpriv-assign-btn" onclick="openStaffPickerForClassAdvisor(\'' + _escJsArg(c._id) + '\', \'\', \'\')">Assign</button>' +
              '</div>' +
            '</div>';
        }

        var secondarySlotHtml;
        if (hasSecAdvisor) {
          secondarySlotHtml =
            '<div class="dpriv-slot">' +
              '<div class="dpriv-slot-header"><span>Secondary</span><span>Optional</span></div>' +
              '<div class="dpriv-slot-row">' +
                '<div>' +
                  '<div class="dpriv-assigned-name">' + escapeHtml(c.secondaryAdvisor.fullName) + '</div>' +
                  '<div class="dpriv-assigned-meta">' + escapeHtml([c.secondaryAdvisor.employeeNo, c.secondaryAdvisor.designation].filter(Boolean).join(' \u00b7 ')) + '</div>' +
                '</div>' +
                '<div class="dadv-slot-actions">' +
                  '<button type="button" class="dpriv-assign-btn" onclick="openStaffPickerForSecondaryClassAdvisor(\'' + _escJsArg(c._id) + '\', \'' + _escJsArg(c.secondaryAdvisor._id) + '\', \'' + _escJsArg(c.secondaryAdvisor.fullName) + '\')">Change</button>' +
                  '<button type="button" class="dadv-remove-btn" onclick="removeSecondaryClassAdvisor(\'' + _escJsArg(c._id) + '\')" title="Remove secondary advisor" aria-label="Remove secondary advisor">' + removeXIcon + '</button>' +
                '</div>' +
              '</div>' +
            '</div>';
        } else {
          secondarySlotHtml =
            '<div class="dpriv-slot">' +
              '<div class="dpriv-slot-header"><span>Secondary</span><span>Optional</span></div>' +
              '<div class="dpriv-slot-row">' +
                '<span class="dpriv-optional-nt">None (optional)</span>' +
                '<button type="button" class="dpriv-assign-btn" onclick="openStaffPickerForSecondaryClassAdvisor(\'' + _escJsArg(c._id) + '\', \'\', \'\')">Assign</button>' +
              '</div>' +
            '</div>';
        }

        return '<div class="dpriv-role-gc">' +
          '<div class="dpriv-role-gh">' +
            '<i>' + classIcon + '</i>' +
            '<span>' + escapeHtml(c.name) + '</span>' +
            (subMeta ? '<span class="dadv-class-meta">' + escapeHtml(subMeta) + '</span>' : '') +
          '</div>' +
          primarySlotHtml +
          secondarySlotHtml +
        '</div>';
      }).join('');

      return '<section class="dpriv-section">' +
        '<h3 class="dpriv-section-heading dadv-batch-heading">' +
          '<span>' + headingLabel + '</span>' +
          '<span class="dadv-batch-meta">' + batchClasses.length + ' class' + (batchClasses.length === 1 ? '' : 'es') + ' \u00b7 ' + batchAssigned + ' assigned</span>' +
        '</h3>' +
        '<div class="dadv-classes-grid">' + cardsHtml + '</div>' +
      '</section>';
    }).join('');
  }

  // ── STAFF PICKER & ROLE CONFIRMATION ──

  var PICKER_ICONS = {
    crown: '<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M3 8l4 4 5-7 5 7 4-4-2 11H5z"/></svg>',
    shield: '<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polygon points="7.86 2 16.14 2 22 7.86 22 16.14 16.14 22 7.86 22 2 16.14 2 7.86 7.86 2"/></svg>',
    calendar: '<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="4" width="18" height="18" rx="2" ry="2"/><line x1="16" y1="2" x2="16" y2="6"/><line x1="8" y1="2" x2="8" y2="6"/><line x1="3" y1="10" x2="21" y2="10"/></svg>',
    advisor: '<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M22 10v6M2 10l10-5 10 5-10 5z"/><path d="M6 12v5c0 2 3 3 6 3s6-1 6-3v-5"/></svg>',
    warden: '<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M3 18v-6a3 3 0 0 1 3-3h12a3 3 0 0 1 3 3v6M3 18h18M6 9V7a2 2 0 0 1 2-2h8a2 2 0 0 1 2 2v2M5 21v-3M19 21v-3"/></svg>',
    principal: '<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="8" r="6"/><path d="M15.477 12.89 17 22l-5-3-5 3 1.523-9.11"/></svg>'
  };

  var ROLE_PICKER_CONFIG = {
    hod: {
      title: 'Choose the Head of Department',
      tierLabel: 'Primary \u00b7 required',
      tierType: 'primary',
      icon: PICKER_ICONS.crown,
      ctaLabel: 'Assign as HOD',
      previewRole: 'primary HOD',
      laterHint: 'You can change this later from Privileges.',
      toastRole: 'Head of Department',
      toastShort: 'primary HOD',
      defaultReason: 'Appointed via Manage Privileges'
    },
    secondaryHod: {
      title: 'Choose the Secondary HOD',
      tierLabel: 'Secondary \u00b7 optional',
      tierType: 'secondary',
      icon: PICKER_ICONS.crown,
      ctaLabel: 'Assign as Secondary HOD',
      previewRole: 'secondary HOD',
      laterHint: 'You can change or remove this anytime from Privileges.',
      toastRole: 'Secondary HOD',
      toastShort: 'secondary HOD',
      defaultReason: 'Appointed via Manage Privileges'
    },
    superAdmin: {
      title: 'Choose the Super Administrator',
      tierLabel: 'Primary \u00b7 required',
      tierType: 'primary',
      icon: PICKER_ICONS.shield,
      ctaLabel: 'Assign as Super Admin',
      previewRole: 'Super Administrator',
      laterHint: 'You can change this later from Privileges.',
      toastRole: 'Super Administrator',
      toastShort: 'Super Admin',
      defaultReason: 'Appointed via Manage Privileges'
    },
    ttCoordinator: {
      title: 'Choose the Timetable Coordinator',
      tierLabel: 'Primary \u00b7 required',
      tierType: 'primary',
      icon: PICKER_ICONS.calendar,
      ctaLabel: 'Assign as TTC',
      previewRole: 'primary Timetable Coordinator',
      laterHint: 'You can change this later from Privileges.',
      toastRole: 'Timetable Coordinator',
      toastShort: 'primary TTC',
      defaultReason: 'Appointed via Manage Privileges'
    },
    secondaryTtCoordinator: {
      title: 'Choose the Secondary TT Coordinator',
      tierLabel: 'Secondary \u00b7 optional',
      tierType: 'secondary',
      icon: PICKER_ICONS.calendar,
      ctaLabel: 'Assign as Secondary TTC',
      previewRole: 'secondary Timetable Coordinator',
      laterHint: 'You can change or remove this anytime from Privileges.',
      toastRole: 'Secondary TT Coordinator',
      toastShort: 'secondary TTC',
      defaultReason: 'Appointed via Manage Privileges'
    },
    placementCoordinator: {
      title: 'Choose the Placement Coordinator',
      tierLabel: 'Primary \u00b7 optional',
      tierType: 'secondary',
      icon: PICKER_ICONS.advisor,
      ctaLabel: 'Assign Coordinator',
      previewRole: 'Placement Coordinator',
      laterHint: 'You can change this later from Privileges.',
      toastRole: 'Placement Coordinator',
      toastShort: 'Placement Coordinator',
      defaultReason: 'Appointed via Manage Privileges'
    },
    classAdvisor: {
      title: 'Choose the Class Advisor',
      tierLabel: 'Primary \u00b7 required',
      tierType: 'primary',
      icon: PICKER_ICONS.advisor,
      ctaLabel: 'Assign as Advisor',
      previewRole: 'primary Class Advisor',
      laterHint: 'You can change this later from Class Advisors.',
      toastRole: 'Class Advisor',
      toastShort: 'primary advisor',
      defaultReason: 'Appointed via Class Advisors'
    },
    secondaryClassAdvisor: {
      title: 'Choose the Secondary Advisor',
      tierLabel: 'Secondary \u00b7 optional',
      tierType: 'secondary',
      icon: PICKER_ICONS.advisor,
      ctaLabel: 'Assign as Secondary Advisor',
      previewRole: 'secondary Class Advisor',
      laterHint: 'You can change or remove this anytime from Class Advisors.',
      toastRole: 'Secondary Class Advisor',
      toastShort: 'secondary advisor',
      defaultReason: 'Appointed via Class Advisors'
    },
    warden: {
      title: 'Choose the Hostel Warden',
      tierLabel: 'Primary \u00b7 required',
      tierType: 'primary',
      icon: PICKER_ICONS.warden,
      ctaLabel: 'Assign as Warden',
      previewRole: 'Hostel Warden',
      laterHint: 'You can change this later from Wardens.',
      toastRole: 'Hostel Warden',
      toastShort: 'warden',
      defaultReason: 'Appointed via Wardens'
    },
    principal: {
      title: 'Choose the College Principal',
      tierLabel: 'Primary \u00b7 required',
      tierType: 'primary',
      icon: PICKER_ICONS.principal,
      ctaLabel: 'Appoint as Principal',
      previewRole: 'College Principal',
      laterHint: 'You can change this later from Institution roles.',
      toastRole: 'College Principal',
      toastShort: 'College Principal',
      defaultReason: 'Appointed via Executive Roles'
    }
  };

  var ROLE_SHORT_LABELS = {
    hod: 'Primary HOD',
    secondaryHod: 'Secondary HOD',
    superAdmin: 'Super Admin',
    ttCoordinator: 'Primary TTC',
    secondaryTtCoordinator: 'Secondary TTC',
    placementCoordinator: 'Placement Coord.',
    classAdvisor: 'Class Advisor',
    secondaryClassAdvisor: 'Secondary Advisor',
    warden: 'Warden',
    principal: 'Principal'
  };

  function getRolePickerConfig(roleKey) {
    return ROLE_PICKER_CONFIG[roleKey] || {
      title: 'Select Faculty Member',
      tierLabel: 'Primary \u00b7 required',
      tierType: 'primary',
      icon: PICKER_ICONS.crown,
      ctaLabel: 'Assign Role',
      previewRole: roleKey || 'role holder',
      laterHint: 'You can change this later from Privileges.',
      toastRole: roleKey || 'Role',
      toastShort: roleKey || 'role',
      defaultReason: 'Appointed via Executive Roles'
    };
  }

  function notifyDb(msg, state) {
    if (state === 'error' && typeof window.dbToast === 'function') {
      window.dbToast(msg, 'error');
    }
  }

  function getActiveDeptSummary() {
    var dept = (_rolesState.activeDeptData && _rolesState.activeDeptData.department) || null;
    if (!dept && _rolesState.activeDeptId) {
      dept = (_rolesState.departments || []).find(function (d) { return String(d._id) === String(_rolesState.activeDeptId); }) || null;
    }
    if (!dept && typeof DB !== 'undefined' && Array.isArray(DB.get('depts')) && _rolesState.activeDeptId) {
      dept = DB.get('depts').find(function (d) { return String(d._id) === String(_rolesState.activeDeptId); }) || null;
    }
    return dept;
  }

  function formatDeptHeaderContext(dept) {
    if (!dept) return '';
    var codePart = [dept.code || dept.threeLetterCode || '', dept.number || ''].filter(Boolean).join(' ');
    return [dept.name || '', codePart].filter(Boolean).join(' \u00b7 ');
  }

  function getDeptShortLabel(dept) {
    if (!dept) return '';
    return dept.code || dept.threeLetterCode || dept.name || '';
  }

  function getIneligibleReasonLabel(staff, targetRole) {
    var held = Array.isArray(staff.rolesHeld) ? staff.rolesHeld : [];
    if (targetRole === 'superAdmin' && staff.isSudoAdmin) return 'Sudo Admin \u00b7 ineligible';
    if (targetRole === 'secondaryHod' && held.includes('hod')) return 'Holds Primary HOD';
    if (targetRole === 'hod' && held.includes('secondaryHod')) return 'Holds Secondary HOD';
    if (targetRole === 'secondaryTtCoordinator' && held.includes('ttCoordinator')) return 'Holds Primary TTC';
    if (targetRole === 'ttCoordinator' && held.includes('secondaryTtCoordinator')) return 'Holds Secondary TTC';
    if (targetRole === 'warden' && held.includes('warden')) return 'Already Block Warden';
    return 'Not eligible';
  }

  function bindStaffPickerModalEvents() {
    var modal = document.getElementById('modal-role-staff-picker');
    if (!modal || modal.dataset.rspBound === '1') return;
    modal.dataset.rspBound = '1';

    modal.addEventListener('click', function (e) {
      if (e.target === modal && !_rolesState.pickerSubmitting) {
        closeStaffPicker();
      }
    });

    var closeBtn = document.getElementById('rsp-close-btn');
    if (closeBtn) closeBtn.addEventListener('click', function () {
      if (!_rolesState.pickerSubmitting) closeStaffPicker();
    });

    var cancelBtn = document.getElementById('rsp-cancel-btn');
    if (cancelBtn) cancelBtn.addEventListener('click', function () {
      if (!_rolesState.pickerSubmitting) closeStaffPicker();
    });

    var confirmBtn = document.getElementById('rsp-confirm-btn');
    if (confirmBtn) confirmBtn.addEventListener('click', function () {
      confirmStaffPickerSelection();
    });

    var searchInput = document.getElementById('rsp-search-input');
    var clearBtn = document.getElementById('rsp-search-clear');
    if (searchInput) {
      searchInput.addEventListener('input', function () {
        if (clearBtn) clearBtn.style.display = searchInput.value ? 'grid' : 'none';
        filterStaffPickerList();
      });
    }
    if (clearBtn && searchInput) {
      clearBtn.addEventListener('click', function () {
        searchInput.value = '';
        clearBtn.style.display = 'none';
        filterStaffPickerList();
        searchInput.focus();
      });
    }

    var listEl = document.getElementById('rsp-staff-list');
    if (listEl) {
      listEl.addEventListener('click', function (e) {
        var row = e.target && e.target.closest ? e.target.closest('.rsp-staff-row') : null;
        if (!row || row.classList.contains('is-disabled') || row.disabled) return;
        var tid = row.getAttribute('data-teacher-id');
        if (tid) selectPickerTeacher(tid);
      });

      listEl.addEventListener('keydown', function (e) {
        var rows = Array.prototype.slice.call(listEl.querySelectorAll('.rsp-staff-row:not(.is-disabled)'));
        if (!rows.length) return;
        var idx = rows.indexOf(document.activeElement);
        if (e.key === 'ArrowDown') {
          e.preventDefault();
          var next = rows[(idx + 1) % rows.length];
          if (next) {
            next.focus();
            var nextId = next.getAttribute('data-teacher-id');
            if (nextId) selectPickerTeacher(nextId);
          }
        } else if (e.key === 'ArrowUp') {
          e.preventDefault();
          var prev = rows[(idx <= 0 ? rows.length - 1 : idx - 1)];
          if (prev) {
            prev.focus();
            var prevId = prev.getAttribute('data-teacher-id');
            if (prevId) selectPickerTeacher(prevId);
          }
        }
      });
    }
  }

  function setupStaffPickerModal(opts) {
    bindStaffPickerModalEvents();

    var roleKey = opts.roleKey;
    var cfg = getRolePickerConfig(roleKey);

    _rolesState.targetRole = roleKey;
    _rolesState.targetScopeId = opts.scopeId || null;
    _rolesState.targetScopeLabel = opts.scopeShort || '';
    _rolesState.targetContextSub = opts.contextLabel || '';
    _rolesState.expectedCurrentTeacherId = opts.currentTeacherId || null;
    _rolesState.expectedCurrentTeacherName = opts.currentTeacherName || '';
    _rolesState.selectedTeacherId = null;
    _rolesState.pickerSubmitting = false;
    _rolesState.eligibleStaff = [];

    var pickerModal = document.getElementById('modal-role-staff-picker');
    if (!pickerModal) return null;

    var iconEl = document.getElementById('rsp-role-icon');
    var titleEl = document.getElementById('rsp-title');
    var badgeEl = document.getElementById('rsp-role-badge');
    var ctxEl = document.getElementById('rsp-context-label');
    var searchInput = document.getElementById('rsp-search-input');
    var clearBtn = document.getElementById('rsp-search-clear');
    var listEl = document.getElementById('rsp-staff-list');
    var hintEl = document.getElementById('rsp-footer-hint');
    var confirmLabelEl = document.getElementById('rsp-confirm-label');

    if (iconEl) iconEl.innerHTML = cfg.icon;
    if (titleEl) titleEl.textContent = opts.titleOverride || cfg.title;
    if (badgeEl) {
      badgeEl.textContent = cfg.tierLabel;
      badgeEl.className = 'rsp-tier-pill ' + (cfg.tierType === 'secondary' ? 'is-secondary' : 'is-primary');
    }
    if (ctxEl) {
      ctxEl.textContent = opts.contextLabel || '';
      ctxEl.style.display = opts.contextLabel ? '' : 'none';
    }
    if (searchInput) searchInput.value = '';
    if (clearBtn) clearBtn.style.display = 'none';
    if (hintEl) hintEl.textContent = 'Loading faculty…';
    if (confirmLabelEl) confirmLabelEl.textContent = cfg.ctaLabel;
    if (listEl) listEl.innerHTML = window.MusterSkeleton ? window.MusterSkeleton.list(4) : '<div class="rsp-state-empty">Loading eligible faculty members…</div>';

    updateStaffPickerPreview();

    openModal(pickerModal);

    setTimeout(function () {
      if (searchInput && pickerModal.classList.contains('open')) {
        searchInput.focus();
      }
    }, 60);

    _rolesState.pickerRequestSeq = (_rolesState.pickerRequestSeq || 0) + 1;
    return _rolesState.pickerRequestSeq;
  }

  function openStaffPickerForRole(roleKey, currentTeacherId, currentTeacherName) {
    var dept = getActiveDeptSummary();
    var seq = setupStaffPickerModal({
      roleKey: roleKey,
      scopeId: _rolesState.activeDeptId,
      scopeShort: getDeptShortLabel(dept),
      contextLabel: formatDeptHeaderContext(dept),
      currentTeacherId: currentTeacherId,
      currentTeacherName: currentTeacherName
    });
    if (!seq) return;

    apiCall('/api/roles/departments/' + _rolesState.activeDeptId + '/staff?role=' + encodeURIComponent(roleKey))
      .then(function (staff) {
        if (seq !== _rolesState.pickerRequestSeq) return;
        _rolesState.eligibleStaff = sortStaffPickerRowsForRole(Array.isArray(staff) ? staff : [], _rolesState.targetRole);
        renderStaffPickerList(_rolesState.eligibleStaff);
      })
      .catch(function (err) {
        if (seq !== _rolesState.pickerRequestSeq) return;
        console.error('[staff picker error]:', err);
        var listEl = document.getElementById('rsp-staff-list');
        if (listEl) listEl.innerHTML = '<div class="rsp-state-empty" style="color:var(--danger);">Failed to load faculty list.</div>';
        if (typeof window.dbToast === 'function') window.dbToast('We couldn’t load the staff list just now. Please try again.', 'error');
      });
  }

  function openStaffPickerForClassAdvisor(classId, currentTeacherId, currentTeacherName) {
    var btn = (typeof event !== 'undefined' && event && event.type === 'click' && event.target && event.target.closest)
      ? event.target.closest('button[onclick*="openStaffPickerForClassAdvisor"]')
      : document.querySelector('[onclick*="openStaffPickerForClassAdvisor(\'' + classId + '\'"]');
    var cls = (_rolesState.activeAdvisorsClasses || []).find(function (c) { return String(c._id) === String(classId); });
    var dept = _rolesState.activeAdvisorsDept || getActiveDeptSummary();
    var clsName = cls ? cls.name : 'Selected Class';
    var ctx = [dept && dept.name ? dept.name : '', clsName].filter(Boolean).join(' \u00b7 ');

    var seq = setupStaffPickerModal({
      roleKey: 'classAdvisor',
      scopeId: classId,
      scopeShort: clsName,
      contextLabel: ctx,
      currentTeacherId: currentTeacherId,
      currentTeacherName: currentTeacherName
    });
    if (!seq) return;

    withBtn(btn, { busy: 'Loading…', done: 'Loaded' }, function () {
      return apiCall('/api/roles/departments/' + _rolesState.activeDeptId + '/staff?role=classAdvisor')
        .then(function (staff) {
          if (seq !== _rolesState.pickerRequestSeq) return;
          _rolesState.eligibleStaff = sortStaffPickerRowsForRole(Array.isArray(staff) ? staff : [], _rolesState.targetRole);
          renderStaffPickerList(_rolesState.eligibleStaff);
          return staff;
        });
    }).catch(function (err) {
      if (seq !== _rolesState.pickerRequestSeq) return;
      console.error('[staff picker error]:', err);
      if (typeof window.dbToast === 'function') {
        window.dbToast(currentTeacherId
          ? 'Unable to load the staff list right now. Wait a few seconds and try again.'
          : 'We couldn’t load the staff list just now. Please try again.', 'error');
      }
    });
  }

  function openStaffPickerForSecondaryClassAdvisor(classId, currentTeacherId, currentTeacherName) {
    var btn = (typeof event !== 'undefined' && event && event.type === 'click' && event.target && event.target.closest)
      ? event.target.closest('button[onclick*="openStaffPickerForSecondaryClassAdvisor"]')
      : document.querySelector('[onclick*="openStaffPickerForSecondaryClassAdvisor(\'' + classId + '\'"]');
    var cls = (_rolesState.activeAdvisorsClasses || []).find(function (c) { return String(c._id) === String(classId); });
    var dept = _rolesState.activeAdvisorsDept || getActiveDeptSummary();
    var clsName = cls ? cls.name : 'Selected Class';
    var ctx = [dept && dept.name ? dept.name : '', clsName].filter(Boolean).join(' \u00b7 ');

    var seq = setupStaffPickerModal({
      roleKey: 'secondaryClassAdvisor',
      scopeId: classId,
      scopeShort: clsName,
      contextLabel: ctx,
      currentTeacherId: currentTeacherId,
      currentTeacherName: currentTeacherName
    });
    if (!seq) return;

    withBtn(btn, { busy: 'Loading…', done: 'Loaded' }, function () {
      return apiCall('/api/roles/departments/' + _rolesState.activeDeptId + '/staff?role=secondaryClassAdvisor')
        .then(function (staff) {
          if (seq !== _rolesState.pickerRequestSeq) return;
          _rolesState.eligibleStaff = sortStaffPickerRowsForRole(Array.isArray(staff) ? staff : [], _rolesState.targetRole);
          renderStaffPickerList(_rolesState.eligibleStaff);
          return staff;
        });
    }).catch(function (err) {
      if (seq !== _rolesState.pickerRequestSeq) return;
      console.error('[staff picker error]:', err);
      if (typeof window.dbToast === 'function') {
        window.dbToast(currentTeacherId
          ? 'Unable to load the staff list right now. Wait a few seconds and try again.'
          : 'We couldn’t load the staff list just now. Please try again.', 'error');
      }
    });
  }

  function isHodPickerRole(roleKey) {
    return roleKey === 'hod' || roleKey === 'secondaryHod';
  }

  function getJoinedTimestamp(staff) {
    var raw = staff && (staff.joiningDate || staff.joined);
    if (!raw) return NaN;
    return new Date(raw).getTime();
  }

  function sortStaffPickerRowsForRole(staffList, roleKey) {
    var rows = Array.isArray(staffList) ? staffList.slice() : [];
    if (!isHodPickerRole(roleKey)) return rows;

    return rows.sort(function (a, b) {
      var aHeld = Array.isArray(a.rolesHeld) ? a.rolesHeld : [];
      var bHeld = Array.isArray(b.rolesHeld) ? b.rolesHeld : [];
      var aAdmin = (a.isSudoAdmin || a.isSuperAdmin || aHeld.includes('superAdmin')) ? 1 : 0;
      var bAdmin = (b.isSudoAdmin || b.isSuperAdmin || bHeld.includes('superAdmin')) ? 1 : 0;
      if (aAdmin !== bAdmin) return aAdmin - bAdmin;

      var aJoined = getJoinedTimestamp(a);
      var bJoined = getJoinedTimestamp(b);
      var aHasJoined = !isNaN(aJoined) ? 0 : 1;
      var bHasJoined = !isNaN(bJoined) ? 0 : 1;
      if (aHasJoined !== bHasJoined) return aHasJoined - bHasJoined;

      if (aHasJoined === 0 && aJoined !== bJoined) return aJoined - bJoined;

      return String(a.fullName || '').localeCompare(String(b.fullName || ''));
    });
  }

  function formatJoinedExperience(rawDate) {
    if (!rawDate) return '';
    var d = new Date(rawDate);
    if (isNaN(d.getTime())) return '';

    var now = new Date();
    var months = (now.getFullYear() - d.getFullYear()) * 12 + (now.getMonth() - d.getMonth());
    if (now.getDate() < d.getDate()) months--;
    if (months < 0) months = 0;

    var years = Math.floor(months / 12);
    var expStr = years >= 1
      ? (years + (years === 1 ? ' yr exp' : ' yrs exp'))
      : (months + (months === 1 ? ' mo exp' : ' mos exp'));

    var joinedStr;
    try {
      joinedStr = new Intl.DateTimeFormat('en-IN', { month: 'short', year: 'numeric' }).format(d);
    } catch (e) {
      joinedStr = String(d.getFullYear());
    }
    return 'Joined ' + joinedStr + ' (' + expStr + ')';
  }

  function renderStaffPickerList(staffList) {
    var listEl = document.getElementById('rsp-staff-list');
    var hintEl = document.getElementById('rsp-footer-hint');
    if (!listEl) return;

    var targetRole = _rolesState.targetRole;
    var isHodRole = isHodPickerRole(targetRole);
    var rows = sortStaffPickerRowsForRole(Array.isArray(staffList) ? staffList : [], targetRole);
    var totalAll = (_rolesState.eligibleStaff || []).length;
    var eligibleCount = rows.filter(function (s) { return Boolean(s.isEligible); }).length;

    if (hintEl) {
      if (totalAll === 0) {
        hintEl.textContent = '0 faculty members';
      } else if (rows.length !== totalAll) {
        hintEl.textContent = rows.length + ' of ' + totalAll + ' shown';
      } else {
        hintEl.textContent = eligibleCount + ' of ' + totalAll + ' eligible';
      }
    }

    if (rows.length === 0) {
      var hasQuery = Boolean((document.getElementById('rsp-search-input')?.value || '').trim());
      listEl.innerHTML = '<div class="rsp-state-empty">' +
        (hasQuery ? 'No faculty members match your search.' : 'No active faculty members in this department.') +
      '</div>';
      return;
    }

    var currentId = _rolesState.expectedCurrentTeacherId ? String(_rolesState.expectedCurrentTeacherId) : '';
    var selectedId = _rolesState.selectedTeacherId ? String(_rolesState.selectedTeacherId) : '';
    var checkSvg = '<svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="20 6 9 17 4 12"/></svg>';

    listEl.innerHTML = rows.map(function (s) {
      var tid = String(s._id);
      var isEligible = s.isEligible !== false;
      var isSelected = selectedId && tid === selectedId;
      var isCurrent = currentId && tid === currentId;
      var isSysAdmin = Boolean(s.isSudoAdmin || /system\s*admin/i.test(String(s.designation || '')));

      var pillsHtml = '';
      if (isCurrent) {
        pillsHtml += '<span class="rsp-pill rsp-pill-current">Current</span>';
      }
      if (!isEligible) {
        pillsHtml += '<span class="rsp-pill rsp-pill-ineligible">' + escapeHtml(getIneligibleReasonLabel(s, targetRole)) + '</span>';
      } else {
        var heldList = Array.isArray(s.rolesHeld) ? s.rolesHeld : [];
        var otherRoles = heldList.filter(function (r) { return r !== targetRole; });
        var extraAdminBadges = [];
        if (isHodRole) {
          if (s.isSudoAdmin) extraAdminBadges.push('Sudo Admin');
          else if (s.isSuperAdmin && !otherRoles.includes('superAdmin')) extraAdminBadges.push('Super Admin');
        }
        if (otherRoles.length > 0) {
          pillsHtml += otherRoles.slice(0, 2).map(function (r) {
            return '<span class="rsp-pill rsp-pill-held">' + escapeHtml(ROLE_SHORT_LABELS[r] || r) + '</span>';
          }).join('');
        }
        if (extraAdminBadges.length > 0) {
          pillsHtml += extraAdminBadges.map(function (lbl) {
            return '<span class="rsp-pill rsp-pill-held">' + escapeHtml(lbl) + '</span>';
          }).join('');
        }
      }

      var expMeta = isHodRole ? formatJoinedExperience(s.joiningDate || s.joined) : '';
      var metaText = [s.employeeNo || 'No ID', s.designation || 'Faculty', expMeta].filter(Boolean).join(' \u00b7 ');
      var rowCls = 'rsp-staff-row' + (isSelected ? ' is-selected' : '') + (!isEligible ? ' is-disabled' : '');

      return '' +
        '<button type="button" class="' + rowCls + '" role="radio" aria-checked="' + (isSelected ? 'true' : 'false') + '" data-teacher-id="' + escapeHtml(tid) + '"' + (!isEligible ? ' disabled aria-disabled="true"' : '') + '>' +
          '<span class="rsp-avatar' + (isSysAdmin ? ' is-admin' : '') + '" aria-hidden="true">' + escapeHtml(getInitials(s.fullName)) + '</span>' +
          '<span class="rsp-staff-info">' +
            '<span class="rsp-staff-name-row">' +
              '<span class="rsp-staff-name">' + escapeHtml(s.fullName) + '</span>' +
              pillsHtml +
            '</span>' +
            '<span class="rsp-staff-meta">' + escapeHtml(metaText) + '</span>' +
          '</span>' +
          '<span class="rsp-radio" aria-hidden="true">' + (isSelected ? checkSvg : '') + '</span>' +
        '</button>';
    }).join('');
  }

  function filterStaffPickerList() {
    var query = (document.getElementById('rsp-search-input')?.value || '').toLowerCase().trim();
    var filtered = (_rolesState.eligibleStaff || []).filter(function (s) {
      return (s.fullName || '').toLowerCase().includes(query) ||
             (s.employeeNo || '').toLowerCase().includes(query) ||
             (s.designation || '').toLowerCase().includes(query);
    });
    renderStaffPickerList(filtered);
  }

  function selectPickerTeacher(teacherId) {
    var teacher = (_rolesState.eligibleStaff || []).find(function (t) { return String(t._id) === String(teacherId); });
    if (!teacher || teacher.isEligible === false) return;

    _rolesState.selectedTeacherId = String(teacher._id);
    filterStaffPickerList();
    updateStaffPickerPreview();
  }

  function updateStaffPickerPreview() {
    var box = document.getElementById('rsp-preview-box');
    var confirmBtn = document.getElementById('rsp-confirm-btn');
    var confirmLabel = document.getElementById('rsp-confirm-label');
    if (!box) return;

    var role = _rolesState.targetRole;
    var cfg = getRolePickerConfig(role);
    var teacher = _rolesState.selectedTeacherId
      ? (_rolesState.eligibleStaff || []).find(function (t) { return String(t._id) === String(_rolesState.selectedTeacherId); })
      : null;

    if (!teacher) {
      box.className = 'rsp-preview-box is-empty';
      box.innerHTML = '<div class="rsp-preview-placeholder">Select an eligible faculty member above to preview and assign this role.</div>';
      if (confirmBtn) confirmBtn.disabled = true;
      if (confirmLabel) confirmLabel.textContent = cfg.ctaLabel;
      return;
    }

    var currentId = _rolesState.expectedCurrentTeacherId ? String(_rolesState.expectedCurrentTeacherId) : '';
    var isSameHolder = Boolean(currentId && String(teacher._id) === currentId);
    var scopeShort = _rolesState.targetScopeLabel || '';
    var scopePhrase = scopeShort
      ? ((role === 'classAdvisor' || role === 'secondaryClassAdvisor' || role === 'warden') ? (' for <strong>' + escapeHtml(scopeShort) + '</strong>') : (' of <strong>' + escapeHtml(scopeShort) + '</strong>'))
      : '';
    var prevName = _rolesState.expectedCurrentTeacherName || '';

    var mainHtml;
    var subText;
    if (isSameHolder) {
      box.className = 'rsp-preview-box is-unchanged';
      mainHtml = '<strong>' + escapeHtml(teacher.fullName) + '</strong> is already the ' + escapeHtml(cfg.previewRole) + scopePhrase + '.';
      subText = 'Choose a different faculty member to reassign this role.';
    } else {
      box.className = 'rsp-preview-box has-selection';
      if (prevName) {
        mainHtml = '<strong>' + escapeHtml(teacher.fullName) + '</strong> will replace <strong>' + escapeHtml(prevName) + '</strong> as the ' + escapeHtml(cfg.previewRole) + scopePhrase + '.';
      } else {
        mainHtml = '<strong>' + escapeHtml(teacher.fullName) + '</strong> will be the ' + escapeHtml(cfg.previewRole) + scopePhrase + '.';
      }
      subText = cfg.laterHint;
    }

    box.innerHTML =
      '<div class="rsp-preview-av" aria-hidden="true">' + escapeHtml(getInitials(teacher.fullName)) + '</div>' +
      '<div class="rsp-preview-text">' +
        '<div class="rsp-preview-main">' + mainHtml + '</div>' +
        '<div class="rsp-preview-sub">' + escapeHtml(subText) + '</div>' +
      '</div>';

    if (confirmBtn) confirmBtn.disabled = isSameHolder || _rolesState.pickerSubmitting;
    if (confirmLabel) confirmLabel.textContent = _rolesState.pickerSubmitting ? 'Assigning…' : cfg.ctaLabel;
  }

  function closeStaffPicker() {
    _rolesState.pickerSubmitting = false;
    _rolesState.selectedTeacherId = null;
    var pickerModal = document.getElementById('modal-role-staff-picker');
    if (pickerModal) {
      closeModal(pickerModal);
    }
  }

  function confirmStaffPickerSelection() {
    if (_rolesState.pickerSubmitting || !_rolesState.selectedTeacherId) return;
    return selectStaffForRole(_rolesState.selectedTeacherId);
  }

  async function selectStaffForRole(teacherId) {
    var teacher = (_rolesState.eligibleStaff || []).find(function (t) { return String(t._id) === String(teacherId); });
    if (!teacher) return;

    var role = _rolesState.targetRole;
    var cfg = getRolePickerConfig(role);
    var scopeId = _rolesState.targetScopeId;
    var scopeShort = _rolesState.targetScopeLabel || '';
    var expectedCurrentTeacherId = _rolesState.expectedCurrentTeacherId;
    var prevName = _rolesState.expectedCurrentTeacherName || '';
    var isReplacing = Boolean(expectedCurrentTeacherId);

    if (expectedCurrentTeacherId && String(expectedCurrentTeacherId) === String(teacherId)) {
      return;
    }

    var reason = isReplacing ? ('Replaced via ' + cfg.toastRole + ' picker') : cfg.defaultReason;

    var url = (role === 'classAdvisor')
      ? '/api/roles/classes/' + scopeId + '/advisor'
      : (role === 'secondaryClassAdvisor')
        ? '/api/roles/classes/' + scopeId + '/secondary-advisor'
        : (role === 'warden')
          ? '/api/roles/blocks/' + scopeId + '/warden'
          : (role === 'principal')
            ? '/api/roles/principal'
            : '/api/roles/departments/' + scopeId + '/' + role;

    _rolesState.pickerSubmitting = true;
    updateStaffPickerPreview();

    return apiCall(url, {
      method: 'PUT',
      body: {
        teacherId: teacherId,
        expectedCurrentTeacherId: expectedCurrentTeacherId,
        reason: reason
      }
    })
    .then(function () {
      closeStaffPicker();

      // Refresh active drawer & cards
      if (role === 'classAdvisor' || role === 'secondaryClassAdvisor') {
        openManageAdvisorsDrawer(_rolesState.activeDeptId);
      } else if (role === 'warden') {
        loadWardensOverview();
      } else if (role === 'principal') {
        loadInstitutionOverview();
      } else {
        openManagePrivilegesDrawer(_rolesState.activeDeptId);
      }
      loadExecutiveRolesOverview();

      // ── LINK WITH DEPARTMENT CARDS ──
      if (role === 'hod' || role === 'secondaryHod') {
        var localDepts = (typeof DB !== 'undefined' && DB.get('depts')) || [];
        var targetDept = localDepts.find(function (d) { return String(d._id) === String(scopeId); });
        if (targetDept) {
          if (role === 'hod') {
            targetDept.hodId = teacherId;
            targetDept.hodName = teacher.fullName;
          } else {
            targetDept.secondaryHodId = teacherId;
            targetDept.secondaryHodName = teacher.fullName;
          }
        }
        if (typeof renderDepartments === 'function') {
          renderDepartments();
        }
        if (typeof syncFromAPI === 'function') {
          syncFromAPI('depts', '/depts').then(function () {
            if (typeof renderDepartments === 'function') {
              renderDepartments();
            }
          });
        }
      }
    })
    .catch(function (err) {
      console.error('[assign role error]:', err);
      _rolesState.pickerSubmitting = false;
      updateStaffPickerPreview();

      if (err.status === 409) {
        closeStaffPicker();
        showPopup('Conflict: This role slot was recently updated by another administrator. Reloading current state...', 'Role Conflict Detected', 'warn');
        if (role === 'classAdvisor' || role === 'secondaryClassAdvisor') {
          openManageAdvisorsDrawer(_rolesState.activeDeptId);
        } else if (role === 'warden') {
          loadWardensOverview();
        } else if (role === 'principal') {
          loadInstitutionOverview();
        } else {
          openManagePrivilegesDrawer(_rolesState.activeDeptId);
        }
      } else {
        if (typeof window.dbToast === 'function') window.dbToast('Couldn’t save that role assignment. Please try again.', 'error');
      }
    });
  }

  async function removeDepartmentRole(roleKey) {
    var btn = (typeof event !== 'undefined' && event && event.target && event.target.closest)
      ? event.target.closest('button')
      : document.querySelector('[onclick*="removeDepartmentRole(\'' + roleKey + '\')"]');
    var cfg = getRolePickerConfig(roleKey);
    const ok = await showConfirm('Are you sure you want to remove the ' + cfg.toastRole + ' assignment?', 'Remove Role Assignment', null, null, { danger: true });
    if (!ok) return;

    var reason = await showPrompt('Please enter reason for removing this role:', 'Ended by administrator', 'Reason for Removal', { confirmText: 'Remove', danger: true });
    if (reason === null) return;

    return withBtn(btn, { busy: 'Removing…', done: 'Removed' }, function () {
      return apiCall('/api/roles/departments/' + _rolesState.activeDeptId + '/' + roleKey, {
        method: 'DELETE',
        body: { reason: reason }
      })
      .then(function () {
        openManagePrivilegesDrawer(_rolesState.activeDeptId);
        loadExecutiveRolesOverview();

        // ── LINK WITH DEPARTMENT CARDS ──
        if (roleKey === 'hod' || roleKey === 'secondaryHod') {
          var localDepts = (typeof DB !== 'undefined' && DB.get('depts')) || [];
          var targetDept = localDepts.find(function (d) { return String(d._id) === String(_rolesState.activeDeptId); });
          if (targetDept) {
            if (roleKey === 'hod') {
              targetDept.hodId = null;
              targetDept.hodName = '';
            } else {
              targetDept.secondaryHodId = null;
              targetDept.secondaryHodName = '';
            }
          }
          if (typeof renderDepartments === 'function') {
            renderDepartments();
          }
          if (typeof syncFromAPI === 'function') {
            syncFromAPI('depts', '/depts').then(function () {
              if (typeof renderDepartments === 'function') {
                renderDepartments();
              }
            });
          }
        }
      });
    }).catch(function (err) {
      console.error('[remove role error]:', err);
      if (typeof window.dbToast === 'function') window.dbToast('Something went wrong while removing the role', 'error', err);
    });
  }

  async function removeClassAdvisor(classId) {
    var btn = (typeof event !== 'undefined' && event && event.target && event.target.closest)
      ? event.target.closest('button')
      : document.querySelector('[onclick*="removeClassAdvisor(\'' + classId + '\')"]');
    const ok = await showConfirm('Are you sure you want to remove this class advisor assignment?', 'Remove Class Advisor', null, null, { danger: true });
    if (!ok) return;

    var reason = await showPrompt('Please enter reason for removal:', 'Advisor reassignment', 'Reason for Removal', { confirmText: 'Remove', danger: true });
    if (reason === null) return;

    return withBtn(btn, { busy: 'Removing…', done: 'Removed' }, function () {
      return apiCall('/api/roles/classes/' + classId + '/advisor', {
        method: 'DELETE',
        body: { reason: reason }
      })
      .then(function () {
        openManageAdvisorsDrawer(_rolesState.activeDeptId);
        loadExecutiveRolesOverview();
      });
    }).catch(function (err) {
      console.error('[remove advisor error]:', err);
      if (typeof window.dbToast === 'function') window.dbToast('Couldn’t remove the class advisor', 'error', err);
    });
  }

  async function removeSecondaryClassAdvisor(classId) {
    var btn = (typeof event !== 'undefined' && event && event.target && event.target.closest)
      ? event.target.closest('button')
      : document.querySelector('[onclick*="removeSecondaryClassAdvisor(\'' + classId + '\')"]');
    const ok = await showConfirm('Are you sure you want to remove this secondary class advisor?', 'Remove Secondary Advisor', null, null, { danger: true });
    if (!ok) return;

    var reason = await showPrompt('Please enter reason for removal:', 'Ended by administrator', 'Reason for Removal', { confirmText: 'Remove', danger: true });
    if (reason === null) return;

    return withBtn(btn, { busy: 'Removing…', done: 'Removed' }, function () {
      return apiCall('/api/roles/classes/' + classId + '/secondary-advisor', {
        method: 'DELETE',
        body: { reason: reason }
      })
      .then(function () {
        openManageAdvisorsDrawer(_rolesState.activeDeptId);
        loadExecutiveRolesOverview();
      });
    }).catch(function (err) {
      console.error('[remove secondary advisor error]:', err);
      if (typeof window.dbToast === 'function') window.dbToast('Couldn’t remove the secondary class advisor', 'error', err);
    });
  }

  async function revokeStaffGrant(teacherId, grantId) {
    var btn = (typeof event !== 'undefined' && event && event.target && event.target.closest)
      ? event.target.closest('button')
      : document.querySelector('[onclick*="revokeStaffGrant(\'' + teacherId + '\', \'' + grantId + '\')"]');
    const ok = await showConfirm('Revoke this delegated grant from faculty member?', 'Revoke Delegated Grant', null, null, { danger: true });
    if (!ok) return;

    return withBtn(btn, { busy: 'Revoking…', done: 'Revoked' }, function () {
      return apiCall('/api/roles/grants/' + teacherId + '/' + grantId, {
        method: 'DELETE'
      })
      .then(function () {
        openManagePrivilegesDrawer(_rolesState.activeDeptId);
      });
    }).catch(function (err) {
      console.error('[revoke grant error]:', err);
      if (typeof window.dbToast === 'function') window.dbToast('Couldn’t revoke the access', 'error', err);
    });
  }

  function toggleSuperAdminBulk(teacherId, enabled) {
    if (!teacherId) return;
    var want = Boolean(enabled);

    apiCall('/api/roles/super-admin/bulk-toggle', {
      method: 'PUT',
      body: { teacherId: teacherId, enabled: want }
    })
    .then(function () {
      if (_rolesState.activeDeptId) openManagePrivilegesDrawer(_rolesState.activeDeptId);
    })
    .catch(function (err) {
      console.error('[toggleSuperAdminBulk error]:', err);
      if (typeof window.dbToast === 'function') window.dbToast('Something went wrong while changing bulk access for the Super Admin', 'error', err);
    });
  }

  function toggleAdvisorBulkAccess(deptId, chk) {
    if (!deptId || !chk) return;
    var want = Boolean(chk.checked);
    chk.disabled = true;

    apiCall('/api/roles/departments/' + encodeURIComponent(deptId) + '/bulk-advisor-access', {
      method: 'PUT',
      body: { enabled: want }
    })
    .then(function () {
      if (_rolesState.activeDeptId) openManagePrivilegesDrawer(_rolesState.activeDeptId);
    })
    .catch(function (_dbErr) {
      chk.checked = !want;
      if (typeof window.dbToast === 'function') window.dbToast('Couldn’t update advisor bulk access', 'error', _dbErr);
    })
    .finally(function () { chk.disabled = false; });
  }

  // ── WARDENS MANAGEMENT

  function loadWardensOverview() {
    var container = document.getElementById('roles-wardens-container');
    if (!isCurrentUserSudo()) {
      if (container) {
        container.innerHTML = '<div style="text-align:center;padding:40px;color:var(--tmu);">Hostel wardens management is only accessible by Sudo Administrators.</div>';
      }
      return;
    }
    if (container) {
      container.innerHTML = _rolesSkeletonCards(4);
    }

    apiCall('/api/roles/wardens')
      .then(function (hostels) {
        _rolesState.wardens = hostels;
        renderWardensOverview(hostels);
      })
      .catch(function (err) {
        console.error('[loadWardensOverview error]:', err);
        if (container) {
          container.innerHTML = '<div style="padding:24px;text-align:center;color:#ef4444;">Unable to load wardens right now.</div>';
        }
        if (typeof window.dbToast === 'function') window.dbToast('Unable to load the wardens right now. Please try again.', 'error');
      });
  }

  function renderWardensOverview(hostels) {
    var container = document.getElementById('roles-wardens-container');
    if (!container) return;

    if (!Array.isArray(hostels) || hostels.length === 0) {
      container.innerHTML = '<div style="padding:40px;text-align:center;color:var(--tmu);background:#fff;border-radius:12px;border:1px solid var(--bdr);">No hostels registered in system.</div>';
      return;
    }

    container.innerHTML = hostels.map(function (h) {
      var iconName = h.gender === 'girls' ? 'home' : 'building2';
      var titleColor = h.gender === 'girls' ? '#db2777' : '#2563eb';

      var blocksHtml = (h.blocks || []).map(function (b) {
        var warden = b.warden;
        var wardenInfo = warden
          ? '<div style="font-weight:700;font-size:13px;color:var(--td);">' + escapeHtml(warden.fullName) + '</div>' +
            '<div style="font-size:11.5px;color:var(--tmu);">' + escapeHtml(warden.department || '') + '</div>'
          : '<div style="color:#ef4444;font-size:12.5px;font-weight:600;">⚠ No warden assigned</div>';

        var actionBtn = warden
          ? '<button class="btn-xs btn-out" onclick="openWardenPicker(\'' + b._id + '\', \'' + warden.teacherId + '\', \'' + h.gender + '\')">Change ▾</button>' +
            '<button class="btn-xs btn-ghost text-danger" style="margin-left:4px;" onclick="removeWarden(\'' + b._id + '\')" title="Remove"><re-icon icon="x" size="13"></re-icon></button>'
          : '<button class="btn-xs btn-pri" onclick="openWardenPicker(\'' + b._id + '\', \'\', \'' + h.gender + '\')">Assign ▾</button>';

        return '' +
          '<div class="warden-block-card">' +
            '<div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:6px;">' +
              '<div style="font-weight:700;font-size:13.5px;color:var(--td);">' + escapeHtml(b.name) + ' (' + escapeHtml(b.code) + ')</div>' +
              '<span style="font-size:11px;color:var(--tmu);">' + (b.floors || 1) + ' floors</span>' +
            '</div>' +
            '<div style="display:flex;justify-content:space-between;align-items:center;background:var(--bg2,#f8fafc);padding:8px 10px;border-radius:6px;">' +
              '<div>' + wardenInfo + '</div>' +
              '<div style="display:flex;align-items:center;">' + actionBtn + '</div>' +
            '</div>' +
          '</div>';
      }).join('');

      return '' +
        '<div class="card" style="margin-bottom:20px;padding:20px;border-radius:14px;">' +
          '<div style="display:flex;align-items:center;gap:10px;margin-bottom:14px;border-bottom:1px solid #f1f5f9;padding-bottom:10px;">' +
            '<re-icon icon="' + iconName + '" size="20" style="color:' + titleColor + ';"></re-icon>' +
            '<div style="font-size:16px;font-weight:800;color:var(--td);">' + escapeHtml(h.name) + ' (' + escapeHtml(h.code) + ')</div>' +
            '<span class="badge" style="margin-left:auto;text-transform:uppercase;font-size:11px;padding:2px 8px;border-radius:4px;background:#f3f4f6;">' + escapeHtml(h.gender) + '</span>' +
          '</div>' +
          '<div style="display:grid;grid-template-columns:repeat(auto-fill, minmax(280px, 1fr));gap:12px;">' +
            blocksHtml +
          '</div>' +
        '</div>';
    }).join('');
  }

  async function openWardenPicker(blockId, currentTeacherId, hostelGender) {
    var btn = (typeof event !== 'undefined' && event && event.type === 'click' && event.target && event.target.closest)
      ? event.target.closest('button[onclick*="openWardenPicker"]')
      : document.querySelector('[onclick*="openWardenPicker(\'' + blockId + '\'"]');
    var matchedHostel = null;
    var matchedBlock = null;
    (_rolesState.wardens || []).forEach(function (h) {
      (h.blocks || []).forEach(function (b) {
        if (String(b._id) === String(blockId)) {
          matchedHostel = h;
          matchedBlock = b;
        }
      });
    });

    var currentTeacherName = matchedBlock && matchedBlock.warden ? matchedBlock.warden.fullName : '';
    var blockLabel = matchedBlock ? matchedBlock.name : 'Hostel Block';
    var ctxLabel = [matchedHostel ? matchedHostel.name : '', blockLabel, hostelGender === 'girls' ? 'Female Faculty Only' : ''].filter(Boolean).join(' \u00b7 ');

    var seq = setupStaffPickerModal({
      roleKey: 'warden',
      scopeId: blockId,
      scopeShort: blockLabel,
      contextLabel: ctxLabel,
      currentTeacherId: currentTeacherId,
      currentTeacherName: currentTeacherName
    });
    if (!seq) return;

    var staffUrl = '/api/roles/staff?role=warden' + (hostelGender === 'girls' ? '&gender=female' : '');
    return withBtn(btn, { busy: 'Loading…', done: 'Loaded' }, function () {
      return apiCall(staffUrl)
        .then(function (staff) {
          if (seq !== _rolesState.pickerRequestSeq) return;
          _rolesState.eligibleStaff = sortStaffPickerRowsForRole(Array.isArray(staff) ? staff : [], _rolesState.targetRole);
          renderStaffPickerList(_rolesState.eligibleStaff);
          return staff;
        });
    }).catch(function (err) {
      if (seq !== _rolesState.pickerRequestSeq) return;
      console.error('[warden picker error]:', err);
      if (typeof window.dbToast === 'function') {
        window.dbToast(currentTeacherId
          ? 'Assigning the warden didn’t work. Wait a few seconds and try again.'
          : 'Something went wrong while assigning the warden. Check your connection and try again.', 'error');
      }
    });
  }

  function openStaffPickerForPrincipal(currentTeacherId, currentTeacherName) {
    var seq = setupStaffPickerModal({
      roleKey: 'principal',
      scopeId: null,
      scopeShort: 'Institution',
      contextLabel: 'Institution-wide',
      currentTeacherId: currentTeacherId,
      currentTeacherName: currentTeacherName
    });
    if (!seq) return;

    apiCall('/api/roles/staff?role=principal')
      .then(function (staff) {
        if (seq !== _rolesState.pickerRequestSeq) return;
        _rolesState.eligibleStaff = sortStaffPickerRowsForRole(Array.isArray(staff) ? staff : [], _rolesState.targetRole);
        renderStaffPickerList(_rolesState.eligibleStaff);
      })
      .catch(function (err) {
        if (seq !== _rolesState.pickerRequestSeq) return;
        console.error('[principal picker error]:', err);
        if (typeof window.dbToast === 'function') window.dbToast('We couldn’t load the staff list just now', 'error', err);
      });
  }

  async function removeWarden(blockId) {
    var btn = (typeof event !== 'undefined' && event && event.target && event.target.closest)
      ? event.target.closest('button')
      : document.querySelector('[onclick*="removeWarden(\'' + blockId + '\')"]');
    const ok = await showConfirm('Are you sure you want to remove this block warden?', 'Remove Warden', null, null, { danger: true });
    if (!ok) return;

    var reason = await showPrompt('Reason for removal:', 'Ended warden assignment', 'Reason for Removal', { confirmText: 'Remove', danger: true });
    if (reason === null) return;

    return withBtn(btn, { busy: 'Removing…', done: 'Removed' }, function () {
      return apiCall('/api/roles/blocks/' + blockId + '/warden', {
        method: 'DELETE',
        body: { reason: reason || '' }
      })
      .then(function () {
        loadWardensOverview();
      });
    }).catch(function (err) {
      console.error('[remove warden error]:', err);
      if (typeof window.dbToast === 'function') window.dbToast('Couldn’t remove the warden', 'error', err);
    });
  }

  // ── INSTITUTION TAB ───

  function loadInstitutionOverview() {
    apiCall('/api/roles/institution')
      .then(function (inst) {
        var p = inst.principal;
        var pNameEl = document.getElementById('inst-principal-name');
        var pMetaEl = document.getElementById('inst-principal-meta');
        var pBadgeEl = document.getElementById('inst-principal-badge');
        var pBtnEl = document.getElementById('btn-reassign-principal');

        if (p) {
          if (pNameEl) pNameEl.textContent = p.fullName || '—';
          if (pMetaEl) pMetaEl.textContent = (p.employeeNo ? p.employeeNo + ' · ' : '') + (p.department || 'All Departments') + (p.email ? ' · ' + p.email : '');
          if (pBadgeEl) {
            pBadgeEl.textContent = 'Active (Principal)';
            pBadgeEl.style.background = 'rgba(34,197,94,0.1)';
            pBadgeEl.style.color = '#16a34a';
          }
          if (pBtnEl) {
            pBtnEl.onclick = function () {
              openStaffPickerForPrincipal(p.teacherId, p.fullName);
            };
          }
        } else {
          if (pNameEl) pNameEl.textContent = '— No Principal Appointed —';
          if (pMetaEl) pMetaEl.textContent = 'Click Appoint Principal to select an active faculty member.';
          if (pBadgeEl) {
            pBadgeEl.textContent = 'Unassigned';
            pBadgeEl.style.background = 'rgba(239,68,68,0.1)';
            pBadgeEl.style.color = '#ef4444';
          }
          if (pBtnEl) {
            pBtnEl.onclick = function () {
              openStaffPickerForPrincipal(null, null);
            };
          }
        }

        var sudoListEl = document.getElementById('inst-sudo-list');
        if (sudoListEl) {
          var suDos = inst.sudoAdmins || [];
          if (suDos.length === 0) {
            sudoListEl.innerHTML = '<span style="color:var(--tmu);">None registered</span>';
          } else {
            sudoListEl.innerHTML = suDos.map(function (s) {
              return '<div><strong>' + escapeHtml(s.fullName) + '</strong> (' + escapeHtml(s.employeeNo || 'Sudo') + ') · <span style="color:var(--tmu);">' + escapeHtml(s.department || 'Institution') + '</span></div>';
            }).join('');
          }
        }

        var superListEl = document.getElementById('inst-super-list');
        if (superListEl) {
          var supers = inst.superAdmins || [];
          if (supers.length === 0) {
            superListEl.innerHTML = '<span style="color:var(--tmu);">None assigned</span>';
          } else {
            superListEl.innerHTML = supers.map(function (s) {
              return '<div><strong>' + escapeHtml(s.name) + '</strong> · <span style="color:var(--tmu);">' + escapeHtml(s.trackId || '') + '</span></div>';
            }).join('');
          }
        }
      })
      .catch(function (err) {
        console.error('[loadInstitutionOverview institution error]:', err);
      });

    apiCall('/api/roles/history')
      .then(function (history) {
        var tbody = document.getElementById('inst-history-tbody');
        if (!tbody) return;

        if (!Array.isArray(history) || history.length === 0) {
          tbody.innerHTML = '<tr><td colspan="6" class="text-center" style="padding:20px;color:var(--tmu);">No role assignment history found.</td></tr>';
          return;
        }

        tbody.innerHTML = history.slice(0, 25).map(function (h) {
          var dateStr = new Date(h.createdAt || h.from).toLocaleDateString('en-IN', {
            day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit'
          });
          var statusStr = h.active
            ? '<span class="badge" style="background:#dcfce7;color:#15803d;font-size:11px;">Active</span>'
            : '<span class="badge" style="background:#fee2e2;color:#b91c1c;font-size:11px;">Ended</span>';

          return '' +
            '<tr>' +
              '<td>' + dateStr + '</td>' +
              '<td><strong style="color:var(--td);">' + escapeHtml(h.role) + '</strong></td>' +
              '<td>' + escapeHtml(h.scopeType || 'dept') + '</td>' +
              '<td>' + escapeHtml(h.teacherName) + '</td>' +
              '<td>' + escapeHtml(h.assignedBy?.name || 'System') + '</td>' +
              '<td>' + statusStr + (h.endReason ? ' <span style="font-size:11px;color:var(--tmu);">(' + escapeHtml(h.endReason) + ')</span>' : '') + '</td>' +
            '</tr>';
        }).join('');
      })
      .catch(function (err) {
        console.error('[loadInstitutionOverview history error]:', err);
      });
  }

  // ── SUB-ADMIN ACCESS REQUESTS & DELEGATED GRANTS
  var _activeApproveRequestId = null;

  function isHodUser(deptId) {
    var u = (typeof getUser === 'function' ? getUser() : null) || {};
    if (isSudoAdmin(u)) return true;
    var targetDept = deptId ? String(deptId) : '';
    if (u.isHod === true) {
      if (!targetDept) return true;
      return String(u.deptId || '') === targetDept;
    }
    if (Array.isArray(u.specials) && u.specials.some(function (s) { return s && s.option === 'isHod'; })) {
      if (!targetDept) return true;
      return String(u.deptId || '') === targetDept;
    }
    return false;
  }

  function toggleAllPageCheckboxes(checked) {
    document.querySelectorAll('.mdg-page-chk').forEach(function (chk) {
      var lbl = chk.closest('label');
      if (chk.disabled || isPublicPageHidden(MDG_PAGE_SETTING_MAP[chk.value]) || (lbl && (lbl.hidden || lbl.style.display === 'none'))) {
        chk.checked = false;
        return;
      }
      chk.checked = Boolean(checked);
    });
  }

  function loadAccessRequests() {
    var btn = (typeof event !== 'undefined' && event && event.type === 'click' && event.target && event.target.closest)
      ? event.target.closest('button[onclick*="loadAccessRequests"]')
      : null;
    var container = document.getElementById('roles-requests-container');
    if (container) {
      container.innerHTML = _rolesSkeletonList(5);
    }

    return withBtn(btn, { busy: 'Refreshing…', done: 'Refreshed' }, function () {
      return apiCall('/api/access-requests')
        .then(function (res) {
          var reqs = res.requests || [];
          _rolesState.allRequests = reqs;
          var pendingCount = reqs.filter(function (r) {
            return r.status === 'pending_hod' || r.status === 'pending_sudo' || r.status === 'pending';
          }).length;
          var badge = document.getElementById('badge-pending-requests');
          if (badge) {
            badge.textContent = pendingCount;
            badge.style.display = pendingCount > 0 ? 'inline-block' : 'none';
          }
          renderAccessRequests();
          return res;
        });
    }).catch(function (err) {
      console.error('[loadAccessRequests error]:', err);
      if (container) {
        container.innerHTML = '<div style="text-align:center;padding:40px;color:var(--tmu);">Unable to load access requests right now.</div>';
      }
      if (typeof window.dbToast === 'function') window.dbToast('Loading the access requests didn’t work. Give it another try.', 'error');
    });
  }

  function filterAccessRequestsByStatus(status) {
    _rolesState.requestFilter = status || 'all';
    ['all', 'pending', 'pending_hod', 'pending_sudo', 'approved', 'denied'].forEach(function (s) {
      var chip = document.getElementById('req-chip-' + s);
      if (chip) chip.classList.toggle('act', s === _rolesState.requestFilter);
    });
    renderAccessRequests();
  }

  function renderAccessRequests() {
    var container = document.getElementById('roles-requests-container');
    if (!container) return;
    var list = _rolesState.allRequests || [];
    var filter = _rolesState.requestFilter || 'all';
    if (filter !== 'all') {
      list = list.filter(function (r) {
        if (filter === 'approved') return r.status === 'approved' || r.status === 'approved_with_changes';
        if (filter === 'denied') return r.status === 'denied' || r.status === 'denied_by_hod';
        if (filter === 'pending_hod') return r.status === 'pending_hod';
        if (filter === 'pending_sudo') return r.status === 'pending_sudo' || r.status === 'pending';
        if (filter === 'pending') return r.status === 'pending' || r.status === 'pending_hod' || r.status === 'pending_sudo';
        return r.status === filter;
      });
    }

    if (list.length === 0) {
      container.innerHTML = '<div style="text-align:center;padding:40px;color:var(--tmu);font-size:13px;">No access requests found matching current filter.</div>';
      return;
    }

    var isSudo = isSudoAdmin();
    var userTrackId = sessionStorage.getItem('trackId') || '';

    container.innerHTML = '<div class="tw"><table class="tbl">' +
      '<thead><tr>' +
        '<th>ID</th>' +
        '<th>Faculty Member</th>' +
        '<th>Department</th>' +
        '<th>Modules & Rights</th>' +
        '<th>Duration & Expiry</th>' +
        '<th>Requested By</th>' +
        '<th>Workflow Status</th>' +
        '<th>Actions</th>' +
      '</tr></thead><tbody>' +
      list.map(function (req) {
        var statusBadge = '<span class="badge" style="background:#f1f5f9;color:#64748b;">' + escapeHtml(req.status) + '</span>';
        if (req.status === 'pending_hod') {
          statusBadge = '<span class="badge" style="background:#fef3c7;color:#b45309;font-weight:600;"><re-icon icon="clock" size="11"></re-icon> ⏳ Awaiting HOD</span>';
        } else if (req.status === 'pending_sudo') {
          var hodInfo = req.hodApproval?.decidedBy?.name ? '<div style="font-size:10px;font-weight:400;color:#4338ca;">HOD: ' + escapeHtml(req.hodApproval.decidedBy.name) + '</div>' : '';
          statusBadge = '<span class="badge" style="background:#e0e7ff;color:#4338ca;font-weight:600;"><re-icon icon="shield" size="11"></re-icon> ⏳ Awaiting Sudo</span>' + hodInfo;
        } else if (req.status === 'pending') {
          statusBadge = '<span class="badge" style="background:#fef3c7;color:#b45309;font-weight:600;">Pending Review</span>';
        } else if (req.status === 'approved') {
          statusBadge = '<span class="badge" style="background:#dcfce7;color:#15803d;font-weight:600;">✅ Approved & Active</span>';
        } else if (req.status === 'approved_with_changes') {
          statusBadge = '<span class="badge" style="background:#ccfbf1;color:#0f766e;font-weight:600;">✅ Approved (Adjusted)</span>';
        } else if (req.status === 'denied_by_hod') {
          statusBadge = '<span class="badge" style="background:#fee2e2;color:#b91c1c;font-weight:600;">❌ Denied by HOD</span>';
        } else if (req.status === 'denied') {
          statusBadge = '<span class="badge" style="background:#fee2e2;color:#b91c1c;font-weight:600;">❌ Denied by Sudo</span>';
        } else if (req.status === 'withdrawn') {
          statusBadge = '<span class="badge" style="background:#f3f4f6;color:#6b7280;">Withdrawn</span>';
        }

        var grantsStr = (req.grants || []).map(function (g) {
          var act = (g.actions || []).join(', ');
          return '<b>' + escapeHtml(g.page) + '</b> <span style="color:var(--tmu);font-size:11px;">(' + escapeHtml(act) + ')</span>';
        }).join('<br>');

        var datesStr = '';
        if (req.grants && req.grants[0]) {
          var g0 = req.grants[0];
          var toStr = g0.validTo ? new Date(g0.validTo).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric' }) : 'Permanent';
          datesStr = 'Until ' + toStr;
        }

        var canHodAct = isSudo || isHodUser(req.deptId);
        var actionsHtml = '—';

        if (req.status === 'pending_hod') {
          if (canHodAct && !isSudo) {
            // HODs decide access requests in the Controller Inbox.
            actionsHtml = '<a class="btn-xs btn-pri" href="/controller/inbox">Decide in Inbox</a>';
          } else if (canHodAct) {
            actionsHtml = '<div style="display:flex;gap:4px;flex-wrap:wrap;">' +
              '<button class="btn-xs btn-pri" onclick="hodApproveAccessRequest(\'' + req.requestId + '\')" title="Endorse as Department HOD"><re-icon icon="check" size="11"></re-icon> HOD Approve</button>' +
              '<button class="btn-xs btn-danger-out" onclick="hodDenyAccessRequest(\'' + req.requestId + '\')">Reject</button>' +
            '</div>';
          } else if (req.requestedBy && (req.requestedBy.trackId === userTrackId || req.forTeacherTrackId === userTrackId)) {
            actionsHtml = '<button class="btn-xs btn-danger-out" onclick="withdrawAccessRequest(\'' + req.requestId + '\')">Withdraw</button>';
          } else {
            actionsHtml = '<span style="font-size:11.5px;color:var(--tmu);">Awaiting HOD</span>';
          }
        } else if (req.status === 'pending_sudo' || req.status === 'pending') {
          if (isSudo) {
            actionsHtml = '<div style="display:flex;gap:4px;flex-wrap:wrap;">' +
              '<button class="btn-xs btn-pri" onclick="approveAccessRequest(\'' + req.requestId + '\')" title="Confirm and provision sub-admin privileges"><re-icon icon="check-check" size="11"></re-icon> Confirm (Sudo)</button>' +
              '<button class="btn-xs btn-out" onclick="openApproveWithChangesModal(\'' + req.requestId + '\')">Adjust</button>' +
              '<button class="btn-xs btn-danger-out" onclick="denyAccessRequest(\'' + req.requestId + '\')">Deny</button>' +
            '</div>';
          } else if (req.requestedBy && (req.requestedBy.trackId === userTrackId || req.forTeacherTrackId === userTrackId)) {
            actionsHtml = '<div style="display:flex;flex-direction:column;gap:3px;"><span style="font-size:11px;color:#4338ca;">Awaiting Sudo Confirmation</span><button class="btn-xs btn-danger-out" onclick="withdrawAccessRequest(\'' + req.requestId + '\')">Withdraw</button></div>';
          } else {
            actionsHtml = '<span style="font-size:11.5px;color:var(--tmu);">Awaiting Sudo Confirmation</span>';
          }
        } else if (req.decisionNote) {
          actionsHtml = '<span style="font-size:11px;color:var(--tmu);" title="' + escapeHtml(req.decisionNote) + '">Note: ' + escapeHtml(req.decisionNote.slice(0, 24)) + (req.decisionNote.length > 24 ? '…' : '') + '</span>';
        }

        var reasonTooltip = req.reason ? ' title="Reason: ' + escapeHtml(req.reason) + '"' : '';

        return '<tr>' +
          '<td style="font-weight:600;font-size:12px;">' + escapeHtml(req.requestId) + '</td>' +
          '<td><div style="font-weight:600;font-size:13px;"' + reasonTooltip + '>' + escapeHtml(req.forTeacherName || '—') + '</div>' +
            (req.reason ? '<div style="font-size:11px;color:var(--tmu);max-width:200px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">' + escapeHtml(req.reason) + '</div>' : '') +
          '</td>' +
          '<td><span class="badge-dept">' + escapeHtml(req.deptName || '—') + '</span></td>' +
          '<td style="font-size:12px;">' + grantsStr + '</td>' +
          '<td style="font-size:12px;color:var(--tmu);">' + datesStr + '</td>' +
          '<td style="font-size:12px;">' + escapeHtml(req.requestedBy?.name || '—') + ' <span style="font-size:11px;color:var(--tmu);">(' + escapeHtml(req.requestedBy?.role || '') + ')</span></td>' +
          '<td>' + statusBadge + '</td>' +
          '<td>' + actionsHtml + '</td>' +
        '</tr>';
      }).join('') +
      '</tbody></table></div>';
  }

  async function hodApproveAccessRequest(requestId) {
    var btn = (typeof event !== 'undefined' && event && event.target && event.target.closest)
      ? event.target.closest('button')
      : document.querySelector('[onclick*="hodApproveAccessRequest(\'' + requestId + '\')"]');
    const ok = await showConfirm('Endorse sub-admin access request ' + requestId + ' as Department HOD and forward for Sudo Admin confirmation?', 'HOD Approval', null, null, { confirmText: 'Endorse' });
    if (!ok) return;
    return withBtn(btn, { busy: 'Approving…', done: 'Approved' }, function () {
      return apiCall('/api/access-requests/' + requestId + '/hod-approve', { method: 'POST' })
        .then(function () {
          loadAccessRequests();
        });
    }).catch(function (err) {
      console.error('[hodApproveAccessRequest err]:', err);
      if (typeof window.dbToast === 'function') window.dbToast('Couldn’t approve the access request', 'error', err);
    });
  }

  async function hodDenyAccessRequest(requestId) {
    var btn = (typeof event !== 'undefined' && event && event.target && event.target.closest)
      ? event.target.closest('button')
      : document.querySelector('[onclick*="hodDenyAccessRequest(\'' + requestId + '\')"]');
    var reason = await showPrompt('Enter reason for denying access request ' + requestId + ':', '', 'HOD Denial Reason', { confirmText: 'Deny Request', required: true, requiredMessage: 'Please enter a reason before denying.' });
    if (!reason || !reason.trim()) return;
    return withBtn(btn, { busy: 'Rejecting…', done: 'Rejected' }, function () {
      return apiCall('/api/access-requests/' + requestId + '/hod-deny', {
        method: 'POST',
        body: { reason: reason.trim() }
      })
      .then(function () {
        loadAccessRequests();
      });
    }).catch(function (err) {
      console.error('[hodDenyAccessRequest err]:', err);
      if (typeof window.dbToast === 'function') window.dbToast('We couldn’t reject the access request just now', 'error', err);
    });
  }

  async function approveAccessRequest(requestId) {
    var btn = (typeof event !== 'undefined' && event && event.target && event.target.closest)
      ? event.target.closest('button')
      : document.querySelector('[onclick*="approveAccessRequest(\'' + requestId + '\')"]');
    const ok = await showConfirm('Confirm and provision sub-admin access privileges for ' + requestId + '?', 'Sudo Admin Confirmation', null, null, { confirmText: 'Give Access' });
    if (!ok) return;
    return withBtn(btn, { busy: 'Confirming…', done: 'Confirmed' }, function () {
      return apiCall('/api/access-requests/' + requestId + '/approve', { method: 'POST' })
        .then(function () {
          loadAccessRequests();
          if (_rolesState.activeDeptId && typeof openManagePrivilegesDrawer === 'function') {
            openManagePrivilegesDrawer(_rolesState.activeDeptId);
          }
        });
    }).catch(function (err) {
      console.error('[approve request err]:', err);
      if (typeof window.dbToast === 'function') window.dbToast('The access request wasn’t approved', 'error', err);
    });
  }

  function openApproveWithChangesModal(requestId) {
    var req = (_rolesState.allRequests || []).find(function (r) { return r.requestId === requestId; });
    if (!req) return;
    _activeApproveRequestId = requestId;

    var g0 = req.grants && req.grants[0] ? req.grants[0] : {};
    var toInput = document.getElementById('mac-valid-to');
    if (toInput) {
      var toDate = g0.validTo ? new Date(g0.validTo) : new Date(Date.now() + 7 * 24 * 60 * 60 * 1000);
      toInput.value = collegeTime(toDate);
    }

    var actions = g0.actions || ['view'];
    ['create', 'edit', 'publish', 'export', 'delete'].forEach(function (act) {
      var chk = document.getElementById('mac-act-' + act);
      if (chk) chk.checked = actions.includes(act);
    });

    var noteInput = document.getElementById('mac-decision-note');
    if (noteInput) noteInput.value = '';

    var modal = document.getElementById('modal-approve-with-changes');
    if (modal) {
      openModal(modal);
    }
  }

  function closeApproveChangesModal() {
    _activeApproveRequestId = null;
    var modal = document.getElementById('modal-approve-with-changes');
    if (modal) {
      closeModal(modal);
    }
  }

  function submitApproveWithChanges() {
    if (!_activeApproveRequestId) return;
    var toInput = document.getElementById('mac-valid-to');
    var noteInput = document.getElementById('mac-decision-note');
    if (!toInput || !toInput.value) {
      dbToast('Please select an adjusted valid date', 'warning');
      return;
    }
    if (!noteInput || !noteInput.value.trim()) {
      dbToast('Please enter a decision note explaining adjustments', 'warning');
      return;
    }

    var actions = ['view'];
    ['create', 'edit', 'publish', 'export', 'delete'].forEach(function (act) {
      var chk = document.getElementById('mac-act-' + act);
      if (chk && chk.checked) actions.push(act);
    });

    var req = (_rolesState.allRequests || []).find(function (r) { return r.requestId === _activeApproveRequestId; });
    var approvedGrants = (req && req.grants && req.grants.length > 0)
      ? req.grants.map(function (g) {
          return {
            page: g.page,
            scope: g.scope || 'department',
            deptId: g.deptId || req.deptId,
            actions: actions,
            validFrom: new Date(),
            validTo: new Date(toInput.value),
            enabled: true
          };
        })
      : [{
          page: 'manage',
          scope: 'department',
          deptId: req ? req.deptId : null,
          actions: actions,
          validFrom: new Date(),
          validTo: new Date(toInput.value),
          enabled: true
        }];

    var btn = (typeof event !== 'undefined' && event && event.target && event.target.closest)
      ? event.target.closest('button')
      : document.querySelector('[onclick*="submitApproveWithChanges"]');

    return withBtn(btn, {
      busy: 'Authorizing…',
      done: 'Authorized',
      doneMs: 700,
      onDone: function () { closeApproveChangesModal(); }
    }, function () {
      return apiCall('/api/access-requests/' + _activeApproveRequestId + '/approve-with-changes', {
        method: 'POST',
        body: {
          approvedGrants: approvedGrants,
          decisionNote: noteInput.value.trim()
        }
      })
      .then(function (res) {
        loadAccessRequests();
        if (_rolesState.activeDeptId && typeof openManagePrivilegesDrawer === 'function') {
          openManagePrivilegesDrawer(_rolesState.activeDeptId);
        }
        return res;
      });
    }).catch(function (err) {
      console.error('[approve with changes err]:', err);
      if (typeof window.dbToast === 'function') window.dbToast('Couldn’t approve the access request', 'error', err);
    });
  }

  async function denyAccessRequest(requestId) {
    var btn = (typeof event !== 'undefined' && event && event.target && event.target.closest)
      ? event.target.closest('button')
      : document.querySelector('[onclick*="denyAccessRequest(\'' + requestId + '\')"]');
    var reason = await showPrompt('Enter business reason for denying access request ' + requestId + ':', '', 'Deny Access Request', { required: true, requiredMessage: 'Please enter a reason before denying.' });
    if (!reason || !reason.trim()) return;

    return withBtn(btn, { busy: 'Denying…', done: 'Denied' }, function () {
      return apiCall('/api/access-requests/' + requestId + '/deny', {
        method: 'POST',
        body: { reason: reason.trim() }
      })
      .then(function () {
        loadAccessRequests();
      });
    }).catch(function (err) {
      console.error('[deny request err]:', err);
      if (typeof window.dbToast === 'function') window.dbToast('Something went wrong while denying the access request', 'error', err);
    });
  }

  async function withdrawAccessRequest(requestId) {
    var btn = (typeof event !== 'undefined' && event && event.target && event.target.closest)
      ? event.target.closest('button')
      : document.querySelector('[onclick*="withdrawAccessRequest(\'' + requestId + '\')"]');
    const ok = await showConfirm('Withdraw access request ' + requestId + '?', 'Withdraw Request');
    if (!ok) return;

    return withBtn(btn, { busy: 'Withdrawing…', done: 'Withdrawn' }, function () {
      return apiCall('/api/access-requests/' + requestId + '/withdraw', { method: 'POST' })
        .then(function () {
          loadAccessRequests();
        });
    }).catch(function (err) {
      console.error('[withdraw request err]:', err);
      if (typeof window.dbToast === 'function') window.dbToast('Withdrawing the request didn’t work', 'error', err);
    });
  }

  // ── DIRECT DELEGATION MODAL
  function openGrantModal(targetTeacherId) {
    var btn = (typeof event !== 'undefined' && event && event.type === 'click' && event.target && event.target.closest)
      ? event.target.closest('button[onclick*="openGrantModal"]')
      : null;
    var isSudo = isSudoAdmin();
    var modal = document.getElementById('modal-delegate-grant');
    if (!modal) return;

        var submitTxt = document.getElementById('mdg-submit-txt');
    var instOpt = document.getElementById('mdg-opt-inst');
    var teacherSel = document.getElementById('mdg-teacher-select');

        if (submitTxt) submitTxt.textContent = 'Send for approval';
    if (instOpt) {
      instOpt.disabled = !isSudo;
      if (!isSudo) {
        var scopeSel = document.getElementById('mdg-scope-select');
        if (scopeSel) scopeSel.value = 'department';
      }
    }

    // Populate faculty dropdown from active department or institution-wide staff
    if (teacherSel) {
      teacherSel.innerHTML = '<option value="">Loading faculty members…</option>';
      if (typeof SearchableDropdown !== 'undefined') {
        if (!SearchableDropdown.get(teacherSel)) {
          SearchableDropdown.attach(teacherSel, {
            kind: 'teacher',
            placeholder: 'Select faculty member…',
            searchPlaceholder: 'Search faculty by name, ID, or dept…',
            search: true,
            showIcon: true,
            display: 'block'
          });
        } else {
          SearchableDropdown.sync(teacherSel);
        }
      }

      var deptUrl = _rolesState.activeDeptId
        ? '/api/roles/departments/' + _rolesState.activeDeptId + '/staff?role=ttCoordinator'
        : '/api/roles/staff';

      withBtn(btn, { busy: 'Loading…', done: 'Loaded' }, function () {
        return apiCall(deptUrl)
          .then(function (res) {
            var staff = Array.isArray(res) ? res : (res.staff || []);
            if (staff.length === 0) {
              teacherSel.innerHTML = '<option value="">No faculty members available</option>';
              if (typeof SearchableDropdown !== 'undefined') {
                SearchableDropdown.sync(teacherSel);
              }
              return res;
            }
            teacherSel.innerHTML = '<option value="">Select faculty member…</option>' +
              staff.map(function (s) {
                var selected = targetTeacherId && String(s._id) === String(targetTeacherId) ? ' selected' : '';
                var deptTag = s.department ? ' · ' + escapeHtml(s.department) : '';
                var subTag = s.employeeNo || s.designation || 'Faculty';
                var badgeText = s.deptCode || s.department || '';
                return '<option value="' + s._id + '"' + selected +
                  ' data-name="' + escapeHtml(s.fullName) + '"' +
                  ' data-badge="' + escapeHtml(badgeText) + '"' +
                  ' data-sub="' + escapeHtml(s.employeeNo || '') + '"' +
                  '>' + escapeHtml(s.fullName) + ' (' + escapeHtml(subTag) + deptTag + ')</option>';
              }).join('');

            if (typeof SearchableDropdown !== 'undefined') {
              if (!SearchableDropdown.get(teacherSel)) {
                SearchableDropdown.attach(teacherSel, {
                  kind: 'teacher',
                  placeholder: 'Select faculty member…',
                  searchPlaceholder: 'Search faculty by name, ID, or dept…',
                  search: true,
                  showIcon: true,
                  display: 'block'
                });
              } else {
                SearchableDropdown.sync(teacherSel);
              }
            }
            return res;
          });
      }).catch(function () {
        teacherSel.innerHTML = '<option value="">Failed to load staff list</option>';
        if (typeof SearchableDropdown !== 'undefined') {
          SearchableDropdown.sync(teacherSel);
        }
        if (typeof window.dbToast === 'function') {
          window.dbToast((btn && btn.classList.contains('dpriv-btn-green'))
            ? 'Something went wrong while loading the department staff. Check your connection and try again.'
            : 'We couldn’t load the department staff just now. Please try again in a moment.', 'error');
        }
      });
    }

    // Preset 7 days by default
    setGrantDurationPreset(7);
    syncGrantModalPageOptions();

    openModal(modal);
  }

  function closeGrantModal() {
    var modal = document.getElementById('modal-delegate-grant');
    if (modal) {
      closeModal(modal);
      if (typeof SearchableDropdown !== 'undefined') {
        SearchableDropdown.closeAll();
      }
    }
  }

  function setGrantDurationPreset(days) {
    var toInput = document.getElementById('mdg-valid-to');
    if (!toInput) return;
    var toDate = new Date(Date.now() + days * 24 * 60 * 60 * 1000);
    toInput.value = collegeTime(toDate);
  }

  function submitGrantOrRequest(e) {
    if (e) e.preventDefault();
    var isSudo = isSudoAdmin();
    var teacherId = document.getElementById('mdg-teacher-select')?.value;
    var scope = document.getElementById('mdg-scope-select')?.value || 'department';
    var validTo = document.getElementById('mdg-valid-to')?.value;
    var reason = document.getElementById('mdg-reason')?.value;

    // Collect checked pages (exclude any hidden portals)
    var selectedPages = [];
    document.querySelectorAll('.mdg-page-chk:checked').forEach(function (chk) {
      if (chk.value && !chk.disabled && !isPublicPageHidden(MDG_PAGE_SETTING_MAP[chk.value])) {
        selectedPages.push(chk.value);
      }
    });
    if (selectedPages.length === 0) {
      var singleSel = document.getElementById('mdg-page-select')?.value;
      if (singleSel && !isPublicPageHidden(MDG_PAGE_SETTING_MAP[singleSel])) selectedPages.push(singleSel);
    }

    if (!teacherId || selectedPages.length === 0 || !validTo || !reason) {
      dbToast('Please fill all required fields and select at least one page.', 'warning');
      return;
    }

    var actions = ['view'];
    ['create', 'edit', 'publish', 'export', 'delete'].forEach(function (act) {
      var chk = document.getElementById('mdg-act-' + act);
      if (chk && chk.checked) actions.push(act);
    });

    var submitBtn = document.getElementById('mdg-submit-btn');

    // Both Super Admin and Sudo Admin create sub-admin access requests
    return withBtn(submitBtn, {
      busy: 'Sending…',
      done: 'Sent',
      doneMs: 700,
      onDone: function () { closeGrantModal(); }
    }, function () {
      return apiCall('/api/access-requests', {
        method: 'POST',
        body: {
          forTeacherId: teacherId,
          pages: selectedPages,
          page: selectedPages[0],
          scope: isSudo ? scope : 'department',
          actions: actions,
          validFrom: new Date(),
          validTo: new Date(validTo),
          reason: reason
        }
      })
      .then(function (res) {
        loadAccessRequests();
        if (_rolesState.activeDeptId && typeof openManagePrivilegesDrawer === 'function') {
          openManagePrivilegesDrawer(_rolesState.activeDeptId);
        }
        return res;
      });
    }).catch(function (err) {
      console.error('[submitGrantOrRequest err]:', err);
      if (typeof window.dbToast === 'function') window.dbToast('Couldn’t send your access request', 'error', err);
    });
  }

  // Expose global controller functions
  window.loadExecutiveRolesOverview = loadExecutiveRolesOverview;
  window.loadAccessRequests = loadAccessRequests;
  window.filterAccessRequestsByStatus = filterAccessRequestsByStatus;
  window.approveAccessRequest = approveAccessRequest;
  window.hodApproveAccessRequest = hodApproveAccessRequest;
  window.hodDenyAccessRequest = hodDenyAccessRequest;
  window.toggleAllPageCheckboxes = toggleAllPageCheckboxes;
  window.openApproveWithChangesModal = openApproveWithChangesModal;
  window.closeApproveChangesModal = closeApproveChangesModal;
  window.submitApproveWithChanges = submitApproveWithChanges;
  window.denyAccessRequest = denyAccessRequest;
  window.withdrawAccessRequest = withdrawAccessRequest;
  window.openGrantModal = openGrantModal;
  window.closeGrantModal = closeGrantModal;
  window.setGrantDurationPreset = setGrantDurationPreset;
  window.submitGrantOrRequest = submitGrantOrRequest;
  window.renderDepartmentCards = renderDepartmentCards;
  window.filterExecutiveCards = filterExecutiveCards;
  window.setExecutiveFilter = setExecutiveFilter;
  window.switchExecutiveTab = switchExecutiveTab;
  window.openManagePrivilegesDrawer = openManagePrivilegesDrawer;
  window.closeManagePrivilegesDrawer = closeManagePrivilegesDrawer;
  window.openManageAdvisorsDrawer = openManageAdvisorsDrawer;
  window.closeManageAdvisorsDrawer = closeManageAdvisorsDrawer;
  window.openStaffPickerForRole = openStaffPickerForRole;
  window.openStaffPickerForClassAdvisor = openStaffPickerForClassAdvisor;
  window.openStaffPickerForSecondaryClassAdvisor = openStaffPickerForSecondaryClassAdvisor;
  window.openStaffPickerForSecondaryClassAdvisor = openStaffPickerForSecondaryClassAdvisor;
  window.openStaffPickerForPrincipal = openStaffPickerForPrincipal;
  window.openAssignPrincipalModal = openStaffPickerForPrincipal;
  window.selectStaffForRole = selectStaffForRole;
  window.selectPickerTeacher = selectPickerTeacher;
  window.confirmStaffPickerSelection = confirmStaffPickerSelection;
  window.closeStaffPicker = closeStaffPicker;
  window.filterStaffPickerList = filterStaffPickerList;
  window.removeDepartmentRole = removeDepartmentRole;
  window.removeClassAdvisor = removeClassAdvisor;
  window.removeSecondaryClassAdvisor = removeSecondaryClassAdvisor;
  window.removeSecondaryClassAdvisor = removeSecondaryClassAdvisor;
  window.revokeStaffGrant = revokeStaffGrant;
  window.toggleSuperAdminBulk = toggleSuperAdminBulk;
  window.loadWardensOverview = loadWardensOverview;
  window.openWardenPicker = openWardenPicker;
  window.removeWarden = removeWarden;
  window.loadInstitutionOverview = loadInstitutionOverview;
  window.loadExecutivePortalAdmins = loadExecutivePortalAdmins;
  window.filterPortalAdminsList = filterPortalAdminsList;
  window.setPageAccessView = setPageAccessView;
  window.openPortalAdminModal = openPortalAdminModal;
  window.closePortalAdminModal = closePortalAdminModal;
  window.savePortalAdmin = savePortalAdmin;
  window.revokePortalAdminDirect = revokePortalAdminDirect;
  window.updateExecutiveRolesTabVisibility = updateExecutiveRolesTabVisibility;

  // Auto-run tab visibility check when DOM is ready
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', updateExecutiveRolesTabVisibility);
  } else {
    updateExecutiveRolesTabVisibility();
  }

  // Modal naming aliases for forward compatibility
  window.openManagePrivilegesModal = openManagePrivilegesDrawer;
  window.closeManagePrivilegesModal = closeManagePrivilegesDrawer;

})(window, document);
