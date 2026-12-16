function escapeHtml(str) {
  if (str === null || str === undefined) return '';
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

var currentUser  = null;
var deptsData    = [];
var examsData    = [];
var calendarData = {};
var eaStudentList= [];
var _dmDayType   = 'working';
var _dmWorking   = true;
var _dmExamSession = 'forenoon';
var _dmWorkCustom = false;
var _dmNoteChip = '';
var _dmEventsBound = false;
var _manageTimingSets = null;
var _hasLocalDraft = false;

// Utils
function pad2(n){ return String(n).padStart(2,'0'); }
function todayStr(){ return typeof todayIST === 'function' ? todayIST() : (window.todayIST ? window.todayIST() : ''); }

function openUserProfile() {
  if (window.MusterSidebar) window.MusterSidebar.openProfile();
}
window.openUserProfile = openUserProfile;
function fmtDate(s){ if(!s) return '—'; var d=new Date(s+'T00:00:00'); return d.toLocaleDateString('en-IN',{day:'2-digit',month:'short',year:'numeric'}); }
function normalizeCalDateKey(d){
  if(!d) return '';
  if(typeof d === 'object' && d !== null) {
    if(d.dateKey) return d.dateKey;
    d = d.date;
  }
  if(!d) return '';
  if(typeof d === 'string') {
    if(/^\d{4}-\d{2}-\d{2}$/.test(d)) return d;
    if(d.indexOf('T') !== -1) return d.split('T')[0];
  }
  var dt = new Date(d);
  if(!isNaN(dt.getTime())) {
    return dt.getUTCFullYear() + '-' + pad2(dt.getUTCMonth() + 1) + '-' + pad2(dt.getUTCDate());
  }
  return String(d).split('T')[0];
}
function examDates(ex){
  var arr=(ex&&Array.isArray(ex.Dates))?ex.Dates.slice().sort():[];
  return { start: arr[0]||'', end: arr[arr.length-1]||'' };
}

function isManageReadOnly() {
  try {
    var access = JSON.parse(sessionStorage.getItem('eams_access') || '{}');
    if (access && access.flags && access.flags.isSudo) return false;
    var pageInfo = access && access.pages && access.pages.manage;
    if (!pageInfo) return true;
    var actions = pageInfo.actions || [];
    return !actions.includes('*') && !actions.includes('create') && !actions.includes('edit');
  } catch (e) {
    return false;
  }
}

function applyManageReadOnlyRestrictions() {
  if (!isManageReadOnly()) return;
  var selectors = [
    '#delete-month-btn',
    '#clear-draft-btn',
    'button[onclick*="generateMonthDefaults"]',
    'button[onclick*="saveCalendarMonth"]',
    'button[onclick*="openExamModal"]',
    'button[onclick*="clearExamList"]',
    'button[onclick*="openYearModal"]',
    'button[onclick*="openRegulationModal"]',
    'button[onclick*="saveDayModal"]',
    '#dm-save-btn',
    'button[onclick*="deleteExam"]',
    'button[onclick*="saveExam"]',
    'button[onclick*="deleteYear"]',
    'button[onclick*="saveYear"]',
    'button[onclick*="saveBatch"]',
    'button[onclick*="confirmDeleteCalendarMonth"]',
    'button[onclick*="saveRegulation"]',
    'button[onclick*="addBatchRow"]',
    'button[onclick*="quickAddBatch"]',
    'button[onclick*="addSemesterDateRow"]',
    'button[onclick*="openNewSetModal"]',
    'button[onclick*="openCloneSetModal"]',
    'button[onclick*="openAddSubjectModal"]',
    'button[onclick*="submitSetForApproval"]',
    'button[onclick*="approveSet"]',
    'button[onclick*="lockSet"]',
    'button[onclick*="openAmendSetModal"]',
    'button[onclick*="deleteSemesterSet"]',
    '.sm-trash-btn'
  ];
  selectors.forEach(function (sel) {
    document.querySelectorAll(sel).forEach(function (el) {
      el.style.display = 'none';
    });
  });
}

// Boot
(function() {
  currentUser = getUser();
  if (!currentUser) return;

  // Loader message sequence (3 s total)
  var LOADER_STEPS = [
    { t:    0, msg: 'Initializing Muster…' },
    { t: 700, msg: 'Connecting to Database…' },
    { t: 1200, msg: 'Fetching from Database…' },
    { t: 2200, msg: 'Almost ready…' },
  ];

  var loaderMsgEl = document.getElementById('loader-msg');

  function setLoaderMsg(idx, text) {
    if (!loaderMsgEl) return;
    loaderMsgEl.classList.add('msg-fade');
    setTimeout(function () {
      loaderMsgEl.textContent = text;
      loaderMsgEl.classList.remove('msg-fade');
      // Advance step dots (5 dots, indices 0-4)
      for (var s = 0; s < 5; s++) {
        var dot = document.getElementById('lstep-' + s);
        if (!dot) continue;
        dot.className = 'loader-step' + (s < idx ? ' done' : s === idx ? ' active' : '');
      }
    }, 130);
  }

  LOADER_STEPS.forEach(function (step, i) {
    if (i === 0) return; // first already set in HTML
    setTimeout(function () { setLoaderMsg(i, step.msg); }, step.t);
  });

  // Gate: both 3 s timer AND real sync must finish
  var timerDone = false;
  var fetchDone = false;
  var fetchCb   = null; // store the nav callback until gate opens

  function tryReveal() {
    if (!timerDone || !fetchDone) return;
    // Flush any toasts that fired during loading
    _loaderActive = false;
    var loader = document.getElementById('page-loader');
    if (loader) {
      loader.classList.add('loader-fade');
      setTimeout(function () {
        loader.style.display = 'none';
        // Fire queued toasts after loader is visually gone (one by one, stacked)
        if (typeof flushToastQueue === 'function') flushToastQueue();
      }, 360);
    }
    document.getElementById('app-shell').classList.add('vis');
    applyManageReadOnlyRestrictions();
    if (fetchCb) fetchCb();
  }

  // 3-second minimum display
  setTimeout(function () { timerDone = true; tryReveal(); }, 3000);

  var nm = currentUser.name || 'Admin', av = nm[0].toUpperCase();
  ['sb-av','topbar-av'].forEach(function(id){ var el=document.getElementById(id); if(el) el.textContent=av; });
  ['sb-name','topbar-name'].forEach(function(id){ var el=document.getElementById(id); if(el) el.textContent=nm; });
  
  var isAdm = typeof isAdminUser === 'function' ? isAdminUser(currentUser) : (currentUser && (['admin', 'sudo'].includes(currentUser.role) || Boolean(currentUser.isAdmin)));
  var isSudo = typeof isSudoAdmin === 'function' ? isSudoAdmin(currentUser) : (currentUser && ['admin', 'sudo'].includes(currentUser.role) && currentUser.adminFlag !== 'subadmin');
  var roleEl = document.querySelector('.sb-urole');
  if (roleEl) {
    roleEl.textContent = isSudo ? 'Sudo Administrator' : (isAdm ? 'Administrator' : (currentUser && currentUser.role === 'teacher' ? 'Faculty Member' : 'Admin'));
  }

  function applyManageSettings(pub) {
    if (!pub) return;
    window._pubSettings = pub;
    if (pub.institution) {
      var instShort = pub.institution.institutionShort || '';
      document.title = instShort ? ('Muster – Manage | ' + instShort) : 'Muster – Manage';
      var logoImg = document.getElementById('topbar-logo');
      if (logoImg && pub.institution.institutionLogoUrl) logoImg.src = pub.institution.institutionLogoUrl;
      var brandSub = document.getElementById('manage-brand-sub');
      if (brandSub && pub.institution.institutionShort) {
        brandSub.textContent = pub.institution.institutionShort + ' Muster';
      }
    }
    var pState = pub.pages ? pub.pages.pageManage : 'enabled';
    if (pState === 'hidden' || pState === false) {
      window.location.replace((currentUser && isAdminUser(currentUser)) ? '/admin' : '/teacher');
      return;
    }
    if (currentUser && !isAdminUser(currentUser)) {
      if (pState === 'disabled') {
        var selHidden = pub.pages && (pub.pages.pageSelector === 'hidden' || pub.pages.pageSelector === false);
        showPopup({
          title: 'Portal Disabled',
          message: 'Data & Exam Management portal is currently disabled for maintenance.',
          type: 'warn',
          onConfirm: function () { window.location.href = selHidden ? '/teacher' : '/home'; }
        });
        return;
      }
    }
    if (pub.models) {
      var examOff = pub.models.modelExams === false;
      var examNav = document.getElementById('nav-exams');
      var examPg = document.getElementById('pg-exam');
      if (window.MusterFeatureLock) {
        window.MusterFeatureLock.setTabLocked(examNav, examOff, 'Exams Portal is turned off in Settings (models.modelExams)');
        if (examPg) {
          if (examOff) {
            window.MusterFeatureLock.renderDisabledBanner(examPg, {
              bannerId: 'manage-exams-lock',
              title: 'Exams Module is Locked',
              message: 'Creating, editing, or finalizing examinations is disabled because the administrator turned off this setting:',
              disabledSettings: [{ key: 'models.modelExams', label: 'Exams Module (models.modelExams)' }]
            });
          } else {
            window.MusterFeatureLock.clearDisabledBanner(examPg, 'manage-exams-lock');
          }
          window.MusterFeatureLock.lockFormControls(examPg, examOff);
        }
      }
      var exportOff = pub.models.modelExportSheet === false;
      document.querySelectorAll('.btn-export').forEach(function (b) {
        if (window.MusterFeatureLock) window.MusterFeatureLock.setTabLocked(b, exportOff, 'Export Sheet turned off in Settings (models.modelExportSheet)');
        b.disabled = exportOff;
      });
    }
  }

  // Dynamic Settings & Tri-State Guard
  fetch('/api/settings/public?_t=' + Date.now(), { cache: 'no-store' })
    .then(function (r) { return r.json(); })
    .then(applyManageSettings)
    .catch(function (e) { console.warn('Public settings fetch error', e); });

  window.addEventListener('muster:settings-updated', function (e) {
    if (e && e.detail && e.detail.pub) applyManageSettings(e.detail.pub);
  });

  document.getElementById('tdt-label').textContent = new Date().toLocaleDateString('en-IN',{weekday:'short',day:'numeric',month:'short',year:'numeric'});
  var now = new Date();
  var mSel = document.getElementById('cal-month-sel');
  var yInp = document.getElementById('cal-year-inp');
  if(mSel) mSel.value = now.getMonth() + 1;
  if(yInp) yInp.value = now.getFullYear();
  loadDepts();
  loadManageTimingSets();
  initDayModalEvents();
  initManageSkeletons();
  loadOverview();
  loadYears();

  fetchDone = true;
  var urlParams = window.MusterRoute.legacyParams();
  var initialTab = urlParams.get('tab') || urlParams.get('page');
  if (window.PageRoutes) {
    window.PageRoutes.start(); // URL plan 7e: /manage/years, /manage/exam/attendance
  } else if (initialTab && ['overview', 'calendar', 'exam', 'subjects', 'years'].indexOf(initialTab) !== -1) {
    nav(initialTab);
  }
  tryReveal();
})();

function goBack() {
  if (window.MusterSidebar) window.MusterSidebar.goHome();
}

// Helpers

(function () {
  async function checkSessionExpiry() {
  try {
      const session = await apiCall('GET', '/auth/login-history');
      if (!session || !session.expireTime) return;

      const remainingTime = new Date(session.expireTime).getTime() - Date.now();

      // Already expired
      if (remainingTime <= 0) {
      showToast('Session expired. Logging out...', 'error');
      return setTimeout(() => { doLogout('timeout', 'error'); }, 1000);
      }

      sessionStorage.setItem('eams_expire_time', session.expireTime);
  } catch (err) {
      console.warn('Session verification failed:', err);
  }
  }

  // Poll every 15s to catch server-side invalidation early
  setInterval(checkSessionExpiry, 15000);
  checkSessionExpiry();
})();

// Sidebar toggle
function toggleSidebar() {
  if (window.MusterSidebar) window.MusterSidebar.toggle();
}

// Navigation
function nav(page) {
  if (['overview', 'calendar', 'exam', 'subjects', 'years'].indexOf(page) === -1) page = 'overview';

  if (window.history && window.history.replaceState) {
    var url = window.MusterRoute.legacyUrl();
    url.searchParams.set('tab', page);
    window.MusterRouter.legacy(url); // URL plan 7e-7f: a tab change is a new history entry
  }

  document.querySelectorAll('.pg').forEach(function(p){ p.classList.remove('act'); });
  var pg = document.getElementById('pg-'+page); if(pg) pg.classList.add('act');
  document.querySelectorAll('.sb-item').forEach(function(b){ b.classList.remove('act'); });
  var btn = document.querySelector('[data-page="'+page+'"]'); if(btn) btn.classList.add('act');
  if(page==='overview')  loadOverview();
  if(page==='calendar')  loadCalendar();
  if(page==='exam')      { updateExamTabIndicator(false); setTimeout(function(){ updateExamTabIndicator(false); }, 30); loadExams(); populateExamSel(); populateDeptCheckboxes(); }
  if(page==='years')     loadYears();
  if(page==='subjects')  loadSubjectsManager();
  applyManageReadOnlyRestrictions();
}

// SKELETON LOADERS
function setManageSkeleton(id, html) {
  var el = document.getElementById(id);
  if (!el) return;
  el.setAttribute('aria-busy', 'true');
  el.innerHTML = html;
}

function clearManageBusy(id) {
  var el = document.getElementById(id);
  if (el) el.removeAttribute('aria-busy');
}

function skelCalCellsHtml(count) {
  var n = count || 35;
  var out = '';
  for (var i = 0; i < n; i++) {
    var w1 = (i % 3 === 0) ? '22%' : '18%';
    var w2 = (i % 2 === 0) ? '62%' : '48%';
    var w3 = (i % 4 === 0) ? '52%' : '68%';
    out += '<div class="m-skel-cal-cell" aria-hidden="true">'
      + '<div class="m-skel m-skel-line" style="width:' + w1 + ';height:13px;"></div>'
      + '<div class="m-skel m-skel-line" style="width:' + w2 + ';height:8px;"></div>'
      + '<div class="m-skel m-skel-line" style="width:' + w3 + ';height:7px;"></div>'
      + '</div>';
  }
  return out;
}

function skelUpcomingExamsHtml(count) {
  var n = count || 4;
  var out = '';
  for (var i = 0; i < n; i++) {
    var titleW = i % 2 === 0 ? '68%' : '56%';
    out += '<div class="m-skel-upcoming" aria-hidden="true">'
      + '<div class="m-skel m-skel-upcoming-ic"></div>'
      + '<div style="flex:1;display:flex;flex-direction:column;gap:6px;">'
      + '<div class="m-skel m-skel-line" style="width:' + titleW + ';height:12px;"></div>'
      + '<div class="m-skel m-skel-line" style="width:82%;height:9px;"></div>'
      + '</div>'
      + '<div class="m-skel m-skel-pill" style="width:58px;"></div>'
      + '</div>';
  }
  return out;
}

function skelTableRowsHtml(cols, rows) {
  var r = rows || 5;
  var c = cols || 6;
  var widths = ['32px', '78%', '58%', '46%', '64%', '62%', '62%', '70%', '54%', '60px'];
  var out = '';
  for (var i = 0; i < r; i++) {
    out += '<tr aria-hidden="true">';
    for (var j = 0; j < c; j++) {
      var w = widths[j % widths.length];
      out += '<td><div class="m-skel m-skel-line" style="width:' + w + ';height:12px;"></div></td>';
    }
    out += '</tr>';
  }
  return out;
}

function skelDeptChipsHtml(count) {
  var n = count || 6;
  var widths = [88, 108, 96, 114, 82, 102];
  var out = '';
  for (var i = 0; i < n; i++) {
    out += '<div class="m-skel m-skel-chip" style="width:' + widths[i % widths.length] + 'px;" aria-hidden="true"></div>';
  }
  return out;
}

function skelCurrentYearHtml() {
  var cards = '';
  for (var i = 0; i < 4; i++) {
    cards += '<div class="m-skel-yr-card" aria-hidden="true">'
      + '<div style="display:flex;justify-content:space-between;align-items:center;">'
      + '<div class="m-skel m-skel-line" style="width:54%;height:13px;"></div>'
      + '<div class="m-skel m-skel-pill" style="width:48px;height:18px;"></div>'
      + '</div>'
      + '<div class="m-skel m-skel-line" style="width:46%;height:10px;"></div>'
      + '<div class="m-skel" style="width:100%;height:6px;border-radius:4px;"></div>'
      + '<div class="m-skel" style="width:62px;height:24px;border-radius:10px;margin-top:2px;"></div>'
      + '</div>';
  }
  return '<div class="m-skel-cur-year" aria-hidden="true">'
    + '<div class="m-skel m-skel-line" style="width:160px;height:20px;margin-bottom:14px;"></div>'
    + '<div class="m-skel-yr-grid">' + cards + '</div>'
    + '</div>';
}

function skelSubjectsHtml() {
  var rows = '<div class="m-skel-sm-row is-head" aria-hidden="true">'
    + '<div class="m-skel m-skel-line" style="width:48px;height:10px;"></div>'
    + '<div class="m-skel m-skel-line" style="width:110px;height:10px;"></div>'
    + '<div class="m-skel m-skel-line" style="width:74px;height:10px;"></div>'
    + '<div class="m-skel m-skel-line" style="width:68px;height:10px;"></div>'
    + '<div class="m-skel m-skel-line" style="width:42px;height:10px;"></div>'
    + '<div class="m-skel m-skel-line" style="width:92px;height:10px;"></div>'
    + '<div class="m-skel m-skel-line" style="width:68px;height:10px;"></div>'
    + '<div></div>'
    + '</div>';
  for (var i = 0; i < 5; i++) {
    rows += '<div class="m-skel-sm-row" aria-hidden="true">'
      + '<div class="m-skel m-skel-line" style="width:64px;height:12px;"></div>'
      + '<div style="display:flex;flex-direction:column;gap:5px;"><div class="m-skel m-skel-line" style="width:' + (i % 2 === 0 ? '74%' : '62%') + ';height:13px;"></div><div class="m-skel m-skel-line" style="width:48%;height:10px;"></div></div>'
      + '<div style="display:flex;flex-direction:column;gap:5px;"><div class="m-skel m-skel-line" style="width:38px;height:13px;"></div><div class="m-skel m-skel-line" style="width:44px;height:10px;"></div></div>'
      + '<div class="m-skel m-skel-pill" style="width:72px;height:22px;"></div>'
      + '<div class="m-skel m-skel-line" style="width:28px;height:12px;"></div>'
      + '<div class="m-skel m-skel-line" style="width:78%;height:12px;"></div>'
      + '<div class="m-skel m-skel-line" style="width:48px;height:12px;"></div>'
      + '<div class="m-skel" style="width:26px;height:26px;border-radius:8px;justify-self:end;"></div>'
      + '</div>';
  }
  return '<div class="sm-set-card" aria-hidden="true">'
    + '<div class="sm-set-hd">'
    + '<div style="display:flex;flex-direction:column;gap:8px;flex:1;min-width:240px;">'
    + '<div class="m-skel m-skel-line" style="width:360px;max-width:90%;height:18px;"></div>'
    + '<div class="m-skel m-skel-line" style="width:240px;height:12px;"></div>'
    + '</div>'
    + '<div class="m-skel m-skel-pill" style="width:160px;height:28px;"></div>'
    + '</div>'
    + '<div class="sm-flow-bar">'
    + '<div class="m-skel m-skel-pill" style="width:340px;max-width:100%;height:26px;"></div>'
    + '<div style="display:flex;gap:8px;">'
    + '<div class="m-skel m-skel-pill" style="width:94px;height:36px;"></div>'
    + '<div class="m-skel m-skel-pill" style="width:120px;height:36px;"></div>'
    + '<div class="m-skel m-skel-pill" style="width:170px;height:36px;"></div>'
    + '</div></div>'
    + rows
    + '</div>';
}

function initManageSkeletons() {
  setManageSkeleton('ov-cal-grid', skelCalCellsHtml(35));
  setManageSkeleton('ov-exams-list', skelUpcomingExamsHtml(4));
  setManageSkeleton('cal-grid', skelCalCellsHtml(35));
  setManageSkeleton('exams-tbody', skelTableRowsHtml(10, 6));
  setManageSkeleton('ea-dept-wrap', skelDeptChipsHtml(6));
  setManageSkeleton('current-year-display', skelCurrentYearHtml());
  setManageSkeleton('regulations-tbody', skelTableRowsHtml(6, 3));
  setManageSkeleton('years-tbody', skelTableRowsHtml(6, 4));
}

// OVERVIEW
function loadOverview() {
  var now = new Date(), m = now.getMonth()+1, y = now.getFullYear();
  document.getElementById('ov-month-label').textContent = ['','January','February','March','April','May','June','July','August','September','October','November','December'][m]+' '+y;
  var ovStatsBar = document.getElementById('ov-stats-bar');
  setManageSkeleton('ov-cal-grid', skelCalCellsHtml(35));
  setManageSkeleton('ov-exams-list', skelUpcomingExamsHtml(4));
  apiCall('GET','/calendar?month='+m+'&year='+y).then(function(days){
    var daysArr = Array.isArray(days) ? days : [];
    var map={}; daysArr.forEach(function(d){ var key=normalizeCalDateKey(d.dateKey || d.date || d); map[key]=d; });
    renderCalGrid(map,m,y,'ov-cal-grid',true);
    if(daysArr.length === 0){
      if(ovStatsBar) ovStatsBar.style.display = 'none';
      return;
    }
    if(ovStatsBar) ovStatsBar.style.display = 'grid';
    var stats={working:0,leave:0,exam:0,total:0};
    var lastDay=new Date(y,m,0).getDate();
    for(var day=1;day<=lastDay;day++){
      var ds=y+'-'+pad2(m)+'-'+pad2(day),d=map[ds];
      if(!d) continue;
      var dow=new Date(ds+'T00:00:00').getDay();
      var eff=getEffType(d,dow,day,m,y);
      if(eff.type==='exam')stats.exam++; else if(!eff.working)stats.leave++; else stats.working++;
    }
    stats.total = stats.working + stats.leave + stats.exam;
    document.getElementById('ov-working').textContent = stats.working;
    document.getElementById('ov-leave').textContent   = stats.leave;
    document.getElementById('ov-exam').textContent    = stats.exam;
    document.getElementById('ov-total').textContent   = stats.total;

  }).catch(function(){ 
    if(ovStatsBar) ovStatsBar.style.display = 'none';
    renderCalGrid({} , m, y, 'ov-cal-grid', true); 
  });

  apiCall('GET','/exams/active').then(function(data){
    renderUpcomingExams(Array.isArray(data)?data:[]);
  }).catch(function(){
    var cont = document.getElementById('ov-exams-list');
    clearManageBusy('ov-exams-list');
    if (cont) cont.innerHTML = '<div style="text-align:center;padding:24px;color:var(--tdi);font-size:12px;">No upcoming exams.</div>';
  });
}

function renderUpcomingExams(exams) {
  var cont = document.getElementById('ov-exams-list');
  clearManageBusy('ov-exams-list');
  if(!exams.length){ cont.innerHTML='<div style="text-align:center;padding:24px;color:var(--tdi);font-size:12px;">No upcoming exams.</div>'; return; }
  var typeIcons={'Internal 1':'<re-icon icon="book-open"></re-icon>','Internal 2':'<re-icon icon="book-open"></re-icon>','Practicals':'<re-icon icon="microscope"></re-icon>','Semester':'<re-icon icon="book-open"></re-icon>'};
  var typeColors={'Internal 1':'#eff6ff','Internal 2':'#fdf4ff','Practicals':'#fff7ed','Semester':'#fef2f2'};
  var html='';
  exams.slice(0,8).forEach(function(ex){
    var ic=typeIcons[ex.examType]||'<re-icon icon="file-text"></re-icon>';
    var col=typeColors[ex.examType]||'#f3f4f6';
    var rng=examDates(ex);
    var statusPill = ex.status==='ongoing'?'<span class="bge bgg">Ongoing</span>':'<span class="bge bgb">'+ex.status+'</span>';
    html+='<div class="upcoming-exam">'
      +'<div class="ue-type-ic" style="background:'+col+'">'+ic+'</div>'
      +'<div class="ue-info"><div class="ue-title">'+escapeHtml(ex.title)+'</div>'
      +'<div class="ue-meta">'+fmtDate(rng.start)+' – '+fmtDate(rng.end)+' &nbsp;|&nbsp; Sem '+ex.semester+' &nbsp;'+statusPill+'</div></div>'
      +'</div>';
  });
  cont.innerHTML = html;
}

// CALENDAR HELPERS
function getSatOrdinal(day, month, year) {
  var count=0;
  for(var d=1;d<=day;d++){ if(new Date(year,month-1,d).getDay()===6) count++; }
  return count;
}
function getDefaultDayTypeForDate(dateStr) {
  var parts = String(dateStr).split('-');
  var y = parseInt(parts[0], 10);
  var m = parseInt(parts[1], 10);
  var day = parseInt(parts[2], 10);
  var dow = new Date(y, m - 1, day).getDay();
  if (dow === 0) return 'leave';
  if (dow === 6) {
    var sn = getSatOrdinal(day, m, y);
    return (sn % 2 === 0 || sn === 5) ? 'working' : 'leave';
  }
  return 'working';
}

function getDefaultCalDetailForYear(dateStr, yearRoman) {
  return {
    year: dmNormRomanYear(yearRoman) || 'I',
    dayType: getDefaultDayTypeForDate(dateStr),
    comments: '',
    timing: { start: '08:30', end: '16:30' }
  };
}

function getEffType(doc, dow, day, month, year, yearFilter) {
  var yf = yearFilter !== undefined
    ? yearFilter
    : ((typeof document !== 'undefined' && document.getElementById('cal-year-filter')) ? document.getElementById('cal-year-filter').value : '');
  var normYf = yf ? dmNormRomanYear(yf) : '';

  if (doc) {
    if (doc.details && doc.details.length > 0) {
      var det = null;
      if (normYf) {
        det = doc.details.find(function(d) { return dmNormRomanYear(d.year) === normYf; })
          || doc.details.find(function(d) { return !d.year; });
        if (!det) {
          if (dow === 0) return { type: 'leave', working: false, timing: { start: '08:30', end: '16:30' } };
          if (dow === 6) {
            var snDef = getSatOrdinal(day, month, year);
            var wDef = (snDef % 2 === 0 || snDef === 5);
            return { type: wDef ? 'working' : 'leave', working: wDef, timing: { start: '08:30', end: '16:30' } };
          }
          return { type: 'working', working: true, timing: { start: '08:30', end: '16:30' } };
        }
      } else {
        det = doc.details.find(function(d) { return d.dayType === 'exam'; })
          || doc.details.find(function(d) { return d.dayType === 'half-day'; })
          || doc.details.find(function(d) { return d.dayType === 'leave' || d.dayType === 'holiday'; })
          || doc.details[0];
      }
      var dtype = (det && det.dayType) ? det.dayType : 'working';
      if (dtype === 'holiday') dtype = 'leave';
      var isWork = (dtype === 'working' || dtype === 'exam' || dtype === 'half-day');
      var tim = (det && det.timing) ? det.timing : { start: '08:30', end: '16:30' };
      return { type: dtype, working: isWork, timing: tim };
    }
    if (doc._local || doc.dayType) {
      var topDt = doc.dayType || 'working';
      if (topDt === 'holiday') topDt = 'leave';
      return {
        type: topDt,
        working: doc.isWorkingDay !== undefined ? doc.isWorkingDay : (topDt !== 'leave'),
        timing: doc.timing || { start: '08:30', end: '16:30' }
      };
    }
    return { type: 'working', working: true, timing: { start: '08:30', end: '16:30' } };
  }
  if (dow === 0) return { type: 'leave', working: false, timing: { start: '08:30', end: '16:30' } };
  if (dow === 6) { var sn = getSatOrdinal(day, month, year); var w = (sn % 2 === 0 || sn === 5); return { type: w ? 'working' : 'leave', working: w, timing: { start: '08:30', end: '16:30' } }; }
  return { type: 'working', working: true, timing: { start: '08:30', end: '16:30' } };
}

function renderCalGrid(map, month, year, gridId, readonly) {
  var grid=document.getElementById(gridId); if(!grid) return;
  var today=todayStr(), lastDay=new Date(year,month,0).getDate();
  var firstDow=new Date(year,month-1,1).getDay();
  var offset=(firstDow===0)?6:firstDow-1;
  var yf = readonly ? '' : ((document.getElementById('cal-year-filter') || {}).value || '');
  var cells='';
  for(var i=0;i<offset;i++) cells+='<div class="cal-cell other-month"></div>';
  for(var day=1;day<=lastDay;day++){
    var ds=year+'-'+pad2(month)+'-'+pad2(day);
    var dow=new Date(year, month-1, day).getDay(), isSun=dow===0, isSat=dow===6;
    var doc=map[ds];

    var cls, typeLabel, typeLabelColor, timingStr='', yrBadges='';

    if(!doc){
      // Not Saved State: clean neutral / black style (no green or red)
      cls='cal-cell not-set' + (ds===today?' today':'') + (readonly?' readonly':'');
      typeLabel='—';
      typeLabelColor='var(--tmu)';
    } else {
      var eff=getEffType(doc,dow,day,month,year,yf);
      cls='cal-cell '+eff.type+(isSun?' sunday':'')+(isSat?' saturday':'')+(ds===today?' today':'')+(readonly?' readonly':'');
      typeLabel=eff.type.charAt(0).toUpperCase()+eff.type.slice(1).replace('-',' ');
      typeLabelColor=eff.working?(eff.type==='exam'?'#b45309':'var(--gK)'):'#dc2626';
      timingStr=(eff.working&&eff.timing&&eff.timing.start)?'<div style="font-size:7.5px;color:var(--tmu);">'+escapeHtml(eff.timing.start)+'–'+escapeHtml(eff.timing.end)+'</div>':'';

      if (!yf && doc.details && doc.details.length > 0) {
        var examYears = doc.details.filter(function(d){ return d.dayType === 'exam'; }).map(function(d){ return dmNormRomanYear(d.year); }).filter(Boolean);
        var halfYears = doc.details.filter(function(d){ return d.dayType === 'half-day'; }).map(function(d){ return dmNormRomanYear(d.year); }).filter(Boolean);
        var leaveYears = doc.details.filter(function(d){ return d.dayType === 'leave' || d.dayType === 'holiday'; }).map(function(d){ return dmNormRomanYear(d.year); }).filter(Boolean);
        if (examYears.length > 0 && examYears.length < 4) {
          yrBadges='<div class="cal-yr-badges">';
          examYears.forEach(function(yr){ yrBadges+='<span class="cal-yr-badge" style="background:#fef3c7;color:#92400e;border:1px solid #fde68a;">Yr '+escapeHtml(yr)+'</span>'; });
          yrBadges+='</div>';
        } else if (halfYears.length > 0 && halfYears.length < 4) {
          yrBadges='<div class="cal-yr-badges">';
          halfYears.forEach(function(yr){ yrBadges+='<span class="cal-yr-badge" style="background:#f3e8ff;color:#6d28d9;border:1px solid #d8b4fe;">Yr '+escapeHtml(yr)+'</span>'; });
          yrBadges+='</div>';
        } else if (leaveYears.length > 0 && leaveYears.length < 4) {
          yrBadges='<div class="cal-yr-badges">';
          leaveYears.forEach(function(yr){ yrBadges+='<span class="cal-yr-badge" style="background:#fee2e2;color:#b91c1c;border:1px solid #fca5a5;">Yr '+escapeHtml(yr)+'</span>'; });
          yrBadges+='</div>';
        }
      }
    }

    var onclick=readonly?'':' onclick="openDayModal(\''+ds+'\')"';
    cells+='<div class="'+cls+'"'+onclick+'>'
      +'<div class="cal-date">'+day+'</div>'
      +'<div class="cal-type-label" style="color:'+typeLabelColor+';">'+typeLabel+'</div>'
      +timingStr+yrBadges+'</div>';
  }
  grid.innerHTML=cells;
  clearManageBusy(gridId);
}

// COLLEGE DAYS
function prevMonth(){
  var m=parseInt(document.getElementById('cal-month-sel').value),y=parseInt(document.getElementById('cal-year-inp').value);
  if(m===1){m=12;y--;}else{m--;}
  document.getElementById('cal-month-sel').value=m; document.getElementById('cal-year-inp').value=y;
  loadCalendar();
}
function nextMonth(){
  var m=parseInt(document.getElementById('cal-month-sel').value),y=parseInt(document.getElementById('cal-year-inp').value);
  if(m===12){m=1;y++;}else{m++;}
  document.getElementById('cal-month-sel').value=m; document.getElementById('cal-year-inp').value=y;
  loadCalendar();
}
// CALENDAR DRAFT ENCRYPTION & SESSIONSTORAGE
function getCalDraftStorageKey(m, y) {
  return 'eams_cal_draft_' + y + '_' + pad2(m);
}

function encryptCalDraft(data) {
  try {
    var str = JSON.stringify(data);
    var key = 'EAMS_CAL_SECRET_' + (currentUser ? currentUser._id || 'KEY' : 'KEY');
    var enc = '';
    for (var i = 0; i < str.length; i++) {
      enc += String.fromCharCode(str.charCodeAt(i) ^ key.charCodeAt(i % key.length));
    }
    return btoa(unescape(encodeURIComponent(enc)));
  } catch (e) {
    try { return btoa(encodeURIComponent(JSON.stringify(data))); } catch (e2) { return ''; }
  }
}

function decryptCalDraft(cipher) {
  if (!cipher) return null;
  try {
    var raw = decodeURIComponent(escape(atob(cipher)));
    var key = 'EAMS_CAL_SECRET_' + (currentUser ? currentUser._id || 'KEY' : 'KEY');
    var dec = '';
    for (var i = 0; i < raw.length; i++) {
      dec += String.fromCharCode(raw.charCodeAt(i) ^ key.charCodeAt(i % key.length));
    }
    return JSON.parse(dec);
  } catch (e) {
    try {
      return JSON.parse(decodeURIComponent(atob(cipher)));
    } catch (e2) {
      return null;
    }
  }
}

function saveCalDraftToSession(m, y) {
  var key = getCalDraftStorageKey(m, y);
  sessionStorage.setItem(key, encryptCalDraft(calendarData));
  _hasLocalDraft = true;
  var clrBtn = document.getElementById('clear-draft-btn');
  if (clrBtn) clrBtn.style.display = '';
}

function clearCalDraftFromSession(m, y) {
  var key = getCalDraftStorageKey(m, y);
  sessionStorage.removeItem(key);
  _hasLocalDraft = false;
  var clrBtn = document.getElementById('clear-draft-btn');
  if (clrBtn) clrBtn.style.display = 'none';
}

function loadCalendar(){
  var m=parseInt(document.getElementById('cal-month-sel').value);
  var y=parseInt(document.getElementById('cal-year-inp').value);
  var yf=document.getElementById('cal-year-filter').value;
  
  var mn=['','January','February','March','April','May','June','July','August','September','October','November','December'];
  document.getElementById('cal-month-label').textContent=mn[m]+' '+y;
  document.getElementById('month-label').textContent=mn[m]+' '+y;

  // Check if encrypted draft exists in sessionStorage for this month/year
  var draftCipher = sessionStorage.getItem(getCalDraftStorageKey(m, y));
  var localDraft = decryptCalDraft(draftCipher);

  if (localDraft && Object.keys(localDraft).length > 0) {
    calendarData = localDraft;
    _hasLocalDraft = true;
    var clrBtn = document.getElementById('clear-draft-btn');
    if (clrBtn) clrBtn.style.display = '';

    renderCalGrid(calendarData, m, y, 'cal-grid', false);
    updateCalStats(m, y);
    var badge = document.getElementById('cal-finalized-badge');
    if (badge) { badge.innerHTML = '<re-icon icon="file-text"></re-icon> Local Draft'; badge.style.color = '#b45309'; }
    return;
  }

  _hasLocalDraft = false;
  var clrBtn = document.getElementById('clear-draft-btn');
  if(clrBtn) clrBtn.style.display = 'none';

  var calStatsBar = document.getElementById('cal-stats-bar');
  if(calStatsBar) calStatsBar.style.display = 'none';

  var btn = event && event.target ? event.target : document.querySelector('[onclick*="loadCalendar"]');
  if (btn) {
    withBtn(btn, {
      busy: 'Syncing from database…',
      done: 'Synced'
    }, function() {
      setManageSkeleton('cal-grid', skelCalCellsHtml(35));
      return apiCall('GET','/calendar?month='+m+'&year='+y).then(function(days){
        var map={}; (Array.isArray(days)?days:[]).forEach(function(d){ var key=normalizeCalDateKey(d.dateKey || d.date || d); map[key]=d; });
        calendarData=map;
        updateFinalizedBadge(days);
        renderCalGrid(map,m,y,'cal-grid',false);
        updateCalStats(m,y);
        return days;
      });
    }).catch(function(){
      calendarData = {};
      renderCalGrid({},m,y,'cal-grid',false);
      updateFinalizedBadge([]);
      updateCalStats(m,y);
      dbToast('Unable to load the calendar right now. Please try again in a moment.', 'error');
    });
  } else {
    setManageSkeleton('cal-grid', skelCalCellsHtml(35));
    apiCall('GET','/calendar?month='+m+'&year='+y).then(function(days){
      var map={}; (Array.isArray(days)?days:[]).forEach(function(d){ var key=normalizeCalDateKey(d.dateKey || d.date || d); map[key]=d; });
      calendarData=map;
      updateFinalizedBadge(days);
      renderCalGrid(map,m,y,'cal-grid',false);
      updateCalStats(m,y);
    }).catch(function(){
      calendarData = {};
      renderCalGrid({},m,y,'cal-grid',false);
      updateFinalizedBadge([]);
      updateCalStats(m,y);
      dbToast('Unable to load the calendar right now. Please try again in a moment.', 'error');
    });
  }
}

function updateCalStats(m,y){
  var lastDay=new Date(y,m,0).getDate();
  var yf = (typeof document !== 'undefined' && document.getElementById('cal-year-filter')) ? document.getElementById('cal-year-filter').value : '';
  var bar = document.getElementById('cal-stats-bar');

  var stats={working:0,leave:0,exam:0,total:0};
  var markedCount=0;

  for(var day=1;day<=lastDay;day++){
    var ds=y+'-'+pad2(m)+'-'+pad2(day);
    var doc = (calendarData && calendarData[ds]) ? calendarData[ds] : null;
    if(!doc) continue; // Unconfigured / unmarked day

    markedCount++;
    var dow=new Date(y, m-1, day).getDay();
    var eff=getEffType(doc,dow,day,m,y,yf);
    if(eff.type==='exam') stats.exam++;
    else if(!eff.working || eff.type==='leave') stats.leave++;
    else stats.working++;
  }

  stats.total = stats.working + stats.leave + stats.exam;

  if(markedCount === 0){
    if(bar) bar.style.display = 'none';
    var elW=document.getElementById('cs-working'); if(elW) elW.textContent='—';
    var elL=document.getElementById('cs-leave'); if(elL) elL.textContent='—';
    var elE=document.getElementById('cs-exam'); if(elE) elE.textContent='—';
    var elT=document.getElementById('cs-total'); if(elT) elT.textContent='—';
    return;
  }

  if(bar) bar.style.display = 'grid';
  var elW=document.getElementById('cs-working'); if(elW) elW.textContent=stats.working;
  var elL=document.getElementById('cs-leave'); if(elL) elL.textContent=stats.leave;
  var elE=document.getElementById('cs-exam'); if(elE) elE.textContent=stats.exam;
  var elT=document.getElementById('cs-total'); if(elT) elT.textContent=stats.total;
}

function generateMonthDefaults(){
  var m=parseInt(document.getElementById('cal-month-sel').value),y=parseInt(document.getElementById('cal-year-inp').value);
  var lastDay=new Date(y,m,0).getDate();
  calendarData = {};
  for(var day=1;day<=lastDay;day++){
    var ds=y+'-'+pad2(m)+'-'+pad2(day);
    var dow=new Date(y, m-1, day).getDay();
    var dayType;
    if(dow===0){ dayType='leave'; }
    else if(dow===6){ var sn=getSatOrdinal(day,m,y); dayType=(sn%2===0 || sn===5)?'working':'leave'; }
    else{ dayType='working'; }
    var isWorking=(dayType==='working');
    var details=['I','II','III','IV'].map(function(yr){ return {year:yr,dayType:dayType,comments:'',timing:{start:'08:30',end:'16:30'}}; });
    calendarData[ds]={date:ds,dayType:dayType,isWorkingDay:isWorking,details:details,timing:{start:'08:30',end:'16:30'},_local:true};
  }
  
  // Persist encrypted draft to sessionStorage
  saveCalDraftToSession(m, y);

  // Re-render
  renderCalGrid(calendarData,m,y,'cal-grid',false);
  updateCalStats(m,y);
  var badge = document.getElementById('cal-finalized-badge');
  if (badge) { badge.innerHTML = '<re-icon icon="file-text"></re-icon> Local Draft'; badge.style.color = '#b45309'; }
}

function clearCalendarDraft(){
  var m=parseInt(document.getElementById('cal-month-sel').value),y=parseInt(document.getElementById('cal-year-inp').value);
  clearCalDraftFromSession(m, y);
  loadCalendar();
}

function deleteCalendarMonth(){
  var m=parseInt(document.getElementById('cal-month-sel').value),y=parseInt(document.getElementById('cal-year-inp').value);
  var mn=['','January','February','March','April','May','June','July','August','September','October','November','December'];
  
  // Update modal label with month and year
  document.getElementById('dmm-month-label').textContent = mn[m] + ' ' + y;
  
  // Open confirmation modal
  openModal('delete-month-modal-bg');
}

function confirmDeleteCalendarMonth(){
  var m=parseInt(document.getElementById('cal-month-sel').value),y=parseInt(document.getElementById('cal-year-inp').value);
  
  closeModal('delete-month-modal-bg');
  clearCalDraftFromSession(m, y);

  var btn = event && event.target ? event.target : document.querySelector('[onclick*="confirmDeleteCalendarMonth"]');
  withBtn(btn, {
    busy: 'Deleting Month…',
    done: 'Deleted Month'
  }, function() {
    return apiCall('DELETE','/calendar/month/clear?month='+m+'&year='+y).then(function(r){
      loadCalendar();
      return r;
    });
  }).catch(function(err){
    dbToast('Something went wrong while deleting the month. Check your connection and try again.', 'error');
  });
}

function updateFinalizedBadge(days){
  var badge=document.getElementById('cal-finalized-badge');
  if(!badge) return;
  var arr=Array.isArray(days)?days:[];
  if(arr.length===0){
    badge.textContent='Not Saved';
    badge.style.color='#6b7280';
    return;
  }
  var allFinalized=arr.every(function(d){ return d.isFinalized===true; });
  if(allFinalized){
    badge.innerHTML = '<re-icon icon="check-circle"></re-icon> Finalized';
    badge.style.color='var(--gK,#16a34a)';
  } else {
    badge.innerHTML = '<re-icon icon="save"></re-icon> DB Draft';
    badge.style.color='#d97706';
  }
}

function saveCalendarMonth(finalize){
  var m=parseInt(document.getElementById('cal-month-sel').value),y=parseInt(document.getElementById('cal-year-inp').value);
  var lastDay=new Date(y,m,0).getDate();
  var daysToSave=[];

  for(var day=1;day<=lastDay;day++){
    var ds=y+'-'+pad2(m)+'-'+pad2(day);
    var doc=calendarData[ds];
    var details;
    if(doc && doc.details && doc.details.length>0){
      details=['I','II','III','IV'].map(function(yr){
        var found = doc.details.find(function(d){ return dmNormRomanYear(d.year) === yr; });
        if (found) return found;
        var globalDet = doc.details.find(function(d){ return !d.year; });
        if (globalDet) {
          return {
            year: yr,
            dayType: globalDet.dayType || getDefaultDayTypeForDate(ds),
            comments: globalDet.comments || '',
            timing: globalDet.timing || { start: '08:30', end: '16:30' }
          };
        }
        return getDefaultCalDetailForYear(ds, yr);
      });
    } else {
      var dow=new Date(y, m-1, day).getDay();
      var dayType;
      if(dow===0){ dayType='leave'; }
      else if(dow===6){ var sn=getSatOrdinal(day,m,y); dayType=(sn%2===0 || sn===5)?'working':'leave'; }
      else{ dayType='working'; }
      details=['I','II','III','IV'].map(function(yr){ return {year:yr,dayType:dayType,comments:'',timing:{start:'08:30',end:'16:30'}}; });
    }
    daysToSave.push({ date: ds, details: details, isFinalized: !!finalize });
  }

  var btn = event && event.target ? event.target : document.querySelector('[onclick*="saveCalendarMonth"]');
  withBtn(btn, {
    busy: finalize ? 'Saving & Finalize…' : 'Saving Draft…',
    done: finalize ? 'Saved & Finalize' : 'Saved Draft'
  }, function() {
    return apiCall('POST', '/calendar/month/save', { month: m, year: y, days: daysToSave, isFinalized: !!finalize })
      .then(function(r){
        clearCalDraftFromSession(m, y);
        loadCalendar();
        return r;
      });
  }).catch(function(err){
    dbToast('The calendar month wasn’t saved. Please try again.', 'error');
  });
}

// DAY MODAL & TIMING SETS
var DEFAULT_MANAGE_TIMING_SETS = [
  {
    code: 'SET_1',
    name: 'Timing Set 1',
    applicableYears: ['I', 'IV'],
    lunchAfter: 5,
    periods: [
      { periodNumber: 1, start: '08:30', end: '09:15', isBreak: false, breakType: 'None' },
      { periodNumber: 2, start: '09:15', end: '10:00', isBreak: false, breakType: 'None' },
      { periodNumber: 0, start: '10:00', end: '10:15', isBreak: true, breakType: 'Interval' },
      { periodNumber: 3, start: '10:15', end: '11:00', isBreak: false, breakType: 'None' },
      { periodNumber: 4, start: '11:00', end: '11:45', isBreak: false, breakType: 'None' },
      { periodNumber: 5, start: '11:45', end: '12:30', isBreak: false, breakType: 'None' },
      { periodNumber: 0, start: '12:30', end: '13:15', isBreak: true, breakType: 'Lunch' },
      { periodNumber: 6, start: '13:15', end: '14:00', isBreak: false, breakType: 'None' },
      { periodNumber: 7, start: '14:00', end: '14:45', isBreak: false, breakType: 'None' },
      { periodNumber: 0, start: '14:45', end: '15:00', isBreak: true, breakType: 'Tea' },
      { periodNumber: 8, start: '15:00', end: '15:45', isBreak: false, breakType: 'None' },
      { periodNumber: 9, start: '15:45', end: '16:30', isBreak: false, breakType: 'None' }
    ]
  },
  {
    code: 'SET_2',
    name: 'Timing Set 2',
    applicableYears: ['II', 'III'],
    lunchAfter: 6,
    periods: [
      { periodNumber: 1, start: '08:30', end: '09:15', isBreak: false, breakType: 'None' },
      { periodNumber: 2, start: '09:15', end: '10:00', isBreak: false, breakType: 'None' },
      { periodNumber: 3, start: '10:00', end: '10:45', isBreak: false, breakType: 'None' },
      { periodNumber: 0, start: '10:45', end: '11:00', isBreak: true, breakType: 'Interval' },
      { periodNumber: 4, start: '11:00', end: '11:45', isBreak: false, breakType: 'None' },
      { periodNumber: 5, start: '11:45', end: '12:30', isBreak: false, breakType: 'None' },
      { periodNumber: 6, start: '12:30', end: '13:15', isBreak: false, breakType: 'None' },
      { periodNumber: 0, start: '13:15', end: '14:00', isBreak: true, breakType: 'Lunch' },
      { periodNumber: 7, start: '14:00', end: '14:45', isBreak: false, breakType: 'None' },
      { periodNumber: 8, start: '14:45', end: '15:30', isBreak: false, breakType: 'None' },
      { periodNumber: 0, start: '15:30', end: '15:45', isBreak: true, breakType: 'Tea' },
      { periodNumber: 9, start: '15:45', end: '16:30', isBreak: false, breakType: 'None' }
    ]
  }
];

var DM_NOTE_PRESETS = {
  leave: ['Public holiday', 'Festival', 'Local holiday', 'Other'],
  exam: ['Internal 1', 'Internal 2', 'Model exam', 'End semester']
};

var DM_NOTE_PLACEHOLDERS = {
  working: 'Add a note for staff (optional)',
  leave: 'Add the name or reason, e.g. Pongal',
  exam: 'Exam name or paper, e.g. Internal 1 · DBMS',
  'half-day': 'Why a half day? e.g. Annual Day rehearsal'
};

var DM_EXAM_SESSIONS = {
  full: { start: '08:30', end: '16:30' },
  forenoon: { start: '09:30', end: '12:30' },
  afternoon: { start: '13:30', end: '16:30' }
};

function dmNormRomanYear(raw) {
  var s = String(raw || '').trim().toUpperCase();
  if (s === '1' || s === 'I') return 'I';
  if (s === '2' || s === 'II') return 'II';
  if (s === '3' || s === 'III') return 'III';
  if (s === '4' || s === 'IV') return 'IV';
  return s;
}

function dmTimeToMin(hm) {
  var parts = String(hm || '').split(':');
  if (parts.length < 2) return 0;
  var h = parseInt(parts[0], 10);
  var m = parseInt(parts[1], 10);
  if (isNaN(h) || isNaN(m)) return 0;
  return h * 60 + m;
}

function dmFormat12h(hm) {
  var parts = String(hm || '08:30').split(':');
  var h = parseInt(parts[0], 10) || 0;
  var m = parseInt(parts[1], 10) || 0;
  var ap = h >= 12 ? 'PM' : 'AM';
  var h12 = h % 12;
  if (h12 === 0) h12 = 12;
  return pad2(h12) + ':' + pad2(m) + ' ' + ap;
}

function dmFormatDuration(startHm, endHm) {
  var diff = dmTimeToMin(endHm) - dmTimeToMin(startHm);
  if (diff <= 0) return 'Invalid';
  var hrs = Math.floor(diff / 60);
  var mins = diff % 60;
  if (mins === 0) return hrs + ' h';
  if (hrs === 0) return mins + ' m';
  return hrs + ' h ' + mins + ' m';
}

function dmFormatYearsLabel(years, lowercaseAll) {
  if (!years || years.length === 0 || years.length >= 4) {
    return lowercaseAll ? 'all years' : 'All years';
  }
  if (years.length === 1) return 'Year ' + years[0];
  return 'Years ' + years.join(', ');
}

function getManageTimingSets() {
  var raw = (_manageTimingSets && _manageTimingSets.length) ? _manageTimingSets : DEFAULT_MANAGE_TIMING_SETS;
  return raw.map(function(ts, idx) {
    var years = [];
    (ts.applicableYears || []).forEach(function(y) {
      var r = dmNormRomanYear(y);
      if (['I', 'II', 'III', 'IV'].indexOf(r) !== -1 && years.indexOf(r) === -1) years.push(r);
    });
    if (!years.length) years = idx === 0 ? ['I', 'IV'] : ['II', 'III'];
    var rawName = String(ts.name || ('Timing Set ' + (idx + 1))).replace(/\s*\([^)]*\)\s*$/, '').trim();
    var shortTag = (ts.code === 'SET_2' || /2/.test(rawName)) ? 'Set 2' : 'Set 1';
    var periods = Array.isArray(ts.periods) ? ts.periods : [];
    var nonBreak = periods.filter(function(p) { return !p.isBreak && (p.periodNumber || p.number) > 0; });
    var lunch = periods.find(function(p) { return p.isBreak && String(p.breakType || '').toLowerCase() === 'lunch'; });
    var firstStart = periods.length ? periods[0].start : '08:30';
    var lastEnd = periods.length ? periods[periods.length - 1].end : '16:30';
    return {
      code: ts.code || ('SET_' + (idx + 1)),
      name: rawName,
      shortTag: shortTag,
      applicableYears: years,
      lunchAfter: Number(ts.lunchAfter) || (shortTag === 'Set 2' ? 6 : 5),
      lunchStart: lunch ? lunch.start : (shortTag === 'Set 2' ? '13:15' : '12:30'),
      start: firstStart,
      end: lastEnd,
      periods: periods,
      periodCount: nonBreak.length || 9
    };
  });
}

