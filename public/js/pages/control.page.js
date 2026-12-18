// State
var TOKEN = getToken();
var currentUser = null;
var currentAction = null;

// Nav Constants
var PAGE_NAMES = [
  "overview",
  "usergrid",
  "pages",
  "maintenance",
  "data-safety",
  "backup",
  "drive",
  "archive",
  "recycle-bin",
  "undo",
  "data",
  "export",
  "broadcasts",
];

var DATA_SAFETY_TAB_MAP = {
  "data-safety": "overview",
  backup: "backups",
  "recycle-bin": "recover",
  undo: "recover",
  data: "cleanup",
  export: "export",
};

// Guard & Initial Route Boot (runs on DOMContentLoaded so _ugState is initialized)
document.addEventListener('DOMContentLoaded', function () {
  currentUser = getUser();
  if (!currentUser) return;
  applyControlTabRestrictions();
  if (typeof window.refreshExportCount === 'function') window.refreshExportCount();
  if (typeof window.updateRecycleBadge === 'function') window.updateRecycleBadge();

  var urlParams = window.MusterRoute.legacyParams();
  var tabParam = urlParams.get('tab') || urlParams.get('page');
  if (window.PageRoutes) {
    window.PageRoutes.start(); // URL plan 7e: the address picks the tab (/control/users)
  } else if (tabParam && PAGE_NAMES.indexOf(tabParam) !== -1) {
    nav(tabParam);
  } else {
    nav('overview');
  }
});

function applyControlModelLocks(pub) {
  if (!pub || !pub.models || !window.MusterFeatureLock) return;
  var m = pub.models;

  var backupOff = m.modelBackup === false;
  var backupPg = document.getElementById('ds-panel-backups');
  if (backupPg) {
    if (backupOff) {
      window.MusterFeatureLock.renderDisabledBanner(backupPg, {
        bannerId: 'ctrl-backup-lock',
        title: 'Database Backup & Restore is Locked',
        message: 'Backup creation and restore tools are currently turned off in System Settings:',
        disabledSettings: [{ key: 'models.modelBackup', label: 'Database Backup Model (models.modelBackup)' }]
      });
    } else {
      window.MusterFeatureLock.clearDisabledBanner(backupPg, 'ctrl-backup-lock');
    }
    window.MusterFeatureLock.lockFormControls(backupPg, backupOff);
  }

  var undoOff = m.modelUndo === false;
  var undoPg = document.getElementById('ds-panel-recover');
  if (undoPg) {
    if (undoOff) {
      window.MusterFeatureLock.renderDisabledBanner(undoPg, {
        bannerId: 'ctrl-undo-lock',
        title: 'Recycle Bin / Undo System is Locked',
        message: 'Restoring deleted items is currently turned off in System Settings:',
        disabledSettings: [{ key: 'models.modelUndo', label: 'Undo System (models.modelUndo)' }]
      });
    } else {
      window.MusterFeatureLock.clearDisabledBanner(undoPg, 'ctrl-undo-lock');
    }
    window.MusterFeatureLock.lockFormControls(undoPg, undoOff);
  }

  var exportOff = m.modelExportSheet === false;
  var exportPg = document.getElementById('ds-panel-export');
  if (exportPg) {
    if (exportOff) {
      window.MusterFeatureLock.renderDisabledBanner(exportPg, {
        bannerId: 'ctrl-export-lock',
        title: 'Data Export is Locked',
        message: 'Export tools are currently turned off in System Settings:',
        disabledSettings: [{ key: 'models.modelExportSheet', label: 'Export Sheet Model (models.modelExportSheet)' }]
      });
    } else {
      window.MusterFeatureLock.clearDisabledBanner(exportPg, 'ctrl-export-lock');
    }
    window.MusterFeatureLock.lockFormControls(exportPg, exportOff);
  }

  var archiveOff = m.modelArchive === false;
  var archBtn = document.getElementById('sb-nav-archive');
  if (archBtn && !archBtn.hidden) {
    window.MusterFeatureLock.setTabLocked(archBtn, archiveOff, 'Log Archive Vault switched off in Settings (models.modelArchive)');
  }
}

function applyControlTabRestrictions() {
  // Archive is for Sudo Admins; the server refuses everyone else whatever the sidebar shows.
  var archive = document.getElementById('sb-nav-archive');
  if (archive) archive.hidden = !(typeof isSudoAdmin === 'function' && isSudoAdmin(currentUser));
  var drive = document.getElementById('sb-nav-drive');
  if (drive) drive.hidden = !(typeof isSudoAdmin === 'function' && isSudoAdmin(currentUser));
  if (window._pubSettings) applyControlModelLocks(window._pubSettings);
}

window.addEventListener('muster:settings-updated', function (e) {
  if (e && e.detail && e.detail.pub) applyControlModelLocks(e.detail.pub);
});

// Clock
function updateClock() {
  var now = new Date();
  var clockEl = document.getElementById("top-time");
  if (clockEl) {
    clockEl.textContent = now.toLocaleTimeString(
      "en-IN",
      { hour: "2-digit", minute: "2-digit", second: "2-digit" },
    );
  }
}
updateClock();
setInterval(updateClock, 1000);

// Nav
function nav(page, subTab) {
  if (page === 'undo') page = 'recycle-bin';
  if (PAGE_NAMES.indexOf(page) === -1) page = 'overview';

  var isDataSafetyRoute = Object.prototype.hasOwnProperty.call(DATA_SAFETY_TAB_MAP, page);
  var domPageId = isDataSafetyRoute ? 'data-safety' : page;

  if (window.history && window.history.replaceState) {
    var url = window.MusterRoute.legacyUrl();
    url.searchParams.set('tab', page);
    url.searchParams.delete('classId');
    url.searchParams.delete('date');
    url.searchParams.delete('period');
    url.searchParams.delete('from');
    url.searchParams.delete('to');
    if (page !== 'archive') url.searchParams.delete('view');
    if (page !== 'archive') ['batch', 'step', 'a', 'vtab', 'class'].forEach(function (k) { url.searchParams.delete(k); });
    window.MusterRouter.legacy(url); // URL plan 7e-7f: a tab change is a new history entry
  }

  document.querySelectorAll(".pg").forEach(function (el) {
    el.classList.remove("act");
  });
  var pg = document.getElementById("pg-" + domPageId);
  if (pg) pg.classList.add("act");

  document.querySelectorAll(".sb-item").forEach(function (el) {
    el.classList.remove("act");
  });
  var activeBtn = isDataSafetyRoute
    ? document.getElementById('sb-nav-data-safety')
    : (document.querySelector('.sb-item[data-page="' + page + '"]') || document.querySelector('.sb-item[onclick*="' + page + '"]'));
  if (!activeBtn && page === 'drive') {
    activeBtn = document.getElementById('sb-nav-data-safety');
  }
  if (activeBtn) {
    activeBtn.classList.add("act");
  }

  if (page === "overview") {
    loadOverview();
    loadHealth();
  }
  if (page === "usergrid") {
    var targetUgSub = subTab;
    if (!targetUgSub && window.MusterRouter && typeof window.MusterRouter.current === 'function') {
      var curUgRoute = window.MusterRouter.current();
      if (curUgRoute && curUgRoute.legacyTab === 'usergrid' && curUgRoute.legacySub) {
        targetUgSub = curUgRoute.legacySub;
      }
    }
    ugInit(targetUgSub);
  }
  if (page === "broadcasts") {
    loadBroadcastAudience();
    loadActiveBroadcastStatus();
    loadBroadcastHistory();
  }
  if (isDataSafetyRoute && typeof window.dsLoadTab === 'function') {
    var targetDsTab = subTab || DATA_SAFETY_TAB_MAP[page];
    if (!targetDsTab && page === 'data-safety' && window.MusterRouter && typeof window.MusterRouter.current === 'function') {
      var curRoute = window.MusterRouter.current();
      if (curRoute && curRoute.legacyTab === 'data-safety' && curRoute.legacySub) {
        targetDsTab = curRoute.legacySub;
      }
    }
    window.dsLoadTab(targetDsTab || 'overview');
  }
  if (page === "drive" && window.driveMgr && typeof window.driveMgr.init === 'function') window.driveMgr.init();
  if (page === "archive" && typeof window.archiveInit === 'function') window.archiveInit();
  if (page === "pages") loadControlPages();
  if (page === "maintenance" && typeof window.loadMaintenance === "function") {
    window.loadMaintenance();
  } else if (page !== "maintenance" && typeof window.stopMaintenanceTimers === "function") {
    window.stopMaintenanceTimers();
  }
}

// Pages & Portals (Tri-State Access Controls)
var CONTROL_PAGES_KEYS = [
  "pageStudents",
  "pageTeachers",
  "pageController",
  "pageRooms",
  "pageManage",
  "pageBulk",
  "pageTimeTable",
  "pageSelector",
  "pageHostel",
  "pageTrust",
  "pageExport",
  "pageControl",
  "pageLogs",
];
var CONTROL_PAGES_STATE = {};
CONTROL_PAGES_KEYS.forEach(function (k) { CONTROL_PAGES_STATE[k] = "enabled"; });

function applyTriStateUI(key, mode) {
  var val = mode || "enabled";
  CONTROL_PAGES_STATE[key] = val;
  var wrap = document.querySelector('#pg-pages .tristate-wrap[data-key="' + key + '"]');
  if (!wrap) return;
  wrap.querySelectorAll(".tristate-btn").forEach(function (btn) {
    btn.classList.remove("active");
    if (val === "enabled" && btn.classList.contains("enabled")) btn.classList.add("active");
    if (val === "disabled" && btn.classList.contains("disabled")) btn.classList.add("active");
    if (val === "hidden" && btn.classList.contains("hidden-mode")) btn.classList.add("active");
  });
}

function notifyControlSettingsChanged(key) {
  try {
    if (typeof BroadcastChannel === "function") {
      var bc = new BroadcastChannel("muster_settings");
      bc.postMessage({ type: "settings.changed", key: key || "all", ts: Date.now() });
      bc.close();
    }
  } catch (_) {}
  if (window.Guard && typeof window.Guard.refreshSettings === "function") {
    window.Guard.refreshSettings({ source: "control", key: key || "all" });
  }
}
window.nav = nav;
window.notifyControlSettingsChanged = notifyControlSettingsChanged;

function syncControlPublishedPagesState(pagesPayload) {
  if (!pagesPayload) return;
  window._pubSettings = Object.assign({}, window._pubSettings || {}, {
    pages: Object.assign({}, (window._pubSettings && window._pubSettings.pages) || {}, pagesPayload),
  });
  if (window.Guard && typeof window.Guard.applyHiddenPagePolicies === "function") {
    window.Guard.applyHiddenPagePolicies(window._pubSettings);
  }
  notifyControlSettingsChanged("pages");
}

function loadControlPages() {
  return apiCall("GET", "/settings")
    .then(function (data) {
      if (!data || data.error) {
        if (typeof dbToast === "function") dbToast("Couldn’t load the portal settings. Please try again.", "error");
        return;
      }
      var pages = data.pages || {};
      CONTROL_PAGES_KEYS.forEach(function (k) {
        applyTriStateUI(k, pages[k] || "enabled");
      });
      var bulkChatChk = document.getElementById("chk-bulk-chat-ui");
      if (bulkChatChk) bulkChatChk.checked = pages.bulkChatUi !== false;
      syncControlPublishedPagesState(CONTROL_PAGES_STATE);
    })
    .catch(function (_dbErr) {
      if (typeof dbToast === "function") dbToast('Couldn’t load the portal settings', 'error', _dbErr);
    });
}

function setTriState(key, mode, btn) {
  var prevMode = CONTROL_PAGES_STATE[key] || "enabled";
  applyTriStateUI(key, mode);
  var payload = {};
  CONTROL_PAGES_KEYS.forEach(function (k) {
    payload[k] = CONTROL_PAGES_STATE[k] || "enabled";
  });

  var btn = event && event.target ? event.target : document.querySelector('[onclick*="setTriState"]');
  withBtn(btn, {
    busy: 'Saving Portal…',
    done: 'Portal Updated'
  }, function() {
    return apiCall("PUT", "/settings/pages", { value: payload })
      .then(function (res) {
        if (res && res.error) throw new Error(res.error);
        syncControlPublishedPagesState(payload);
        return res;
      });
  }).catch(function (_dbErr) {
    applyTriStateUI(key, prevMode);
    if (typeof dbToast === "function") dbToast('Couldn’t save the portal visibility setting', 'error', _dbErr);
  });
}
window.setTriState = setTriState;
window.loadControlPages = loadControlPages;

function toggleBulkChatUi(enabled) {
  var btn = event && event.target ? event.target : document.querySelector('[onclick*="toggleBulkChatUi"]');
  withBtn(btn, {
    busy: 'Saving Chat Toggle…',
    done: 'Chat UI Updated'
  }, function() {
    return apiCall("PUT", "/settings/pages", { value: { bulkChatUi: !!enabled } })
      .then(function (res) {
        if (res && res.error) throw new Error(res.error);
        notifyControlSettingsChanged("pages");
        return res;
      });
  }).catch(function (_dbErr) {
    var chk = document.getElementById("chk-bulk-chat-ui");
    if (chk) chk.checked = !enabled;
    if (typeof dbToast === "function") dbToast('Couldn’t save the chat setting', 'error', _dbErr);
  });
}
window.toggleBulkChatUi = toggleBulkChatUi;

// Overview
function ovCollLabel(rawName) {
  var key = String(rawName || '').trim().toLowerCase();
  var labels = {
    attendances: 'Attendance',
    classsessions: 'Class sessions',
    logs: 'Logs',
    notifications: 'Notifications',
    students: 'Students',
    subjects: 'Subjects',
    leaverequests: 'Leave requests',
    timetables: 'Timetables',
    odrequests: 'OD requests',
    teachers: 'Teachers',
    classes: 'Classes',
    grievances: 'Grievances',
    users: 'Users',
    departments: 'Departments',
    rooms: 'Rooms',
    semestersubjectsets: 'Subject sets',
    timetableworkspaces: 'Workspaces',
    autogenruns: 'AutoGen runs'
  };
  if (labels[key]) return labels[key];
  return String(rawName || '').replace(/[_-]+/g, ' ').replace(/\b\w/g, function (c) { return c.toUpperCase(); });
}

function ovUpdateHeroSummary(opts) {
  opts = opts || {};
  var titleEl = document.getElementById("ov-hero-title");
  var subEl = document.getElementById("ov-hero-sub");
  if (!titleEl || !subEl) return;
  if (opts.dbConnected === false) {
    titleEl.textContent = "Database attention needed";
    subEl.textContent = "Server is reachable, but MongoDB status reported \"" + (opts.dbStatus || "Disconnected") + "\".";
    return;
  }
  var errN = Number(opts.errorCount || 0);
  var warnN = Number(opts.warnCount || 0);
  titleEl.textContent = "Everything is running";
  if (errN === 0 && warnN === 0) {
    subEl.textContent = "The database and server are healthy with zero errors or warnings in the log.";
  } else {
    subEl.textContent = "The database and server are healthy. The log has " + errN + " error" + (errN === 1 ? "" : "s") + " and " + warnN + " warning" + (warnN === 1 ? "" : "s") + " to look at.";
  }
}

function loadOverview() {
  var chkEl = document.getElementById("ov-checked-time");
  if (chkEl) {
    chkEl.textContent = new Date().toLocaleTimeString("en-IN", {
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
      hour12: true
    }).toLowerCase();
  }
  // Show maintenance banner from DB + update hero pill
  apiCall("GET", "/settings/maintenance")
    .then(function (maint) {
      var banner = document.getElementById("maint-banner");
      var heroPill = document.getElementById("ov-hero-maint");
      var isOn = Boolean(maint && maint.active);
      if (banner) {
        if (isOn) banner.classList.remove("hidden");
        else banner.classList.add("hidden");
      }
      if (heroPill) {
        heroPill.textContent = isOn ? "Maintenance mode is active" : "Maintenance mode is off";
        heroPill.classList.toggle("is-active", isOn);
      }
    })
    .catch(function (_dbErr) {
      if (typeof dbToast === "function") dbToast('We couldn’t load the maintenance settings just now', 'error', _dbErr);
    });
  var tok = sessionStorage.getItem("eams_token") || TOKEN || "";
  var h = { Authorization: "Bearer " + tok };
  // Fetch real DB stats from server
  if (!tok) {
    var descNoTok = document.getElementById("ov-storage-desc");
    if (descNoTok) descNoTok.textContent = "Not logged in via API — please log out and log back in.";
    logLine("No auth token — log out and log in again to use API features", "warn");
    return;
  }
  fetch("/api/system/dbstats", { headers: h })
    .then(function (r) {
      if (r.status === 401)
        throw new Error("Unauthorized  — token invalid or expired");
      return r.json();
    })
    .then(function (d) {
      if (d.error) {
        logLine("DB stats error: " + d.error, "danger");
        var descErr = document.getElementById("ov-storage-desc");
        if (descErr) descErr.textContent = "Error: " + d.error;
        return;
      }
      var oDs = document.getElementById("ov-data-size");
      if (oDs) oDs.textContent = (d.dataSize || "—") + " MB";
      var oSs = document.getElementById("ov-storage-size");
      if (oSs) oSs.textContent = (d.storageSize || "—") + " MB";
      var oIs = document.getElementById("ov-index-size");
      if (oIs) oIs.textContent = (d.indexSize || "—") + " MB";
      var oTd = document.getElementById("ov-total-docs");
      if (oTd) oTd.textContent = d.totalDocs != null ? Number(d.totalDocs).toLocaleString("en-IN") : "—";
      var bar = document.getElementById("ov-storage-bar");
      var desc = document.getElementById("ov-storage-desc");
      var ofLbl = document.getElementById("ov-storage-of");
      var freeLbl = document.getElementById("ov-free-label");
      if (bar) {
        var used = parseFloat(d.storageSize) || 0;
        var total = d.fsTotalSize ? parseFloat(d.fsTotalSize) : null;
        if (total) {
          var fsUsed = parseFloat(d.fsUsedSize || used) || 0;
          var fsFree = Math.max(0, total - fsUsed);
          var pct = Math.min(100, (fsUsed / total) * 100).toFixed(1);
          bar.style.width = pct + "%";
          bar.style.background = "#1b6b2e";
          if (oSs) oSs.textContent = fsUsed.toFixed(0) + " MB";
          if (ofLbl) ofLbl.textContent = "of " + total + " MB used";
          if (desc) desc.textContent = "Disk · " + pct + "% used";
          if (freeLbl) freeLbl.textContent = fsFree.toFixed(0) + " MB free";
        } else {
          var limit = 512;
          var pctUsed = Math.min(100, (used / limit) * 100).toFixed(1);
          bar.style.width = pctUsed + "%";
          bar.style.background = "#1b6b2e";
          if (ofLbl) ofLbl.textContent = "of " + limit + " MB used";
          if (desc) desc.textContent = "Atlas free tier";
          if (freeLbl) freeLbl.textContent = Math.max(0, limit - used).toFixed(0) + " MB free";
        }
      }
      var grid = document.getElementById("collection-grid");
      if (grid && Array.isArray(d.collStats)) {
        var sorted = d.collStats.slice().sort(function (a, b) {
          return Number(b.count || 0) - Number(a.count || 0);
        });
        grid.innerHTML = sorted
          .map(function (c) {
            return (
              '<div class="ov-coll-tile">' +
              '<div class="ov-coll-lbl">' + escapeHtml(ovCollLabel(c.name)) + '</div>' +
              '<div class="ov-coll-val">' + escapeHtml(Number(c.count || 0).toLocaleString("en-IN")) + '</div>' +
              '</div>'
            );
          })
          .join("");
      }
      logLine(
        "DB stats loaded — " +
        Number(d.totalDocs || 0).toLocaleString("en-IN") +
        " docs, " +
        d.dataSize +
        " MB data",
        "success",
      );
    })
    .catch(function (err) {
      logLine(
        "Failed to load DB stats: " + (err.message || "network error"),
        "danger",
      );
      var descCatch = document.getElementById("ov-storage-desc");
      if (descCatch) descCatch.textContent = "Could not fetch storage info — check server connection";
    });
}
// Log terminal
function logLine(msg, type) {
  type = type || "info";
  var el = document.getElementById("sys-log");
  if (!el) return;
  var line = document.createElement("div");
  line.className = "terminal-line " + type;
  var ts = new Date().toLocaleTimeString("en-IN", {
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hour12: false
  });
  var promptSpan = document.createElement("span");
  promptSpan.className = "terminal-prompt";
  promptSpan.textContent = "[" + ts + "] ›";
  var msgSpan = document.createElement("span");
  msgSpan.className = "terminal-msg";
  msgSpan.textContent = String(msg || "");
  line.appendChild(promptSpan);
  line.appendChild(msgSpan);
  el.appendChild(line);
  el.scrollTop = el.scrollHeight;
}
// Settings
// Maintenance Mode tab logic lives in public/js/pages/control.maintenance.js

// Toggle label sync
function syncLabel(checkbox, labelId) {
  var lbl = document.getElementById(labelId);
  lbl.textContent = checkbox.checked ? "ON" : "OFF";
  lbl.className = "toggle-state " + (checkbox.checked ? "on" : "off");
}
// Wire security toggles
["sec-forcepw", "sec-strongpw", "sec-timeout"].forEach(function (id) {
  var el = document.getElementById(id);
  if (el)
    el.addEventListener("change", function () {
      syncLabel(this, id + "-label");
    });
});

// Removed orphaned legacy saveSettings() (referenced deleted DOM elements & obsolete PUT /settings/:section)

