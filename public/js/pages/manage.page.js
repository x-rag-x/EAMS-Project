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
    'button[onclick*="openAdminModal"]',
    'button[onclick*="saveDayModal"]',
    'button[onclick*="deleteExam"]',
    'button[onclick*="saveExam"]',
    'button[onclick*="deleteYear"]',
    'button[onclick*="saveYear"]',
    'button[onclick*="saveBatch"]',
    'button[onclick*="confirmDeleteCalendarMonth"]',
    'button[onclick*="saveRegulation"]',
    'button[onclick*="addBatchRow"]',
    'button[onclick*="quickAddBatch"]',
    'button[onclick*="addSemesterDateRow"]'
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
        // Fire queued toasts after loader is visually gone
        _toastQueue.forEach(function (a) { dbToast(a[0], a[1], a[2]); });
        _toastQueue = [];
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

  // Dynamic Settings & Tri-State Guard
  fetch('/api/settings/public')
    .then(function (r) { return r.json(); })
    .then(function (pub) {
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
      if (currentUser && !isAdminUser(currentUser)) {
        var pState = pub.pages ? pub.pages.pageManage : 'enabled';
        if (pState === 'hidden') {
          window.location.href = '/teacher';
          return;
        } else if (pState === 'disabled') {
          showPopup({
            title: 'Portal Disabled',
            message: 'Data & Exam Management portal is currently disabled for maintenance.',
            type: 'warn',
            onConfirm: function () { window.location.href = '/home'; }
          });
          return;
        }
      }
      if (pub.models) {
        if (pub.models.modelExams === false) {
          var examNav = document.getElementById('nav-exams');
          if (examNav) examNav.style.display = 'none';
        }
        if (pub.models.modelExportSheet === false) {
          document.querySelectorAll('.btn-export').forEach(function(b){ b.style.display = 'none'; });
        }
      }
    })
    .catch(function (e) { console.warn('Public settings fetch error', e); });

  document.getElementById('tdt-label').textContent = new Date().toLocaleDateString('en-IN',{weekday:'short',day:'numeric',month:'short',year:'numeric'});
  var now = new Date();
  var mSel = document.getElementById('cal-month-sel');
  var yInp = document.getElementById('cal-year-inp');
  if(mSel) mSel.value = now.getMonth() + 1;
  if(yInp) yInp.value = now.getFullYear();
  loadDepts();
  loadOverview();
  loadYears();

  fetchDone = true;
  var urlParams = window.MusterRoute.legacyParams();
  var initialTab = urlParams.get('tab') || urlParams.get('page');
  if (window.PageRoutes) {
    window.PageRoutes.start(); // URL plan 7e: /manage/years, /manage/exam/attendance
  } else if (initialTab && ['overview', 'calendar', 'exam', 'years', 'settings'].indexOf(initialTab) !== -1) {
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
  if (['overview', 'calendar', 'exam', 'years', 'settings', 'subjects'].indexOf(page) === -1) page = 'overview';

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
  if(page==='exam')      { loadExams(); populateExamSel(); populateDeptCheckboxes(); }
  if(page==='years')     loadYears();
  if(page==='settings')  loadManageAdmins();
  if(page==='subjects')  loadSubjectsManager();
  applyManageReadOnlyRestrictions();
}

// OVERVIEW
function loadOverview() {
  var now = new Date(), m = now.getMonth()+1, y = now.getFullYear();
  document.getElementById('ov-month-label').textContent = ['','January','February','March','April','May','June','July','August','September','October','November','December'][m]+' '+y;
  var ovStatsBar = document.getElementById('ov-stats-bar');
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
    if (cont) cont.innerHTML = '<div style="text-align:center;padding:24px;color:var(--tdi);font-size:12px;">No upcoming exams.</div>';
  });
}

function renderUpcomingExams(exams) {
  var cont = document.getElementById('ov-exams-list');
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
      +'<div class="ue-info"><div class="ue-title">'+ex.title+'</div>'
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
function getEffType(doc, dow, day, month, year) {
  if(doc) {
    // Local auto-fill format: has top-level dayType/isWorkingDay
    if(doc._local || doc.dayType) {
      return { type: doc.dayType||'working', working: doc.isWorkingDay!==undefined?doc.isWorkingDay:(doc.dayType!=='leave'), timing: doc.timing||{start:'08:30',end:'16:30'} };
    }
    // DB format: read from details[] array
    if(doc.details && doc.details.length > 0) {
      var yf = (typeof document !== 'undefined' && document.getElementById('cal-year-filter')) ? document.getElementById('cal-year-filter').value : '';
      var det = null;
      if (yf) {
        det = doc.details.find(function(d) { return d.year === yf; });
      }
      if (!det) {
        det = doc.details.find(function(d) { return d.dayType === 'exam'; }) || doc.details.find(function(d) { return d.dayType === 'leave'; }) || doc.details[0];
      }
      var dtype = (det && det.dayType) ? det.dayType : 'working';
      var isWork = (dtype === 'working' || dtype === 'exam' || dtype === 'half-day');
      var tim = (det && det.timing) ? det.timing : {start:'08:30',end:'16:30'};
      return { type: dtype, working: isWork, timing: tim };
    }
    return { type:'working', working:true, timing:{start:'08:30',end:'16:30'} };
  }
  if(dow===0) return { type:'leave', working:false, timing:{start:'08:30',end:'16:30'} };
  if(dow===6){ var sn=getSatOrdinal(day,month,year); var w=(sn%2===0 || sn===5); return { type:w?'working':'leave', working:w, timing:{start:'08:30',end:'16:30'} }; }
  return { type:'working', working:true, timing:{start:'08:30',end:'16:30'} };
}

function renderCalGrid(map, month, year, gridId, readonly) {
  var grid=document.getElementById(gridId); if(!grid) return;
  var today=todayStr(), lastDay=new Date(year,month,0).getDate();
  var firstDow=new Date(year,month-1,1).getDay();
  var offset=(firstDow===0)?6:firstDow-1;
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
      var eff=getEffType(doc,dow,day,month,year);
      cls='cal-cell '+eff.type+(isSun?' sunday':'')+(isSat?' saturday':'')+(ds===today?' today':'')+(readonly?' readonly':'');
      typeLabel=eff.type.charAt(0).toUpperCase()+eff.type.slice(1).replace('-',' ');
      typeLabelColor=eff.working?(eff.type==='exam'?'#b45309':'var(--gK)'):'#dc2626';
      timingStr=(eff.working&&eff.timing&&eff.timing.start)?'<div style="font-size:7.5px;color:var(--tmu);">'+eff.timing.start+'–'+eff.timing.end+'</div>':'';
      
      var examYears = (doc.details || []).filter(function(d){ return d.dayType === 'exam'; }).map(function(d){ return d.year; });
      if(examYears.length > 0){
        yrBadges='<div class="cal-yr-badges">';
        examYears.forEach(function(yr){ yrBadges+='<span class="cal-yr-badge" style="background:#fef3c7;color:#92400e;border:1px solid #fde68a;">Yr '+yr+'</span>'; });
        yrBadges+='</div>';
      } else if(doc.affectedYears&&doc.affectedYears.length>0){
        yrBadges='<div class="cal-yr-badges">';
        doc.affectedYears.forEach(function(yr){ yrBadges+='<span class="cal-yr-badge">'+yr+'</span>'; });
        yrBadges+='</div>';
      }
    }

    var onclick=readonly?'':' onclick="openDayModal(\''+ds+'\')"';
    cells+='<div class="'+cls+'"'+onclick+'>'
      +'<div class="cal-date">'+day+'</div>'
      +'<div class="cal-type-label" style="color:'+typeLabelColor+';">'+typeLabel+'</div>'
      +timingStr+yrBadges+'</div>';
  }
  grid.innerHTML=cells;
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

    var renderMap = {};
    Object.keys(calendarData).forEach(function(k){ renderMap[k]=calendarData[k]; });
    if(yf){
      var fmap={};
      Object.keys(renderMap).forEach(function(k){ var d=renderMap[k];
        var hasYear = false;
        if(d.details && d.details.length > 0) hasYear = d.details.some(function(det){ return det.year === yf; });
  dbToast('Syncing from database…','saving');

        if(!d.details || d.details.length===0 || hasYear) fmap[k]=d;
      });
      renderMap=fmap;
    }
    renderCalGrid(renderMap, m, y, 'cal-grid', false);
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

  document.getElementById('cal-grid').innerHTML='<div style="grid-column:span 7;text-align:center;padding:20px;color:var(--tdi);font-size:16px;">Loading… This may take few seconds.</div>';
  apiCall('GET','/calendar?month='+m+'&year='+y).then(function(days){
    var map={}; (Array.isArray(days)?days:[]).forEach(function(d){ var key=normalizeCalDateKey(d.dateKey || d.date || d); map[key]=d; });
    calendarData=map;
    updateFinalizedBadge(days);
    // Apply year filter
    if(yf){
      var fmap={};
      Object.keys(map).forEach(function(k){ var d=map[k];
        var hasYear = false;
        if(d.details && d.details.length > 0){
          hasYear = d.details.some(function(det){ return det.year === yf; });
        }
        if(!d.details || d.details.length===0 || hasYear) fmap[k]=d;
      });
      map=fmap;
    }
    renderCalGrid(map,m,y,'cal-grid',false);
    updateCalStats(m,y);
    dbToast('Synced successfully','success');
  }).catch(function(){ 
    calendarData = {};
    renderCalGrid({},m,y,'cal-grid',false); 
    updateFinalizedBadge([]); 
    updateCalStats(m,y);
    dbToast('Sync failed','error');
  });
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

    // If year filter is active, check if this day applies to selected year
    if(yf && doc.details && doc.details.length > 0){
      var hasYear = doc.details.some(function(det){ return det.year === yf; });
      if(!hasYear) continue;
    }

    markedCount++;
    var dow=new Date(y, m-1, day).getDay();
    var eff=getEffType(doc,dow,day,m,y);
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
  var yf=document.getElementById('cal-year-filter').value;
  var renderMap={};
  Object.keys(calendarData).forEach(function(k){ renderMap[k]=calendarData[k]; });
  if(yf){
    var fmap={};
    Object.keys(renderMap).forEach(function(k){ var d=renderMap[k];
      var hasYear = false;
      if(d.details && d.details.length > 0) hasYear = d.details.some(function(det){ return det.year === yf; });
      if(!d.details || d.details.length===0 || hasYear) fmap[k]=d;
    });
    renderMap=fmap;
  }
  renderCalGrid(renderMap,m,y,'cal-grid',false);
  updateCalStats(m,y);
  var badge = document.getElementById('cal-finalized-badge');
  if (badge) { badge.innerHTML = '<re-icon icon="file-text"></re-icon> Local Draft'; badge.style.color = '#b45309'; }
  dbToast('Month auto-filled locally and saved to session draft. Click Save Draft or Save & Finalize to push to DB.','success');
}

