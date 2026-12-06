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
  "backup",
  "archive",
  "recycle-bin",
  "undo",
  "data",
  "broadcasts",
];

// Guard & Initial Route Boot (runs on DOMContentLoaded so _ugState is initialized)
document.addEventListener('DOMContentLoaded', function () {
  currentUser = getUser();
  if (!currentUser) return;
  applyControlTabRestrictions();
  refreshExportCount();
  updateRecycleBadge();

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
  var backupBtn = document.querySelector('.sb-item[data-page="backup"]');
  var backupPg = document.getElementById('pg-backup');
  window.MusterFeatureLock.setTabLocked(backupBtn, backupOff, 'Database Backup switched off in Settings (models.modelBackup)');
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
  var undoBtn = document.getElementById('sb-nav-recycle-bin');
  var undoPg = document.getElementById('pg-undo') || document.getElementById('pg-recycle-bin');
  window.MusterFeatureLock.setTabLocked(undoBtn, undoOff, 'Undo / Recycle Bin switched off in Settings (models.modelUndo)');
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
function nav(page) {
  if (page === 'undo') page = 'recycle-bin';
  if (PAGE_NAMES.indexOf(page) === -1) page = 'overview';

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
  var pg = document.getElementById("pg-" + page);
  if (!pg && page === "recycle-bin") pg = document.getElementById("pg-undo");
  if (pg) pg.classList.add("act");

  document.querySelectorAll(".sb-item").forEach(function (el) {
    el.classList.remove("act");
  });
  var activeBtn = document.querySelector('.sb-item[data-page="' + page + '"]') || document.querySelector('.sb-item[onclick*="' + page + '"]');
  if (!activeBtn && page === 'recycle-bin') {
    activeBtn = document.getElementById('sb-nav-recycle-bin') || document.querySelector('.sb-item[onclick*="undo"]');
  }
  if (activeBtn) {
    activeBtn.classList.add("act");
  } else {
    var idx = PAGE_NAMES.indexOf(page);
    var items = document.querySelectorAll(".sb-item");
    if (idx >= 0 && items[idx]) items[idx].classList.add("act");
  }

  if (page === "overview") {
    loadOverview();
    loadHealth();
  }
  if (page === "usergrid") {
    ugInit();
  }
  if (page === "broadcasts") {
    loadActiveBroadcastStatus();
    loadBroadcastHistory();
  }
  if (page === "data") refreshExportCount();
  if (page === "backup") loadBackupPage();
  if (page === "archive" && typeof window.archiveInit === 'function') window.archiveInit();
  if (page === "recycle-bin" || page === "undo") loadRecycleBinPage();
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
        if (typeof showToast === "function") showToast((data && data.error) || "Failed to load portal settings");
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
    .catch(function (err) {
      if (typeof showToast === "function") showToast("Failed to load portal settings: " + (err && err.message ? err.message : ""));
    });
}

function setTriState(key, mode, btn) {
  var prevMode = CONTROL_PAGES_STATE[key] || "enabled";
  applyTriStateUI(key, mode);
  var payload = {};
  CONTROL_PAGES_KEYS.forEach(function (k) {
    payload[k] = CONTROL_PAGES_STATE[k] || "enabled";
  });

  if (typeof dbToast === "function") dbToast("Saving portal visibility…", "saving");
  apiCall("PUT", "/settings/pages", { value: payload })
    .then(function (res) {
      if (res && res.error) throw new Error(res.error);
      syncControlPublishedPagesState(payload);
      if (typeof dbToast === "function") dbToast("Portal visibility updated", "success", key + " → " + mode);
    })
    .catch(function (err) {
      applyTriStateUI(key, prevMode);
      if (typeof dbToast === "function") dbToast("Save failed", "error", (err && err.message) || "Could not update portal visibility");
      else if (typeof showToast === "function") showToast("Error saving portal visibility: " + ((err && err.message) || ""));
    });
}
window.setTriState = setTriState;
window.loadControlPages = loadControlPages;

function toggleBulkChatUi(enabled) {
  if (typeof dbToast === "function") dbToast("Saving bulk chat toggle…", "saving");
  apiCall("PUT", "/settings/pages", { value: { bulkChatUi: !!enabled } })
    .then(function (res) {
      if (res && res.error) throw new Error(res.error);
      notifyControlSettingsChanged("pages");
      if (typeof dbToast === "function") dbToast("Bulk chat UI updated", "success", enabled ? "Enabled" : "Disabled");
    })
    .catch(function (err) {
      var chk = document.getElementById("chk-bulk-chat-ui");
      if (chk) chk.checked = !enabled;
      if (typeof dbToast === "function") dbToast("Save failed", "error", (err && err.message) || "Failed to save bulkChatUi");
    });
}
window.toggleBulkChatUi = toggleBulkChatUi;

// Overview
function loadOverview() {
  // Show maintenance banner from DB
  apiCall("GET", "/settings/maintenance")
    .then(function (maint) {
      var banner = document.getElementById("maint-banner");
      if (banner) {
        if (maint && maint.active) banner.classList.remove("hidden");
        else banner.classList.add("hidden");
      }
    })
    .catch(function () { });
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
      // Top cards (optional - only present in some layouts)
      var oDs = document.getElementById("ov-data-size");
      if (oDs) oDs.textContent = (d.dataSize || "—") + " MB";
      var oSs = document.getElementById("ov-storage-size");
      if (oSs) oSs.textContent = (d.storageSize || "—") + " MB";
      var oIs = document.getElementById("ov-index-size");
      if (oIs) oIs.textContent = (d.indexSize || "—") + " MB";
      var oTd = document.getElementById("ov-total-docs");
      if (oTd) oTd.textContent = d.totalDocs || "—";
      // Storage bar (optional - only present in some layouts)
      var bar = document.getElementById("ov-storage-bar");
      var desc = document.getElementById("ov-storage-desc");
      var usedLbl = document.getElementById("ov-used-label");
      var freeLbl = document.getElementById("ov-free-label");
      var totalLbl = document.getElementById("ov-total-label");
      if (bar) {
        var used = parseFloat(d.storageSize);
        var total = d.fsTotalSize ? parseFloat(d.fsTotalSize) : null;
        var free = total ? total - parseFloat(d.fsUsedSize || used) : null;
        var pct = total
          ? Math.min(100, (parseFloat(d.fsUsedSize || used) / total) * 100).toFixed(1)
          : null;
        if (total) {
          bar.style.width = pct + "%";
          bar.style.background =
            pct > 80
              ? "linear-gradient(90deg,#dc2626,#ef4444)"
              : pct > 60
                ? "linear-gradient(90deg,#d97706,#fbbf24)"
                : "linear-gradient(90deg,#2e7d32,#66bb6a)";
          if (desc) desc.textContent = "Disk: " + pct + "% used of " + total + " MB total";
          if (usedLbl) usedLbl.textContent = "Used: " + parseFloat(d.fsUsedSize).toFixed(0) + " MB";
          if (freeLbl) freeLbl.textContent = "Free: " + free.toFixed(0) + " MB";
          if (totalLbl) totalLbl.textContent = "Total: " + total + " MB";
        } else {
          // Atlas free tier — show data size vs 512MB limit
          var limit = 512;
          var usedMB = parseFloat(d.storageSize);
          var pctUsed = Math.min(100, (usedMB / limit) * 100).toFixed(1);
          bar.style.width = pctUsed + "%";
          bar.style.background =
            pctUsed > 80
              ? "linear-gradient(90deg,#dc2626,#ef4444)"
              : pctUsed > 60
                ? "linear-gradient(90deg,#d97706,#fbbf24)"
                : "linear-gradient(90deg,#2e7d32,#66bb6a)";
          if (desc) desc.textContent = "Atlas Free Tier — " + pctUsed + "% of 512 MB used";
          if (usedLbl) usedLbl.textContent = "Used: " + usedMB.toFixed(2) + " MB";
          if (freeLbl) freeLbl.textContent = "Free: " + (limit - usedMB).toFixed(2) + " MB";
          if (totalLbl) totalLbl.textContent = "Total: " + limit + " MB (Atlas Free Tier)";
        }
      }
      // Collection breakdown grid
      var grid = document.getElementById("collection-grid");
      if (grid && d.collStats) {
        grid.innerHTML = d.collStats
          .map(function (c) {
            return (
              '<div style="background:#f8fafc;border-radius:10px;padding:12px 14px;display:flex;align-items:center;gap:10px;">' +
              '<div><div style="font-size:11px;color:var(--tmu);font-weight:600;text-transform:capitalize;">' +
              c.name +
              "</div>" +
              '<div style="font-size:20px;font-weight:800;color:var(--td);">' +
              c.count +
              "</div></div></div>"
            );
          })
          .join("");
      }
      logLine(
        "DB stats loaded  — " +
        d.totalDocs +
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
  });
  line.innerHTML = '<span class="terminal-prompt">[' + ts + "]</span> " + msg;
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
        showToast("Could not load settings from database");
      }
    })
    .catch(function (e) {
      logLine("Settings load failed: " + (e.message || "network error"), "danger");
      showToast("Could not reach the server to load settings");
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
      showToast("Type CONFIRM to proceed", "warn");
      return;
    }
  }
  var btn = document.getElementById("m-confirm-btn");
  if (btn) btn.disabled = true;
  showProgress("Processing…", 10);
  if (
    currentAction === "__custom__" &&
    typeof window._customConfirmFn === "function"
  ) {
    window._customConfirmFn();
    return;
  }
  if (currentAction === "resetSettings") {
    var pw = window.prompt("Enter your admin password to reset all settings to factory defaults:");
    if (!pw || !pw.trim()) {
      if (btn) btn.disabled = false;
      closeConfirm();
      return;
    }
    showProgress("Restoring factory defaults…", 50);
    apiCall("POST", "/settings/reset", { password: pw.trim() })
      .then(function (r) {
        if (r && r.error) throw new Error(r.error);
        closeConfirm();
        notifyControlSettingsChanged("all");
        if (typeof loadControlPages === "function") loadControlPages();
        if (typeof loadOverview === "function") loadOverview();
        logLine("All settings reset to factory defaults in MongoDB", "warn");
        showToast("Settings reset to factory defaults");
      })
      .catch(function (e) {
        closeConfirm();
        showToast("Reset failed: " + (e.message || "network error"));
      });
    return;
  }
  var steps = getDeleteSteps(currentAction);
  runSteps(steps, 0);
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
    setTimeout(function () {
      closeConfirm();
      logLine(currentAction + " operation completed  — ", "success");
      showToast("Operation completed successfully");
      loadOverview();
      document.getElementById("m-confirm-btn").disabled = false;
    }, 600);
    return;
  }
  var step = steps[idx];
  var pct = Math.round(((idx + 1) / steps.length) * 90);
  showProgress(step.label, pct);
  logLine(step.label, "info");
  step
    .fn()
    .then(function (result) {
      runSteps(steps, idx + 1);
    })
    .catch(function (err) {
      logLine(
        "Error: " + (err && err.message ? err.message : "Unknown error"),
        "danger",
      );
      showToast("Error during operation. Check logs.", "danger");
      closeConfirm();
      document.getElementById("m-confirm-btn").disabled = false;
    });
}
function showProgress(label, pct) {
  document.getElementById("m-progress").style.display = "block";
  document.getElementById("m-progress-fill").style.width = pct + "%";
  document.getElementById("m-progress-label").textContent = label;
}
// — — Export Data (secure, password-protected)
function refreshExportCount() {
  var tok = sessionStorage.getItem("eams_token") || TOKEN || "";
  fetch("/api/students/count", { headers: { Authorization: "Bearer " + tok } })
    .then(function (r) {
      return r.json();
    })
    .then(function (d) {
      var el = document.getElementById("export-student-count");
      if (el)
        el.textContent =
          (d.count !== undefined ? d.count : '<re-icon icon="info-circle"></re-icon> ') + " students";
    })
    .catch(function () { });
}
function exportDataSecure(type) {
  var tok = sessionStorage.getItem("eams_token") || TOKEN || "";
  var resultBox = document.getElementById("export-result-box");
  var detailsEl = document.getElementById("export-result-details");
  var pwEl = document.getElementById("export-password-display");
  if (resultBox) resultBox.style.display = "none";
  showToast('<re-icon icon="timer"></re-icon> Preparing export…');
  fetch("/api/system/export", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: "Bearer " + tok,
    },
    body: JSON.stringify({ type: type }),
  })
    .then(function (r) {
      return r.json();
    })
    .then(function (d) {
      if (d.error) {
        showToast("Export failed: " + d.error, "danger");
        return;
      }
      var blob = new Blob([JSON.stringify(d.payload, null, 2)], {
        type: "application/json",
      });
      var url = URL.createObjectURL(blob);
      var a = document.createElement("a");
      a.href = url;
      a.download =
        "muster_export_" +
        type +
        "_" +
        todayIST() +
        ".json";
      a.click();
      URL.revokeObjectURL(url);
      if (resultBox) resultBox.style.display = "block";
      if (pwEl) pwEl.textContent = d.exportPassword || "—";
      if (detailsEl)
        detailsEl.textContent =
          "Type: " +
          type +
          "  |  Total students: " +
          d.totalStudents +
          "  |  Exported: " +
          new Date().toLocaleString("en-IN") +
          "  |  Password mailed to admin (wire exportMail() to activate).";
      logLine(
        "Export " + type + " done  — password: " + d.exportPassword,
        "success",
      );
      showToast("Export ready  — check your downloads");
    })
    .catch(function (err) {
      showToast("Export error: " + (err.message || "network"), "danger");
    });
}
// Legacy alias (keep in case anything still calls exportData)
function exportData(type) {
  exportDataSecure(type);
}