// Load settings (DB-backed)
function applySettingsToForm(s) {
  var inst = s.institution || {};
  var acad = s.academic || {};
  var sec = s.security || {};
  function val(id, v) {
    var el = document.getElementById(id);
    if (el && v !== undefined && v !== null && v !== "") el.value = v;
  }
  function chk(id, v) {
    var el = document.getElementById(id);
    if (el && v !== undefined) {
      el.checked = !!v;
      syncLabel(el, id + "-label");
    }
  }
  val("inst-name", inst.name);
  val("inst-short", inst.short);
  val("inst-addr", inst.addr);
  val("inst-email", inst.email);
  val("inst-phone", inst.phone);
  val("acad-year", acad.year);
  val("acad-sem", acad.sem);
  val("acad-start", acad.start);
  val("acad-end", acad.end);
  val("acad-minatt", acad.minAtt);
  val("acad-wdays", acad.wdays);
  chk("sec-forcepw", sec.forcePw);
  chk("sec-strongpw", sec.strongPw);
  chk("sec-timeout", sec.timeout);
  val("sec-timeout-mins", sec.timeoutMin);
  val("sec-maxlogin", sec.maxLogin);
}
function showLoadingOverlay(show) {
  var el = document.getElementById("page-loading-overlay");
  if (!el) return;
  if (show) {
    el.classList.remove("hidden");
  } else {
    el.classList.add("hidden");
  }
}
function loadAllSettings() {
  showLoadingOverlay(true);
  // Set placeholder text while loading
  [
    "inst-name",
    "inst-short",
    "inst-addr",
    "inst-email",
    "inst-phone",
    "acad-year",
  ].forEach(function (id) {
    var el = document.getElementById(id);
    if (el) el.placeholder = "Loading from DB…";
  });
  apiCall("GET", "/settings")
    .then(function (d) {
      if (d && !d.error) {
        applySettingsToForm(d);
        logLine("Settings loaded from MongoDB", "success");
      } else {
        logLine("Settings could not be loaded: " + (d && d.error ? d.error : "unknown error"), "danger");
        if (typeof dbToast === "function") dbToast("Could not load settings from the database. Please try again.", "error");
      }
    })
    .catch(function (e) {
      logLine("Settings load failed: " + (e.message || "network error"), "danger");
      if (typeof dbToast === "function") dbToast('Could not reach the server to load settings', 'error', e);
    })
    .finally(function () {
      showLoadingOverlay(false);
    });
}

// Removed orphaned legacy resetAdminPassword() (referenced deleted DOM elements)

// Confirm modal
var ACTIONS = {
  teachers: {
    icon: '<re-icon icon="alert-triangle"></re-icon>',
    title: "Delete All Teachers?",
    body: "This will permanently delete ALL teacher accounts and their subject assignments. Admin account is NOT affected.",
    btn: "Delete Teachers",
    cls: "btn-danger",
  },
  students: {
    icon: '<re-icon icon="alert-triangle"></re-icon>',
    title: "Delete All Students?",
    body: "This will permanently delete ALL student records, their login accounts, and attendance data.",
    btn: "Delete Students",
    cls: "btn-danger",
  },
  attendance: {
    icon: '<re-icon icon="alert-triangle"></re-icon>',
    title: "Clear Attendance?",
    body: "This will permanently delete ALL attendance records. Students and teachers are kept.",
    btn: "Clear Attendance",
    cls: "btn-warn",
  },
  logs: {
    icon: '<re-icon icon="alert-triangle"></re-icon>',
    title: "Clear Activity Logs?",
    body: "This will permanently delete ALL system logs and login history.",
    btn: "Clear Logs",
    cls: "btn-warn",
  },
  clearall: {
    icon: '<re-icon icon="alert-triangle"></re-icon>',
    title: "Clear Entire Database?",
    body: "This will wipe ALL data: students, teachers, departments, classes, subjects, attendance, notifications, and logs. Your admin account will be preserved. This is IRREVERSIBLE.",
    btn: "Wipe Database",
    cls: "btn-danger",
  },
  resetSettings: {
    icon: '<re-icon icon="alert-triangle"></re-icon>',
    title: "Reset All Settings?",
    body: "All settings will be restored to factory defaults. Data is NOT affected.",
    btn: "Reset Settings",
    cls: "btn-warn",
  },
};
function openConfirm(action) {
  currentAction = action;
  window._customRequireText = true;
  var cfg = ACTIONS[action] || {};
  var iconEl = document.getElementById("m-icon");
  if (iconEl) iconEl.innerHTML = cfg.icon || '<re-icon icon="alert-triangle"></re-icon>';
  var titleEl = document.getElementById("m-title");
  if (titleEl) titleEl.textContent = cfg.title || "Are you sure?";
  var bodyEl = document.getElementById("m-body");
  if (bodyEl) bodyEl.textContent = cfg.body || "This cannot be undone.";
  var inputWrap = document.getElementById("m-input-wrap");
  if (inputWrap) inputWrap.style.display = "block";
  var inputEl = document.getElementById("m-input");
  if (inputEl) inputEl.value = "";
  var progEl = document.getElementById("m-progress");
  if (progEl) progEl.style.display = "none";
  var btn = document.getElementById("m-confirm-btn");
  if (btn) {
    btn.textContent = cfg.btn || "Confirm";
    btn.className = "btn " + (cfg.cls || "btn-danger");
    btn.disabled = false;
  }
  var modal = document.getElementById("confirm-modal");
  if (modal) openModal(modal);
}
function closeConfirm() {
  var modal = document.getElementById("confirm-modal");
  if (modal) closeModal(modal);
  var inputWrap = document.getElementById("m-input-wrap");
  if (inputWrap) inputWrap.style.display = "none";
  currentAction = null;
  window._customConfirmFn = null;
  window._customRequireText = false;
}
function executeAction() {
  var inputWrap = document.getElementById("m-input-wrap");
  var isTextRequired = (inputWrap && inputWrap.style.display !== "none") || window._customRequireText;
  if (isTextRequired) {
    var inputEl = document.getElementById("m-input");
    var input = (inputEl ? inputEl.value : "").trim().toUpperCase();
    if (input !== "CONFIRM") {
      dbToast("Type CONFIRM to proceed", "warn");
      return;
    }
  }
  var btn = document.getElementById("m-confirm-btn");
  if (
    currentAction === "__custom__" &&
    typeof window._customConfirmFn === "function"
  ) {
    showProgress("Processing…", 10);
    withBtn(btn, { busy: 'Working…', done: 'Done', doneMs: 400 }, function () {
      return Promise.resolve(window._customConfirmFn());
    }).catch(function (err) {
      if (!err || !err._handledToast) {
        if (typeof dbToast === "function") dbToast("We couldn’t complete that action just now. Try again, or reload the page if it keeps happening.", "error");
      }
    });
    return;
  }
  if (currentAction === "resetSettings") {
    requestDestructivePassword().then(function (pw) {
      if (!pw || !String(pw).trim()) {
        if (btn) btn.disabled = false;
        closeConfirm();
        return;
      }
      showProgress("Restoring factory defaults…", 50);
      return withBtn(btn, {
        busy: 'Resetting…',
        done: 'Reset',
        doneMs: 600,
        onDone: function () { closeConfirm(); }
      }, function () {
        return apiCall("POST", "/settings/reset", { password: String(pw).trim() })
          .then(function (r) {
            if (r && r.error) throw new Error(r.error);
            notifyControlSettingsChanged("all");
            if (typeof loadControlPages === "function") loadControlPages();
            if (typeof loadOverview === "function") loadOverview();
            logLine("All settings reset to factory defaults in MongoDB", "warn");
            return r;
          });
      });
    }).catch(function (_dbErr) {
      closeConfirm();
      if (typeof dbToast === "function") dbToast('We couldn’t complete that action just now', 'error', _dbErr);
    });
    return;
  }
  showProgress("Processing…", 10);
  var steps = getDeleteSteps(currentAction);
  withBtn(btn, {
    busy: 'Working…',
    done: 'Done',
    doneMs: 600,
    onDone: function () { closeConfirm(); }
  }, function () {
    return runSteps(steps, 0);
  }).catch(function (_dbErr) {
    closeConfirm();
    if (typeof dbToast === "function") dbToast('We couldn’t complete that action just now', 'error', _dbErr);
  });
}
function getDeleteSteps(action) {
  if (action === "teachers") {
    return [
      {
        label: "Fetching teachers…",
        fn: function () {
          return apiCall("GET", "/teachers");
        },
      },
      {
        label: "Deleting teacher records…",
        fn: function () {
          // DELETE /teachers/:id cascades to remove the shadow user
          // account and that teacher's assignments server-side.
          return apiCall("GET", "/teachers").then(function (teachers) {
            return Promise.all(
              (teachers || []).map(function (t) {
                return apiCall("DELETE", "/teachers/" + t._id);
              }),
            );
          });
        },
      },
    ];
  }
  if (action === "students") {
    return [
      {
        label: "Fetching students…",
        fn: function () {
          return apiCall("GET", "/students");
        },
      },
      {
        label: "Deleting student records…",
        fn: function (prev) {
          return apiCall("GET", "/students").then(function (students) {
            return Promise.all(
              (students || []).map(function (s) {
                return apiCall("DELETE", "/students/" + s._id);
              }),
            );
          });
        },
      },
    ];
  }
  if (action === "attendance") {
    return [
      {
        label: "Fetching attendance records…",
        fn: function () {
          return apiCall("GET", "/attendance");
        },
      },
      {
        label: "Deleting attendance data…",
        fn: function () {
          return apiCall("GET", "/attendance").then(function (records) {
            return Promise.all(
              (records || []).map(function (r) {
                return fetch("/api/attendance/" + r._id, {
                  method: "DELETE",
                  headers: { Authorization: "Bearer " + TOKEN },
                }).then(function (x) {
                  return x.json();
                });
              }),
            );
          });
        },
      },
    ];
  }
  if (action === "logs") {
    return [
      {
        label: "Clearing logs from Database...",
        fn: function () {
          return apiCall("DELETE", "/logs/all");
        },
      },
    ];
  }
  if (action === "clearall") {
    return [
      {
        label: "Removing all students…",
        fn: function () {
          return apiCall("GET", "/students").then(function (s) {
            return Promise.all(
              (s || []).map(function (x) {
                return apiCall("DELETE", "/students/" + x._id);
              }),
            );
          });
        },
      },
      {
        label: "Removing all teachers…",
        fn: function () {
          return apiCall("GET", "/teachers").then(function (t) {
            return Promise.all(
              (t || []).map(function (x) {
                return apiCall("DELETE", "/teachers/" + x._id);
              }),
            );
          });
        },
      },
      {
        label: "Removing all assignments…",
        fn: function () {
          return apiCall("GET", "/assignments").then(function (a) {
            return Promise.all(
              (a || []).map(function (x) {
                return apiCall("DELETE", "/assignments/" + x._id);
              }),
            );
          });
        },
      },
      {
        label: "Removing departments…",
        fn: function () {
          return apiCall("GET", "/depts").then(function (d) {
            return Promise.all(
              (d || []).map(function (x) {
                return apiCall("DELETE", "/depts/" + x._id);
              }),
            );
          });
        },
      },
      {
        label: "Removing classes…",
        fn: function () {
          return apiCall("GET", "/classes").then(function (c) {
            return Promise.all(
              (c || []).map(function (x) {
                return apiCall("DELETE", "/classes/" + x._id);
              }),
            );
          });
        },
      },
      {
        label: "Removing subjects…",
        fn: function () {
          return apiCall("GET", "/subjects").then(function (s) {
            return Promise.all(
              (s || []).map(function (x) {
                return apiCall("DELETE", "/subjects/" + x._id);
              }),
            );
          });
        },
      },
    ];
  }
  return [];
}
function runSteps(steps, idx) {
  // Server-side UndoLog snapshots are saved automatically by delete API endpoints.
  if (idx >= steps.length) {
    showProgress("Done!", 100);
    logLine(currentAction + " operation completed  — ", "success");
    loadOverview();
    return Promise.resolve();
  }
  var step = steps[idx];
  var pct = Math.round(((idx + 1) / steps.length) * 90);
  showProgress(step.label, pct);
  logLine(step.label, "info");
  return step
    .fn()
    .then(function () {
      return runSteps(steps, idx + 1);
    })
    .catch(function (err) {
      logLine(
        "Error: " + (err && err.message ? err.message : "Unknown error"),
        "danger",
      );
      throw err;
    });
}
function showProgress(label, pct) {
  document.getElementById("m-progress").style.display = "block";
  document.getElementById("m-progress-fill").style.width = pct + "%";
  document.getElementById("m-progress-label").textContent = label;
}
// Data & Safety export handlers live in public/js/pages/control.dataSafety.js

// Removed orphaned legacy pingServer() and checkDB() (referenced deleted #ping-result)
// Toast
// — — Health stats (for Overview live strip)
function loadHealth() {
  var tok = sessionStorage.getItem("eams_token") || TOKEN || "";
  var url =
    _errorsMode === "week"
      ? "/api/system/health?errMode=week"
      : (_errorsMode === "all"
          ? "/api/system/health?errLimit=100"
          : "/api/system/health?errLimit=" + encodeURIComponent(_errorsCount));
  fetch(url, {
    headers: { Authorization: "Bearer " + tok },
  })
    .then(function (r) {
      return r.json();
    })
    .then(function (d) {
      if (d && Number.isFinite(Number(d.errorsCount)) && Number(d.errorsCount) > 0) {
        _errorsCount = Number(d.errorsCount);
        var nDisp = document.getElementById("err-n-disp");
        if (nDisp) nDisp.textContent = String(_errorsCount);
        var descEl = document.getElementById("errors-card-desc");
        if (descEl && _errorsMode === "n") {
          descEl.textContent = "Last " + _errorsCount + " error-level log entries";
        }
      }
      var chkEl = document.getElementById("ov-checked-time");
      if (chkEl) {
        chkEl.textContent = new Date().toLocaleTimeString("en-IN", {
          hour: "2-digit",
          minute: "2-digit",
          second: "2-digit",
          hour12: true
        }).toLowerCase();
      }
      var dbDot = document.getElementById("hc-db-dot");
      var dbVal = document.getElementById("hc-db-val");
      if (dbDot)
        dbDot.className = "health-dot " + (d.dbConnected ? "green" : "red");
      if (dbVal) dbVal.textContent = d.dbStatus || "—";
      var up = document.getElementById("hc-uptime");
      if (up) {
        var s = Number(d.serverUptime || 0);
        var days = Math.floor(s / 86400);
        var hrs = Math.floor((s % 86400) / 3600);
        var mins = Math.floor((s % 3600) / 60);
        var secs = s % 60;
        var upParts = [];
        if (days) upParts.push(days + "d");
        if (hrs || days) upParts.push(hrs + "h");
        if (mins || hrs || days) upParts.push(mins + "m");
        if (!days && !hrs) upParts.push(secs + "s");
        up.textContent = upParts.join(" ");
      }
      var errDot = document.getElementById("hc-err-dot");
      var errVal = document.getElementById("hc-err-val");
      if (errDot)
        errDot.className =
          "health-dot " +
          (d.errorCount > 0 ? "red" : d.warnCount > 0 ? "amber" : "green");
      if (errVal)
        errVal.textContent = Number(d.errorCount || 0) + " · " + Number(d.warnCount || 0);
      var mem = document.getElementById("hc-mem");
      if (mem) mem.textContent = Math.round(Number(d.memoryMB || 0)) + " MB";

      ovUpdateHeroSummary(d);

      // Recent errors card (always stays visible for layout stability)
      var list = document.getElementById("health-errors-list");
      if (list) {
        var errList = Array.isArray(d.recentErrors) ? d.recentErrors.slice() : [];
        if (_errorsMode === "week" && errList.length) {
          var weekAgo = Date.now() - 7 * 86400 * 1000;
          errList = errList.filter(function (e) {
            return new Date(e.time).getTime() >= weekAgo;
          });
        }
        if (errList.length) {
          list.innerHTML = errList
            .sort(function (a, b) {
              return new Date(b.time) - new Date(a.time);
            })
            .map(function (e) {
              var sev = String(e.severity || "warning").toUpperCase();
              var isCrit = sev === "CRITICAL" || sev === "ERROR";
              var dt = new Date(e.time);
              var day = dt.toLocaleDateString("en-IN", {
                day: "2-digit",
                month: "short",
                year: "numeric",
              });
              var tim =
                String(dt.getHours()).padStart(2, "0") +
                ":" +
                String(dt.getMinutes()).padStart(2, "0") +
                ":" +
                String(dt.getSeconds()).padStart(2, "0");
              var metaParts = [day + " " + tim];
              if (e.userName) metaParts.push(e.userName);
              else metaParts.push("System");
              if (e.ip) metaParts.push(e.ip);
              var titleTxt = e.action && e.details ? (e.action + " — " + e.details) : (e.action || e.details || "System event");
              return (
                '<div class="ov-err-row ' + (isCrit ? 'is-critical' : '') + '">' +
                '<span class="ov-sev-pill">' + escapeHtml(sev) + '</span>' +
                '<div style="min-width:0;">' +
                '<div class="ov-err-title">' + escapeHtml(titleTxt) + '</div>' +
                '<div class="ov-err-meta">' + escapeHtml(metaParts.join(" · ")) + '</div>' +
                '</div>' +
                '<button type="button" class="ov-err-del" onclick="deleteSingleErrorLog(\'' + escapeHtml(e._id || '') + '\', this)" title="Dismiss" aria-label="Delete log entry"><re-icon icon="x" size="14"></re-icon></button>' +
                '</div>'
              );
            })
            .join("");
        } else {
          list.innerHTML = '<div class="ov-err-empty">No recent errors or warnings in this range.</div>';
        }
      }
      logLine(
        "Health: DB=" +
        String(d.dbStatus || "unknown").toLowerCase() +
        ", " +
        Number(d.errorCount || 0) +
        " errors, " +
        Number(d.warnCount || 0) +
        " warnings",
        "success",
      );
    })
    .catch(function (err) {
      var dbVal = document.getElementById("hc-db-val");
      if (dbVal) dbVal.textContent = "Unreachable";
      var dbDot = document.getElementById("hc-db-dot");
      if (dbDot) dbDot.className = "health-dot red";
      ovUpdateHeroSummary({ dbConnected: false, dbStatus: "Unreachable" });
      logLine(
        "Health check failed: " + (err.message || "network error"),
        "danger",
      );
    });
}

var _errorsMode = "n";
var _errorsCount = 20; // Default count from settings

function setErrorsMode(mode) {
  _errorsMode = mode;
  var bAll = document.getElementById("err-btn-all");
  var bWeek = document.getElementById("err-btn-week");
  var bN = document.getElementById("err-btn-n");

  if (bAll) bAll.classList.toggle("act", mode === "all");
  if (bWeek) bWeek.classList.toggle("act", mode === "week");
  if (bN) bN.classList.toggle("act", mode === "n");

  // Update description text
  var descEl = document.getElementById("errors-card-desc");
  if (descEl) {
    if (mode === "all") {
      descEl.textContent = "All error-level log entries";
    } else if (mode === "week") {
      descEl.textContent = "Error logs from the past 7 days";
    } else {
      descEl.textContent = "Last " + _errorsCount + " error-level log entries";
    }
  }

  loadHealth();
}

function deleteSingleErrorLog(id, btn) {
  if (!id) return;
  var row = btn ? btn.closest(".ov-err-row, .error-log") : null;
  if (row) row.style.opacity = "0.4";
  withBtn(btn, { busy: 'Deleting…', done: 'Deleted' }, function () {
    return apiCall("DELETE", "/logs/" + id).then(function (r) {
      if (row) row.remove();
      loadHealth();
      return r;
    });
  }).catch(function (_dbErr) {
    if (row) row.style.opacity = "1";
    if (typeof dbToast === "function") dbToast('Couldn’t delete the log entry', 'error', _dbErr);
  });
}
// — — Clear all error/warning logs (from overview card)
function clearErrorLogs() {
  openConfirmEx({
    icon: '<re-icon icon="settings"></re-icon>',
    title: "Clear All Error Logs?",
    body: "This will permanently delete all warning, error, and critical log entries. System and info logs are preserved.",
    btn: "Clear Logs",
    cls: "btn-danger",
    onConfirm: function () {
      showProgress("Fetching error log IDs…", 20);
      // Fetch all warning/critical/error logs then delete each by ID
      return apiCall("GET", "/logs?severity=warning&limit=100")
        .then(function (warnRes) {
          return apiCall("GET", "/logs?severity=critical&limit=100").then(
            function (critRes) {
              return apiCall("GET", "/logs?severity=error&limit=100").then(
                function (errRes) {
                  var all = ((warnRes && warnRes.logs) || [])
                    .concat((critRes && critRes.logs) || [])
                    .concat((errRes && errRes.logs) || []);
                  showProgress("Deleting " + all.length + " log entries…", 40);
                  return Promise.all(
                    all.map(function (l) {
                      return apiCall("DELETE", "/logs/" + l._id);
                    }),
                  );
                },
              );
            },
          );
        })
        .then(function () {
          closeConfirm();
          logLine("All error/warning logs cleared", "warn");
          loadHealth();
        })
        .catch(function (e) {
          closeConfirm();
          if (typeof dbToast === "function") dbToast('Couldn’t clear the error logs', 'error', e);
          if (e) e._handledToast = true;
          throw e;
        });
    },
  });
}

// Extended confirm — supports custom onConfirm callback
function openConfirmEx(cfg) {
  currentAction = "__custom__";
  window._customConfirmFn = cfg.onConfirm;
  window._customRequireText = Boolean(cfg.requireText);
  var iconEl = document.getElementById("m-icon");
  if (iconEl) iconEl.innerHTML = cfg.icon || '<re-icon icon="alert-triangle"></re-icon>';
  var titleEl = document.getElementById("m-title");
  if (titleEl) titleEl.textContent = cfg.title || "Are you sure?";
  var bodyEl = document.getElementById("m-body");
  if (bodyEl) bodyEl.textContent = cfg.body || "This cannot be undone.";
  var inputWrap = document.getElementById("m-input-wrap");
  if (inputWrap) inputWrap.style.display = cfg.requireText ? "block" : "none";
  var inputEl = document.getElementById("m-input");
  if (inputEl) inputEl.value = "";
  var progEl = document.getElementById("m-progress");
  if (progEl) progEl.style.display = "none";
  var btn = document.getElementById("m-confirm-btn");
  if (btn) {
    btn.textContent = cfg.btn || "Confirm";
    btn.className = "btn " + (cfg.cls || "btn-danger");
    btn.disabled = false;
  }
  var modal = document.getElementById("confirm-modal");
  if (modal) modal.classList.add("open");
}