function clearCalendarDraft(){
  var m=parseInt(document.getElementById('cal-month-sel').value),y=parseInt(document.getElementById('cal-year-inp').value);
  clearCalDraftFromSession(m, y);
  loadCalendar();
  dbToast('Session draft cleared. Synced with DB.','success');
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
  dbToast('Deleting month from DB…','saving');
  apiCall('DELETE','/calendar/month/clear?month='+m+'&year='+y).then(function(r){
    dbToast('Month deleted from DB','success', (r.deletedCount||0)+' days removed');
    loadCalendar();
  }).catch(function(err){
    dbToast('Error: '+(err&&err.message?err.message:'Server error'),'error');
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
  
  dbToast(finalize?'Finalizing month in DB…':'Saving drafts in DB…','saving');
  
  for(var day=1;day<=lastDay;day++){
    var ds=y+'-'+pad2(m)+'-'+pad2(day);
    var doc=calendarData[ds];
    var details;
    if(doc && doc.details && doc.details.length>0){
      details=doc.details;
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

  apiCall('POST', '/calendar/month/save', { month: m, year: y, days: daysToSave, isFinalized: !!finalize })
    .then(function(r){
      clearCalDraftFromSession(m, y);
      dbToast(finalize ? 'Month finalized in DB' : 'Drafts saved in DB', 'success', daysToSave.length + ' days updated');
      loadCalendar();
    })
    .catch(function(err){
      dbToast('Error: ' + (err && err.message ? err.message : 'Error saving month'), 'error');
    });
}

// DAY MODAL
function openDayModal(dateStr){
  var doc=calendarData[dateStr];
  var parts = String(dateStr).split('-');
  var d = new Date(parseInt(parts[0], 10), parseInt(parts[1], 10) - 1, parseInt(parts[2], 10));
  var dows=['Sunday','Monday','Tuesday','Wednesday','Thursday','Friday','Saturday'];
  var mns=['Jan','Feb','Mar','Apr','May','Jun','Jul','Aug','Sep','Oct','Nov','Dec'];
  document.getElementById('dm-title').textContent=dows[d.getDay()]+', '+d.getDate()+' '+mns[d.getMonth()]+' '+d.getFullYear();
  document.getElementById('dm-sub').textContent=dateStr;
  document.getElementById('dm-date').value=dateStr;

  // Extract data — handle both DB format (details[]) and local format (top-level dayType)
  var dt='working', isWork=(d.getDay()!==0), timStart='08:30', timEnd='16:30', notes='', ayrs=[];
  if(doc){
    if(doc._local || doc.dayType){
      // Local auto-fill format
      dt=doc.dayType||'working';
      isWork=doc.isWorkingDay!==undefined?doc.isWorkingDay:(dt!=='leave');
      if(doc.timing){ timStart=doc.timing.start||'08:30'; timEnd=doc.timing.end||'16:30'; }
      notes=(doc.details&&doc.details[0]&&doc.details[0].comments)||'';
    } else if(doc.details && doc.details.length>0){
      // DB format
      var det=doc.details[0];
      dt=det.dayType||'working';
      isWork=(dt==='working'||dt==='exam'||dt==='half-day');
      if(det.timing){ timStart=det.timing.start||'08:30'; timEnd=det.timing.end||'16:30'; }
      notes=det.comments||'';
      // Extract affected years from details
      if(doc.details.length<4){
        ayrs=doc.details.map(function(dd){ return dd.year; });
      }
    }
  } else {
    if(d.getDay()===0){ dt='leave'; isWork=false; }
  }

  _dmWorking=isWork;
  updateDmToggle(_dmWorking);
  selDayType(dt,true);
  document.getElementById('dm-start').value=timStart;
  document.getElementById('dm-end').value=timEnd;
  document.getElementById('dm-notes').value=notes;
  document.querySelectorAll('.dm-yr-cb').forEach(function(cb){ cb.checked=ayrs.includes(cb.value); cb.closest('label').classList.toggle('checked',cb.checked); });
  var allYrCb=document.getElementById('dm-year-all');
  allYrCb.checked=(ayrs.length===0); document.getElementById('dm-yr-all').classList.toggle('checked',ayrs.length===0);
  openModal('day-modal-bg');
}
function updateDmToggle(val){ var t=document.getElementById('dm-toggle'); t.classList.toggle('on',val); document.getElementById('dm-toggle-label').textContent=val?'Yes':'No'; }
function toggleDmWorking(){ _dmWorking=!_dmWorking; updateDmToggle(_dmWorking); }
function selDayType(type,silent){
  _dmDayType=type;
  ['working','leave','exam','half-day'].forEach(function(t){ var el=document.getElementById('dt-'+t); if(el) el.classList.remove('sel'); });
  var el=document.getElementById('dt-'+type); if(el) el.classList.add('sel');
  var warn=document.getElementById('dm-exam-warn'); if(warn) warn.style.display=(type==='exam')?'':'none';
}
function toggleAllYrs(cb){
  document.getElementById('dm-yr-all').classList.toggle('checked',cb.checked);
  if(cb.checked) document.querySelectorAll('.dm-yr-cb').forEach(function(c){ c.checked=false; c.closest('label').classList.remove('checked'); });
}
function saveDayModal(){
  var dateStr=document.getElementById('dm-date').value,notes=document.getElementById('dm-notes').value.trim();
  var timing={start:document.getElementById('dm-start').value,end:document.getElementById('dm-end').value};
  var yrs=[]; if(!document.getElementById('dm-year-all').checked){ document.querySelectorAll('.dm-yr-cb').forEach(function(cb){ if(cb.checked) yrs.push(cb.value); }); }
  if(yrs.length===0) yrs=['I','II','III','IV'];
  var details=yrs.map(function(y){return {year:y,dayType:_dmDayType,comments:notes,timing:timing};});
  var isWorking=(_dmDayType==='working'||_dmDayType==='exam'||_dmDayType==='half-day');
  // Update local calendarData immediately (overwrites auto-gen)
  calendarData[dateStr]={date:dateStr,dayType:_dmDayType,isWorkingDay:isWorking,details:details,timing:timing,_local:true};
  
  var m=parseInt(document.getElementById('cal-month-sel').value),y=parseInt(document.getElementById('cal-year-inp').value);
  // Persist encrypted draft to sessionStorage
  saveCalDraftToSession(m, y);

  // Re-render calendar
  renderCalGrid(calendarData,m,y,'cal-grid',false);
  updateCalStats(m,y);
  var badge = document.getElementById('cal-finalized-badge');
  if (badge) { badge.innerHTML = '<re-icon icon="file-text"></re-icon> Local Draft'; badge.style.color = '#b45309'; }
  closeModal('day-modal-bg');
  dbToast('Day updated in session draft. Click Save Draft or Save & Finalize to push to DB.','success');
}

// EXAMS
function examSubTab(tab){
  document.getElementById('est-dates-panel').style.display=tab==='dates'?'':'none';
  document.getElementById('est-att-panel').style.display=tab==='attendance'?'':'none';
  document.getElementById('est-dates-btn').classList.toggle('act',tab==='dates');
  document.getElementById('est-att-btn').classList.toggle('act',tab==='attendance');
  if(tab==='dates') loadExams();
  if(tab==='attendance'){ populateExamSel(); populateDeptCheckboxes(); }
}
function loadDepts(){
  apiCall('GET','/depts').then(function(d){ 
    deptsData=Array.isArray(d)?d:[]; 
    populateDeptSelectsAll(); 
  }).catch(function(){ dbToast('Failed to load depts','error');});
}
function populateDeptSelectsAll(){
  var sel=document.getElementById('em-dept'); if(!sel) return;
  sel.innerHTML='<option value="">All Departments</option>';
  deptsData.forEach(function(dp){ sel.innerHTML+='<option value="'+dp._id+'">'+dp.name+'</option>'; });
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
  document.getElementById('exams-tbody').innerHTML='<tr><td colspan="10" style="text-align:center;color:var(--tdi);padding:20px;">Loading…</td></tr>';
  apiCall('GET',q).then(function(data){ examsData=Array.isArray(data)?data:[]; renderExamsTable(examsData); }).catch(function(){ document.getElementById('exams-tbody').innerHTML='<tr><td colspan="10" style="text-align:center;color:#dc2626;padding:20px;">Failed to load</td></tr>'; });
}
var typePills={'Internal 1':'<span class="bge bgb">Int 1</span>','Internal 2':'<span class="bge bgp">Int 2</span>',Practicals:'<span class="bge bga">Labs</span>',Semester:'<span class="bge bgr">Sem</span>'};
var statusPills={upcoming:'<span class="bge bgb">Upcoming</span>',ongoing:'<span class="bge bgg">Ongoing</span>',completed:'<span class="bge bggy">Done</span>',cancelled:'<span class="bge bgr">Cancelled</span>'};
function renderExamsTable(exams){
  if(!exams.length){ document.getElementById('exams-tbody').innerHTML='<tr><td colspan="10" style="text-align:center;color:var(--tdi);padding:24px;">No exams. Click <strong>+ Add Exam</strong>.</td></tr>'; return; }
  var html='';
  exams.forEach(function(ex,i){
    var rng=examDates(ex);
    html+='<tr><td class="b">'+(i+1)+'</td><td class="b">'+ex.title+'</td><td>'+(typePills[ex.examType]||ex.examType)+'</td><td><span class="bge bgg">'+ex.semester+'</span></td><td>'+(ex.deptName||'<em style="color:var(--tdi)">All</em>')+'</td><td>'+fmtDate(rng.start)+'</td><td>'+fmtDate(rng.end)+'</td><td style="white-space:nowrap;">'+(ex.timing?ex.timing.start+'–'+ex.timing.end:'—')+'</td><td>'+(statusPills[ex.status]||ex.status)+'</td>'
      +'<td style="white-space:nowrap;">'
      +(isManageReadOnly() ? '' : ('<button class="btn-out btn-xs" onclick="openExamModal(\''+ex.ExamTrackId+'\')" style="margin-right:4px;"><re-icon icon="edit"></re-icon></button>'))
      +'<button style="background:rgba(59,130,246,.08);color:#2563eb;border:1px solid rgba(59,130,246,.2);border-radius:9px;padding:3px 8px;font-size:11px;font-weight:600;cursor:pointer;font-family:\'Poppins\',sans-serif;" onclick="quickViewAtt(\''+ex.ExamTrackId+'\',\''+ex.title+'\')"><re-icon icon="eye"></re-icon>️</button>'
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
    html += '<option value="' + b.batch + '" data-year="' + (b.currentYear||'') + '" data-sem="' + (b.currentSem||'') + '">' + b.batch + ' (Year ' + b.currentYear + ' • Sem ' + b.currentSem + ')</option>';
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

  dbToast('Saving exam & syncing calendar…','saving');
  var deptEl=document.getElementById('em-dept'), deptId=deptEl.value||null, deptName=deptId?deptEl.options[deptEl.selectedIndex].text:'';
  var Dates=[], cur=new Date(start+'T00:00:00'), endD=new Date(end+'T00:00:00');
  while(cur<=endD){ Dates.push(cur.getFullYear()+'-'+pad2(cur.getMonth()+1)+'-'+pad2(cur.getDate())); cur.setDate(cur.getDate()+1); }
  
  apiCall(id?'PUT':'POST',id?'/exams/'+id:'/exams',{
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
    dbToast('Exam saved & calendar updated','success'); 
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
  }).catch(function(err){ dbToast('Error: '+(err&&err.message?err.message:'Server error'),'error'); });
}

async function deleteExam(){
  const ok = await showConfirm('Delete this exam? Calendar exam entries will also be removed.', 'Delete Exam', null, null, { danger: true, confirmText: 'Delete Exam' });
  if (!ok) return;
  var id=document.getElementById('em-id').value;
  dbToast('Deleting exam & syncing calendar…','saving');
  apiCall('DELETE','/exams/'+id).then(function(r){ 
    dbToast('Exam deleted & calendar synced','success'); 
    closeModal('exam-modal-bg'); 
    loadExams(); 
    loadCalendar(); 
  }).catch(function(err){dbToast('Error: '+(err&&err.message?err.message:'Server error'),'error');});
}

// EXAM ATTENDANCE
function populateExamSel(){
  apiCall('GET','/exams/active').then(function(data){
    var exams=Array.isArray(data)?data:[], sel=document.getElementById('ea-exam-sel');
    sel.innerHTML='<option value="">— Select Exam —</option>';
    exams.forEach(function(ex){ var rng=examDates(ex); sel.innerHTML+='<option value="'+ex.ExamTrackId+'">'+ex.title+' ('+fmtDate(rng.start)+' – '+fmtDate(rng.end)+')</option>'; });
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
  if(!deptsData.length){ apiCall('GET','/depts').then(function(d){ deptsData=Array.isArray(d)?d:[]; buildDeptCbs(); }).catch(function(){}); return; }
  buildDeptCbs();
}
function buildDeptCbs(){
  var wrap=document.getElementById('ea-dept-wrap'); if(!wrap) return;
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
  dbToast('Submitting…','saving');
  apiCall('POST','/exam-attendance',{examTrackId:examId,date,hallNo,records:eaStudentList.map(function(s){return{studentTrackId:s.trackId,regNo:s.regNo,name:s.name,deptName:s.deptName,year:s.year,status:s.status};})})
    .then(function(r){ dbToast('Submitted — Hall '+hallNo,'success',eaStudentList.filter(function(s){return s.status==='present';}).length+' present'); clearExamList(); document.getElementById('ea-hall-inp').value=''; loadHallSummary(); }).catch(function(err){dbToast('Error: '+(err&&err.message?err.message:'Server error'),'error');});
}
function loadHallSummary(){
  var examId=document.getElementById('ea-exam-sel').value, date=document.getElementById('ea-date-sel').value||todayStr();
  if(!examId) return;
  apiCall('GET','/exam-attendance/halls-today?examTrackId='+examId+'&date='+date).then(function(halls){ renderHallSummary(Array.isArray(halls)?halls:[]); }).catch(function(){});
}
function renderHallSummary(halls){
  var tbody=document.getElementById('hall-summary-tbody');
  if(!halls.length){tbody.innerHTML='<tr><td colspan="8" style="text-align:center;color:var(--tdi);padding:16px;font-size:12px;">No submissions yet.</td></tr>';return;}
  var html='';
  halls.forEach(function(h){ var t=h.markedAt?new Date(h.markedAt).toLocaleTimeString('en-IN',{hour:'2-digit',minute:'2-digit'}):'—'; html+='<tr><td class="b">'+h.hallNo+'</td><td class="b">'+h.teacherName+'</td><td>'+(h.examTitle||'—')+'</td><td>'+fmtDate(h.date)+'</td><td><strong style="color:var(--gK);">'+h.totalPresent+'</strong></td><td><strong style="color:#dc2626;">'+h.totalAbsent+'</strong></td><td>'+t+'</td><td><button class="btn-out btn-xs" onclick="viewHallAtt(\''+h._id+'\')"><re-icon icon="eye"></re-icon>️</button></td></tr>'; });
  tbody.innerHTML=html;
}
function viewHallAtt(id){
  apiCall('GET','/exam-attendance/'+id).then(function(r){ if(!r){showToast('Failed','warn');return;} document.getElementById('vam-title').textContent='Hall '+r.hallNo; document.getElementById('vam-sub').textContent=r.examTitle+' — '+fmtDate(r.date); document.getElementById('vam-meta').innerHTML='<span><re-icon icon="teacher"></re-icon> <strong>'+r.teacherName+'</strong></span><span><re-icon icon="building2"></re-icon> '+r.hallNo+'</span><span><re-icon icon="calendar"></re-icon> '+fmtDate(r.date)+'</span>'; var tb=document.getElementById('vam-tbody'); tb.innerHTML=''; r.records.forEach(function(rec,i){ tb.innerHTML+='<tr><td class="b">'+(i+1)+'</td><td class="b">'+rec.regNo+'</td><td>'+rec.name+'</td><td>'+rec.deptName+'</td><td>'+rec.year+'</td><td>'+(rec.status==='present'?'<span class="bge bgg">Present</span>':'<span class="bge bgr">Absent</span>')+'</td></tr>'; }); document.getElementById('vam-present-total').innerHTML = '<re-icon icon="check"></re-icon> Present: '+r.totalPresent; document.getElementById('vam-absent-total').innerHTML = '<re-icon icon="x"></re-icon> Absent: '+r.totalAbsent; openModal('view-att-bg'); }).catch(function(){showToast('Server error','warn');});
}
function quickViewAtt(examId,title){ examSubTab('attendance'); setTimeout(function(){ document.getElementById('ea-exam-sel').value=examId; onExamSelChange(); },100); }

// MANAGE ADMINS (SETTINGS)
var _teachersForAdminList = [];

function loadTeachersForAdminModal(){
  var sel = document.getElementById('am-teacher-select');
  if(!sel) return;
  sel.innerHTML = '<option value="">-- Loading Teachers… --</option>';
  apiCall('GET', '/teachers').then(function(data){
    _teachersForAdminList = Array.isArray(data) ? data : (data && Array.isArray(data.data) ? data.data : []);
    var optHtml = '<option value="">-- Choose Teacher to Grant Access --</option>';
    _teachersForAdminList.forEach(function(t){
      optHtml += '<option value="' + t._id + '" data-name="' + escapeHtml(t.name||t.fullName||'') + '" data-user="' + escapeHtml(t.username||'') + '" data-email="' + escapeHtml(t.email||'') + '" data-dept="' + escapeHtml(t.dept||t.department||'') + '">' + escapeHtml(t.name||t.fullName||'Teacher') + ' (' + escapeHtml(t.dept||t.department||'Faculty') + ') - @' + escapeHtml(t.username||'') + '</option>';
    });
    sel.innerHTML = optHtml;
  }).catch(function(err){
    console.error('[loadTeachers error]:', err);
    sel.innerHTML = '<option value="">-- Could not load teachers --</option>';
  });
}

function onAdminTeacherSelect(){
  var sel = document.getElementById('am-teacher-select');
  var opt = sel ? sel.options[sel.selectedIndex] : null;
  var prevCard = document.getElementById('am-teacher-preview');
  if(opt && opt.value){
    document.getElementById('am-teacher-id').value = opt.value;
    document.getElementById('am-prev-name').textContent = opt.getAttribute('data-name') || '';
    document.getElementById('am-prev-user').textContent = '@' + (opt.getAttribute('data-user') || '');
    document.getElementById('am-prev-dept').textContent = opt.getAttribute('data-dept') || 'Faculty';
    document.getElementById('am-prev-email').textContent = opt.getAttribute('data-email') || '—';
    if(prevCard) prevCard.style.display = 'block';
  } else {
    document.getElementById('am-teacher-id').value = '';
    if(prevCard) prevCard.style.display = 'none';
  }
}

function loadManageAdmins(){
  var container = document.getElementById('manage-admins-list');
  if (!container) return;
  container.innerHTML='<div style="text-align:center;padding:20px;color:var(--tdi);font-size:12px;">Loading…</div>';
  apiCall('GET','/manage-admins').then(function(data){
    var admins=Array.isArray(data) ? data : (data && Array.isArray(data.data) ? data.data : []);
    if(!admins.length){
      container.innerHTML='<div style="text-align:center;padding:24px;color:var(--tdi);font-size:12px;">No manage portal admins added yet. Use the "+ Add Admin" button above to grant portal access to faculty members.</div>';
      return;
    }
    var html='<div style="display:flex;flex-direction:column;gap:10px;">';
    admins.forEach(function(a){
      var permsHtml=(a.permissions||[]).map(function(p){ return '<span class="perm-chip">'+escapeHtml(p)+'</span>'; }).join('');
      var roleBadge = a.isFullAdmin
        ? '<span class="bge bgp" style="background:#fef3c7;color:#92400e;border:1px solid #fde68a;"><re-icon icon="shield"></re-icon> Full Admin</span>'
        : (a.type === 'teacher' ? '<span class="bge" style="background:#eff6ff;color:#1d4ed8;border:1px solid #bfdbfe;"><re-icon icon="teacher"></re-icon> Faculty (' + escapeHtml(a.department || 'Staff') + ')</span>' : '<span class="bge bgp"><re-icon icon="user"></re-icon> Custom Admin</span>');
      var statusPill=a.active!==false?'<span class="bge bgg">Active</span>':'<span class="bge bgr">Inactive</span>';
      var safeName = escapeHtml(a.name || 'Admin');
      var safeUsername = escapeHtml(a.username || '');
      var safeEmail = a.email ? ' · ' + escapeHtml(a.email) : '';
      var safeId = escapeHtml(a._id || a.grantId || a.teacherId);

      var actionBtnHtml = a.isFullAdmin
        ? '<span style="font-size:10px;color:var(--tmu);padding:3px 7px;border-radius:4px;background:var(--bg3);border:1px solid var(--brl);">Full Access</span>'
        : '<button class="btn-out btn-xs" style="color:#dc2626;border-color:#fca5a5;" onclick="deleteManageAdminDirect(\''+safeId+'\',\''+safeName.replace(/'/g,"\\'")+'\')"><re-icon icon="trash2"></re-icon> Revoke</button>';

      html+='<div class="admin-card">'
        +'<div class="admin-av" style="' + (a.type==='teacher'?'background:linear-gradient(135deg,#3b82f6,#1d4ed8);':'') + '">'+(safeName[0]||'A').toUpperCase()+'</div>'
        +'<div class="admin-info">'
          +'<div class="admin-name" style="display:flex;align-items:center;gap:6px;flex-wrap:wrap;">'+safeName+' '+roleBadge+' '+statusPill+'</div>'
          +'<div class="admin-user">@'+safeUsername+safeEmail+'</div>'
          +'<div style="margin-top:4px;">'+permsHtml+'</div>'
        +'</div>'
        +'<div style="display:flex;flex-direction:column;gap:5px;align-items:flex-end;">'
          + actionBtnHtml
          +'<div style="font-size:9.5px;color:var(--tdi);">'+(a.addedBy ? 'Added by ' + escapeHtml(a.addedBy) : '')+'</div>'
        +'</div>'
        +'</div>';
    });
    html+='</div>';
    container.innerHTML=html;
  }).catch(function(err){
    console.error('[loadManageAdmins error]:', err);
    container.innerHTML='<div style="text-align:center;padding:20px;color:#dc2626;font-size:12px;">Failed to load: ' + escapeHtml(err && err.message ? err.message : 'Server error') + '</div>';
  });
}

function openAdminModal(){
  document.getElementById('am-title').textContent='Grant Manage Access';
  document.getElementById('am-teacher-id').value='';
  var prevCard = document.getElementById('am-teacher-preview');
  if(prevCard) prevCard.style.display = 'none';
  document.querySelectorAll('#am-perms-wrap input').forEach(function(cb){ cb.checked=true; cb.closest('label').classList.add('checked'); });
  loadTeachersForAdminModal();
  openModal('admin-modal-bg');
}

function saveManageAdmin(){
  var teacherId=document.getElementById('am-teacher-id').value;
  if(!teacherId){
    showToast('Please select a faculty member from the list','warn');
    return;
  }
  var perms=[]; 
  document.querySelectorAll('#am-perms-wrap input').forEach(function(cb){ if(cb.checked) perms.push(cb.value); });
  if(!perms.length){
    showToast('Please select at least one permission module','warn');
    return;
  }

  dbToast('Granting access…','saving');
  apiCall('POST','/manage-admins',{ teacherId: teacherId, permissions: perms })
    .then(function(r){ 
      dbToast('Manage access granted','success'); 
      closeModal('admin-modal-bg'); 
      loadManageAdmins(); 
    })
    .catch(function(err){
      dbToast('Error: '+(err&&err.message?err.message:'Server error'),'error');
    });
}

function deleteManageAdmin(){
  var id=document.getElementById('am-id').value;
  deleteManageAdminDirect(id, 'this admin');
}

async function deleteManageAdminDirect(id, name){
  const ok = await showConfirm('Remove / revoke manage portal access for ' + name + '?', 'Revoke Manage Access', null, null, { danger: true, confirmText: 'Revoke Access' });
  if (!ok) return;
  dbToast('Removing…','saving');
  apiCall('DELETE','/manage-admins/'+id).then(function(r){ 
    dbToast('Access removed','success'); 
    closeModal('admin-modal-bg'); 
    loadManageAdmins(); 
  }).catch(function(err){
    dbToast('Error: '+(err&&err.message?err.message:'Server error'),'error');
  });
}

// init perm checkboxes toggle behavior
document.querySelectorAll('#am-perms-wrap .dept-cb-wrap').forEach(function(lbl){
  var cb=lbl.querySelector('input'); if(cb) cb.addEventListener('change',function(){ lbl.classList.toggle('checked',cb.checked); });
});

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
  apiCall('GET', '/year/regulations').then(function(data) {
    regulationsData = Array.isArray(data) ? data : [];
    renderRegulationsTable();
  }).catch(function(err) {
    console.error('Error loading regulations:', err);
    var tbody = document.getElementById('regulations-tbody');
    if (tbody) tbody.innerHTML = '<tr><td colspan="5" style="text-align:center;color:#dc2626;padding:18px;">Failed to load regulations.</td></tr>';
  });
}

function renderRegulationsTable() {
  var tbody = document.getElementById('regulations-tbody');
  if (!tbody) return;
  if (!regulationsData.length) {
    tbody.innerHTML = '<tr><td colspan="6" style="text-align:center;color:var(--tdi);padding:18px;">No curriculum regulations configured. Click <strong>+ Add Regulation</strong>.</td></tr>';
    return;
  }
  var html = '';
  regulationsData.forEach(function(r) {
    var minAttVal = (r.minAttendance !== undefined && r.minAttendance !== null) ? r.minAttendance : 75;
    html += '<tr>';
    html += '<td><span class="yr-badge yr-badge-I" style="font-weight:700;">' + escapeHtml(r.code || '—') + '</span></td>';
    html += '<td><strong>' + escapeHtml(r.name || ('Regulation ' + r.code)) + '</strong></td>';
    html += '<td>' + escapeHtml(r.year || r.code || '—') + '</td>';
    html += '<td><span class="bge bgg" style="font-weight:700;">' + minAttVal + '%</span></td>';
    html += '<td>' + (r.isDefault ? '<span class="status-badge status-published">● Default</span>' : '<span style="color:var(--tmu);font-size:12px;">Active</span>') + '</td>';
    html += '<td>';
    html += '<button class="btn-out btn-xs" style="color:var(--red,#dc2626);border-color:rgba(220,38,38,0.3);" onclick="deleteRegulation(\'' + escapeHtml(r.code || '') + '\')"><re-icon icon="trash2"></re-icon> Delete</button>';
    html += '</td>';
    html += '</tr>';
  });
  tbody.innerHTML = html;
}

function openRegulationModal() {
  document.getElementById('reg-code-inp').value = '';
  document.getElementById('reg-name-inp').value = '';
  var minAttInp = document.getElementById('reg-minatt-inp');
  if (minAttInp) minAttInp.value = 75;
  document.getElementById('reg-default-chk').checked = false;
  openModal('reg-modal-bg');
}

function saveRegulation() {
  var code = document.getElementById('reg-code-inp').value.trim();
  var name = document.getElementById('reg-name-inp').value.trim();
  var minAtt = parseInt(document.getElementById('reg-minatt-inp')?.value, 10) || 75;
  var isDefault = document.getElementById('reg-default-chk').checked;

  if (!code) { showToast('Regulation Code / Year is required', 'warn'); return; }
  if (!name) name = 'Regulation ' + code;

  dbToast('Saving regulation…', 'saving');
  apiCall('POST', '/year/regulations', { code: code, name: name, year: code, isDefault: isDefault, minAttendance: minAtt })
    .then(function(res) {
      dbToast('Regulation saved', 'success');
      closeModal('reg-modal-bg');
      loadRegulations();
    }).catch(function(err) {
      dbToast('Error: ' + (err && err.message ? err.message : 'Server error'), 'error');
    });
}

async function deleteRegulation(code) {
  const ok = await showConfirm('Are you sure you want to delete Regulation ' + code + '?', 'Delete Regulation', null, null, { danger: true, confirmText: 'Delete Regulation' });
  if (!ok) return;
  dbToast('Deleting regulation…', 'saving');
  apiCall('DELETE', '/year/regulations/' + encodeURIComponent(code))
    .then(function() {
      dbToast('Regulation deleted', 'success');
      loadRegulations();
    }).catch(function(err) {
      dbToast('Error: ' + (err && err.message ? err.message : 'Server error'), 'error');
    });
}

// Load / Render
function loadYears() {
  loadRegulations();
  apiCall('GET', '/year').then(function(data) {
    yearsData = Array.isArray(data) ? data : [];
    populateExamFilterAcYears();
    renderCurrentYear();
    renderYearsTable();
  }).catch(function(err) {
    console.error('Error loading academic years:', err);
    var cont = document.getElementById('current-year-display');
    if (cont) cont.innerHTML = '<div style="text-align:center;color:#dc2626;padding:20px;font-size:12px;">Failed to load academic years.</div>';
    var tbody = document.getElementById('years-tbody');
    if (tbody) tbody.innerHTML = '<tr><td colspan="6" style="text-align:center;color:#dc2626;padding:24px;">Failed to load academic years.</td></tr>';
  });
}

function renderCurrentYear() {
  var cont = document.getElementById('current-year-display');
  if (!cont) return;
  var currentYear = yearsData.find(function(y) { return y.isCurrent; });
  if (!currentYear) {
    cont.innerHTML = '<div style="text-align:center;color:var(--tdi);padding:24px 16px;font-size:13px;">No active academic year set. Click <strong style="color:var(--gD);cursor:pointer;" onclick="openYearModal(null)">+ Add Academic Year</strong> to configure one.</div>';
    return;
  }
  
  var html = '<div style="background:var(--gLt);border:2px solid var(--gM);border-radius:12px;padding:16px;">';
  html += '<div style="font-size:20px;font-weight:800;color:var(--gD);margin-bottom:12px;"><re-icon icon="book-open"></re-icon> ' + (currentYear.academicYear || '—') + '</div>';
  html += '<div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(210px,1fr));gap:12px;">';
  (currentYear.batches || []).forEach(function(b) {
    var idx = ROMAN_ORDER.indexOf(b.currentSem);
    var pct = idx >= 0 ? Math.round(((idx + 1) / ROMAN_ORDER.length) * 100) : 0;
    html += '<div class="yr-batch-card">';
    html += '<div style="display:flex;align-items:center;justify-content:space-between;margin-bottom:8px;">';
    html += '<div style="font-size:13px;font-weight:700;color:var(--td);">' + b.batch + '</div>';
    html += '<span class="yr-badge yr-badge-' + b.currentYear + '">Year ' + b.currentYear + '</span>';
    html += '</div>';
    html += '<div style="font-size:11px;color:var(--tmu);">Semester ' + b.currentSem + ' of VIII</div>';
    html += '<div class="yr-progress-track"><div class="yr-progress-fill" style="width:' + pct + '%;"></div></div>';
    html += '<button class="btn-out btn-xs" style="margin-top:10px;" onclick="openBatchModal(\'' + currentYear._id + '\',\'' + b.batchTrackId + '\',\'' + b.batch + '\',\'' + b.currentYear + '\',\'' + b.currentSem + '\')"><re-icon icon="edit"></re-icon> Edit</button>';
    html += '</div>';
  });
  html += '</div></div>';
  cont.innerHTML = html;
}

function renderYearsTable() {
  var tbody = document.getElementById('years-tbody');
  if (!tbody) return;
  if (!yearsData.length) {
    tbody.innerHTML = '<tr><td colspan="6" style="text-align:center;color:var(--tdi);padding:24px;">No academic years configured. Click <strong>+ Add Academic Year</strong>.</td></tr>';
    return;
  }

  var sorted = yearsData.slice().sort(function(a, b) {
    var ac = a.isCurrent ? 1 : 0, bc = b.isCurrent ? 1 : 0;
    if (ac !== bc) return bc - ac;
    return (b.academicYear || '').localeCompare(a.academicYear || '');
  });

  var html = '';
  sorted.forEach(function(y) {
    var batchPills = (y.batches || []).map(function(b) {
      return '<span class="yr-batch-pill">' + escapeHtml(b.batch) + '<span class="yr-badge yr-badge-' + escapeHtml(b.currentYear) + '" style="padding:1px 6px;">' + escapeHtml(b.currentYear) + '·' + escapeHtml(b.currentSem) + '</span></span>';
    }).join('');
    var currentBadge = y.isCurrent ? '<span class="bge bgg"><re-icon icon="flag"></re-icon> Current</span>' : '<span class="bge bggy">—</span>';
    var createdAt = y.createdAt ? fmtDate(y.createdAt.split('T')[0]) : '—';
    html += '<tr class="' + (y.isCurrent ? 'yr-row-current' : '') + '"><td class="b">' + escapeHtml(y.academicYear) + '</td><td>' + batchPills + '</td><td>' + currentBadge + '</td><td>' + escapeHtml(y.createdBy || '—') + '</td><td>' + createdAt + '</td>';
    html += '<td style="white-space:nowrap;">';
    if (isManageReadOnly()) {
      html += '—';
    } else {
      html += '<button class="btn-out btn-xs" onclick="openYearModal(\'' + y._id + '\')" style="margin-right:4px;"><re-icon icon="edit"></re-icon></button>';
      if (!y.isCurrent) html += '<button class="btn-danger btn-xs" onclick="setYearAsCurrent(\'' + y._id + '\')">Set Current</button>';
    }
    html += '</td></tr>';
  });
  tbody.innerHTML = html;
}

// Add / Edit Academic Year modal
function openYearModal(yearId) {
  document.getElementById('ym-title').innerHTML = yearId ? '<re-icon icon="book-open"></re-icon> Edit Academic Year' : '<re-icon icon="book-open"></re-icon> Add Academic Year';
  document.getElementById('ym-sub').textContent = yearId ? 'Update year and batch configurations' : 'Create a new academic year with batch configurations';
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

  var html = '<div class="batch-row" id="' + rowId + '" style="background:var(--gP);border:1.5px solid var(--br);border-radius:10px;padding:12px;position:relative;margin-bottom:8px;">';
  html += '<button type="button" onclick="removeSemesterDateRow(\'' + rowId + '\')" style="position:absolute;top:8px;right:8px;width:22px;height:22px;border-radius:50%;background:rgba(239,68,68,.08);border:1px solid rgba(239,68,68,.2);color:#dc2626;cursor:pointer;font-size:12px;display:flex;align-items:center;justify-content:center;"><re-icon icon="x"></re-icon></button>';

  html += '<div style="padding-right:30px;margin-bottom:9px;"><span class="batch-preview">Semester Info</span></div>';

  html += '<div style="display:grid;grid-template-columns:1fr 1fr 1fr 1fr;gap:10px;">';
  html += '<div class="fg"><label class="fl">Year</label>';
  html += '<select class="fc2 sem-year" data-id="' + rowId + '" onchange="onSemYearChange(\'' + rowId + '\')">';
  html += '<option value="">— Select —</option>';
  ['I', 'II', 'III', 'IV'].forEach(function(y) {
    html += '<option value="' + y + '"' + (y === year ? ' selected' : '') + '>Year ' + y + '</option>';
  });
  html += '</select></div>';

  html += '<div class="fg"><label class="fl">Semester</label>';
  html += '<select class="fc2 sem-semester" data-id="' + rowId + '"></select></div>';

  html += '<div class="fg"><label class="fl">Start Date</label>';
  html += '<input type="date" class="fc2 sem-start" data-id="' + rowId + '" value="' + (startDate || '') + '"></div>';

  html += '<div class="fg"><label class="fl">End Date</label>';
  html += '<input type="date" class="fc2 sem-end" data-id="' + rowId + '" value="' + (endDate || '') + '"></div>';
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
    html += '<option value="' + s + '"' + (s === selectedSem ? ' selected' : '') + '>Semester ' + s + '</option>';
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
  var count = container.querySelectorAll('.batch-row').length;
  var countEl = document.getElementById('ym-sem-count');
  if (countEl) countEl.textContent = count + (count === 1 ? ' semester' : ' semesters');
}

function collectSemesterDates() {
  var container = document.getElementById('ym-semester-rows');
  if (!container) return [];

  var rows = container.querySelectorAll('.batch-row');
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

  var html = '<div class="batch-row" id="' + rowId + '" style="background:var(--gP);border:1.5px solid var(--br);border-radius:10px;padding:12px;position:relative;">';
  html += '<button type="button" onclick="removeBatchRow(\'' + rowId + '\')" style="position:absolute;top:8px;right:8px;width:22px;height:22px;border-radius:50%;background:rgba(239,68,68,.08);border:1px solid rgba(239,68,68,.2);color:#dc2626;cursor:pointer;font-size:12px;display:flex;align-items:center;justify-content:center;"><re-icon icon="x"></re-icon></button>';

  html += '<div style="padding-right:30px;margin-bottom:9px;"><span class="batch-preview">Incomplete</span></div>';

  html += '<div style="display:grid;grid-template-columns:1fr 1fr;gap:10px;margin-bottom:8px;">';
  html += '<div class="fg"><label class="fl">Batch Track ID <span style="color:#dc2626;">*</span></label>';
  html += '<input type="text" class="fc2 batch-trackid" placeholder="TR-BATCH-2630" value="' + (trackId || '') + '" oninput="validateYearForm();updateBatchPreview(this)"></div>';
  html += '<div class="fg"><label class="fl">Batch <span style="color:#dc2626;">*</span></label>';
  html += '<input type="text" class="fc2 batch-name" placeholder="2026-2030" value="' + (batch || '') + '" oninput="validateYearForm();autoBatchTrackId(this);updateBatchPreview(this)"></div>';
  html += '</div>';

  html += '<div style="display:grid;grid-template-columns:1fr 1fr 1fr;gap:10px;">';
  html += '<div class="fg"><label class="fl">Current Year <span style="color:#dc2626;">*</span></label>';
  html += '<select class="fc2 batch-year" onchange="onBatchYearChange(this)">';
  html += '<option value="">— Select —</option>';
  ['I', 'II', 'III', 'IV'].forEach(function(y) {
    html += '<option value="' + y + '"' + (y === year ? ' selected' : '') + '>Year ' + y + '</option>';
  });
  html += '</select></div>';

  html += '<div class="fg"><label class="fl">Current Semester <span style="color:#dc2626;">*</span></label>';
  html += '<select class="fc2 batch-sem"></select></div>';

  html += '<div class="fg"><label class="fl">Regulation</label>';
  html += '<select class="fc2 batch-regulation">';
  html += '<option value="">— Default —</option>';
  var regs = (regulationsData && regulationsData.length) ? regulationsData : [{ code: '2021', name: 'Regulation 2021' }, { code: '2025', name: 'Regulation 2025' }];
  regs.forEach(function(r) {
    var rCode = r.code || r;
    var rName = r.name || ('Regulation ' + rCode);
    html += '<option value="' + rCode + '"' + (String(rCode) === String(regulation) ? ' selected' : '') + '>' + rName + '</option>';
  });
  html += '</select></div>';
  html += '</div></div>';

  container.insertAdjacentHTML('beforeend', html);

  var row = document.getElementById(rowId);
  populateSemOptions(row.querySelector('.batch-sem'), year, sem);
  row.querySelector('.batch-sem').setAttribute('onchange', 'validateYearForm();updateBatchPreview(this)');
  updateBatchPreview(row);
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
    checkEl.innerHTML = '<re-icon icon="check"></re-icon> Looks good';
  }

  var batchRows = document.querySelectorAll('.batch-row');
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

  dbToast('Saving…', 'saving');
  var payload = {
    academicYear: acadYear,
    batches: batches,
    regulations: regulationsData,
    semesterDates: semesterDates,
    isCurrent: _ymCurrent
  };
  apiCall(id ? 'PUT' : 'POST', id ? '/year/' + id : '/year', payload)
    .then(function(r) {
      dbToast('Year saved', 'success');
      closeModal('year-modal-bg');
      loadYears();
    }).catch(function(err) { dbToast('Error: ' + (err&&err.message?err.message:'Server error'), 'error'); });
}

async function deleteYear() {
  const ok = await showConfirm('Delete this academic year? This will also remove configured batches.', 'Delete Academic Year', null, null, { danger: true, confirmText: 'Delete Year' });
  if (!ok) return;
  var id = document.getElementById('ym-id').value;
  dbToast('Deleting…', 'saving');
  apiCall('DELETE', '/year/' + id)
    .then(function(r) {
      dbToast('Year deleted', 'success');
      closeModal('year-modal-bg');
      loadYears();
    }).catch(function(err) { dbToast('Error: ' + (err&&err.message?err.message:'Server error'), 'error'); });
}

async function setYearAsCurrent(yearId) {
  const ok = await showConfirm('Set this as the current academic year?', 'Set Current Academic Year', null, null, { confirmText: 'Set as Current' });
  if (!ok) return;
  dbToast('Updating…', 'saving');
  apiCall('PUT', '/year/' + yearId, { isCurrent: true })
    .then(function(r) {
      dbToast('Current year updated', 'success');
      loadYears();
    }).catch(function(err) { dbToast('Error: ' + (err&&err.message?err.message:'Server error'), 'error'); });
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
  dbToast('Saving…', 'saving');
  apiCall('PUT', '/year/' + yearId, { batches: updatedBatches })
    .then(function(r) {
      dbToast('Batch updated', 'success');
      closeModal('batch-modal-bg');
      loadYears();
    }).catch(function(err) { dbToast('Error: ' + (err&&err.message?err.message:'Server error'), 'error'); });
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
  }
}

async function loadSmMasterData() {
  try {
    var tok = getToken();
    var headers = tok ? { 'Authorization': 'Bearer ' + tok } : {};

    // Regulations
    var regRes = await fetch('/api/settings/curriculum-regulations', { headers: headers });
    var regJson = await regRes.json();
    _smData.regulations = Array.isArray(regJson) ? regJson : (regJson?.data || [{ code: '2021' }, { code: '2025' }]);

    // Departments
    var deptRes = await fetch('/api/departments', { headers: headers });
    var deptJson = await deptRes.json();
    _smData.departments = Array.isArray(deptJson) ? deptJson : (deptJson?.data || []);

    // Batches
    var batchRes = await fetch('/api/year/academic-years', { headers: headers });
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

function populateSmFilters() {
  var regSel = document.getElementById('sm-filter-reg');
  var deptSel = document.getElementById('sm-filter-dept');
  var batchSel = document.getElementById('sm-filter-batch');

  if (regSel && (!regSel.options.length || regSel.options.length <= 1)) {
    regSel.innerHTML = _smData.regulations.map(function(r) {
      var code = r.code || r;
      var name = r.name ? code + ' - ' + r.name : code;
      return '<option value="' + escapeHtml(code) + '" data-badge="' + escapeHtml(code) + '">' + escapeHtml(name) + '</option>';
    }).join('');
  }

  if (deptSel && (!deptSel.options.length || deptSel.options.length <= 1)) {
    deptSel.innerHTML = _smData.departments.map(function(d) {
      var dCode = d.code || d.shortCode || '';
      return '<option value="' + escapeHtml(d._id) + '" data-badge="' + escapeHtml(dCode) + '">' + escapeHtml(d.name || d.code) + '</option>';
    }).join('');
  }

  if (batchSel && (!batchSel.options.length || batchSel.options.length <= 1)) {
    batchSel.innerHTML = _smData.batches.map(function(b) {
      return '<option value="' + escapeHtml(b) + '" data-badge="' + escapeHtml(b) + '">' + escapeHtml(b) + '</option>';
    }).join('');
  }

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
    container.innerHTML = '<div style="text-align:center;padding:48px;background:#fff;border-radius:12px;color:var(--tmu);">Select department, batch, and semester above.</div>';
    return;
  }

  container.innerHTML = '<div style="text-align:center;padding:48px;background:#fff;border-radius:12px;color:var(--tmu);">Loading semester subject set…</div>';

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
    container.innerHTML = '<div style="text-align:center;padding:48px;color:#dc2626;">Error loading semester set: ' + escapeHtml(err.message) + '</div>';
  }
}

function renderEmptySetState(deptId, batch, year, semester) {
  var container = document.getElementById('sm-active-set-container');
  if (!container) return;
  var deptObj = _smData.departments.find(function(d) { return String(d._id) === String(deptId); });
  var dName = deptObj ? (deptObj.name || deptObj.code) : 'Department';

  container.innerHTML =
    '<div class="card" style="text-align:center;padding:54px 20px;">' +
    '  <div style="font-size:36px;margin-bottom:10px;">📚</div>' +
    '  <h3 style="font-size:17px;font-weight:700;margin:0 0 6px 0;">No Semester Subject Set Configured</h3>' +
    '  <p style="font-size:13px;color:var(--tmu);max-width:520px;margin:0 auto 18px auto;">' +
    '    No semester set exists yet for <b>' + escapeHtml(dName) + '</b> (' + escapeHtml(batch) + ' Year ' + escapeHtml(year) + ' Sem ' + escapeHtml(semester) + '). ' +
    '    Create a set or clone from an existing term to start timetable planning.' +
    '  </p>' +
    '  <div style="display:flex;justify-content:center;gap:10px;">' +
    '    <button class="btn-pri" onclick="openNewSetModal()"><re-icon icon="plus" size="13"></re-icon> Create New Set</button>' +
    '    <button class="btn-out" onclick="openCloneSetModal()"><re-icon icon="copy" size="13"></re-icon> Clone from Previous</button>' +
    '  </div>' +
    '</div>';
}

function renderActiveSetEditor(set, capacity) {
  var container = document.getElementById('sm-active-set-container');
  if (!container || !set) return;

  var statusCls = set.status === 'Locked' ? 'green' : (set.status === 'HOD_Approved' ? 'purple' : (set.status === 'Submitted' ? 'orange' : 'amber'));
  var isLocked = set.status === 'Locked';
  var isApproved = set.status === 'HOD_Approved' || isLocked;
  var isSubmitted = set.status === 'Submitted' || isApproved;
  var isDraft = set.status === 'Draft';

  var subjects = Array.isArray(set.subjects) ? set.subjects : [];
  var capText = capacity ? capacity.summaryText : (subjects.length + ' subjects');
  var capColor = capacity && capacity.isOverCapacity ? '#dc2626' : '#15803d';

  // Action Buttons
  var actionButtons = '';
  if (isDraft) {
    actionButtons =
      '<button class="btn-pri btn-sm" onclick="submitSetForApproval(\'' + set._id + '\')"><re-icon icon="send" size="12"></re-icon> Submit for HOD Approval</button> ' +
      '<button class="btn-out btn-sm" onclick="openAddSubjectModal()"><re-icon icon="plus" size="12"></re-icon> Add Subject</button> ' +
      '<button class="btn-out btn-sm" style="color:#dc2626;" onclick="deleteSemesterSet(\'' + set._id + '\')"><re-icon icon="trash2" size="12"></re-icon> Delete</button>';
  } else if (set.status === 'Submitted') {
    actionButtons =
      '<button class="btn-pri btn-sm" style="background:#7e22ce;" onclick="approveSet(\'' + set._id + '\')"><re-icon icon="check" size="12"></re-icon> HOD Approve Set</button> ' +
      '<button class="btn-out btn-sm" onclick="openAddSubjectModal()"><re-icon icon="plus" size="12"></re-icon> Add Subject</button>';
  } else if (set.status === 'HOD_Approved') {
    actionButtons =
      '<button class="btn-pri btn-sm" style="background:#15803d;" onclick="lockSet(\'' + set._id + '\')"><re-icon icon="lock" size="12"></re-icon> Lock Set for Auto Gen</button> ' +
      '<button class="btn-out btn-sm" onclick="openAmendSetModal()"><re-icon icon="edit" size="12"></re-icon> Revert to Draft</button>';
  } else if (isLocked) {
    actionButtons =
      '<button class="btn-out btn-sm" style="color:#b45309;" onclick="openAmendSetModal()"><re-icon icon="unlock" size="12"></re-icon> Unlock for Amendment</button>';
  }

  container.innerHTML =
    '<div class="card" style="margin-bottom:16px;">' +
    '  <div class="card-hd" style="flex-wrap:wrap;gap:12px;">' +
    '    <div>' +
    '      <div style="display:flex;align-items:center;gap:10px;">' +
    '        <h2 style="font-size:16px;font-weight:700;margin:0;">' + escapeHtml(set.deptName) + ' &bull; Batch ' + escapeHtml(set.batch) + ' &bull; Year ' + escapeHtml(set.year) + ' Sem ' + escapeHtml(set.semester) + '</h2>' +
    '        <span class="pill ' + statusCls + '" style="font-size:11px;font-weight:700;">' + escapeHtml(set.status) + '</span>' +
    '      </div>' +
    '      <div style="font-size:12px;color:var(--tmu);margin-top:4px;">Regulation: <b>' + escapeHtml(set.regulation) + '</b> &bull; Track ID: <code>' + escapeHtml(set.trackId) + '</code>' +
    (set.lockedAt ? ' &bull; Locked on ' + new Date(set.lockedAt).toLocaleDateString() + ' by ' + escapeHtml(set.lockedBy) : '') +
    '      </div>' +
    '    </div>' +
    '    <div style="display:flex;align-items:center;gap:10px;">' +
    '      <div style="font-size:12.5px;font-weight:700;color:' + capColor + ';background:rgba(21,128,61,0.08);padding:5px 12px;border-radius:8px;">' +
    '        ⚡ ' + escapeHtml(capText) +
    '      </div>' +
    '      <div style="display:flex;gap:6px;">' + actionButtons + '</div>' +
    '    </div>' +
    '  </div>' +

    // Warnings/Blockers from capacity
    (capacity && capacity.flagged && capacity.flagged.length ?
      '<div style="padding:10px 16px;background:#fefce8;border-bottom:1px solid #fef08a;font-size:12px;color:#854d0e;">' +
      capacity.flagged.map(function(f) { return '<div>&bull; ' + escapeHtml(f.message) + '</div>'; }).join('') +
      '</div>' : '') +

    // Subjects Table
    '  <div class="tw">' +
    '    <table class="tbl">' +
    '      <thead>' +
    '        <tr>' +
    '          <th>Code</th>' +
    '          <th>Subject Name</th>' +
    '          <th>Type</th>' +
    '          <th>Credits</th>' +
    '          <th>Target Slots</th>' +
    '          <th>Slots (Min-Max)</th>' +
    '          <th>Category</th>' +
    '          <th>Block</th>' +
    '          <th>Teaching Dept</th>' +
    '          <th>Combined Classes</th>' +
    '          <th style="text-align:right;">Actions</th>' +
    '        </tr>' +
    '      </thead>' +
    '      <tbody>' +
    (!subjects.length ?
      '<tr><td colspan="11" style="text-align:center;padding:28px;color:var(--tdi);">No subjects added to this set yet. Click "+ Add Subject" to add courses from the catalog.</td></tr>' :
      subjects.flatMap(function(s) {
        var subDoc = s.subjectId || {};
        var sCode = subDoc.code || subDoc.courseCode || '—';
        var sName = subDoc.name || 'Subject';
        var sType = subDoc.type || 'Theory';
        var blendEnabled = isSmBlendFeatureEnabled();
        var isBlend = blendEnabled && Boolean(s.isBlend || subDoc.isBlend);
        var catCls = s.category === 'hard' ? 'dan' : (s.category === 'important' ? 'warn' : 'pri');
        var teachDept = s.teachingDeptName || (s.teachingDeptId ? s.teachingDeptId.name : 'Home Dept');

        // Combined info
        var cg = (set.combinedGroups || []).find(function(g) {
          return String(g.subjectId?._id || g.subjectId) === String(subDoc._id || s.subjectId);
        });
        var combinedInfo = cg && cg.classNames && cg.classNames.length ?
          '<span class="pill pri" style="font-size:11px;">' + cg.classNames.join(', ') + '</span>' :
          '<span style="color:var(--tdi);font-size:11px;">Single</span>';

        var hasSeparateLabRow = isBlend && sType !== 'Lab' && subjects.some(function(o) {
          var oDoc = o.subjectId || {};
          if (String(oDoc._id || o.subjectId) === String(subDoc._id || s.subjectId)) return false;
          var oCode = (oDoc.code || oDoc.courseCode || '').toUpperCase();
          return (oDoc.type === 'Lab') && sCode !== '—' && oCode === sCode.toUpperCase();
        });

        var makeRow = function(rowName, rowType, rowSlots, rowMin, rowMax, rowBlk, showBlendPill, allowDelete) {
          var slotCell = showBlendPill
            ? (rowSlots + ' <span class="pill" style="font-size:10px;background:#f3e8ff;color:#7e22ce;margin-left:4px;">Blend</span>')
            : rowSlots;
          return '<tr>' +
            '<td><code>' + escapeHtml(sCode) + '</code></td>' +
            '<td><b>' + escapeHtml(rowName) + '</b></td>' +
            '<td><span class="pill ' + (rowType === 'Lab' ? 'warn' : 'pri') + '" style="font-size:11px;">' + escapeHtml(rowType) + '</span></td>' +
            '<td>' + (subDoc.credits ?? 3) + '</td>' +
            '<td><b>' + slotCell + '</b></td>' +
            '<td>' + rowMin + ' – ' + rowMax + '</td>' +
            '<td><span class="pill ' + catCls + '" style="font-size:11px;text-transform:capitalize;">' + escapeHtml(s.category || 'easy') + '</span></td>' +
            '<td>' + rowBlk + '</td>' +
            '<td style="font-size:12px;color:var(--tmu);">' + escapeHtml(teachDept) + '</td>' +
            '<td>' + combinedInfo + '</td>' +
            '<td style="text-align:right;">' +
            (allowDelete
              ? (!isLocked ?
                  '<button class="btn-out btn-xs" style="color:#dc2626;" onclick="removeSubjectFromSet(\'' + subDoc._id + '\')"><re-icon icon="trash2" size="11"></re-icon></button>' :
                  '<span style="font-size:11px;color:var(--tmu);">Locked</span>')
              : '<span style="font-size:10.5px;color:var(--tmu);">Lab Part</span>') +
            '</td>' +
            '</tr>';
        };

        if (isBlend && sType !== 'Lab' && !hasSeparateLabRow) {
          var tSlots = Number(s.blendTheorySlots || subDoc.blendTheorySlots || 4);
          var lSlots = Number(s.blendLabSlots || subDoc.blendLabSlots || 3);
          var labLabel = sName.toLowerCase().includes('lab') ? sName : (sName + ' Lab');
          return [
            makeRow(sName, 'Theory', tSlots, tSlots, Math.max(tSlots, (s.slotsMax || 7) - lSlots), s.blockLength || 1, true, true),
            makeRow(labLabel, 'Lab', lSlots, lSlots, lSlots, 3, true, false)
          ];
        }

        return [
          makeRow(sName, sType, s.slotsTarget || 5, s.slotsMin || 5, s.slotsMax || 7, s.blockLength || 1, isBlend, true)
        ];
      }).join('')) +
    '      </tbody>' +
    '    </table>' +
    '  </div>' +

    // Approval Log History Panel
    '  <div style="padding:14px 16px;background:var(--bg2,#f8fafc);border-top:1px solid var(--br);font-size:12px;">' +
    '    <div style="font-weight:700;margin-bottom:6px;color:var(--td);">Lifecycle Audit Log</div>' +
    '    <div style="display:flex;flex-direction:column;gap:4px;">' +
    (Array.isArray(set.approvalLog) ? set.approvalLog.map(function(log) {
      return '<div style="color:var(--tmu);">' +
        '<b>' + escapeHtml(log.action) + '</b> on ' + new Date(log.at).toLocaleString() + ' by ' + escapeHtml(log.by) +
        (log.comment ? ': ' + escapeHtml(log.comment) : '') +
        (log.reason ? ' (Reason: ' + escapeHtml(log.reason) + ')' : '') +
        '</div>';
    }).join('') : '') +
    '    </div>' +
    '  </div>' +
    '</div>';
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
      return '<option value="' + escapeHtml(code) + '">' + escapeHtml(code) + '</option>';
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
    batchSel.innerHTML = (_smData.batches || []).map(function(b) {
      return '<option value="' + escapeHtml(b) + '">' + escapeHtml(b) + '</option>';
    }).join('');
    var curBatch = document.getElementById('sm-filter-batch')?.value;
    if (curBatch) batchSel.value = curBatch;
  }
  if (yearSel) {
    var curYear = document.getElementById('sm-filter-year')?.value;
    if (curYear) yearSel.value = curYear;
  }
  if (semSel) {
    var curSem = document.getElementById('sm-filter-sem')?.value;
    if (curSem) semSel.value = curSem;
  }
  openModal('modal-sm-new-set');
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

  dbToast('Creating semester set…', 'saving');
  try {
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

    dbToast('Semester subject set created', 'success');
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
  } catch (err) {
    dbToast('Error: ' + (err && err.message ? err.message : 'Server error'), 'error');
  }
}

function isSmBlendFeatureEnabled() {
  return Boolean(window._pubSettings && window._pubSettings.models && window._pubSettings.models.modelBlendSubjects === true);
}

function openAddSubjectModal() {
  var sel = document.getElementById('sm-add-subj-select');
  var teachSel = document.getElementById('sm-add-teaching-dept');
  var blendRow = document.getElementById('sm-add-blend-toggle-row');
  if (blendRow) blendRow.style.display = isSmBlendFeatureEnabled() ? '' : 'none';
  if (!isSmBlendFeatureEnabled()) {
    if (document.getElementById('sm-add-blend-chk')) document.getElementById('sm-add-blend-chk').checked = false;
    toggleSmAddBlend(false);
  }

  if (sel) {
    sel.innerHTML = '<option value="">Select subject to add…</option>' +
      _smData.catalogSubjects.map(function(s) {
        var c = s.courseCode || s.code || '';
        return '<option value="' + s._id + '">' + escapeHtml(c ? c + ' - ' : '') + escapeHtml(s.name) + '</option>';
      }).join('');
  }

  if (teachSel) {
    teachSel.innerHTML = '<option value="">Home Department</option>' +
      _smData.departments.map(function(d) {
        return '<option value="' + escapeHtml(d._id) + '">' + escapeHtml(d.name || d.code) + '</option>';
      }).join('');
  }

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
  var subjId = document.getElementById('sm-add-subj-select')?.value;
  if (!subjId) return showToast('Please select a subject', 'warn');

  var teachingDeptId = document.getElementById('sm-add-teaching-dept')?.value || null;
  var deptObj = _smData.departments.find(function(d) { return String(d._id) === String(teachingDeptId); });
  var teachingDeptName = deptObj ? (deptObj.name || deptObj.code) : '';

  var slotsMin = Number(document.getElementById('sm-add-slots-min')?.value) || 5;
  var slotsTarget = Number(document.getElementById('sm-add-slots-target')?.value) || 5;
  var slotsMax = Number(document.getElementById('sm-add-slots-max')?.value) || 7;
  var blockLength = Number(document.getElementById('sm-add-block-len')?.value) || 1;
  var category = document.getElementById('sm-add-category')?.value || 'easy';
  var isBlend = isSmBlendFeatureEnabled() && (document.getElementById('sm-add-blend-chk')?.checked === true);
  var blendTheorySlots = isBlend ? (Number(document.getElementById('sm-add-blend-theory')?.value) || 0) : 0;
  var blendLabSlots = isBlend ? (Number(document.getElementById('sm-add-blend-lab')?.value) || 0) : 0;

  var existing = (_smData.currentSet.subjects || []).filter(function(s) {
    return String(s.subjectId?._id || s.subjectId) !== String(subjId);
  });

  existing.push({
    subjectId: subjId,
    teachingDeptId: teachingDeptId,
    teachingDeptName: teachingDeptName,
    slotsMin: slotsMin,
    slotsTarget: slotsTarget,
    slotsMax: slotsMax,
    blockLength: blockLength,
    category: category,
    isBlend: isBlend,
    blendTheorySlots: blendTheorySlots,
    blendLabSlots: blendLabSlots
  });

  dbToast('Adding subject to set…', 'saving');
  try {
    var tok = getToken();
    var res = await fetch('/api/semester-sets/' + _smData.currentSet._id, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json', 'Authorization': 'Bearer ' + tok },
      body: JSON.stringify({ subjects: existing })
    });
    var data = await res.json();
    if (data.error) throw new Error(data.error);

    dbToast('Subject added to set', 'success');
    closeModal('modal-sm-add-subj');
    await fetchActiveSemesterSet();
  } catch (err) {
    dbToast('Error: ' + (err && err.message ? err.message : 'Server error'), 'error');
  }
}

async function removeSubjectFromSet(subjId) {
  if (!_smData.currentSet) return;
  if (!confirm('Remove this subject from the semester set?')) return;

  var updated = (_smData.currentSet.subjects || []).filter(function(s) {
    return String(s.subjectId?._id || s.subjectId) !== String(subjId);
  });

  dbToast('Removing subject…', 'saving');
  try {
    var tok = getToken();
    var res = await fetch('/api/semester-sets/' + _smData.currentSet._id, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json', 'Authorization': 'Bearer ' + tok },
      body: JSON.stringify({ subjects: updated })
    });
    var data = await res.json();
    if (data.error) throw new Error(data.error);

    dbToast('Subject removed', 'success');
    await fetchActiveSemesterSet();
  } catch (err) {
    dbToast('Error: ' + (err && err.message ? err.message : 'Server error'), 'error');
  }
}

async function submitSetForApproval(id) {
  dbToast('Submitting for approval…', 'saving');
  try {
    var tok = getToken();
    var res = await fetch('/api/semester-sets/' + id + '/submit', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Authorization': 'Bearer ' + tok }
    });
    var data = await res.json();
    if (data.error) throw new Error(data.error);
    dbToast('Semester set submitted for HOD approval', 'success');
    await fetchActiveSemesterSet();
  } catch (err) {
    dbToast('Error: ' + (err && err.message ? err.message : 'Server error'), 'error');
  }
}

async function approveSet(id) {
  dbToast('Approving semester set…', 'saving');
  try {
    var tok = getToken();
    var res = await fetch('/api/semester-sets/' + id + '/approve', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Authorization': 'Bearer ' + tok }
    });
    var data = await res.json();
    if (data.error) throw new Error(data.error);
    dbToast('Semester set approved by HOD', 'success');
    await fetchActiveSemesterSet();
  } catch (err) {
    dbToast('Error: ' + (err && err.message ? err.message : 'Server error'), 'error');
  }
}

async function lockSet(id) {
  if (!confirm('Lock this semester set? Once locked, timetable auto-generation can safely execute against these approved requirements.')) return;
  dbToast('Locking semester set…', 'saving');
  try {
    var tok = getToken();
    var res = await fetch('/api/semester-sets/' + id + '/lock', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Authorization': 'Bearer ' + tok }
    });
    var data = await res.json();
    if (data.error) throw new Error(data.error);
    dbToast('Semester set locked', 'success');
    await fetchActiveSemesterSet();
  } catch (err) {
    dbToast('Error: ' + (err && err.message ? err.message : 'Server error'), 'error');
  }
}