function loadManageTimingSets() {
  return apiCall('GET', '/timetable/timing-sets')
    .then(function(sets) {
      if (Array.isArray(sets) && sets.length) {
        _manageTimingSets = sets;
        updateYearSetBadges();
      }
    })
    .catch(function() {
      _manageTimingSets = DEFAULT_MANAGE_TIMING_SETS;
    });
}

function updateYearSetBadges() {
  var sets = getManageTimingSets();
  ['I', 'II', 'III', 'IV'].forEach(function(yr) {
    var match = sets.find(function(s) { return s.applicableYears.indexOf(yr) !== -1; }) || sets[0];
    var badge = document.querySelector('.dm-set-tag[data-year-set="' + yr + '"]');
    if (badge && match) badge.textContent = match.shortTag;
  });
}

function getSelectedDmYears() {
  var allCb = document.getElementById('dm-year-all');
  if (!allCb || allCb.checked) return ['I', 'II', 'III', 'IV'];
  var out = [];
  document.querySelectorAll('.dm-yr-cb').forEach(function(cb) {
    if (cb.checked) out.push(cb.value);
  });
  return out.length ? out : ['I', 'II', 'III', 'IV'];
}

function groupYearsByTimingSet(selectedYears) {
  var sets = getManageTimingSets();
  var groups = [];
  sets.forEach(function(s) {
    var matched = selectedYears.filter(function(y) { return s.applicableYears.indexOf(y) !== -1; });
    if (matched.length) {
      groups.push({ set: s, years: matched });
    }
  });
  if (!groups.length && sets.length) {
    groups.push({ set: sets[0], years: selectedYears.slice() });
  }
  return groups;
}

function initDayModalEvents() {
  if (_dmEventsBound) return;
  _dmEventsBound = true;

  var bg = document.getElementById('day-modal-bg');
  if (bg) {
    bg.addEventListener('click', function(e) {
      if (e.target === bg) closeModal('day-modal-bg');
    });
  }
  var closeBtn = document.getElementById('dm-close-btn');
  if (closeBtn) closeBtn.addEventListener('click', function() { closeModal('day-modal-bg'); });
  var cancelBtn = document.getElementById('dm-cancel-btn');
  if (cancelBtn) cancelBtn.addEventListener('click', function() { closeModal('day-modal-bg'); });
  var saveBtn = document.getElementById('dm-save-btn');
  if (saveBtn) saveBtn.addEventListener('click', saveDayModal);

  document.querySelectorAll('.dm-type-card[data-day-type]').forEach(function(btn) {
    btn.addEventListener('click', function() {
      selDayType(btn.getAttribute('data-day-type'));
    });
  });

  var allYrCb = document.getElementById('dm-year-all');
  if (allYrCb) {
    allYrCb.addEventListener('change', function() {
      toggleAllYrs(allYrCb);
    });
  }
  document.querySelectorAll('.dm-yr-cb').forEach(function(cb) {
    cb.addEventListener('change', function() {
      onDmYearCheckboxChange(cb);
    });
  });

  var customBtn = document.getElementById('dm-custom-hours-btn');
  if (customBtn) {
    customBtn.addEventListener('click', function() {
      _dmWorkCustom = !_dmWorkCustom;
      if (_dmWorkCustom) {
        var ws = document.getElementById('dm-work-start');
        var we = document.getElementById('dm-work-end');
        if (ws && !ws.value) ws.value = '08:30';
        if (we && !we.value) we.value = '16:30';
      }
      renderDmTimingSection();
    });
  }
  var resetBtn = document.getElementById('dm-reset-hours-btn');
  if (resetBtn) {
    resetBtn.addEventListener('click', function() {
      _dmWorkCustom = false;
      var ws = document.getElementById('dm-work-start');
      var we = document.getElementById('dm-work-end');
      if (ws) ws.value = '08:30';
      if (we) we.value = '16:30';
      renderDmTimingSection();
    });
  }

  ['dm-work-start', 'dm-work-end'].forEach(function(id) {
    var inp = document.getElementById(id);
    if (inp) inp.addEventListener('input', renderDmTimingSection);
  });

  document.querySelectorAll('#dm-exam-sessions .dm-pill-btn[data-session]').forEach(function(btn) {
    btn.addEventListener('click', function() {
      setDmExamSession(btn.getAttribute('data-session'));
    });
  });

  ['dm-start', 'dm-end'].forEach(function(id) {
    var inp = document.getElementById(id);
    if (inp) {
      inp.addEventListener('input', function() {
        syncExamSessionFromTimes();
        renderDmTimingSection();
      });
    }
  });
}