// Legacy Backup & Recycle Bin handlers moved to public/js/pages/control.dataSafety.js
// User Grid & Identity Console Controller
var _ugState = {
  role: "student",
  page: 1,
  limit: 50,
  search: "",
  dept: "",
  class: "",
  status: "",
  date: "",
  sortBy: "name",
  sortDir: "asc",
  selectedIds: new Set(),
  data: [],
  total: 0,
  pages: 1,
  stats: { total: 0, active: 0, inactive: 0, locked: 0 },
  departments: [],
  classes: [],
  yearConfigs: [],
  searchTimer: null,
  isInitialized: false,
  openMenuId: null,
};

function updateUgRoleIndicator(animate) {
  var switcher = document.getElementById("ug-role-pills");
  var ind = document.getElementById("ug-tab-ind");
  if (!switcher || !ind) return;
  var actBtn = switcher.querySelector(".exec-tab-btn.act") || switcher.querySelector(".ug-tab.act");
  if (!actBtn || actBtn.offsetWidth === 0) return;

  var x = actBtn.offsetLeft;
  var w = actBtn.offsetWidth;

  if (animate === false) {
    ind.classList.add("no-anim");
  } else {
    ind.classList.remove("no-anim");
  }

  ind.style.transform = "translateX(" + x + "px)";
  ind.style.setProperty("width", w + "px", "important");

  if (animate === false) {
    void ind.offsetWidth;
    requestAnimationFrame(function () {
      ind.classList.remove("no-anim");
    });
  }
}

window.addEventListener("resize", function () {
  updateUgRoleIndicator(false);
});
if (document.fonts && document.fonts.ready) {
  document.fonts.ready.then(function () {
    updateUgRoleIndicator(false);
  });
}

function ugInit(initialRole) {
  if (!_ugState.isInitialized) {
    _ugState.isInitialized = true;
    initUGSearchableDropdowns();
    ugLoadFilterOptions();
  }
  var validUgRoles = ["student", "teacher", "admin", "attendance", "restriction-history"];
  if (initialRole && validUgRoles.indexOf(initialRole) !== -1 && _ugState.role !== initialRole) {
    ugSetRole(initialRole);
    return;
  }
  updateUgRoleIndicator(false);
  setTimeout(function () {
    updateUgRoleIndicator(false);
  }, 30);
  ugLoadData();
}

function initUGSearchableDropdowns() {
  if (typeof SearchableDropdown === 'undefined') return;

  SearchableDropdown.attach('ug-dept-filter', {
    kind: 'dept',
    placeholder: 'All Departments',
    searchPlaceholder: 'Search department name, code…'
  });

  SearchableDropdown.attach('ug-class-filter', {
    kind: 'class',
    placeholder: 'All Classes',
    searchPlaceholder: 'Search class, section, batch…'
  });

  SearchableDropdown.attach('ug-status-filter', {
    kind: 'status',
    placeholder: 'All Statuses',
    searchPlaceholder: 'Search status…'
  });
}

function ugLoadFilterOptions() {
  var tok = getToken();
  var h = { Authorization: "Bearer " + tok };

  // Load Academic Years directly from yearconfig (/api/year)
  fetch("/api/year", { headers: h })
    .then(function (r) { return r.json(); })
    .then(function (years) {
      var yrEl = document.getElementById("ug-e-stu-year");
      if (Array.isArray(years) && years.length > 0) {
        _ugState.yearConfigs = years;
        if (yrEl) {
          var opts = '<option value="">— Select Academic Year —</option>' +
            years.map(function (y) {
              var isCur = y.isCurrent ? " (Current)" : "";
              return '<option value="' + escapeHtml(y.academicYear) + '"' + (y.isCurrent ? ' selected' : '') + '>' + escapeHtml(y.academicYear + isCur) + '</option>';
            }).join("");
          yrEl.innerHTML = opts;
          var cur = years.find(function (y) { return y.isCurrent; });
          if (cur) {
            populateUGBatches(cur.academicYear);
          }
        }
      } else {
        // Fallback generator
        var currentYear = new Date().getFullYear();
        if (yrEl) {
          var yrHtml = '<option value="">— Select Academic Year —</option>';
          for (var y = currentYear + 1; y >= currentYear - 6; y--) {
            var acStr = y + "-" + (y + 1);
            yrHtml += '<option value="' + acStr + '">' + acStr + '</option>';
          }
          yrEl.innerHTML = yrHtml;
        }
      }
    })
    .catch(function () {
      var currentYear = new Date().getFullYear();
      var yrEl = document.getElementById("ug-e-stu-year");
      if (yrEl) {
        var yrHtml = '<option value="">— Select Academic Year —</option>';
        for (var y = currentYear + 1; y >= currentYear - 6; y--) {
          var acStr = y + "-" + (y + 1);
          yrHtml += '<option value="' + acStr + '">' + acStr + '</option>';
        }
        yrEl.innerHTML = yrHtml;
      }
    });

  // Load departments for filter and modal dropdowns
  fetch("/api/departments", { headers: h })
    .then(function (r) {
      return r.json();
    })
    .then(function (depts) {
      if (Array.isArray(depts)) {
        _ugState.departments = depts;
        var deptFilter = document.getElementById("ug-dept-filter");
        var stuDeptModal = document.getElementById("ug-e-stu-dept");
        var tchDeptModal = document.getElementById("ug-e-tch-dept");
        var admDeptModal = document.getElementById("ug-e-adm-dept");

        var filterOpts = '<option value="">All Departments</option>' +
          depts.map(function (d) {
            var val = d.code || d.name;
            var label = (d.code ? d.code + ' - ' : '') + d.name;
            return '<option value="' + escapeHtml(val) + '">' + escapeHtml(label) + '</option>';
          }).join("");

        var modalOpts = '<option value="">— Select Department —</option>' +
          depts.map(function (d) {
            var val = d.code || d.name;
            var label = (d.code ? d.code + ' - ' : '') + d.name;
            return '<option value="' + escapeHtml(val) + '" data-id="' + (d._id || '') + '" data-code="' + (d.code || '') + '">' + escapeHtml(label) + '</option>';
          }).join("");

        if (deptFilter) {
          deptFilter.innerHTML = filterOpts;
          if (typeof SearchableDropdown !== 'undefined') SearchableDropdown.sync('ug-dept-filter');
        }
        if (stuDeptModal) stuDeptModal.innerHTML = modalOpts;
        if (tchDeptModal) tchDeptModal.innerHTML = modalOpts;
        if (admDeptModal) admDeptModal.innerHTML = modalOpts;
      }
    })
    .catch(function () { });

  // Load classes for filter and modal dropdowns
  fetch("/api/classes", { headers: h })
    .then(function (r) { return r.json(); })
    .then(function (classes) {
      if (Array.isArray(classes)) {
        _ugState.classes = classes;
        var classFilter = document.getElementById("ug-class-filter");

        var filterOpts = '<option value="">All Classes</option>' +
          classes.map(function (c) {
            var val = c.classTrackId || c.name || c._id;
            var label = c.name || c.classTrackId;
            return '<option value="' + escapeHtml(val) + '">' + escapeHtml(label) + '</option>';
          }).join("");

        if (classFilter) {
          classFilter.innerHTML = filterOpts;
          if (typeof SearchableDropdown !== 'undefined') SearchableDropdown.sync('ug-class-filter');
        }
        updateUGStuClassList();
      }
    })
    .catch(function () { });
}

function populateUGBatches(acYear, selectedBatch) {
  var batchEl = document.getElementById("ug-e-stu-batch");
  if (!batchEl) return;

  var yearConfigs = _ugState.yearConfigs || [];
  var matchedYear = yearConfigs.find(function (y) { return y.academicYear === acYear; });

  var batchList = [];
  if (matchedYear && Array.isArray(matchedYear.batches) && matchedYear.batches.length > 0) {
    batchList = matchedYear.batches.map(function (b) { return b.batch || b.batchTrackId; });
  }

  var startYear = parseInt((acYear || "").split("-")[0], 10) || new Date().getFullYear();
  if (batchList.length === 0) {
    batchList = [
      startYear + "-" + (startYear + 4),
      startYear + "-" + (startYear + 2),
      startYear + "-" + (startYear + 3),
      startYear + "-" + (startYear + 5)
    ];
  }

  var opts = '<option value="">— Select Batch —</option>';
  batchList.forEach(function (b) {
    var isSel = (b === selectedBatch);
    opts += '<option value="' + escapeHtml(b) + '" ' + (isSel ? 'selected' : '') + '>' + escapeHtml(b) + '</option>';
  });
  if (selectedBatch && !batchList.includes(selectedBatch)) {
    opts += '<option value="' + escapeHtml(selectedBatch) + '" selected>' + escapeHtml(selectedBatch) + '</option>';
  }
  batchEl.innerHTML = opts;
}

function onUGStuYearChange() {
  var yrEl = document.getElementById("ug-e-stu-year");
  var val = yrEl ? yrEl.value : "";
  populateUGBatches(val);
  updateUGStuClassList();
}

function onUGStuBatchChange() {
  updateUGStuClassList();
}

function onUGStuCourseTypeChange(selectedBranch) {
  var ctEl = document.getElementById("ug-e-stu-course-type");
  var brEl = document.getElementById("ug-e-stu-branch");
  if (!brEl) return;
  var ct = ctEl ? ctEl.value : "";
  var opts = ct === "UG" ? ["B.E", "B.TECH"] : ct === "PG" ? ["M.E", "M.TECH"] : ["B.E", "B.TECH", "M.E", "M.TECH"];
  var target = selectedBranch !== undefined ? selectedBranch : brEl.value;
  var matched = opts.find(function (o) { return o.toLowerCase() === String(target || "").trim().toLowerCase(); }) || "";
  if (target && !matched && target !== "None") {
    opts = opts.concat([target]);
    matched = target;
  }
  brEl.innerHTML = '<option value="">— Select —</option>' + opts.map(function (o) {
    return '<option value="' + escapeHtml(o) + '"' + (o === matched ? ' selected' : '') + '>' + escapeHtml(o) + '</option>';
  }).join("");
  brEl.value = matched;
}

function onUGStuDeptChange() {
  var deptSelect = document.getElementById("ug-e-stu-dept");
  var val = deptSelect ? deptSelect.value : "";
  var depts = _ugState.departments || [];
  var dept = depts.find(function (d) {
    return d.code === val || d.name === val || d._id === val || (d.code && d.code.toLowerCase() === val.toLowerCase());
  });

  var dIdEl = document.getElementById("ug-e-deptid");
  var dCodeEl = document.getElementById("ug-e-deptcode");

  if (dept) {
    if (dIdEl) dIdEl.value = dept._id || "";
    if (dCodeEl) dCodeEl.value = dept.code || "";
  } else {
    if (dIdEl) dIdEl.value = "";
    if (dCodeEl) dCodeEl.value = "";
  }
  updateUGStuClassList();
}

function ugOnModalDeptChange(role) {
  if (role === "student") {
    onUGStuDeptChange();
    return;
  }
  var selId = role === "teacher" ? "ug-e-tch-dept" : "ug-e-adm-dept";
  var deptSelect = document.getElementById(selId);
  var val = deptSelect ? deptSelect.value : "";
  var depts = _ugState.departments || [];
  var dept = depts.find(function (d) {
    return d.code === val || d.name === val || d._id === val || (d.code && d.code.toLowerCase() === val.toLowerCase());
  });
  var dIdEl = document.getElementById("ug-e-deptid");
  var dCodeEl = document.getElementById("ug-e-deptcode");
  if (dIdEl) dIdEl.value = dept ? (dept._id || "") : "";
  if (dCodeEl) dCodeEl.value = dept ? (dept.code || "") : "";
}

function onUGStuClassChange() {
  var classSelect = document.getElementById("ug-e-stu-class");
  if (!classSelect) return;
  var classVal = classSelect.value;
  var classes = _ugState.classes || [];
  var cls = classes.find(function (c) {
    return c._id === classVal || c.classTrackId === classVal || c.name === classVal;
  });

  var secEl = document.getElementById("ug-e-stu-section");
  var cIdEl = document.getElementById("ug-e-classid");

  if (cls) {
    if (cIdEl) cIdEl.value = cls._id || "";
    if (secEl) {
      if (cls.section) {
        secEl.value = cls.section;
      } else {
        var m = cls.name ? cls.name.match(/-([A-Z])$/i) : null;
        secEl.value = m ? m[1].toUpperCase() : "A";
      }
    }
  }
}

function onUGStuRegNoChange() {
  var regInput = document.getElementById("ug-e-stu-regno");
  if (!regInput) return;
  var regNo = regInput.value.replace(/\D/g, "");
  regInput.value = regNo;
  if (regNo.length < 12) return;

  var yr = regNo.substring(4, 6);
  var deptNum = regNo.substring(6, 9);
  var startYr = 2000 + parseInt(yr, 10);
  var acYear = startYr + '-' + (startYr + 1);
  var batch = startYr + '-' + (startYr + 4);

  var yrEl = document.getElementById("ug-e-stu-year");
  if (yrEl) {
    yrEl.value = acYear;
    populateUGBatches(acYear, batch);
  }

  var depts = _ugState.departments || [];
  var dept = depts.find(function (d) {
    return (d.deptNumber && String(d.deptNumber) === deptNum) ||
      (d.code && d.code.endsWith(deptNum)) ||
      (d.deptCode && d.deptCode.endsWith(deptNum));
  });

  if (dept) {
    var deptEl = document.getElementById("ug-e-stu-dept");
    if (deptEl) {
      deptEl.value = dept.code || dept.name;
      onUGStuDeptChange();
    }
  } else {
    updateUGStuClassList();
  }
}

function updateUGStuClassList(preserveClassVal) {
  var stuClassModal = document.getElementById("ug-e-stu-class");
  if (!stuClassModal) return;

  var deptVal = document.getElementById("ug-e-stu-dept") ? document.getElementById("ug-e-stu-dept").value : "";
  var batchVal = document.getElementById("ug-e-stu-batch") ? document.getElementById("ug-e-stu-batch").value : "";
  var classes = _ugState.classes || [];

  var filtered = classes.filter(function (c) {
    var matchDept = !deptVal || (c.department && c.department.toLowerCase() === deptVal.toLowerCase()) ||
      (c.deptCode && c.deptCode.toLowerCase() === deptVal.toLowerCase()) ||
      (c.deptId && String(c.deptId) === deptVal);
    var matchBatch = !batchVal || (c.batch && String(c.batch).trim() === batchVal.trim()) ||
      (c.batchTrackId && String(c.batchTrackId).trim() === batchVal.trim());
    return matchDept && matchBatch;
  });

  if (filtered.length === 0 && (deptVal || batchVal)) {
    filtered = classes.filter(function (c) {
      return !deptVal || (c.department && c.department.toLowerCase() === deptVal.toLowerCase()) ||
        (c.deptCode && c.deptCode.toLowerCase() === deptVal.toLowerCase()) ||
        (c.deptId && String(c.deptId) === deptVal);
    });
  }
  if (filtered.length === 0) filtered = classes;

  var opts = '<option value="">— Select Class —</option>' +
    filtered.map(function (c) {
      var val = c.classTrackId || c.name || c._id;
      var label = (c.name || c.classTrackId) + (c.section ? ' (' + c.section + ')' : '');
      var isSel = preserveClassVal && (preserveClassVal === val || preserveClassVal === c.name || preserveClassVal === c._id || preserveClassVal === c.classTrackId);
      return '<option value="' + escapeHtml(val) + '" data-id="' + (c._id || '') + '" ' + (isSel ? 'selected' : '') + '>' + escapeHtml(label) + '</option>';
    }).join("");

  stuClassModal.innerHTML = opts;

  if (preserveClassVal) {
    var matched = filtered.find(function (c) {
      return preserveClassVal === c.classTrackId || preserveClassVal === c.name || preserveClassVal === c._id;
    });
    if (matched) {
      stuClassModal.value = matched.classTrackId || matched.name || matched._id;
    }
  }

  onUGStuClassChange();
}

function ugToggleAdminPrivs(checked) {
  var wrap = document.getElementById("ug-tch-privs-wrap");
  if (wrap) {
    wrap.style.display = checked ? "flex" : "none";
  }
}

function ugSetRole(role, btn) {
  ugCloseActionMenu();
  _ugState.role = role;
  _ugState.page = 1;
  _ugState.selectedIds.clear();

  var userSortCols = ["name", "fullName", "username", "role", "status", "department", "lastLogin", "email", "employeeNo", "registerNo"];
  if (role === "attendance") {
    if (["studentName", "date", "status"].indexOf(_ugState.sortBy) === -1) _ugState.sortBy = "date";
  } else if (userSortCols.indexOf(_ugState.sortBy) === -1) {
    _ugState.sortBy = "name";
  } else if (role === "student" && _ugState.sortBy === "employeeNo") {
    _ugState.sortBy = "registerNo";
  } else if ((role === "teacher" || role === "admin") && _ugState.sortBy === "registerNo") {
    _ugState.sortBy = "employeeNo";
  }

  ugUpdateBulkBar();

  document.querySelectorAll(".ug-tab").forEach(function (b) {
    b.classList.remove("act");
  });
  if (btn) {
    btn.classList.add("act");
  } else {
    var defaultBtn = document.getElementById("ugt-" + role);
    if (defaultBtn) defaultBtn.classList.add("act");
  }
  updateUgRoleIndicator(true);

  var clsWrap = document.getElementById("ug-class-wrap") || document.getElementById("ug-class-filter");
  var dateWrap = document.getElementById("ug-date-wrap") || document.getElementById("ug-date-filter");
  var deptWrap = document.getElementById("ug-dept-wrap") || document.getElementById("ug-dept-filter");
  var statusWrap = document.getElementById("ug-status-wrap") || document.getElementById("ug-status-filter");
  var rTypeWrap = document.getElementById("ug-restrict-type-wrap");
  var rRoleWrap = document.getElementById("ug-restrict-role-wrap");

  if (clsWrap) clsWrap.style.display = (role === "student" || role === "attendance") ? "" : "none";
  if (dateWrap) dateWrap.style.display = (role === "attendance") ? "" : "none";
  if (deptWrap) deptWrap.style.display = (role !== "admin" && role !== "restriction-history") ? "" : "none";
  if (statusWrap) statusWrap.style.display = (role !== "attendance" && role !== "restriction-history") ? "" : "none";
  if (rTypeWrap) rTypeWrap.style.display = (role === "restriction-history") ? "" : "none";
  if (rRoleWrap) rRoleWrap.style.display = (role === "restriction-history") ? "" : "none";

  if (typeof SearchableDropdown !== "undefined") {
    SearchableDropdown.closeAll();
  }

  ugLoadData();
}

function ugOnFilterChange() {
  _ugState.page = 1;
  _ugState.dept = document.getElementById("ug-dept-filter") ? document.getElementById("ug-dept-filter").value : "";
  _ugState.class = document.getElementById("ug-class-filter") ? document.getElementById("ug-class-filter").value : "";
  _ugState.status = document.getElementById("ug-status-filter") ? document.getElementById("ug-status-filter").value : "";
  _ugState.date = document.getElementById("ug-date-filter") ? document.getElementById("ug-date-filter").value : "";
  _ugState.restrictType = document.getElementById("ug-restrict-type-filter") ? document.getElementById("ug-restrict-type-filter").value : "all";
  _ugState.restrictRole = document.getElementById("ug-restrict-role-filter") ? document.getElementById("ug-restrict-role-filter").value : "all";
  ugLoadData();
}

function ugApplyFilters() {
  if (typeof ugOnFilterChange === "function") {
    ugOnFilterChange();
  } else if (typeof ugLoadData === "function") {
    ugLoadData();
  }
}

function ugClearSearch() {
  var searchEl = document.getElementById("ug-search");
  var clearBtn = document.getElementById("ug-search-clear");
  if (searchEl) searchEl.value = "";
  if (clearBtn) clearBtn.style.display = "none";
  _ugState.search = "";
  _ugState.page = 1;
  ugLoadData();
}

function ugDebouncedSearch() {
  var searchEl = document.getElementById("ug-search");
  var clearBtn = document.getElementById("ug-search-clear");
  if (clearBtn && searchEl) {
    clearBtn.style.display = searchEl.value.trim().length ? "block" : "none";
  }

  clearTimeout(_ugState.searchTimer);
  _ugState.searchTimer = setTimeout(function () {
    _ugState.search = searchEl ? searchEl.value.trim() : "";
    _ugState.page = 1;
    ugLoadData();
  }, 300);
}

function ugOnLimitChange() {
  var limitEl = document.getElementById("ug-limit-select");
  var val = limitEl ? limitEl.value : "50";
  _ugState.limit = (val === "all") ? 0 : parseInt(val, 10);
  _ugState.page = 1;
  ugLoadData();
}

function ugSortBy(col) {
  if (_ugState.sortBy === col) {
    _ugState.sortDir = _ugState.sortDir === "asc" ? "desc" : "asc";
  } else {
    _ugState.sortBy = col;
    _ugState.sortDir = "asc";
  }
  ugLoadData();
}

function ugChangePage(delta) {
  var newPage = _ugState.page + delta;
  if (newPage >= 1 && newPage <= _ugState.pages) {
    _ugState.page = newPage;
    ugLoadData();
  }
}