function openAmendSetModal() {
  document.getElementById('sm-amend-reason').value = '';
  openModal('modal-sm-amend');
}

async function submitAmendSet() {
  if (!_smData.currentSet) return;
  var reason = document.getElementById('sm-amend-reason')?.value.trim();
  if (!reason) return showToast('Amendment reason is required', 'warn');

  dbToast('Unlocking for amendment…', 'saving');
  try {
    var tok = getToken();
    var res = await fetch('/api/semester-sets/' + _smData.currentSet._id + '/amend', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Authorization': 'Bearer ' + tok },
      body: JSON.stringify({ reason: reason })
    });
    var data = await res.json();
    if (data.error) throw new Error(data.error);

    dbToast('Set unlocked for amendment', 'success');
    closeModal('modal-sm-amend');
    await fetchActiveSemesterSet();
  } catch (err) {
    dbToast('Error: ' + (err && err.message ? err.message : 'Server error'), 'error');
  }
}

async function openCloneSetModal() {
  var bSel = document.getElementById('sm-clone-batch');
  var ySel = document.getElementById('sm-clone-year');
  var sSel = document.getElementById('sm-clone-sem');
  var srcSel = document.getElementById('sm-clone-source-set');
  var curDept = document.getElementById('sm-filter-dept')?.value;

  if (bSel) {
    bSel.innerHTML = (_smData.batches || []).map(function(b) {
      return '<option value="' + escapeHtml(b) + '">' + escapeHtml(b) + '</option>';
    }).join('');
  }

  // Pre-fill target values from current ribbon filters
  var curBatch = document.getElementById('sm-filter-batch')?.value;
  var curYear = document.getElementById('sm-filter-year')?.value;
  var curSem = document.getElementById('sm-filter-sem')?.value;
  if (curBatch && bSel) bSel.value = curBatch;
  if (curYear && ySel) ySel.value = curYear;
  if (curSem && sSel) sSel.value = curSem;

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
          var label = (s.batch || 'Batch') + ' — Year ' + (s.year || '') + ' Sem ' + (s.semester || '') + ' (' + subCount + ' subjs, ' + (s.status || 'Draft') + ')' + (isCur ? ' [Current Active]' : '');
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

  dbToast('Cloning semester set…', 'saving');
  try {
    var tok = getToken();
    var res = await fetch('/api/semester-sets/' + sourceId + '/clone', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Authorization': 'Bearer ' + tok },
      body: JSON.stringify({ targetBatch: targetBatch, targetYear: targetYear, targetSemester: targetSemester })
    });
    var data = await res.json();
    if (data.error) throw new Error(data.error);

    dbToast('Semester set cloned', 'success');
    closeModal('modal-sm-clone');

    // Switch filters to target
    if (document.getElementById('sm-filter-batch')) document.getElementById('sm-filter-batch').value = targetBatch;
    if (document.getElementById('sm-filter-year')) document.getElementById('sm-filter-year').value = targetYear;
    if (document.getElementById('sm-filter-sem')) document.getElementById('sm-filter-sem').value = targetSemester;

    if (typeof SearchableDropdown !== 'undefined') {
      ['sm-filter-batch', 'sm-filter-year', 'sm-filter-sem'].forEach(function(id) {
        SearchableDropdown.sync(id);
      });
    }

    await fetchActiveSemesterSet();
  } catch (err) {
    dbToast('Error: ' + (err && err.message ? err.message : 'Server error'), 'error');
  }
}

async function deleteSemesterSet(id) {
  if (!confirm('Are you sure you want to delete this semester subject set?')) return;
  dbToast('Deleting semester set…', 'saving');
  try {
    var tok = getToken();
    var res = await fetch('/api/semester-sets/' + id, {
      method: 'DELETE',
      headers: { 'Authorization': 'Bearer ' + tok }
    });
    var data = await res.json();
    if (data.error) throw new Error(data.error);
    dbToast('Semester set deleted', 'success');
    await fetchActiveSemesterSet();
  } catch (err) {
    dbToast('Error: ' + (err && err.message ? err.message : 'Server error'), 'error');
  }
}

// ── Account menu (shared sidebar) ── Profile keeps this page's own routing.
if (window.MusterSidebar) window.MusterSidebar.configure({ profile: openUserProfile });