function openDayModal(dateStr) {
  initDayModalEvents();
  updateYearSetBadges();

  var doc = calendarData[dateStr];
  var parts = String(dateStr).split('-');
  var d = new Date(parseInt(parts[0], 10), parseInt(parts[1], 10) - 1, parseInt(parts[2], 10));
  var dows = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
  var mns = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  document.getElementById('dm-title').textContent = dows[d.getDay()] + ', ' + d.getDate() + ' ' + mns[d.getMonth()] + ' ' + d.getFullYear();
  document.getElementById('dm-sub').textContent = dateStr;
  document.getElementById('dm-date').value = dateStr;

  var activeFilterYear = (document.getElementById('cal-year-filter') || {}).value || '';
  var normFilterYear = activeFilterYear ? dmNormRomanYear(activeFilterYear) : '';

  var dt = 'working';
  var timStart = '08:30';
  var timEnd = '16:30';
  var notes = '';
  var ayrs = [];

  if (doc) {
    if (doc.details && doc.details.length > 0) {
      var det = null;
      if (normFilterYear) {
        det = doc.details.find(function(x) { return dmNormRomanYear(x.year) === normFilterYear; })
          || getDefaultCalDetailForYear(dateStr, normFilterYear);
        ayrs = [normFilterYear];
      } else {
        det = doc.details.find(function(x) { return x.dayType === 'exam'; })
          || doc.details.find(function(x) { return x.dayType === 'half-day'; })
          || doc.details.find(function(x) { return x.dayType === 'leave' || x.dayType === 'holiday'; })
          || doc.details[0];

        var targetType = (det && det.dayType === 'holiday') ? 'leave' : ((det && det.dayType) || 'working');
        var matchingByType = doc.details.filter(function(dd) {
          var t = dd.dayType === 'holiday' ? 'leave' : (dd.dayType || 'working');
          return t === targetType;
        }).map(function(dd) { return dmNormRomanYear(dd.year); }).filter(Boolean);

        if (doc.details.length < 4) {
          ayrs = matchingByType;
        } else if (matchingByType.length > 0 && matchingByType.length < 4) {
          ayrs = matchingByType;
        } else {
          var sig0 = ((doc.details[0].timing && doc.details[0].timing.start) || '08:30') + '|'
            + ((doc.details[0].timing && doc.details[0].timing.end) || '16:30') + '|'
            + (doc.details[0].comments || '');
          var anyDiff = doc.details.some(function(dd) {
            var sig = ((dd.timing && dd.timing.start) || '08:30') + '|'
              + ((dd.timing && dd.timing.end) || '16:30') + '|'
              + (dd.comments || '');
            return sig !== sig0;
          });
          if (anyDiff && targetType === 'working') {
            var customDet = doc.details.find(function(dd) {
              var s = (dd.timing && dd.timing.start) || '08:30';
              var e = (dd.timing && dd.timing.end) || '16:30';
              return s !== '08:30' || e !== '16:30' || Boolean(dd.comments);
            });
            if (customDet) {
              det = customDet;
              var customSig = ((customDet.timing && customDet.timing.start) || '08:30') + '|'
                + ((customDet.timing && customDet.timing.end) || '16:30') + '|'
                + (customDet.comments || '');
              ayrs = doc.details.filter(function(dd) {
                var sig = ((dd.timing && dd.timing.start) || '08:30') + '|'
                  + ((dd.timing && dd.timing.end) || '16:30') + '|'
                  + (dd.comments || '');
                return sig === customSig;
              }).map(function(dd) { return dmNormRomanYear(dd.year); }).filter(Boolean);
            }
          }
        }
      }
      dt = det.dayType || doc.dayType || 'working';
      if (dt === 'holiday') dt = 'leave';
      if (det.timing) {
        timStart = det.timing.start || '08:30';
        timEnd = det.timing.end || '16:30';
      } else if (doc.timing) {
        timStart = doc.timing.start || '08:30';
        timEnd = doc.timing.end || '16:30';
      }
      notes = det.comments || '';
    } else if (doc._local || doc.dayType) {
      dt = doc.dayType || 'working';
      if (dt === 'holiday') dt = 'leave';
      if (doc.timing) {
        timStart = doc.timing.start || '08:30';
        timEnd = doc.timing.end || '16:30';
      }
      if (normFilterYear) ayrs = [normFilterYear];
    }
  } else {
    if (d.getDay() === 0) dt = 'leave';
    if (normFilterYear) ayrs = [normFilterYear];
  }

  _dmWorkCustom = (dt === 'working' && (timStart !== '08:30' || timEnd !== '16:30'));
  var workStartEl = document.getElementById('dm-work-start');
  var workEndEl = document.getElementById('dm-work-end');
  if (workStartEl) workStartEl.value = timStart;
  if (workEndEl) workEndEl.value = timEnd;

  var examStartEl = document.getElementById('dm-start');
  var examEndEl = document.getElementById('dm-end');
  if (dt === 'exam') {
    if (examStartEl) examStartEl.value = timStart;
    if (examEndEl) examEndEl.value = timEnd;
    syncExamSessionFromTimes();
  } else {
    _dmExamSession = 'forenoon';
    if (examStartEl) examStartEl.value = DM_EXAM_SESSIONS.forenoon.start;
    if (examEndEl) examEndEl.value = DM_EXAM_SESSIONS.forenoon.end;
  }

  var allYrCb = document.getElementById('dm-year-all');
  var isAllYears = (ayrs.length === 0 || ayrs.length >= 4);
  if (allYrCb) {
    allYrCb.checked = isAllYears;
    document.getElementById('dm-yr-all').classList.toggle('checked', isAllYears);
  }
  document.querySelectorAll('.dm-yr-cb').forEach(function(cb) {
    cb.checked = !isAllYears && ayrs.indexOf(cb.value) !== -1;
    cb.closest('label').classList.toggle('checked', cb.checked);
  });

  document.getElementById('dm-notes').value = notes;
  _dmNoteChip = '';
  var presets = DM_NOTE_PRESETS[dt] || [];
  if (presets.length) {
    var matchedChip = presets.find(function(p) {
      return notes && (notes.toLowerCase() === p.toLowerCase() || notes.toLowerCase().indexOf(p.toLowerCase()) === 0);
    });
    _dmNoteChip = matchedChip || presets[0];
  }

  selDayType(dt, true);
  openModal('day-modal-bg');
}

function updateDmToggle() {}
function toggleDmWorking() {}

function selDayType(type, silent) {
  if (!type) type = 'working';
  if (type === 'holiday') type = 'leave';
  _dmDayType = type;
  _dmWorking = (type !== 'leave');

  ['working', 'leave', 'exam', 'half-day'].forEach(function(t) {
    var el = document.getElementById('dt-' + t);
    if (!el) return;
    var active = (t === type);
    el.classList.toggle('sel', active);
    el.setAttribute('aria-checked', active ? 'true' : 'false');
  });

  if (!silent) {
    var presets = DM_NOTE_PRESETS[type] || [];
    _dmNoteChip = presets.length ? presets[0] : '';
    if (type === 'exam' && _dmExamSession === 'forenoon') {
      var sEl = document.getElementById('dm-start');
      var eEl = document.getElementById('dm-end');
      if (sEl) sEl.value = DM_EXAM_SESSIONS.forenoon.start;
      if (eEl) eEl.value = DM_EXAM_SESSIONS.forenoon.end;
    }
  }

  renderDmTimingSection();
  renderDmNotesSection();
}

function toggleAllYrs(cb) {
  if (cb.checked) {
    document.getElementById('dm-yr-all').classList.add('checked');
    document.querySelectorAll('.dm-yr-cb').forEach(function(c) {
      c.checked = false;
      c.closest('label').classList.remove('checked');
    });
  } else {
    var anyChecked = Array.from(document.querySelectorAll('.dm-yr-cb')).some(function(c) { return c.checked; });
    if (!anyChecked) {
      cb.checked = true;
      document.getElementById('dm-yr-all').classList.add('checked');
    } else {
      document.getElementById('dm-yr-all').classList.remove('checked');
    }
  }
  renderDmTimingSection();
}

function onDmYearCheckboxChange(cb) {
  cb.closest('label').classList.toggle('checked', cb.checked);
  var cbs = Array.from(document.querySelectorAll('.dm-yr-cb'));
  var checkedCount = cbs.filter(function(c) { return c.checked; }).length;
  var allCb = document.getElementById('dm-year-all');
  var allLbl = document.getElementById('dm-yr-all');

  if (checkedCount === 0 || checkedCount === cbs.length) {
    if (allCb) allCb.checked = true;
    if (allLbl) allLbl.classList.add('checked');
    cbs.forEach(function(c) {
      c.checked = false;
      c.closest('label').classList.remove('checked');
    });
  } else {
    if (allCb) allCb.checked = false;
    if (allLbl) allLbl.classList.remove('checked');
  }
  renderDmTimingSection();
}

function setDmExamSession(sessionKey) {
  _dmExamSession = sessionKey || 'custom';
  if (DM_EXAM_SESSIONS[sessionKey]) {
    var sEl = document.getElementById('dm-start');
    var eEl = document.getElementById('dm-end');
    if (sEl) sEl.value = DM_EXAM_SESSIONS[sessionKey].start;
    if (eEl) eEl.value = DM_EXAM_SESSIONS[sessionKey].end;
  } else if (sessionKey === 'custom') {
    var startEl = document.getElementById('dm-start');
    if (startEl) startEl.focus();
  }
  renderDmTimingSection();
}

function syncExamSessionFromTimes() {
  var sVal = (document.getElementById('dm-start') || {}).value || '';
  var eVal = (document.getElementById('dm-end') || {}).value || '';
  var matched = 'custom';
  Object.keys(DM_EXAM_SESSIONS).forEach(function(k) {
    if (DM_EXAM_SESSIONS[k].start === sVal && DM_EXAM_SESSIONS[k].end === eVal) matched = k;
  });
  _dmExamSession = matched;
}

function renderDmTimingSection() {
  var panels = {
    working: document.getElementById('dm-timing-working'),
    leave: document.getElementById('dm-timing-leave'),
    exam: document.getElementById('dm-timing-exam'),
    'half-day': document.getElementById('dm-timing-half-day')
  };
  Object.keys(panels).forEach(function(k) {
    if (panels[k]) panels[k].style.display = (k === _dmDayType) ? '' : 'none';
  });

  var hintEl = document.getElementById('dm-timing-hint');
  var selectedYears = getSelectedDmYears();
  var groups = groupYearsByTimingSet(selectedYears);

  if (_dmDayType === 'working') {
    if (hintEl) hintEl.textContent = _dmWorkCustom ? 'Custom hours override' : "From each year's timing set";
    var customRow = document.getElementById('dm-custom-hours-row');
    var customBtn = document.getElementById('dm-custom-hours-btn');
    if (customRow) customRow.style.display = _dmWorkCustom ? '' : 'none';
    if (customBtn) customBtn.textContent = _dmWorkCustom ? 'Hide custom' : 'Custom hours';

    var wStart = (document.getElementById('dm-work-start') || {}).value || '08:30';
    var wEnd = (document.getElementById('dm-work-end') || {}).value || '16:30';
    var rangeEl = document.getElementById('dm-working-range');
    var metaEl = document.getElementById('dm-working-meta');
    if (rangeEl) rangeEl.textContent = _dmWorkCustom ? (wStart + ' – ' + wEnd) : (groups[0].set.start + ' – ' + groups[0].set.end);
    if (metaEl) {
      if (_dmWorkCustom) {
        metaEl.textContent = dmFormatDuration(wStart, wEnd) + ' · custom window';
      } else {
        metaEl.textContent = groups[0].set.periodCount + ' periods · 45 min each';
      }
    }
  } else if (_dmDayType === 'leave') {
    if (hintEl) hintEl.textContent = 'Nothing to set';
    var leaveSub = document.getElementById('dm-leave-sub');
    if (leaveSub) {
      var allSelected = document.getElementById('dm-year-all') && document.getElementById('dm-year-all').checked;
      leaveSub.textContent = allSelected
        ? 'Timetable and attendance are off for the years below.'
        : 'Timetable and attendance are off for ' + dmFormatYearsLabel(selectedYears, false) + '.';
    }
  } else if (_dmDayType === 'exam') {
    if (hintEl) hintEl.textContent = 'Pick a session, or set your own';
    document.querySelectorAll('#dm-exam-sessions .dm-pill-btn[data-session]').forEach(function(btn) {
      btn.classList.toggle('act', btn.getAttribute('data-session') === _dmExamSession);
    });
    var exStart = (document.getElementById('dm-start') || {}).value || '09:30';
    var exEnd = (document.getElementById('dm-end') || {}).value || '12:30';
    var durEl = document.getElementById('dm-exam-dur');
    if (durEl) durEl.textContent = dmFormatDuration(exStart, exEnd);
  } else if (_dmDayType === 'half-day') {
    if (hintEl) hintEl.textContent = 'Each year stops at its own lunch';
    var hdStart = document.getElementById('dm-hd-start-val');
    if (hdStart && groups[0]) hdStart.textContent = dmFormat12h(groups[0].set.start);
  }

  renderDmTimelines(groups);
  updateDmFooter(groups, selectedYears);
}

function renderDmTimelines(groups) {
  var container = document.getElementById('dm-timelines');
  if (!container) return;
  if (_dmDayType === 'leave') {
    container.innerHTML = '';
    container.style.display = 'none';
    return;
  }
  container.style.display = '';

  var wStartMin = dmTimeToMin((document.getElementById('dm-work-start') || {}).value || '08:30');
  var wEndMin = dmTimeToMin((document.getElementById('dm-work-end') || {}).value || '16:30');
  var exStartMin = dmTimeToMin((document.getElementById('dm-start') || {}).value || '09:30');
  var exEndMin = dmTimeToMin((document.getElementById('dm-end') || {}).value || '12:30');

  var html = '';
  groups.forEach(function(grp, gIdx) {
    var ts = grp.set;
    var dayStartMin = dmTimeToMin(ts.start);
    var dayEndMin = dmTimeToMin(ts.end);
    var totalMin = Math.max(1, dayEndMin - dayStartMin);
    var yearsText = dmFormatYearsLabel(grp.years, false);

    var subText = ts.name;
    var rightText = 'Lunch ' + ts.lunchStart;
    var overlapNums = [];

    if (_dmDayType === 'exam') {
      subText = ts.name + ' · periods that overlap the exam';
      ts.periods.forEach(function(p) {
        if (p.isBreak || !(p.periodNumber || p.number)) return;
        var pS = dmTimeToMin(p.start);
        var pE = dmTimeToMin(p.end);
        if (exEndMin > exStartMin && pE > exStartMin && pS < exEndMin) {
          overlapNums.push(p.periodNumber || p.number);
        }
      });
      rightText = overlapNums.length
        ? (overlapNums.length === 1 ? 'P' + overlapNums[0] : 'P' + overlapNums[0] + '–P' + overlapNums[overlapNums.length - 1])
        : 'No overlap';
    } else if (_dmDayType === 'half-day') {
      subText = ts.name + ' · P1–P' + ts.lunchAfter;
      rightText = 'Ends ' + ts.lunchStart;
    }

    var trackInner = '';
    ts.periods.forEach(function(p) {
      var pS = dmTimeToMin(p.start);
      var pE = dmTimeToMin(p.end);
      var leftPct = ((pS - dayStartMin) / totalMin) * 100;
      var widthPct = ((pE - pS) / totalMin) * 100;

      if (p.isBreak) {
        if (String(p.breakType || '').toLowerCase() === 'lunch') {
          trackInner += '<div class="dm-tl-lunch" style="left:' + leftPct.toFixed(3) + '%;width:' + widthPct.toFixed(3) + '%;">Lunch</div>';
        }
        return;
      }

      var pNum = p.periodNumber || p.number;
      var cls = 'dm-tl-pill';
      if (_dmDayType === 'working' && _dmWorkCustom) {
        if (!(wEndMin > wStartMin && pE > wStartMin && pS < wEndMin)) cls += ' is-inactive';
      } else if (_dmDayType === 'exam') {
        if (overlapNums.indexOf(pNum) !== -1) cls += ' is-exam-overlap';
        else cls += ' is-inactive';
      } else if (_dmDayType === 'half-day') {
        if (pNum > ts.lunchAfter) cls += ' is-inactive';
      }

      trackInner += '<div class="' + cls + '" style="left:calc(' + leftPct.toFixed(3) + '% + 1px);width:calc(' + widthPct.toFixed(3) + '% - 2px);" title="P' + pNum + ' (' + escapeHtml(p.start) + '–' + escapeHtml(p.end) + ')">P' + pNum + '</div>';
    });

    if (_dmDayType === 'exam' && exEndMin > exStartMin) {
      var clampedStart = Math.max(dayStartMin, Math.min(dayEndMin, exStartMin));
      var clampedEnd = Math.max(dayStartMin, Math.min(dayEndMin, exEndMin));
      if (clampedEnd > clampedStart) {
        var wLeft = ((clampedStart - dayStartMin) / totalMin) * 100;
        var wWidth = ((clampedEnd - clampedStart) / totalMin) * 100;
        trackInner += '<div class="dm-tl-window" style="left:' + wLeft.toFixed(3) + '%;width:' + wWidth.toFixed(3) + '%;"></div>';
      }
    }

    var axisHtml = '';
    if (gIdx === groups.length - 1) {
      var midMin = Math.round(dayStartMin + totalMin / 2);
      var midStr = pad2(Math.floor(midMin / 60)) + ':' + pad2(midMin % 60);
      axisHtml = '<div class="dm-tl-axis">'
        + '<span class="ax-start">' + escapeHtml(ts.start) + '</span>'
        + '<span class="ax-mid">' + escapeHtml(midStr) + '</span>'
        + '<span class="ax-end">' + escapeHtml(ts.end) + '</span>'
        + '</div>';
    }

    html += '<div class="dm-tl-block">'
      + '<div class="dm-tl-head">'
      + '<div class="dm-tl-left"><span class="dm-tl-years">' + escapeHtml(yearsText) + '</span><span class="dm-tl-sub">' + escapeHtml(subText) + '</span></div>'
      + '<div class="dm-tl-right">' + escapeHtml(rightText) + '</div>'
      + '</div>'
      + '<div class="dm-tl-track">' + trackInner + '</div>'
      + axisHtml
      + '</div>';
  });

  container.innerHTML = html;
}

function renderDmNotesSection() {
  var chipsWrap = document.getElementById('dm-note-chips');
  var notesInput = document.getElementById('dm-notes');
  if (notesInput) {
    notesInput.placeholder = DM_NOTE_PLACEHOLDERS[_dmDayType] || DM_NOTE_PLACEHOLDERS.working;
  }
  if (!chipsWrap) return;

  var presets = DM_NOTE_PRESETS[_dmDayType] || [];
  if (!presets.length) {
    chipsWrap.innerHTML = '';
    chipsWrap.style.display = 'none';
    return;
  }

  chipsWrap.style.display = 'flex';
  chipsWrap.innerHTML = '';
  presets.forEach(function(label) {
    var btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'dm-pill-btn' + (_dmNoteChip === label ? ' act' : '');
    btn.textContent = label;
    btn.addEventListener('click', function() {
      _dmNoteChip = label;
      chipsWrap.querySelectorAll('.dm-pill-btn').forEach(function(b) {
        b.classList.toggle('act', b.textContent === label);
      });
      if (notesInput && label !== 'Other') notesInput.focus();
    });
    chipsWrap.appendChild(btn);
  });
}

function updateDmFooter(groups, selectedYears) {
  var summaryEl = document.getElementById('dm-footer-summary');
  var warnEl = document.getElementById('dm-footer-warn');
  var allCb = document.getElementById('dm-year-all');
  var isAll = allCb ? allCb.checked : (selectedYears.length >= 4);
  var yrsLabel = isAll ? 'all years' : dmFormatYearsLabel(selectedYears, false);

  var summary = '';
  if (_dmDayType === 'working') {
    if (_dmWorkCustom) {
      var ws = (document.getElementById('dm-work-start') || {}).value || '08:30';
      var we = (document.getElementById('dm-work-end') || {}).value || '16:30';
      summary = ws + ' – ' + we + ' · ' + yrsLabel;
    } else {
      var pCount = (groups[0] && groups[0].set.periodCount) || 9;
      summary = pCount + ' periods · ' + yrsLabel;
    }
  } else if (_dmDayType === 'leave') {
    summary = 'No classes · ' + yrsLabel;
  } else if (_dmDayType === 'exam') {
    var exS = (document.getElementById('dm-start') || {}).value || '09:30';
    var exE = (document.getElementById('dm-end') || {}).value || '12:30';
    summary = dmFormatDuration(exS, exE) + ' exam window · ' + yrsLabel;
  } else if (_dmDayType === 'half-day') {
    summary = groups.map(function(g) {
      var verb = g.years.length > 1 ? 'end' : 'ends';
      return dmFormatYearsLabel(g.years, false) + ' ' + verb + ' ' + g.set.lunchStart;
    }).join(' · ');
  }

  if (summaryEl) summaryEl.textContent = summary;
  if (warnEl) warnEl.style.display = (_dmDayType === 'leave' || _dmDayType === 'exam') ? 'flex' : 'none';
}

function saveDayModal() {
  var dateStr = document.getElementById('dm-date').value;
  var rawNotes = document.getElementById('dm-notes').value.trim();
  var notes = rawNotes;
  if (!notes && (_dmDayType === 'leave' || _dmDayType === 'exam') && _dmNoteChip && _dmNoteChip !== 'Other') {
    notes = _dmNoteChip;
  }

  var yrs = getSelectedDmYears();
  var sets = getManageTimingSets();
  var editedByYear = {};

  if (_dmDayType === 'working') {
    var wStart = _dmWorkCustom ? ((document.getElementById('dm-work-start') || {}).value || '08:30') : '08:30';
    var wEnd = _dmWorkCustom ? ((document.getElementById('dm-work-end') || {}).value || '16:30') : '16:30';
    if (dmTimeToMin(wEnd) <= dmTimeToMin(wStart)) {
      showToast('End time must be after start time.', 'error');
      return;
    }
    yrs.forEach(function(yr) {
      editedByYear[yr] = { year: yr, dayType: 'working', comments: notes, timing: { start: wStart, end: wEnd } };
    });
  } else if (_dmDayType === 'leave') {
    yrs.forEach(function(yr) {
      editedByYear[yr] = { year: yr, dayType: 'leave', comments: notes, timing: { start: '08:30', end: '16:30' } };
    });
  } else if (_dmDayType === 'exam') {
    var exStart = (document.getElementById('dm-start') || {}).value || '09:30';
    var exEnd = (document.getElementById('dm-end') || {}).value || '12:30';
    if (dmTimeToMin(exEnd) <= dmTimeToMin(exStart)) {
      showToast('Exam end time must be after start time.', 'error');
      return;
    }
    yrs.forEach(function(yr) {
      editedByYear[yr] = { year: yr, dayType: 'exam', comments: notes, timing: { start: exStart, end: exEnd } };
    });
  } else if (_dmDayType === 'half-day') {
    yrs.forEach(function(yr) {
      var ts = sets.find(function(s) { return s.applicableYears.indexOf(yr) !== -1; }) || sets[0];
      editedByYear[yr] = {
        year: yr,
        dayType: 'half-day',
        comments: notes,
        timing: { start: ts ? ts.start : '08:30', end: ts ? ts.lunchStart : '12:30' }
      };
    });
  }

  // Always preserve each year's independent copy in details[] (I, II, III, IV)
  var existingDoc = calendarData[dateStr];
  var existingDetails = (existingDoc && Array.isArray(existingDoc.details)) ? existingDoc.details : [];
  var details = ['I', 'II', 'III', 'IV'].map(function(yr) {
    if (editedByYear[yr]) return editedByYear[yr];
    var prev = existingDetails.find(function(d) { return dmNormRomanYear(d.year) === yr; });
    if (prev) {
      return {
        year: yr,
        dayType: prev.dayType || getDefaultDayTypeForDate(dateStr),
        comments: prev.comments || '',
        timing: prev.timing ? { start: prev.timing.start || '08:30', end: prev.timing.end || '16:30' } : { start: '08:30', end: '16:30' }
      };
    }
    return getDefaultCalDetailForYear(dateStr, yr);
  });

  calendarData[dateStr] = {
    date: dateStr,
    details: details,
    _local: true
  };

  var m = parseInt(document.getElementById('cal-month-sel').value, 10);
  var y = parseInt(document.getElementById('cal-year-inp').value, 10);
  saveCalDraftToSession(m, y);

  renderCalGrid(calendarData, m, y, 'cal-grid', false);
  updateCalStats(m, y);
  var badge = document.getElementById('cal-finalized-badge');
  if (badge) { badge.innerHTML = '<re-icon icon="file-text"></re-icon> Local Draft'; badge.style.color = '#b45309'; }
  closeModal('day-modal-bg');
}

// EXAMS
var _examIndicatorInit = false;
function updateExamTabIndicator(animate) {
  var switcher = document.getElementById('exam-tabs-bar');
  var ind = document.getElementById('exam-tab-ind');
  if (!switcher || !ind) return;
  var actBtn = switcher.querySelector('.exec-tab-btn.act') || switcher.querySelector('.tab-btn.act');
  if (!actBtn || actBtn.offsetWidth === 0) return;

  var x = actBtn.offsetLeft;
  var w = actBtn.offsetWidth;

  if (animate === false) {
    ind.classList.add('no-anim');
  } else {
    ind.classList.remove('no-anim');
  }

  ind.style.transform = 'translateX(' + x + 'px)';
  ind.style.setProperty('width', w + 'px', 'important');

  if (animate === false) {
    void ind.offsetWidth;
    requestAnimationFrame(function () {
      ind.classList.remove('no-anim');
    });
  }
}
window.addEventListener('resize', function () {
  updateExamTabIndicator(false);
});
if (document.fonts && document.fonts.ready) {
  document.fonts.ready.then(function () {
    updateExamTabIndicator(false);
  });
}

function examSubTab(tab){
  document.getElementById('est-dates-panel').style.display=tab==='dates'?'':'none';
  document.getElementById('est-att-panel').style.display=tab==='attendance'?'':'none';
  document.getElementById('est-dates-btn').classList.toggle('act',tab==='dates');
  document.getElementById('est-att-btn').classList.toggle('act',tab==='attendance');
  updateExamTabIndicator(_examIndicatorInit);
  _examIndicatorInit = true;
  if(tab==='dates') loadExams();
  if(tab==='attendance'){ populateExamSel(); populateDeptCheckboxes(); }
}
function loadDepts(){
  apiCall('GET','/depts').then(function(d){ 
    deptsData=Array.isArray(d)?d:[]; 
    populateDeptSelectsAll(); 
  }).catch(function(){ dbToast('Loading the departments didn’t work. Give it another try.', 'error');});
}
function populateDeptSelectsAll(){
  var sel=document.getElementById('em-dept'); if(!sel) return;
  sel.innerHTML='<option value="">All Departments</option>';
  deptsData.forEach(function(dp){ sel.innerHTML+='<option value="'+escapeHtml(dp._id)+'">'+escapeHtml(dp.name)+'</option>'; });
}
function populateExamFilterAcYears(){
  var efAcSel = document.getElementById('ef-acyear');
  if (!efAcSel || efAcSel.tagName !== 'SELECT') return;
  var curVal = efAcSel.value;
  var html = '<option value="">All Academic Years</option>';
  (yearsData || []).forEach(function(y){
    html += '<option value="' + escapeHtml(y.academicYear) + '"' + (y.isCurrent ? ' data-current="true"' : '') + '>' + escapeHtml(y.academicYear) + (y.isCurrent ? ' (Current)' : '') + '</option>';
  });
  efAcSel.innerHTML = html;
  if (curVal) efAcSel.value = curVal;
}