function ugGoToPage(p) {
  if (p >= 1 && p <= _ugState.pages) {
    _ugState.page = p;
    ugLoadData();
  }
}

function ugRefresh() {
  var btn = (typeof event !== 'undefined' && event && event.target) ? event.target.closest('button') : document.querySelector('[onclick*="ugRefresh"]');
  withBtn(btn, { busy: 'Refreshing…', done: 'Refreshed' }, function () {
    return ugLoadData();
  }).catch(function () {});
}

function ugFetchJson(url, options, timeoutMs) {
  var opts = options ? Object.assign({}, options) : {};
  var limit = typeof timeoutMs === "number" && timeoutMs > 0 ? timeoutMs : 15000;
  var ctrl = typeof AbortController === "function" ? new AbortController() : null;
  var timer = null;
  if (ctrl && !opts.signal) {
    opts.signal = ctrl.signal;
    timer = setTimeout(function () {
      try { ctrl.abort(); } catch (_) {}
    }, limit);
  }
  return fetch(url, opts)
    .then(function (r) {
      if (timer) clearTimeout(timer);
      return r.text().then(function (txt) {
        var data = null;
        if (txt && txt.trim()) {
          try { data = JSON.parse(txt); } catch (_) { data = null; }
        }
        if (!r.ok || (data && data.error)) {
          var errMsg = (data && (data.error || data.message)) || ("Request failed with status " + r.status);
          if (data && Array.isArray(data.details) && data.details.length) {
            var firstDetail = typeof data.details[0] === "string" ? data.details[0] : (data.details[0].message || "");
            if (firstDetail) errMsg = firstDetail;
          }
          var err = new Error(errMsg);
          err.status = r.status;
          err.data = data;
          throw err;
        }
        return data || {};
      });
    }, function (netErr) {
      if (timer) clearTimeout(timer);
      if (netErr && netErr.name === "AbortError") {
        var tErr = new Error("Request timed out (" + limit + "ms)");
        tErr.status = 408;
        throw tErr;
      }
      throw netErr;
    });
}

function ugLoadData() {
  var tok = getToken();
  var seq = (_ugState.loadSeq = (_ugState.loadSeq || 0) + 1);
  var loadingEl = document.getElementById("ug-loading");
  var emptyEl = document.getElementById("ug-empty");
  var theadEl = document.getElementById("ug-thead");
  var tbodyEl = document.getElementById("ug-tbody");
  var pagEl = document.getElementById("ug-pagination");

  ugCloseActionMenu(false);
  _ugState.data = [];
  if (theadEl) theadEl.innerHTML = "";
  if (tbodyEl) tbodyEl.innerHTML = "";
  if (pagEl) pagEl.style.display = "none";
  if (emptyEl) emptyEl.style.display = "none";
  if (loadingEl) loadingEl.style.display = "block";
  ugUpdateStats(true);

  var role = _ugState.role;
  var url = "";

  if (role === "attendance") {
    var params = [];
    if (_ugState.date) params.push("date=" + encodeURIComponent(_ugState.date));
    if (_ugState.class) params.push("classId=" + encodeURIComponent(_ugState.class));
    if (_ugState.search) params.push("search=" + encodeURIComponent(_ugState.search));
    params.push("page=" + _ugState.page);
    params.push("limit=" + _ugState.limit);
    url = "/api/attendance" + (params.length ? "?" + params.join("&") : "");
  } else if (role === "restriction-history") {
    var rhParams = [];
    rhParams.push("type=" + encodeURIComponent(_ugState.restrictType || "all"));
    rhParams.push("role=" + encodeURIComponent(_ugState.restrictRole || "all"));
    if (_ugState.search) rhParams.push("search=" + encodeURIComponent(_ugState.search));
    rhParams.push("page=" + _ugState.page);
    rhParams.push("limit=" + _ugState.limit);
    url = "/api/users/restriction-history?" + rhParams.join("&");
  } else {
    var uParams = [];
    uParams.push("role=" + encodeURIComponent(role));
    if (_ugState.dept) uParams.push("department=" + encodeURIComponent(_ugState.dept));
    if (_ugState.class && role === "student") uParams.push("class=" + encodeURIComponent(_ugState.class));
    if (_ugState.status) uParams.push("status=" + encodeURIComponent(_ugState.status));
    if (_ugState.search) uParams.push("search=" + encodeURIComponent(_ugState.search));
    uParams.push("page=" + _ugState.page);
    uParams.push("limit=" + _ugState.limit);
    uParams.push("sortBy=" + encodeURIComponent(_ugState.sortBy));
    uParams.push("sortDir=" + encodeURIComponent(_ugState.sortDir));
    url = "/api/users?" + uParams.join("&");
  }

  return ugFetchJson(url, { headers: { Authorization: "Bearer " + tok } }, 15000)
    .then(function (res) {
      if (seq !== _ugState.loadSeq) return;
      if (loadingEl) loadingEl.style.display = "none";

      if (role === "attendance") {
        var records = Array.isArray(res) ? res : (res.records || []);
        _ugState.data = records;
        _ugState.total = records.length;
        _ugState.pages = 1;
        _ugState.stats = {
          total: records.length,
          active: records.filter(function (r) { return r.status === "present"; }).length,
          inactive: records.filter(function (r) { return r.status === "absent"; }).length,
          locked: records.filter(function (r) { return r.status === "od" || r.status === "leave"; }).length,
        };
      } else if (role === "restriction-history") {
        var logs = res.logs || [];
        var st = res.stats || {};
        _ugState.data = logs;
        _ugState.total = res.total || logs.length;
        _ugState.pages = res.pages || 1;
        _ugState.stats = {
          total: st.total || 0,
          active: st.unrestricted || 0,
          inactive: st.restricted || 0,
          locked: st.currentlyRestricted || 0
        };
      } else {
        _ugState.data = res.users || [];
        _ugState.total = res.total || 0;
        _ugState.pages = res.pages || 1;
        _ugState.stats = res.stats || { total: _ugState.total, active: 0, inactive: 0, locked: 0 };
      }

      ugUpdateStats();
      renderUGTable();
      ugUpdatePagination();
      return res;
    })
    .catch(function (err) {
      if (seq !== _ugState.loadSeq) return;
      if (loadingEl) loadingEl.style.display = "none";
      _ugState.data = [];
      ugUpdateStats(true);
      renderUGTable();
      if (typeof dbToast === "function") dbToast("Couldn’t load the user grid data", "error", err);
    });
}

function ugUpdateStats(isLoading) {
  var s = _ugState.stats || { total: 0, active: 0, inactive: 0, locked: 0 };
  var role = _ugState.role;
  var tEl = document.getElementById("ugs-total");
  var aEl = document.getElementById("ugs-active");
  var iEl = document.getElementById("ugs-inactive");
  var lEl = document.getElementById("ugs-locked");

  var lockedDisplay = (role === "attendance" || role === "restriction-history")
    ? (s.locked || 0)
    : ((Number(s.locked) || 0) + (Number(s.restricted) || 0));
  if (tEl) tEl.textContent = isLoading ? "—" : s.total;
  if (aEl) aEl.textContent = isLoading ? "—" : s.active;
  if (iEl) iEl.textContent = isLoading ? "—" : s.inactive;
  if (lEl) lEl.textContent = isLoading ? "—" : lockedDisplay;

  var tCardLbl = document.getElementById("ugs-lbl-total");
  var aCardLbl = document.getElementById("ugs-lbl-active") || document.querySelector(".ug-stat-card.active-card .ug-stat-lbl");
  var iCardLbl = document.getElementById("ugs-lbl-inactive") || document.querySelector(".ug-stat-card.inactive-card .ug-stat-lbl");
  var lCardLbl = document.getElementById("ugs-lbl-locked") || document.querySelector(".ug-stat-card.locked-card .ug-stat-lbl");

  var tIcon = document.getElementById("ugs-icon-total");
  var aIcon = document.getElementById("ugs-icon-active");
  var iIcon = document.getElementById("ugs-icon-inactive");
  var lIcon = document.getElementById("ugs-icon-locked");

  if (role === "restriction-history") {
    if (tCardLbl) tCardLbl.textContent = "Total Events";
    if (aCardLbl) aCardLbl.textContent = "Unrestricted";
    if (iCardLbl) iCardLbl.textContent = "Restricted";
    if (lCardLbl) lCardLbl.textContent = "Still Restricted";
    if (tIcon) tIcon.innerHTML = '<re-icon icon="history"></re-icon>';
    if (aIcon) aIcon.innerHTML = '<re-icon icon="check-circle"></re-icon>';
    if (iIcon) iIcon.innerHTML = '<re-icon icon="shield-alert"></re-icon>';
    if (lIcon) lIcon.innerHTML = '<re-icon icon="lock"></re-icon>';
  } else if (role === "attendance") {
    if (tCardLbl) tCardLbl.textContent = "Total Records";
    if (aCardLbl) aCardLbl.textContent = "Present Records";
    if (iCardLbl) iCardLbl.textContent = "Absent Records";
    if (lCardLbl) lCardLbl.textContent = "OD / Approved Leave";
    if (tIcon) tIcon.innerHTML = '<re-icon icon="calendar"></re-icon>';
    if (aIcon) aIcon.innerHTML = '<re-icon icon="check-circle"></re-icon>';
    if (iIcon) iIcon.innerHTML = '<re-icon icon="pause"></re-icon>';
    if (lIcon) lIcon.innerHTML = '<re-icon icon="lock"></re-icon>';
  } else if (role === "student") {
    if (tCardLbl) tCardLbl.textContent = "Total Students";
    if (aCardLbl) aCardLbl.textContent = "Active Accounts";
    if (iCardLbl) iCardLbl.textContent = "Inactive";
    if (lCardLbl) lCardLbl.textContent = "Locked / Restricted";
    if (tIcon) tIcon.innerHTML = '<re-icon icon="graduation-cap"></re-icon>';
    if (aIcon) aIcon.innerHTML = '<re-icon icon="check-circle"></re-icon>';
    if (iIcon) iIcon.innerHTML = '<re-icon icon="pause"></re-icon>';
    if (lIcon) lIcon.innerHTML = '<re-icon icon="lock"></re-icon>';
  } else if (role === "teacher") {
    if (tCardLbl) tCardLbl.textContent = "Total Faculty";
    if (aCardLbl) aCardLbl.textContent = "Active Faculty";
    if (iCardLbl) iCardLbl.textContent = "Inactive";
    if (lCardLbl) lCardLbl.textContent = "Locked / Restricted";
    if (tIcon) tIcon.innerHTML = '<re-icon icon="teacher"></re-icon>';
    if (aIcon) aIcon.innerHTML = '<re-icon icon="check-circle"></re-icon>';
    if (iIcon) iIcon.innerHTML = '<re-icon icon="pause"></re-icon>';
    if (lIcon) lIcon.innerHTML = '<re-icon icon="lock"></re-icon>';
  } else {
    if (tCardLbl) tCardLbl.textContent = "Total Admins";
    if (aCardLbl) aCardLbl.textContent = "Active Admins";
    if (iCardLbl) iCardLbl.textContent = "Inactive";
    if (lCardLbl) lCardLbl.textContent = "Locked / Restricted";
    if (tIcon) tIcon.innerHTML = '<re-icon icon="key"></re-icon>';
    if (aIcon) aIcon.innerHTML = '<re-icon icon="check-circle"></re-icon>';
    if (iIcon) iIcon.innerHTML = '<re-icon icon="pause"></re-icon>';
    if (lIcon) lIcon.innerHTML = '<re-icon icon="lock"></re-icon>';
  }
}

function ugSortIndicator(col) {
  if (_ugState.sortBy === col) {
    return _ugState.sortDir === "asc" ? ' <span style="font-size:11px;color:var(--gD);font-weight:800;">▲</span>' : ' <span style="font-size:11px;color:var(--gD);font-weight:800;">▼</span>';
  }
  return ' <span style="font-size:10px;color:var(--tdi);opacity:0.35;">↕</span>';
}

function ugCloseActionMenu(restoreFocus) {
  var existing = document.getElementById("ug-row-menu");
  if (existing && existing.parentNode) existing.parentNode.removeChild(existing);
  var closedId = _ugState.openMenuId;
  _ugState.openMenuId = null;
  var expanded = document.querySelectorAll(".ug-ib[aria-expanded='true']");
  expanded.forEach(function (btn) { btn.setAttribute("aria-expanded", "false"); });
  if (restoreFocus && closedId) {
    var btns = document.querySelectorAll(".ug-ib[data-ug-id]");
    for (var i = 0; i < btns.length; i++) {
      if (btns[i].getAttribute("data-ug-id") === String(closedId)) {
        btns[i].focus();
        break;
      }
    }
  }
}

function ugBindActionMenuListeners() {
  if (window.__ugMenuListenersBound) return;
  window.__ugMenuListenersBound = true;
  document.addEventListener("click", function (e) {
    var menu = document.getElementById("ug-row-menu");
    if (!menu) return;
    if (menu.contains(e.target) || (e.target && e.target.closest && e.target.closest(".ug-ib"))) return;
    ugCloseActionMenu(false);
  });
  document.addEventListener("keydown", function (e) {
    if (e.key === "Escape" && document.getElementById("ug-row-menu")) {
      ugCloseActionMenu(true);
    }
  });
  window.addEventListener("scroll", function (e) {
    var menu = document.getElementById("ug-row-menu");
    if (!menu) return;
    if (e.target && menu.contains && menu.contains(e.target)) return;
    ugCloseActionMenu(false);
  }, true);
  window.addEventListener("resize", function () {
    ugCloseActionMenu(false);
  });
}

function ugToggleActionMenu(triggerEl, evt) {
  if (evt && typeof evt.stopPropagation === "function") evt.stopPropagation();
  ugBindActionMenuListeners();
  var id = triggerEl ? triggerEl.getAttribute("data-ug-id") : "";
  if (!id) return;

  if (_ugState.openMenuId === id && document.getElementById("ug-row-menu")) {
    ugCloseActionMenu(false);
    return;
  }

  ugCloseActionMenu(false);

  var record = null;
  var rows = _ugState.data || [];
  for (var i = 0; i < rows.length; i++) {
    if (String(rows[i]._id) === String(id)) {
      record = rows[i];
      break;
    }
  }
  if (!record) return;

  var items = [];
  if (_ugState.role === "attendance") {
    items.push({ icon: "edit-3", label: "Edit Attendance", run: function () { openUGAttEdit(id); } });
    items.push({ icon: "trash2", label: "Delete Entry", cls: "danger", run: function () { openUGDeleteModal(id); } });
  } else {
    items.push({ icon: "edit-3", label: "Edit Profile", run: function () { openUGEdit(id); } });
    items.push({ icon: "key", label: "Reset Password", run: function () { openUGPasswordReset(id); } });
    if (record.status === "locked" || record.status === "restricted" || record.status === "suspended") {
      items.push({ icon: "lock-open", label: record.status === "restricted" ? "Unrestrict Account" : "Unlock Account", run: function () { ugUnlockAccount(id, triggerEl); } });
    } else if (record.status === "active") {
      items.push({ icon: "shield-alert", label: "Restrict Account", cls: "danger", run: function () { ugRestrictAccount(id, triggerEl); } });
      items.push({ icon: "pause", label: "Deactivate", run: function () { ugToggleStatus(id, record.status, triggerEl); } });
    } else {
      items.push({ icon: "check-circle", label: "Activate", run: function () { ugToggleStatus(id, record.status, triggerEl); } });
      items.push({ icon: "shield-alert", label: "Restrict Account", cls: "danger", run: function () { ugRestrictAccount(id, triggerEl); } });
    }
    items.push({ icon: "trash2", label: "Delete User", cls: "danger", run: function () { openUGDeleteModal(id); } });
  }

  var menu = document.createElement("div");
  menu.id = "ug-row-menu";
  menu.className = "ug-menu";
  menu.setAttribute("role", "menu");

  items.forEach(function (it) {
    var btn = document.createElement("button");
    btn.type = "button";
    btn.setAttribute("role", "menuitem");
    if (it.cls) btn.className = it.cls;

    var ic = document.createElement("re-icon");
    ic.setAttribute("icon", it.icon);
    ic.setAttribute("size", "14");
    btn.appendChild(ic);

    var lbl = document.createElement("span");
    lbl.textContent = it.label;
    btn.appendChild(lbl);

    btn.addEventListener("click", function () {
      ugCloseActionMenu(false);
      it.run();
    });
    menu.appendChild(btn);
  });

  document.body.appendChild(menu);
  _ugState.openMenuId = id;
  triggerEl.setAttribute("aria-expanded", "true");

  var rect = triggerEl.getBoundingClientRect();
  var menuRect = menu.getBoundingClientRect();
  var left = Math.max(8, Math.min(rect.right - menuRect.width, window.innerWidth - menuRect.width - 8));
  var top = rect.bottom + 6;
  if (top + menuRect.height > window.innerHeight - 8) {
    top = Math.max(8, rect.top - menuRect.height - 6);
  }
  menu.style.left = left + "px";
  menu.style.top = top + "px";
}