// Removed orphaned legacy pingServer() and checkDB() (referenced deleted #ping-result)
// Toast
// — — Health stats (for Overview live strip)
function loadHealth() {
  var tok = sessionStorage.getItem("eams_token") || TOKEN || "";
  var url =
    _errorsMode === "week"
      ? "/api/system/health?errMode=week"
      : "/api/system/health?errLimit=" + encodeURIComponent(_errorsCount);
  fetch(url, {
    headers: { Authorization: "Bearer " + tok },
  })
    .then(function (r) {
      return r.json();
    })
    .then(function (d) {
      if (d && Number.isFinite(Number(d.errorsCount)) && Number(d.errorsCount) > 0) {
        _errorsCount = Number(d.errorsCount);
        var descEl = document.getElementById("errors-card-desc");
        if (descEl && _errorsMode === "n") {
          descEl.textContent = "Last " + _errorsCount + " error-level log entries";
        }
      }
      var dbDot = document.getElementById("hc-db-dot");
      var dbVal = document.getElementById("hc-db-val");
      if (dbDot)
        dbDot.className = "health-dot " + (d.dbConnected ? "green" : "red");
      if (dbVal) dbVal.textContent = d.dbStatus || "—";
      var up = document.getElementById("hc-uptime");
      if (up) {
        var s = d.serverUptime || 0;
        up.textContent =
          (Math.floor(s / 3600) ? Math.floor(s / 3600) + "h " : "") +
          (Math.floor((s % 3600) / 60)
            ? Math.floor((s % 3600) / 60) + "m "
            : "") +
          (s % 60) +
          "s";
      }
      var errDot = document.getElementById("hc-err-dot");
      var errVal = document.getElementById("hc-err-val");
      if (errDot)
        errDot.className =
          "health-dot " +
          (d.errorCount > 0 ? "red" : d.warnCount > 0 ? "amber" : "green");
      if (errVal)
        errVal.textContent =
          d.errorCount + " errors / " + d.warnCount + " warnings";
      var mem = document.getElementById("hc-mem");
      if (mem) mem.textContent = d.memoryMB + " MB";
      // Recent errors card
      var card = document.getElementById("health-errors-card");
      var list = document.getElementById("health-errors-list");
      if (card && list && d.recentErrors && d.recentErrors.length) {
        var errList = d.recentErrors.slice();
        if (_errorsMode === "week") {
          var weekAgo = Date.now() - 7 * 86400 * 1000;
          var filtered = errList.filter(function (e) {
            return new Date(e.time).getTime() >= weekAgo;
          });
          if (filtered.length) errList = filtered;
        }
        card.style.display = "block";
        list.innerHTML = errList
          .sort(function (a, b) {
            return new Date(b.time) - new Date(a.time);
          })
          .map(function (e) {
            var col =
              e.severity === "critical"
                ? "#dc2626"
                : e.severity === "warning"
                  ? "#d97706"
                  : "#64748b";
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
            var meta =
              day +
              " " +
              tim +
              (e.userName ? " - " + e.userName : "") +
              (e.ip ? " - " + e.ip : "");
            return `
<div class="error-log" style="--log-color:${escapeHtml(col)}">
<span class="error-severity">[${escapeHtml(e.severity ? e.severity.toUpperCase() : '')}]</span>
<div class="error-content">
<div class="error-title">${escapeHtml(e.action || '')} — ${escapeHtml(e.details || '')}</div>
<div class="error-meta">${escapeHtml(meta || '')}</div>
</div>
<button class="error-delete" onclick="deleteSingleErrorLog('${escapeHtml(e._id || '')}', this)" title="Delete"><re-icon icon="x"></re-icon></button>
</div>
`;
          })
          .join("");
      } else if (card) {
        card.style.display = "none";
      }
      logLine(
        "Health: DB=" +
        d.dbStatus +
        " Errors=" +
        d.errorCount +
        " Mem=" +
        d.memoryMB +
        "MB",
        "success",
      );
    })
    .catch(function (err) {
      var dbVal = document.getElementById("hc-db-val");
      if (dbVal) dbVal.textContent = "Unreachable";
      var dbDot = document.getElementById("hc-db-dot");
      if (dbDot) dbDot.className = "health-dot red";
      logLine(
        "Health check failed: " + (err.message || "network error"),
        "danger",
      );
    });
}

var _errorsMode = "week";
var _errorsCount = 20; // Default count from settings