function loadExams(){
  var type=document.getElementById('ef-type').value, 
  yr=document.getElementById('ef-year').value;
  var status=document.getElementById('ef-status').value, 
  acyr=document.getElementById('ef-acyear') ? document.getElementById('ef-acyear').value.trim() : '';
  var q='/exams?'; if(type) q+='examType='+encodeURIComponent(type)+'&'; if(yr) q+='semester='+encodeURIComponent(yr)+'&';
  if(status) q+='status='+encodeURIComponent(status)+'&'; if(acyr) q+='academicYear='+encodeURIComponent(acyr)+'&';
  setManageSkeleton('exams-tbody', skelTableRowsHtml(10, 6));
  apiCall('GET',q).then(function(data){ examsData=Array.isArray(data)?data:[]; renderExamsTable(examsData); }).catch(function(){ clearManageBusy('exams-tbody'); document.getElementById('exams-tbody').innerHTML='<tr><td colspan="10" style="text-align:center;color:#dc2626;padding:20px;">Failed to load</td></tr>'; dbToast('Unable to load the exam details right now. Give it another try.', 'error'); });
}
var typePills={'Internal 1':'<span class="bge bgb">Int 1</span>','Internal 2':'<span class="bge bgp">Int 2</span>',Practicals:'<span class="bge bga">Labs</span>',Semester:'<span class="bge bgr">Sem</span>'};
var statusPills={upcoming:'<span class="bge bgb">Upcoming</span>',ongoing:'<span class="bge bgg">Ongoing</span>',completed:'<span class="bge bggy">Done</span>',cancelled:'<span class="bge bgr">Cancelled</span>'};
function renderExamsTable(exams){
  clearManageBusy('exams-tbody');
  if(!exams.length){ document.getElementById('exams-tbody').innerHTML='<tr><td colspan="10" style="text-align:center;color:var(--tdi);padding:24px;">No exams. Click <strong>+ Add Exam</strong>.</td></tr>'; return; }
  var html='';
  exams.forEach(function(ex,i){
    var rng=examDates(ex);
    html+='<tr><td class="b">'+(i+1)+'</td><td class="b">'+escapeHtml(ex.title)+'</td><td>'+(typePills[ex.examType]||escapeHtml(ex.examType))+'</td><td><span class="bge bgg">'+escapeHtml(ex.semester)+'</span></td><td>'+(ex.deptName?escapeHtml(ex.deptName):'<em style="color:var(--tdi)">All</em>')+'</td><td>'+escapeHtml(fmtDate(rng.start))+'</td><td>'+escapeHtml(fmtDate(rng.end))+'</td><td style="white-space:nowrap;">'+(ex.timing?escapeHtml(ex.timing.start)+'–'+escapeHtml(ex.timing.end):'—')+'</td><td>'+(statusPills[ex.status]||escapeHtml(ex.status))+'</td>'
      +'<td style="white-space:nowrap;">'
      +(isManageReadOnly() ? '' : ('<button type="button" class="btn-out btn-xs" data-exam-id="'+escapeHtml(ex.ExamTrackId)+'" onclick="openExamModal(this.dataset.examId)" style="margin-right:4px;"><re-icon icon="edit"></re-icon></button>'))
      +'<button type="button" data-exam-id="'+escapeHtml(ex.ExamTrackId)+'" data-exam-title="'+escapeHtml(ex.title)+'" style="background:rgba(59,130,246,.08);color:#2563eb;border:1px solid rgba(59,130,246,.2);border-radius:9px;padding:3px 8px;font-size:11px;font-weight:600;cursor:pointer;font-family:\'Poppins\',sans-serif;" onclick="quickViewAtt(this.dataset.examId,this.dataset.examTitle)"><re-icon icon="eye"></re-icon></button>'
      +'</td></tr>';
  });
  document.getElementById('exams-tbody').innerHTML=html;
}
function populateExamAcYearsAndBatches(selectedAcYear, selectedBatch, selectedSem){
  var acSel = document.getElementById('em-acyear');
  if(!acSel) return;
  var promise = (yearsData && yearsData.length > 0) ? Promise.resolve(yearsData) : apiCall('GET', '/year');
  promise.then(function(data){
    yearsData = Array.isArray(data) ? data : [];
    populateExamFilterAcYears();

    var html = '<option value="">— Select Academic Year —</option>';
    yearsData.forEach(function(y){
      html += '<option value="' + escapeHtml(y.academicYear) + '"' + (y.isCurrent ? ' data-current="true"' : '') + '>' + escapeHtml(y.academicYear) + (y.isCurrent ? ' (Current)' : '') + '</option>';
    });
    acSel.innerHTML = html;

    var targetAcYear = selectedAcYear;
    if (!targetAcYear) {
      var cur = yearsData.find(function(y){ return y.isCurrent; });
      if (cur) targetAcYear = cur.academicYear;
    }
    if (targetAcYear) acSel.value = targetAcYear;

    populateExamBatches(selectedBatch, selectedSem);
  }).catch(function(){});
}

function populateExamBatches(selectedBatch, selectedSem){
  var bSel = document.getElementById('em-batch');
  if(!bSel) return;
  var acVal = document.getElementById('em-acyear').value;
  var yObj = (yearsData || []).find(function(y){ return y.academicYear === acVal; });
  var batches = (yObj && Array.isArray(yObj.batches)) ? yObj.batches : [];
  var html = '<option value="">— Select Batch —</option>';
  batches.forEach(function(b){
    html += '<option value="' + escapeHtml(b.batch) + '" data-year="' + escapeHtml(b.currentYear||'') + '" data-sem="' + escapeHtml(b.currentSem||'') + '">' + escapeHtml(b.batch) + ' (Year ' + escapeHtml(b.currentYear) + ' • Sem ' + escapeHtml(b.currentSem) + ')</option>';
  });
  bSel.innerHTML = html;
  if (selectedBatch) {
    bSel.value = selectedBatch;
  }
  onEmBatchChange(selectedSem);
}

function onEmAcYearChange(){
  populateExamBatches(null, null);
}

function updateSemesterDropdownForYear(yearLevel, selectedSem){
  var semSel = document.getElementById('em-semester');
  if(!semSel) return;
  var semMap = {
    'I': ['I', 'II'],
    'II': ['III', 'IV'],
    'III': ['V', 'VI'],
    'IV': ['VII', 'VIII'],
    'All': ['I', 'II', 'III', 'IV', 'V', 'VI', 'VII', 'VIII']
  };
  var validSems = semMap[yearLevel] || ['I', 'II', 'III', 'IV', 'V', 'VI', 'VII', 'VIII'];
  var html = '<option value="">— Select Semester —</option>';
  validSems.forEach(function(s){
    html += '<option value="' + s + '">' + 'Semester ' + s + '</option>';
  });
  semSel.innerHTML = html;
  if(selectedSem && validSems.includes(selectedSem)){
    semSel.value = selectedSem;
  } else if(validSems.length > 0 && yearLevel !== 'All'){
    semSel.value = validSems[0];
  }
}

function onEmBatchChange(presetSem){
  var bSel = document.getElementById('em-batch');
  var opt = bSel ? bSel.options[bSel.selectedIndex] : null;
  if(opt && opt.value){
    var bYear = opt.getAttribute('data-year');
    var bSem = opt.getAttribute('data-sem');
    if(bYear && document.getElementById('em-year')) {
      document.getElementById('em-year').value = bYear;
      updateSemesterDropdownForYear(bYear, presetSem || bSem);
    }
  } else {
    var curYr = document.getElementById('em-year') ? document.getElementById('em-year').value : '';
    updateSemesterDropdownForYear(curYr, presetSem);
  }
}

function onEmYearChange(){
  var yr = document.getElementById('em-year').value;
  var bSel = document.getElementById('em-batch');
  var acVal = document.getElementById('em-acyear') ? document.getElementById('em-acyear').value : '';
  var yObj = (yearsData || []).find(function(y){ return y.academicYear === acVal; });
  if (yObj && yObj.batches && yr && yr !== 'All') {
    var matchBatch = yObj.batches.find(function(b){ return b.currentYear === yr; });
    if (matchBatch && bSel && (!bSel.value || (bSel.options[bSel.selectedIndex] && bSel.options[bSel.selectedIndex].getAttribute('data-year') !== yr))) {
      bSel.value = matchBatch.batch;
    }
  }
  updateSemesterDropdownForYear(yr, null);
}

function onEmSemChange(){
  var sem = document.getElementById('em-semester').value;
  var yrSel = document.getElementById('em-year');
  if(!yrSel || !sem) return;
  if(['I','II'].includes(sem)) yrSel.value = 'I';
  else if(['III','IV'].includes(sem)) yrSel.value = 'II';
  else if(['V','VI'].includes(sem)) yrSel.value = 'III';
  else if(['VII','VIII'].includes(sem)) yrSel.value = 'IV';
}

function openExamModal(examId){
  document.getElementById('exam-modal-title').textContent=examId?'Edit Exam':'Add Exam';
  document.getElementById('em-id').value=examId||'';
  document.getElementById('em-delete-btn').style.display=examId?'':'none';
  ['em-title','em-notes'].forEach(function(id){document.getElementById(id).value='';});
  document.getElementById('em-type').value=''; document.getElementById('em-year').value=''; document.getElementById('em-semester').value='';
  document.getElementById('em-dept').value=''; document.getElementById('em-t-start').value='09:00';
  document.getElementById('em-t-end').value='16:00'; document.getElementById('em-status').value='upcoming';
  document.getElementById('em-start').value=''; document.getElementById('em-end').value='';
  if(examId){
    var ex=examsData.find(function(e){return e.ExamTrackId===examId;});
    if(ex){
      var rng=examDates(ex);
      document.getElementById('em-title').value=ex.title||'';
      document.getElementById('em-type').value=ex.examType||'';
      document.getElementById('em-year').value=ex.year||(['I','II'].includes(ex.semester)?'I':['III','IV'].includes(ex.semester)?'II':['V','VI'].includes(ex.semester)?'III':'IV');
      document.getElementById('em-semester').value=ex.semester||'';
      var deptId=''; if(ex.deptName){ var mdept=deptsData.find(function(d){return d.name===ex.deptName;}); if(mdept) deptId=mdept._id; }
      document.getElementById('em-dept').value=deptId;
      document.getElementById('em-start').value=rng.start;
      document.getElementById('em-end').value=rng.end;
      document.getElementById('em-t-start').value=(ex.timing&&ex.timing.start)||'09:00';
      document.getElementById('em-t-end').value=(ex.timing&&ex.timing.end)||'16:00';
      document.getElementById('em-status').value=ex.status||'upcoming';
      document.getElementById('em-notes').value=ex.notes||'';
      populateExamAcYearsAndBatches(ex.academicYear, ex.batch, ex.semester);
      openModal('exam-modal-bg');
      return;
    }
  }
  populateExamAcYearsAndBatches(null, null, null);
  openModal('exam-modal-bg');
}

function saveExam(finalize){
  var id=document.getElementById('em-id').value, title=document.getElementById('em-title').value.trim();
  var type=document.getElementById('em-type').value, semester=document.getElementById('em-semester').value;
  var year=document.getElementById('em-year').value || (['I','II'].includes(semester)?'I':['III','IV'].includes(semester)?'II':['V','VI'].includes(semester)?'III':'IV');
  var acYear=document.getElementById('em-acyear').value.trim();
  var batch=document.getElementById('em-batch').value.trim();
  var start=document.getElementById('em-start').value, end=document.getElementById('em-end').value;

  if(!title){showToast('Title is required','warn');return;}
  if(!type){showToast('Exam type required','warn');return;}
  if(!acYear){showToast('Academic Year is required','warn');return;}
  if(!batch){showToast('Batch is required','warn');return;}
  if(!semester){showToast('Semester is required','warn');return;}
  if(!start||!end){showToast('Start and end dates required','warn');return;}
  if(start>end){showToast('Start must be before end','warn');return;}

  var btn = event && event.target ? event.target : document.querySelector('[onclick*="saveExam"]');
  withBtn(btn, {
    busy: 'Saving Exam…',
    done: 'Saved Exam'
  }, function() {
    var deptEl=document.getElementById('em-dept'), deptId=deptEl.value||null, deptName=deptId?deptEl.options[deptEl.selectedIndex].text:'';
    var Dates=[], cur=new Date(start+'T00:00:00'), endD=new Date(end+'T00:00:00');
    while(cur<=endD){ Dates.push(cur.getFullYear()+'-'+pad2(cur.getMonth()+1)+'-'+pad2(cur.getDate())); cur.setDate(cur.getDate()+1); }

    return apiCall(id?'PUT':'POST',id?'/exams/'+id:'/exams',{
      title,
      examType:type,
      year,
      semester,
      academicYear:acYear,
      batch:batch,
      deptId,
      deptName,
      Dates,
      timing:{start:document.getElementById('em-t-start').value,end:document.getElementById('em-t-end').value},
      status:document.getElementById('em-status').value,
      notes:document.getElementById('em-notes').value.trim(),
      isFinalized:!!finalize
    })
    .then(function(r){
      closeModal('exam-modal-bg');
      loadExams();
      if (Dates && Dates.length > 0) {
        var p = Dates[0].split('-');
        var emMonth = parseInt(p[1]), emYear = parseInt(p[0]);
        document.getElementById('cal-month-sel').value = emMonth;
        document.getElementById('cal-year-inp').value = emYear;
        clearCalDraftFromSession(emMonth, emYear);
      }
      loadCalendar();
      return r;
    });
  }).catch(function(err){
    dbToast('The exam wasn’t deleted. Wait a few seconds and try again.', 'error');
  });
}

async function deleteExam(){
  const ok = await showConfirm('Delete this exam? Calendar exam entries will also be removed.', 'Delete Exam', null, null, { danger: true, confirmText: 'Delete Exam' });
  if (!ok) return;
  var id=document.getElementById('em-id').value;

  var btn = document.getElementById('em-delete-btn');
  withBtn(btn, {
    busy: 'Deleting…',
    done: 'Deleted'
  }, function() {
    return apiCall('DELETE','/exams/'+id).then(function(r){
      closeModal('exam-modal-bg');
      loadExams();
      loadCalendar();
      return r;
    });
  }).catch(function(err){
    dbToast('Something went wrong while saving the exam. Try again, or reload the page if it keeps happening.', 'error');
  });
}

// EXAM ATTENDANCE
function populateExamSel(){
  apiCall('GET','/exams/active').then(function(data){
    var exams=Array.isArray(data)?data:[], sel=document.getElementById('ea-exam-sel');
    sel.innerHTML='<option value="">— Select Exam —</option>';
    exams.forEach(function(ex){ var rng=examDates(ex); sel.innerHTML+='<option value="'+escapeHtml(ex.ExamTrackId)+'">'+escapeHtml(ex.title)+' ('+escapeHtml(fmtDate(rng.start))+' – '+escapeHtml(fmtDate(rng.end))+')</option>'; });
  }).catch(function(){});
}
function onExamSelChange(){
  var examId=document.getElementById('ea-exam-sel').value;
  document.getElementById('ea-date-sel').innerHTML='<option value="">— Select Date —</option>';
  if(!examId) return;
  var ex=examsData.find(function(e){return e.ExamTrackId===examId;});
  if(ex){ populateDateDrop(ex); } else { apiCall('GET','/exams/'+examId).then(function(r){ populateDateDrop(r); }).catch(function(){}); }
  loadHallSummary();
}
function populateDateDrop(ex){
  var sel=document.getElementById('ea-date-sel');
  sel.innerHTML='<option value="">— Select Date —</option>';
  var rng=examDates(ex);
  if(!rng.start||!rng.end) return;
  var cur=new Date(rng.start+'T00:00:00'), end=new Date(rng.end+'T00:00:00');
  while(cur<=end){ var ds=cur.getFullYear()+'-'+pad2(cur.getMonth()+1)+'-'+pad2(cur.getDate()); var dow=['Sun','Mon','Tue','Wed','Thu','Fri','Sat'][cur.getDay()]; sel.innerHTML+='<option value="'+ds+'">'+dow+' '+fmtDate(ds)+(ds===todayStr()?' (Today)':'')+'</option>'; cur.setDate(cur.getDate()+1); }
  if(rng.start<=todayStr()&&todayStr()<=rng.end) sel.value=todayStr();
}
function onExamDateChange(){ loadHallSummary(); }
function populateDeptCheckboxes(){
  if(!deptsData.length){ setManageSkeleton('ea-dept-wrap', skelDeptChipsHtml(6)); apiCall('GET','/depts').then(function(d){ deptsData=Array.isArray(d)?d:[]; buildDeptCbs(); }).catch(function(){ clearManageBusy('ea-dept-wrap'); }); return; }
  buildDeptCbs();
}
function buildDeptCbs(){
  var wrap=document.getElementById('ea-dept-wrap'); if(!wrap) return;
  clearManageBusy('ea-dept-wrap');
  if(!deptsData.length){ wrap.innerHTML='<div style="color:var(--tdi);font-size:11.5px;">No departments found.</div>'; return; }
  wrap.innerHTML='';
  deptsData.forEach(function(dp){ var lbl=document.createElement('label'); lbl.className='dept-cb-wrap'; lbl.dataset.name=dp.name; var cb=document.createElement('input'); cb.type='checkbox'; cb.value=dp._id; cb.addEventListener('change',function(){ lbl.classList.toggle('checked',cb.checked); }); lbl.appendChild(cb); lbl.appendChild(document.createTextNode(' '+dp.name)); wrap.appendChild(lbl); });
}
function getSelectedDepts(){ var r=[]; document.querySelectorAll('#ea-dept-wrap .dept-cb-wrap.checked').forEach(function(l){ r.push(l.dataset.name); }); return r; }
var _srchTimer=null;
function searchStudentByRegno(q){
  var dd=document.getElementById('ea-search-dd'); if(q.length<3){dd.classList.remove('open');return;}
  clearTimeout(_srchTimer); _srchTimer=setTimeout(function(){
    var depts=getSelectedDepts().join(','), yr=document.getElementById('ea-year-filter').value;
    var url='/students/exam-search?q='+encodeURIComponent(q); if(depts) url+='&depts='+encodeURIComponent(depts); if(yr) url+='&year='+encodeURIComponent(yr);
    apiCall('GET',url).then(function(s){ renderSrchDd(Array.isArray(s)?s:[]); }).catch(function(){dd.classList.remove('open');});
  },260);
}
function renderSrchDd(students){
  var dd=document.getElementById('ea-search-dd');
  if(!students.length){ dd.innerHTML='<div class="srch-item" style="color:var(--tdi);cursor:default;">No matching students.</div>'; dd.classList.add('open'); return; }
  dd.innerHTML='';
  students.forEach(function(s){ var already=eaStudentList.some(function(r){return r.regNo===s.regNo;}); var div=document.createElement('div'); div.className='srch-item'; div.innerHTML='<div class="srch-name">'+escapeHtml(s.name||'Unknown')+(already?' <span style="color:var(--gK);font-size:10px;"><re-icon icon="check"></re-icon> Added</span>':'')+'</div><div class="srch-meta">Reg: <strong>'+escapeHtml(s.regNo)+'</strong> · '+escapeHtml(s.deptName)+' · Year '+escapeHtml(s.year)+'</div>'; if(!already) div.onclick=function(){ addStudent(s); document.getElementById('ea-regno-inp').value=''; dd.classList.remove('open'); }; dd.appendChild(div); });
  dd.classList.add('open');
}
document.addEventListener('click',function(e){ if(!e.target.closest('#ea-search-dd')&&!e.target.matches('#ea-regno-inp')) document.getElementById('ea-search-dd').classList.remove('open'); });
function addStudent(s){ if(eaStudentList.some(function(r){return r.regNo===s.regNo;})){showToast('Already added','warn');return;} eaStudentList.push({_id:s._id||null,trackId:s.trackId||'',regNo:s.regNo,name:s.name||'',deptName:s.deptName||'',year:s.year||'',status:'present'}); renderStudentList(); }
function renderStudentList(){
  var cont=document.getElementById('ea-student-list'), pill=document.getElementById('ea-count-pill'), sub=document.getElementById('ea-submit-btn');
  if(!eaStudentList.length){ cont.innerHTML='<div style="text-align:center;color:var(--tdi);font-size:11.5px;padding:30px 0;">No students added yet.</div>'; pill.textContent='0 students'; document.getElementById('ea-present-count').textContent='0'; document.getElementById('ea-absent-count').textContent='0'; sub.disabled=true; sub.style.opacity='.5'; sub.style.cursor='not-allowed'; return; }
  var present=0,absent=0,html='';
  eaStudentList.forEach(function(s,i){ if(s.status==='present')present++;else absent++; html+='<div class="ea-row"><div style="font-size:11px;color:var(--tdi);width:18px;font-weight:700;">'+(i+1)+'</div><div class="ea-info"><div class="ea-name">'+escapeHtml(s.name)+'</div><div class="ea-meta">'+escapeHtml(s.regNo)+' · '+escapeHtml(s.deptName)+' · Year '+escapeHtml(s.year)+'</div></div><button class="ea-status-btn '+(s.status==='present'?'present':'absent')+'" onclick="toggleEaStatus('+i+')">'+(s.status==='present'?'<re-icon icon="check"></re-icon> Present':'<re-icon icon="x"></re-icon> Absent')+'</button><button class="ea-rm" onclick="removeEaStudent('+i+')"><re-icon icon="x"></re-icon></button></div>'; });
  cont.innerHTML=html; pill.textContent=eaStudentList.length+' student'+(eaStudentList.length>1?'s':'');
  document.getElementById('ea-present-count').textContent=present; document.getElementById('ea-absent-count').textContent=absent;
  sub.disabled=false; sub.style.opacity='1'; sub.style.cursor='pointer';
}
function toggleEaStatus(i){ eaStudentList[i].status=eaStudentList[i].status==='present'?'absent':'present'; renderStudentList(); }
function removeEaStudent(i){ eaStudentList.splice(i,1); renderStudentList(); }
function clearExamList(){ eaStudentList=[]; renderStudentList(); }
function submitExamAttendance(){
  var examId=document.getElementById('ea-exam-sel').value, date=document.getElementById('ea-date-sel').value, hallNo=document.getElementById('ea-hall-inp').value.trim();
  if(!examId){showToast('Select an exam','warn');return;} if(!date){showToast('Select a date','warn');return;} if(!hallNo){showToast('Enter your hall number','warn');return;} if(!eaStudentList.length){showToast('Add at least one student','warn');return;}

  var btn = event && event.target ? event.target : document.querySelector('[onclick*="submitExamAttendance"]');
  withBtn(btn, {
    busy: 'Submitting…',
    done: 'Submitted'
  }, function() {
    return apiCall('POST','/exam-attendance',{examTrackId:examId,date,hallNo,records:eaStudentList.map(function(s){return{studentTrackId:s.trackId,regNo:s.regNo,name:s.name,deptName:s.deptName,year:s.year,status:s.status};})})
      .then(function(r){
        clearExamList();
        document.getElementById('ea-hall-inp').value='';
        loadHallSummary();
        return r;
      });
  }).catch(function(err){
    dbToast('Something went wrong while submitting the exam attendance. Please try again in a moment.', 'error');
  });
}
function loadHallSummary(){
  var examId=document.getElementById('ea-exam-sel').value, date=document.getElementById('ea-date-sel').value||todayStr();
  if(!examId) return;
  setManageSkeleton('hall-summary-tbody', skelTableRowsHtml(8, 3));
  apiCall('GET','/exam-attendance/halls-today?examTrackId='+examId+'&date='+date).then(function(halls){ renderHallSummary(Array.isArray(halls)?halls:[]); }).catch(function(){ clearManageBusy('hall-summary-tbody'); });
}
function renderHallSummary(halls){
  var tbody=document.getElementById('hall-summary-tbody');
  clearManageBusy('hall-summary-tbody');
  if(!halls.length){tbody.innerHTML='<tr><td colspan="8" style="text-align:center;color:var(--tdi);padding:16px;font-size:12px;">No submissions yet.</td></tr>';return;}
  var html='';
  halls.forEach(function(h){ var t=h.markedAt?new Date(h.markedAt).toLocaleTimeString('en-IN',{hour:'2-digit',minute:'2-digit'}):'—'; html+='<tr><td class="b">'+escapeHtml(h.hallNo)+'</td><td class="b">'+escapeHtml(h.teacherName)+'</td><td>'+escapeHtml(h.examTitle||'—')+'</td><td>'+escapeHtml(fmtDate(h.date))+'</td><td><strong style="color:var(--gK);">'+escapeHtml(h.totalPresent)+'</strong></td><td><strong style="color:#dc2626;">'+escapeHtml(h.totalAbsent)+'</strong></td><td>'+escapeHtml(t)+'</td><td><button type="button" class="btn-out btn-xs" onclick="viewHallAtt(\''+escapeHtml(h._id)+'\')"><re-icon icon="eye"></re-icon></button></td></tr>'; });
  tbody.innerHTML=html;
}
function viewHallAtt(id){
  apiCall('GET','/exam-attendance/'+id).then(function(r){ if(!r){showToast('Failed','warn');return;} document.getElementById('vam-title').textContent='Hall '+r.hallNo; document.getElementById('vam-sub').textContent=r.examTitle+' — '+fmtDate(r.date); document.getElementById('vam-meta').innerHTML='<span><re-icon icon="teacher"></re-icon> <strong>'+escapeHtml(r.teacherName)+'</strong></span><span><re-icon icon="building2"></re-icon> '+escapeHtml(r.hallNo)+'</span><span><re-icon icon="calendar"></re-icon> '+escapeHtml(fmtDate(r.date))+'</span>'; var tb=document.getElementById('vam-tbody'); tb.innerHTML=(r.records||[]).map(function(rec,i){ return '<tr><td class="b">'+(i+1)+'</td><td class="b">'+escapeHtml(rec.regNo)+'</td><td>'+escapeHtml(rec.name)+'</td><td>'+escapeHtml(rec.deptName)+'</td><td>'+escapeHtml(rec.year)+'</td><td>'+(rec.status==='present'?'<span class="bge bgg">Present</span>':'<span class="bge bgr">Absent</span>')+'</td></tr>'; }).join(''); document.getElementById('vam-present-total').innerHTML = '<re-icon icon="check"></re-icon> Present: '+escapeHtml(r.totalPresent); document.getElementById('vam-absent-total').innerHTML = '<re-icon icon="x"></re-icon> Absent: '+escapeHtml(r.totalAbsent); openModal('view-att-bg'); }).catch(function(){showToast('Server error','warn');});
}
function quickViewAtt(examId,title){ examSubTab('attendance'); setTimeout(function(){ document.getElementById('ea-exam-sel').value=examId; onExamSelChange(); },100); }

// Manage Portal Admins controls were relocated to Executive Access (admin.html).

// YEARS MANAGEMENT
var yearsData = [];
var _ymCurrent = false;

// Year / Semester helpers
var ROMAN_ORDER = ['I', 'II', 'III', 'IV', 'V', 'VI', 'VII', 'VIII'];
var YEAR_SEM_MAP = { I: ['I', 'II'], II: ['III', 'IV'], III: ['V', 'VI'], IV: ['VII', 'VIII'] };
var SEM_TO_YEAR = {};
Object.keys(YEAR_SEM_MAP).forEach(function(yr) { YEAR_SEM_MAP[yr].forEach(function(s) { SEM_TO_YEAR[s] = yr; }); });
var YEAR_LEVEL_OFFSET = { I: 0, II: 1, III: 2, IV: 3 };
var YEAR_LEVEL_DEFAULT_SEM = { I: 'I', II: 'III', III: 'V', IV: 'VII' };

function setText(id, val) { var el = document.getElementById(id); if (el) el.textContent = val; }

function nextSemester(sem) {
  var idx = ROMAN_ORDER.indexOf(sem);
  if (idx === -1 || idx === ROMAN_ORDER.length - 1) return null;
  return ROMAN_ORDER[idx + 1];
}

function suggestNextAcademicYear() {
  var maxStart = 0;
  yearsData.forEach(function(y) {
    var m = (y.academicYear || '').match(/^(\d{4})-(\d{4})$/);
    if (m) { var s = parseInt(m[1], 10); if (s > maxStart) maxStart = s; }
  });
  var base = maxStart || new Date().getFullYear();
  var nextStart = maxStart ? maxStart + 1 : base;
  return nextStart + '-' + (nextStart + 1);
}