function renderUGTable() {
  ugCloseActionMenu(false);
  var thead = document.getElementById("ug-thead");
  var tbody = document.getElementById("ug-tbody");
  var empty = document.getElementById("ug-empty");
  var data = _ugState.data;
  var role = _ugState.role;

  if (!thead || !tbody) return;

  if (!data || data.length === 0) {
    thead.innerHTML = "";
    tbody.innerHTML = "";
    if (empty) empty.style.display = "block";
    var pagEl = document.getElementById("ug-pagination");
    if (pagEl) pagEl.style.display = "none";
    return;
  }
  if (empty) empty.style.display = "none";

  var allSelected = data.length > 0 && data.every(function (r) { return _ugState.selectedIds.has(r._id); });
  var selectAllTh = '<th style="width:36px;text-align:center;"><input type="checkbox" onchange="ugToggleSelectAll(this)" ' + (allSelected ? 'checked' : '') + '></th>';

  if (role === "restriction-history") {
    thead.innerHTML = '<tr>' +
      '<th>Date &amp; Time</th>' +
      '<th>User</th>' +
      '<th>Event</th>' +
      '<th>Reason &amp; Details</th>' +
      '<th>Actioned By</th>' +
      '<th style="width:120px;text-align:center;">Action</th>' +
      '</tr>';

    tbody.innerHTML = data.map(function (ev) {
      var dtStr = '—';
      if (ev.timestamp) {
        var dObj = new Date(ev.timestamp);
        if (!isNaN(dObj.getTime())) {
          dtStr = dObj.toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: 'numeric' }) +
            '<div style="font-size:11px;color:var(--tmu);">' +
            dObj.toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit', second: '2-digit' }) + '</div>';
        }
      }
      var isRestr = ev.eventType === 'restricted';
      var evBadgeCls = isRestr ? 'badge-locked' : 'badge-active';
      var evDot = isRestr ? '<span class="status-dot red"></span>' : '<span class="status-dot green"></span>';
      var curSt = String(ev.currentStatus || 'active').toLowerCase();
      var canLift = (curSt === 'restricted' || curSt === 'locked' || curSt === 'suspended') && ev.targetUserId;
      var curStatusNote = (curSt === 'restricted' || curSt === 'locked' || curSt === 'suspended')
        ? ' <span class="ug-rh-cur-flag">(' + escapeHtml(curSt) + ')</span>'
        : '';

      return '<tr>' +
        '<td style="white-space:nowrap;">' + dtStr + '</td>' +
        '<td>' +
          '<div style="font-weight:700;color:var(--td);">' + escapeHtml(ev.targetName || ev.targetUsername || 'User') + curStatusNote + '</div>' +
          '<div style="font-size:11px;color:var(--tmu);">' +
            (ev.targetUsername ? '<code>@' + escapeHtml(ev.targetUsername) + '</code> · ' : '') +
            escapeHtml((ev.targetRole || 'user').toUpperCase()) +
            (ev.targetTrackId ? ' · ' + escapeHtml(ev.targetTrackId) : '') +
          '</div>' +
        '</td>' +
        '<td><span class="badge ' + evBadgeCls + '">' + evDot + ' ' + escapeHtml(ev.eventLabel || (isRestr ? 'Restricted' : 'Unrestricted')) + '</span></td>' +
        '<td class="ug-rh-reason-cell">' +
          '<div class="ug-rh-reason-text">' + escapeHtml(ev.reason || '—') + '</div>' +
          (ev.logTrackId ? '<div class="ug-rh-ref">Log: ' + escapeHtml(ev.logTrackId) + (ev.referenceTrackId ? ' · Ref: ' + escapeHtml(ev.referenceTrackId) : '') + '</div>' : '') +
        '</td>' +
        '<td>' +
          '<div style="font-weight:600;color:var(--td);">' + escapeHtml(ev.actorName || 'System') + '</div>' +
          (ev.ip ? '<div style="font-size:11px;color:var(--tmu);font-family:\'JetBrains Mono\',monospace;">' + escapeHtml(ev.ip) + '</div>' : '') +
        '</td>' +
        '<td style="text-align:center;">' +
          (canLift
            ? '<button type="button" class="btn btn-sm btn-out ug-rh-lift-btn" onclick="ugUnlockAccount(\'' + escapeHtml(ev.targetUserId) + '\', this)"><re-icon icon="lock-open" size="13"></re-icon> Unrestrict</button>'
            : '<span class="ug-rh-settled">Active</span>') +
        '</td>' +
        '</tr>';
    }).join("");
  } else if (role === "attendance") {
    thead.innerHTML = '<tr>' +
      selectAllTh +
      '<th class="sortable" onclick="ugSortBy(\'studentName\')">Student Name' + ugSortIndicator('studentName') + '</th>' +
      '<th class="sortable" onclick="ugSortBy(\'date\')">Date / Period' + ugSortIndicator('date') + '</th>' +
      '<th>Class &amp; Dept</th>' +
      '<th>Subject</th>' +
      '<th class="sortable" onclick="ugSortBy(\'status\')">Status' + ugSortIndicator('status') + '</th>' +
      '<th>Remarks</th>' +
      '<th style="width:72px;text-align:center;">Actions</th>' +
      '</tr>';

    tbody.innerHTML = data.map(function (rec) {
      var isChecked = _ugState.selectedIds.has(rec._id);
      var badgeCls = (rec.status === "present") ? "badge-active" : ((rec.status === "absent") ? "badge-locked" : "badge-inactive");
      var statusLbl = (rec.status === "present") ? '<span class="status-dot green"></span> Present' : ((rec.status === "absent") ? '<span class="status-dot red"></span> Absent' : ((rec.status === "od") ? '<span class="status-dot amber"></span> On Duty' : '<span class="status-dot purple"></span> Leave'));

      return '<tr class="' + (isChecked ? 'ug-row-selected' : '') + '">' +
        '<td style="text-align:center;"><input type="checkbox" onchange="ugToggleRowSelect(\'' + rec._id + '\')" ' + (isChecked ? 'checked' : '') + '></td>' +
        '<td><div style="font-weight:700;color:var(--td);">' + escapeHtml(rec.studentName || 'Student') + '</div><div style="font-size:11px;color:var(--tmu);font-family:\'JetBrains Mono\',monospace;">' + escapeHtml(rec.regNo || '') + '</div></td>' +
        '<td><div style="font-weight:600;">' + escapeHtml(rec.date || '') + '</div><div style="font-size:11px;color:var(--tmu);">Period ' + (rec.periodNumber || 1) + '</div></td>' +
        '<td><span style="font-weight:600;">' + escapeHtml(rec.className || '') + '</span> <span style="font-size:11px;color:var(--tmu);">(' + escapeHtml(rec.department || '') + ')</span></td>' +
        '<td>' + escapeHtml(rec.subjectName || rec.subjectCode || '—') + '</td>' +
        '<td><span class="badge ' + badgeCls + '">' + statusLbl + '</span></td>' +
        '<td style="font-size:11.5px;color:var(--tmu);">' + escapeHtml(rec.remarks || '—') + '</td>' +
        '<td style="text-align:center;width:72px;">' +
        '<div class="ug-acts">' +
        '<button type="button" class="ug-ib" data-ug-id="' + escapeHtml(rec._id) + '" onclick="ugToggleActionMenu(this,event)" title="More actions" aria-label="More actions" aria-haspopup="menu" aria-expanded="false"><re-icon icon="dots-horizontal" size="15"></re-icon></button>' +
        '</div>' +
        '</td>' +
        '</tr>';
    }).join("");
  } else {
    var idColTitle = (role === "student") ? ("Reg. Number" + ugSortIndicator('registerNo')) : (role === "teacher" ? ("Emp ID" + ugSortIndicator('employeeNo')) : ("Admin ID" + ugSortIndicator('employeeNo')));
    var idColField = (role === "student") ? 'registerNo' : 'employeeNo';
    var extraColTitle = (role === "student") ? "Class &amp; Dept" : (role === "teacher" ? "Dept &amp; Designation" : "Department &amp; Access");

    thead.innerHTML = '<tr>' +
      selectAllTh +
      '<th class="sortable" onclick="ugSortBy(\'name\')">User / Name' + ugSortIndicator('name') + '</th>' +
      '<th class="sortable" onclick="ugSortBy(\'' + idColField + '\')">' + idColTitle + '</th>' +
      '<th class="sortable" onclick="ugSortBy(\'username\')">Username' + ugSortIndicator('username') + '</th>' +
      '<th>' + extraColTitle + '</th>' +
      '<th class="sortable" onclick="ugSortBy(\'status\')">Status' + ugSortIndicator('status') + '</th>' +
      '<th style="width:72px;text-align:center;">Actions</th>' +
      '</tr>';

    tbody.innerHTML = data.map(function (u) {
      var isChecked = _ugState.selectedIds.has(u._id);
      var badgeCls = (u.status === "active") ? "badge-active" : ((u.status === "locked" || u.status === "restricted" || u.status === "suspended") ? "badge-locked" : "badge-inactive");
      var badgeLbl = (u.status === "active") ? '<span class="status-dot green"></span> Active' : ((u.status === "locked") ? '<span class="status-dot red"></span> Locked' : ((u.status === "restricted") ? '<span class="status-dot red"></span> Restricted' : ((u.status === "suspended") ? '<span class="status-dot red"></span> Suspended' : '<span class="status-dot gray"></span> Inactive')));

      var idDisplay = "";
      var subInfo = "";
      if (role === "student") {
        idDisplay = '<div style="font-weight:700;font-family:\'JetBrains Mono\',monospace;color:var(--gD);">' + escapeHtml(u.registerNo || '—') + '</div>';
        subInfo = '<div style="font-weight:600;">' + escapeHtml(u.class || '—') + (u.section ? ' (' + escapeHtml(u.section) + ')' : '') + (u.isRep ? ' <re-icon icon="sparkles"></re-icon> Rep' : '') + '</div>' +
          '<div style="font-size:11px;color:var(--tmu);">' + escapeHtml(u.department || '') + '</div>';
      } else if (role === "teacher") {
        idDisplay = '<div style="font-weight:700;font-family:\'JetBrains Mono\',monospace;color:var(--gD);">' + escapeHtml(u.employeeNo || '—') + '</div>';
        subInfo = '<div style="font-weight:600;">' + escapeHtml(u.department || '') + '</div>' +
          '<div style="font-size:11px;color:var(--tmu);">' + escapeHtml(u.designation || 'Faculty') + '</div>';
      } else {
        idDisplay = '<div style="font-weight:700;font-family:\'JetBrains Mono\',monospace;color:var(--gD);">' + escapeHtml(u.employeeNo || u.role || '—') + '</div>';
        subInfo = '<div style="font-weight:600;">' + escapeHtml(u.department || 'Administration') + '</div>';
      }

      return '<tr class="' + (isChecked ? 'ug-row-selected' : '') + '">' +
        '<td style="text-align:center;"><input type="checkbox" onchange="ugToggleRowSelect(\'' + u._id + '\')" ' + (isChecked ? 'checked' : '') + '></td>' +
        '<td>' +
        '<div style="font-weight:700;color:var(--td);">' + escapeHtml(u.name || u.fullName || u.username) + '</div>' +
        '<div style="font-size:11px;color:var(--tmu);">' + escapeHtml(u.email || 'No email registered') + '</div>' +
        '</td>' +
        '<td>' + idDisplay + '</td>' +
        '<td><code style="font-size:12px;background:var(--gLt);padding:2px 6px;border-radius:4px;color:var(--gD);">@' + escapeHtml(u.username) + '</code></td>' +
        '<td>' + subInfo + '</td>' +
        '<td data-ug-status-for="' + escapeHtml(u._id) + '"><span class="badge ' + badgeCls + '">' + badgeLbl + '</span>' + (u.failedLogins > 0 ? ' <span style="font-size:10px;color:#dc2626;">(' + u.failedLogins + ' fails)</span>' : '') + '</td>' +
        '<td style="text-align:center;width:72px;">' +
        '<div class="ug-acts">' +
        '<button type="button" class="ug-ib" data-ug-id="' + escapeHtml(u._id) + '" onclick="ugToggleActionMenu(this,event)" title="More actions" aria-label="More actions" aria-haspopup="menu" aria-expanded="false"><re-icon icon="dots-horizontal" size="15"></re-icon></button>' +
        '</div>' +
        '</td>' +
        '</tr>';
    }).join("");
  }
}

function ugUpdatePagination() {
  var pagEl = document.getElementById("ug-pagination");
  var infoEl = document.getElementById("ug-page-info");
  var prevBtn = document.getElementById("ug-prev-btn");
  var nextBtn = document.getElementById("ug-next-btn");
  var numsEl = document.getElementById("ug-page-numbers");

  var page = _ugState.page;
  var pages = _ugState.pages;
  var total = _ugState.total;
  var limit = _ugState.limit;
  var data = _ugState.data;

  // When list is empty, remove/hide the pagination bar completely
  if (pagEl) {
    if (!data || data.length === 0 || total === 0) {
      pagEl.style.display = "none";
      return;
    }
    pagEl.style.display = "flex";
  }

  if (infoEl) {
    if (limit === 0 || limit >= total) {
      infoEl.textContent = 'Showing all ' + total + ' record(s)';
    } else {
      var start = (page - 1) * limit + 1;
      var end = Math.min(page * limit, total);
      infoEl.textContent = 'Showing ' + start + '–' + end + ' of ' + total + ' record(s)';
    }
  }

  if (prevBtn) prevBtn.disabled = (page <= 1);
  if (nextBtn) nextBtn.disabled = (page >= pages);

  if (numsEl) {
    var html = "";
    var maxDisplay = 5;
    var startPage = Math.max(1, page - 2);
    var endPage = Math.min(pages, startPage + maxDisplay - 1);
    if (endPage - startPage < maxDisplay - 1) {
      startPage = Math.max(1, endPage - maxDisplay + 1);
    }

    for (var p = startPage; p <= endPage; p++) {
      html += '<button class="ug-page-btn ' + (p === page ? 'active' : '') + '" onclick="ugGoToPage(' + p + ')">' + p + '</button>';
    }
    numsEl.innerHTML = html;
  }
}

function ugToggleSelectAll(chk) {
  var isChecked = chk.checked;
  var data = _ugState.data;
  if (isChecked) {
    data.forEach(function (r) { _ugState.selectedIds.add(r._id); });
  } else {
    _ugState.selectedIds.clear();
  }
  ugUpdateBulkBar();
  renderUGTable();
}

function ugToggleRowSelect(id) {
  if (_ugState.selectedIds.has(id)) {
    _ugState.selectedIds.delete(id);
  } else {
    _ugState.selectedIds.add(id);
  }
  ugUpdateBulkBar();
  renderUGTable();
}

function ugClearSelection() {
  _ugState.selectedIds.clear();
  ugUpdateBulkBar();
  renderUGTable();
}

function ugUpdateBulkBar() {
  var bar = document.getElementById("ug-bulk-bar");
  var countEl = document.getElementById("ug-bulk-count");
  var count = _ugState.selectedIds.size;

  if (bar) {
    if (count > 0) {
      bar.style.display = "flex";
      if (countEl) countEl.textContent = count + " selected";
    } else {
      bar.style.display = "none";
    }
  }
}

async function ugBulkAction(action) {
  var selected = Array.from(_ugState.selectedIds);
  if (selected.length === 0) {
    dbToast("No items selected", "warning");
    return;
  }

  var actionReason = "";
  if (action === "delete") {
    const ok = await showConfirm(
      "Are you sure you want to delete/deactivate " + selected.length + " selected user(s)?",
      "Bulk Delete Users",
      null,
      null,
      { danger: true, confirmText: "Delete Users" }
    );
    if (!ok) return;
  } else if (action === "restrict" || action === "unlock") {
    const promptRes = await ugPromptReason({
      title: action === "restrict" ? "Restrict Selected Accounts" : "Unlock / Unrestrict Selected Accounts",
      message: action === "restrict"
        ? ("Restrict " + selected.length + " selected account(s) and sign them out immediately?")
        : ("Restore access for " + selected.length + " selected account(s)?"),
      confirmText: action === "restrict" ? "Restrict Selected" : "Unlock Selected",
      danger: action === "restrict",
      placeholder: action === "restrict" ? "Reason for restricting these accounts…" : "Reason for unlocking / unrestricting…"
    });
    if (!promptRes || !promptRes.confirmed) return;
    actionReason = promptRes.reason || "";
  }

  var tok = getToken();
  var btn = document.querySelector('[onclick*="ugBulkAction(\'' + action + '\')"]');
  var busyMap = { delete: 'Deleting Selected…', activate: 'Activating…', deactivate: 'Deactivating…', restrict: 'Restricting…', unlock: 'Unlocking…' };
  var doneMap = { delete: 'Deleted Selected', activate: 'Activated', deactivate: 'Deactivated', restrict: 'Restricted', unlock: 'Unlocked' };

  var bodyObj = { userIds: selected, action: action };
  if (actionReason) bodyObj.reason = actionReason;

  withBtn(btn, {
    busy: busyMap[action] || 'Working…',
    done: doneMap[action] || 'Done'
  }, function () {
    return ugFetchJson("/api/users/bulk-action", {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: "Bearer " + tok },
      body: JSON.stringify(bodyObj)
    }, 20000)
      .then(function (res) {
        _ugState.selectedIds.clear();
        ugUpdateBulkBar();
        return ugLoadData().then(function () { return res; });
      });
  }).catch(function (err) {
    var errMap = {
      delete: "Unable to delete the selected accounts right now",
      activate: "Couldn’t activate the selected accounts",
      deactivate: "Couldn’t deactivate the selected accounts",
      restrict: "Couldn’t restrict the selected accounts",
      unlock: "Couldn’t unlock the selected accounts"
    };
    if (typeof dbToast === "function") dbToast(errMap[action] || "Couldn’t update the selected accounts", "error", err);
  });
}

function onUGFullNameInput() {
  var fullName = document.getElementById("ug-e-fullname") ? document.getElementById("ug-e-fullname").value.trim() : "";
  var firstEl = document.getElementById("ug-e-firstname");
  var lastEl = document.getElementById("ug-e-lastname");
  if (fullName) {
    var parts = fullName.split(/\s+/);
    if (firstEl && !firstEl.dataset.userModified) {
      firstEl.value = parts[0] || "";
    }
    if (lastEl && !lastEl.dataset.userModified) {
      lastEl.value = parts.slice(1).join(" ") || "";
    }
  }
}

function openUGEdit(id) {
  var user = _ugState.data.find(function (u) { return u._id === id; });
  if (!user) return;

  document.getElementById("ug-e-id").value = user._id;
  document.getElementById("ug-e-role").value = user.role;
  document.getElementById("ug-e-fullname").value = user.name || user.fullName || "";
  document.getElementById("ug-e-firstname").value = user.firstName || "";
  document.getElementById("ug-e-lastname").value = user.lastName || "";
  document.getElementById("ug-e-username").value = user.username || "";
  document.getElementById("ug-e-email").value = user.email || "";
  var statusEl = document.getElementById("ug-e-status");
  if (statusEl) {
    statusEl.value = user.status || "active";
    statusEl.dataset.origStatus = user.status || "active";
  }
  var reasonEl = document.getElementById("ug-e-reason");
  if (reasonEl) reasonEl.value = "";
  ugOnEditStatusChange();
  document.getElementById("ug-e-must-change-pw").checked = !!user.mustChangePassword;

  // Auto-split fallback if first/last are empty
  if (!user.firstName && !user.lastName && (user.name || user.fullName)) {
    var parts = (user.name || user.fullName).trim().split(/\s+/);
    document.getElementById("ug-e-firstname").value = parts[0] || "";
    document.getElementById("ug-e-lastname").value = parts.slice(1).join(" ") || "";
  }

  document.getElementById("ug-fields-student").style.display = (user.role === "student") ? "block" : "none";
  document.getElementById("ug-fields-teacher").style.display = (user.role === "teacher") ? "block" : "none";
  document.getElementById("ug-fields-admin").style.display = (['admin', 'sudo'].includes(user.role)) ? "block" : "none";

  if (user.role === "student") {
    document.getElementById("ug-e-stu-regno").value = user.registerNo || "";
    document.getElementById("ug-e-stu-trackid").value = user.trackId || user.studentTrackId || user.registerNo || "";
    document.getElementById("ug-e-stu-dept").value = user.department || "";
    document.getElementById("ug-e-stu-course-type").value = (user.courseType && user.courseType !== "None") ? user.courseType : "";
    onUGStuCourseTypeChange(user.branch || "");

    var acYear = user.academicYear || user.admissionYear || "";
    if (acYear && !acYear.includes("-")) {
      acYear = acYear + "-" + (parseInt(acYear, 10) + 1);
    }
    var yrEl = document.getElementById("ug-e-stu-year");
    if (yrEl) yrEl.value = acYear;

    var batch = user.batch || user.batchTrackId || "";
    populateUGBatches(acYear, batch);
    updateUGStuClassList(user.class || "");

    var secEl = document.getElementById("ug-e-stu-section");
    if (secEl && user.section) secEl.value = user.section;

    document.getElementById("ug-e-stu-is-rep").checked = !!user.isRep;
    var genEl = document.getElementById("ug-e-stu-gender");
    if (genEl) genEl.value = (user.gender && String(user.gender).toLowerCase() === 'female') ? 'Female' : 'Male';
    var resEl = document.getElementById("ug-e-stu-residency");
    if (resEl) resEl.value = (user.residency === 'hostel' || user.residency === 'hosteler') ? 'hostel' : 'dayscholar';
    var admEl = document.getElementById("ug-e-stu-admission-type");
    if (admEl) admEl.value = (user.admissionType && String(user.admissionType).toLowerCase().includes('lateral')) ? 'Lateral Entry' : 'Regular';
  } else if (user.role === "teacher") {
    document.getElementById("ug-e-tch-empno").value = user.employeeNo || "";
    document.getElementById("ug-e-tch-dept").value = user.department || "";
    document.getElementById("ug-e-tch-desig").value = user.designation || "Assistant Professor";
    document.getElementById("ug-e-tch-def-att").value = user.defaultAttendanceStatus || "Present";

    var pageRights = Array.isArray(user.pageRights) ? user.pageRights : [];
    var hasAdmin = !!user.isSudoAdmin || !!user.isSuperAdmin || !!user.isSubAdmin || pageRights.some(function (p) { return p && p.enabled !== false; }) || (Array.isArray(user.specials) && user.specials.some(function (s) { return s && s.option === "isAdmin" && s.value !== false; }));
    var isAll = !!user.isSudoAdmin || pageRights.some(function (p) { return p && p.enabled !== false && p.page === "*"; });

    document.getElementById("ug-e-tch-is-admin").checked = hasAdmin;
    ugToggleAdminPrivs(hasAdmin);

    document.getElementById("ug-e-right-control").checked = isAll || pageRights.some(function (p) { return p && p.enabled !== false && p.page === "control"; });
    document.getElementById("ug-e-right-manage").checked = isAll || pageRights.some(function (p) { return p && p.enabled !== false && p.page === "manage"; });
    document.getElementById("ug-e-right-timetable").checked = isAll || pageRights.some(function (p) { return p && p.enabled !== false && p.page === "timetable"; });
    document.getElementById("ug-e-right-bulk").checked = isAll || pageRights.some(function (p) { return p && p.enabled !== false && p.page === "bulk"; });
    document.getElementById("ug-e-right-settings").checked = isAll || pageRights.some(function (p) { return p && p.enabled !== false && p.page === "settings"; });
    document.getElementById("ug-e-right-reports").checked = isAll || pageRights.some(function (p) { return p && p.enabled !== false && p.page === "export"; });
    document.getElementById("ug-e-right-download").checked = isAll || pageRights.some(function (p) { return p && p.enabled !== false && p.page === "control" && p.actions && p.actions.includes("export"); });
    document.getElementById("ug-e-right-adders").checked = isAll || pageRights.some(function (p) { return p && p.enabled !== false && p.actions && p.actions.includes("create"); });
    document.getElementById("ug-e-right-deletings").checked = isAll || pageRights.some(function (p) { return p && p.enabled !== false && p.actions && p.actions.includes("delete"); });
  } else if (['admin', 'sudo'].includes(user.role)) {
    document.getElementById("ug-e-adm-dept").value = user.department || "Administration";
    document.getElementById("ug-e-adm-empno").value = user.employeeNo || "";
  }

  document.getElementById("ug-edit-modal-title").textContent = "Edit " + capitalize(user.role) + ": " + (user.name || user.fullName || user.username);
  openModal("ug-edit-modal");
}

function ugOnEditStatusChange() {
  var statusEl = document.getElementById("ug-e-status");
  var wrap = document.getElementById("ug-e-reason-wrap");
  if (!statusEl || !wrap) return;
  var cur = statusEl.value || "active";
  var orig = statusEl.dataset.origStatus || "active";
  var show = cur !== orig || cur === "restricted" || cur === "suspended" || cur === "locked";
  wrap.style.display = show ? "" : "none";
}

function ugCloseEditModal() {
  closeModal("ug-edit-modal");
}