function setErrorsMode(mode) {
  _errorsMode = mode;
  var bAll = document.getElementById("err-btn-all");
  var bWeek = document.getElementById("err-btn-week");
  var bN = document.getElementById("err-btn-n");

  if (bAll) {
    bAll.style.background = mode === "all" ? "var(--gD)" : "var(--gLt)";
    bAll.style.color = mode === "all" ? "#fff" : "var(--gD)";
    bAll.style.border = mode === "all" ? "none" : "1px solid var(--gLr)";
  }
  if (bWeek) {
    bWeek.style.background = mode === "week" ? "var(--gD)" : "var(--gLt)";
    bWeek.style.color = mode === "week" ? "#fff" : "var(--gD)";
    bWeek.style.border = mode === "week" ? "none" : "1px solid var(--gLr)";
  }
  if (bN) {
    bN.style.background = mode === "n" ? "var(--gD)" : "var(--gLt)";
    bN.style.color = mode === "n" ? "#fff" : "var(--gD)";
    bN.style.border = mode === "n" ? "none" : "1px solid var(--gLr)";
  }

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
  var row = btn ? btn.closest(".error-log") : null;
  if (row) row.style.opacity = "0.4";
  apiCall("DELETE", "/logs/" + id)
    .then(function () {
      if (row) row.remove();
      showToast("Log entry deleted");
      loadHealth();
    })
    .catch(function (err) {
      if (row) row.style.opacity = "1";
      showToast("Delete failed: " + (err.message || "error"));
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
      apiCall("GET", "/logs?severity=warning&limit=100")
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
          showToast("Error logs cleared");
          loadHealth();
        })
        .catch(function (e) {
          closeConfirm();
          showToast("Clear failed: " + (e.message || "network"));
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

// Backup page
function loadBackupPage() {
  var tok = sessionStorage.getItem("eams_token") || TOKEN || "";
  fetch("/api/system/backup/history", {
    headers: { Authorization: "Bearer " + tok },
  })
    .then(function (r) {
      return r.json();
    })
    .then(function (logs) {
      var list = document.getElementById("bk-history-list");
      if (!list) return;
      if (!logs.length) {
        list.innerHTML =
          '<div style="color:var(--tmu);font-size:13px;text-align:center;padding:20px 0;">No backup history yet.</div>';
        return;
      }
      var last = logs[0];
      var ld = document.getElementById("bk-last-date");
      if (ld) ld.textContent = new Date(last.time).toLocaleDateString("en-IN");
      var lb = document.getElementById("bk-last-by");
      if (lb) lb.textContent = last.userName || "—";
      var ldocs = document.getElementById("bk-last-docs");
      if (ldocs)
        ldocs.textContent = (last.details || "—").split(" docs")[0] || "—";
      list.innerHTML = logs
        .map(function (l) {
          return (
            '<div style="display:flex;align-items:center;justify-content:space-between;padding:12px 14px;background:#f8fafc;border-radius:10px;border:1px solid #e2e8f0;">' +
            '<div><div style="font-weight:600;font-size:13px;color:var(--td);"><re-icon icon="alert-triangle"></re-icon> ' +
            (l.details || "Full backup") +
            "</div>" +
            '<div style="font-size:11px;color:var(--tmu);">' +
            new Date(l.time).toLocaleString("en-IN") +
            " - " +
            l.userName +
            "</div></div>" +
            '<span style="font-size:11px;font-weight:600;color:#16a34a;"> — Completed</span></div>'
          );
        })
        .join("");
    })
    .catch(function () {
      var list = document.getElementById("bk-history-list");
      if (list)
        list.innerHTML =
          '<div style="color:#dc2626;font-size:13px;text-align:center;padding:20px 0;">Failed to load history.</div>';
    });
}
function createBackup() {
  var tok = sessionStorage.getItem("eams_token") || TOKEN || "";
  var btn = document.getElementById("bk-create-btn");
  var progWrap = document.getElementById("bk-progress-wrap");
  var progFill = document.getElementById("bk-progress-fill");
  var progLabel = document.getElementById("bk-progress-label");
  var resultBox = document.getElementById("bk-result-box");
  var resultDet = document.getElementById("bk-result-details");
  var pwEl = document.getElementById("bk-password-display");
  var driveLink = document.getElementById("bk-drive-link");
  var dlBtn = document.getElementById("bk-download-btn");
  var mailTarget = document.getElementById("bk-mail-target");

  if (btn) btn.disabled = true;
  if (resultBox) resultBox.style.display = "none";
  if (progWrap) progWrap.style.display = "block";
  var pct = 0;
  var stages = [
    "Connecting to database…",
    "Fetching all collections…",
    "Encrypting payload with AES-256-GCM…",
    "Building secure .zip archive…",
    "Uploading to Google Drive cloud…",
    "Mailing report with device telemetry to Sudo Admin…",
    "Recording audit action…"
  ];
  var fakeTimer = setInterval(function () {
    pct = Math.min(pct + 5, 88);
    if (progFill) progFill.style.width = pct + "%";
    if (progLabel)
      progLabel.textContent =
        stages[Math.min(Math.floor(pct / 13), stages.length - 1)];
  }, 450);

  var clientDeviceInfo = {
    screen: window.screen ? (window.screen.width + "x" + window.screen.height) : "",
    os: (navigator.userAgentData && navigator.userAgentData.platform) || navigator.platform || "",
    browser: navigator.userAgent || ""
  };

  fetch("/api/system/backup", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: "Bearer " + tok,
    },
    body: JSON.stringify({ clientDeviceInfo: clientDeviceInfo })
  })
    .then(function (r) {
      return r.json();
    })
    .then(function (d) {
      clearInterval(fakeTimer);
      if (progFill) progFill.style.width = "100%";
      if (d.error) {
        if (progLabel) progLabel.textContent = "Error: " + d.error;
        showToast("Backup failed: " + d.error, "danger");
        if (btn) btn.disabled = false;
        return;
      }
      setTimeout(function () {
        if (progWrap) progWrap.style.display = "none";
        if (resultBox) resultBox.style.display = "block";
        if (pwEl) pwEl.textContent = d.backupPassword || "—";
        if (driveLink && d.driveUrl) driveLink.href = d.driveUrl;
        if (dlBtn && d.downloadUrl) dlBtn.href = d.downloadUrl;
        if (mailTarget) {
          mailTarget.textContent = (d.adminEmail || "Sudo Admin") + (d.emailDispatched ? " (✓ Delivered via Gmail)" : " (Logged)");
        }

        var cols = d.collections || {};
        if (resultDet) {
          resultDet.innerHTML =
            "Total Records Backed Up: <strong>" + (d.totalDocs || 0) + "</strong> (" + (d.zipSizeMB || "—") + " MB)" +
            "<br><span style='font-size:11.5px;color:#475569;'>Students: " + (cols.students || 0) +
            " &bull; Teachers: " + (cols.teachers || 0) +
            " &bull; Classes: " + (cols.classes || 0) +
            " &bull; Attendance: " + ((cols.classAttendance || 0) + (cols.studentAttendance || 0)) +
            " &bull; Timetables: " + (cols.timetables || 0) + "</span>" +
            (d.driveUrl ? "<br><span style='color:#059669;font-weight:600;'>&#9729; Synced to Google Drive folder: backup</span>" : "");
        }

        logLine(
          "Backup created & synced — " +
          d.totalDocs +
          " docs | GDrive: " +
          (d.driveFileId || "synced") +
          " | Sudo Mail: " +
          (d.adminEmail || "dispatched"),
          "success",
        );
        showToast("Backup created & synced to Google Drive (" + d.totalDocs + " docs)");
        loadBackupPage();
      }, 500);
      if (btn) btn.disabled = false;
    })
    .catch(function (err) {
      clearInterval(fakeTimer);
      if (progLabel) progLabel.textContent = "Backup failed — check server";
      showToast("Backup error: " + (err.message || "network"), "danger");
      if (btn) btn.disabled = false;
    });
}

// ==========================================
// RECYCLE BIN CONTROLLER (formerly Undo)
// ==========================================
var _recycleData = [];
var _recycleStats = null;
var _recycleCategory = "all";
var _recycleSearch = "";
var _recycleSort = "newest";
var _recycleSelectedIds = new Set();
var _recycleCurrentInspectEntry = null;

function loadRecycleBinPage() {
  var tok = sessionStorage.getItem("eams_token") || TOKEN || "";
  var list = document.getElementById("recycle-bin-list") || document.getElementById("undo-list");
  if (list) {
    list.innerHTML =
      '<div style="color:var(--tmu);font-size:13px;text-align:center;padding:30px 0;"><re-icon icon="refresh" size="18"></re-icon> Loading Recycle Bin…</div>';
  }

  fetch("/api/recycle-bin", { headers: { Authorization: "Bearer " + tok } })
    .then(function (r) {
      return r.json();
    })
    .then(function (data) {
      if (Array.isArray(data)) {
        _recycleData = data;
        _recycleStats = null;
      } else if (data && data.items) {
        _recycleData = data.items || [];
        _recycleStats = data.stats || null;
      } else {
        _recycleData = [];
        _recycleStats = null;
      }
      _recycleSelectedIds.clear();
      updateRecycleBadge(_recycleStats ? _recycleStats.total : _recycleData.length);
      renderRecycleBin();
    })
    .catch(function () {
      if (list) {
        list.innerHTML =
          '<div style="color:#dc2626;font-size:13px;text-align:center;padding:24px 0;"><re-icon icon="alert-triangle"></re-icon> Failed to load recycle bin entries. Please verify network or authentication.</div>';
      }
    });
}

// Backward-compatibility alias
function loadUndoPage() {
  loadRecycleBinPage();
}

function updateRecycleBadge(count) {
  var badge = document.getElementById("sb-recycle-badge");
  if (!badge) return;
  if (typeof count === "number") {
    badge.textContent = count > 99 ? "99+" : String(count);
    badge.style.display = count > 0 ? "inline-block" : "none";
  } else {
    // Background fetch count if not supplied
    var tok = sessionStorage.getItem("eams_token") || TOKEN || "";
    if (!tok) return;
    fetch("/api/recycle-bin", { headers: { Authorization: "Bearer " + tok } })
      .then(function (r) { return r.json(); })
      .then(function (data) {
        var num = Array.isArray(data) ? data.length : (data && data.stats ? data.stats.total : (data.items ? data.items.length : 0));
        badge.textContent = num > 99 ? "99+" : String(num);
        badge.style.display = num > 0 ? "inline-block" : "none";
      })
      .catch(function () {});
  }
}

function filterRecycleCategory(cat, btn) {
  _recycleCategory = cat || "all";
  document.querySelectorAll("#rb-category-pills .undo-filter-btn").forEach(function (b) {
    b.classList.remove("act");
  });
  if (btn) btn.classList.add("act");
  renderRecycleBin();
}

function onRecycleSearchInput(val) {
  _recycleSearch = (val || "").toLowerCase().trim();
  var clearBtn = document.getElementById("rb-search-clear");
  if (clearBtn) clearBtn.style.display = _recycleSearch ? "block" : "none";
  renderRecycleBin();
}

function clearRecycleSearch() {
  var input = document.getElementById("rb-search-input");
  if (input) input.value = "";
  onRecycleSearchInput("");
}

function onRecycleSortChange(val) {
  _recycleSort = val || "newest";
  renderRecycleBin();
}

function toggleRecycleSelectAll(checked) {
  var visibleItems = getFilteredRecycleItems();
  if (checked) {
    visibleItems.forEach(function (item) {
      _recycleSelectedIds.add(String(item._id));
    });
  } else {
    _recycleSelectedIds.clear();
  }
  updateBulkBar();
  renderRecycleBinCardsOnly();
}

function toggleRecycleItemSelection(id, checked) {
  var idStr = String(id);
  if (checked) _recycleSelectedIds.add(idStr);
  else _recycleSelectedIds.delete(idStr);
  updateBulkBar();
  renderRecycleBinCardsOnly();
}

function updateBulkBar() {
  var bulkBar = document.getElementById("rb-bulk-bar");
  var countEl = document.getElementById("rb-selected-count");
  var selectAllCb = document.getElementById("rb-select-all-cb");
  var sz = _recycleSelectedIds.size;

  if (bulkBar) bulkBar.style.display = sz > 0 ? "flex" : "none";
  if (countEl) countEl.textContent = sz + " item" + (sz === 1 ? "" : "s") + " selected";

  var visibleItems = getFilteredRecycleItems();
  if (selectAllCb) {
    selectAllCb.checked = visibleItems.length > 0 && visibleItems.every(function (item) {
      return _recycleSelectedIds.has(String(item._id));
    });
  }
}

function getFilteredRecycleItems() {
  return _recycleData.filter(function (x) {
    var col = (x.collectionName || "").toLowerCase();
    var matchCat = true;
    if (_recycleCategory !== "all") {
      if (_recycleCategory === "timetable") {
        matchCat = col === "timetable" || col === "timetables" || col === "rooms" || col === "room";
      } else if (_recycleCategory === "other") {
        var known = ["departments", "classes", "subjects", "students", "teachers", "users", "years", "assignments", "exams", "timetable", "timetables", "rooms"];
        matchCat = !known.includes(col);
      } else {
        matchCat = col.startsWith(_recycleCategory);
      }
    }
    if (!matchCat) return false;

    if (_recycleSearch) {
      var label = (x.label || "").toLowerCase();
      var author = (x.deletedBy || "").toLowerCase();
      var id = String(x._id || "").toLowerCase();
      var matchQuery = label.includes(_recycleSearch) || author.includes(_recycleSearch) || col.includes(_recycleSearch) || id.includes(_recycleSearch);
      if (!matchQuery) return false;
    }
    return true;
  });
}

function renderRecycleBin() {
  var list = document.getElementById("recycle-bin-list") || document.getElementById("undo-list");
  if (!list) return;

  var items = getFilteredRecycleItems();

  // Sorting
  var now = Date.now();
  items.sort(function (a, b) {
    if (_recycleSort === "oldest") {
      return new Date(a.createdAt).getTime() - new Date(b.createdAt).getTime();
    }
    if (_recycleSort === "expiring") {
      var expA = a.expiresAt ? new Date(a.expiresAt).getTime() : now + 864000000;
      var expB = b.expiresAt ? new Date(b.expiresAt).getTime() : now + 864000000;
      return expA - expB;
    }
    if (_recycleSort === "name") {
      return (a.label || "").localeCompare(b.label || "");
    }
    // Default newest
    return new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime();
  });

  // Update Metrics
  var statTotal = document.getElementById("rb-stat-total");
  var statExpiring = document.getElementById("rb-stat-expiring");
  var statTypes = document.getElementById("rb-stat-types");

  var expiringCount = 0;
  var distinctTypes = new Set();
  _recycleData.forEach(function (e) {
    distinctTypes.add((e.collectionName || "").toLowerCase());
    if (e.expiresAt) {
      var diff = new Date(e.expiresAt).getTime() - now;
      if (diff <= 2 * 24 * 60 * 60 * 1000) expiringCount++;
    }
  });

  if (statTotal) statTotal.textContent = String(_recycleData.length);
  if (statExpiring) statExpiring.textContent = String(expiringCount);
  if (statTypes) statTypes.textContent = distinctTypes.size > 0 ? distinctTypes.size + " Categories" : "All Entities";

  // Update Category Pill Counts
  var counts = { all: _recycleData.length };
  _recycleData.forEach(function (e) {
    var c = (e.collectionName || "").toLowerCase();
    if (c.startsWith("dept")) counts.departments = (counts.departments || 0) + 1;
    else if (c.startsWith("class")) counts.classes = (counts.classes || 0) + 1;
    else if (c.startsWith("subj")) counts.subjects = (counts.subjects || 0) + 1;
    else if (c.startsWith("student")) counts.students = (counts.students || 0) + 1;
    else if (c.startsWith("teacher")) counts.teachers = (counts.teachers || 0) + 1;
    else if (c.startsWith("user")) counts.users = (counts.users || 0) + 1;
    else if (c.startsWith("year")) counts.years = (counts.years || 0) + 1;
    else if (c.startsWith("asgn") || c.startsWith("assign")) counts.assignments = (counts.assignments || 0) + 1;
    else if (c.startsWith("exam")) counts.exams = (counts.exams || 0) + 1;
    else if (c.startsWith("time") || c.startsWith("room")) counts.timetable = (counts.timetable || 0) + 1;
    else counts.other = (counts.other || 0) + 1;
  });

  var pillKeys = ["all", "departments", "classes", "subjects", "students", "teachers", "users", "years", "assignments", "exams", "timetable", "other"];
  pillKeys.forEach(function (k) {
    var el = document.getElementById("rb-cnt-" + k);
    if (el) el.textContent = String(counts[k] || 0);
  });

  // Header buttons visibility
  var restoreAllBtn = document.getElementById("rb-restore-all-btn");
  var emptyBtn = document.getElementById("rb-empty-btn");
  if (restoreAllBtn) restoreAllBtn.style.display = _recycleData.length > 0 ? "inline-flex" : "none";
  if (emptyBtn) emptyBtn.style.display = _recycleData.length > 0 ? "inline-flex" : "none";

  updateBulkBar();

  // Render cards
  if (!items.length) {
    var emptyMsg = _recycleData.length === 0
      ? "Your Recycle Bin is empty. No deleted records found."
      : "No deleted items match the selected filter or search criteria.";
    list.innerHTML =
      '<div class="rb-empty-state">' +
      '<div class="rb-empty-icon"><re-icon icon="trash2"></re-icon></div>' +
      '<div style="font-weight:700;font-size:15px;color:var(--td);margin-bottom:4px;">No Records in Recycle Bin</div>' +
      '<div style="font-size:12.5px;color:var(--tmu);max-width:380px;">' + emptyMsg + '</div>' +
      '</div>';
    return;
  }

  var colConfig = {
    departments: { cls: "dept", icon: "chalkboard", label: "Department" },
    classes: { cls: "class", icon: "users", label: "Class" },
    subjects: { cls: "subj", icon: "book-open", label: "Subject" },
    students: { cls: "student", icon: "graduation-cap", label: "Student" },
    teachers: { cls: "teacher", icon: "teacher", label: "Teacher" },
    users: { cls: "user", icon: "user", label: "User Account" },
    years: { cls: "year", icon: "calendar-days", label: "Academic Year" },
    assignments: { cls: "asgn", icon: "clipboard-list", label: "Assignment" },
    exams: { cls: "exam", icon: "alert-triangle", label: "Exam" },
    timetable: { cls: "timetable", icon: "grid", label: "Timetable Slot" },
    timetables: { cls: "timetable", icon: "grid", label: "Timetable" },
    rooms: { cls: "timetable", icon: "building2", label: "Room" },
    calendar: { cls: "year", icon: "calendar-days", label: "Calendar Override" },
    notifications: { cls: "other", icon: "bullhorn", label: "Notification" },
    attendance: { cls: "student", icon: "check-circle", label: "Attendance" }
  };

  list.innerHTML = items
    .map(function (e) {
      var colKey = (e.collectionName || "other").toLowerCase();
      var cfg = colConfig[colKey] || { cls: "other", icon: "settings", label: e.collectionName || "Item" };

      var expTime = e.expiresAt ? new Date(e.expiresAt).getTime() : now + 10 * 86400000;
      var msLeft = expTime - now;
      var daysLeft = Math.ceil(msLeft / 86400000);
      var hoursLeft = Math.max(0, Math.ceil(msLeft / 3600000));

      var countdownText = "";
      var urgencyClass = "safe";
      if (daysLeft > 2) {
        countdownText = daysLeft + " days left";
        urgencyClass = daysLeft <= 5 ? "medium" : "safe";
      } else if (hoursLeft > 0) {
        countdownText = hoursLeft + "h left (Auto-purge)";
        urgencyClass = "danger";
      } else {
        countdownText = "Expiring soon";
        urgencyClass = "danger";
      }

      var isSelected = _recycleSelectedIds.has(String(e._id));
      var cardClass = "rb-card" + (isSelected ? " selected" : "");

      var createdDate = new Date(e.createdAt || Date.now());
      var dateDisp = createdDate.toLocaleDateString("en-IN", { month: "short", day: "numeric", year: "numeric" });
      var timeDisp = createdDate.toLocaleTimeString("en-IN", { hour: "2-digit", minute: "2-digit" });

      return (
        '<div class="' + cardClass + '" id="rb-card-' + e._id + '">' +
        '  <div style="display:flex;align-items:center;gap:12px;flex:1;min-width:0;">' +
        '    <input type="checkbox" onchange="toggleRecycleItemSelection(\'' + e._id + '\', this.checked)" ' +
        (isSelected ? "checked " : "") + 'style="cursor:pointer;width:16px;height:16px;flex-shrink:0;">' +
        '    <div style="flex:1;min-width:0;">' +
        '      <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;margin-bottom:3px;">' +
        '        <span class="rb-type-badge ' + cfg.cls + '"><re-icon icon="' + cfg.icon + '" size="12"></re-icon> ' + cfg.label + '</span>' +
        '        <span class="rb-urgency-pill ' + urgencyClass + '"><re-icon icon="clock" size="11"></re-icon> ' + countdownText + '</span>' +
        '      </div>' +
        '      <div style="font-weight:700;font-size:13.5px;color:var(--td);white-space:nowrap;overflow:hidden;text-overflow:ellipsis;" title="' + (e.label || "").replace(/"/g, "&quot;") + '">' +
        (e.label || "Untitled Record") +
        '      </div>' +
        '      <div style="font-size:11px;color:var(--tmu);margin-top:2px;display:flex;align-items:center;gap:8px;flex-wrap:wrap;">' +
        '        <span>Deleted by <strong>' + (e.deletedBy || "admin") + '</strong></span>' +
        '        <span>&bull;</span>' +
        '        <span>' + dateDisp + ' at ' + timeDisp + '</span>' +
        '        <span>&bull;</span>' +
        '        <span style="font-family:\'JetBrains Mono\',monospace;font-size:10.5px;color:#64748b;">ID: ' + String(e._id).slice(-6) + '</span>' +
        '      </div>' +
        '    </div>' +
        '  </div>' +
        '  <div style="display:flex;align-items:center;gap:8px;flex-shrink:0;">' +
        '    <button onclick="openRecycleInspectModal(\'' + e._id + '\')" class="btn btn-out btn-sm" title="Inspect Record Data" style="padding:6px 10px;">' +
        '      <re-icon icon="eye" size="13"></re-icon> Inspect' +
        '    </button>' +
        '    <button onclick="doRestoreRecycleItem(\'' + e._id + '\', \'' + (e.label || "Record").replace(/'/g, "\\'") + '\')" class="btn btn-pri btn-sm" title="Restore this record back to database">' +
        '      <re-icon icon="check-circle" size="13"></re-icon> Restore' +
        '    </button>' +
        '    <button onclick="doPermanentDeleteRecycleItem(\'' + e._id + '\', \'' + (e.label || "Record").replace(/'/g, "\\'") + '\')" class="btn btn-danger btn-sm" style="padding:6px 10px;" title="Permanently delete forever">' +
        '      <re-icon icon="trash2" size="13"></re-icon>' +
        '    </button>' +
        '  </div>' +
        '</div>'
      );
    })
    .join("");
}

function renderRecycleBinCardsOnly() {
  var visibleItems = getFilteredRecycleItems();
  visibleItems.forEach(function (e) {
    var card = document.getElementById("rb-card-" + e._id);
    if (card) {
      var isSelected = _recycleSelectedIds.has(String(e._id));
      if (isSelected) card.classList.add("selected");
      else card.classList.remove("selected");
      var cb = card.querySelector("input[type=checkbox]");
      if (cb) cb.checked = isSelected;
    }
  });
}

function doRestoreRecycleItem(id, label) {
  openConfirmEx({
    icon: '<re-icon icon="check-circle"></re-icon>',
    title: "Restore Record?",
    body: "Re-insert \"" + (label || "this record") + "\" back into the active database with all original associations?",
    btn: "Restore Record",
    cls: "btn-pri",
    requireText: false,
    onConfirm: function () {
      showProgress("Restoring record…", 40);
      var tok = sessionStorage.getItem("eams_token") || TOKEN || "";
      fetch("/api/recycle-bin/" + id + "/restore", {
        method: "POST",
        headers: { Authorization: "Bearer " + tok, "Content-Type": "application/json" }
      })
        .then(function (r) { return r.json(); })
        .then(function (d) {
          showProgress("Done!", 100);
          setTimeout(function () {
            closeConfirm();
            if (d.error) {
              showToast("Restore failed: " + d.error, "danger");
              return;
            }
            showToast("Successfully restored: " + (d.label || label), "success");
            logLine("Recycle bin restored: " + (d.label || label), "success");
            loadRecycleBinPage();
          }, 350);
        })
        .catch(function (err) {
          closeConfirm();
          showToast("Error: " + (err.message || "Network issue"), "danger");
        });
    }
  });
}

function doPermanentDeleteRecycleItem(id, label) {
  openConfirmEx({
    icon: '<re-icon icon="trash2"></re-icon>',
    title: "Permanently Delete Record?",
    body: "Warning: Permanently purging \"" + (label || "this record") + "\" CANNOT be undone. The record will be permanently erased from the database.",
    btn: "Delete Permanently",
    cls: "btn-danger",
    requireText: false,
    onConfirm: function () {
      showProgress("Permanently deleting…", 50);
      var tok = sessionStorage.getItem("eams_token") || TOKEN || "";
      fetch("/api/recycle-bin/" + id, {
        method: "DELETE",
        headers: { Authorization: "Bearer " + tok }
      })
        .then(function (r) { return r.json(); })
        .then(function (d) {
          showProgress("Done!", 100);
          setTimeout(function () {
            closeConfirm();
            if (d.error) {
              showToast("Delete failed: " + d.error, "danger");
              return;
            }
            showToast("Permanently purged: " + (label || "Record"), "success");
            logLine("Recycle bin permanently purged: " + (label || "Record"), "warn");
            loadRecycleBinPage();
          }, 350);
        })
        .catch(function (err) {
          closeConfirm();
          showToast("Error: " + (err.message || "Failed to purge"), "danger");
        });
    }
  });
}

function bulkRestoreSelected() {
  var ids = Array.from(_recycleSelectedIds);
  if (!ids.length) return;

  openConfirmEx({
    icon: '<re-icon icon="check-circle"></re-icon>',
    title: "Restore Selected Records?",
    body: "Re-insert " + ids.length + " selected record(s) back into active database collections?",
    btn: "Restore " + ids.length + " Records",
    cls: "btn-pri",
    requireText: false,
    onConfirm: function () {
      showProgress("Restoring records…", 30);
      var tok = sessionStorage.getItem("eams_token") || TOKEN || "";
      fetch("/api/recycle-bin/bulk-restore", {
        method: "POST",
        headers: { Authorization: "Bearer " + tok, "Content-Type": "application/json" },
        body: JSON.stringify({ ids: ids })
      })
        .then(function (r) { return r.json(); })
        .then(function (d) {
          showProgress("Done!", 100);
          setTimeout(function () {
            closeConfirm();
            if (d.error) {
              showToast("Bulk restore failed: " + d.error, "danger");
              return;
            }
            showToast("Successfully restored " + d.restoredCount + " record(s)!", "success");
            logLine("Bulk restored " + d.restoredCount + " records from Recycle Bin", "success");
            _recycleSelectedIds.clear();
            loadRecycleBinPage();
          }, 400);
        })
        .catch(function (err) {
          closeConfirm();
          showToast("Error: " + (err.message || "network"), "danger");
        });
    }
  });
}

function bulkDeleteSelectedPermanently() {
  var ids = Array.from(_recycleSelectedIds);
  if (!ids.length) return;

  openConfirmEx({
    icon: '<re-icon icon="trash2"></re-icon>',
    title: "Permanently Delete Selected?",
    body: "This will permanently erase " + ids.length + " selected record(s). This operation CANNOT be undone.",
    btn: "Permanently Delete (" + ids.length + ")",
    cls: "btn-danger",
    requireText: false,
    onConfirm: function () {
      showProgress("Purging records…", 40);
      var tok = sessionStorage.getItem("eams_token") || TOKEN || "";
      fetch("/api/recycle-bin/bulk-delete", {
        method: "POST",
        headers: { Authorization: "Bearer " + tok, "Content-Type": "application/json" },
        body: JSON.stringify({ ids: ids })
      })
        .then(function (r) { return r.json(); })
        .then(function (d) {
          showProgress("Done!", 100);
          setTimeout(function () {
            closeConfirm();
            if (d.error) {
              showToast("Bulk deletion failed: " + d.error, "danger");
              return;
            }
            showToast("Permanently purged " + d.deletedCount + " record(s).", "success");
            logLine("Permanently purged " + d.deletedCount + " records from Recycle Bin", "warn");
            _recycleSelectedIds.clear();
            loadRecycleBinPage();
          }, 400);
        })
        .catch(function (err) {
          closeConfirm();
          showToast("Error: " + (err.message || "network"), "danger");
        });
    }
  });
}

function confirmRestoreAll() {
  var visibleItems = getFilteredRecycleItems();
  if (!visibleItems.length) return;

  var ids = visibleItems.map(function (x) { return x._id; });
  openConfirmEx({
    icon: '<re-icon icon="check-circle"></re-icon>',
    title: "Restore All Records in View?",
    body: "Re-insert all " + ids.length + " record(s) back into active database collections?",
    btn: "Restore All (" + ids.length + ")",
    cls: "btn-pri",
    requireText: false,
    onConfirm: function () {
      showProgress("Restoring all records…", 20);
      var tok = sessionStorage.getItem("eams_token") || TOKEN || "";
      fetch("/api/recycle-bin/bulk-restore", {
        method: "POST",
        headers: { Authorization: "Bearer " + tok, "Content-Type": "application/json" },
        body: JSON.stringify({ ids: ids })
      })
        .then(function (r) { return r.json(); })
        .then(function (d) {
          showProgress("Done!", 100);
          setTimeout(function () {
            closeConfirm();
            showToast("Restored " + (d.restoredCount || 0) + " record(s)!", "success");
            logLine("Restored " + (d.restoredCount || 0) + " records from Recycle Bin", "success");
            _recycleSelectedIds.clear();
            loadRecycleBinPage();
          }, 400);
        })
        .catch(function () {
          closeConfirm();
          showToast("Failed to restore all", "danger");
        });
    }
  });
}

function confirmEmptyRecycleBin() {
  var count = _recycleData.length;
  if (!count) return;

  openConfirmEx({
    icon: '<re-icon icon="trash2"></re-icon>',
    title: "Empty Entire Recycle Bin?",
    body: "CRITICAL: This will permanently purge all " + count + " record(s) currently stored in the Recycle Bin. There is NO way to recover these documents once purged. Type CONFIRM below to proceed.",
    btn: "Empty Recycle Bin Permanently",
    cls: "btn-danger",
    requireText: true,
    onConfirm: function () {
      showProgress("Emptying Recycle Bin…", 40);
      var tok = sessionStorage.getItem("eams_token") || TOKEN || "";
      fetch("/api/recycle-bin/empty", {
        method: "DELETE",
        headers: { Authorization: "Bearer " + tok }
      })
        .then(function (r) { return r.json(); })
        .then(function (d) {
          showProgress("Done!", 100);
          setTimeout(function () {
            closeConfirm();
            showToast("Recycle bin emptied (" + (d.purgedCount || 0) + " permanently removed)", "success");
            logLine("Emptied Recycle Bin — " + (d.purgedCount || 0) + " documents purged", "warn");
            _recycleSelectedIds.clear();
            loadRecycleBinPage();
          }, 400);
        })
        .catch(function () {
          closeConfirm();
          showToast("Failed to empty recycle bin", "danger");
        });
    }
  });
}

function openRecycleInspectModal(id) {
  var entry = _recycleData.find(function (x) { return String(x._id) === String(id); });
  if (!entry) return;
  _recycleCurrentInspectEntry = entry;

  var modal = document.getElementById("recycle-inspect-modal");
  var titleEl = document.getElementById("rb-inspect-title");
  var subEl = document.getElementById("rb-inspect-sub");
  var metaEl = document.getElementById("rb-inspect-meta");
  var jsonEl = document.getElementById("rb-inspect-json");
  var delBtn = document.getElementById("rb-inspect-del-btn");
  var resBtn = document.getElementById("rb-inspect-restore-btn");

  if (titleEl) titleEl.textContent = entry.label || "Deleted Record";
  if (subEl) subEl.textContent = "Collection: " + (entry.collectionName || "unknown") + " • Deleted by " + (entry.deletedBy || "admin");

  if (metaEl) {
    var created = new Date(entry.createdAt || Date.now()).toLocaleString("en-IN");
    var expires = entry.expiresAt ? new Date(entry.expiresAt).toLocaleDateString("en-IN") : "10 days";
    metaEl.innerHTML =
      '<div class="rb-inspect-chip"><div class="rb-inspect-chip-label">Collection</div><div class="rb-inspect-chip-val">' + (entry.collectionName || '—') + '</div></div>' +
      '<div class="rb-inspect-chip"><div class="rb-inspect-chip-label">Deleted By</div><div class="rb-inspect-chip-val">' + (entry.deletedBy || 'admin') + '</div></div>' +
      '<div class="rb-inspect-chip"><div class="rb-inspect-chip-label">Deleted Date</div><div class="rb-inspect-chip-val">' + created + '</div></div>' +
      '<div class="rb-inspect-chip"><div class="rb-inspect-chip-label">Auto-Purge Date</div><div class="rb-inspect-chip-val">' + expires + '</div></div>';
  }

  if (jsonEl) {
    jsonEl.textContent = JSON.stringify(entry.snapshot || {}, null, 2);
  }

  if (delBtn) {
    delBtn.onclick = function () {
      closeRecycleInspectModal();
      doPermanentDeleteRecycleItem(entry._id, entry.label);
    };
  }

  if (resBtn) {
    resBtn.onclick = function () {
      closeRecycleInspectModal();
      doRestoreRecycleItem(entry._id, entry.label);
    };
  }

  if (modal) {
    openModal(modal);
  }
}

function closeRecycleInspectModal() {
  var modal = document.getElementById("recycle-inspect-modal");
  if (modal) {
    closeModal(modal);
  }
  _recycleCurrentInspectEntry = null;
}

function copyRecycleInspectJson() {
  if (!_recycleCurrentInspectEntry) return;
  var str = JSON.stringify(_recycleCurrentInspectEntry.snapshot || {}, null, 2);
  navigator.clipboard.writeText(str)
    .then(function () {
      showToast("Snapshot JSON copied to clipboard", "success");
    })
    .catch(function () {
      showToast("Could not copy JSON", "warn");
    });
}

// Legacy backward-compatibility stubs
function doUndo(id, btn) {
  var item = _recycleData.find(function (x) { return String(x._id) === String(id); });
  doRestoreRecycleItem(id, item ? item.label : "Record");
}
function dismissUndo(id, btn) {
  var item = _recycleData.find(function (x) { return String(x._id) === String(id); });
  doPermanentDeleteRecycleItem(id, item ? item.label : "Record");
}
function filterUndo(col, btn) {
  filterRecycleCategory(col, btn);
}
// — — Legacy saveBackup stub (runSteps calls this — no-op now)
function saveBackup(label, data) {
  /* superseded by server-side UndoLog */
}
function loadBackups() {
  /* legacy no-op */
}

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

function ugInit() {
  if (!_ugState.isInitialized) {
    _ugState.isInitialized = true;
    initUGSearchableDropdowns();
    ugLoadFilterOptions();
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

  if (clsWrap) clsWrap.style.display = (role === "student" || role === "attendance") ? "" : "none";
  if (dateWrap) dateWrap.style.display = (role === "attendance") ? "" : "none";
  if (deptWrap) deptWrap.style.display = (role !== "admin") ? "" : "none";
  if (statusWrap) statusWrap.style.display = (role !== "attendance") ? "" : "none";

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
  ugLoadData();
  showToast("Refreshing User Grid data…", "info");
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

  fetch(url, { headers: { Authorization: "Bearer " + tok } })
    .then(function (r) {
      if (!r.ok) throw new Error("HTTP error " + r.status);
      return r.json();
    })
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
      } else {
        _ugState.data = res.users || [];
        _ugState.total = res.total || 0;
        _ugState.pages = res.pages || 1;
        _ugState.stats = res.stats || { total: _ugState.total, active: 0, inactive: 0, locked: 0 };
      }

      ugUpdateStats();
      renderUGTable();
      ugUpdatePagination();
    })
    .catch(function (err) {
      if (seq !== _ugState.loadSeq) return;
      if (loadingEl) loadingEl.style.display = "none";
      _ugState.data = [];
      ugUpdateStats(true);
      renderUGTable();
      showToast("Error loading " + role + " data: " + (err.message || ""), "danger");
    });
}

function ugUpdateStats(isLoading) {
  var s = _ugState.stats || { total: 0, active: 0, inactive: 0, locked: 0 };
  var role = _ugState.role;
  var tEl = document.getElementById("ugs-total");
  var aEl = document.getElementById("ugs-active");
  var iEl = document.getElementById("ugs-inactive");
  var lEl = document.getElementById("ugs-locked");

  if (tEl) tEl.textContent = isLoading ? "—" : s.total;
  if (aEl) aEl.textContent = isLoading ? "—" : s.active;
  if (iEl) iEl.textContent = isLoading ? "—" : s.inactive;
  if (lEl) lEl.textContent = isLoading ? "—" : s.locked;

  var tCardLbl = document.getElementById("ugs-lbl-total");
  var aCardLbl = document.getElementById("ugs-lbl-active") || document.querySelector(".ug-stat-card.active-card .ug-stat-lbl");
  var iCardLbl = document.getElementById("ugs-lbl-inactive") || document.querySelector(".ug-stat-card.inactive-card .ug-stat-lbl");
  var lCardLbl = document.getElementById("ugs-lbl-locked") || document.querySelector(".ug-stat-card.locked-card .ug-stat-lbl");

  var tIcon = document.getElementById("ugs-icon-total");
  var aIcon = document.getElementById("ugs-icon-active");
  var iIcon = document.getElementById("ugs-icon-inactive");
  var lIcon = document.getElementById("ugs-icon-locked");

  if (role === "attendance") {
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
    if (lCardLbl) lCardLbl.textContent = "Locked (Brute-Force)";
    if (tIcon) tIcon.innerHTML = '<re-icon icon="graduation-cap"></re-icon>';
    if (aIcon) aIcon.innerHTML = '<re-icon icon="check-circle"></re-icon>';
    if (iIcon) iIcon.innerHTML = '<re-icon icon="pause"></re-icon>';
    if (lIcon) lIcon.innerHTML = '<re-icon icon="lock"></re-icon>';
  } else if (role === "teacher") {
    if (tCardLbl) tCardLbl.textContent = "Total Faculty";
    if (aCardLbl) aCardLbl.textContent = "Active Faculty";
    if (iCardLbl) iCardLbl.textContent = "Inactive";
    if (lCardLbl) lCardLbl.textContent = "Locked (Brute-Force)";
    if (tIcon) tIcon.innerHTML = '<re-icon icon="teacher"></re-icon>';
    if (aIcon) aIcon.innerHTML = '<re-icon icon="check-circle"></re-icon>';
    if (iIcon) iIcon.innerHTML = '<re-icon icon="pause"></re-icon>';
    if (lIcon) lIcon.innerHTML = '<re-icon icon="lock"></re-icon>';
  } else {
    if (tCardLbl) tCardLbl.textContent = "Total Admins";
    if (aCardLbl) aCardLbl.textContent = "Active Admins";
    if (iCardLbl) iCardLbl.textContent = "Inactive";
    if (lCardLbl) lCardLbl.textContent = "Locked (Brute-Force)";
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
    if (record.status === "locked") {
      items.push({ icon: "lock-open", label: "Unlock Account", run: function () { ugUnlockAccount(id); } });
    } else if (record.status === "active") {
      items.push({ icon: "pause", label: "Deactivate", run: function () { ugToggleStatus(id, record.status); } });
    } else {
      items.push({ icon: "check-circle", label: "Activate", run: function () { ugToggleStatus(id, record.status); } });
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

  if (role === "attendance") {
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
      var badgeCls = (u.status === "active") ? "badge-active" : ((u.status === "locked") ? "badge-locked" : "badge-inactive");
      var badgeLbl = (u.status === "active") ? '<span class="status-dot green"></span> Active' : ((u.status === "locked") ? '<span class="status-dot red"></span> Locked' : '<span class="status-dot gray"></span> Inactive');

      var idDisplay = "";
      var subInfo = "";
      if (role === "student") {
        idDisplay = '<div style="font-weight:700;font-family:\'JetBrains Mono\',monospace;color:var(--gD);">' + escapeHtml(u.registerNo || '—') + '</div>';
        subInfo = '<div style="font-weight:600;">' + escapeHtml(u.class || '—') + (u.section ? ' (' + u.section + ')' : '') + (u.isRep ? ' <re-icon icon="sparkles"></re-icon> Rep' : '') + '</div>' +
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
        '<td><span class="badge ' + badgeCls + '">' + badgeLbl + '</span>' + (u.failedLogins > 0 ? ' <span style="font-size:10px;color:#dc2626;">(' + u.failedLogins + ' fails)</span>' : '') + '</td>' +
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
    showToast("No items selected", "warning");
    return;
  }

  if (action === "delete") {
    const ok = await showConfirm(
      "Are you sure you want to delete/deactivate " + selected.length + " selected user(s)?",
      "Bulk Delete Users",
      null,
      null,
      { danger: true, confirmText: "Delete Users" }
    );
    if (!ok) return;
  }

  var tok = getToken();
  showToast("Executing bulk " + action + " on " + selected.length + " items…", "info");

  fetch("/api/users/bulk-action", {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: "Bearer " + tok },
    body: JSON.stringify({ userIds: selected, action: action })
  })
    .then(function (r) { return r.json(); })
    .then(function (res) {
      if (res.error) {
        showToast("" + res.error, "danger");
        return;
      }
      showToast("" + (res.message || "Bulk action completed successfully"));
      _ugState.selectedIds.clear();
      ugUpdateBulkBar();
      ugLoadData();
    })
    .catch(function (err) {
      showToast("Bulk action failed: " + (err.message || ""), "danger");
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
  document.getElementById("ug-e-status").value = user.status || "active";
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
    showToast("Full Name and Username are required", "warning");
    return;
  }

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

  showToast("Saving user changes to DB…", "info");

  fetch("/api/users/" + id, {
    method: "PUT",
    headers: { "Content-Type": "application/json", Authorization: "Bearer " + tok },
    body: JSON.stringify(payload)
  })
    .then(function (r) { return r.json(); })
    .then(function (res) {
      if (res.error) {
        showToast("" + res.error, "danger");
        return;
      }
      showToast("User details updated successfully");
      ugCloseEditModal();
      ugLoadData();
    })
    .catch(function (err) {
      showToast("Failed to update user: " + (err.message || ""), "danger");
    });
}

function ugExportCSV() {
  var data = _ugState.data || [];
  if (data.length === 0) {
    showToast("No data available to export", "warning");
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
  showToast('<re-icon icon="download"></re-icon> Exported ' + data.length + " " + role + " records with all fields to CSV");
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
    showToast("Please enter and confirm the new password", "warning");
    return;
  }
  if (nw.length < 8) {
    showToast("Password must be at least 8 characters long", "warning");
    return;
  }
  if (nw !== conf) {
    showToast("Passwords do not match", "warning");
    return;
  }

  var tok = getToken();
  showToast("Updating password…", "info");

  fetch("/api/users/" + id + "/reset-password", {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: "Bearer " + tok },
    body: JSON.stringify({ newPassword: nw, requireChangeOnLogin: forceChange })
  })
    .then(function (r) { return r.json(); })
    .then(function (res) {
      if (res.error) {
        showToast("" + res.error, "danger");
        return;
      }
      showToast("Password reset successfully");
      ugClosePwModal();
      ugLoadData();
    })
    .catch(function (err) {
      showToast("Password reset failed: " + (err.message || ""), "danger");
    });
}

function ugUnlockAccount(id) {
  var tok = getToken();
  showToast("Unlocking account…", "info");

  fetch("/api/users/" + id + "/unlock", {
    method: "POST",
    headers: { Authorization: "Bearer " + tok }
  })
    .then(function (r) { return r.json(); })
    .then(function (res) {
      if (res.error) {
        showToast("" + res.error, "danger");
        return;
      }
      showToast("Account unlocked successfully");
      ugLoadData();
    })
    .catch(function (err) {
      showToast("Failed to unlock account", "danger");
    });
}

function ugToggleStatus(id, currentStatus) {
  var newStatus = (currentStatus === "active") ? "inactive" : "active";
  var tok = getToken();

  showToast((newStatus === "active" ? "Activating" : "Deactivating") + " account…", "info");

  fetch("/api/users/" + id, {
    method: "PUT",
    headers: { "Content-Type": "application/json", Authorization: "Bearer " + tok },
    body: JSON.stringify({ status: newStatus })
  })
    .then(function (r) { return r.json(); })
    .then(function (res) {
      if (res.error) {
        showToast("" + res.error, "danger");
        return;
      }
      showToast("Account set to " + newStatus);
      ugLoadData();
    })
    .catch(function () {
      showToast("Failed to toggle account status", "danger");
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

  showToast("Deleting record…", "info");

  fetch(url, {
    method: "DELETE",
    headers: { Authorization: "Bearer " + tok }
  })
    .then(function (r) { return r.json(); })
    .then(function (res) {
      if (res.error) {
        showToast("" + res.error, "danger");
        return;
      }
      showToast("Record removed / snapshot saved to Undo Log");
      ugCloseDeleteModal();
      _ugState.selectedIds.delete(id);
      ugUpdateBulkBar();
      ugLoadData();
    })
    .catch(function (err) {
      showToast("Delete failed: " + (err.message || ""), "danger");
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

  showToast("Updating attendance record…", "info");

  fetch("/api/attendance/" + id, {
    method: "PUT",
    headers: { "Content-Type": "application/json", Authorization: "Bearer " + tok },
    body: JSON.stringify({ status: statusVal, remarks: remarksVal, studentTrackId: studentTrackId })
  })
    .then(function (r) { return r.json(); })
    .then(function (res) {
      if (res.error) {
        showToast("" + res.error, "danger");
        return;
      }
      showToast("Attendance record updated successfully");
      ugCloseAttModal();
      ugLoadData();
    })
    .catch(function (err) {
      showToast("Failed to update attendance: " + (err.message || ""), "danger");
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
    showToast("Select at least one item");
    return;
  }

  var clearedToken = false;
  checked.forEach(function (c) {
    if (c.value === "eams_token") clearedToken = true;
    sessionStorage.removeItem(c.value);
  });

  closeModalBg("m-clear-storage");

  if (clearedToken) {
    showToast("Session cleared — logging out");
    setTimeout(function () {
      window.location.href = "/signin";
    }, 600);
  } else {
    showToast("Cleared " + checked.length + " item(s)");
  }
}
function openAttendanceDateModal() {
  openModal("m-attendance-date");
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

    fetch("/api/attendance/all", {
      method: "DELETE",
      headers: {
        "Content-Type": "application/json",
        Authorization: "Bearer " + tok,
        "X-Delete-Password": pwAll,
      },
    })
      .then(function (r) {
        if (r.ok) {
          showToast("All attendance records cleared");
          closeModalBg("m-attendance-date");
        } else {
          r.json().then(function (d) {
            showToast(d.error || "Failed", "danger");
          });
        }
      })
      .catch(function () {
        showToast("Network error", "danger");
      });
  } else {
    var from = document.getElementById("att-del-from")?.value;

    var to = document.getElementById("att-del-to")?.value;

    if (!from || !to) {
      showToast("Select date range");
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

    fetch("/api/attendance/clear", {
      method: "DELETE",
      headers: {
        "Content-Type": "application/json",
        Authorization: "Bearer " + tok,
      },
      body: JSON.stringify({ from: from, to: to, password: pwRange }),
    })
      .then(function (r) {
        if (r.ok) {
          showToast("Attendance records cleared");
          closeModalBg("m-attendance-date");
        } else {
          r.json().then(function (d) {
            showToast(d.error || "Failed", "danger");
          });
        }
      })
      .catch(function () {
        showToast("Network error", "danger");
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

  fetch("/api/attendance/" + id, {
    method: "DELETE",
    headers: { Authorization: "Bearer " + tok },
  })
    .then(function (r) {
      if (r.ok) {
        showToast("Deleted");
        ugApplyFilters();
      } else {
        showToast("Delete failed", "danger");
      }
    })
    .catch(function () {
      showToast("Network error", "danger");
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
    showToast("Enter your password");
    return;
  }

  var tok = getToken();

  fetch("/api/auth/verify-password", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: "Bearer " + tok,
    },
    body: JSON.stringify({ password: pw }),
  })
    .then(function (r) {
      return r.json();
    })

    .then(function (d) {
      if (d.verified) {
        showToast("Verified");
        closeModalBg("m-special-pw");
        if (onSuccess && typeof window[onSuccess] === "function")
          window[onSuccess]();
      } else {
        showToast("" + (d.error || "Wrong password"), "danger");
      }
    })
    .catch(function () {
      showToast("Network error", "danger");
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
// Delete All Adder
function openDeleteAdderModal() {
  document.querySelectorAll(".adder-chk").forEach(function (c) {
    c.checked = false;
  });

  openModal("m-delete-adder");
}

async function confirmDeleteAdder() {
  var selected = Array.from(
    document.querySelectorAll(".adder-chk:checked"),
  ).map(function (c) {
    return c.value;
  });

  if (selected.length === 0) {
    showToast("Select at least one collection");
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

  fetch("/api/system/delete-adder", {
    method: "POST",

    headers: {
      "Content-Type": "application/json",
      Authorization: "Bearer " + tok,
    },

    body: JSON.stringify({ collections: selected, password: pw }),
  })
    .then(function (r) {
      return r.json();
    })

    .then(function (d) {
      if (d.success) {
        showToast("Deleted: " + d.deleted + " records");
        closeModalBg("m-delete-adder");
      } else {
        showToast(d.error || "Delete failed", "danger");
      }
    })
    .catch(function () {
      showToast("Network error", "danger");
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
function toggleForceAllRoles(chk) {
  ['bc-role-teachers', 'bc-role-students', 'bc-role-hod', 'bc-role-principal', 'bc-role-admin'].forEach(function (id) {
    var el = document.getElementById(id);
    if (el) el.disabled = !!chk.checked;
  });
}

function syncControlBroadcastTypeUI() {
  var cat = document.getElementById('bc-category')?.value || 'announcement';
  var endsWrap = document.getElementById('bc-ends-at-wrap');
  var emgWrap = document.getElementById('bc-emergency-wrap');
  var emgChk = document.getElementById('bc-emergency');
  var statusEl = document.getElementById('bc-status');
  if (endsWrap) endsWrap.style.display = cat === 'reminder' ? 'block' : 'none';
  if (emgWrap) emgWrap.style.display = cat === 'alert' ? 'block' : 'none';
  if (emgChk && cat !== 'alert') emgChk.checked = false;
  if (statusEl && typeof MusterBroadcast !== 'undefined') {
    var m = MusterBroadcast.getMeta(cat, '', emgChk && emgChk.checked);
    if (!statusEl.dataset.userEdited) statusEl.value = m.defaultStatus || 'normal';
  }
}

function loadActiveBroadcastStatus() {
  fetch('/api/settings/public')
    .then(function (r) { return r.json(); })
    .then(function (pub) {
      if (pub.broadcast && pub.broadcast.defaultPopupDurationSec) {
        var durEl = document.getElementById('bc-duration');
        if (durEl && !durEl.dataset.userEdited) durEl.value = pub.broadcast.defaultPopupDurationSec;
      }
      if (pub.institution) {
        var shortN = pub.institution.institutionShort || '';
        document.title = shortN ? ('Muster – Control Center | ' + shortN) : 'Muster – Control Center';
      }
    }).catch(function () { });

  apiCall('GET', '/settings/broadcast')
    .then(function (bcast) {
      var banner = document.getElementById('bc-active-banner');
      var titleEl = document.getElementById('bc-active-title');
      var textEl = document.getElementById('bc-active-text');
      var iconEl = document.getElementById('bc-active-icon');

      if (!banner) return;
      if (bcast && bcast.systemBannerActive && bcast.systemBannerMessage) {
        banner.style.display = 'flex';
        if (textEl) textEl.textContent = bcast.systemBannerMessage;
        var lvl = bcast.systemBannerLevel || 'info';
        var isEmg = Boolean(bcast.systemBannerEmergency);
        var bMeta = (typeof MusterBroadcast !== 'undefined')
          ? MusterBroadcast.getMeta(bcast.systemBannerCategory, lvl, isEmg)
          : { key: bcast.systemBannerCategory || 'announcement', badge: isEmg ? 'EMERGENCY' : 'ANNOUNCEMENT', icon: isEmg ? 'siren' : 'bullhorn', defaultStatus: 'normal' };
        var stTier = bcast.systemBannerStatus || bMeta.defaultStatus || 'normal';
        banner.dataset.bcType = bMeta.key || 'announcement';
        banner.dataset.bcEmergency = isEmg ? 'true' : 'false';
        banner.dataset.bcStatus = stTier;
        if (titleEl) {
          titleEl.innerHTML = '<span>Active Banner</span> '
            + '<span class="muster-bc-pill" data-bc-type="' + escapeHtml(bMeta.key) + '" data-bc-emergency="' + (isEmg ? 'true' : 'false') + '">' + escapeHtml(bMeta.badge) + '</span> '
            + '<span class="muster-bc-status" data-bc-status="' + escapeHtml(stTier) + '">' + escapeHtml(stTier.toUpperCase()) + '</span>';
        }
        if (iconEl) {
          iconEl.innerHTML = '<re-icon icon="' + (bMeta.icon || 'bullhorn') + '"></re-icon>';
        }
      } else {
        banner.style.display = 'none';
      }
    })
    .catch(function () { });
}

function sendBroadcast() {
  var msg = document.getElementById('bc-msg').value.trim();
  if (!msg) {
    showToast('Announcement message is required');
    return;
  }

  var isForcedAll = document.getElementById('bc-role-all').checked;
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
    showToast('Please select at least one target audience');
    return;
  }

  var categoryEl = document.getElementById('bc-category');
  var category = categoryEl ? categoryEl.value : 'announcement';
  var level = document.getElementById('bc-level').value;
  var duration = parseInt(document.getElementById('bc-duration').value, 10) || 10;
  var showBannerEl = document.getElementById('bc-show-banner');
  var showBanner = showBannerEl ? showBannerEl.checked : true;
  var sendInboxEl = document.getElementById('bc-send-inbox');
  var sendInbox = sendInboxEl ? sendInboxEl.checked : true;
  var sendBoardsEl = document.getElementById('bc-send-boards');
  var sendBoards = sendBoardsEl ? sendBoardsEl.checked : true;
  var emergency = Boolean(category === 'alert' && document.getElementById('bc-emergency')?.checked);
  var statusTier = document.getElementById('bc-status')?.value || '';
  var endsAtRaw = document.getElementById('bc-ends-at')?.value || '';
  var endsAt = endsAtRaw ? new Date(endsAtRaw).toISOString() : null;
  var sendBtn = document.getElementById('bc-send-btn');
  if (sendBtn) {
    sendBtn.disabled = true;
    sendBtn.innerHTML = '<re-icon icon="rocket"></re-icon> Dispatching Broadcast…';
  }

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

  fetch('/api/system/broadcast/send', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'Authorization': 'Bearer ' + getToken()
    },
    body: JSON.stringify(payload)
  })
    .then(function (r) { return r.json(); })
    .then(function (res) {
      if (sendBtn) {
        sendBtn.disabled = false;
        sendBtn.innerHTML = '<re-icon icon="rocket"></re-icon> Dispatch Broadcast Now';
      }

      if (res && res.error) {
        showToast('Dispatch failed: ' + res.error);
        return;
      }

      showToast('Broadcast successfully dispatched to ' + (res.sentCount || 0) + ' recipient(s)');

      // Update Summary
      var sentEl = document.getElementById('bc-stat-sent');
      var failedEl = document.getElementById('bc-stat-failed');
      var listEl = document.getElementById('bc-recipient-ids');
      var listBox = document.getElementById('bc-recipient-list-box');

      if (sentEl) sentEl.textContent = res.sentCount || 0;
      if (failedEl) failedEl.textContent = res.failedCount || 0;

      if (listEl && res.sentUserIds && res.sentUserIds.length > 0) {
        listEl.textContent = res.sentUserIds.slice(0, 80).join(', ') + (res.sentUserIds.length > 80 ? ' … and ' + (res.sentUserIds.length - 80) + ' more' : '');
        if (listBox) listBox.style.display = 'block';
      }

      document.getElementById('bc-msg').value = '';
      loadActiveBroadcastStatus();
      loadBroadcastHistory();
      notifyControlSettingsChanged('broadcast');
    })
    .catch(function (err) {
      if (sendBtn) {
        sendBtn.disabled = false;
        sendBtn.innerHTML = '<re-icon icon="rocket"></re-icon> Dispatch Broadcast Now';
      }
      showToast('Network error: ' + (err.message || ''));
    });
}

function retractControlBroadcast(id) {
  fetch('/api/system/broadcast/clear', {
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
        showToast(id ? 'Broadcast retracted' : 'Broadcast banner deactivated');
        loadActiveBroadcastStatus();
        loadBroadcastHistory();
        notifyControlSettingsChanged('broadcast');
      } else {
        showToast('' + (res.error || 'Retraction failed'));
      }
    })
    .catch(function (err) {
      showToast('' + (err.message || 'Network error'));
    });
}

function clearActiveBroadcast() {
  retractControlBroadcast(null);
}

function loadBroadcastHistory() {
  var tbody = document.getElementById('bc-history-tbody');
  if (!tbody) return;

  fetch('/api/system/broadcast/history', {
    headers: { 'Authorization': 'Bearer ' + getToken() }
  })
    .then(function (r) { return r.json(); })
    .then(function (list) {
      if (!Array.isArray(list) || list.length === 0) {
        tbody.innerHTML = '<tr><td colspan="7" style="text-align:center;padding:30px;color:var(--tmu);"><re-icon icon="inbox"></re-icon> No broadcasts dispatched yet.</td></tr>';
        return;
      }

      var html = list.map(function (item) {
        var isEmg = Boolean(item.emergency && item.category === 'alert');
        var bMeta = (typeof MusterBroadcast !== 'undefined')
          ? MusterBroadcast.getMeta(item.category, item.level, isEmg)
          : { key: item.category || 'announcement', badge: isEmg ? 'EMERGENCY' : 'ANNOUNCEMENT', icon: isEmg ? 'siren' : 'bullhorn', defaultStatus: 'normal' };
        var tier = item.statusTier || bMeta.defaultStatus || 'normal';
        var catBadge = '<span class="muster-bc-chip" data-bc-type="' + escapeHtml(bMeta.key) + '" data-bc-emergency="' + (isEmg ? 'true' : 'false') + '"><re-icon icon="' + bMeta.icon + '" size="12"></re-icon> ' + escapeHtml(bMeta.badge) + '</span> '
          + '<span class="muster-bc-status" data-bc-status="' + escapeHtml(tier) + '">' + escapeHtml(tier.toUpperCase()) + '</span>';

        var lvlBadge = '<span class="muster-bc-chip" data-bc-type="' + escapeHtml(bMeta.key) + '">' + escapeHtml(item.pushPriority || 'P1') + ' · ' + escapeHtml(String(item.level || 'info').toUpperCase()) + '</span>';
        if (item.active !== false && item._id) {
          lvlBadge += ' <button type="button" class="btn btn-out btn-sm" style="padding:2px 7px;font-size:10px;margin-left:4px;" onclick="retractControlBroadcast(\'' + escapeHtml(String(item._id)) + '\')">Retract</button>';
        } else if (item.retractedAt) {
          lvlBadge += ' <span style="font-size:10px;color:var(--tdi);margin-left:4px;">(Retracted)</span>';
        }

        var isAllAudience = !!(item.isForcedAll || (item.targetRoles && item.targetRoles.includes('all')));
        var audienceHtml = isAllAudience
          ? '<span style="display:inline-flex;align-items:center;gap:5px;"><re-icon icon="globe" size="13"></re-icon> All Users</span>'
          : escapeHtml((item.targetRoles || []).join(', '));
        var sentStr = '<span style="color:#16a34a;font-weight:600;">' + (item.sentCount || 0) + ' sent</span>';
        if (item.failedCount > 0) sentStr += ' / <span style="color:#dc2626;font-weight:600;">' + item.failedCount + ' fail</span>';

        var authorName = item.dispatchedBy?.name || item.dispatchedBy?.username || 'Admin';
        var timeStr = new Date(item.dispatchedAt).toLocaleString('en-IN', {
          dateStyle: 'medium', timeStyle: 'short'
        });

        return '<tr style="border-bottom:1px solid var(--brl);">' +
          '<td style="padding:10px 14px;">' + catBadge + '</td>' +
          '<td style="padding:10px 14px;">' + lvlBadge + '</td>' +
          '<td style="padding:10px 14px;max-width:320px;font-size:12.5px;color:var(--td);word-break:break-word;">' + escapeHtml(item.message) + '</td>' +
          '<td style="padding:10px 14px;font-size:12px;color:var(--tmu);">' + audienceHtml + '</td>' +
          '<td style="padding:10px 14px;font-size:12px;">' + sentStr + '</td>' +
          '<td style="padding:10px 14px;font-size:12px;color:var(--td);">' + escapeHtml(authorName) + '</td>' +
          '<td style="padding:10px 14px;font-size:11px;font-family:\'JetBrains Mono\',monospace;color:var(--tmu);">' + escapeHtml(timeStr) + '</td>' +
          '</tr>';
      }).join('');

      tbody.innerHTML = html;
    })
    .catch(function (err) {
      tbody.innerHTML = '<tr><td colspan="7" style="text-align:center;padding:30px;color:#dc2626;"><re-icon icon="x-circle"></re-icon> Error loading history: ' + escapeHtml(err.message || '') + '</td></tr>';
    });
}