function computeBatchForLevel(acadYearStr, level) {
  var m = (acadYearStr || '').match(/^(\d{4})-(\d{4})$/);
  if (!m) return null;
  var acadStart = parseInt(m[1], 10);
  var offset = YEAR_LEVEL_OFFSET[level] || 0;
  var batchStart = acadStart - offset;
  var batchEnd = batchStart + 4;
  return {
    batch: batchStart + '-' + batchEnd,
    trackId: 'TR-BATCH-' + String(batchStart).slice(-2) + String(batchEnd).slice(-2),
    year: level,
    sem: YEAR_LEVEL_DEFAULT_SEM[level]
  };
}

function populateSemOptions(selectEl, yearLevel, presetSem) {
  var opts = YEAR_SEM_MAP[yearLevel] || ROMAN_ORDER;
  var html = '';
  if (!yearLevel) html += '<option value="">— Select Year first —</option>';
  opts.forEach(function(s) {
    html += '<option value="' + s + '"' + (presetSem === s ? ' selected' : '') + '>Semester ' + s + '</option>';
  });
  if (presetSem && opts.indexOf(presetSem) === -1) {
    html += '<option value="' + presetSem + '" selected>Semester ' + presetSem + '</option>';
  }
  selectEl.innerHTML = html;
  if (!presetSem && yearLevel) selectEl.value = opts[0];
}

// Regulations Data (Change 2)
var regulationsData = [];

function loadRegulations() {
  setManageSkeleton('regulations-tbody', skelTableRowsHtml(6, 3));
  apiCall('GET', '/year/regulations').then(function(data) {
    regulationsData = Array.isArray(data) ? data : [];
    renderRegulationsTable();
  }).catch(function(err) {
    console.error('Error loading regulations:', err);
    clearManageBusy('regulations-tbody');
    var tbody = document.getElementById('regulations-tbody');
    if (tbody) tbody.innerHTML = '<tr><td colspan="6" style="text-align:center;color:#dc2626;padding:18px;">Failed to load regulations.</td></tr>';
    dbToast('Unable to load the regulations right now. Wait a few seconds and try again.', 'error');
  });
}

function renderRegulationsTable() {
  var tbody = document.getElementById('regulations-tbody');
  if (!tbody) return;
  clearManageBusy('regulations-tbody');
  if (!regulationsData.length) {
    tbody.innerHTML = '<tr><td colspan="6" style="text-align:center;color:var(--tdi);padding:18px;">No curriculum regulations configured. Click <strong>+ Add regulation</strong>.</td></tr>';
    return;
  }
  var html = '';
  regulationsData.forEach(function(r) {
    var code = r.code || '';
    var minAttVal = (r.minAttendance !== undefined && r.minAttendance !== null) ? r.minAttendance : 75;
    html += '<tr>';
    html += '<td>' + escapeHtml(code || '—') + '</td>';
    html += '<td><strong>' + escapeHtml(r.name || ('Regulation ' + code)) + '</strong></td>';
    html += '<td>' + escapeHtml(r.year || code || '—') + '</td>';
    html += '<td>' + minAttVal + '%</td>';
    html += '<td>' + (r.isDefault
      ? '<span class="yr-cur-badge">Default</span>'
      : '<button type="button" class="yr-pill-out yr-pill-sm" onclick="makeDefaultRegulation(\'' + escapeHtml(code) + '\')">Make default</button>') + '</td>';
    html += '<td style="text-align:right;white-space:nowrap;">';
    html += '<div class="yr-tbl-actions">';
    html += '<button type="button" class="yr-icon-btn" title="Edit regulation" aria-label="Edit regulation" onclick="openRegulationModal(\'' + escapeHtml(code) + '\')"><re-icon icon="edit" size="15"></re-icon></button>';
    html += '<button type="button" class="yr-icon-btn danger" title="Delete regulation" aria-label="Delete regulation" onclick="deleteRegulation(\'' + escapeHtml(code) + '\')"><re-icon icon="trash2" size="15"></re-icon></button>';
    html += '</div>';
    html += '</td>';
    html += '</tr>';
  });
  tbody.innerHTML = html;
}

function stepRegMinAtt(delta) {
  var inp = document.getElementById('reg-minatt-inp');
  var disp = document.getElementById('reg-minatt-display');
  var cur = parseInt(inp && inp.value, 10);
  if (isNaN(cur)) cur = 75;
  var next = Math.max(0, Math.min(100, cur + delta));
  if (inp) inp.value = next;
  if (disp) disp.textContent = next + ' %';
}

function openRegulationModal(editCode) {
  var existing = editCode ? regulationsData.find(function(r) { return String(r.code) === String(editCode); }) : null;
  var titleEl = document.getElementById('reg-m-title');
  var subEl = document.getElementById('reg-m-sub');
  if (titleEl) titleEl.textContent = existing ? 'Edit curriculum regulation' : 'Add curriculum regulation';
  if (subEl) subEl.textContent = 'Define the regulation year for subjects and batches';
  document.getElementById('reg-code-inp').value = existing ? (existing.code || '') : '';
  document.getElementById('reg-name-inp').value = existing ? (existing.name || '') : '';
  var minAtt = existing && existing.minAttendance !== undefined && existing.minAttendance !== null ? existing.minAttendance : 75;
  var minAttInp = document.getElementById('reg-minatt-inp');
  var minAttDisp = document.getElementById('reg-minatt-display');
  if (minAttInp) minAttInp.value = minAtt;
  if (minAttDisp) minAttDisp.textContent = minAtt + ' %';
  document.getElementById('reg-default-chk').checked = Boolean(existing && existing.isDefault);
  openModal('reg-modal-bg');
}

function makeDefaultRegulation(code) {
  var existing = regulationsData.find(function(r) { return String(r.code) === String(code); });
  if (!existing) return;
  var btn = (typeof event !== 'undefined' && event && event.target) ? event.target.closest('button') : document.querySelector('[onclick*="makeDefaultRegulation(\'' + code + '\')"]');
  withBtn(btn, { busy: 'Updating…', done: 'Updated' }, function() {
    return apiCall('POST', '/year/regulations', {
      code: existing.code,
      name: existing.name || ('Regulation ' + existing.code),
      year: existing.year || existing.code,
      isDefault: true,
      minAttendance: (existing.minAttendance !== undefined && existing.minAttendance !== null) ? existing.minAttendance : 75
    }).then(function(r) {
      loadRegulations();
      return r;
    });
  }).catch(function(err) {
    dbToast('Updating the regulation didn’t work. Please try again.', 'error');
  });
}

function saveRegulation() {
  var code = document.getElementById('reg-code-inp').value.trim();
  var name = document.getElementById('reg-name-inp').value.trim();
  var minAtt = parseInt(document.getElementById('reg-minatt-inp')?.value, 10);
  if (isNaN(minAtt)) minAtt = 75;
  var isDefault = document.getElementById('reg-default-chk').checked;

  if (!code) { showToast('Regulation code / year is required', 'warn'); return; }
  if (!name) name = 'Regulation ' + code;

  var btn = event && event.target ? event.target : document.querySelector('[onclick*="saveRegulation"]');
  withBtn(btn, {
    busy: 'Saving Regulation…',
    done: 'Saved Regulation'
  }, function() {
    return apiCall('POST', '/year/regulations', { code: code, name: name, year: code, isDefault: isDefault, minAttendance: minAtt })
      .then(function(res) {
        closeModal('reg-modal-bg');
        loadRegulations();
        return res;
      });
  }).catch(function(err) {
    dbToast('Unable to save the regulation right now. Please try again.', 'error');
  });
}

async function deleteRegulation(code) {
  const ok = await showConfirm('Are you sure you want to delete Regulation ' + code + '?', 'Delete regulation', null, null, { danger: true, confirmText: 'Delete regulation' });
  if (!ok) return;

  var btn = event && event.target ? event.target : document.querySelector('[onclick*="deleteRegulation"]');
  withBtn(btn, {
    busy: 'Deleting Regulation…',
    done: 'Deleted Regulation'
  }, function() {
    return apiCall('DELETE', '/year/regulations/' + encodeURIComponent(code))
      .then(function() {
        loadRegulations();
        return {};
      });
  }).catch(function(err) {
    dbToast('We couldn’t delete the regulation just now. Please try again in a moment.', 'error');
  });
}

// Load / Render
function loadYears() {
  setManageSkeleton('current-year-display', skelCurrentYearHtml());
  setManageSkeleton('years-tbody', skelTableRowsHtml(6, 4));
  loadRegulations();
  apiCall('GET', '/year').then(function(data) {
    yearsData = Array.isArray(data) ? data : [];
    populateExamFilterAcYears();
    renderCurrentYear();
    renderYearsTable();
  }).catch(function(err) {
    console.error('Error loading academic years:', err);
    clearManageBusy('current-year-display');
    clearManageBusy('years-tbody');
    var cont = document.getElementById('current-year-display');
    if (cont) cont.innerHTML = '<div style="text-align:center;color:#dc2626;padding:20px;font-size:12px;">Failed to load academic years.</div>';
    var tbody = document.getElementById('years-tbody');
    if (tbody) tbody.innerHTML = '<tr><td colspan="6" style="text-align:center;color:#dc2626;padding:24px;">Failed to load academic years.</td></tr>';
  });
}

function renderCurrentYear() {
  var cont = document.getElementById('current-year-display');
  if (!cont) return;
  clearManageBusy('current-year-display');
  var currentYear = yearsData.find(function(y) { return y.isCurrent; });
  if (!currentYear) {
    cont.innerHTML = '<div style="text-align:center;color:var(--tdi);padding:24px 16px;font-size:13px;">No active academic year set. Click <strong style="color:var(--gD);cursor:pointer;" onclick="openYearModal(null)">+ Add academic year</strong> to configure one.</div>';
    return;
  }

  var displayYear = String(currentYear.academicYear || '—').replace(/-/g, ' – ');
  var html = '<div class="yr-cur-hero">';
  html += '<span class="yr-cur-year-num">' + escapeHtml(displayYear) + '</span>';
  html += '<span class="yr-cur-badge">Current</span>';
  html += '</div>';
  html += '<div class="yr-cur-grid">';
  (currentYear.batches || []).forEach(function(b) {
    var idx = ROMAN_ORDER.indexOf(b.currentSem);
    var semNum = idx >= 0 ? (idx + 1) : 1;
    var batchDisplay = String(b.batch || '').replace(/-/g, ' – ');
    html += '<div class="yr-batch-card">';
    html += '<div class="yr-batch-top">';
    html += '<div class="yr-batch-top-left"><span class="yr-level-pill">Year ' + escapeHtml(b.currentYear) + '</span><span class="yr-batch-range">' + escapeHtml(batchDisplay) + '</span></div>';
    html += '<button type="button" class="yr-icon-btn" title="Edit batch" aria-label="Edit batch ' + escapeHtml(b.batch) + '" onclick="openBatchModal(\'' + currentYear._id + '\',\'' + escapeHtml(b.batchTrackId) + '\',\'' + escapeHtml(b.batch) + '\',\'' + escapeHtml(b.currentYear) + '\',\'' + escapeHtml(b.currentSem) + '\')"><re-icon icon="edit" size="14"></re-icon></button>';
    html += '</div>';
    html += '<div class="yr-batch-sem">Semester <strong>' + semNum + '</strong> of 8</div>';
    html += '<div class="yr-seg-track" aria-hidden="true">';
    for (var i = 0; i < 8; i++) {
      html += '<span class="yr-seg' + (i < semNum ? ' done' : '') + '"></span>';
    }
    html += '</div>';
    html += '</div>';
  });
  html += '</div>';
  cont.innerHTML = html;
}

function renderYearsTable() {
  var tbody = document.getElementById('years-tbody');
  if (!tbody) return;
  clearManageBusy('years-tbody');
  if (!yearsData.length) {
    tbody.innerHTML = '<tr><td colspan="6" style="text-align:center;color:var(--tdi);padding:24px;">No academic years configured. Click <strong>+ Add academic year</strong>.</td></tr>';
    return;
  }

  var sorted = yearsData.slice().sort(function(a, b) {
    var ac = a.isCurrent ? 1 : 0, bc = b.isCurrent ? 1 : 0;
    if (ac !== bc) return bc - ac;
    return (b.academicYear || '').localeCompare(a.academicYear || '');
  });

  var html = '';
  sorted.forEach(function(y) {
    var batchCount = (y.batches || []).length;
    var batchText = batchCount + (batchCount === 1 ? ' batch' : ' batches');
    var currentBadge = y.isCurrent ? '<span class="yr-cur-badge">Current</span>' : '<span style="color:var(--tmu);">—</span>';
    var createdAt = y.createdAt ? fmtDate(y.createdAt.split('T')[0]) : '—';
    var acadDisplay = String(y.academicYear || '—').replace(/-/g, ' – ');
    html += '<tr class="' + (y.isCurrent ? 'yr-row-current' : '') + '"><td><strong>' + escapeHtml(acadDisplay) + '</strong></td><td>' + escapeHtml(batchText) + '</td><td>' + currentBadge + '</td><td>' + escapeHtml(y.createdBy || '—') + '</td><td>' + createdAt + '</td>';
    html += '<td style="text-align:right;white-space:nowrap;">';
    if (isManageReadOnly()) {
      html += '—';
    } else {
      html += '<div class="yr-tbl-actions">';
      html += '<button type="button" class="yr-icon-btn" title="Edit academic year" aria-label="Edit academic year" onclick="openYearModal(\'' + y._id + '\')"><re-icon icon="edit" size="15"></re-icon></button>';
      if (!y.isCurrent) {
        html += '<button type="button" class="yr-icon-btn" title="Set as current academic year" aria-label="Set as current academic year" onclick="setYearAsCurrent(\'' + y._id + '\')"><re-icon icon="star" size="15"></re-icon></button>';
      } else {
        html += '<button type="button" class="yr-icon-btn" title="Current academic year" aria-label="Current academic year" disabled style="opacity:.45;cursor:default;"><re-icon icon="star" size="15"></re-icon></button>';
      }
      html += '<button type="button" class="yr-icon-btn danger" title="Delete academic year" aria-label="Delete academic year" onclick="deleteYearById(\'' + y._id + '\')"><re-icon icon="trash2" size="15"></re-icon></button>';
      html += '</div>';
    }
    html += '</td></tr>';
  });
  tbody.innerHTML = html;
}

// Add / Edit Academic Year modal
function openYearModal(yearId) {
  document.getElementById('ym-title').textContent = yearId ? 'Edit academic year' : 'Add academic year';
  document.getElementById('ym-sub').textContent = yearId ? 'Update year and batch configurations' : 'Create a new academic year with its batches';
  document.getElementById('ym-id').value = yearId || '';
  document.getElementById('ym-delete-btn').style.display = yearId ? '' : 'none';
  document.getElementById('ym-acad-year').value = '';
  _ymCurrent = false;
  updateYmToggle(false);

  // Clear batch rows
  document.getElementById('ym-batch-rows').innerHTML = '';

  // Clear semester rows
  var semContainer = document.getElementById('ym-semester-rows');
  if (semContainer) semContainer.innerHTML = '';

  var autofillBar = document.getElementById('ym-autofill-bar');
  var currentYearRecord = yearsData.find(function(y) { return y.isCurrent; });

  if (yearId) {
    autofillBar.style.display = 'none';
    var year = yearsData.find(function(y) { return y._id === yearId; });
    if (year) {
      document.getElementById('ym-acad-year').value = year.academicYear || '';
      _ymCurrent = year.isCurrent || false;
      updateYmToggle(_ymCurrent);

      // Add batch rows for each batch
      year.batches.forEach(function(b) {
        addBatchRow(b.batchTrackId, b.batch, b.currentYear, b.currentSem, b.regulation);
      });

      // Add semester date rows if they exist
      if (year.semesterDates && year.semesterDates.length > 0) {
        year.semesterDates.forEach(function(sd) {
          addSemesterDateRow(sd.year, sd.semester, sd.startDate ? sd.startDate.split('T')[0] : '', sd.endDate ? sd.endDate.split('T')[0] : '');
        });
      }
    }
  } else {
    // New year — auto-suggest the next academic year string
    document.getElementById('ym-acad-year').value = suggestNextAcademicYear();
    autofillBar.style.display = currentYearRecord ? 'flex' : 'none';
    // Add one empty batch row for new year
    addBatchRow();
  }

  validateYearForm();
  openModal('year-modal-bg');
}

// Semester Dates Functions
function addSemesterDateRow(year, semester, startDate, endDate) {
  var container = document.getElementById('ym-semester-rows');
  if (!container) return;

  var rowId = 'sem-row-' + Date.now() + Math.floor(Math.random() * 1000);

  var html = '<div class="ym-sem-row" id="' + rowId + '">';
  html += '<div class="ym-sem-grid">';
  html += '<div class="fg"><label class="ym-mini-lbl">Semester</label>';
  html += '<select class="yr-input sem-year" data-id="' + rowId + '" onchange="onSemYearChange(\'' + rowId + '\')">';
  html += '<option value="">— Year —</option>';
  ['I', 'II', 'III', 'IV'].forEach(function(y) {
    html += '<option value="' + y + '"' + (y === year ? ' selected' : '') + '>Year ' + y + '</option>';
  });
  html += '</select></div>';

  html += '<div class="fg"><label class="ym-mini-lbl">Sem #</label>';
  html += '<select class="yr-input sem-semester" data-id="' + rowId + '"></select></div>';

  html += '<div class="fg"><label class="ym-mini-lbl">Starts</label>';
  html += '<input type="date" class="yr-input sem-start" data-id="' + rowId + '" value="' + (startDate || '') + '"></div>';

  html += '<div class="fg"><label class="ym-mini-lbl">Ends</label>';
  html += '<input type="date" class="yr-input sem-end" data-id="' + rowId + '" value="' + (endDate || '') + '"></div>';

  html += '<button type="button" class="yr-icon-btn danger" style="margin-bottom:6px;" onclick="removeSemesterDateRow(\'' + rowId + '\')" title="Remove semester" aria-label="Remove semester"><re-icon icon="trash2" size="15"></re-icon></button>';
  html += '</div></div>';

  container.insertAdjacentHTML('beforeend', html);

  if (year) {
    populateSemesterOptions(rowId, year, semester);
  }

  updateSemesterCount();
}

function onSemYearChange(rowId) {
  var yearSelect = document.querySelector('.sem-year[data-id="' + rowId + '"]');
  var year = yearSelect.value;
  populateSemesterOptions(rowId, year, '');
}

function populateSemesterOptions(rowId, year, selectedSem) {
  var semSelect = document.querySelector('.sem-semester[data-id="' + rowId + '"]');
  if (!semSelect) return;

  if (!year) {
    semSelect.innerHTML = '<option value="">— Select Year first —</option>';
    return;
  }

  var YEAR_SEM_MAP = { I: ['I', 'II'], II: ['III', 'IV'], III: ['V', 'VI'], IV: ['VII', 'VIII'] };
  var semesters = YEAR_SEM_MAP[year] || [];
  var html = '<option value="">— Select —</option>';
  semesters.forEach(function(s) {
    html += '<option value="' + s + '"' + (s === selectedSem ? ' selected' : '') + '>Sem ' + s + '</option>';
  });
  semSelect.innerHTML = html;
}

function removeSemesterDateRow(rowId) {
  var row = document.getElementById(rowId);
  if (row) {
    row.remove();
    updateSemesterCount();
  }
}

function updateSemesterCount() {
  var container = document.getElementById('ym-semester-rows');
  if (!container) return;
  var count = container.querySelectorAll('.ym-sem-row').length;
  var countEl = document.getElementById('ym-sem-count');
  if (countEl) countEl.textContent = count + (count === 1 ? ' semester' : ' semesters');
}

function collectSemesterDates() {
  var container = document.getElementById('ym-semester-rows');
  if (!container) return [];

  var rows = container.querySelectorAll('.ym-sem-row');
  var semesterDates = [];

  rows.forEach(function(row) {
    var id = row.id;
    var year = row.querySelector('.sem-year[data-id="' + id + '"]')?.value;
    var semester = row.querySelector('.sem-semester[data-id="' + id + '"]')?.value;
    var startDate = row.querySelector('.sem-start[data-id="' + id + '"]')?.value;
    var endDate = row.querySelector('.sem-end[data-id="' + id + '"]')?.value;

    if (year && semester) {
      semesterDates.push({
        year: year,
        semester: semester,
        startDate: startDate || null,
        endDate: endDate || null
      });
    }
  });

  return semesterDates;
}

function autoFillFromCurrentYear() {
  var currentYearRecord = yearsData.find(function(y) { return y.isCurrent; });
  if (!currentYearRecord) { showToast('No current academic year to copy from', 'warn'); return; }

  var acadYear = document.getElementById('ym-acad-year').value.trim();
  if (!/^\d{4}-\d{4}$/.test(acadYear)) {
    showToast('Enter a valid Academic Year first (YYYY-YYYY)', 'warn');
    return;
  }

  document.getElementById('ym-batch-rows').innerHTML = '';

  var carried = 0, graduated = 0;
  currentYearRecord.batches.forEach(function(b) {
    var nextSem = nextSemester(b.currentSem);
    if (!nextSem) { graduated++; return; }
    var nextYearLevel = SEM_TO_YEAR[nextSem] || b.currentYear;
    addBatchRow(b.batchTrackId, b.batch, nextYearLevel, nextSem);
    carried++;
  });

  // Add a fresh Year I intake batch for the new academic year, if not already present
  var freshman = computeBatchForLevel(acadYear, 'I');
  if (freshman) {
    var existingIds = [];
    document.querySelectorAll('.batch-trackid').forEach(function(el) { existingIds.push(el.value); });
    if (existingIds.indexOf(freshman.trackId) === -1) {
      addBatchRow(freshman.trackId, freshman.batch, freshman.year, freshman.sem);
    }
  }

  validateYearForm();
  var msg = 'Auto-filled ' + carried + ' batch' + (carried === 1 ? '' : 'es') + ', advanced one semester, plus a new Year I intake.';
  if (graduated) msg += ' ' + graduated + ' batch' + (graduated === 1 ? '' : 'es') + ' graduated out.';
  showToast(msg, 'success');
}

function quickAddBatch(level) {
  var acadYear = document.getElementById('ym-acad-year').value.trim();
  if (!/^\d{4}-\d{4}$/.test(acadYear)) {
    showToast('Enter a valid Academic Year first (YYYY-YYYY)', 'warn');
    return;
  }
  var info = computeBatchForLevel(acadYear, level);
  if (!info) return;
  addBatchRow(info.trackId, info.batch, info.year, info.sem);
  showToast('Added Year ' + level + ' batch (' + info.batch + ')', 'success');
}

function addBatchRow(trackId, batch, year, sem, regulation) {
  var container = document.getElementById('ym-batch-rows');
  var rowId = 'batch-row-' + Date.now() + Math.floor(Math.random() * 1000);

  var html = '<div class="batch-row" id="' + rowId + '">';
  html += '<div class="ym-batch-grid">';
  html += '<div class="fg"><label class="ym-mini-lbl">Batch</label>';
  html += '<input type="text" class="yr-input batch-name" placeholder="2026-2030" value="' + (batch || '') + '" oninput="validateYearForm();autoBatchTrackId(this)"></div>';

  html += '<div class="fg"><label class="ym-mini-lbl">Track ID</label>';
  html += '<input type="text" class="yr-input batch-trackid" placeholder="TR-BATCH-2630" value="' + (trackId || '') + '" oninput="validateYearForm()"></div>';

  html += '<div class="fg"><label class="ym-mini-lbl">Year</label>';
  html += '<select class="yr-input batch-year" onchange="onBatchYearChange(this)">';
  html += '<option value="">—</option>';
  ['I', 'II', 'III', 'IV'].forEach(function(y) {
    html += '<option value="' + y + '"' + (y === year ? ' selected' : '') + '>Year ' + y + '</option>';
  });
  html += '</select></div>';

  html += '<div class="fg"><label class="ym-mini-lbl">Sem</label>';
  html += '<select class="yr-input batch-sem"></select></div>';

  html += '<button type="button" class="yr-icon-btn danger" style="margin-bottom:6px;" onclick="removeBatchRow(\'' + rowId + '\')" title="Remove batch" aria-label="Remove batch"><re-icon icon="trash2" size="15"></re-icon></button>';
  html += '</div></div>';

  container.insertAdjacentHTML('beforeend', html);

  var row = document.getElementById(rowId);
  populateSemOptions(row.querySelector('.batch-sem'), year, sem);
  row.querySelector('.batch-sem').setAttribute('onchange', 'validateYearForm()');
  validateYearForm();
}

function onBatchYearChange(selectEl) {
  var row = selectEl.closest('.batch-row');
  populateSemOptions(row.querySelector('.batch-sem'), selectEl.value, null);
  updateBatchPreview(row);
  validateYearForm();
}

function updateBatchPreview(rowOrEl) {
  var row = (rowOrEl.classList && rowOrEl.classList.contains('batch-row')) ? rowOrEl : rowOrEl.closest('.batch-row');
  if (!row) return;
  var prev = row.querySelector('.batch-preview');
  if (!prev) return;
  var year = row.querySelector('.batch-year').value;
  var sem = row.querySelector('.batch-sem').value;
  var batch = row.querySelector('.batch-name').value.trim();
  prev.textContent = (year && sem) ? (batch ? batch + ' — ' : '') + 'Year ' + year + ' • Sem ' + sem : 'Incomplete';
}

function removeBatchRow(rowId) {
  var row = document.getElementById(rowId);
  if (row) {
    row.remove();
    validateYearForm();
  }
}

function autoBatchTrackId(input) {
  var batchValue = input.value.trim();
  if (batchValue.match(/^\d{4}-\d{4}$/)) {
    var parts = batchValue.split('-');
    var trackId = 'TR-BATCH-' + parts[0].slice(-2) + parts[1].slice(-2);
    var row = input.closest('.batch-row');
    if (row) {
      var trackIdInput = row.querySelector('.batch-trackid');
      if (trackIdInput && !trackIdInput.value) {
        trackIdInput.value = trackId;
      }
    }
  }
}

function validateYearInput() {
  validateYearForm();
}

function validateYearForm() {
  var acadYear = document.getElementById('ym-acad-year').value.trim();
  var saveBtn = document.getElementById('ym-save-btn');
  var checkEl = document.getElementById('ym-acad-check');
  var countEl = document.getElementById('ym-batch-count');

  var validFormat = !!acadYear && /^\d{4}-\d{4}$/.test(acadYear);
  if (validFormat) {
    var parts = acadYear.split('-');
    if (parseInt(parts[1], 10) !== parseInt(parts[0], 10) + 1) validFormat = false;
  }

  checkEl.className = 'field-check';
  if (!acadYear) {
    checkEl.innerHTML = '<span style="color:var(--tdi);font-weight:500;">Format: YYYY-YYYY (e.g., 2026-2027)</span>';
  } else if (!validFormat) {
    checkEl.classList.add('bad');
    checkEl.innerHTML = '<re-icon icon="alert-triangle"></re-icon> Use format YYYY-YYYY with consecutive years';
  } else {
    checkEl.classList.add('ok');
    checkEl.innerHTML = '<re-icon icon="check"></re-icon> Format looks right (YYYY-YYYY)';
  }

  var batchRows = document.querySelectorAll('#ym-batch-rows .batch-row');
  if (countEl) countEl.textContent = batchRows.length + (batchRows.length === 1 ? ' batch' : ' batches');

  if (!validFormat || batchRows.length === 0) {
    saveBtn.disabled = true;
    saveBtn.style.opacity = '.5';
    saveBtn.style.cursor = 'not-allowed';
    return;
  }

  var allValid = true;
  var trackIds = [];
  batchRows.forEach(function(row) {
    var trackId = row.querySelector('.batch-trackid').value.trim();
    var batch = row.querySelector('.batch-name').value.trim();
    var year = row.querySelector('.batch-year').value;
    var sem = row.querySelector('.batch-sem').value;

    if (!trackId || !batch || !year || !sem) allValid = false;
    if (trackId) trackIds.push(trackId.toLowerCase());
  });

  var uniqueIds = trackIds.filter(function(id, i) { return trackIds.indexOf(id) === i; });
  if (uniqueIds.length !== trackIds.length) {
    allValid = false;
    if (countEl) countEl.textContent += ' — duplicate Track ID';
  }

  if (allValid) {
    saveBtn.disabled = false;
    saveBtn.style.opacity = '1';
    saveBtn.style.cursor = 'pointer';
  } else {
    saveBtn.disabled = true;
    saveBtn.style.opacity = '.5';
    saveBtn.style.cursor = 'not-allowed';
  }
}