function ugSubmitEdit() {
  var id = document.getElementById("ug-e-id").value;
  var role = document.getElementById("ug-e-role").value;
  var tok = getToken();

  var fullName = document.getElementById("ug-e-fullname").value.trim();
  var firstName = document.getElementById("ug-e-firstname").value.trim();
  var lastName = document.getElementById("ug-e-lastname").value.trim();
  var username = document.getElementById("ug-e-username").value.trim();
  var email = document.getElementById("ug-e-email").value.trim();
  var status = document.getElementById("ug-e-status").value;
  var mustChangePw = document.getElementById("ug-e-must-change-pw").checked;

  if (!fullName || !username) {
    dbToast("Full Name and Username are required", "warning");
    return;
  }

  var reasonInputEl = document.getElementById("ug-e-reason");
  var editReason = reasonInputEl ? reasonInputEl.value.trim() : "";

  var payload = {
    fullName: fullName,
    name: fullName,
    firstName: firstName,
    lastName: lastName,
    username: username,
    email: email,
    status: status,
    mustChangePassword: mustChangePw
  };
  if (editReason) payload.reason = editReason;

  if (role === "student") {
    payload.registerNo = document.getElementById("ug-e-stu-regno").value.trim();
    payload.department = document.getElementById("ug-e-stu-dept").value.trim();
    payload.class = document.getElementById("ug-e-stu-class").value.trim();
    payload.section = document.getElementById("ug-e-stu-section").value.trim();
    payload.courseType = document.getElementById("ug-e-stu-course-type").value;
    payload.branch = document.getElementById("ug-e-stu-branch").value;
    payload.academicYear = document.getElementById("ug-e-stu-year").value;
    payload.admissionYear = document.getElementById("ug-e-stu-year").value;
    payload.batch = document.getElementById("ug-e-stu-batch").value;
    payload.batchTrackId = document.getElementById("ug-e-stu-batch").value;
    payload.isRep = document.getElementById("ug-e-stu-is-rep").checked;
    var genEl = document.getElementById("ug-e-stu-gender");
    if (genEl) payload.gender = genEl.value;
    var resEl = document.getElementById("ug-e-stu-residency");
    if (resEl) payload.residency = resEl.value;
    var admEl = document.getElementById("ug-e-stu-admission-type");
    if (admEl) payload.admissionType = admEl.value;
  } else if (role === "teacher") {
    payload.employeeNo = document.getElementById("ug-e-tch-empno").value.trim();
    payload.department = document.getElementById("ug-e-tch-dept").value.trim();
    payload.designation = document.getElementById("ug-e-tch-desig").value.trim();
    payload.defaultAttendanceStatus = document.getElementById("ug-e-tch-def-att").value;

    var isAdmin = document.getElementById("ug-e-tch-is-admin").checked;
    payload.userIsAdmin = isAdmin;
    if (isAdmin) {
      var newPageRights = [];
      if (document.getElementById("ug-e-right-control").checked) newPageRights.push({ page: "control", module: "*", accessRole: "staff", scope: "institution", deptId: null, actions: ["view", "edit"], enabled: true });
      if (document.getElementById("ug-e-right-manage").checked) newPageRights.push({ page: "manage", module: "*", accessRole: "staff", scope: "institution", deptId: null, actions: ["view", "edit", "create", "delete"], enabled: true });
      if (document.getElementById("ug-e-right-timetable").checked) newPageRights.push({ page: "timetable", module: "*", accessRole: "staff", scope: "institution", deptId: null, actions: ["view", "edit", "create"], enabled: true });
      if (document.getElementById("ug-e-right-bulk").checked) newPageRights.push({ page: "bulk", module: "*", accessRole: "staff", scope: "institution", deptId: null, actions: ["view", "create", "edit"], enabled: true });
      if (document.getElementById("ug-e-right-settings").checked) newPageRights.push({ page: "settings", module: "*", accessRole: "staff", scope: "institution", deptId: null, actions: ["view", "edit"], enabled: true });
      if (document.getElementById("ug-e-right-reports").checked) newPageRights.push({ page: "export", module: "*", accessRole: "staff", scope: "institution", deptId: null, actions: ["view", "export"], enabled: true });
      if (document.getElementById("ug-e-right-download").checked) newPageRights.push({ page: "control", module: "data-export", accessRole: "staff", scope: "institution", deptId: null, actions: ["export"], enabled: true });
      if (document.getElementById("ug-e-right-adders").checked) newPageRights.push({ page: "*", module: "*", accessRole: "staff", scope: "institution", deptId: null, actions: ["create"], enabled: true });
      if (document.getElementById("ug-e-right-deletings").checked) newPageRights.push({ page: "*", module: "*", accessRole: "staff", scope: "institution", deptId: null, actions: ["delete"], enabled: true });
      payload.pageRights = newPageRights;
    } else {
      payload.pageRights = [];
    }
  } else if (['admin', 'sudo'].includes(role)) {
    payload.department = document.getElementById("ug-e-adm-dept").value.trim();
    payload.employeeNo = document.getElementById("ug-e-adm-empno").value.trim();
    payload.userIsAdmin = true;
    payload.pageRights = [{ page: "*", module: "*", accessRole: "sudoAdmin", scope: "institution", deptId: null, actions: ["view", "create", "edit", "delete", "export", "import", "manage", "execute"], enabled: true }];
  }

  var btn = document.querySelector('[onclick*="ugSubmitEdit"]');
  withBtn(btn, {
    busy: 'Saving Changes…',
    done: 'Saved Changes',
    doneMs: 700,
    onDone: function () { ugCloseEditModal(); }
  }, function () {
    return fetch("/api/users/" + id, {
      method: "PUT",
      headers: { "Content-Type": "application/json", Authorization: "Bearer " + tok },
      body: JSON.stringify(payload)
    })
      .then(function (r) { return r.json(); })
      .then(function (res) {
        if (res.error) throw new Error(res.error);
        ugLoadData();
        return res;
      });
  }).catch(function (_dbErr) {
    if (typeof dbToast === "function") dbToast('Couldn’t save the account changes', 'error', _dbErr);
  });
}

function ugExportCSV() {
  var data = _ugState.data || [];
  if (data.length === 0) {
    dbToast("No data available to export", "warning");
    return;
  }

  var role = _ugState.role;
  var csvRows = [];

  if (role === "student") {
    csvRows.push([
      "Register Number", "Track ID", "Full Name", "First Name", "Last Name",
      "Username", "Email", "Department", "Course Level", "Branch",
      "Academic Year", "Batch", "Class", "Section", "Class Rep",
      "Status", "Failed Logins", "Last Active", "Created At"
    ]);
    data.forEach(function (u) {
      csvRows.push([
        u.registerNo || "",
        u.trackId || u.studentTrackId || "",
        u.name || u.fullName || "",
        u.firstName || "",
        u.lastName || "",
        u.username || "",
        u.email || "",
        u.department || "",
        u.courseType || "UG",
        u.branch || "",
        u.academicYear || u.admissionYear || "",
        u.batch || u.batchTrackId || "",
        u.class || "",
        u.section || "",
        u.isRep ? "Yes" : "No",
        u.status || "active",
        u.failedLogins || 0,
        u.lastLogin ? new Date(u.lastLogin).toISOString() : "Never",
        u.createdAt ? new Date(u.createdAt).toISOString() : ""
      ]);
    });
  } else if (role === "teacher") {
    csvRows.push([
      "Employee Number", "Track ID", "Full Name", "First Name", "Last Name",
      "Username", "Email", "Department", "Designation",
      "Default Attendance Status", "Is Admin", "Page Rights",
      "Status", "Failed Logins", "Last Active", "Created At"
    ]);
    data.forEach(function (u) {
      var rights = Array.isArray(u.pageRights) ? u.pageRights.map(function(p){ return p.page; }).join("; ") : "";
      var isAdm = !!u.isSudoAdmin || !!u.isSuperAdmin || !!u.isSubAdmin || (Array.isArray(u.specials) && u.specials.some(function(s){ return s && s.option === "isAdmin"; }));
      csvRows.push([
        u.employeeNo || "",
        u.trackId || "",
        u.name || u.fullName || "",
        u.firstName || "",
        u.lastName || "",
        u.username || "",
        u.email || "",
        u.department || "",
        u.designation || "Faculty",
        u.defaultAttendanceStatus || "Present",
        isAdm ? "Yes" : "No",
        rights,
        u.status || "active",
        u.failedLogins || 0,
        u.lastLogin ? new Date(u.lastLogin).toISOString() : "Never",
        u.createdAt ? new Date(u.createdAt).toISOString() : ""
      ]);
    });
  } else if (['admin', 'sudo'].includes(role)) {
    csvRows.push([
      "Employee Number / ID", "Track ID", "Full Name", "Username",
      "Email", "Department", "Role", "Admin Rights",
      "Status", "Failed Logins", "Last Active", "Created At"
    ]);
    data.forEach(function (u) {
      csvRows.push([
        u.employeeNo || "",
        u.trackId || "",
        u.name || u.fullName || "",
        u.username || "",
        u.email || "",
        u.department || "Administration",
        u.role || "admin",
        "all",
        u.status || "active",
        u.failedLogins || 0,
        u.lastLogin ? new Date(u.lastLogin).toISOString() : "Never",
        u.createdAt ? new Date(u.createdAt).toISOString() : ""
      ]);
    });
  } else if (role === "restriction-history") {
    csvRows.push([
      "Timestamp", "Event", "Target Name", "Username", "Track ID", "Role",
      "Current Status", "Reason", "Reference Track ID", "Log Track ID", "Actioned By", "IP"
    ]);
    data.forEach(function (ev) {
      csvRows.push([
        ev.timestamp ? new Date(ev.timestamp).toISOString() : "",
        ev.eventLabel || ev.eventType || "",
        ev.targetName || "",
        ev.targetUsername || "",
        ev.targetTrackId || "",
        ev.targetRole || "",
        ev.currentStatus || "",
        ev.reason || "",
        ev.referenceTrackId || "",
        ev.logTrackId || "",
        ev.actorName || "",
        ev.ip || ""
      ]);
    });
  } else if (role === "attendance") {
    csvRows.push([
      "Date", "Period", "Student Name", "Register Number",
      "Student Track ID", "Class", "Department",
      "Subject Code", "Subject Name", "Status", "Remarks"
    ]);
    data.forEach(function (r) {
      csvRows.push([
        r.date || "",
        r.periodNumber || 1,
        r.studentName || "",
        r.regNo || "",
        r.studentTrackId || "",
        r.className || "",
        r.department || "",
        r.subjectCode || "",
        r.subjectName || "",
        r.status || "",
        (r.remarks || "").replace(/,/g, " ")
      ]);
    });
  }

  var csvContent = "data:text/csv;charset=utf-8,\uFEFF" + csvRows.map(function (e) {
    return e.map(function (cell) {
      return '"' + String(cell === undefined || cell === null ? "" : cell).replace(/"/g, '""') + '"';
    }).join(",");
  }).join("\n");

  var encodedUri = encodeURI(csvContent);
  var link = document.createElement("a");
  link.setAttribute("href", encodedUri);
  link.setAttribute("download", "muster_" + role + "_full_export_" + todayIST() + ".csv");
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  dbToast('<re-icon icon="download"></re-icon> Exported ' + data.length + " " + role + " records with all fields to CSV");
}

function openUGPasswordReset(id) {
  var user = _ugState.data.find(function (u) { return u._id === id; });
  if (!user) return;

  document.getElementById("ug-pw-user-id").value = user._id;
  document.getElementById("ug-pw-new").value = "";
  document.getElementById("ug-pw-conf").value = "";
  document.getElementById("ug-pw-force-change").checked = true;

  var desc = document.getElementById("ug-pw-user-desc");
  if (desc) {
    desc.textContent = "Setting a new password for @" + user.username + " (" + (user.name || user.fullName) + ") will terminate all active sessions.";
  }

  openModal("ug-pw-modal");
}

function ugClosePwModal() {
  closeModal("ug-pw-modal");
}

function ugSubmitPasswordReset() {
  var id = document.getElementById("ug-pw-user-id").value;
  var nw = document.getElementById("ug-pw-new").value.trim();
  var conf = document.getElementById("ug-pw-conf").value.trim();
  var forceChange = document.getElementById("ug-pw-force-change").checked;

  if (!nw || !conf) {
    dbToast("Please enter and confirm the new password", "warning");
    return;
  }
  if (nw.length < 8) {
    dbToast("Password must be at least 8 characters long", "warning");
    return;
  }
  if (nw !== conf) {
    dbToast("Passwords do not match", "warning");
    return;
  }

  var tok = getToken();
  var btn = document.querySelector('[onclick*="ugSubmitPasswordReset"]');
  withBtn(btn, {
    busy: 'Updating Password…',
    done: 'Updated Password',
    doneMs: 700,
    onDone: function () { ugClosePwModal(); }
  }, function () {
    return fetch("/api/users/" + id + "/reset-password", {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: "Bearer " + tok },
      body: JSON.stringify({ newPassword: nw, requireChangeOnLogin: forceChange })
    })
      .then(function (r) { return r.json(); })
      .then(function (res) {
        if (res.error) throw new Error(res.error);
        ugLoadData();
        return res;
      });
  }).catch(function (_dbErr) {
    if (typeof dbToast === "function") dbToast('We couldn’t reset the password just now', 'error', _dbErr);
  });
}

function ugSetRowPendingStatus(id, label) {
  var cell = document.querySelector('[data-ug-status-for="' + id + '"]');
  if (!cell) return null;
  var prevHtml = cell.innerHTML;
  cell.innerHTML = '<span class="badge ug-badge-pending"><span class="db-spin ug-inline-spin"></span> ' + escapeHtml(label) + '</span>';
  return function restore() {
    if (cell.isConnected !== false) cell.innerHTML = prevHtml;
  };
}

var _ugReasonResolver = null;

function ugPromptReason(opts) {
  opts = opts || {};
  return new Promise(function (resolve) {
    var modal = document.getElementById("ug-reason-modal");
    if (!modal) {
      resolve({ confirmed: true, reason: "" });
      return;
    }
    _ugReasonResolver = resolve;
    var titleEl = document.getElementById("ug-reason-modal-title");
    var msgEl = document.getElementById("ug-reason-modal-msg");
    var inputEl = document.getElementById("ug-reason-modal-input");
    var confirmBtn = document.getElementById("ug-reason-modal-confirm");
    if (titleEl) titleEl.textContent = opts.title || "Confirm Account Action";
    if (msgEl) msgEl.textContent = opts.message || "";
    if (inputEl) {
      inputEl.value = "";
      inputEl.placeholder = opts.placeholder || "Enter an optional reason for Restriction History…";
    }
    if (confirmBtn) {
      confirmBtn.textContent = opts.confirmText || "Confirm";
      if (opts.danger) {
        confirmBtn.style.background = "#dc2626";
        confirmBtn.style.borderColor = "#dc2626";
        confirmBtn.style.color = "#fff";
      } else {
        confirmBtn.style.background = "";
        confirmBtn.style.borderColor = "";
        confirmBtn.style.color = "";
      }
    }
    openModal("ug-reason-modal");
    if (inputEl) setTimeout(function () { inputEl.focus(); }, 60);
  });
}

function ugCloseReasonModal(confirmed) {
  var inputEl = document.getElementById("ug-reason-modal-input");
  var reason = inputEl ? inputEl.value.trim() : "";
  closeModal("ug-reason-modal");
  var resolver = _ugReasonResolver;
  _ugReasonResolver = null;
  if (typeof resolver === "function") {
    resolver({ confirmed: !!confirmed, reason: confirmed ? reason : "" });
  }
}

async function ugRestrictAccount(id, triggerBtn) {
  var promptRes = await ugPromptReason({
    title: "Restrict Account",
    message: "This will immediately block sign-in and end all active sessions for this user.",
    confirmText: "Restrict Account",
    danger: true,
    placeholder: "Reason for restricting this account…"
  });
  if (!promptRes || !promptRes.confirmed) return;

  var tok = getToken();
  var btn = triggerBtn || document.querySelector('.ug-ib[data-ug-id="' + id + '"]');
  var restoreStatus = ugSetRowPendingStatus(id, 'Restricting…');
  var payload = { status: "restricted" };
  if (promptRes.reason) payload.reason = promptRes.reason;

  withBtn(btn, { busy: 'Restricting…', done: 'Restricted', iconOnly: true, doneMs: 400 }, function () {
    return ugFetchJson("/api/users/" + id, {
      method: "PUT",
      headers: { "Content-Type": "application/json", Authorization: "Bearer " + tok },
      body: JSON.stringify(payload)
    }, 15000)
      .then(function (res) {
        return ugLoadData().then(function () {
          if (typeof dbToast === "function") dbToast('Account restricted.', 'success');
          return res;
        });
      });
  }).catch(function (err) {
    if (restoreStatus) restoreStatus();
    if (typeof dbToast === "function") dbToast('Couldn’t restrict the account', 'error', err);
  });
}

async function ugUnlockAccount(id, triggerBtn) {
  var promptRes = await ugPromptReason({
    title: "Unlock / Unrestrict Account",
    message: "Restore sign-in access for this account?",
    confirmText: "Restore Access",
    danger: false,
    placeholder: "Reason for unlocking or lifting restriction…"
  });
  if (!promptRes || !promptRes.confirmed) return;

  var tok = getToken();
  var btn = triggerBtn || document.querySelector('[onclick*="ugUnlockAccount(\'' + id + '\')"]') || document.querySelector('.ug-ib[data-ug-id="' + id + '"]');
  var restoreStatus = ugSetRowPendingStatus(id, 'Unlocking…');
  var bodyObj = {};
  if (promptRes.reason) bodyObj.reason = promptRes.reason;

  withBtn(btn, { busy: 'Unlocking…', done: 'Unlocked', iconOnly: true, doneMs: 400 }, function () {
    return ugFetchJson("/api/users/" + id + "/unlock", {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: "Bearer " + tok },
      body: JSON.stringify(bodyObj)
    }, 15000)
      .then(function (res) {
        return ugLoadData().then(function () {
          if (typeof dbToast === "function") dbToast('Account unlocked successfully.', 'success');
          return res;
        });
      });
  }).catch(function (_dbErr) {
    if (restoreStatus) restoreStatus();
    if (typeof dbToast === "function") dbToast('Couldn’t unlock the account', 'error', _dbErr);
  });
}

function ugToggleStatus(id, currentStatus, triggerBtn) {
  var newStatus = (currentStatus === "active") ? "inactive" : "active";
  var tok = getToken();
  var btn = triggerBtn || document.querySelector('[onclick*="ugToggleStatus(\'' + id + '\'"]') || document.querySelector('.ug-ib[data-ug-id="' + id + '"]');
  var pendingLabel = newStatus === "active" ? 'Activating…' : 'Deactivating…';
  var restoreStatus = ugSetRowPendingStatus(id, pendingLabel);
  withBtn(btn, {
    busy: newStatus === "active" ? 'Activating Account…' : 'Deactivating…',
    done: newStatus === "active" ? 'Activated Account' : 'Deactivated',
    iconOnly: true,
    doneMs: 400
  }, function () {
    return ugFetchJson("/api/users/" + id, {
      method: "PUT",
      headers: { "Content-Type": "application/json", Authorization: "Bearer " + tok },
      body: JSON.stringify({ status: newStatus })
    }, 15000)
      .then(function (res) {
        return ugLoadData().then(function () {
          if (typeof dbToast === "function") {
            dbToast(newStatus === "active" ? 'Account activated.' : 'Account deactivated.', 'success');
          }
          return res;
        });
      });
  }).catch(function (err) {
    if (restoreStatus) restoreStatus();
    if (typeof dbToast === "function") {
      dbToast(newStatus === "active" ? "Couldn’t activate the account" : "Couldn’t deactivate the account", "error", err);
    }
  });
}

function openUGDeleteModal(id) {
  var rec = _ugState.data.find(function (u) { return u._id === id; });
  var role = _ugState.role;
  var delIdInput = document.getElementById("ug-del-id");
  var delRoleInput = document.getElementById("ug-del-role");
  var titleEl = document.getElementById("ug-del-title");
  var msgEl = document.getElementById("ug-del-msg");

  if (delIdInput) delIdInput.value = id;
  if (delRoleInput) delRoleInput.value = role;

  if (role === "attendance") {
    if (titleEl) titleEl.textContent = "Delete Attendance Entry?";
    if (msgEl) msgEl.textContent = "Are you sure you want to permanently delete this attendance record for " + (rec ? rec.studentName : "this student") + "?";
  } else {
    var name = rec ? (rec.name || rec.fullName || rec.username) : "this user";
    if (titleEl) titleEl.textContent = "Delete User: " + name + "?";
    if (msgEl) msgEl.textContent = "Permanently remove @" + (rec ? rec.username : "") + " and associated profile? A snapshot will be saved in the Undo log.";
  }

  var modal = document.getElementById("ug-del-modal");
  if (modal) openModal(modal);
}

function ugCloseDeleteModal() {
  var modal = document.getElementById("ug-del-modal");
  if (modal) closeModal(modal);
}

function ugConfirmDeleteRecord() {
  var id = document.getElementById("ug-del-id").value;
  var role = document.getElementById("ug-del-role").value || _ugState.role;
  if (!id) return;

  var tok = getToken();
  var url = (role === "attendance") ? ("/api/attendance/" + id) : ("/api/users/" + id);
  var btn = document.querySelector('[onclick*="ugConfirmDeleteRecord"]');

  withBtn(btn, {
    busy: 'Deleting…',
    done: 'Deleted',
    doneMs: 700,
    onDone: function () { ugCloseDeleteModal(); }
  }, function () {
    return fetch(url, {
      method: "DELETE",
      headers: { Authorization: "Bearer " + tok }
    })
      .then(function (r) { return r.json().then(function (d) { return { ok: r.ok, data: d }; }); })
      .then(function (res) {
        if (!res.ok || (res.data && res.data.error)) {
          throw new Error((res.data && res.data.error) || "Delete failed");
        }
        _ugState.selectedIds.delete(id);
        ugUpdateBulkBar();
        ugLoadData();
        return res.data;
      });
  }).catch(function (_dbErr) {
    if (typeof dbToast === "function") dbToast('Couldn’t delete the record', 'error', _dbErr);
  });
}

function openUGAttEdit(id) {
  var rec = _ugState.data.find(function (r) { return r._id === id; });
  if (!rec) return;

  document.getElementById("ug-att-rec-id").value = rec._id;
  document.getElementById("ug-att-student-trackid").value = rec.studentTrackId || "";
  document.getElementById("ug-att-student-name").textContent = rec.studentName + " (" + (rec.regNo || rec.studentTrackId) + ")";
  document.getElementById("ug-att-meta").textContent = (rec.className || "") + " · " + (rec.subjectName || "") + " · " + (rec.date || "") + " (Period " + (rec.periodNumber || 1) + ")";
  document.getElementById("ug-att-status").value = rec.status || "present";
  document.getElementById("ug-att-remarks").value = rec.remarks || "";

  openModal("ug-att-modal");
}

function ugCloseAttModal() {
  closeModal("ug-att-modal");
}

function ugSubmitAttEdit() {
  var id = document.getElementById("ug-att-rec-id").value;
  var statusVal = document.getElementById("ug-att-status").value;
  var remarksVal = document.getElementById("ug-att-remarks").value.trim();
  var studentTrackId = document.getElementById("ug-att-student-trackid").value;
  var tok = getToken();
  var btn = document.querySelector('[onclick*="ugSubmitAttEdit"]');
  withBtn(btn, {
    busy: 'Saving Record…',
    done: 'Saved Record',
    doneMs: 700,
    onDone: function () { ugCloseAttModal(); }
  }, function () {
    return fetch("/api/attendance/" + id, {
      method: "PUT",
      headers: { "Content-Type": "application/json", Authorization: "Bearer " + tok },
      body: JSON.stringify({ status: statusVal, remarks: remarksVal, studentTrackId: studentTrackId })
    })
      .then(function (r) { return r.json(); })
      .then(function (res) {
        if (res.error) throw new Error(res.error);
        ugLoadData();
        return res;
      });
  }).catch(function (_dbErr) {
    if (typeof dbToast === "function") dbToast('Couldn’t update the attendance record', 'error', _dbErr);
  });
}

function formatTimeAgo(date) {
  if (!date || isNaN(date.getTime())) return "Never";
  var seconds = Math.floor((new Date() - date) / 1000);
  if (seconds < 60) return "Just now";
  var minutes = Math.floor(seconds / 60);
  if (minutes < 60) return minutes + "m ago";
  var hours = Math.floor(minutes / 60);
  if (hours < 24) return hours + "h ago";
  var days = Math.floor(hours / 24);
  if (days < 30) return days + "d ago";
  return date.toLocaleDateString();
}

function capitalize(str) {
  if (!str) return "";
  return str.charAt(0).toUpperCase() + str.slice(1);
}

function escapeHtml(str) {
  if (!str) return "";
  return String(str)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

// Modals / Clear Storage
function openClearStorageModal() {
  openModal("m-clear-storage");
}
function confirmClearStorage() {
  var checked = document.querySelectorAll(
    "#m-clear-storage input[type=checkbox]:checked",
  );

  if (checked.length === 0) {
    dbToast("Select at least one item");
    return;
  }

  var clearedToken = false;
  checked.forEach(function (c) {
    if (c.value === "eams_token") clearedToken = true;
    sessionStorage.removeItem(c.value);
  });

  closeModalBg("m-clear-storage");

  if (clearedToken) {
    setTimeout(function () {
      window.location.href = "/signin";
    }, 600);
  }
}
async function requestDestructivePassword() {
  var pw = await showPrompt("Enter your delete/admin password to authorize this destructive action:", "", "Admin Authorization", { type: "password", placeholder: "Admin password..." });
  if (!pw || !String(pw).trim()) return null;
  return String(pw).trim();
}

async function confirmAttendanceDelete(mode) {
  var tok = getToken();

  if (mode === "all") {
    const ok = await showConfirm(
      "Delete ALL attendance records?\n\nThis will purge all class session attendance data permanently.",
      "Clear All Attendance",
      null,
      null,
      { danger: true, confirmText: "Delete All Records" }
    );
    if (!ok) return;
    var pwAll = await requestDestructivePassword();
    if (!pwAll) return;

    var btnAll = document.querySelector('[onclick*="confirmAttendanceDelete(\'all\')"]');
    withBtn(btnAll, {
      busy: 'Deleting All Records…',
      done: 'Deleted All Records',
      doneMs: 700,
      onDone: function () { closeModalBg("m-attendance-date"); }
    }, function () {
      return fetch("/api/attendance/all", {
        method: "DELETE",
        headers: {
          "Content-Type": "application/json",
          Authorization: "Bearer " + tok,
          "X-Delete-Password": pwAll,
        },
      }).then(function (r) {
        if (r.ok) {
          return r;
        }
        return r.json().then(function (d) { throw new Error(d.error || "Failed"); });
      });
    }).catch(function (_dbErr) {
      if (typeof dbToast === "function") dbToast('Unable to delete the attendance records right now', 'error', _dbErr);
    });
  } else {
    var from = document.getElementById("att-del-from")?.value;

    var to = document.getElementById("att-del-to")?.value;

    if (!from || !to) {
      dbToast("Select date range");
      return;
    }

    const okRange = await showConfirm(
      "Clear attendance records from " + from + " to " + to + "?",
      "Clear Attendance Range",
      null,
      null,
      { danger: true, confirmText: "Clear Range" }
    );
    if (!okRange) return;
    var pwRange = await requestDestructivePassword();
    if (!pwRange) return;

    var btnRange = document.querySelector('[onclick*="confirmAttendanceDelete(\'range\')"]');
    withBtn(btnRange, {
      busy: 'Deleting Range…',
      done: 'Deleted Range',
      doneMs: 700,
      onDone: function () { closeModalBg("m-attendance-date"); }
    }, function () {
      return fetch("/api/attendance/clear", {
        method: "DELETE",
        headers: {
          "Content-Type": "application/json",
          Authorization: "Bearer " + tok,
        },
        body: JSON.stringify({ from: from, to: to, password: pwRange }),
      }).then(function (r) {
        if (r.ok) return r;
        return r.json().then(function (d) { throw new Error((d && d.error) || "Failed"); });
      });
    }).catch(function (_dbErr) {
      if (typeof dbToast === "function") dbToast('Something went wrong while deleting the attendance records', 'error', _dbErr);
    });
  }
}

async function deleteAttendance(id) {
  var tok = getToken();

  const ok = await showConfirm(
    "Delete this attendance record? This cannot be undone.",
    "Delete Attendance Record",
    null,
    null,
    { danger: true, confirmText: "Delete Record" }
  );
  if (!ok) return;

  var btn = document.querySelector('[onclick*="deleteAttendance(\'' + id + '\')"]');
  withBtn(btn, { busy: 'Deleting…', done: 'Deleted' }, function () {
    return fetch("/api/attendance/" + id, {
      method: "DELETE",
      headers: { Authorization: "Bearer " + tok },
    }).then(function (r) {
      if (!r.ok) throw new Error("Delete failed");
      ugApplyFilters();
      return r;
    });
  }).catch(function (_dbErr) {
    if (typeof dbToast === "function") dbToast('Couldn’t delete the attendance record', 'error', _dbErr);
  });
}

// Special Password
function toggleSppwEye() {
  var inp = document.getElementById("sppw-input");

  if (inp) inp.type = inp.type === "password" ? "text" : "password";
}
function verifySpecialPw() {
  var pw = document.getElementById("sppw-input")?.value;

  var onSuccess = document.getElementById("sppw-on-success")?.value || "";

  if (!pw) {
    dbToast("Enter your password");
    return;
  }

  var tok = getToken();
  var btn = document.getElementById("sppw-submit-btn");

  withBtn(btn, {
    busy: 'Verifying…',
    done: 'Verified',
    doneMs: 600,
    onDone: function () {
      closeModalBg("m-special-pw");
      if (onSuccess && typeof window[onSuccess] === "function") {
        window[onSuccess]();
      }
    }
  }, function () {
    return fetch("/api/auth/verify-password", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: "Bearer " + tok,
      },
      body: JSON.stringify({ password: pw }),
    })
      .then(function (r) {
        return r.json().then(function (d) { return { ok: r.ok, data: d }; });
      })
      .then(function (res) {
        if (!res.ok || !res.data || !res.data.verified) {
          throw new Error("Password not accepted");
        }
        return res.data;
      });
  }).catch(function () {
    if (typeof dbToast === "function") dbToast("Password not accepted. Please check it and try again.", "error");
  });
}

// ── Page Loader Controller (Adapted from Admin Portal) ──
var loaderMsgEl = document.getElementById('loader-msg');
var loaderEtaEl = document.getElementById('loader-eta');

function setLoaderMsg(idx, text) {
  if (!loaderMsgEl) return;
  loaderMsgEl.classList.add('msg-fade');
  setTimeout(function () {
    loaderMsgEl.textContent = text;
    loaderMsgEl.classList.remove('msg-fade');
    for (var s = 0; s < 5; s++) {
      var dot = document.getElementById('lstep-' + s);
      if (!dot) continue;
      dot.className = 'loader-step' + (s < idx ? ' done' : s === idx ? ' active' : '');
    }
  }, 120);
}

function formatEta(ms) {
  var sec = Math.max(1, Math.round(ms / 1000));
  return sec + 's';
}

// Init
(function () {
  setLoaderMsg(0, 'Checking System Privileges…');

  updateClock();
  setInterval(updateClock, 1000);

  var _etaMs = 1200;
  var _etaTick = setInterval(function () {
    if (_etaMs <= 0) return;
    _etaMs = Math.max(0, _etaMs - 200);
    if (loaderEtaEl) {
      if (_etaMs > 0) {
        loaderEtaEl.innerHTML = 'ETA: <span class="eta-time">' + formatEta(_etaMs) + '</span> — loading control telemetry';
      } else {
        loaderEtaEl.innerHTML = '<re-icon icon="check"></re-icon> Finalizing system panel…';
      }
    }
  }, 200);

  setTimeout(function () {
    setLoaderMsg(1, 'Loading System Services & Health…');
  }, 300);

  setTimeout(function () {
    setLoaderMsg(2, 'Gathering User Matrix & Danger Zones…');
  }, 600);

  setTimeout(function () {
    setLoaderMsg(3, 'Synchronizing Audit Streams…');
  }, 900);

  setTimeout(function () {
    setLoaderMsg(4, 'Readying Control Panel…');
    clearInterval(_etaTick);
    if (loaderEtaEl) loaderEtaEl.innerHTML = '<re-icon icon="check"></re-icon> System ready';
    var loader = document.getElementById('page-loader');
    if (loader) {
      loader.classList.add('loader-fade');
      setTimeout(function () {
        loader.style.display = 'none';
      }, 360);
    }
  }, 1300);
})();
// Legacy #m-delete-adder confirm handler (modal opened via Data & Safety confirm dialog)
async function confirmDeleteAdder() {
  var selected = Array.from(
    document.querySelectorAll(".adder-chk:checked"),
  ).map(function (c) {
    return c.value;
  });

  if (selected.length === 0) {
    dbToast("Select at least one collection");
    return;
  }

  const ok = await showConfirm(
    "Permanently delete: " + selected.join(", ") + "? This cannot be undone.",
    "Permanent Deletion",
    null,
    null,
    { danger: true, confirmText: "Permanently Delete" }
  );
  if (!ok) return;

  var pw = await requestDestructivePassword();
  if (!pw) return;

  var tok = getToken();
  var btn = document.querySelector('[onclick*="confirmDeleteAdder"]');
  withBtn(btn, {
    busy: 'Deleting Selected…',
    done: 'Deleted Selected',
    doneMs: 700,
    onDone: function () { closeModalBg("m-delete-adder"); }
  }, function () {
    return fetch("/api/system/delete-adder", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: "Bearer " + tok,
      },
      body: JSON.stringify({ collections: selected, password: pw }),
    })
      .then(function (r) { return r.json(); })
      .then(function (d) {
        if (d.success) {
          return d;
        }
        throw new Error(d.error || "Delete failed");
      });
  }).catch(function (_dbErr) {
    if (typeof dbToast === "function") dbToast('Couldn’t delete the selected data', 'error', _dbErr);
  });
}

// Clear Storage select-all
function toggleClearAll(el) {
  document.querySelectorAll(".clr-chk").forEach(function (c) {
    c.checked = el.checked;
  });
}

// Navigation helpers
function goBack() {
  if (window.MusterSidebar) window.MusterSidebar.goHome();
}

//  BROADCASTS & LIVE ANNOUNCEMENTS
var _bcState = {
  history: [],
  historyFilter: 'all',
  historyShowAll: false,
  counts: { all: 0, student: 0, teacher: 0, hod: 0, principal: 0, admin: 0, loaded: false },
  canSendEmergency: false,
  isLiveBannerActive: false,
  activeBannerData: null
};

var BC_KIND_INFO = {
  announcement: { label: 'Announcement', badge: 'ANNOUNCEMENT', days: 7, durLabel: '7 days', hint: 'General notices for the college or a department. Stays active for 7 days and shows on Sign-in page and Smart Boards.' },
  alert:        { label: 'Alert',        badge: 'ALERT',        days: 1, durLabel: '24 hours', hint: 'Urgent schedule changes, hall updates, or same-day deadlines. Pushes to Smart Boards and portals for 24 hours.' },
  circular:     { label: 'Circular',     badge: 'CIRCULAR',     days: null, durLabel: 'Kept for good', hint: 'Formal institutional circulars. Saved permanently in the Circulars archive and shown on the Sign-in page.' },
  reminder:     { label: 'Reminder',     badge: 'REMINDER',     days: null, durLabel: 'Until deadline', hint: 'Time-bound reminders for exams, fees, or submissions. Stays active until the chosen deadline.' },
  update:       { label: 'Update',       badge: 'UPDATE',       days: 3, durLabel: '3 days', hint: 'Timetable releases, system updates, and news highlights. Active across portals and inbox for 3 days.' },
  emergency:    { label: 'Emergency',    badge: 'EMERGENCY',    days: null, durLabel: 'Until retracted', hint: 'Campus safety emergency. Locks portals with a mandatory acknowledgment modal & pushes to all Smart Boards until retracted.' }
};

function _bcCurrentUserName() {
  try {
    var u = JSON.parse(sessionStorage.getItem('eams_user') || sessionStorage.getItem('user') || '{}') || {};
    return u.name || u.fullName || u.username || 'Admin';
  } catch (_) {
    return 'Admin';
  }
}

function _bcInitials(name) {
  var parts = String(name || 'AD').trim().split(/\s+/).filter(Boolean);
  if (parts.length >= 2) return (parts[0][0] + parts[parts.length - 1][0]).toUpperCase();
  return String(parts[0] || 'AD').slice(0, 2).toUpperCase();
}

function _bcFormatShortDate(dt) {
  if (!dt) return '';
  var d = new Date(dt);
  if (isNaN(d.getTime())) return '';
  return d.toLocaleDateString('en-GB', { day: 'numeric', month: 'short' });
}

function _bcFormatDateTime(dt) {
  if (!dt) return '';
  var d = new Date(dt);
  if (isNaN(d.getTime())) return '';
  var now = new Date();
  var sameDay = d.toDateString() === now.toDateString();
  var timeStr = d.toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' });
  if (sameDay) return 'Today, ' + timeStr;
  return d.toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short' });
}

function _bcAudienceLabel(roles, isForcedAll) {
  if (isForcedAll || (Array.isArray(roles) && roles.includes('all'))) return 'Everyone';
  var map = { teacher: 'Teachers', student: 'Students', hod: 'HODs', principal: 'Principal', admin: 'Admins' };
  var list = (roles || []).map(function (r) { return map[r] || r; }).filter(Boolean);
  return list.length ? list.join(', ') : 'None selected';
}

function _bcComputeReach() {
  if (!_bcState.counts.loaded) return 0;
  var c = _bcState.counts;
  if (document.getElementById('bc-role-all')?.checked || document.getElementById('bc-emergency')?.checked) {
    return c.all || 0;
  }
  var total = 0;
  if (document.getElementById('bc-role-students')?.checked) total += (c.student || 0);
  if (document.getElementById('bc-role-teachers')?.checked) {
    total += (c.teacher || 0);
  } else {
    var sub = 0;
    if (document.getElementById('bc-role-hod')?.checked) sub += (c.hod || 0);
    if (document.getElementById('bc-role-principal')?.checked) sub += (c.principal || 0);
    if (document.getElementById('bc-role-admin')?.checked) sub += (c.admin || 0);
    total += Math.min(sub, c.teacher || sub);
  }
  return total;
}

function loadBroadcastAudience() {
  apiCall('GET', '/system/broadcast/audience')
    .then(function (res) {
      if (res && res.counts) {
        _bcState.counts = Object.assign({ loaded: true }, res.counts, { loaded: true });
      }
      _bcState.canSendEmergency = Boolean(res && res.canSendEmergency);
      var lockEl = document.getElementById('bc-emg-lock');
      if (lockEl) {
        lockEl.innerHTML = _bcState.canSendEmergency
          ? '<re-icon icon="shield" size="13"></re-icon>'
          : '<re-icon icon="lock" size="13"></re-icon>';
        lockEl.title = _bcState.canSendEmergency
          ? 'Permitted for your role'
          : 'Principal or Sudo Admin required';
      }
      var emgTile = document.querySelector('#pg-broadcasts .bc-kind-tile[data-kind="emergency"]');
      if (emgTile) emgTile.classList.toggle('is-locked', !_bcState.canSendEmergency);
      updateBroadcastComposerUI();
    })
    .catch(function () {
      updateBroadcastComposerUI();
    });
}

function selectBroadcastKind(kind) {
  if (kind === 'emergency' && _bcState.counts.loaded && !_bcState.canSendEmergency) {
    dbToast('Emergency broadcasts require Principal or Sudo Admin privileges.', 'warn');
    return;
  }
  var catInput = document.getElementById('bc-category');
  var emgChk = document.getElementById('bc-emergency');
  var isEmg = kind === 'emergency';
  if (catInput) catInput.value = isEmg ? 'alert' : kind;
  if (emgChk) emgChk.checked = isEmg;

  document.querySelectorAll('#pg-broadcasts .bc-kind-tile').forEach(function (tile) {
    var active = tile.dataset.kind === kind;
    tile.classList.toggle('selected', active);
    tile.setAttribute('aria-pressed', active ? 'true' : 'false');
  });

  syncControlBroadcastTypeUI();
  updateBroadcastComposerUI();
}

function toggleForceAllRoles(chk) {
  ['bc-role-teachers', 'bc-role-students', 'bc-role-hod', 'bc-role-principal', 'bc-role-admin'].forEach(function (id) {
    var el = document.getElementById(id);
    if (el) el.disabled = !!chk.checked;
  });
  _syncBroadcastRolePillStyles();
  updateBroadcastComposerUI();
}

function toggleBroadcastRolePill(role) {
  var allChk = document.getElementById('bc-role-all');
  var roleMap = {
    all: 'bc-role-all',
    teacher: 'bc-role-teachers',
    student: 'bc-role-students',
    hod: 'bc-role-hod',
    principal: 'bc-role-principal',
    admin: 'bc-role-admin'
  };
  var target = document.getElementById(roleMap[role]);
  if (!target) return;

  if (role === 'all') {
    var nextAll = !target.checked;
    target.checked = nextAll;
    if (nextAll) {
      ['teacher', 'student', 'hod', 'principal', 'admin'].forEach(function (r) {
        var el = document.getElementById(roleMap[r]);
        if (el) { el.checked = false; el.disabled = true; }
      });
    } else {
      ['teacher', 'student', 'hod', 'principal', 'admin'].forEach(function (r) {
        var el = document.getElementById(roleMap[r]);
        if (el) el.disabled = false;
      });
      var tEl = document.getElementById('bc-role-teachers');
      var sEl = document.getElementById('bc-role-students');
      if (tEl) tEl.checked = true;
      if (sEl) sEl.checked = true;
    }
  } else {
    if (allChk && allChk.checked) {
      allChk.checked = false;
      ['teacher', 'student', 'hod', 'principal', 'admin'].forEach(function (r) {
        var el = document.getElementById(roleMap[r]);
        if (el) { el.disabled = false; el.checked = (r === role); }
      });
    } else {
      target.checked = !target.checked;
    }
  }
  _syncBroadcastRolePillStyles();
  updateBroadcastComposerUI();
}

function _syncBroadcastRolePillStyles() {
  var allChk = document.getElementById('bc-role-all')?.checked;
  var roleMap = {
    all: 'bc-role-all',
    teacher: 'bc-role-teachers',
    student: 'bc-role-students',
    hod: 'bc-role-hod',
    principal: 'bc-role-principal',
    admin: 'bc-role-admin'
  };
  document.querySelectorAll('#pg-broadcasts .bc-role-pill').forEach(function (btn) {
    var r = btn.dataset.role;
    var checked = r === 'all' ? Boolean(allChk) : (!allChk && Boolean(document.getElementById(roleMap[r])?.checked));
    btn.classList.toggle('selected', checked);
    btn.classList.toggle('is-forced', r === 'all' && checked);
    btn.setAttribute('aria-pressed', checked ? 'true' : 'false');
  });
}

function toggleBroadcastFineTune() {
  var drawer = document.getElementById('bc-finetune-drawer');
  var btn = document.getElementById('bc-ft-toggle-btn');
  if (!drawer) return;
  var opening = drawer.style.display === 'none' || !drawer.style.display;
  drawer.style.display = opening ? 'block' : 'none';
  if (btn) btn.textContent = opening ? 'Done' : 'Change';
}

function syncControlBroadcastTypeUI() {
  var cat = document.getElementById('bc-category')?.value || 'announcement';
  var endsWrap = document.getElementById('bc-ends-at-wrap');
  var emgChk = document.getElementById('bc-emergency');
  var statusEl = document.getElementById('bc-status');
  if (endsWrap) endsWrap.style.display = (cat === 'reminder' && !(emgChk && emgChk.checked)) ? 'block' : 'none';
  if (emgChk && cat !== 'alert') emgChk.checked = false;
  if (statusEl && typeof MusterBroadcast !== 'undefined') {
    var m = MusterBroadcast.getMeta(cat, '', emgChk && emgChk.checked);
    if (!statusEl.dataset.userEdited) statusEl.value = m.defaultStatus || 'normal';
  }
  var kindKey = (cat === 'alert' && emgChk && emgChk.checked) ? 'emergency' : cat;
  var hintEl = document.getElementById('bc-kind-hint');
  if (hintEl && BC_KIND_INFO[kindKey]) hintEl.textContent = BC_KIND_INFO[kindKey].hint;
}