function toggleYmCurrent() {
  _ymCurrent = !_ymCurrent;
  updateYmToggle(_ymCurrent);
}

function updateYmToggle(val) {
  var t = document.getElementById('ym-current-toggle');
  t.classList.toggle('on', val);
  document.getElementById('ym-current-label').textContent = val ? 'Yes' : 'No';
  document.getElementById('ym-current-card').classList.toggle('on', val);

  var warn = document.getElementById('ym-current-warn');
  var existingCurrent = yearsData.find(function(y) { return y.isCurrent; });
  var editingId = document.getElementById('ym-id').value;
  if (warn) {
    if (val && existingCurrent && existingCurrent._id !== editingId) {
      warn.className = 'field-check bad';
      warn.innerHTML = '<re-icon icon="alert-triangle"></re-icon> Replaces "' + escapeHtml(existingCurrent.academicYear) + '" as the active year';
    } else {
      warn.className = 'field-check';
      warn.innerHTML = '';
    }
  }
}

function saveYear() {
  var id = document.getElementById('ym-id').value;
  var acadYear = document.getElementById('ym-acad-year').value.trim();
  
  if (!acadYear) { showToast('Academic year required', 'warn'); return; }
  
  // Collect batches from dynamic rows
  var batches = [];
  var batchRows = document.querySelectorAll('.batch-row');
  
  if (batchRows.length === 0) {
    showToast('At least one batch required', 'warn');
    return;
  }
  
  var hasError = false;
  var seenTrackIds = [];
  batchRows.forEach(function(row, index) {
    var trackId = row.querySelector('.batch-trackid').value.trim();
    var batch = row.querySelector('.batch-name').value.trim();
    var year = row.querySelector('.batch-year').value;
    var sem = row.querySelector('.batch-sem').value;
    
    if (!trackId || !batch || !year || !sem) {
      showToast('Please fill all fields for batch ' + (index + 1), 'warn');
      hasError = true;
      return;
    }
    if (seenTrackIds.indexOf(trackId.toLowerCase()) !== -1) {
      showToast('Duplicate Track ID: ' + trackId, 'warn');
      hasError = true;
      return;
    }
    seenTrackIds.push(trackId.toLowerCase());
    
    var reg = row.querySelector('.batch-regulation') ? row.querySelector('.batch-regulation').value : '';

    batches.push({
      batchTrackId: trackId,
      batch: batch,
      currentYear: year,
      currentSem: sem,
      regulation: reg
    });
  });
  
  if (hasError) return;

  // Collect semester dates
  var semesterDates = collectSemesterDates();

  var btn = document.getElementById('ym-save-btn');
  withBtn(btn, {
    busy: 'Saving Year…',
    done: 'Saved Year'
  }, function() {
    var payload = {
      academicYear: acadYear,
      batches: batches,
      regulations: regulationsData,
      semesterDates: semesterDates,
      isCurrent: _ymCurrent
    };
    return apiCall(id ? 'PUT' : 'POST', id ? '/year/' + id : '/year', payload)
      .then(function(r) {
        closeModal('year-modal-bg');
        loadYears();
        return r;
      });
  }).catch(function(err) {
    dbToast('We couldn’t delete the academic year just now. Give it another try.', 'error');
  });
}

async function deleteYear() {
  const ok = await showConfirm('This also removes the batches set up for this year.', 'Delete academic year', null, null, { danger: true, confirmText: 'Delete year' });
  if (!ok) return;
  var id = document.getElementById('ym-id').value;

  var btn = document.getElementById('ym-delete-btn');
  withBtn(btn, {
    busy: 'Deleting Year…',
    done: 'Deleted Year'
  }, function() {
    return apiCall('DELETE', '/year/' + id)
      .then(function(r) {
        closeModal('year-modal-bg');
        loadYears();
        return r;
      });
  }).catch(function(err) {
    dbToast('Saving the academic year didn’t work. Wait a few seconds and try again.', 'error');
  });
}

async function deleteYearById(yearId) {
  const ok = await showConfirm('This also removes the batches set up for this year.', 'Delete academic year', null, null, { danger: true, confirmText: 'Delete year' });
  if (!ok) return;
  var btn = document.querySelector('[onclick*="deleteYearById(\'' + yearId + '\')"]');
  withBtn(btn, { busy: 'Deleting…', done: 'Deleted' }, function() {
    return apiCall('DELETE', '/year/' + yearId)
      .then(function(r) {
        loadYears();
        return r;
      });
  }).catch(function() { dbToast('We couldn’t delete the academic year just now. Give it another try.', 'error'); });
}

async function setYearAsCurrent(yearId) {
  const ok = await showConfirm('Set this as the current academic year?', 'Set current academic year', null, null, { confirmText: 'Set as current' });
  if (!ok) return;
  var btn = document.querySelector('[onclick*="setYearAsCurrent(\'' + yearId + '\')"]');
  withBtn(btn, { busy: 'Updating…', done: 'Updated' }, function() {
    return apiCall('PUT', '/year/' + yearId, { isCurrent: true })
      .then(function(r) {
        loadYears();
        return r;
      });
  }).catch(function() { dbToast('Updating the academic year didn’t work. Give it another try.', 'error'); });
}

// Edit Batch modal
function openBatchModal(yearId, batchTrackId, batch, currentYear, currentSem) {
  document.getElementById('bm-title').textContent = 'Edit Batch: ' + batch;
  document.getElementById('bm-sub').textContent = 'Update current year and semester for ' + batch;
  document.getElementById('bm-year-id').value = yearId;
  document.getElementById('bm-batch-track-id').value = batchTrackId;
  document.getElementById('bm-current-year').value = currentYear;
  populateSemOptions(document.getElementById('bm-current-sem'), currentYear, currentSem);
  updateBmPreview();
  openModal('batch-modal-bg');
}

function onBmYearChange() {
  var yr = document.getElementById('bm-current-year').value;
  populateSemOptions(document.getElementById('bm-current-sem'), yr, null);
  updateBmPreview();
}

function updateBmPreview() {
  var yr = document.getElementById('bm-current-year').value;
  var sem = document.getElementById('bm-current-sem').value;
  document.getElementById('bm-preview').textContent = 'Year ' + yr + ' • Sem ' + sem;
  var advBtn = document.getElementById('bm-advance-btn');
  if (yr === 'IV' && sem === 'VIII') {
    advBtn.disabled = true;
    advBtn.style.opacity = '.5';
    advBtn.style.cursor = 'not-allowed';
    advBtn.innerHTML = '<re-icon icon="flag"></re-icon> Final Semester';
  } else {
    advBtn.disabled = false;
    advBtn.style.opacity = '1';
    advBtn.style.cursor = 'pointer';
    advBtn.innerHTML = '<re-icon icon="arrow-right"></re-icon> Advance to Next Sem';
  }
}

function advanceBatchModalSem() {
  var sem = document.getElementById('bm-current-sem').value;
  var next = nextSemester(sem);
  if (!next) { showToast('Already at the final semester', 'warn'); return; }
  var nextYearLevel = SEM_TO_YEAR[next];
  document.getElementById('bm-current-year').value = nextYearLevel;
  populateSemOptions(document.getElementById('bm-current-sem'), nextYearLevel, next);
  updateBmPreview();
}

function saveBatch() {
  var yearId = document.getElementById('bm-year-id').value;
  var batchTrackId = document.getElementById('bm-batch-track-id').value;
  var currentYear = document.getElementById('bm-current-year').value;
  var currentSem = document.getElementById('bm-current-sem').value;
  var year = yearsData.find(function(y) { return y._id === yearId; });
  if (!year) { showToast('Year not found', 'warn'); return; }
  var updatedBatches = year.batches.map(function(b) {
    if (b.batchTrackId === batchTrackId) {
      return { batchTrackId: b.batchTrackId, batch: b.batch, currentYear: currentYear, currentSem: currentSem, regulation: b.regulation || '' };
    }
    return b;
  });

  var btn = event && event.target ? event.target : document.querySelector('[onclick*="saveBatch"]');
  withBtn(btn, {
    busy: 'Saving Batch…',
    done: 'Saved Batch'
  }, function() {
    return apiCall('PUT', '/year/' + yearId, { batches: updatedBatches })
      .then(function(r) {
        closeModal('batch-modal-bg');
        loadYears();
        return r;
      });
  }).catch(function(err) {
    dbToast('The academic year wasn’t updated. Try again, or reload the page if it keeps happening.', 'error');
  });
}

// =========================================================================
//  SUBJECTS MANAGER
// =========================================================================

var _smData = {
  regulations: [],
  departments: [],
  batches: [],
  classes: [],
  catalogSubjects: [],
  currentSet: null,
  capacity: null
};

async function loadSubjectsManager() {
  setManageSkeleton('sm-active-set-container', skelSubjectsHtml());
  try {
    await Promise.all([
      loadSmMasterData(),
      loadSmCatalogSubjects()
    ]);
    populateSmFilters();
    initSmFilterDropdowns();
    await fetchActiveSemesterSet();
  } catch (err) {
    console.error('Error loading subjects manager:', err);
    clearManageBusy('sm-active-set-container');
    dbToast('The subjects weren’t loaded. Please try again in a moment.', 'error');
  }
}

async function loadSmMasterData() {
  try {
    var tok = getToken();
    var headers = tok ? { 'Authorization': 'Bearer ' + tok } : {};

    // Regulations
    var regRes = await fetch('/api/year/regulations', { headers: headers });
    var regJson = await regRes.json();
    _smData.regulations = Array.isArray(regJson) ? regJson : (regJson?.data || [{ code: '2021' }, { code: '2025' }]);

    // Departments
    var deptRes = await fetch('/api/departments', { headers: headers });
    var deptJson = await deptRes.json();
    _smData.departments = Array.isArray(deptJson) ? deptJson : (deptJson?.data || []);

    // Batches
    var batchRes = await fetch('/api/year', { headers: headers });
    var batchJson = await batchRes.json();
    var allBatches = [];
    (Array.isArray(batchJson) ? batchJson : (batchJson?.data || [])).forEach(function(y) {
      if (Array.isArray(y.batches)) {
        y.batches.forEach(function(b) {
          var bStr = typeof b === 'string' ? b : (b.batch || b.name);
          if (bStr && allBatches.indexOf(bStr) === -1) allBatches.push(bStr);
        });
      }
    });
    if (!allBatches.length) allBatches = ['2023-2027', '2024-2028', '2025-2029', '2026-2030'];
    _smData.batches = allBatches;

    // Classes
    var clsRes = await fetch('/api/classes', { headers: headers });
    var clsJson = await clsRes.json();
    _smData.classes = Array.isArray(clsJson) ? clsJson : (clsJson?.data || []);
  } catch (e) {
    console.warn('Error loading SM master data', e);
  }
}

async function loadSmCatalogSubjects() {
  try {
    var tok = getToken();
    var headers = tok ? { 'Authorization': 'Bearer ' + tok } : {};
    var res = await fetch('/api/subjects', { headers: headers });
    var json = await res.json();
    _smData.catalogSubjects = Array.isArray(json) ? json : (json?.data || []);
  } catch (e) {
    console.warn('Error loading catalog subjects', e);
  }
}

function smFmtBatch(batch) {
  return String(batch || '').replace(/\s*[-–]\s*/, ' \u2013 ');
}

function smDeptShortLabel(dept) {
  if (!dept) return 'DEPT';
  return dept.shortCode || dept.code || dept.name || 'DEPT';
}

function smFmtAuditTime(val) {
  if (!val) return '';
  var d = new Date(val);
  if (isNaN(d.getTime())) return '';
  var date = d.toLocaleDateString('en-GB', { day: '2-digit', month: 'short', year: 'numeric' });
  var time = d.toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit', hour12: false });
  return date + ', ' + time;
}

function smFmtAuditAction(raw) {
  var key = String(raw || '').trim();
  var map = {
    created: 'Set created',
    subject_added: 'Subject added',
    subject_removed: 'Subject removed',
    submitted: 'Submitted for HOD approval',
    approved: 'Approved by HOD',
    locked: 'Set locked',
    amended: 'Unlocked for amendment',
    cloned: 'Set cloned'
  };
  return map[key.toLowerCase()] || (key ? key.replace(/_/g, ' ') : 'Updated');
}

function smConfirm(opts) {
  return new Promise(function (resolve) {
    var modal = document.getElementById('modal-sm-confirm');
    var icEl = document.getElementById('sm-confirm-ic');
    var titleEl = document.getElementById('sm-confirm-title');
    var msgEl = document.getElementById('sm-confirm-msg');
    var okBtn = document.getElementById('sm-confirm-ok');
    var cancelBtn = document.getElementById('sm-confirm-cancel');
    if (!modal || !titleEl || !msgEl || !okBtn || !cancelBtn) {
      resolve(showConfirm(opts.message || '', opts.title || 'Confirm', null, null, {
        confirmText: opts.confirmText || 'Confirm',
        danger: opts.tone === 'dark'
      }));
      return;
    }

    var settled = false;
    function finish(val) {
      if (settled) return;
      settled = true;
      modal.removeEventListener('modal:before-close', onBeforeClose);
      modal.removeEventListener('click', onBackdrop);
      okBtn.onclick = null;
      cancelBtn.onclick = null;
      closeModal('modal-sm-confirm', true);
      resolve(Boolean(val));
    }
    function onBeforeClose(e) {
      e.preventDefault();
      finish(false);
    }
    function onBackdrop(e) {
      if (e.target === modal) finish(false);
    }

    if (icEl) icEl.innerHTML = '<re-icon icon="' + escapeHtml(opts.icon || 'alert-triangle') + '" size="18"></re-icon>';
    titleEl.textContent = opts.title || 'Confirm action';
    msgEl.textContent = opts.message || '';
    okBtn.textContent = opts.confirmText || 'Confirm';
    okBtn.className = 'sm-pill-btn ' + (opts.tone === 'green' ? 'sm-pill-pri' : 'sm-pill-dark');

    okBtn.onclick = function () { finish(true); };
    cancelBtn.onclick = function () { finish(false); };
    modal.addEventListener('modal:before-close', onBeforeClose);
    modal.addEventListener('click', onBackdrop);
    openModal('modal-sm-confirm');
  });
}

function smBuildBatchOptions(batches) {
  var activeAcad = (typeof yearsData !== 'undefined' && Array.isArray(yearsData))
    ? (yearsData.find(function (y) { return y.isCurrent; }) || yearsData[0])
    : null;
  var acadStartMatch = activeAcad && activeAcad.academicYear ? String(activeAcad.academicYear).match(/(\d{4})/) : null;
  var acadStart = acadStartMatch ? parseInt(acadStartMatch[1], 10) : (new Date().getMonth() >= 5 ? new Date().getFullYear() : new Date().getFullYear() - 1);
  var ROMAN_Y = ['I', 'II', 'III', 'IV'];
  return (batches || []).map(function (b) {
    var yearLabel = '';
    if (activeAcad && Array.isArray(activeAcad.batches)) {
      var foundB = activeAcad.batches.find(function (x) { return x && (x.batch === b || x.batchTrackId === b); });
      if (foundB && foundB.currentYear) yearLabel = 'Year ' + foundB.currentYear;
    }
    if (!yearLabel) {
      var bm = String(b || '').match(/(\d{4})/);
      if (bm) {
        var off = acadStart - parseInt(bm[1], 10);
        if (off >= 0 && off < ROMAN_Y.length) yearLabel = 'Year ' + ROMAN_Y[off];
      }
    }
    return '<option value="' + escapeHtml(b) + '"' + (yearLabel ? ' data-year="' + escapeHtml(yearLabel) + '"' : '') + '>' + escapeHtml(smFmtBatch(b)) + '</option>';
  }).join('');
}

function syncSmYearSemPair(yearId, semId, preferredSem) {
  var yEl = document.getElementById(yearId);
  var sEl = document.getElementById(semId);
  if (!yEl || !sEl) return;
  var yr = yEl.value || 'I';
  var allowed = YEAR_SEM_MAP[yr] || ['I', 'II'];
  var curSem = preferredSem || sEl.value;
  var targetSem = allowed.indexOf(curSem) !== -1 ? curSem : allowed[0];
  sEl.innerHTML = allowed.map(function (s) {
    return '<option value="' + s + '"' + (s === targetSem ? ' selected' : '') + '>Sem ' + s + '</option>';
  }).join('');
  sEl.value = targetSem;
  if (typeof SearchableDropdown !== 'undefined') {
    var inst = SearchableDropdown.get(sEl);
    if (inst) inst.rebuild();
    SearchableDropdown.sync(semId);
  }
}

function populateSmFilters() {
  var regSel = document.getElementById('sm-filter-reg');
  var deptSel = document.getElementById('sm-filter-dept');
  var batchSel = document.getElementById('sm-filter-batch');

  if (regSel && (!regSel.options.length || regSel.options.length <= 1)) {
    regSel.innerHTML = _smData.regulations.map(function(r) {
      var code = r.code || r;
      var label = r.name || ('Regulation ' + code);
      return '<option value="' + escapeHtml(code) + '" data-badge="' + escapeHtml(code) + '">' + escapeHtml(label) + '</option>';
    }).join('');
  }

  if (deptSel && (!deptSel.options.length || deptSel.options.length <= 1)) {
    deptSel.innerHTML = _smData.departments.map(function(d) {
      var dCode = d.code || d.shortCode || '';
      return '<option value="' + escapeHtml(d._id) + '" data-badge="' + escapeHtml(dCode) + '">' + escapeHtml(d.name || d.code) + '</option>';
    }).join('');
  }

  if (batchSel && (!batchSel.options.length || batchSel.options.length <= 1)) {
    batchSel.innerHTML = smBuildBatchOptions(_smData.batches);
  }

  syncSmYearSemPair('sm-filter-year', 'sm-filter-sem');
  initSmFilterDropdowns();
}

function initSmFilterDropdowns() {
  if (typeof SearchableDropdown === 'undefined') return;

  var filterConfigs = [
    { id: 'sm-filter-reg', kind: 'reg', search: false, placeholder: 'Select Regulation', minWidth: '140px' },
    { id: 'sm-filter-dept', kind: 'dept', search: true, placeholder: 'Select Department', searchPlaceholder: 'Search department name, code…', minWidth: '200px' },
    { id: 'sm-filter-batch', kind: 'batch', search: true, placeholder: 'Select Batch', searchPlaceholder: 'Search batch, year…', minWidth: '140px' },
    { id: 'sm-filter-year', kind: 'year', search: false, placeholder: 'Select Year', minWidth: '110px' },
    { id: 'sm-filter-sem', kind: 'sem', search: false, placeholder: 'Select Semester', minWidth: '110px' }
  ];

  filterConfigs.forEach(function (cfg) {
    var el = document.getElementById(cfg.id);
    if (!el) return;
    var inst = SearchableDropdown.get(el);
    if (!inst) {
      SearchableDropdown.attach(el, {
        kind: cfg.kind,
        search: cfg.search,
        placeholder: cfg.placeholder,
        searchPlaceholder: cfg.searchPlaceholder,
        width: '100%',
        minWidth: cfg.minWidth
      });
    } else {
      inst.rebuild();
    }
  });
}

async function onSmFilterChange() {
  syncSmYearSemPair('sm-filter-year', 'sm-filter-sem');
  await fetchActiveSemesterSet();
}

async function fetchActiveSemesterSet() {
  var container = document.getElementById('sm-active-set-container');
  if (!container) return;

  var reg = document.getElementById('sm-filter-reg')?.value;
  var deptId = document.getElementById('sm-filter-dept')?.value;
  var batch = document.getElementById('sm-filter-batch')?.value;
  var year = document.getElementById('sm-filter-year')?.value;
  var semester = document.getElementById('sm-filter-sem')?.value;

  if (!deptId || !batch || !year || !semester) {
    clearManageBusy('sm-active-set-container');
    container.innerHTML = '<div style="text-align:center;padding:48px;background:#fff;border-radius:12px;color:var(--tmu);">Select department, batch, and semester above.</div>';
    return;
  }

  setManageSkeleton('sm-active-set-container', skelSubjectsHtml());

  try {
    var tok = getToken();
    var headers = tok ? { 'Authorization': 'Bearer ' + tok } : {};
    var url = '/api/semester-sets?deptId=' + encodeURIComponent(deptId) +
              '&batch=' + encodeURIComponent(batch) +
              '&year=' + encodeURIComponent(year) +
              '&semester=' + encodeURIComponent(semester);

    var res = await fetch(url, { headers: headers });
    var json = await res.json();
    var sets = json?.data || [];

    if (!sets.length) {
      _smData.currentSet = null;
      _smData.capacity = null;
      renderEmptySetState(deptId, batch, year, semester);
      return;
    }

    // Load full set with populated details
    var fullRes = await fetch('/api/semester-sets/' + sets[0]._id, { headers: headers });
    var fullJson = await fullRes.json();
    _smData.currentSet = fullJson?.data || sets[0];

    // Compute capacity
    var capRes = await fetch('/api/semester-sets/' + sets[0]._id + '/capacity', { headers: headers });
    var capJson = await capRes.json();
    _smData.capacity = capJson?.data || null;

    renderActiveSetEditor(_smData.currentSet, _smData.capacity);
  } catch (err) {
    clearManageBusy('sm-active-set-container');
    container.innerHTML = '<div style="text-align:center;padding:48px;color:#dc2626;">Error loading semester set: ' + escapeHtml(err.message) + '</div>';
  }
}

function renderEmptySetState(deptId, batch, year, semester) {
  var container = document.getElementById('sm-active-set-container');
  if (!container) return;
  clearManageBusy('sm-active-set-container');
  var deptObj = _smData.departments.find(function(d) { return String(d._id) === String(deptId); });
  var dName = deptObj ? (deptObj.name || deptObj.code) : 'Department';

  container.innerHTML =
    '<div class="sm-empty-card">' +
    '  <div class="sm-empty-ic" aria-hidden="true"><re-icon icon="book" size="22"></re-icon></div>' +
    '  <h3>No semester subject set configured</h3>' +
    '  <p>No semester set exists yet for <b>' + escapeHtml(dName) + '</b> (' + escapeHtml(smFmtBatch(batch)) + ' &middot; Year ' + escapeHtml(year) + ' &middot; Sem ' + escapeHtml(semester) + '). Create a set or clone from an existing term to start timetable planning.</p>' +
    '  <div style="display:flex;justify-content:center;gap:10px;flex-wrap:wrap;">' +
    '    <button type="button" class="sm-pill-btn sm-pill-pri" onclick="openNewSetModal()"><re-icon icon="plus" size="14"></re-icon> Create new set</button>' +
    '    <button type="button" class="sm-pill-btn sm-pill-out" onclick="openCloneSetModal()"><re-icon icon="copy" size="14"></re-icon> Clone from previous</button>' +
    '  </div>' +
    '</div>';
}