function updateBroadcastComposerUI() {
  var cat = document.getElementById('bc-category')?.value || 'announcement';
  var isEmg = Boolean(cat === 'alert' && document.getElementById('bc-emergency')?.checked);
  var kindKey = isEmg ? 'emergency' : cat;
  var kindInfo = BC_KIND_INFO[kindKey] || BC_KIND_INFO.announcement;

  var msgRaw = document.getElementById('bc-msg')?.value || '';
  var msgTrim = msgRaw.trim();
  var charEl = document.getElementById('bc-char-count');
  if (charEl) charEl.textContent = msgRaw.length + ' character' + (msgRaw.length === 1 ? '' : 's');

  // Roles & Reach
  _syncBroadcastRolePillStyles();
  var reach = _bcComputeReach();
  var isAll = Boolean(document.getElementById('bc-role-all')?.checked);
  var roles = [];
  if (isAll || isEmg) roles = ['all'];
  else {
    if (document.getElementById('bc-role-teachers')?.checked) roles.push('teacher');
    if (document.getElementById('bc-role-students')?.checked) roles.push('student');
    if (document.getElementById('bc-role-hod')?.checked) roles.push('hod');
    if (document.getElementById('bc-role-principal')?.checked) roles.push('principal');
    if (document.getElementById('bc-role-admin')?.checked) roles.push('admin');
  }
  var audLabel = _bcAudienceLabel(roles, isAll || isEmg);
  var reachFmt = reach > 0 ? reach.toLocaleString('en-IN') : '';
  var reachHint = document.getElementById('bc-reach-hint');
  if (reachHint) {
    reachHint.textContent = _bcState.counts.loaded
      ? ('About ' + reach.toLocaleString('en-IN') + ' people will get this. Everyone ignores the roles and reaches every account.')
      : 'Select which portal roles should receive this broadcast.';
  }

  // Delivery surfaces & fine-tune
  var showBanner = document.getElementById('bc-show-banner')?.checked !== false;
  var sendInbox = document.getElementById('bc-send-inbox')?.checked !== false;
  var boardsSupported = isEmg || cat === 'alert' || cat === 'announcement';
  var boardsEl = document.getElementById('bc-send-boards');
  var boardsRow = document.getElementById('bc-surface-boards-row');
  if (boardsRow) boardsRow.classList.toggle('is-disabled', !boardsSupported);
  if (boardsEl) boardsEl.disabled = !boardsSupported;
  var sendBoards = boardsSupported && (boardsEl ? boardsEl.checked : true);

  var signinShown = isEmg || cat === 'announcement' || cat === 'circular';
  var signinTag = document.getElementById('bc-signin-tag');
  if (signinTag) signinTag.textContent = signinShown ? 'Set by type · Shown' : 'Set by type · Hidden';

  var durVal = document.getElementById('bc-duration')?.value || '10';
  var bannerSub = document.getElementById('bc-surface-banner-sub');
  if (bannerSub) bannerSub.textContent = 'A banner, plus a popup that stays ' + durVal + ' s';

  var statusEl = document.getElementById('bc-status');
  var statusVal = statusEl?.value || '';
  var badgeText = !statusEl?.dataset.userEdited
    ? 'Auto (' + (statusVal === 'imp' ? 'IMP' : statusVal === 'new' ? 'New' : 'Normal') + ')'
    : (statusVal ? statusVal.toUpperCase() : 'Auto');
  var levelSel = document.getElementById('bc-level');
  var lookLabel = levelSel && levelSel.selectedIndex >= 0 ? levelSel.options[levelSel.selectedIndex].text : 'Standard';
  var ftSum = document.getElementById('bc-finetune-summary');
  if (ftSum) ftSum.textContent = 'Badge: ' + badgeText + ' · Look: ' + lookLabel + ' · Popup: ' + durVal + ' seconds';

  // Live Previews
  var fallbackMsg = 'Your message will appear here as you type.';
  var displayMsg = msgTrim || fallbackMsg;
  var senderName = _bcCurrentUserName();

  var prevBannerBadge = document.getElementById('bc-prev-banner-badge');
  var prevBannerText = document.getElementById('bc-prev-banner-text');
  var prevBannerState = document.getElementById('bc-prev-banner-state');
  var prevBannerBlock = document.getElementById('bc-prev-block-banner');
  var prevPortalBar = document.getElementById('bc-prev-portal-banner');
  if (prevBannerBadge) prevBannerBadge.textContent = kindInfo.badge;
  if (prevBannerText) prevBannerText.textContent = displayMsg;
  if (prevBannerState) prevBannerState.textContent = showBanner ? 'On' : 'Off';
  if (prevBannerBlock) prevBannerBlock.classList.toggle('is-muted', !showBanner);
  if (prevPortalBar) prevPortalBar.classList.toggle('is-emergency', isEmg);

  var prevSigninText = document.getElementById('bc-prev-signin-text');
  var prevSigninState = document.getElementById('bc-prev-signin-state');
  var prevSigninBlock = document.getElementById('bc-prev-block-signin');
  if (prevSigninText) prevSigninText.textContent = displayMsg;
  if (prevSigninState) prevSigninState.textContent = signinShown ? 'Set by type' : 'Off for this type';
  if (prevSigninBlock) prevSigninBlock.classList.toggle('is-muted', !signinShown);

  var prevBoardBadge = document.getElementById('bc-prev-board-badge');
  var prevBoardText = document.getElementById('bc-prev-board-text');
  var prevBoardState = document.getElementById('bc-prev-board-state');
  var prevBoardBlock = document.getElementById('bc-prev-block-board');
  var prevBoardBox = document.getElementById('bc-prev-board-box');
  var prevClock = document.getElementById('bc-prev-clock');
  if (prevBoardBadge) prevBoardBadge.textContent = kindInfo.badge;
  if (prevBoardText) prevBoardText.textContent = displayMsg;
  if (prevBoardState) prevBoardState.textContent = !boardsSupported ? 'Alerts & announcements only' : (sendBoards ? 'On' : 'Off');
  if (prevBoardBlock) prevBoardBlock.classList.toggle('is-muted', !sendBoards);
  if (prevBoardBox) prevBoardBox.classList.toggle('is-emergency', isEmg);
  if (prevClock) prevClock.textContent = new Date().toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit', hour12: false });

  var prevAv = document.getElementById('bc-prev-av');
  var prevInboxText = document.getElementById('bc-prev-inbox-text');
  var prevInboxMeta = document.getElementById('bc-prev-inbox-meta');
  var prevInboxState = document.getElementById('bc-prev-inbox-state');
  var prevInboxBlock = document.getElementById('bc-prev-block-inbox');
  if (prevAv) prevAv.textContent = _bcInitials(senderName);
  if (prevInboxText) prevInboxText.textContent = displayMsg;
  if (prevInboxMeta) prevInboxMeta.textContent = kindInfo.label + ' · ' + senderName + ' · just now';
  if (prevInboxState) prevInboxState.textContent = sendInbox ? 'On' : 'Off';
  if (prevInboxBlock) prevInboxBlock.classList.toggle('is-muted', !sendInbox);

  // Ready to send panel
  var readyAud = document.getElementById('bc-ready-audience');
  if (readyAud) {
    readyAud.textContent = _bcState.counts.loaded
      ? (audLabel + ' · about ' + reachFmt + ' people')
      : audLabel;
  }

  var readyDur = document.getElementById('bc-ready-duration');
  if (readyDur) {
    if (kindInfo.days) {
      var targetDt = new Date(Date.now() + kindInfo.days * 86400000);
      readyDur.textContent = kindInfo.durLabel + ', until ' + _bcFormatShortDate(targetDt);
    } else if (cat === 'reminder') {
      var endsRaw = document.getElementById('bc-ends-at')?.value;
      readyDur.textContent = endsRaw ? ('Until ' + _bcFormatShortDate(endsRaw)) : 'Until deadline date';
    } else {
      readyDur.textContent = kindInfo.durLabel;
    }
  }

  var readyNote = document.getElementById('bc-ready-note');
  if (readyNote) {
    readyNote.textContent = _bcState.isLiveBannerActive
      ? 'Sending replaces the broadcast on air now. It stays in History.'
      : 'Nothing is live on air right now. Sending puts it live immediately and records it in History.';
  }

  var sendBtn = document.getElementById('bc-send-btn');
  var sendLbl = document.getElementById('bc-send-btn-lbl');
  if (sendBtn) sendBtn.classList.toggle('is-emergency', isEmg);
  if (sendLbl && !(sendBtn && sendBtn.disabled)) {
    sendLbl.textContent = _bcState.counts.loaded && reach > 0
      ? ('Send to ' + reachFmt + ' people')
      : 'Send broadcast';
  }
}

function _renderActiveLiveBanner() {
  var banner = document.getElementById('bc-active-banner');
  var badgeEl = document.getElementById('bc-active-badge');
  var expEl = document.getElementById('bc-active-exp');
  var textEl = document.getElementById('bc-active-text');
  var metaEl = document.getElementById('bc-active-meta');
  var iconEl = document.getElementById('bc-active-icon');
  var bcast = _bcState.activeBannerData;
  if (!banner) return;

  if (bcast && bcast.systemBannerActive && bcast.systemBannerMessage) {
    _bcState.isLiveBannerActive = true;
    banner.style.display = 'flex';
    var isEmg = Boolean(bcast.systemBannerEmergency);
    banner.classList.toggle('is-emergency', isEmg);
    var lvl = bcast.systemBannerLevel || 'info';
    var bMeta = (typeof MusterBroadcast !== 'undefined')
      ? MusterBroadcast.getMeta(bcast.systemBannerCategory, lvl, isEmg)
      : { key: bcast.systemBannerCategory || 'announcement', badge: isEmg ? 'EMERGENCY' : 'ANNOUNCEMENT', icon: isEmg ? 'siren' : 'bullhorn' };

    if (badgeEl) badgeEl.textContent = bMeta.badge || 'ANNOUNCEMENT';
    if (textEl) textEl.textContent = bcast.systemBannerMessage;
    if (iconEl) iconEl.innerHTML = '<re-icon icon="' + (bMeta.icon || 'bullhorn') + '" size="18"></re-icon>';

    // Enrich with matching active history item if loaded
    var histMatch = (_bcState.history || []).find(function (h) {
      return h && h.active !== false && h.message === bcast.systemBannerMessage;
    }) || (_bcState.history || []).find(function (h) { return h && h.active !== false; });

    var expTxt = '';
    if (isEmg) expTxt = 'Until retracted';
    else if (bcast.systemBannerCategory === 'circular') expTxt = 'Kept for good';
    else if (bcast.systemBannerEndsAt) expTxt = 'Ends ' + _bcFormatShortDate(bcast.systemBannerEndsAt);
    else if (bcast.systemBannerExpiresAt) expTxt = 'Ends ' + _bcFormatShortDate(bcast.systemBannerExpiresAt);
    else if (histMatch && (histMatch.endsAt || histMatch.expiresAt)) expTxt = 'Ends ' + _bcFormatShortDate(histMatch.endsAt || histMatch.expiresAt);
    if (expEl) expEl.textContent = expTxt;

    var parts = [];
    var rolesLabel = _bcAudienceLabel(bcast.targetRoles || (histMatch && histMatch.targetRoles) || [], bcast.isForcedAll || (histMatch && histMatch.isForcedAll));
    if (rolesLabel) parts.push(rolesLabel);
    if (histMatch && histMatch.dispatchedBy) {
      parts.push('sent by ' + (histMatch.dispatchedBy.name || histMatch.dispatchedBy.username || 'Admin') + ' ' + _bcFormatDateTime(histMatch.dispatchedAt));
    } else if (bcast.updatedAt) {
      parts.push('updated ' + _bcFormatDateTime(bcast.updatedAt));
    }
    var surfaces = ['portal banner'];
    if (isEmg || bMeta.key === 'announcement' || bMeta.key === 'circular') surfaces.push('sign-in page');
    if (isEmg || bMeta.key === 'announcement' || bMeta.key === 'alert') surfaces.push('smart boards');
    parts.push(surfaces.join(', '));
    if (metaEl) metaEl.textContent = parts.join(' · ');
  } else {
    _bcState.isLiveBannerActive = false;
    banner.style.display = 'none';
  }
  updateBroadcastComposerUI();
}

function loadActiveBroadcastStatus() {
  fetch('/api/settings/public')
    .then(function (r) { return r.json(); })
    .then(function (pub) {
      if (pub.broadcast && pub.broadcast.defaultPopupDurationSec) {
        var durEl = document.getElementById('bc-duration');
        if (durEl && !durEl.dataset.userEdited) durEl.value = String(pub.broadcast.defaultPopupDurationSec);
      }
      if (pub.institution) {
        var shortN = pub.institution.institutionShort || '';
        document.title = shortN ? ('Muster – Control Center | ' + shortN) : 'Muster – Control Center';
      }
    }).catch(function () { });

  apiCall('GET', '/settings/broadcast')
    .then(function (bcast) {
      _bcState.activeBannerData = bcast || null;
      _renderActiveLiveBanner();
    })
    .catch(function () { });
}

function sendBroadcast() {
  var msg = document.getElementById('bc-msg').value.trim();
  if (!msg) {
    dbToast('Please write a message first', 'warn');
    document.getElementById('bc-msg')?.focus();
    return;
  }

  var isForcedAll = Boolean(document.getElementById('bc-role-all')?.checked);
  var targetRoles = [];
  if (isForcedAll) {
    targetRoles = ['all'];
  } else {
    if (document.getElementById('bc-role-teachers')?.checked) targetRoles.push('teacher');
    if (document.getElementById('bc-role-students')?.checked) targetRoles.push('student');
    if (document.getElementById('bc-role-hod')?.checked) targetRoles.push('hod');
    if (document.getElementById('bc-role-principal')?.checked) targetRoles.push('principal');
    if (document.getElementById('bc-role-admin')?.checked) targetRoles.push('admin');
  }

  if (targetRoles.length === 0) {
    dbToast('Please select at least one audience group', 'warn');
    return;
  }

  var category = document.getElementById('bc-category')?.value || 'announcement';
  var level = document.getElementById('bc-level')?.value || 'info';
  var duration = parseInt(document.getElementById('bc-duration')?.value, 10) || 10;
  var showBanner = document.getElementById('bc-show-banner')?.checked !== false;
  var sendInbox = document.getElementById('bc-send-inbox')?.checked !== false;
  var sendBoards = document.getElementById('bc-send-boards')?.checked !== false;
  var emergency = Boolean(category === 'alert' && document.getElementById('bc-emergency')?.checked);
  var statusTier = document.getElementById('bc-status')?.value || '';
  var endsAtRaw = document.getElementById('bc-ends-at')?.value || '';
  var endsAt = endsAtRaw ? new Date(endsAtRaw).toISOString() : null;
  var sendBtn = document.getElementById('bc-send-btn');

  var payload = {
    message: msg,
    category: category,
    level: level,
    emergency: emergency,
    targetRoles: targetRoles,
    isForcedAll: isForcedAll,
    popupDurationSec: duration,
    showBanner: showBanner,
    sendInbox: sendInbox,
    sendBoards: sendBoards
  };
  if (statusTier) payload.statusTier = statusTier;
  if (endsAt && category === 'reminder') payload.endsAt = endsAt;

  withBtn(sendBtn, {
    busy: 'Sending…',
    done: 'Sent',
    onDone: function () { updateBroadcastComposerUI(); }
  }, function () {
    return fetch('/api/system/broadcast/send', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Authorization': 'Bearer ' + getToken()
      },
      body: JSON.stringify(payload)
    })
      .then(function (r) { return r.json(); })
      .then(function (res) {
        if (res && res.error) throw new Error(res.error);
        document.getElementById('bc-msg').value = '';
        loadActiveBroadcastStatus();
        loadBroadcastHistory();
        notifyControlSettingsChanged('broadcast');
        return res;
      });
  }).catch(function (_dbErr) {
    updateBroadcastComposerUI();
    if (typeof dbToast === 'function') dbToast('We couldn’t send the announcement just now', 'error', _dbErr);
  });
}

function retractControlBroadcast(id) {
  var btn = (typeof event !== 'undefined' && event && event.target) ? event.target.closest('button') : null;
  withBtn(btn, { busy: 'Clearing…', done: 'Cleared' }, function () {
    return fetch('/api/system/broadcast/clear', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Authorization': 'Bearer ' + getToken()
      },
      body: JSON.stringify(id ? { id: id } : {})
    })
      .then(function (r) { return r.json(); })
      .then(function (res) {
        if (res && res.success) {
          loadActiveBroadcastStatus();
          loadBroadcastHistory();
          notifyControlSettingsChanged('broadcast');
          return res;
        }
        throw new Error((res && res.error) || 'Retraction failed');
      });
  }).catch(function (_dbErr) {
    if (typeof dbToast === 'function') dbToast('Turning off the announcement didn’t work', 'error', _dbErr);
  });
}

function clearActiveBroadcast() {
  retractControlBroadcast(null);
}

function filterBroadcastHistory(cat) {
  _bcState.historyFilter = cat || 'all';
  document.querySelectorAll('#bc-hist-filters .bc-hf-chip').forEach(function (btn) {
    btn.classList.toggle('active', btn.dataset.cat === _bcState.historyFilter);
  });
  renderBroadcastHistoryTable();
}

function toggleBroadcastHistoryLimit() {
  _bcState.historyShowAll = !_bcState.historyShowAll;
  renderBroadcastHistoryTable();
}

function renderBroadcastHistoryTable() {
  var tbody = document.getElementById('bc-history-tbody');
  var totalPill = document.getElementById('bc-hist-total-pill');
  var showingEl = document.getElementById('bc-history-showing');
  var moreBtn = document.getElementById('bc-history-more-btn');
  if (!tbody) return;

  var allItems = _bcState.history || [];
  if (totalPill) totalPill.textContent = String(allItems.length);

  var q = (document.getElementById('bc-history-search')?.value || '').trim().toLowerCase();
  var filtered = allItems.filter(function (item) {
    var catKey = item.category || 'announcement';
    if (_bcState.historyFilter !== 'all' && catKey !== _bcState.historyFilter) return false;
    if (!q) return true;
    var msg = (item.message || '').toLowerCase();
    var sender = (item.dispatchedBy?.name || item.dispatchedBy?.username || '').toLowerCase();
    return msg.includes(q) || sender.includes(q) || catKey.includes(q);
  });

  if (filtered.length === 0) {
    tbody.innerHTML = '<tr><td colspan="6" style="text-align:center;padding:30px;color:#607464;">No broadcasts match this filter.</td></tr>';
    if (showingEl) showingEl.textContent = 'Showing 0 of ' + allItems.length;
    if (moreBtn) moreBtn.style.display = 'none';
    return;
  }

  var visible = _bcState.historyShowAll ? filtered : filtered.slice(0, 5);
  if (showingEl) showingEl.textContent = 'Showing ' + visible.length + ' of ' + filtered.length;
  if (moreBtn) {
    if (filtered.length > 5) {
      moreBtn.style.display = '';
      moreBtn.textContent = _bcState.historyShowAll ? 'Show top 5' : 'View all history';
    } else {
      moreBtn.style.display = 'none';
    }
  }

  tbody.innerHTML = visible.map(function (item) {
    var isEmg = Boolean(item.emergency && item.category === 'alert');
    var catKey = item.category || 'announcement';
    var typeLabel = isEmg ? 'Emergency' : (BC_KIND_INFO[catKey]?.label || 'Announcement');
    var typeCls = 'bc-type-pill is-' + (isEmg ? 'emergency' : catKey);
    var aud = _bcAudienceLabel(item.targetRoles || [], item.isForcedAll || (item.targetRoles || []).includes('all'));

    var deliveredHtml = '<strong>' + Number(item.sentCount || 0).toLocaleString('en-IN') + '</strong>';
    if (item.failedCount > 0) {
      deliveredHtml += '<div class="bc-hist-sub" style="color:#dc2626;font-weight:600;">' + item.failedCount + ' failed</div>';
    }

    var authorName = item.dispatchedBy?.name || item.dispatchedBy?.username || 'Admin';
    var timeStr = _bcFormatDateTime(item.dispatchedAt);

    var isLive = item.active !== false && (!item.expiresAt || new Date(item.expiresAt).getTime() > Date.now());
    var statusHtml = '';
    if (item.retractedAt) {
      statusHtml = '<span class="bc-st-pill">Retracted</span>';
    } else if (isLive && catKey === 'circular') {
      statusHtml = '<span class="bc-st-pill">Archived</span>';
    } else if (isLive) {
      statusHtml = '<span class="bc-st-pill on-air">On air</span> <button type="button" class="bc-btn-ghost" style="height:28px;padding:0 11px;font-size:11px;margin-left:6px;" onclick="retractControlBroadcast(\'' + escapeHtml(String(item._id)) + '\')">Retract</button>';
    } else {
      statusHtml = '<span class="bc-st-pill">Ended</span>';
    }

    return '<tr>' +
      '<td class="bc-hist-msg-cell" title="' + escapeHtml(item.message || '') + '">' + escapeHtml(item.message || '—') + '</td>' +
      '<td><span class="' + typeCls + '">' + escapeHtml(typeLabel) + '</span></td>' +
      '<td>' + escapeHtml(aud) + '</td>' +
      '<td>' + deliveredHtml + '</td>' +
      '<td><div>' + escapeHtml(authorName) + '</div><div class="bc-hist-sub">' + escapeHtml(timeStr) + '</div></td>' +
      '<td>' + statusHtml + '</td>' +
      '</tr>';
  }).join('');
}

function loadBroadcastHistory() {
  var tbody = document.getElementById('bc-history-tbody');
  if (!tbody) return;

  fetch('/api/system/broadcast/history', {
    headers: { 'Authorization': 'Bearer ' + getToken() }
  })
    .then(function (r) {
      if (!r.ok) throw new Error('Request failed');
      return r.json();
    })
    .then(function (list) {
      _bcState.history = Array.isArray(list) ? list : [];
      _renderActiveLiveBanner();
      renderBroadcastHistoryTable();
    })
    .catch(function () {
      tbody.innerHTML = '<tr><td colspan="6" style="text-align:center;padding:30px;color:#dc2626;">Unable to load the announcement history right now. Please try again.</td></tr>';
      if (typeof dbToast === 'function') dbToast('Unable to load the announcement history right now. Please try again.', 'error');
    });
}