function renderActiveSetEditor(set, capacity) {
  var container = document.getElementById('sm-active-set-container');
  if (!container || !set) return;
  clearManageBusy('sm-active-set-container');

  var isLocked = set.status === 'Locked';
  var isDraft = set.status === 'Draft';
  var isApproved = set.status === 'HOD_Approved' || set.status === 'Approved';
  var canEdit = !isLocked && !isApproved;
  var stepIdx = isLocked ? 4 : (set.status === 'HOD_Approved' ? 3 : (set.status === 'Submitted' ? 2 : 1));

  var subjects = Array.isArray(set.subjects) ? set.subjects : [];
  var deptObj = _smData.departments.find(function(d) { return String(d._id) === String(set.deptId); });
  var fullDeptName = set.deptName || (deptObj && deptObj.name) || 'Department';
  var capAllotted = capacity && typeof capacity.allotted === 'number' ? capacity.allotted : null;
  var capTotal = capacity && typeof capacity.totalCapacity === 'number' ? capacity.totalCapacity : null;
  var capBadgeText = capAllotted !== null && capTotal !== null
    ? (capAllotted + ' of ' + capTotal + ' periods planned')
    : (subjects.length + ' subjects planned');
  var isOverCap = Boolean(capacity && capacity.isOverCapacity);

  var steps = [
    { num: 1, label: 'Draft' },
    { num: 2, label: 'Submitted' },
    { num: 3, label: 'HOD approved' },
    { num: 4, label: 'Locked' }
  ];
  var stepperHtml = steps.map(function (st, idx) {
    var cls = st.num === stepIdx ? 'is-active' : (st.num < stepIdx ? 'is-done' : '');
    var lineCls = st.num < stepIdx ? 'is-done' : '';
    var item = '<span class="sm-step ' + cls + '"><span class="sm-step-num">' + st.num + '</span><span>' + st.label + '</span></span>';
    return idx < steps.length - 1 ? (item + '<span class="sm-step-line ' + lineCls + '" aria-hidden="true"></span>') : item;
  }).join('');

  var actionButtons = '';
  if (isDraft) {
    actionButtons =
      '<button type="button" class="sm-pill-btn sm-pill-out" onclick="deleteSemesterSet(\'' + escapeHtml(set._id) + '\')"><re-icon icon="trash2" size="14"></re-icon> Delete set</button>' +
      '<button type="button" class="sm-pill-btn sm-pill-out" onclick="openEditSetModal()"><re-icon icon="edit" size="14"></re-icon> Edit set</button>' +
      '<button type="button" class="sm-pill-btn sm-pill-out" onclick="openAddSubjectModal()"><re-icon icon="plus" size="14"></re-icon> Add subject</button>' +
      '<button type="button" class="sm-pill-btn sm-pill-pri" onclick="submitSetForApproval(\'' + escapeHtml(set._id) + '\')"><re-icon icon="send" size="14"></re-icon> Submit for HOD approval</button>';
  } else if (set.status === 'Submitted') {
    actionButtons =
      '<button type="button" class="sm-pill-btn sm-pill-out" onclick="openEditSetModal()"><re-icon icon="edit" size="14"></re-icon> Edit set</button>' +
      '<button type="button" class="sm-pill-btn sm-pill-out" onclick="openAddSubjectModal()"><re-icon icon="plus" size="14"></re-icon> Add subject</button>' +
      '<button type="button" class="sm-pill-btn sm-pill-pri" onclick="approveSet(\'' + escapeHtml(set._id) + '\')"><re-icon icon="check" size="14"></re-icon> HOD approve set</button>';
  } else if (set.status === 'HOD_Approved') {
    actionButtons =
      '<button type="button" class="sm-pill-btn sm-pill-out" onclick="openAmendSetModal()"><re-icon icon="edit" size="14"></re-icon> Revert to draft</button>' +
      '<button type="button" class="sm-pill-btn sm-pill-pri" onclick="lockSet(\'' + escapeHtml(set._id) + '\')"><re-icon icon="lock" size="14"></re-icon> Lock set</button>';
  } else if (isLocked) {
    actionButtons =
      '<button type="button" class="sm-pill-btn sm-pill-out" onclick="openAmendSetModal()"><re-icon icon="unlock" size="14"></re-icon> Unlock for amendment</button>';
  }

  var blendEnabled = isSmBlendFeatureEnabled();
  var alertMessages = [];
  if (capacity && Array.isArray(capacity.flagged)) {
    capacity.flagged.forEach(function (f) {
      if (f && f.message && f.type !== 'info') {
        alertMessages.push({ blocker: f.type === 'blocker', text: f.message });
      }
    });
  }
  subjects.forEach(function (s) {
    var subDoc = s.subjectId || {};
    if (blendEnabled && Boolean(s.isBlend || subDoc.isBlend)) {
      var tSlots = Number(s.blendTheorySlots || subDoc.blendTheorySlots || 4);
      var lSlots = Number(s.blendLabSlots || subDoc.blendLabSlots || 3);
      var ceiling = Math.max(tSlots + lSlots, 6);
      if (tSlots + lSlots >= 6) {
        alertMessages.push({
          blocker: false,
          text: (subDoc.name || 'Blend subject') + ': the theory part is at its weekly ceiling of ' + ceiling + ' periods with the lab.'
        });
      }
    }
  });
  var hasBlockerAlert = alertMessages.some(function (a) { return a.blocker; });
  var alertStripHtml = alertMessages.length
    ? '<div class="sm-alert-strip ' + (hasBlockerAlert ? 'is-blocker' : '') + '">' +
        alertMessages.map(function (a) {
          return '<div class="sm-alert-item"><re-icon icon="alert-triangle" size="14"></re-icon><span>' + escapeHtml(a.text) + '</span></div>';
        }).join('') +
      '</div>'
    : '';

  var regLabel = /^regulation/i.test(String(set.regulation || '')) ? String(set.regulation) : ('Regulation ' + (set.regulation || '2025'));
  var regParts = regLabel.match(/^(Regulation)\s+(.+)$/i);
  var regHtml = regParts
    ? escapeHtml(regParts[1]) + ' <b>' + escapeHtml(regParts[2]) + '</b>'
    : '<b>' + escapeHtml(regLabel) + '</b>';

  var rowsHtml = !subjects.length
    ? '<tr><td colspan="8" style="text-align:center;padding:34px 16px;color:var(--tmu);">No subjects added to this set yet. Click <b>+ Add subject</b> to add courses from the catalog.</td></tr>'
    : subjects.map(function (s) {
        var subDoc = s.subjectId || {};
        var sCode = subDoc.code || subDoc.courseCode || '—';
        var sName = subDoc.name || 'Subject';
        var sType = subDoc.type || 'Theory';
        var credits = subDoc.credits != null ? subDoc.credits : 3;
        var isBlend = blendEnabled && Boolean(s.isBlend || subDoc.isBlend);
        var catRaw = String(s.category || 'easy').toLowerCase();
        var catKey = catRaw === 'hard' ? 'hard' : (catRaw === 'important' ? 'important' : 'easy');
        var catLabel = catKey.charAt(0).toUpperCase() + catKey.slice(1);
        var teachDept = s.teachingDeptName || (s.teachingDeptId && s.teachingDeptId.name) || fullDeptName;
        if (/^home\s*dep/i.test(teachDept)) teachDept = fullDeptName;

        var cg = (set.combinedGroups || []).find(function (g) {
          return String(g.subjectId?._id || g.subjectId) === String(subDoc._id || s.subjectId);
        });
        var combinedHtml = cg && cg.classNames && cg.classNames.length
          ? '<span class="sm-comb-pill">' + escapeHtml(cg.classNames.join(', ')) + '</span>'
          : '<span class="sm-comb-single">Single</span>';

        var subMeta = '';
        var weeklyMain = '';
        var weeklySub = '';
        var blockCell = '';

        if (isBlend && sType !== 'Lab') {
          var tSlots = Number(s.blendTheorySlots || subDoc.blendTheorySlots || 4);
          var lSlots = Number(s.blendLabSlots || subDoc.blendLabSlots || 3);
          var lBlock = Number(s.blockLength || subDoc.blockLength || 3);
          var labPhrase = lBlock === 3 ? 'one 3-period block' : (lBlock === 2 ? 'one 2-period block' : lBlock + '-period block');
          subMeta = 'Blend &middot; Theory ' + tSlots + ' + Lab ' + lSlots + ' (' + labPhrase + ')';
          weeklyMain = tSlots + ' + ' + lSlots;
          weeklySub = 'theory + lab';
          blockCell = '1 / ' + lBlock;
        } else {
          var tVal = Number(s.slotsTarget || 5);
          var minVal = Number(s.slotsMin != null ? s.slotsMin : tVal);
          var maxVal = Number(s.slotsMax != null ? s.slotsMax : Math.max(tVal, 7));
          var blkVal = Number(s.blockLength || (sType === 'Lab' ? 3 : 1));
          subMeta = escapeHtml(sType) + ' &middot; ' + credits + ' ' + (credits === 1 ? 'credit' : 'credits');
          weeklyMain = String(tVal);
          weeklySub = (blkVal === 2 && tVal === 2) ? 'one double' : (minVal + ' \u2013 ' + maxVal);
          blockCell = String(blkVal);
        }

        var subIdStr = String(subDoc._id || s.subjectId || '');
        var actionHtml = canEdit
          ? '<div class="sm-row-actions">' +
              '<button type="button" class="sm-edit-btn" onclick="openEditSubjectModal(\'' + escapeHtml(subIdStr) + '\')" aria-label="Edit ' + escapeHtml(sName) + '" title="Edit subject"><re-icon icon="edit" size="15"></re-icon></button>' +
              '<button type="button" class="sm-trash-btn" onclick="removeSubjectFromSet(\'' + escapeHtml(subIdStr) + '\')" aria-label="Remove ' + escapeHtml(sName) + '" title="Remove subject"><re-icon icon="trash2" size="15"></re-icon></button>' +
            '</div>'
          : '<span class="sm-lock-tag" title="' + (isLocked ? 'Set is locked' : 'Approved by HOD — revert to draft to edit') + '"><re-icon icon="lock" size="13"></re-icon></span>';

        return '<tr>' +
          '<td><span class="sm-code">' + escapeHtml(sCode) + '</span></td>' +
          '<td><div class="sm-sub-name">' + escapeHtml(sName) + '</div><div class="sm-sub-meta">' + subMeta + '</div></td>' +
          '<td><div class="sm-slots-main">' + escapeHtml(weeklyMain) + '</div><div class="sm-slots-sub">' + escapeHtml(weeklySub) + '</div></td>' +
          '<td><span class="sm-cat-pill is-' + catKey + '">' + escapeHtml(catLabel) + '</span></td>' +
          '<td>' + escapeHtml(blockCell) + '</td>' +
          '<td><span class="sm-tdept">' + escapeHtml(teachDept) + '</span></td>' +
          '<td>' + combinedHtml + '</td>' +
          '<td style="text-align:right;">' + actionHtml + '</td>' +
          '</tr>';
      }).join('');

  var logs = Array.isArray(set.approvalLog) ? set.approvalLog.slice().reverse() : [];
  var auditHtml = logs.length
    ? logs.map(function (log) {
        var extra = (log.reason || log.comment) ? (' <span class="sm-audit-reason">&middot; ' + escapeHtml(log.reason || log.comment) + '</span>') : '';
        return '<div class="sm-audit-row">' +
          '<span class="sm-audit-dot" aria-hidden="true"></span>' +
          '<b>' + escapeHtml(smFmtAuditAction(log.action)) + '</b>' +
          '<span class="sm-audit-time">' + escapeHtml(smFmtAuditTime(log.at)) + '</span>' +
          '<span>&middot; ' + escapeHtml(log.by || 'System') + '</span>' +
          extra +
          '</div>';
      }).join('')
    : '<div class="sm-audit-row"><span class="sm-audit-dot" aria-hidden="true"></span><span>No lifecycle activity recorded yet.</span></div>';

  container.innerHTML =
    '<div class="sm-set-card">' +
    '  <div class="sm-set-hd">' +
    '    <div>' +
    '      <h2 class="sm-set-title">' + escapeHtml(fullDeptName) + ' &middot; Batch ' + escapeHtml(smFmtBatch(set.batch)) + ' &middot; Year ' + escapeHtml(set.year) + ' &middot; Sem ' + escapeHtml(set.semester) + '</h2>' +
    '      <div class="sm-set-sub">' + regHtml + ' &middot; <span class="sm-set-track">Track ID ' + escapeHtml(set.trackId || '') + '</span></div>' +
    '    </div>' +
    '    <div class="sm-cap-pill ' + (isOverCap ? 'is-over' : '') + '">' + escapeHtml(capBadgeText) + '</div>' +
    '  </div>' +
    '  <div class="sm-flow-bar">' +
    '    <div class="sm-stepper" aria-label="Lifecycle stage">' + stepperHtml + '</div>' +
    '    <div class="sm-flow-actions">' + actionButtons + '</div>' +
    '  </div>' +
    alertStripHtml +
    '  <div class="sm-table-wrap">' +
    '    <table class="sm-table">' +
    '      <thead>' +
    '        <tr>' +
    '          <th>Code</th>' +
    '          <th>Subject</th>' +
    '          <th>Weekly slots</th>' +
    '          <th>Category</th>' +
    '          <th>Block</th>' +
    '          <th>Teaching dept</th>' +
    '          <th>Combined</th>' +
    '          <th style="text-align:right;width:82px;"></th>' +
    '        </tr>' +
    '      </thead>' +
    '      <tbody>' + rowsHtml + '</tbody>' +
    '    </table>' +
    '  </div>' +
    '  <div class="sm-audit-foot">' +
    '    <div class="sm-audit-hd">Lifecycle Audit Log</div>' +
    '    <div class="sm-audit-list">' + auditHtml + '</div>' +
    '  </div>' +
    '</div>';
}

function updateNewSetPreview() {
  var el = document.getElementById('sm-new-preview');
  if (!el) return;
  var deptId = document.getElementById('sm-new-dept')?.value || '';
  var deptObj = _smData.departments.find(function (d) { return String(d._id) === String(deptId); });
  var deptTag = smDeptShortLabel(deptObj);
  var batch = smFmtBatch(document.getElementById('sm-new-batch')?.value || '');
  var year = document.getElementById('sm-new-year')?.value || 'I';
  var sem = document.getElementById('sm-new-semester')?.value || 'I';
  el.innerHTML = 'Creates <b>' + escapeHtml(deptTag) + ' &middot; ' + escapeHtml(batch) + ' &middot; Year ' + escapeHtml(year) + ' &middot; Sem ' + escapeHtml(sem) + '</b> as a Draft, ready for subjects.';
}

function openNewSetModal() {
  var regSel = document.getElementById('sm-new-reg');
  var deptSel = document.getElementById('sm-new-dept');
  var batchSel = document.getElementById('sm-new-batch');
  var yearSel = document.getElementById('sm-new-year');
  var semSel = document.getElementById('sm-new-semester');

  if (regSel) {
    regSel.innerHTML = (_smData.regulations || []).map(function(r) {
      var code = r.code || r;
      var label = r.name || ('Regulation ' + code);
      return '<option value="' + escapeHtml(code) + '">' + escapeHtml(label) + '</option>';
    }).join('');
    var curReg = document.getElementById('sm-filter-reg')?.value;
    if (curReg) regSel.value = curReg;
  }
  if (deptSel) {
    deptSel.innerHTML = (_smData.departments || []).map(function(d) {
      return '<option value="' + escapeHtml(d._id) + '">' + escapeHtml(d.name || d.code) + '</option>';
    }).join('');
    var curDept = document.getElementById('sm-filter-dept')?.value;
    if (curDept) deptSel.value = curDept;
  }
  if (batchSel) {
    batchSel.innerHTML = smBuildBatchOptions(_smData.batches);
    var curBatch = document.getElementById('sm-filter-batch')?.value;
    if (curBatch) batchSel.value = curBatch;
  }
  if (yearSel) {
    var curYear = document.getElementById('sm-filter-year')?.value;
    if (curYear) yearSel.value = curYear;
    if (!yearSel.dataset.semSyncBound) {
      yearSel.dataset.semSyncBound = '1';
      yearSel.addEventListener('change', function () {
        syncSmYearSemPair('sm-new-year', 'sm-new-semester');
        updateNewSetPreview();
      });
    }
  }
  var curSem = document.getElementById('sm-filter-sem')?.value;
  syncSmYearSemPair('sm-new-year', 'sm-new-semester', curSem);
  initSmModalDropdowns();
  updateNewSetPreview();
  openModal('modal-sm-new-set');
}

function initSmDropdownList(configs) {
  if (typeof SearchableDropdown === 'undefined') return;
  configs.forEach(function (cfg) {
    var el = document.getElementById(cfg.id);
    if (!el) return;
    var inst = SearchableDropdown.get(el);
    if (!inst) {
      SearchableDropdown.attach(el, {
        kind: cfg.kind,
        search: cfg.search,
        placeholder: cfg.placeholder,
        searchPlaceholder: cfg.searchPlaceholder,
        width: '100%'
      });
    } else {
      inst.rebuild();
    }
    SearchableDropdown.sync(cfg.id);
  });
}

function initSmModalDropdowns() {
  initSmDropdownList([
    { id: 'sm-new-reg', kind: 'reg', search: false, placeholder: 'Select Regulation' },
    { id: 'sm-new-dept', kind: 'dept', search: true, placeholder: 'Select Department', searchPlaceholder: 'Search department name, code…' },
    { id: 'sm-new-batch', kind: 'batch', search: true, placeholder: 'Select Batch', searchPlaceholder: 'Search batch, year…' },
    { id: 'sm-new-year', kind: 'year', search: false, placeholder: 'Select Year level' },
    { id: 'sm-new-semester', kind: 'sem', search: false, placeholder: 'Select Semester' }
  ]);
}

async function submitCreateNewSet() {
  var regulation = document.getElementById('sm-new-reg')?.value;
  var deptId = document.getElementById('sm-new-dept')?.value;
  var batch = document.getElementById('sm-new-batch')?.value;
  var year = document.getElementById('sm-new-year')?.value;
  var semester = document.getElementById('sm-new-semester')?.value;

  if (!regulation || !deptId || !batch || !year || !semester) {
    showToast('Please fill all required fields', 'warn');
    return;
  }

  var btn = event && event.target ? event.target : document.querySelector('[onclick*="submitCreateNewSet"]');

  try {
    await withBtn(btn, {
      busy: 'Creating Set…',
      done: 'Created Set'
    }, async function() {
      var tok = getToken();
      var res = await fetch('/api/semester-sets', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Authorization': 'Bearer ' + tok
        },
        body: JSON.stringify({ regulation: regulation, deptId: deptId, batch: batch, year: year, semester: semester })
      });
      var data = await res.json();
      if (data.error) throw new Error(data.error);

      closeModal('modal-sm-new-set');

      // Update filter selectors and load active set
      if (document.getElementById('sm-filter-reg')) document.getElementById('sm-filter-reg').value = regulation;
      if (document.getElementById('sm-filter-dept')) document.getElementById('sm-filter-dept').value = deptId;
      if (document.getElementById('sm-filter-batch')) document.getElementById('sm-filter-batch').value = batch;
      if (document.getElementById('sm-filter-year')) document.getElementById('sm-filter-year').value = year;
      if (document.getElementById('sm-filter-sem')) document.getElementById('sm-filter-sem').value = semester;

      if (typeof SearchableDropdown !== 'undefined') {
        ['sm-filter-reg', 'sm-filter-dept', 'sm-filter-batch', 'sm-filter-year', 'sm-filter-sem'].forEach(function(id) {
          SearchableDropdown.sync(id);
        });
      }

      await fetchActiveSemesterSet();
      return data;
    });
  } catch (err) {
    dbToast('Couldn’t create the subject set. Give it another try.', 'error');
  }
}

var _smAddModalMode = 'single';
var _smBulkSelectedIds = new Set();
var _smEditingSubjectId = null;
var _smCombinedSelectedIds = new Set();

function normalizeSmSubjectEntry(s) {
  var subId = String(s && (s.subjectId?._id || s.subjectId) || '');
  var teachId = s && s.teachingDeptId ? String(s.teachingDeptId?._id || s.teachingDeptId) : '';
  var out = {
    subjectId: subId,
    teachingDeptId: teachId || null,
    teachingDeptName: (s && s.teachingDeptName) || '',
    slotsMin: Number(s && s.slotsMin != null ? s.slotsMin : 5),
    slotsTarget: Number(s && s.slotsTarget != null ? s.slotsTarget : 5),
    slotsMax: Number(s && s.slotsMax != null ? s.slotsMax : 7),
    blockLength: Number((s && s.blockLength) || 1),
    category: (s && s.category) || 'easy',
    isBlend: Boolean(s && s.isBlend),
    blendTheorySlots: Number((s && s.blendTheorySlots) || 0),
    blendLabSlots: Number((s && s.blendLabSlots) || 0)
  };
  if (s && s.component) out.component = s.component;
  return out;
}

function normalizeSmSubjectsPayload(list) {
  return (Array.isArray(list) ? list : []).map(normalizeSmSubjectEntry).filter(function(s) { return Boolean(s.subjectId); });
}

function normalizeSmCombinedGroupsPayload(groups) {
  return (Array.isArray(groups) ? groups : []).map(function(g) {
    var subId = String(g && (g.subjectId?._id || g.subjectId) || '');
    var clsIds = (Array.isArray(g && g.classIds) ? g.classIds : [])
      .map(function(c) { return String(c?._id || c || ''); })
      .filter(Boolean);
    var clsNames = (Array.isArray(g && g.classNames) ? g.classNames : []).filter(Boolean);
    return {
      subjectId: subId,
      subjectName: (g && g.subjectName) || '',
      classIds: clsIds,
      classNames: clsNames
    };
  }).filter(function(g) { return g.subjectId && g.classIds.length >= 2; });
}

function getSmActiveClassesSorted() {
  var cur = _smData.currentSet || {};
  var curDeptId = String(cur.deptId?._id || cur.deptId || '');
  var curBatch = String(cur.batch || '');
  var curYear = String(cur.year || '');
  return (_smData.classes || []).filter(function(c) {
    return c && c.status !== 'archived';
  }).slice().sort(function(a, b) {
    var aScore = (String(a.deptId?._id || a.deptId || '') === curDeptId ? 4 : 0) +
      (String(a.batch || '') === curBatch ? 2 : 0) +
      (String(a.year || '') === curYear ? 1 : 0);
    var bScore = (String(b.deptId?._id || b.deptId || '') === curDeptId ? 4 : 0) +
      (String(b.batch || '') === curBatch ? 2 : 0) +
      (String(b.year || '') === curYear ? 1 : 0);
    if (bScore !== aScore) return bScore - aScore;
    return String(a.name || '').localeCompare(String(b.name || ''));
  });
}

function renderSmCombinedClassPills() {
  var listEl = document.getElementById('sm-add-combined-list');
  var countEl = document.getElementById('sm-add-combined-count');
  if (countEl) {
    var sz = _smCombinedSelectedIds.size;
    countEl.textContent = sz === 0
      ? 'Single class (none selected)'
      : (sz === 1 ? '1 selected (pick at least 2 to combine)' : (sz + ' classes combined'));
  }
  if (!listEl) return;

  var q = (document.getElementById('sm-add-combined-search')?.value || '').trim().toLowerCase();
  var classes = getSmActiveClassesSorted().filter(function(c) {
    if (!q) return true;
    var nm = String(c.name || '').toLowerCase();
    var dc = String(c.deptCode || c.deptName || '').toLowerCase();
    return nm.includes(q) || dc.includes(q);
  });

  if (!classes.length) {
    listEl.innerHTML = '<span style="font-size:12px;color:var(--tmu);">No active classes match this filter.</span>';
    return;
  }

  listEl.innerHTML = classes.map(function(c) {
    var id = String(c._id);
    var isSel = _smCombinedSelectedIds.has(id);
    var label = c.name || ((c.deptCode || '') + ' ' + (c.year || '') + ' ' + (c.section || '')).trim();
    return '<button type="button" class="sm-comb-chip' + (isSel ? ' is-selected' : '') + '" aria-pressed="' + (isSel ? 'true' : 'false') + '" onclick="toggleSmCombinedClass(\'' + escapeHtml(id) + '\')">' +
      escapeHtml(label) +
    '</button>';
  }).join('');
}

function toggleSmCombinedClass(clsId) {
  var id = String(clsId || '');
  if (!id) return;
  if (_smCombinedSelectedIds.has(id)) _smCombinedSelectedIds.delete(id);
  else _smCombinedSelectedIds.add(id);
  renderSmCombinedClassPills();
}

function isSmBlendFeatureEnabled() {
  return Boolean(window._pubSettings && window._pubSettings.models && window._pubSettings.models.modelBlendSubjects === true);
}

function switchSmAddTab(mode) {
  _smAddModalMode = mode === 'all' ? 'all' : 'single';
  var tSingle = document.getElementById('sm-add-tab-single');
  var tAll = document.getElementById('sm-add-tab-all');
  var pSingle = document.getElementById('sm-add-pane-single');
  var pAll = document.getElementById('sm-add-pane-all');
  if (tSingle) {
    tSingle.classList.toggle('active', _smAddModalMode === 'single');
    tSingle.setAttribute('aria-selected', String(_smAddModalMode === 'single'));
  }
  if (tAll) {
    tAll.classList.toggle('active', _smAddModalMode === 'all');
    tAll.setAttribute('aria-selected', String(_smAddModalMode === 'all'));
  }
  if (pSingle) pSingle.style.display = _smAddModalMode === 'single' ? '' : 'none';
  if (pAll) pAll.style.display = _smAddModalMode === 'all' ? '' : 'none';
  updateSmAddSubmitBtn();
}

function updateSmAddSubmitBtn() {
  var btn = document.getElementById('sm-add-submit-btn');
  var countPill = document.getElementById('sm-add-all-selected-count');
  if (countPill) countPill.textContent = _smBulkSelectedIds.size + ' selected';
  if (!btn) return;
  if (_smEditingSubjectId) {
    btn.innerHTML = '<re-icon icon="check" size="14"></re-icon> Save changes';
    btn.disabled = false;
  } else if (_smAddModalMode === 'all') {
    btn.innerHTML = '<re-icon icon="plus" size="14"></re-icon> Add Selected (' + _smBulkSelectedIds.size + ')';
    btn.disabled = _smBulkSelectedIds.size === 0;
  } else {
    btn.innerHTML = '<re-icon icon="plus" size="14"></re-icon> Add to set';
    btn.disabled = false;
  }
}

function renderSmAddAllCards() {
  var grid = document.getElementById('sm-add-all-cards-grid');
  if (!grid) return;
  var q = (document.getElementById('sm-add-all-search')?.value || '').trim().toLowerCase();
  var existingIds = new Set((_smData.currentSet?.subjects || []).map(function(s) {
    return String(s.subjectId?._id || s.subjectId || '');
  }));

  var items = (_smData.catalogSubjects || []).filter(function(s) {
    if (!q) return true;
    var c = (s.courseCode || s.code || '').toLowerCase();
    var sh = (s.shortForm || s.shortName || '').toLowerCase();
    var nm = (s.name || '').toLowerCase();
    return c.includes(q) || sh.includes(q) || nm.includes(q);
  });

  if (!items.length) {
    grid.innerHTML = '<div style="grid-column:1/-1;text-align:center;padding:24px;color:var(--tmu);font-size:12.5px;">No matching catalog subjects found.</div>';
    updateSmAddSubmitBtn();
    return;
  }

  grid.innerHTML = items.map(function(s) {
    var id = String(s._id);
    var c = s.courseCode || s.code || '—';
    var isExisting = existingIds.has(id);
    var isSel = !isExisting && _smBulkSelectedIds.has(id);
    var typeStr = s.type || 'Theory';
    var isLab = typeStr === 'Lab';
    var isBlend = isSmBlendFeatureEnabled() && !!s.isBlend;
    var typeCls = isBlend ? 'sm-bulk-type is-blend' : (isLab ? 'sm-bulk-type is-lab' : 'sm-bulk-type');
    var typeLabel = isBlend ? 'Blend' : typeStr;
    var cr = s.credits ?? 3;
    var tgt = s.slotsTarget || 5;
    var blk = s.blockLength || 1;
    var cls = 'sm-bulk-card' + (isExisting ? ' is-existing' : (isSel ? ' is-selected' : ''));
    return '<div class="' + cls + '" onclick="toggleSmBulkCard(\'' + escapeHtml(id) + '\')">' +
      '<div class="sm-bulk-card-top">' +
        '<div class="sm-bulk-card-left">' +
          '<input type="checkbox" class="sm-bulk-chk" ' + (isExisting || isSel ? 'checked' : '') + (isExisting ? ' disabled' : '') + ' onclick="event.stopPropagation();toggleSmBulkCard(\'' + escapeHtml(id) + '\')">' +
          '<span class="sm-bulk-code">' + escapeHtml(c) + '</span>' +
        '</div>' +
        '<span class="' + typeCls + '">' + escapeHtml(isExisting ? 'Added' : typeLabel) + '</span>' +
      '</div>' +
      '<div class="sm-bulk-name">' + escapeHtml(s.name || 'Untitled') + '</div>' +
      '<div class="sm-bulk-meta">' +
        '<span>' + cr + ' Cr</span>' +
        '<span>' + tgt + ' slots/wk</span>' +
        '<span>Blk ' + blk + '</span>' +
      '</div>' +
    '</div>';
  }).join('');

  updateSmAddSubmitBtn();
}

function toggleSmBulkCard(subjId) {
  var id = String(subjId);
  var existingIds = new Set((_smData.currentSet?.subjects || []).map(function(s) {
    return String(s.subjectId?._id || s.subjectId || '');
  }));
  if (existingIds.has(id)) return;
  if (_smBulkSelectedIds.has(id)) _smBulkSelectedIds.delete(id);
  else _smBulkSelectedIds.add(id);
  renderSmAddAllCards();
}

function selectAllSmBulkCards(selectAll) {
  var existingIds = new Set((_smData.currentSet?.subjects || []).map(function(s) {
    return String(s.subjectId?._id || s.subjectId || '');
  }));
  if (!selectAll) {
    _smBulkSelectedIds.clear();
  } else {
    (_smData.catalogSubjects || []).forEach(function(s) {
      var id = String(s._id);
      if (!existingIds.has(id)) _smBulkSelectedIds.add(id);
    });
  }
  renderSmAddAllCards();
}

function handleSmAddModalSubmit() {
  if (_smAddModalMode === 'all') {
    return submitAddBulkSubjectsToSet();
  }
  return submitAddSubjectToSet();
}

function populateSmAddModalDropdowns(extraSubjOption) {
  var sel = document.getElementById('sm-add-subj-select');
  var teachSel = document.getElementById('sm-add-teaching-dept');

  if (sel) {
    var optionsHtml = '<option value="">Select subject to add…</option>' +
      _smData.catalogSubjects.map(function(s) {
        var c = s.courseCode || s.code || '';
        return '<option value="' + escapeHtml(s._id) + '" data-badge="' + escapeHtml(c) + '">' + escapeHtml(s.name) + '</option>';
      }).join('');
    if (extraSubjOption && !_smData.catalogSubjects.some(function(s) { return String(s._id) === String(extraSubjOption.id); })) {
      optionsHtml += '<option value="' + escapeHtml(extraSubjOption.id) + '" data-badge="' + escapeHtml(extraSubjOption.code || '') + '">' + escapeHtml(extraSubjOption.name || 'Subject') + '</option>';
    }
    sel.innerHTML = optionsHtml;

    if (typeof SearchableDropdown !== 'undefined') {
      var sInst = SearchableDropdown.get(sel);
      if (!sInst) {
        SearchableDropdown.attach(sel, {
          kind: 'subject',
          search: true,
          placeholder: 'Select subject to add…',
          searchPlaceholder: 'Search subject name, code…',
          width: '100%'
        });
      } else {
        sInst.rebuild();
      }
    }
  }

  if (teachSel) {
    teachSel.innerHTML = '<option value="">Home Department</option>' +
      _smData.departments.map(function(d) {
        return '<option value="' + escapeHtml(d._id) + '" data-badge="' + escapeHtml(d.code || '') + '">' + escapeHtml(d.name || d.code) + '</option>';
      }).join('');

    if (typeof SearchableDropdown !== 'undefined') {
      var tInst = SearchableDropdown.get(teachSel);
      if (!tInst) {
        SearchableDropdown.attach(teachSel, {
          kind: 'dept',
          search: true,
          placeholder: 'Home Department',
          searchPlaceholder: 'Search department…',
          width: '100%'
        });
      } else {
        tInst.rebuild();
      }
    }
  }
}

function setSmSubjectModalChrome(isEdit) {
  var titleEl = document.getElementById('sm-add-subj-title');
  var subEl = document.getElementById('sm-add-subj-sub');
  var icEl = document.getElementById('sm-add-subj-ic');
  var tabsEl = document.getElementById('sm-add-tabs');
  if (titleEl) titleEl.textContent = isEdit ? 'Edit subject in set' : 'Add subject to semester set';
  if (subEl) subEl.textContent = isEdit
    ? 'Update weekly slots, category, block length, teaching dept, or combined classes'
    : 'Configure weekly slots, category, block length, and blend split';
  if (icEl) icEl.innerHTML = '<re-icon icon="' + (isEdit ? 'edit' : 'plus') + '" size="20"></re-icon>';
  if (tabsEl) tabsEl.style.display = isEdit ? 'none' : '';
}

function openAddSubjectModal() {
  _smEditingSubjectId = null;
  _smCombinedSelectedIds = new Set();
  setSmSubjectModalChrome(false);
  populateSmAddModalDropdowns();

  var sel = document.getElementById('sm-add-subj-select');
  var teachSel = document.getElementById('sm-add-teaching-dept');
  if (sel) {
    sel.disabled = false;
    sel.value = '';
    if (typeof SearchableDropdown !== 'undefined') SearchableDropdown.sync('sm-add-subj-select');
  }
  if (teachSel) {
    teachSel.value = '';
    if (typeof SearchableDropdown !== 'undefined') SearchableDropdown.sync('sm-add-teaching-dept');
  }

  if (document.getElementById('sm-add-slots-min')) document.getElementById('sm-add-slots-min').value = 5;
  if (document.getElementById('sm-add-slots-target')) document.getElementById('sm-add-slots-target').value = 5;
  if (document.getElementById('sm-add-slots-max')) document.getElementById('sm-add-slots-max').value = 7;
  if (document.getElementById('sm-add-block-len')) document.getElementById('sm-add-block-len').value = 1;
  if (document.getElementById('sm-add-category')) document.getElementById('sm-add-category').value = 'easy';
  if (document.getElementById('sm-add-blend-theory')) document.getElementById('sm-add-blend-theory').value = 4;
  if (document.getElementById('sm-add-blend-lab')) document.getElementById('sm-add-blend-lab').value = 3;

  var blendRow = document.getElementById('sm-add-blend-toggle-row');
  if (blendRow) blendRow.style.display = isSmBlendFeatureEnabled() ? '' : 'none';
  if (document.getElementById('sm-add-blend-chk')) document.getElementById('sm-add-blend-chk').checked = false;
  toggleSmAddBlend(false);

  var combSearch = document.getElementById('sm-add-combined-search');
  if (combSearch) combSearch.value = '';
  renderSmCombinedClassPills();

  var existingIds = new Set((_smData.currentSet?.subjects || []).map(function(s) {
    return String(s.subjectId?._id || s.subjectId || '');
  }));
  _smBulkSelectedIds = new Set();
  (_smData.catalogSubjects || []).forEach(function(s) {
    var id = String(s._id);
    if (!existingIds.has(id)) _smBulkSelectedIds.add(id);
  });

  var badgeEl = document.getElementById('sm-add-all-badge');
  if (badgeEl) badgeEl.textContent = String((_smData.catalogSubjects || []).length);
  var searchEl = document.getElementById('sm-add-all-search');
  if (searchEl) searchEl.value = '';
  renderSmAddAllCards();
  switchSmAddTab('single');

  openModal('modal-sm-add-subj');
}

function openEditSubjectModal(subjId) {
  if (!_smData.currentSet) return;
  var targetId = String(subjId || '');
  var entry = (_smData.currentSet.subjects || []).find(function(s) {
    return String(s.subjectId?._id || s.subjectId || '') === targetId;
  });
  if (!entry) return showToast('Subject not found in current set', 'warn');

  var subDoc = (typeof entry.subjectId === 'object' && entry.subjectId) ? entry.subjectId : {};
  _smEditingSubjectId = targetId;
  setSmSubjectModalChrome(true);
  populateSmAddModalDropdowns({
    id: targetId,
    name: subDoc.name || 'Subject',
    code: subDoc.code || subDoc.courseCode || ''
  });

  var sel = document.getElementById('sm-add-subj-select');
  var teachSel = document.getElementById('sm-add-teaching-dept');
  if (sel) {
    sel.disabled = false;
    sel.value = targetId;
    sel.disabled = true;
    if (typeof SearchableDropdown !== 'undefined') SearchableDropdown.sync('sm-add-subj-select');
  }
  if (teachSel) {
    var tDeptId = entry.teachingDeptId ? String(entry.teachingDeptId?._id || entry.teachingDeptId) : '';
    teachSel.value = tDeptId;
    if (typeof SearchableDropdown !== 'undefined') SearchableDropdown.sync('sm-add-teaching-dept');
  }

  var slotsTarget = entry.slotsTarget != null ? Number(entry.slotsTarget) : 5;
  var slotsMin = entry.slotsMin != null ? Number(entry.slotsMin) : slotsTarget;
  var slotsMax = entry.slotsMax != null ? Number(entry.slotsMax) : Math.max(slotsTarget, 7);
  if (document.getElementById('sm-add-slots-min')) document.getElementById('sm-add-slots-min').value = slotsMin;
  if (document.getElementById('sm-add-slots-target')) document.getElementById('sm-add-slots-target').value = slotsTarget;
  if (document.getElementById('sm-add-slots-max')) document.getElementById('sm-add-slots-max').value = slotsMax;
  if (document.getElementById('sm-add-block-len')) document.getElementById('sm-add-block-len').value = entry.blockLength || subDoc.blockLength || 1;
  if (document.getElementById('sm-add-category')) document.getElementById('sm-add-category').value = String(entry.category || 'easy').toLowerCase();

  var blendEnabled = isSmBlendFeatureEnabled();
  var blendRow = document.getElementById('sm-add-blend-toggle-row');
  if (blendRow) blendRow.style.display = blendEnabled ? '' : 'none';
  var isBlend = blendEnabled && Boolean(entry.isBlend || subDoc.isBlend);
  if (document.getElementById('sm-add-blend-chk')) document.getElementById('sm-add-blend-chk').checked = isBlend;
  toggleSmAddBlend(isBlend);
  if (document.getElementById('sm-add-blend-theory')) document.getElementById('sm-add-blend-theory').value = entry.blendTheorySlots != null ? entry.blendTheorySlots : (subDoc.blendTheorySlots || 4);
  if (document.getElementById('sm-add-blend-lab')) document.getElementById('sm-add-blend-lab').value = entry.blendLabSlots != null ? entry.blendLabSlots : (subDoc.blendLabSlots || 3);

  var cg = (_smData.currentSet.combinedGroups || []).find(function(g) {
    return String(g.subjectId?._id || g.subjectId || '') === targetId;
  });
  _smCombinedSelectedIds = new Set(
    cg && Array.isArray(cg.classIds)
      ? cg.classIds.map(function(c) { return String(c?._id || c || ''); }).filter(Boolean)
      : []
  );
  var combSearch = document.getElementById('sm-add-combined-search');
  if (combSearch) combSearch.value = '';
  renderSmCombinedClassPills();

  switchSmAddTab('single');
  openModal('modal-sm-add-subj');
}

function onCatalogSubjPicked(id) {
  var sub = _smData.catalogSubjects.find(function(s) { return String(s._id) === String(id); });
  if (!sub) return;

  if (document.getElementById('sm-add-slots-min')) document.getElementById('sm-add-slots-min').value = sub.slotsMin || 5;
  if (document.getElementById('sm-add-slots-target')) document.getElementById('sm-add-slots-target').value = sub.slotsTarget || 5;
  if (document.getElementById('sm-add-slots-max')) document.getElementById('sm-add-slots-max').value = sub.slotsMax || 7;
  if (document.getElementById('sm-add-block-len')) document.getElementById('sm-add-block-len').value = sub.blockLength || 1;
  if (document.getElementById('sm-add-category')) document.getElementById('sm-add-category').value = sub.category || 'easy';

  var blendEnabled = isSmBlendFeatureEnabled();
  var blendRow = document.getElementById('sm-add-blend-toggle-row');
  if (blendRow) blendRow.style.display = blendEnabled ? '' : 'none';
  var isBlend = blendEnabled && !!sub.isBlend;
  if (document.getElementById('sm-add-blend-chk')) document.getElementById('sm-add-blend-chk').checked = isBlend;
  toggleSmAddBlend(isBlend);
  if (document.getElementById('sm-add-blend-theory')) document.getElementById('sm-add-blend-theory').value = sub.blendTheorySlots || 4;
  if (document.getElementById('sm-add-blend-lab')) document.getElementById('sm-add-blend-lab').value = sub.blendLabSlots || 3;
}

function toggleSmAddBlend(isChecked) {
  var wrap = document.getElementById('sm-add-blend-wrap');
  if (wrap) wrap.style.display = isChecked ? 'grid' : 'none';
}

async function submitAddSubjectToSet() {
  if (!_smData.currentSet) return;
  var isEdit = Boolean(_smEditingSubjectId);
  var subjId = isEdit ? _smEditingSubjectId : (document.getElementById('sm-add-subj-select')?.value || '');
  if (!subjId) return showToast('Please select a subject', 'warn');

  var teachingDeptId = document.getElementById('sm-add-teaching-dept')?.value || null;
  var deptObj = _smData.departments.find(function(d) { return String(d._id) === String(teachingDeptId); });
  var teachingDeptName = deptObj ? (deptObj.name || deptObj.code) : '';

  var rawMin = document.getElementById('sm-add-slots-min')?.value;
  var rawTarget = document.getElementById('sm-add-slots-target')?.value;
  var rawMax = document.getElementById('sm-add-slots-max')?.value;
  var slotsMin = rawMin !== '' && rawMin != null ? Number(rawMin) : 5;
  var slotsTarget = rawTarget !== '' && rawTarget != null ? Number(rawTarget) : 5;
  var slotsMax = rawMax !== '' && rawMax != null ? Number(rawMax) : 7;
  if (slotsMin > slotsTarget || slotsTarget > slotsMax) {
    return showToast('Slots min cannot exceed target, and target cannot exceed max', 'warn');
  }

  if (_smCombinedSelectedIds.size === 1) {
    return showToast('Select at least 2 classes to combine, or clear selection for Single', 'warn');
  }

  var blockLength = Number(document.getElementById('sm-add-block-len')?.value) || 1;
  var category = document.getElementById('sm-add-category')?.value || 'easy';
  var isBlend = isSmBlendFeatureEnabled() && (document.getElementById('sm-add-blend-chk')?.checked === true);
  var blendTheorySlots = isBlend ? (Number(document.getElementById('sm-add-blend-theory')?.value) || 0) : 0;
  var blendLabSlots = isBlend ? (Number(document.getElementById('sm-add-blend-lab')?.value) || 0) : 0;

  var normalizedSubjects = normalizeSmSubjectsPayload(_smData.currentSet.subjects || []);
  var existingIdx = normalizedSubjects.findIndex(function(s) {
    return String(s.subjectId) === String(subjId);
  });
  var existingItem = existingIdx >= 0 ? normalizedSubjects[existingIdx] : null;
  var nextItem = {
    subjectId: String(subjId),
    teachingDeptId: teachingDeptId || null,
    teachingDeptName: teachingDeptName,
    slotsMin: slotsMin,
    slotsTarget: slotsTarget,
    slotsMax: slotsMax,
    blockLength: blockLength,
    category: category,
    isBlend: isBlend,
    blendTheorySlots: blendTheorySlots,
    blendLabSlots: blendLabSlots
  };
  if (existingItem && existingItem.component) nextItem.component = existingItem.component;

  if (existingIdx >= 0) {
    normalizedSubjects[existingIdx] = nextItem;
  } else {
    normalizedSubjects.push(nextItem);
  }

  var normalizedGroups = normalizeSmCombinedGroupsPayload(_smData.currentSet.combinedGroups || []).filter(function(g) {
    return String(g.subjectId) !== String(subjId);
  });
  if (_smCombinedSelectedIds.size >= 2) {
    var selectedClasses = getSmActiveClassesSorted().filter(function(c) {
      return _smCombinedSelectedIds.has(String(c._id));
    });
    var subjDoc = _smData.catalogSubjects.find(function(s) { return String(s._id) === String(subjId); }) ||
      (existingItem && (_smData.currentSet.subjects[existingIdx]?.subjectId)) || {};
    normalizedGroups.push({
      subjectId: String(subjId),
      subjectName: subjDoc.name || '',
      classIds: selectedClasses.map(function(c) { return String(c._id); }),
      classNames: selectedClasses.map(function(c) { return c.name || ''; }).filter(Boolean)
    });
  }

  var btn = document.getElementById('sm-add-submit-btn');

  try {
    await withBtn(btn, {
      busy: isEdit ? 'Saving Changes…' : 'Adding to Set…',
      done: isEdit ? 'Saved Changes' : 'Added to Set'
    }, async function() {
      var tok = getToken();
      var res = await fetch('/api/semester-sets/' + _smData.currentSet._id, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json', 'Authorization': 'Bearer ' + tok },
        body: JSON.stringify({ subjects: normalizedSubjects, combinedGroups: normalizedGroups })
      });
      var data = await res.json();
      if (data.error) throw new Error(data.error);

      _smEditingSubjectId = null;
      closeModal('modal-sm-add-subj');
      await fetchActiveSemesterSet();
      return data;
    });
  } catch (err) {
    dbToast(err && err.message ? err.message : 'We couldn’t update the subject set just now. Wait a few seconds and try again.', 'error');
  }
}

async function submitAddBulkSubjectsToSet() {
  if (!_smData.currentSet || _smBulkSelectedIds.size === 0) {
    return showToast('Please select at least one subject to add', 'warn');
  }

  var existing = normalizeSmSubjectsPayload(_smData.currentSet.subjects || []);
  var existingIds = new Set(existing.map(function(s) {
    return String(s.subjectId || '');
  }));
  var blendEnabled = isSmBlendFeatureEnabled();

  (_smData.catalogSubjects || []).forEach(function(sub) {
    var id = String(sub._id);
    if (!_smBulkSelectedIds.has(id) || existingIds.has(id)) return;
    var isBlend = blendEnabled && !!sub.isBlend;
    existing.push({
      subjectId: id,
      teachingDeptId: null,
      teachingDeptName: '',
      slotsMin: sub.slotsMin || 5,
      slotsTarget: sub.slotsTarget || 5,
      slotsMax: sub.slotsMax || 7,
      blockLength: sub.blockLength || 1,
      category: sub.category || 'easy',
      isBlend: isBlend,
      blendTheorySlots: isBlend ? (sub.blendTheorySlots || 4) : 0,
      blendLabSlots: isBlend ? (sub.blendLabSlots || 3) : 0
    });
  });

  var btn = document.getElementById('sm-add-submit-btn');
  try {
    await withBtn(btn, {
      busy: 'Adding Subjects…',
      done: 'Subjects Added'
    }, async function() {
      var tok = getToken();
      var res = await fetch('/api/semester-sets/' + _smData.currentSet._id, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json', 'Authorization': 'Bearer ' + tok },
        body: JSON.stringify({ subjects: existing })
      });
      var data = await res.json();
      if (data.error) throw new Error(data.error);

      closeModal('modal-sm-add-subj');
      await fetchActiveSemesterSet();
      return data;
    });
  } catch (err) {
    dbToast(err && err.message ? err.message : 'We couldn’t update the subject set just now. Please try again.', 'error');
  }
}

async function removeSubjectFromSet(subjId) {
  if (!_smData.currentSet) return;
  var ok = await smConfirm({
    icon: 'trash2',
    title: 'Remove subject',
    message: 'Remove this subject from the semester set?',
    confirmText: 'Remove',
    tone: 'dark'
  });
  if (!ok) return;

  var updated = normalizeSmSubjectsPayload(_smData.currentSet.subjects || []).filter(function(s) {
    return String(s.subjectId) !== String(subjId);
  });
  var updatedGroups = normalizeSmCombinedGroupsPayload(_smData.currentSet.combinedGroups || []).filter(function(g) {
    return String(g.subjectId) !== String(subjId);
  });

  var btn = event && event.target ? event.target : document.querySelector('[onclick*="removeSubjectFromSet"]');

  try {
    await withBtn(btn, {
      busy: 'Removing Subject…',
      done: 'Removed Subject'
    }, async function() {
      var tok = getToken();
      var res = await fetch('/api/semester-sets/' + _smData.currentSet._id, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json', 'Authorization': 'Bearer ' + tok },
        body: JSON.stringify({ subjects: updated, combinedGroups: updatedGroups })
      });
      var data = await res.json();
      if (data.error) throw new Error(data.error);

      await fetchActiveSemesterSet();
      return data;
    });
  } catch (err) {
    dbToast(err && err.message ? err.message : 'Couldn’t remove the subject right now. Please try again.', 'error');
  }
}

function openEditSetModal() {
  var set = _smData.currentSet;
  if (!set) return;
  var regSel = document.getElementById('sm-edit-reg');
  if (regSel) {
    var regs = (_smData.regulations || []).slice();
    var curReg = String(set.regulation || '');
    var html = regs.map(function(r) {
      var code = r.code || r;
      var label = r.name || ('Regulation ' + code);
      return '<option value="' + escapeHtml(code) + '">' + escapeHtml(label) + '</option>';
    }).join('');
    if (curReg && !regs.some(function(r) { return String(r.code || r) === curReg; })) {
      html += '<option value="' + escapeHtml(curReg) + '">' + escapeHtml('Regulation ' + curReg) + '</option>';
    }
    regSel.innerHTML = html;
    if (curReg) regSel.value = curReg;
    initSmDropdownList([
      { id: 'sm-edit-reg', kind: 'reg', search: false, placeholder: 'Select Regulation' }
    ]);
  }
  var subEl = document.getElementById('sm-edit-set-sub');
  if (subEl) {
    var deptObj = _smData.departments.find(function(d) { return String(d._id) === String(set.deptId?._id || set.deptId); });
    var dLabel = smDeptShortLabel(deptObj) || set.deptName || 'Dept';
    subEl.textContent = dLabel + ' · ' + smFmtBatch(set.batch) + ' · Year ' + set.year + ' · Sem ' + set.semester;
  }
  openModal('modal-sm-edit-set');
}

async function submitEditSetMeta() {
  if (!_smData.currentSet) return;
  var regulation = document.getElementById('sm-edit-reg')?.value;
  if (!regulation) return showToast('Please select a regulation', 'warn');

  var btn = document.getElementById('sm-edit-set-save-btn');
  try {
    await withBtn(btn, {
      busy: 'Saving Changes…',
      done: 'Saved Changes'
    }, async function() {
      var tok = getToken();
      var res = await fetch('/api/semester-sets/' + _smData.currentSet._id, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json', 'Authorization': 'Bearer ' + tok },
        body: JSON.stringify({ regulation: regulation })
      });
      var data = await res.json();
      if (data.error) throw new Error(data.error);

      closeModal('modal-sm-edit-set');
      await fetchActiveSemesterSet();
      return data;
    });
  } catch (err) {
    dbToast(err && err.message ? err.message : 'Couldn’t update the semester set. Please try again.', 'error');
  }
}

async function submitSetForApproval(id) {
  var btn = event && event.target ? event.target : document.querySelector('[onclick*="submitSetForApproval"]');

  try {
    await withBtn(btn, {
      busy: 'Submitting for HOD Approval…',
      done: 'Submitted for HOD Approval'
    }, async function() {
      var tok = getToken();
      var res = await fetch('/api/semester-sets/' + id + '/submit', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'Authorization': 'Bearer ' + tok }
      });
      var data = await res.json();
      if (data.error) throw new Error(data.error);
      await fetchActiveSemesterSet();
      return data;
    });
  } catch (err) {
    dbToast('Something went wrong while approving the subject set. Wait a few seconds and try again.', 'error');
  }
}

async function approveSet(id) {
  var btn = event && event.target ? event.target : document.querySelector('[onclick*="approveSet"]');

  try {
    await withBtn(btn, {
      busy: 'HOD Approve Set…',
      done: 'HOD Approve Set'
    }, async function() {
      var tok = getToken();
      var res = await fetch('/api/semester-sets/' + id + '/approve', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'Authorization': 'Bearer ' + tok }
      });
      var data = await res.json();
      if (data.error) throw new Error(data.error);
      await fetchActiveSemesterSet();
      return data;
    });
  } catch (err) {
    dbToast('Unable to lock the subject set right now. Try again, or reload the page if it keeps happening.', 'error');
  }
}

async function lockSet(id) {
  var ok = await smConfirm({
    icon: 'lock',
    title: 'Lock semester set',
    message: 'Once locked, timetable auto-generation can safely run against these approved requirements.',
    confirmText: 'Lock set',
    tone: 'green'
  });
  if (!ok) return;

  var btn = event && event.target ? event.target : document.querySelector('[onclick*="lockSet"]');

  try {
    await withBtn(btn, {
      busy: 'Locking Set for Auto Gen…',
      done: 'Locked Set for Auto Gen'
    }, async function() {
      var tok = getToken();
      var res = await fetch('/api/semester-sets/' + id + '/lock', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'Authorization': 'Bearer ' + tok }
      });
      var data = await res.json();
      if (data.error) throw new Error(data.error);
      await fetchActiveSemesterSet();
      return data;
    });
  } catch (err) {
    dbToast('Unlocking the set for changes didn’t work. Try again, or reload the page if it keeps happening.', 'error');
  }
}

function openAmendSetModal() {
  var reasonEl = document.getElementById('sm-amend-reason');
  if (reasonEl) reasonEl.value = '';
  var titleEl = document.getElementById('sm-amend-title');
  var subEl = document.getElementById('sm-amend-sub');
  var isLocked = _smData.currentSet && _smData.currentSet.status === 'Locked';
  if (titleEl) titleEl.textContent = isLocked ? 'Amend locked set' : 'Revert set to draft';
  if (subEl) subEl.textContent = isLocked ? 'This set is locked for timetable generation' : 'This set is currently approved by HOD';
  openModal('modal-sm-amend');
}

async function submitAmendSet() {
  if (!_smData.currentSet) return;
  var reason = document.getElementById('sm-amend-reason')?.value.trim();
  if (!reason) return showToast('Amendment reason is required', 'warn');

  var btn = event && event.target ? event.target : document.querySelector('[onclick*="submitAmendSet"]');

  try {
    await withBtn(btn, {
      busy: 'Unlocking for Amendment…',
      done: 'Unlocked for Amendment'
    }, async function() {
      var tok = getToken();
      var res = await fetch('/api/semester-sets/' + _smData.currentSet._id + '/amend', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'Authorization': 'Bearer ' + tok },
        body: JSON.stringify({ reason: reason })
      });
      var data = await res.json();
      if (data.error) throw new Error(data.error);

      closeModal('modal-sm-amend');
      await fetchActiveSemesterSet();
      return data;
    });
  } catch (err) {
    dbToast('The subject set wasn’t copied. Check your connection and try again.', 'error');
  }
}

async function openCloneSetModal() {
  var bSel = document.getElementById('sm-clone-batch');
  var ySel = document.getElementById('sm-clone-year');
  var sSel = document.getElementById('sm-clone-sem');
  var srcSel = document.getElementById('sm-clone-source-set');
  var curDept = document.getElementById('sm-filter-dept')?.value;

  if (bSel) {
    bSel.innerHTML = smBuildBatchOptions(_smData.batches);
  }

  // Pre-fill target values from current ribbon filters
  var curBatch = document.getElementById('sm-filter-batch')?.value;
  var curYear = document.getElementById('sm-filter-year')?.value;
  var curSem = document.getElementById('sm-filter-sem')?.value;
  if (curBatch && bSel) bSel.value = curBatch;
  if (curYear && ySel) ySel.value = curYear;
  if (ySel && !ySel.dataset.semSyncBound) {
    ySel.dataset.semSyncBound = '1';
    ySel.addEventListener('change', function () {
      syncSmYearSemPair('sm-clone-year', 'sm-clone-sem');
    });
  }
  syncSmYearSemPair('sm-clone-year', 'sm-clone-sem', curSem);

  // Fetch available sets for this department to offer as source
  if (srcSel) {
    srcSel.innerHTML = '<option value="">Loading available sets...</option>';
    try {
      var tok = getToken();
      var deptQuery = curDept ? ('?deptId=' + encodeURIComponent(curDept)) : '';
      var res = await fetch('/api/semester-sets' + deptQuery, {
        headers: tok ? { 'Authorization': 'Bearer ' + tok } : {}
      });
      var json = await res.json();
      var allSets = Array.isArray(json) ? json : (json?.data || []);

      if (allSets.length === 0) {
        srcSel.innerHTML = '<option value="">No existing sets found in this department</option>';
      } else {
        srcSel.innerHTML = allSets.map(function(s) {
          var isCur = _smData.currentSet && String(_smData.currentSet._id) === String(s._id);
          var subCount = Array.isArray(s.subjects) ? s.subjects.length : 0;
          var dObj = _smData.departments.find(function (d) { return String(d._id) === String(s.deptId); });
          var deptTag = smDeptShortLabel(dObj) || s.deptName || 'Dept';
          var label = deptTag + ' \u00B7 ' + smFmtBatch(s.batch || 'Batch') + ' \u00B7 Year ' + (s.year || '') + ' \u00B7 Sem ' + (s.semester || '') + ' \u00B7 ' + subCount + ' ' + (subCount === 1 ? 'subject' : 'subjects');
          return '<option value="' + escapeHtml(s._id) + '"' + (isCur ? ' selected' : '') + '>' + escapeHtml(label) + '</option>';
        }).join('');

        if (_smData.currentSet && srcSel) {
          srcSel.value = _smData.currentSet._id;
        }
      }
    } catch (e) {
      console.warn('Could not load source sets:', e);
      if (_smData.currentSet) {
        srcSel.innerHTML = '<option value="' + _smData.currentSet._id + '">Current Set (' + _smData.currentSet.batch + ')</option>';
      } else {
        srcSel.innerHTML = '<option value="">Error loading source sets</option>';
      }
    }
  }

  initSmDropdownList([
    { id: 'sm-clone-source-set', kind: 'default', search: false, placeholder: 'Select source set' },
    { id: 'sm-clone-batch', kind: 'batch', search: true, placeholder: 'Select Batch', searchPlaceholder: 'Search batch, year…' },
    { id: 'sm-clone-year', kind: 'year', search: false, placeholder: 'Select Year level' },
    { id: 'sm-clone-sem', kind: 'sem', search: false, placeholder: 'Select Semester' }
  ]);
  openModal('modal-sm-clone');
}

async function submitCloneSet() {
  var srcSel = document.getElementById('sm-clone-source-set');
  var sourceId = srcSel?.value || (_smData.currentSet ? _smData.currentSet._id : null);
  if (!sourceId) {
    return showToast('Please select a valid source set to clone from', 'warn');
  }

  var targetBatch = document.getElementById('sm-clone-batch')?.value;
  var targetYear = document.getElementById('sm-clone-year')?.value;
  var targetSemester = document.getElementById('sm-clone-sem')?.value;

  if (!targetBatch || !targetYear || !targetSemester) {
    return showToast('Target batch, year, and semester are required', 'warn');
  }

  var btn = event && event.target ? event.target : document.querySelector('[onclick*="submitCloneSet"]');

  try {
    await withBtn(btn, {
      busy: 'Cloning Set…',
      done: 'Cloned Set'
    }, async function() {
      var tok = getToken();
      var res = await fetch('/api/semester-sets/' + sourceId + '/clone', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'Authorization': 'Bearer ' + tok },
        body: JSON.stringify({ targetBatch: targetBatch, targetYear: targetYear, targetSemester: targetSemester })
      });
      var data = await res.json();
      if (data.error) throw new Error(data.error);

      closeModal('modal-sm-clone');

    // Switch filters to target
    if (document.getElementById('sm-filter-batch')) document.getElementById('sm-filter-batch').value = targetBatch;
    if (document.getElementById('sm-filter-year')) document.getElementById('sm-filter-year').value = targetYear;
    syncSmYearSemPair('sm-filter-year', 'sm-filter-sem', targetSemester);

    if (typeof SearchableDropdown !== 'undefined') {
      ['sm-filter-batch', 'sm-filter-year', 'sm-filter-sem'].forEach(function(id) {
        SearchableDropdown.sync(id);
      });
    }

    await fetchActiveSemesterSet();
    return data;
    });
  } catch (err) {
    dbToast('The subject set wasn’t deleted. Give it another try.', 'error');
  }
}

async function deleteSemesterSet(id) {
  var ok = await smConfirm({
    icon: 'trash2',
    title: 'Delete semester set',
    message: 'Are you sure you want to delete this semester subject set?',
    confirmText: 'Delete set',
    tone: 'dark'
  });
  if (!ok) return;

  var btn = event && event.target ? event.target : document.querySelector('[onclick*="deleteSemesterSet"]');

  try {
    await withBtn(btn, {
      busy: 'Deleting…',
      done: 'Deleted'
    }, async function() {
      var tok = getToken();
      var res = await fetch('/api/semester-sets/' + id, {
        method: 'DELETE',
        headers: { 'Authorization': 'Bearer ' + tok }
      });
      var data = await res.json();
      if (data.error) throw new Error(data.error);
      await fetchActiveSemesterSet();
      return data;
    });
  } catch (err) {
    dbToast('The subject set wasn’t deleted. Give it another try.', 'error');
  }
}

// ── Account menu (shared sidebar) ── Profile keeps this page's own routing.
if (window.MusterSidebar) window.MusterSidebar.configure({ profile: openUserProfile });
