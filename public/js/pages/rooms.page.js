/**
 * ══════════════════════════════════════════════════════════════════════════════
 * EAMS CAMPUS FACILITIES & SMART BOARD HUB — CONTROLLER (rooms.page.js)
 * Implements File Explorer Drill-Down: Blocks > Floors > Rooms/Halls/Labs
 * Zero-Alert Modal Dialogs & Encrypted Audit Tracking
 * ══════════════════════════════════════════════════════════════════════════════
 */

// ── Application State ──
let ALL_BLOCKS = [];
let ALL_ROOMS = [];
let ALL_DEPTS = [];
let ALL_BOARDS = [];
let ALL_LOGS = [];

let CURRENT_MAIN_TAB = 'explorer'; // 'explorer' | 'maintenance' | 'boards' | 'audit'

// File Explorer Navigation State Machine
// level 0: All Blocks Grid
// level 1: Single Block (Floors Grid)
// level 2: Single Floor (Units Grid: Rooms / Halls / Labs)
// level 3: Single Unit Detail & Telemetry Inspection Sheet
let EXPLORER_STATE = {
  level: 0,
  blockId: null,
  floorNumber: null,
  unitId: null
};

// Filter State (Single-Line Unified Toolbar)
let VIEW_FILTER = 'all';        // 'all' | 'Academic' | 'Hostel' | 'Other'
let SEARCH_QUERY = '';
let FILTER_BLOCK_ID = '';
let FILTER_FLOOR = '';
let FILTER_TYPE = '';           // '' | 'Room' | 'Hall' | 'Lab'
let FILTER_STATUS = '';         // '' | 'Active' | 'Inactive'

// Confirm Modal Callback Holder
let pendingConfirmCallback = null;

// ── Core Utilities ──
function esc(str) {
  if (str === null || str === undefined) return '';
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

// Core session.js and api.js provide getToken() and api() with session activity, 401/403/503 handling, and error formatting.
function roomsApi(url, options = {}) {
  return api(url, Object.assign({ throwOnError: true }, options));
}

// ── ZERO ALERT MODAL POPUP ENGINE ──
function customAlert(message, title = 'Notification') {
  const modal = document.getElementById('modal-alert');
  const titleEl = document.getElementById('alert-modal-title');
  const msgEl = document.getElementById('alert-modal-msg');
  if (titleEl) titleEl.textContent = title;
  if (msgEl) msgEl.textContent = message;
  if (modal) openModal('modal-alert');
}

/** action: what the button says and does ("Delete Block"). It is red unless { danger: false }. */
function customConfirm(message, title, action, onConfirm, { danger = true } = {}) {
  const modal = document.getElementById('modal-confirm');
  const titleEl = document.getElementById('confirm-modal-title');
  const msgEl = document.getElementById('confirm-modal-msg');
  if (titleEl) titleEl.textContent = title;
  if (msgEl) msgEl.textContent = message;
  const actionBtn = document.getElementById('confirm-modal-btn');
  if (actionBtn) {
    actionBtn.textContent = action;
    actionBtn.className = danger ? 'btn-danger' : 'btn-pri';
  }
  pendingConfirmCallback = onConfirm;
  if (modal) openModal('modal-confirm');
}

function executeConfirmCallback() {
  closeModal('modal-confirm');
  if (typeof pendingConfirmCallback === 'function') {
    const cb = pendingConfirmCallback;
    pendingConfirmCallback = null;
    cb();
  }
}

function notify(msg, type = 'info') {
  if (typeof window.dbToast === 'function') {
    window.dbToast(msg, type || 'info');
  }
}

// ── Navigation & Main Tabs ──
function switchMainTab(tab) {
  CURRENT_MAIN_TAB = tab;

  // Sync ?tab in URL query
  if (window.history && window.history.replaceState) {
    const url = window.MusterRoute.legacyUrl();
    url.searchParams.set('tab', tab);
    window.MusterRouter.legacy(url); // URL plan 7e-7f: a tab change is a new history entry
  }

  // Update sidebar buttons
  ['explorer', 'maintenance', 'boards', 'hall-shifts', 'audit'].forEach(t => {
    const btn = document.getElementById(`tab-btn-${t}`);
    const view = document.getElementById(`tab-view-${t}`);
    if (btn) btn.classList.toggle('act', t === tab);
    if (view) {
      view.classList.toggle('act', t === tab);
      view.style.display = (t === tab) ? 'block' : 'none';
    }
  });

  if (tab === 'maintenance') {
    renderMaintenanceTable();
  } else if (tab === 'boards') {
    applyRoomsSettingsLock(window._pubSettings);
    renderBoardsTable();
    roomsApi('/api/timetable/boards').then(boards => {
      if (Array.isArray(boards)) {
        ALL_BOARDS = boards;
        if (CURRENT_MAIN_TAB === 'boards') renderBoardsTable();
      }
    }).catch(() => {});
  } else if (tab === 'hall-shifts') {
    loadHallShifts();
  } else if (tab === 'audit') {
    renderAuditLogsTable();
  } else {
    renderCurrentExplorerLevel();
  }
}

function applyRoomsSettingsLock(pub) {
  if (!pub || !pub.models || !window.MusterFeatureLock) return;
  var boardsOff = pub.models.modelSmartBoards === false;
  var boardsBtn = document.getElementById('tab-btn-boards');
  var boardsView = document.getElementById('tab-view-boards');
  window.MusterFeatureLock.setTabLocked(boardsBtn, boardsOff, 'Smart Boards module switched off in Settings (models.modelSmartBoards)');
  if (boardsView) {
    if (boardsOff) {
      window.MusterFeatureLock.renderDisabledBanner(boardsView, {
        bannerId: 'rooms-boards-lock',
        title: 'Smart Boards Module is Locked',
        message: 'Smart Board pairing, telemetry, and remote screen control are turned off in System Settings:',
        disabledSettings: [{ key: 'models.modelSmartBoards', label: 'Smart Boards (models.modelSmartBoards)' }]
      });
    } else {
      window.MusterFeatureLock.clearDisabledBanner(boardsView, 'rooms-boards-lock');
    }
    window.MusterFeatureLock.lockFormControls(boardsView, boardsOff);
  }
}

if (typeof window !== 'undefined' && window.addEventListener) {
  window.addEventListener('muster:settings-updated', function (e) {
    if (e && e.detail && e.detail.pub) applyRoomsSettingsLock(e.detail.pub);
  });
}

// ── Data Initialization ──
async function loadAllData() {
  try {
    const [blocksData, roomsData, deptsData, boardsData] = await Promise.all([
      roomsApi('/api/timetable/buildings').catch(() => []),
      roomsApi('/api/timetable/rooms').catch(() => []),
      roomsApi('/api/departments').catch(() => []),
      roomsApi('/api/timetable/boards').catch(() => [])
    ]);

    ALL_BLOCKS = Array.isArray(blocksData) ? blocksData : (blocksData.data || []);
    ALL_ROOMS = Array.isArray(roomsData) ? roomsData : (roomsData.data || []);
    ALL_DEPTS = Array.isArray(deptsData) ? deptsData : (deptsData.data || []);
    ALL_BOARDS = Array.isArray(boardsData) ? boardsData : (boardsData.data || []);

    updateDashboardKPIs();
    populateFilterDropdowns();

    // Check URL parameters for direct deep-link navigation
    const urlParams = window.MusterRoute.legacyParams();
    const qUnitId = urlParams.get('unitId') || urlParams.get('roomId');
    const qBlockId = urlParams.get('blockId');
    const qFloorNum = urlParams.get('floorNum');
    const qLinkBoard = urlParams.get('linkBoard');

    if (qUnitId) {
      const u = ALL_ROOMS.find(r => String(r._id) === String(qUnitId));
      if (u) {
        const bId = u.buildingId?._id || u.buildingId;
        navExplorer(3, bId, u.floor, u._id);
        if (qLinkBoard) {
          setTimeout(() => openLinkBoardModal(u._id), 300);
        }
        return;
      }
    }
    if (qBlockId && qFloorNum !== null && qFloorNum !== undefined && qFloorNum !== '') {
      navExplorer(2, qBlockId, parseInt(qFloorNum, 10));
      return;
    }
    if (qBlockId) {
      navExplorer(1, qBlockId);
      return;
    }

    renderCurrentExplorerLevel();
    if (CURRENT_MAIN_TAB === 'boards') renderBoardsTable();
    else if (CURRENT_MAIN_TAB === 'maintenance') renderMaintenanceTable();
    else if (CURRENT_MAIN_TAB === 'audit') renderAuditLogsTable();
  } catch (err) {
    console.error('Failed to load facility data:', err);
    if (typeof dbToast === 'function') dbToast('Unable to load the buildings right now', 'error', err);
  } finally {
    if (window.MusterLoader) window.MusterLoader.done();
    const shell = document.getElementById('app-shell');
    if (shell) {
      shell.classList.add('vis');
      shell.style.display = 'flex';
    }
  }
}

function refreshFacilitiesData() {
  loadAllData();
  notify('Refreshed facilities data', 'success');
}

// ── 6-KPI Dashboard Updates ──
function updateDashboardKPIs() {
  // Row 1: Total Blocks | Total Class Rooms | Total Labs
  const totalBlocks = ALL_BLOCKS.length;
  const totalClassRooms = ALL_ROOMS.filter(r => r.category === 'Room' || (!r.category && r.type !== 'Lab' && r.type !== 'Seminar')).length;
  const totalLabs = ALL_ROOMS.filter(r => r.category === 'Lab' || r.type === 'Lab').length;

  // Row 2: Academic Blocks | Hostel Blocks | Others
  const academicBlocks = ALL_BLOCKS.filter(b => b.type === 'Academic').length;
  const hostelBlocks = ALL_BLOCKS.filter(b => b.type === 'Hostel').length;
  const otherBlocks = ALL_BLOCKS.filter(b => b.type !== 'Academic' && b.type !== 'Hostel').length;

  document.getElementById('kpi-total-blocks').textContent = totalBlocks;
  document.getElementById('kpi-total-rooms').textContent = totalClassRooms;
  document.getElementById('kpi-total-labs').textContent = totalLabs;
  document.getElementById('kpi-academic-blocks').textContent = academicBlocks;
  document.getElementById('kpi-hostel-blocks').textContent = hostelBlocks;
  document.getElementById('kpi-other-blocks').textContent = otherBlocks;
}

// ── Filter Toolbar Logic (Single-Line Unified Filters) ──
function populateFilterDropdowns() {
  const blockSelect = document.getElementById('filter-block');
  const floorSelect = document.getElementById('filter-floor');
  const modalBlockSelect = document.getElementById('unit-select-building');
  const modalDeptSelect = document.getElementById('unit-select-dept');

  const prevBlockVal = blockSelect ? blockSelect.value : '';
  const prevFloorVal = floorSelect ? floorSelect.value : '';

  if (blockSelect) {
    blockSelect.innerHTML = '<option value="">All Blocks</option>' +
      ALL_BLOCKS.map(b => `<option value="${b._id}">${esc(b.name)} (${esc(b.code)})</option>`).join('');
    if (prevBlockVal && ALL_BLOCKS.some(b => String(b._id) === String(prevBlockVal))) {
      blockSelect.value = prevBlockVal;
    }
  }

  if (modalBlockSelect) {
    modalBlockSelect.innerHTML = '<option value="">— Select Block —</option>' +
      ALL_BLOCKS.map(b => {
        const blockRooms = ALL_ROOMS.filter(r => String(r.buildingId?._id || r.buildingId) === String(b._id));
        const maxRoomFloor = blockRooms.reduce((m, r) => Math.max(m, Number(r.floor) || 0), 0);
        const floorsCount = Math.max(b.floors || 1, maxRoomFloor);
        return `<option value="${b._id}" data-floors="${floorsCount}">${esc(b.name)} (${esc(b.code)})</option>`;
      }).join('');
  }

  if (modalDeptSelect) {
    modalDeptSelect.innerHTML = '<option value="">— General / Common —</option>' +
      ALL_DEPTS.map(d => `<option value="${d._id}">${esc(d.name)}</option>`).join('');
  }

  updateFloorDropdown();
  if (floorSelect && prevFloorVal) {
    floorSelect.value = prevFloorVal;
  }
}

function updateFloorDropdown() {
  const floorSelect = document.getElementById('filter-floor');
  if (!floorSelect) return;

  const currentBlockId = FILTER_BLOCK_ID || EXPLORER_STATE.blockId;
  let maxFloors = 10;
  if (currentBlockId) {
    const selectedBlock = ALL_BLOCKS.find(b => String(b._id) === String(currentBlockId));
    const blockRooms = ALL_ROOMS.filter(r => String(r.buildingId?._id || r.buildingId) === String(currentBlockId));
    const maxRoomFloor = blockRooms.reduce((m, r) => Math.max(m, Number(r.floor) || 0), 0);
    const bFloors = (selectedBlock && selectedBlock.floors) ? selectedBlock.floors : 10;
    maxFloors = Math.max(bFloors, maxRoomFloor);
  }

  let html = '<option value="">All Floors</option>';
  for (let f = 0; f <= maxFloors; f++) {
    html += `<option value="${f}">${f === 0 ? 'Ground Floor (0)' : 'Floor ' + f}</option>`;
  }
  floorSelect.innerHTML = html;
}

function onBlockFilterChange() {
  const blockSelect = document.getElementById('filter-block');
  const val = blockSelect ? blockSelect.value : '';
  FILTER_BLOCK_ID = val;
  updateFloorDropdown();
  if (val) {
    navExplorer(1, val);
  } else {
    navExplorer(0);
  }
}

function onFloorFilterChange() {
  const floorSelect = document.getElementById('filter-floor');
  const val = floorSelect ? floorSelect.value : '';
  FILTER_FLOOR = val;
  if (val !== '') {
    const targetBlockId = EXPLORER_STATE.blockId || FILTER_BLOCK_ID || (ALL_BLOCKS[0]?._id);
    if (targetBlockId) {
      navExplorer(2, targetBlockId, parseInt(val, 10));
    }
  } else {
    if (EXPLORER_STATE.level === 2) {
      navExplorer(1, EXPLORER_STATE.blockId);
    } else {
      renderCurrentExplorerLevel();
    }
  }
}

function onFilterChange() {
  const searchInput = document.getElementById('filter-search');
  SEARCH_QUERY = searchInput ? searchInput.value.trim().toLowerCase() : '';
  const clearBtn = document.getElementById('filter-search-clear');
  if (clearBtn) clearBtn.style.display = SEARCH_QUERY ? 'block' : 'none';

  FILTER_TYPE = document.getElementById('filter-type')?.value || '';

  renderSearchResults(SEARCH_QUERY);
  renderCurrentExplorerLevel();
}

// ── UNIVERSAL SEARCH RESULTS PANEL ──
function renderSearchResults(query) {
  const panel = document.getElementById('search-results-panel');
  if (!panel) return;
  if (!query || query.length < 1) {
    panel.innerHTML = '';
    panel.classList.remove('open');
    return;
  }

  // Search Blocks
  const matchedBlocks = ALL_BLOCKS.filter(b =>
    (b.name && b.name.toLowerCase().includes(query)) ||
    (b.code && b.code.toLowerCase().includes(query)) ||
    (b.subName && b.subName.toLowerCase().includes(query))
  ).slice(0, 3);

  // Search Floors
  const matchedFloors = [];
  ALL_BLOCKS.forEach(b => {
    const fCount = b.floors || 1;
    for (let f = 0; f <= fCount; f++) {
      const fName = f === 0 ? 'ground floor' : `floor ${f}`;
      const fFull = `${b.name} ${fName} ${b.code}`.toLowerCase();
      if (fName.includes(query) || fFull.includes(query)) {
        matchedFloors.push({ block: b, floorNum: f, label: f === 0 ? 'Ground Floor' : `Floor ${f}` });
      }
    }
  });
  const limitedFloors = matchedFloors.slice(0, 3);

  // Search Units (Rooms, Halls, Labs)
  const matchedUnits = ALL_ROOMS.filter(r =>
    (r.hallNo && r.hallNo.toLowerCase().includes(query)) ||
    (r.name && r.name.toLowerCase().includes(query)) ||
    (r.category && r.category.toLowerCase().includes(query)) ||
    (r.type && r.type.toLowerCase().includes(query))
  ).slice(0, 8);

  if (matchedBlocks.length === 0 && limitedFloors.length === 0 && matchedUnits.length === 0) {
    panel.innerHTML = `<div style="padding:14px;text-align:center;color:var(--tmu);font-size:12px;">No matching facilities found for "<b>${esc(query)}</b>"</div>`;
    panel.classList.add('open');
    return;
  }

  let html = '';

  if (matchedBlocks.length > 0) {
    html += '<div class="srp-section-title"><re-icon icon="building"></re-icon> Campus Blocks</div>';
    matchedBlocks.forEach(b => {
      html += `
        <div class="srp-item" onclick="selectSearchResult('block', '${b._id}')">
          <div>
            <div class="srp-title"><re-icon icon="building"></re-icon> ${esc(b.name)} <span style="font-size:11px;color:var(--tmu);">(${esc(b.code)})</span></div>
            <div class="srp-sub">${esc(b.subName || b.type + ' Block')} &bull; ${b.floors || 1} Floors</div>
          </div>
          <span class="srp-badge">Explore <re-icon icon="arrow-right"></re-icon></span>
        </div>`;
    });
  }

  if (limitedFloors.length > 0) {
    html += '<div class="srp-section-title"><re-icon icon="wifi"></re-icon> Campus Floors</div>';
    limitedFloors.forEach(f => {
      html += `
        <div class="srp-item" onclick="selectSearchResult('floor', '${f.block._id}', ${f.floorNum})">
          <div>
            <div class="srp-title"><re-icon icon="wifi"></re-icon> ${esc(f.label)}</div>
            <div class="srp-sub">In ${esc(f.block.name)} (${esc(f.block.code)})</div>
          </div>
          <span class="srp-badge">Open Floor <re-icon icon="arrow-right"></re-icon></span>
        </div>`;
    });
  }

  if (matchedUnits.length > 0) {
    html += '<div class="srp-section-title"><re-icon icon="arrow-door-in"></re-icon> Rooms, Halls &amp; Labs</div>';
    matchedUnits.forEach(u => {
      const bldg = ALL_BLOCKS.find(b => String(b._id) === String(u.buildingId?._id || u.buildingId));
      const bldgName = bldg ? bldg.name : (u.buildingName || 'Building');
      const bldgId = bldg ? bldg._id : (u.buildingId?._id || u.buildingId);
      const floorStr = u.floor === 0 ? 'Ground Floor' : `Floor ${u.floor}`;
      const icon = u.category === 'Lab' ? '<re-icon icon="microscope"></re-icon>' : u.category === 'Hall' ? '<re-icon icon="layout"></re-icon>' : '<re-icon icon="building2"></re-icon>';

      html += `
        <div class="srp-item" onclick="selectSearchResult('unit', '${bldgId}', ${u.floor || 0}, '${u._id}')">
          <div>
            <div class="srp-title">${icon} ${esc(u.hallNo)} ${u.name && u.name !== u.hallNo ? '— ' + esc(u.name) : ''}</div>
            <div class="srp-sub">${esc(bldgName)} › ${floorStr} &bull; ${u.capacity} Seats &bull; ${esc(u.category || 'Room')}</div>
          </div>
          <span class="srp-badge">${esc(u.status || 'Available')}</span>
        </div>`;
    });
  }

  panel.innerHTML = html;
  panel.classList.add('open');
}

function selectSearchResult(type, blockId, floorNum, unitId) {
  closeSearchPanel();
  const searchInput = document.getElementById('filter-search');
  if (searchInput) searchInput.value = '';
  SEARCH_QUERY = '';
  const clearBtn = document.getElementById('filter-search-clear');
  if (clearBtn) clearBtn.style.display = 'none';

  if (type === 'block') {
    navExplorer(1, blockId);
  } else if (type === 'floor') {
    navExplorer(2, blockId, floorNum);
  } else if (type === 'unit') {
    navExplorer(3, blockId, floorNum, unitId);
  }
}

function closeSearchPanel() {
  const panel = document.getElementById('search-results-panel');
  if (panel) panel.classList.remove('open');
}

document.addEventListener('click', (e) => {
  if (!e.target.closest('.slf-search-box')) {
    closeSearchPanel();
  }
});

document.addEventListener('DOMContentLoaded', () => {
  const searchInput = document.getElementById('filter-search');
  if (searchInput) {
    searchInput.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        const firstItem = document.querySelector('.search-results-panel .srp-item');
        if (firstItem) {
          firstItem.click();
        }
      } else if (e.key === 'Escape') {
        closeSearchPanel();
      }
    });
  }
});

function clearSearch() {
  const searchInput = document.getElementById('filter-search');
  if (searchInput) searchInput.value = '';
  closeSearchPanel();
  onFilterChange();
}

function setViewFilter(view) {
  VIEW_FILTER = view;
  document.querySelectorAll('.v-pill').forEach(btn => {
    btn.classList.toggle('act', btn.getAttribute('data-view') === view);
  });
  // If drilled down, return to blocks root
  if (EXPLORER_STATE.level !== 0) {
    navExplorer(0);
  } else {
    renderBlocksGrid();
  }
}

function filterByBlockType(type) {
  setViewFilter(type === 'All' ? 'all' : type);
}

function filterByUnitType(type) {
  const typeSelect = document.getElementById('filter-type');
  if (typeSelect) {
    typeSelect.value = type;
    onFilterChange();
  }
}

function setStatusFilter(status) {
  FILTER_STATUS = status;
  document.querySelectorAll('.slf-status-btn').forEach(btn => {
    btn.classList.toggle('act', btn.getAttribute('data-status') === status);
  });
  renderCurrentExplorerLevel();
}

// ── FILE EXPLORER DRILL-DOWN STATE MACHINE ──
function navExplorer(level, blockId = null, floorNumber = null, unitId = null) {
  // Switch to explorer main tab if elsewhere
  if (CURRENT_MAIN_TAB !== 'explorer') switchMainTab('explorer');

  EXPLORER_STATE.level = level;
  if (blockId !== null && blockId !== undefined) EXPLORER_STATE.blockId = blockId;
  if (floorNumber !== null && floorNumber !== undefined) EXPLORER_STATE.floorNumber = Number(floorNumber);
  if (unitId !== null && unitId !== undefined) EXPLORER_STATE.unitId = unitId;

  // Breadcrumb Left-side Back Button
  const ebBackBtn = document.getElementById('eb-back-btn');
  if (ebBackBtn) ebBackBtn.style.display = level > 0 ? 'inline-flex' : 'none';

  // Breadcrumbs update
  const bCrumb = document.getElementById('eb-crumb-block');
  const fCrumb = document.getElementById('eb-crumb-floor');
  const uCrumb = document.getElementById('eb-crumb-unit');

  const blockSelect = document.getElementById('filter-block');
  const floorSelect = document.getElementById('filter-floor');

  if (level === 0) {
    EXPLORER_STATE.blockId = null;
    EXPLORER_STATE.floorNumber = null;
    EXPLORER_STATE.unitId = null;
    if (bCrumb) bCrumb.style.display = 'none';
    if (fCrumb) fCrumb.style.display = 'none';
    if (uCrumb) uCrumb.style.display = 'none';

    if (blockSelect) blockSelect.value = '';
    FILTER_BLOCK_ID = '';
    updateFloorDropdown();
    if (floorSelect) floorSelect.value = '';
    FILTER_FLOOR = '';
  } else if (level === 1) {
    EXPLORER_STATE.floorNumber = null;
    EXPLORER_STATE.unitId = null;
    const b = ALL_BLOCKS.find(x => String(x._id) === String(EXPLORER_STATE.blockId));
    if (bCrumb) {
      bCrumb.style.display = 'inline-flex';
      document.getElementById('eb-label-block').textContent = b ? b.name : 'Block';
    }
    if (fCrumb) fCrumb.style.display = 'none';
    if (uCrumb) uCrumb.style.display = 'none';

    if (blockSelect) blockSelect.value = EXPLORER_STATE.blockId || '';
    FILTER_BLOCK_ID = EXPLORER_STATE.blockId || '';
    updateFloorDropdown();
    if (floorSelect) floorSelect.value = '';
    FILTER_FLOOR = '';
  } else if (level === 2) {
    EXPLORER_STATE.unitId = null;
    if (EXPLORER_STATE.floorNumber === null || EXPLORER_STATE.floorNumber === undefined) {
      EXPLORER_STATE.floorNumber = 0;
    }
    const b = ALL_BLOCKS.find(x => String(x._id) === String(EXPLORER_STATE.blockId));
    if (bCrumb) {
      bCrumb.style.display = 'inline-flex';
      document.getElementById('eb-label-block').textContent = b ? b.name : 'Block';
    }
    if (fCrumb) {
      fCrumb.style.display = 'inline-flex';
      document.getElementById('eb-label-floor').textContent = EXPLORER_STATE.floorNumber === 0 ? 'Ground Floor' : `Floor ${EXPLORER_STATE.floorNumber}`;
    }
    if (uCrumb) uCrumb.style.display = 'none';

    if (blockSelect) blockSelect.value = EXPLORER_STATE.blockId || '';
    FILTER_BLOCK_ID = EXPLORER_STATE.blockId || '';
    updateFloorDropdown();
    if (floorSelect && EXPLORER_STATE.floorNumber !== null && EXPLORER_STATE.floorNumber !== undefined) {
      floorSelect.value = String(EXPLORER_STATE.floorNumber);
      FILTER_FLOOR = String(EXPLORER_STATE.floorNumber);
    }
  } else if (level === 3) {
    const u = ALL_ROOMS.find(x => String(x._id) === String(EXPLORER_STATE.unitId));
    if (u) {
      const bId = u.buildingId?._id || u.buildingId;
      EXPLORER_STATE.blockId = bId;
      EXPLORER_STATE.floorNumber = u.floor;
      const b = ALL_BLOCKS.find(x => String(x._id) === String(bId));
      if (bCrumb) {
        bCrumb.style.display = 'inline-flex';
        document.getElementById('eb-label-block').textContent = b ? b.name : 'Block';
      }
      if (fCrumb) {
        fCrumb.style.display = 'inline-flex';
        document.getElementById('eb-label-floor').textContent = u.floor === 0 ? 'Ground Floor' : `Floor ${u.floor}`;
      }
      if (blockSelect) blockSelect.value = bId || '';
      FILTER_BLOCK_ID = bId || '';
      updateFloorDropdown();
      if (floorSelect) {
        floorSelect.value = u.floor !== undefined ? String(u.floor) : '';
        FILTER_FLOOR = String(u.floor);
      }
    }
    if (uCrumb) {
      uCrumb.style.display = 'inline-flex';
      document.getElementById('eb-label-unit').textContent = u ? (u.name || u.hallNo) : 'Unit Details';
      document.getElementById('eb-icon-unit').innerHTML = u?.category === 'Lab' ? '<re-icon icon="microscope"></re-icon>' : u?.category === 'Hall' ? '<re-icon icon="layout"></re-icon>' : '<re-icon icon="arrow-door-in"></re-icon>';
    }
  }

  // Show/Hide Viewports
  ['blocks', 'floors', 'units', 'unit-detail'].forEach((vp, idx) => {
    const el = document.getElementById(`exp-view-${vp}`);
    if (el) {
      el.classList.toggle('act', idx === level);
      el.style.display = (idx === level) ? 'block' : 'none';
    }
  });

  renderCurrentExplorerLevel();
}

function navExplorerBack() {
  if (EXPLORER_STATE.level === 3) {
    const u = ALL_ROOMS.find(x => String(x._id) === String(EXPLORER_STATE.unitId));
    const bId = EXPLORER_STATE.blockId || u?.buildingId?._id || u?.buildingId;
    const fl = EXPLORER_STATE.floorNumber !== null && EXPLORER_STATE.floorNumber !== undefined
      ? EXPLORER_STATE.floorNumber
      : (u?.floor !== undefined ? u.floor : 0);
    navExplorer(2, bId, fl);
  } else if (EXPLORER_STATE.level === 2) {
    navExplorer(1, EXPLORER_STATE.blockId);
  } else if (EXPLORER_STATE.level === 1) {
    navExplorer(0);
  }
}

function renderCurrentExplorerLevel() {
  if (CURRENT_MAIN_TAB !== 'explorer') return;

  if (EXPLORER_STATE.level === 0) {
    renderBlocksGrid();
  } else if (EXPLORER_STATE.level === 1) {
    renderFloorsGrid(EXPLORER_STATE.blockId);
  } else if (EXPLORER_STATE.level === 2) {
    renderUnitsGrid(EXPLORER_STATE.blockId, EXPLORER_STATE.floorNumber);
  } else if (EXPLORER_STATE.level === 3) {
    renderUnitDetail(EXPLORER_STATE.unitId);
  }
}

// ── LEVEL 0: BLOCKS OVERVIEW GRID ──
function renderBlocksGrid() {
  const container = document.getElementById('blocks-container');
  if (!container) return;

  let blocks = ALL_BLOCKS;

  // View Filter (Total Blocks / Academic / Hostel / Other)
  if (VIEW_FILTER !== 'all') {
    if (VIEW_FILTER === 'Other') {
      blocks = blocks.filter(b => b.type !== 'Academic' && b.type !== 'Hostel');
    } else {
      blocks = blocks.filter(b => b.type === VIEW_FILTER);
    }
  }

  // Single-Line Status Filter
  if (FILTER_STATUS) {
    blocks = blocks.filter(b => b.status === FILTER_STATUS);
  }

  // Search Filter
  if (SEARCH_QUERY) {
    blocks = blocks.filter(b =>
      b.name.toLowerCase().includes(SEARCH_QUERY) ||
      (b.subName && b.subName.toLowerCase().includes(SEARCH_QUERY)) ||
      b.code.toLowerCase().includes(SEARCH_QUERY)
    );
  }

  if (blocks.length === 0) {
    container.innerHTML = `
      <div class="empty-state" style="grid-column: 1 / -1; padding: 40px; text-align: center; color: var(--tmu);">
        <div style="font-size: 32px; margin-bottom: 8px;"><re-icon icon="building"></re-icon></div>
        <div style="font-size: 15px; font-weight: 600;">No campus blocks match your criteria</div>
        <button class="btn-pri btn-sm" style="margin-top: 12px;" onclick="openAddBlockModal()">+ Add New Block</button>
      </div>`;
    return;
  }

  container.innerHTML = blocks.map(b => {
    // Dynamic metrics calculation
    const blockRooms = ALL_ROOMS.filter(r => String(r.buildingId?._id || r.buildingId) === String(b._id));
    const roomsCount = blockRooms.filter(r => r.category === 'Room' || (!r.category && r.type !== 'Lab' && r.type !== 'Seminar')).length;
    const labsCount = blockRooms.filter(r => r.category === 'Lab' || r.type === 'Lab').length;
    const totalCapacity = blockRooms.reduce((sum, r) => sum + (r.capacity || 0), 0);
    const floorsCount = b.floors || 1;

    return `
      <div class="block-card" onclick="exploreBlock('${b._id}')" style="cursor:pointer;">
        <div class="bc-hd">
          <div>
            <div class="bc-name">${esc(b.name)} <span style="font-size:12px;color:var(--tmu);font-weight:normal;">(${esc(b.code)})</span></div>
            <div class="bc-sub">${esc(b.subName || b.type + ' Facility')}</div>
          </div>
          <span class="bc-badge">${esc(b.type)}</span>
        </div>

        <div class="bc-stats-grid">
          <div class="bc-stat-item">
            <span class="bcs-label">Floors</span>
            <span class="bcs-val">${floorsCount}</span>
          </div>
          <div class="bc-stat-item">
            <span class="bcs-label">Rooms</span>
            <span class="bcs-val">${roomsCount}</span>
          </div>
          <div class="bc-stat-item">
            <span class="bcs-label">Labs</span>
            <span class="bcs-val">${labsCount}</span>
          </div>
          <div class="bc-stat-item">
            <span class="bcs-label">Capacity</span>
            <span class="bcs-val">${totalCapacity.toLocaleString()} Seats</span>
          </div>
        </div>

        <div class="bc-ft">
          <div class="bc-ip">
            <span class="bc-ip-label">IP:</span> <code>${esc(b.ip || 'Not set')}</code>
          </div>
          <div class="bc-actions">
            <button class="btn-out btn-xs" onclick="event.stopPropagation(); openEditBlockModal('${b._id}')">Edit</button>
            <button class="btn-out btn-xs text-danger" onclick="event.stopPropagation(); confirmDeleteBlock('${b._id}')">Delete</button>
            <button class="btn-pri btn-xs" onclick="event.stopPropagation(); exploreBlock('${b._id}')">Explore <re-icon icon="arrow-right"></re-icon></button>
          </div>
        </div>
      </div>`;
  }).join('');
}

function exploreBlock(blockId) {
  navExplorer(1, blockId);
}

// ── LEVEL 1: BLOCK VIEW (BLOCKS > BLOCK NAME) ──
function renderFloorsGrid(blockId) {
  const block = ALL_BLOCKS.find(b => String(b._id) === String(blockId));
  if (!block) {
    navExplorer(0);
    return;
  }

  // Update Block Summary Header
  const blockRooms = ALL_ROOMS.filter(r => String(r.buildingId?._id || r.buildingId) === String(block._id));
  const totalCapacity = blockRooms.reduce((sum, r) => sum + (r.capacity || 0), 0);
  const floorsCount = block.floors || 1;

  document.getElementById('exp-block-name').textContent = block.name;
  document.getElementById('exp-block-subname').textContent = block.subName || `${block.type} Facility Complex • Code: ${block.code}`;
  document.getElementById('exp-block-floors-cnt').textContent = `${floorsCount} Floors`;
  document.getElementById('exp-block-rooms-cnt').textContent = `${blockRooms.length} Total Rooms`;
  document.getElementById('exp-block-capacity-cnt').textContent = `${totalCapacity.toLocaleString()} Total Seating Capacity`;

  const container = document.getElementById('floors-container');
  if (!container) return;

  const floorsHtml = [];
  for (let f = 0; f <= floorsCount; f++) {
    const fRooms = blockRooms.filter(r => (Number(r.floor) || 0) === f);
    const classes = fRooms.filter(r => r.category === 'Room' || (!r.category && r.type !== 'Lab' && r.type !== 'Seminar')).length;
    const labs = fRooms.filter(r => r.category === 'Lab' || r.type === 'Lab').length;
    const halls = fRooms.filter(r => r.category === 'Hall' || r.type === 'Seminar').length;
    const fCapacity = fRooms.reduce((s, r) => s + (r.capacity || 0), 0);

    const floorTitle = f === 0 ? 'Ground Floor (Level 0)' : `Floor ${f}`;

    floorsHtml.push(`
      <div class="floor-card" onclick="exploreFloor(${f})" style="cursor:pointer;">
        <div class="fc-hd">
          <div class="fc-title"><re-icon icon="wifi"></re-icon> ${floorTitle}</div>
          <span class="fc-capacity-badge">${fCapacity} Seats</span>
        </div>
        <div class="fc-counts">
          <span><b>${classes}</b> Classes</span>
          <span><b>${labs}</b> Labs</span>
          <span><b>${halls}</b> Halls</span>
        </div>
        <div class="fc-ft" style="display:flex;align-items:center;justify-content:space-between;padding-top:10px;border-top:1px solid var(--br, #e2e8f0);margin-top:10px;">
          <div class="fc-actions">
            <button class="btn-out btn-xs text-danger" onclick="event.stopPropagation(); confirmDeleteFloor('${block._id}', ${f})">Delete</button>
          </div>
          <div style="display:flex;gap:6px;align-items:center;">
            <button class="btn-out btn-xs" onclick="event.stopPropagation(); openAddUnitModal('${block._id}', ${f})">+ Add Hall</button>
            <button class="btn-pri btn-xs" onclick="event.stopPropagation(); exploreFloor(${f})">Explore Floor <re-icon icon="arrow-right"></re-icon></button>
          </div>
        </div>
      </div>`);
  }

  container.innerHTML = floorsHtml.join('');
}

function exploreFloor(floorNum) {
  navExplorer(2, null, floorNum);
}

function confirmDeleteFloor(blockId, floorNum) {
  const btn = (typeof event !== 'undefined' && event && event.target) ? event.target.closest('button') : null;
  const block = ALL_BLOCKS.find(b => String(b._id) === String(blockId));
  if (!block) return;

  const fRooms = ALL_ROOMS.filter(r =>
    String(r.buildingId?._id || r.buildingId) === String(blockId) &&
    (Number(r.floor) || 0) === floorNum
  );

  const floorLabel = floorNum === 0 ? 'Ground Floor' : `Floor ${floorNum}`;
  const roomMsg = fRooms.length > 0
    ? `\n\n${fRooms.length === 1 ? 'The room on this floor is' : `The ${fRooms.length} rooms on this floor are`} deleted with it, for good:\n${fRooms.map(r => '• ' + r.hallNo).slice(0, 5).join('\n')}${fRooms.length > 5 ? '\n...and more' : ''}`
    : '\n\nThere are currently no rooms on this floor.';

  customConfirm(
    `Are you sure you want to delete ${floorLabel} in "${block.name}"?${roomMsg}`,
    'Delete Floor',
    `Delete ${floorLabel}`,
    async () => {
      try {
        await withBtn(btn, { busy: 'Deleting…', done: 'Deleted' }, async () => {
          await roomsApi(`/api/timetable/buildings/${blockId}/floors/${floorNum}`, { method: 'DELETE' });
          await loadAllData();
          renderFloorsGrid(blockId);
        });
      } catch (err) {
        if (typeof dbToast === 'function') dbToast('We couldn’t delete the floor just now', 'error', err);
      }
    }
  );
}

// ── LEVEL 2: FLOOR VIEW (BLOCKS > BLOCK NAME > FLOOR NAME) ──
function renderUnitsGrid(blockId, floorNumber) {
  const block = ALL_BLOCKS.find(b => String(b._id) === String(blockId));
  if (!block) {
    navExplorer(0);
    return;
  }

  const floorRooms = ALL_ROOMS.filter(r =>
    String(r.buildingId?._id || r.buildingId) === String(block._id) &&
    (Number(r.floor) || 0) === (Number(floorNumber) || 0)
  );

  const labsCount = floorRooms.filter(r => r.category === 'Lab' || r.type === 'Lab').length;
  const hallsCount = floorRooms.filter(r => r.category === 'Hall' || r.type === 'Seminar').length;
  const roomsCount = floorRooms.filter(r => r.category === 'Room' || (!r.category && r.type !== 'Lab' && r.type !== 'Seminar')).length;
  const totalCapacity = floorRooms.reduce((sum, r) => sum + (r.capacity || 0), 0);

  const floorTitle = floorNumber === 0 ? 'Ground Floor' : `Floor ${floorNumber}`;
  document.getElementById('exp-floor-name').textContent = `${block.name} › ${floorTitle}`;
  document.getElementById('exp-floor-labs-cnt').textContent = `${labsCount} Total Labs`;
  document.getElementById('exp-floor-halls-cnt').textContent = `${hallsCount} Total Halls`;
  document.getElementById('exp-floor-rooms-cnt').textContent = `${roomsCount} Total Rooms`;
  document.getElementById('exp-floor-capacity-cnt').textContent = `${totalCapacity.toLocaleString()} Total Seating Capacity`;

  const container = document.getElementById('units-container');
  if (!container) return;

  let filteredRooms = floorRooms;

  // Single-line Type filter
  if (FILTER_TYPE) {
    filteredRooms = filteredRooms.filter(r => r.category === FILTER_TYPE || r.type === FILTER_TYPE);
  }

  // Single-line Status filter
  if (FILTER_STATUS) {
    filteredRooms = filteredRooms.filter(r => r.status === FILTER_STATUS);
  }

  // Search filter
  if (SEARCH_QUERY) {
    filteredRooms = filteredRooms.filter(r =>
      r.hallNo.toLowerCase().includes(SEARCH_QUERY) ||
      (r.name && r.name.toLowerCase().includes(SEARCH_QUERY))
    );
  }

  if (filteredRooms.length === 0) {
    container.innerHTML = `
      <div class="empty-state" style="grid-column: 1 / -1; padding: 40px; text-align: center; color: var(--tmu);">
        <div style="font-size: 32px; margin-bottom: 8px;"><re-icon icon="arrow-door-in"></re-icon></div>
        <div style="font-size: 15px; font-weight: 600;">No units registered on this floor</div>
        <button class="btn-pri btn-sm" style="margin-top: 12px;" onclick="openAddUnitModal()">+ Add Classroom / Hall / Lab</button>
      </div>`;
    return;
  }

  container.innerHTML = filteredRooms.map(r => {
    const isLab = r.category === 'Lab' || r.type === 'Lab';
    const isHall = r.category === 'Hall' || r.type === 'Seminar';
    const catClass = isLab ? 'uc-cat-lab' : isHall ? 'uc-cat-hall' : 'uc-cat-room';
    const catLabel = isLab ? 'Laboratory' : isHall ? 'Special Hall' : 'Class Room';
    const catIcon = isLab ? '<re-icon icon="microscope"></re-icon>' : isHall ? '<re-icon icon="layout"></re-icon>' : '<re-icon icon="building2"></re-icon>';

    // Board connection indicator (hidden for labs)
    const hasBoard = ALL_BOARDS.find(b => String(b.roomId?._id || b.roomId) === String(r._id) && b.status !== 'Inactive');

    return `
      <div class="unit-card" onclick="exploreUnit('${r._id}')">
        <div class="uc-hd">
          <div>
            <div class="uc-title">${catIcon} ${esc(r.hallNo)}</div>
            <div style="font-size:12px;color:var(--tmu);">${esc(r.name || r.hallNo)}</div>
          </div>
          <span class="uc-cat-badge ${catClass}">${catLabel}</span>
        </div>

        <div class="uc-body">
          <div><re-icon icon="armchair"></re-icon> <b>${r.capacity}</b> Seats &bull; <re-icon icon="globe"></re-icon> ${esc(r.ipAddress || 'Not set')}</div>
          <div><re-icon icon="wifi"></re-icon> Wi-Fi: <b>${esc(r.wifiSpeed || '150 Mbps')}</b> &bull; <re-icon icon="monitor"></re-icon> <b>${esc(r.mobileSpeed || '5G')}</b></div>
          ${!isLab ? `<div style="margin-top:4px;"><re-icon icon="tv"></re-icon> Smart Board: ${hasBoard ? '<span style="color:var(--gD);font-weight:700;"><span class="status-dot green"></span> Linked (' + esc(hasBoard.deviceId) + ')</span>' : '<span style="color:var(--tmu);"><span class="status-dot gray"></span> Unlinked</span>'}</div>` : ''}
          ${isHall && r.incharge?.name ? `<div style="margin-top:2px;"><re-icon icon="teacher"></re-icon> Incharge: <b>${esc(r.incharge.name)}</b></div>` : ''}
          ${isLab ? `<div style="margin-top:2px;"><re-icon icon="monitor"></re-icon> Workstations: <b>${r.workstationsCount || r.capacity}</b> &bull; Status: <b>${esc(r.labStatus || 'Available')}</b></div>` : ''}
        </div>

        <div class="uc-ft">
          <span style="font-size:11px;color:${r.status === 'Available' ? 'var(--gD)' : 'var(--warn)'};font-weight:600;">● ${esc(r.status)}</span>
          <button class="btn-pri btn-xs" onclick="event.stopPropagation(); exploreUnit('${r._id}')">View Details <re-icon icon="arrow-right"></re-icon></button>
        </div>
      </div>`;
  }).join('');
}

function exploreUnit(unitId) {
  navExplorer(3, null, null, unitId);
}

// ── LEVEL 3: UNIT INSPECTION & TELEMETRY SHEET ──
function renderUnitDetail(unitId) {
  const container = document.getElementById('unit-detail-card');
  if (!container) return;

  const room = ALL_ROOMS.find(r => String(r._id) === String(unitId));
  if (!room) {
    navExplorer(0);
    return;
  }

  const isLab = room.category === 'Lab' || room.type === 'Lab';
  const isHall = room.category === 'Hall' || room.type === 'Seminar';
  const catLabel = isLab ? 'Laboratory' : isHall ? 'Special Hall' : 'Class Room';
  const catIcon = isLab ? '<re-icon icon="microscope"></re-icon>' : isHall ? '<re-icon icon="layout"></re-icon>' : '<re-icon icon="building2"></re-icon>';

  const assignedBoard = ALL_BOARDS.find(b => String(b.roomId?._id || b.roomId) === String(room._id) && b.status !== 'Inactive');
  const bldg = ALL_BLOCKS.find(b => String(b._id) === String(room.buildingId?._id || room.buildingId));

  let html = `
    <div class="uis-header">
      <div>
        <div class="uis-title">${catIcon} ${esc(room.hallNo)} — ${esc(room.name || catLabel)}</div>
        <div class="uis-sub">
          ${esc(bldg?.name || 'Campus Building')} &bull; Floor ${room.floor} &bull; Capacity: <b>${room.capacity} Seats</b> &bull; Category: <span class="uc-cat-badge ${isLab ? 'uc-cat-lab' : isHall ? 'uc-cat-hall' : 'uc-cat-room'}">${catLabel}</span>
        </div>
      </div>
      <div style="display:flex;gap:8px;">
        <button class="btn-out btn-sm" onclick="openEditUnitModal('${room._id}')"><re-icon icon="edit"></re-icon> Edit Unit</button>
        <button class="btn-out btn-sm text-danger" onclick="confirmDeleteUnit('${room._id}')"><re-icon icon="trash2"></re-icon> Delete</button>
      </div>
    </div>

    <!-- SECTION 1: TELEMETRY & NETWORK -->
    <div class="uis-section">
      <div class="uis-sec-hd"><re-icon icon="globe"></re-icon> Network &amp; Physical Infrastructure Telemetry</div>
      <div class="uis-grid">
        <div class="uis-item">
          <div class="uis-item-label">IP Address</div>
          <div class="uis-item-val"><code>${esc(room.ipAddress || 'Not set')}</code></div>
        </div>
        <div class="uis-item">
          <div class="uis-item-label">Wi-Fi Speed Level</div>
          <div class="uis-item-val"><re-icon icon="wifi"></re-icon> ${esc(room.wifiSpeed || '150 Mbps')}</div>
        </div>
        <div class="uis-item">
          <div class="uis-item-label">Mobile Network Speed</div>
          <div class="uis-item-val"><re-icon icon="monitor"></re-icon> ${esc(room.mobileSpeed || '5G')}</div>
        </div>
        <div class="uis-item">
          <div class="uis-item-label">Department</div>
          <div class="uis-item-val">${esc(room.deptName || 'General Academic')}</div>
        </div>
      </div>
    </div>

    <!-- SECTION 2: SMART BOARD HARDWARE (NOT APPLICABLE FOR LABS) -->
    ${!isLab ? `
    <div class="uis-section">
      <div class="uis-sec-hd"><re-icon icon="tv"></re-icon> Smart Board Autonomous Hardware Integration</div>
      <div class="uis-grid">
        <div class="uis-item">
          <div class="uis-item-label">Connection Status</div>
          <div class="uis-item-val">
            ${assignedBoard ? '<span style="color:var(--gD);font-weight:700;"><span class="status-dot green"></span> Connected</span>' : '<span style="color:var(--tmu);"><span class="status-dot gray"></span> Not Linked</span>'}
          </div>
        </div>
        <div class="uis-item">
          <div class="uis-item-label">Board Device ID</div>
          <div class="uis-item-val">${esc(assignedBoard?.deviceId || 'No Board')}</div>
        </div>
        <div class="uis-item">
          <div class="uis-item-label">Board Actions</div>
          <div class="uis-item-val board-actions-wrap">
            <button type="button" class="btn-pri btn-xs" id="btn-unit-link-board">${assignedBoard ? 'Re-link Board' : 'Link Board'}</button>
            ${assignedBoard ? `<button type="button" class="btn-out btn-xs" id="btn-unit-board-logs">View Logs</button>` : ''}
            ${assignedBoard ? `<button type="button" class="btn-out btn-xs text-danger" id="btn-unit-remove-board"><re-icon icon="trash2" size="12"></re-icon> Remove Board</button>` : ''}
          </div>
        </div>
      </div>
      ${assignedBoard ? `
      <div class="board-cred-box">
        <div class="board-cred-header">
          <div class="board-cred-title">
            <re-icon icon="key" size="14"></re-icon> Board Kiosk 6-Digit Login
          </div>
          <div style="display:flex;align-items:center;gap:8px;">
            <span class="board-cred-badge">6-Digit Display Sign-In</span>
            <button type="button" class="btn-out btn-xs" style="padding:3px 9px;font-size:11px;font-weight:700;display:inline-flex;align-items:center;gap:5px;border-radius:6px;border-color:rgba(46,125,50,0.35);color:var(--gD);background:#fff;" onclick="openChangeBoardPasswordModal('${assignedBoard._id}', '${esc(assignedBoard.deviceId)}', '${esc(assignedBoard.boardName)}')">
              <re-icon icon="key" size="13"></re-icon> Set 6-Digit Code
            </button>
          </div>
        </div>
        <div class="board-cred-row">
          <div class="board-cred-field">
            <div class="board-cred-lbl">Board Device ID</div>
            <div class="board-cred-val-wrap">
              <span class="board-cred-val" id="b-cred-user-${assignedBoard._id}">${esc(assignedBoard.deviceId)}</span>
              <button type="button" class="board-cred-btn" title="Copy Device ID" onclick="copyBoardCredText('${esc(assignedBoard.deviceId)}', 'Device ID')">
                <re-icon icon="copy" size="14"></re-icon>
              </button>
            </div>
          </div>
          <div class="board-cred-field">
            <div class="board-cred-lbl">6-Digit Login Code</div>
            <div class="board-cred-val-wrap">
              <span class="board-cred-val" id="b-cred-pwd-${assignedBoard._id}">••••••</span>
              <div style="display:flex;gap:4px;align-items:center;">
                <button type="button" class="board-cred-btn" id="b-cred-eye-${assignedBoard._id}" title="Toggle Visibility" onclick="toggleBoardCredVisibility('${assignedBoard._id}', '${esc(assignedBoard.boardApiKey || '')}')">
                  <re-icon icon="eye" size="14"></re-icon>
                </button>
                <button type="button" class="board-cred-btn" title="Copy 6-Digit Code" onclick="copyBoardCredText('${esc(assignedBoard.boardApiKey || '')}', '6-Digit Code')">
                  <re-icon icon="copy" size="14"></re-icon>
                </button>
                <button type="button" class="board-cred-btn" title="Set 6-Digit Code" onclick="openChangeBoardPasswordModal('${assignedBoard._id}', '${esc(assignedBoard.deviceId)}', '${esc(assignedBoard.boardName)}')">
                  <re-icon icon="edit" size="14"></re-icon>
                </button>
              </div>
            </div>
          </div>
        </div>
        <div style="font-size:11px;color:var(--tmu);display:flex;align-items:center;gap:6px;margin-top:2px;">
          <re-icon icon="info" size="13"></re-icon>
          <span>Use the Device ID and 6-digit login code on the Smart Board display to sign back in if logged out.</span>
        </div>
      </div>` : ''}
    </div>` : ''}`;

  // SECTION 3A: IF SPECIAL HALL -> INCHARGE & PRE-BOOKING
  if (isHall) {
    const bookings = room.bookings || [];
    const activeBookings = bookings.filter(b => b.status !== 'Cancelled');

    html += `
      <div class="uis-section">
        <div class="uis-sec-hd"><re-icon icon="layout"></re-icon> Special Hall Administrative &amp; Reservation Subsystem</div>
        <div class="uis-grid" style="margin-bottom:16px;">
          <div class="uis-item">
            <div class="uis-item-label">Hall Incharge</div>
            <div class="uis-item-val">${esc(room.incharge?.name || 'Not Designated')}</div>
          </div>
          <div class="uis-item">
            <div class="uis-item-label">Contact Email</div>
            <div class="uis-item-val">${esc(room.incharge?.email || '—')}</div>
          </div>
          <div class="uis-item">
            <div class="uis-item-label">Phone / Extension</div>
            <div class="uis-item-val">${esc(room.incharge?.phone || '—')}</div>
          </div>
          <div class="uis-item" style="display:flex;align-items:center;">
            <button class="btn-pri" style="width:100%;" onclick="openPreBookModal('${room._id}')"><re-icon icon="calendar"></re-icon> Pre-Book Hall</button>
          </div>
        </div>

        <div style="font-size:12px;font-weight:700;color:var(--gD);margin-bottom:8px;">FUTURE BOOKED LIST &amp; RESERVATION HISTORY</div>
        <div class="tbl-wrap">
          <table class="tbl">
            <thead>
              <tr>
                <th>Booking ID</th>
                <th>Event / Purpose</th>
                <th>Organizer</th>
                <th>Date</th>
                <th>Time Slot</th>
                <th>Status</th>
                <th>Action</th>
              </tr>
            </thead>
            <tbody>
              ${activeBookings.length === 0 ? '<tr><td colspan="7" class="td-empty">No future bookings registered for this hall.</td></tr>' :
                activeBookings.map(b => `
                  <tr>
                    <td><code>${esc(b.bookingId)}</code></td>
                    <td><b>${esc(b.title)}</b></td>
                    <td>${esc(b.organizer || b.bookedBy)}</td>
                    <td>${new Date(b.date).toLocaleDateString()}</td>
                    <td>${esc(b.startTime)} - ${esc(b.endTime)}</td>
                    <td><span class="badge badge-success">${esc(b.status)}</span></td>
                    <td><button class="btn-out btn-xs text-danger" onclick="cancelPreBooking('${room._id}', '${b.bookingId}')">Cancel</button></td>
                  </tr>`).join('')}
            </tbody>
          </table>
        </div>
      </div>`;
  }

  // SECTION 3B: IF LAB -> WORKSTATIONS & LAB AVAILABILITY
  if (isLab) {
    html += `
      <div class="uis-section">
        <div class="uis-sec-hd"><re-icon icon="microscope"></re-icon> Laboratory Hardware &amp; Availability Specifications</div>
        <div class="uis-grid">
          <div class="uis-item">
            <div class="uis-item-label">Workstations Count</div>
            <div class="uis-item-val"><re-icon icon="monitor"></re-icon> ${room.workstationsCount || room.capacity} Machines</div>
          </div>
          <div class="uis-item">
            <div class="uis-item-label">Availability Status</div>
            <div class="uis-item-val"><span class="badge ${room.labStatus === 'Available' ? 'badge-success' : 'badge-warning'}">${esc(room.labStatus || 'Available')}</span></div>
          </div>
          <div class="uis-item">
            <div class="uis-item-label">Lab IP Range</div>
            <div class="uis-item-val"><code>${esc(room.ipAddress ? room.ipAddress + '/24' : 'Not set')}</code></div>
          </div>
        </div>
      </div>`;
  }

  container.innerHTML = html;

  const linkBtn = document.getElementById('btn-unit-link-board');
  if (linkBtn) {
    linkBtn.addEventListener('click', () => openLinkBoardModal(room._id));
  }
  const logsBtn = document.getElementById('btn-unit-board-logs');
  if (logsBtn && assignedBoard) {
    logsBtn.addEventListener('click', () => openBoardLogsModal(assignedBoard._id));
  }
  const removeBoardBtn = document.getElementById('btn-unit-remove-board');
  if (removeBoardBtn && assignedBoard) {
    removeBoardBtn.addEventListener('click', () => openRemoveBoardModal(assignedBoard._id, room._id));
  }
}

// ── BLOCK CRUD OPERATIONS (MODAL POPUP, ZERO ALERT) ──
function openAddBlockModal() {
  document.getElementById('block-modal-title').innerHTML = '<re-icon icon="building"></re-icon> Add Campus Block';
  document.getElementById('block-edit-id').value = '';
  document.getElementById('block-input-name').value = '';
  document.getElementById('block-input-subname').value = '';
  document.getElementById('block-input-code').value = '';
  document.getElementById('block-input-code').readOnly = false;
  document.getElementById('block-input-type').value = 'Academic';
  document.getElementById('block-input-floors').value = '4';
  document.getElementById('block-input-ip').value = '';
  document.getElementById('block-input-status').value = 'Active';
  document.getElementById('block-input-campus').value = 'Main Campus';
  document.getElementById('block-input-latitude').value = '';
  document.getElementById('block-input-longitude').value = '';

  const saveBtn = document.getElementById('btn-save-block');
  if (saveBtn) {
    saveBtn.disabled = false;
    saveBtn.classList.remove('btn-loading');
    saveBtn.innerHTML = '<re-icon icon="save" size="14"></re-icon> Save Block';
  }

  openModal('modal-block');
}

function openEditBlockModal(blockId) {
  const block = ALL_BLOCKS.find(b => String(b._id) === String(blockId));
  if (!block) return;

  document.getElementById('block-modal-title').innerHTML = '<re-icon icon="edit"></re-icon> Edit Campus Block';
  document.getElementById('block-edit-id').value = block._id;
  document.getElementById('block-input-name').value = block.name;
  document.getElementById('block-input-subname').value = block.subName || '';
  document.getElementById('block-input-code').value = block.code;
  document.getElementById('block-input-code').readOnly = true;
  document.getElementById('block-input-type').value = block.type || 'Academic';
  document.getElementById('block-input-floors').value = block.floors || 1;
  document.getElementById('block-input-ip').value = block.ip || '';
  document.getElementById('block-input-status').value = block.status || 'Active';
  document.getElementById('block-input-campus').value = block.campus || 'Main Campus';
  document.getElementById('block-input-latitude').value = block.latitude || '';
  document.getElementById('block-input-longitude').value = block.longitude || '';

  updateBlockMapPreviewLink(block.latitude, block.longitude);

  const saveBtn = document.getElementById('btn-save-block');
  if (saveBtn) {
    saveBtn.disabled = false;
    saveBtn.classList.remove('btn-loading');
    saveBtn.innerHTML = '<re-icon icon="save" size="14"></re-icon> Save Changes';
  }

  openModal('modal-block');
}

async function saveBlockForm() {
  const saveBtn = document.getElementById('btn-save-block');
  if (saveBtn && (saveBtn.disabled || saveBtn.classList.contains('btn-loading'))) {
    return;
  }

  const editId = document.getElementById('block-edit-id').value;
  const name = document.getElementById('block-input-name').value.trim();
  const subName = document.getElementById('block-input-subname').value.trim();
  const code = document.getElementById('block-input-code').value.trim().toUpperCase();
  const type = document.getElementById('block-input-type').value;
  const floors = parseInt(document.getElementById('block-input-floors').value, 10) || 1;
  const ip = document.getElementById('block-input-ip').value.trim();
  const status = document.getElementById('block-input-status').value;
  const campus = document.getElementById('block-input-campus').value.trim();
  const latitude = parseFloat(document.getElementById('block-input-latitude').value);
  const longitude = parseFloat(document.getElementById('block-input-longitude').value);

  if (!name || name.length < 2) {
    const nameInp = document.getElementById('block-input-name');
    if (nameInp) {
      nameInp.focus();
      nameInp.scrollIntoView({ behavior: 'smooth', block: 'center' });
    }
    customAlert('Please enter a valid Block Name (at least 2 characters).', 'Validation Error');
    return;
  }
  if (!code || code.length < 2) {
    const codeInp = document.getElementById('block-input-code');
    if (codeInp) {
      codeInp.focus();
      codeInp.scrollIntoView({ behavior: 'smooth', block: 'center' });
    }
    customAlert('Please enter a valid Block Code (e.g. MB, AB, HB).', 'Validation Error');
    return;
  }

  const ipRe = /^(?:(?:25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)\.){3}(?:25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)(?:\/(?:3[0-2]|[12]?\d))?$/;
  if (ip && !ipRe.test(ip)) {
    const ipInp = document.getElementById('block-input-ip');
    if (ipInp) {
      ipInp.focus();
      ipInp.scrollIntoView({ behavior: 'smooth', block: 'center' });
    }
    customAlert('Enter a valid IP address, for example 192.168.10.1', 'Validation Error');
    return;
  }

  const payload = { name, subName, code, type, floors, ip, status, campus };
  if (!isNaN(latitude)) payload.latitude = latitude;
  if (!isNaN(longitude)) payload.longitude = longitude;

  try {
    await withBtn(saveBtn, {
      busy: 'Saving Block…',
      done: 'Saved Block',
      doneMs: 700,
      onDone: () => closeModal('modal-block')
    }, async () => {
      let saved;
      if (editId) {
        saved = await roomsApi(`/api/timetable/buildings/${editId}`, { method: 'PUT', body: JSON.stringify(payload) });
        notify('Block updated successfully', 'success');
      } else {
        saved = await roomsApi('/api/timetable/buildings', { method: 'POST', body: JSON.stringify(payload) });
        notify('Block created successfully', 'success');
      }
      if (saved && Array.isArray(saved.warnings) && saved.warnings.length) {
        notify(saved.warnings[0], 'warn');
      }
      await loadAllData();
    });
  } catch (err) {
    const isValidation = err && err.status === 400 && err.data && Array.isArray(err.data.fields) && err.data.fields.length;
    if (isValidation) {
      const fieldInputMap = {
        name: 'block-input-name',
        code: 'block-input-code',
        floors: 'block-input-floors',
        ip: 'block-input-ip',
        latitude: 'block-input-latitude',
        longitude: 'block-input-longitude'
      };
      const lines = err.data.fields.map((f) => {
        const key = String(f.path || '').replace(/^body\./, '');
        const inp = fieldInputMap[key] ? document.getElementById(fieldInputMap[key]) : null;
        if (inp) {
          inp.style.borderColor = '#dc2626';
          inp.setAttribute('aria-invalid', 'true');
        }
        return f.message || `${key}: invalid value`;
      });
      const firstKey = String(err.data.fields[0].path || '').replace(/^body\./, '');
      const firstInp = fieldInputMap[firstKey] ? document.getElementById(fieldInputMap[firstKey]) : null;
      if (firstInp) firstInp.focus();
      customAlert(lines.join('\n'), 'Validation Error');
      return;
    }
    if (typeof dbToast === 'function') dbToast('Unable to save the building right now', 'error', err);
    customAlert('Failed to save block: ' + err.message, err && err.status === 400 ? 'Validation Error' : 'Server Error');
  }
}

function updateBlockMapPreviewLink(lat, lng) {
  const link = document.getElementById('block-map-preview-link');
  if (link && lat && lng) {
    link.href = `https://maps.google.com/?q=${lat},${lng}`;
    link.style.display = 'inline-block';
  } else if (link) {
    link.style.display = 'none';
  }
}

function detectBlockLocation() {
  if (!navigator.geolocation) {
    customAlert('Geolocation is not supported by this browser.', 'Error');
    return;
  }
  navigator.geolocation.getCurrentPosition(
    (pos) => {
      const lat = pos.coords.latitude;
      const lng = pos.coords.longitude;
      document.getElementById('block-input-latitude').value = lat.toFixed(6);
      document.getElementById('block-input-longitude').value = lng.toFixed(6);
      updateBlockMapPreviewLink(lat, lng);
      notify('Location detected', 'success');
    },
    (err) => customAlert('Failed to get location: ' + err.message, 'Error'),
    { enableHighAccuracy: true, timeout: 10000 }
  );
}

function confirmDeleteBlock(blockId) {
  const btn = (typeof event !== 'undefined' && event && event.target) ? event.target.closest('button') : null;
  const block = ALL_BLOCKS.find(b => String(b._id) === String(blockId));
  if (!block) return;

  customConfirm(
    `Are you sure you want to delete the block "${block.name}" (${block.code})? All associated rooms must be deleted or reassigned first.`,
    'Delete Campus Block',
    'Delete Block',
    async () => {
      try {
        await withBtn(btn, { busy: 'Deleting…', done: 'Deleted' }, async () => {
          await roomsApi(`/api/timetable/buildings/${blockId}`, { method: 'DELETE' });
          await loadAllData();
        });
      } catch (err) {
        if (typeof dbToast === 'function') dbToast('Couldn’t delete the building', 'error', err);
      }
    }
  );
}

// ── FLOOR OPERATIONS ──
function openAddFloorModal() {
  const block = ALL_BLOCKS.find(b => String(b._id) === String(EXPLORER_STATE.blockId));
  if (!block) return;

  document.getElementById('floor-block-id').value = block._id;
  document.getElementById('floor-modal-block-name').textContent = `Block: ${block.name} (${block.code})`;
  const nextFloorNum = (block.floors || 1) + 1;
  document.getElementById('floor-input-number').value = nextFloorNum;
  document.getElementById('floor-input-label').value = `Floor ${nextFloorNum}`;

  openModal('modal-floor');
}

async function saveFloorForm() {
  const saveBtn = document.getElementById('btn-save-floor');
  if (saveBtn && (saveBtn.disabled || saveBtn.classList.contains('btn-loading'))) return;

  const blockId = document.getElementById('floor-block-id').value;
  const floorNum = parseInt(document.getElementById('floor-input-number').value, 10);
  if (isNaN(floorNum) || floorNum < 0) {
    customAlert('Please enter a valid floor number (0 for Ground Floor or positive integer).', 'Validation Error');
    return;
  }

  const block = ALL_BLOCKS.find(b => String(b._id) === String(blockId));
  if (!block) return;

  try {
    await withBtn(saveBtn, {
      busy: 'Adding Floor…',
      done: 'Added Floor',
      doneMs: 700,
      onDone: () => closeModal('modal-floor')
    }, async () => {
      const updatedFloors = Math.max(block.floors || 1, floorNum);
      await roomsApi(`/api/timetable/buildings/${blockId}`, {
        method: 'PUT',
        body: JSON.stringify({ floors: updatedFloors })
      });
      notify(`Floor added. Block now supports up to ${updatedFloors} floors.`, 'success');
      await loadAllData();
      renderFloorsGrid(blockId);
    });
  } catch (err) {
    if (typeof dbToast === 'function') dbToast('Couldn’t add the floor', 'error', err);
    customAlert('Failed to add floor: ' + err.message, 'Server Error');
  }
}

// ── UNIT (ROOM / SPECIAL HALL / LAB) CRUD ──
let CURRENT_UNIT_CAT = 'Room';

function selectUnitCategory(cat) {
  CURRENT_UNIT_CAT = cat;
  document.querySelectorAll('.ut-pill').forEach(p => {
    p.classList.toggle('act', p.getAttribute('data-cat') === cat);
  });

  const hallInchargeBox = document.getElementById('unit-field-hall-incharge');
  const labSpecsBox = document.getElementById('unit-field-lab-specs');

  if (hallInchargeBox) hallInchargeBox.style.display = (cat === 'Hall') ? 'block' : 'none';
  if (labSpecsBox) labSpecsBox.style.display = (cat === 'Lab') ? 'block' : 'none';
}

function openAddUnitModal(targetBlockId = null, targetFloorNum = null, targetCat = 'Room') {
  document.getElementById('unit-modal-title').innerHTML = '<re-icon icon="arrow-door-in"></re-icon> Add Facility Unit';
  document.getElementById('unit-edit-id').value = '';
  document.getElementById('unit-input-hallno').value = '';
  document.getElementById('unit-input-name').value = '';
  document.getElementById('unit-input-capacity').value = '60';
  document.getElementById('unit-input-ip').value = '';
  document.getElementById('unit-input-wifi').value = '150 Mbps';
  document.getElementById('unit-input-mobile').value = '5G';
  document.getElementById('unit-select-status').value = 'Available';
  document.getElementById('unit-input-latitude').value = '';
  document.getElementById('unit-input-longitude').value = '';
  document.getElementById('unit-input-accuracy').value = '';
  document.getElementById('unit-input-geofence-radius').value = '50';

  // Determine active block and floor to auto-assign
  const activeBlockId = targetBlockId || EXPLORER_STATE.blockId || FILTER_BLOCK_ID || (ALL_BLOCKS[0]?._id);
  const isInsideFloor = (targetFloorNum !== null && targetFloorNum !== undefined) ||
                        (EXPLORER_STATE.level === 2 && EXPLORER_STATE.floorNumber !== null && EXPLORER_STATE.floorNumber !== undefined);

  let activeFloorNum = 0;
  if (targetFloorNum !== null && targetFloorNum !== undefined) {
    activeFloorNum = Number(targetFloorNum);
  } else if (EXPLORER_STATE.floorNumber !== null && EXPLORER_STATE.floorNumber !== undefined) {
    activeFloorNum = Number(EXPLORER_STATE.floorNumber);
  } else if (FILTER_FLOOR !== '' && FILTER_FLOOR !== null && FILTER_FLOOR !== undefined) {
    activeFloorNum = Number(FILTER_FLOOR);
  }

  const bSelect = document.getElementById('unit-select-building');
  if (bSelect && activeBlockId) {
    bSelect.value = String(activeBlockId);
  }

  // Populate floors and auto-assign active floor
  onUnitBuildingChange(activeFloorNum);

  const fSelect = document.getElementById('unit-select-floor');
  if (fSelect) {
    fSelect.value = String(activeFloorNum);
  }

  // Visual auto-assigned badge
  const autoBadge = document.getElementById('unit-floor-auto-badge');
  if (autoBadge) {
    autoBadge.style.display = isInsideFloor ? 'inline-flex' : 'none';
  }

  selectUnitCategory(targetCat || 'Room');
  updateUnitMapPreviewLink('', '');

  openModal('modal-unit');
}

function openEditUnitModal(unitId) {
  const room = ALL_ROOMS.find(r => String(r._id) === String(unitId));
  if (!room) return;

  const autoBadge = document.getElementById('unit-floor-auto-badge');
  if (autoBadge) autoBadge.style.display = 'none';

  document.getElementById('unit-modal-title').innerHTML = '<re-icon icon="edit"></re-icon> Edit Facility Unit';
  document.getElementById('unit-edit-id').value = room._id;
  document.getElementById('unit-input-hallno').value = room.hallNo;
  document.getElementById('unit-input-name').value = room.name || '';
  document.getElementById('unit-input-capacity').value = room.capacity;
  document.getElementById('unit-input-ip').value = room.ipAddress || '';
  document.getElementById('unit-input-wifi').value = room.wifiSpeed || '150 Mbps';
  document.getElementById('unit-input-mobile').value = room.mobileSpeed || '5G';
  document.getElementById('unit-select-status').value = room.status || 'Available';
  document.getElementById('unit-input-latitude').value = room.latitude || '';
  document.getElementById('unit-input-longitude').value = room.longitude || '';
  document.getElementById('unit-input-accuracy').value = room.locationAccuracy || '';
  document.getElementById('unit-input-geofence-radius').value = room.geofenceRadius || 50;

  const bSelect = document.getElementById('unit-select-building');
  const roomFloor = room.floor !== undefined ? Number(room.floor) : 0;
  if (bSelect) {
    bSelect.value = room.buildingId?._id || room.buildingId || '';
    onUnitBuildingChange(roomFloor);
    const fSelect = document.getElementById('unit-select-floor');
    if (fSelect) fSelect.value = String(roomFloor);
  }

  const dSelect = document.getElementById('unit-select-dept');
  if (dSelect) dSelect.value = room.deptId?._id || room.deptId || '';

  const cat = room.category || (room.type === 'Lab' ? 'Lab' : room.type === 'Seminar' ? 'Hall' : 'Room');
  selectUnitCategory(cat);

  if (cat === 'Hall' && room.incharge) {
    document.getElementById('unit-incharge-name').value = room.incharge.name || '';
    document.getElementById('unit-incharge-email').value = room.incharge.email || '';
    document.getElementById('unit-incharge-phone').value = room.incharge.phone || '';
  }

  if (cat === 'Lab') {
    document.getElementById('unit-lab-workstations').value = room.workstationsCount || room.capacity;
    document.getElementById('unit-lab-status').value = room.labStatus || 'Available';
  }

  updateUnitMapPreviewLink(room.latitude, room.longitude);

  openModal('modal-unit');
}

function updateUnitMapPreviewLink(lat, lng) {
  const link = document.getElementById('unit-map-preview-link');
  if (link && lat && lng) {
    link.href = `https://maps.google.com/?q=${lat},${lng}`;
    link.style.display = 'inline-block';
  } else if (link) {
    link.style.display = 'none';
  }
}

function detectUnitLocation() {
  if (!navigator.geolocation) {
    customAlert('Geolocation is not supported by this browser.', 'Error');
    return;
  }
  navigator.geolocation.getCurrentPosition(
    (pos) => {
      const lat = pos.coords.latitude;
      const lng = pos.coords.longitude;
      const acc = pos.coords.accuracy;
      document.getElementById('unit-input-latitude').value = lat.toFixed(6);
      document.getElementById('unit-input-longitude').value = lng.toFixed(6);
      document.getElementById('unit-input-accuracy').value = Math.round(acc);
      updateUnitMapPreviewLink(lat, lng);
      notify('Location detected', 'success');
    },
    (err) => customAlert('Failed to get location: ' + err.message, 'Error'),
    { enableHighAccuracy: true, timeout: 10000 }
  );
}

function onUnitBuildingChange(targetFloor = null) {
  const bSelect = document.getElementById('unit-select-building');
  const fSelect = document.getElementById('unit-select-floor');
  if (!bSelect || !fSelect) return;

  const blockId = bSelect.value;
  const block = ALL_BLOCKS.find(b => String(b._id) === String(blockId));
  const opt = bSelect.selectedIndex >= 0 ? bSelect.options[bSelect.selectedIndex] : null;

  // Resolve target floor to auto-assign/keep
  let resolvedFloor = null;
  if (targetFloor !== null && targetFloor !== undefined && targetFloor !== '') {
    resolvedFloor = Number(targetFloor);
  } else if (fSelect.value !== '' && !isNaN(Number(fSelect.value))) {
    resolvedFloor = Number(fSelect.value);
  } else if (EXPLORER_STATE.floorNumber !== null && EXPLORER_STATE.floorNumber !== undefined) {
    resolvedFloor = Number(EXPLORER_STATE.floorNumber);
  } else if (FILTER_FLOOR !== '' && FILTER_FLOOR !== null && FILTER_FLOOR !== undefined) {
    resolvedFloor = Number(FILTER_FLOOR);
  }

  // Calculate highest floor for this block across config, data attributes, existing rooms, and target floor
  const blockRooms = blockId ? ALL_ROOMS.filter(r => String(r.buildingId?._id || r.buildingId) === String(blockId)) : [];
  const maxRoomFloor = blockRooms.reduce((m, r) => Math.max(m, Number(r.floor) || 0), 0);
  const blockFloors = (block && block.floors) ? Number(block.floors) : 1;
  const attrFloors = opt ? (parseInt(opt.getAttribute('data-floors'), 10) || 1) : 1;
  const currentFloorTarget = (resolvedFloor !== null && !isNaN(resolvedFloor)) ? resolvedFloor : 0;

  const maxFloors = Math.max(blockFloors, attrFloors, maxRoomFloor, currentFloorTarget);

  let html = '';
  for (let f = 0; f <= maxFloors; f++) {
    html += `<option value="${f}">${f === 0 ? 'Ground Floor (0)' : 'Floor ' + f}</option>`;
  }
  fSelect.innerHTML = html;

  // Auto-assign the floor to matching option
  if (resolvedFloor !== null && !isNaN(resolvedFloor) && resolvedFloor <= maxFloors) {
    fSelect.value = String(resolvedFloor);
  } else {
    fSelect.value = '0';
  }
}

async function saveUnitForm() {
  const editId = document.getElementById('unit-edit-id').value;
  const hallNo = document.getElementById('unit-input-hallno').value.trim();
  const name = document.getElementById('unit-input-name').value.trim();
  const buildingId = document.getElementById('unit-select-building').value;
  const floorVal = document.getElementById('unit-select-floor').value;
  const floor = (floorVal !== '' && !isNaN(parseInt(floorVal, 10))) ? parseInt(floorVal, 10) : 0;
  const capacity = parseInt(document.getElementById('unit-input-capacity').value, 10);
  const deptId = document.getElementById('unit-select-dept').value || undefined;
  const status = document.getElementById('unit-select-status').value;
  const ipAddress = document.getElementById('unit-input-ip').value.trim();
  const wifiSpeed = document.getElementById('unit-input-wifi').value.trim();
  const mobileSpeed = document.getElementById('unit-input-mobile').value.trim();
  const latitude = parseFloat(document.getElementById('unit-input-latitude').value);
  const longitude = parseFloat(document.getElementById('unit-input-longitude').value);
  const accuracy = parseFloat(document.getElementById('unit-input-accuracy').value);
  const geofenceRadius = parseInt(document.getElementById('unit-input-geofence-radius').value, 10) || 50;

  if (!hallNo) {
    customAlert('Please enter Hall / Room Number (e.g. LH-101, SH-204).', 'Validation Error');
    return;
  }
  if (!buildingId) {
    customAlert('Please select a campus block for this unit.', 'Validation Error');
    return;
  }
  if (floorVal === '' || isNaN(floor) || floor < 0) {
    customAlert('Please select a valid floor for this unit.', 'Validation Error');
    return;
  }
  if (isNaN(capacity) || capacity < 1) {
    customAlert('Please enter a valid seating capacity (positive integer).', 'Validation Error');
    return;
  }
  if (isNaN(geofenceRadius) || geofenceRadius < 5 || geofenceRadius > 1000) {
    document.getElementById('unit-fold-location').open = true;
    customAlert('Geofence radius must be between 5 and 1000 meters.', 'Validation Error');
    return;
  }

  const payload = {
    hallNo,
    name: name || hallNo,
    category: CURRENT_UNIT_CAT,
    type: CURRENT_UNIT_CAT === 'Lab' ? 'Lab' : CURRENT_UNIT_CAT === 'Hall' ? 'Seminar' : 'Theory',
    buildingId,
    floor,
    capacity,
    deptId,
    status,
    ipAddress,
    wifiSpeed,
    mobileSpeed
  };

  if (!isNaN(latitude)) payload.latitude = latitude;
  if (!isNaN(longitude)) payload.longitude = longitude;
  if (!isNaN(accuracy)) payload.locationAccuracy = accuracy;
  payload.geofenceRadius = geofenceRadius;

  if (CURRENT_UNIT_CAT === 'Hall') {
    payload.incharge = {
      name: document.getElementById('unit-incharge-name').value.trim(),
      email: document.getElementById('unit-incharge-email').value.trim(),
      phone: document.getElementById('unit-incharge-phone').value.trim()
    };
  } else if (CURRENT_UNIT_CAT === 'Lab') {
    payload.workstationsCount = parseInt(document.getElementById('unit-lab-workstations').value, 10) || capacity;
    payload.labStatus = document.getElementById('unit-lab-status').value;
  }

  const saveBtn = document.getElementById('btn-save-unit');

  try {
    await withBtn(saveBtn, {
      busy: 'Saving Unit…',
      done: 'Saved Unit',
      doneMs: 700,
      onDone: () => closeModal('modal-unit')
    }, async () => {
      if (editId) {
        await roomsApi(`/api/timetable/rooms/${editId}`, { method: 'PUT', body: JSON.stringify(payload) });
      } else {
        await roomsApi('/api/timetable/rooms', { method: 'POST', body: JSON.stringify(payload) });
      }
      await loadAllData();
      if (editId && EXPLORER_STATE.level === 3) {
        renderUnitDetail(editId);
      } else {
        navExplorer(2, payload.buildingId, payload.floor);
      }
    });
  } catch (err) {
    if (typeof dbToast === 'function') dbToast('We couldn’t save the room just now', 'error', err);
    customAlert('Failed to save unit: ' + err.message, 'Server Error');
  }
}

function confirmDeleteUnit(unitId) {
  const btn = (typeof event !== 'undefined' && event && event.target) ? event.target.closest('button') : null;
  const room = ALL_ROOMS.find(r => String(r._id) === String(unitId));
  if (!room) return;

  customConfirm(
    `Are you sure you want to delete unit "${room.hallNo}" (${room.name || ''})? This action will be recorded in the audit log.`,
    'Delete Unit',
    `Delete ${room.hallNo}`,
    async () => {
      try {
        await withBtn(btn, { busy: 'Deleting…', done: 'Deleted' }, async () => {
          await roomsApi(`/api/timetable/rooms/${unitId}`, { method: 'DELETE' });
          await loadAllData();
          navExplorer(2, room.buildingId?._id || room.buildingId, room.floor || 0);
        });
      } catch (err) {
        if (typeof dbToast === 'function') dbToast('Couldn’t delete the room', 'error', err);
      }
    }
  );
}

// ── SMART BOARD LINKING POPUP (ZERO ALERT) ──
function openLinkBoardModal(roomId) {
  const room = ALL_ROOMS.find(r => String(r._id) === String(roomId));
  if (!room) return;

  document.getElementById('link-board-room-id').value = room._id;
  document.getElementById('link-board-target-info').textContent = `Target Facility: ${room.hallNo} (${room.name || 'Room'})`;
  document.getElementById('link-board-reason').value = 'Installed in classroom';

  const codeInp = document.getElementById('link-board-code');
  if (codeInp) codeInp.value = '';

  const select = document.getElementById('link-board-select');
  const availableBoards = ALL_BOARDS.filter(b => !b.roomId || String(b.roomId?._id || b.roomId) === String(room._id));

  if (select) {
    select.innerHTML = '<option value="">— Select an available Smart Board —</option>' +
      availableBoards.map(b => `<option value="${b._id}" ${String(b.roomId?._id || b.roomId) === String(room._id) ? 'selected' : ''}>${esc(b.boardName)} (${esc(b.deviceId)}) — Status: ${esc(b.status)}</option>`).join('');
  }

  const modal = document.getElementById('modal-link-board');
  if (modal) openModal(modal);
}

async function submitLinkBoard() {
  const roomId = document.getElementById('link-board-room-id').value;
  const pairingCode = (document.getElementById('link-board-code')?.value || '').trim();
  const boardId = document.getElementById('link-board-select')?.value;
  const reason = document.getElementById('link-board-reason')?.value.trim();

  const btn = document.querySelector('[onclick*="submitLinkBoard"]');
  if (pairingCode) {
    try {
      await withBtn(btn, {
        busy: 'Linking Board…',
        done: 'Linked Board',
        doneMs: 700,
        onDone: () => closeModal('modal-link-board')
      }, async () => {
        const res = await roomsApi('/api/timetable/boards/pair', {
          method: 'POST',
          body: JSON.stringify({ code: pairingCode, roomId, reason })
        });
        notify(res.message || 'Smart Board paired successfully via code', 'success');
        await loadAllData();
        if (EXPLORER_STATE.level === 3 && EXPLORER_STATE.unitId === roomId) {
          renderUnitDetail(roomId);
        }
        return res;
      });
    } catch (err) {
      if (typeof dbToast === 'function') dbToast('Connecting the board didn’t work. Check the pairing code and', 'error', err);
      customAlert('Pairing failed: ' + err.message, 'Pairing Error');
    }
    return;
  }

  if (!boardId) {
    customAlert('Please enter the 6-digit pairing code from the board or select a Smart Board from the list.', 'Validation Error');
    return;
  }

  try {
    await withBtn(btn, {
      busy: 'Linking Board…',
      done: 'Linked Board',
      doneMs: 700,
      onDone: () => closeModal('modal-link-board')
    }, async () => {
      await roomsApi(`/api/timetable/boards/${boardId}`, {
        method: 'PUT',
        body: JSON.stringify({ roomId, reason })
      });
      notify('Smart Board linked successfully', 'success');
      await loadAllData();
      if (EXPLORER_STATE.level === 3 && EXPLORER_STATE.unitId === roomId) {
        renderUnitDetail(roomId);
      }
    });
  } catch (err) {
    if (typeof dbToast === 'function') dbToast('Connecting the board didn’t work. Check the pairing code and', 'error', err);
    customAlert('Failed to link smart board: ' + err.message, 'Server Error');
  }
}

// ── REMOVE / UNLINK SMART BOARD MODAL ──
function openRemoveBoardModal(boardId, roomId = '') {
  const board = ALL_BOARDS.find(b => String(b._id) === String(boardId));
  if (!board) {
    notify('Smart board record not found.', 'warn');
    return;
  }

  const resolvedRoomId = roomId || (board.roomId?._id || board.roomId) || '';
  const room = resolvedRoomId ? ALL_ROOMS.find(r => String(r._id) === String(resolvedRoomId)) : null;
  const isLinked = Boolean(board.roomId || resolvedRoomId);

  const idInp = document.getElementById('remove-board-id');
  const roomIdInp = document.getElementById('remove-board-room-id');
  const targetInfoEl = document.getElementById('remove-board-target-info');
  const devLblEl = document.getElementById('remove-board-device-label');
  const roomLblEl = document.getElementById('remove-board-room-label');
  const reasonInp = document.getElementById('remove-board-reason');
  const unlinkOpt = document.getElementById('remove-board-opt-unlink');
  const unlinkRadio = document.getElementById('remove-board-mode-unlink');
  const deleteRadio = document.getElementById('remove-board-mode-delete');

  if (idInp) idInp.value = board._id;
  if (roomIdInp) roomIdInp.value = resolvedRoomId;
  if (devLblEl) devLblEl.textContent = `${board.boardName || 'Smart Board'} (${board.deviceId || '—'})`;
  if (roomLblEl) {
    roomLblEl.textContent = room
      ? `${room.hallNo}${room.name ? ' — ' + room.name : ''}`
      : (isLinked ? 'Assigned Room' : 'Unassigned');
  }
  if (targetInfoEl) {
    targetInfoEl.textContent = room
      ? `Target Facility: ${room.hallNo} (${room.name || 'Room'})`
      : `Device: ${board.deviceId || board.boardName}`;
  }
  if (reasonInp) reasonInp.value = '';

  if (unlinkRadio && deleteRadio && unlinkOpt) {
    if (isLinked) {
      unlinkRadio.disabled = false;
      unlinkOpt.classList.remove('disabled');
      unlinkRadio.checked = true;
      deleteRadio.checked = false;
    } else {
      unlinkRadio.disabled = true;
      unlinkOpt.classList.add('disabled');
      unlinkRadio.checked = false;
      deleteRadio.checked = true;
    }
  }

  syncRemoveBoardModalState();
  openModal('modal-remove-board');
}

function syncRemoveBoardModalState() {
  const unlinkOpt = document.getElementById('remove-board-opt-unlink');
  const deleteOpt = document.getElementById('remove-board-opt-delete');
  const deleteRadio = document.getElementById('remove-board-mode-delete');
  const warnBox = document.getElementById('remove-board-warn');
  const confirmBtn = document.getElementById('btn-confirm-remove-board');

  const isDelete = Boolean(deleteRadio && deleteRadio.checked);
  if (unlinkOpt) unlinkOpt.classList.toggle('active', !isDelete && !unlinkOpt.classList.contains('disabled'));
  if (deleteOpt) deleteOpt.classList.toggle('active', isDelete);
  if (warnBox) warnBox.style.display = isDelete ? 'flex' : 'none';
  if (confirmBtn && !confirmBtn.classList.contains('btn-loading')) {
    confirmBtn.innerHTML = isDelete
      ? '<re-icon icon="trash2" size="14"></re-icon> Delete Board Permanently'
      : '<re-icon icon="trash2" size="14"></re-icon> Remove from Room';
  }
}

async function submitRemoveBoard() {
  const btn = document.getElementById('btn-confirm-remove-board');
  if (btn && (btn.disabled || btn.classList.contains('btn-loading'))) return;

  const boardId = document.getElementById('remove-board-id')?.value;
  const roomId = document.getElementById('remove-board-room-id')?.value;
  const reason = (document.getElementById('remove-board-reason')?.value || '').trim();
  const isDelete = Boolean(document.getElementById('remove-board-mode-delete')?.checked);

  if (!boardId) {
    customAlert('No smart board selected for removal.', 'Validation Error');
    return;
  }

  try {
    await withBtn(btn, {
      busy: isDelete ? 'Deleting…' : 'Removing…',
      done: isDelete ? 'Deleted' : 'Removed',
      doneMs: 700,
      onDone: () => {
        closeModal('modal-remove-board');
        syncRemoveBoardModalState();
      }
    }, async () => {
      let res;
      if (isDelete) {
        res = await roomsApi(`/api/timetable/boards/${encodeURIComponent(boardId)}`, {
          method: 'DELETE',
          body: JSON.stringify({ reason })
        });
      } else {
        try {
          res = await roomsApi(`/api/timetable/boards/${encodeURIComponent(boardId)}/unlink`, {
            method: 'POST',
            body: JSON.stringify({ reason })
          });
        } catch (unlinkErr) {
          if (unlinkErr && /API route not found/i.test(unlinkErr.message || '')) {
            res = await roomsApi(`/api/timetable/boards/${encodeURIComponent(boardId)}`, {
              method: 'PUT',
              body: JSON.stringify({ roomId: null, reason })
            });
          } else {
            throw unlinkErr;
          }
        }
      }

      await loadAllData();
      if (EXPLORER_STATE.level === 3 && EXPLORER_STATE.unitId && (!roomId || String(EXPLORER_STATE.unitId) === String(roomId))) {
        renderUnitDetail(EXPLORER_STATE.unitId);
      }
      if (CURRENT_MAIN_TAB === 'boards') {
        renderBoardsTable();
      }
      return res;
    });
  } catch (err) {
    if (typeof dbToast === 'function') dbToast('Something went wrong while removing the board', 'error', err);
    customAlert('Failed to remove smart board: ' + err.message, 'Server Error');
  }
}



// ── SPECIAL HALL PRE-BOOKING POPUP (ZERO ALERT) ──
function openPreBookModal(roomId) {
  const room = ALL_ROOMS.find(r => String(r._id) === String(roomId));
  if (!room) return;

  document.getElementById('prebook-hall-id').value = room._id;
  document.getElementById('prebook-hall-title').textContent = `Reserve ${room.hallNo} (${room.name || 'Special Hall'})`;
  document.getElementById('prebook-input-title').value = '';
  document.getElementById('prebook-input-organizer').value = '';
  document.getElementById('prebook-input-date').value = todayIST();
  document.getElementById('prebook-input-start').value = '10:00';
  document.getElementById('prebook-input-end').value = '12:00';
  document.getElementById('prebook-input-notes').value = '';

  openModal('modal-prebook-hall');
}

async function submitPreBookHall() {
  const roomId = document.getElementById('prebook-hall-id').value;
  const title = document.getElementById('prebook-input-title').value.trim();
  const organizer = document.getElementById('prebook-input-organizer').value.trim();
  const date = document.getElementById('prebook-input-date').value;
  const startTime = document.getElementById('prebook-input-start').value;
  const endTime = document.getElementById('prebook-input-end').value;
  const notes = document.getElementById('prebook-input-notes').value.trim();

  if (!title) {
    customAlert('Please enter an event title or purpose.', 'Validation Error');
    return;
  }
  if (!date || !startTime || !endTime) {
    customAlert('Please specify date, start time, and end time.', 'Validation Error');
    return;
  }
  if (startTime >= endTime) {
    customAlert('End time must be later than start time.', 'Validation Error');
    return;
  }

  const btn = document.querySelector('[onclick*="submitPreBookHall"]');
  try {
    await withBtn(btn, {
      busy: 'Confirming Booking…',
      done: 'Confirmed Booking',
      doneMs: 700,
      onDone: () => closeModal('modal-prebook-hall')
    }, async () => {
      await roomsApi(`/api/timetable/rooms/${roomId}/bookings`, {
        method: 'POST',
        body: JSON.stringify({ title, organizer, date, startTime, endTime, notes })
      });
      notify('Special hall booked successfully', 'success');
      await loadAllData();
      if (EXPLORER_STATE.level === 3 && EXPLORER_STATE.unitId === roomId) {
        renderUnitDetail(roomId);
      }
    });
  } catch (err) {
    if (typeof dbToast === 'function') dbToast('Something went wrong while booking the hall', 'error', err);
    customAlert(err.message, 'Collision or Reservation Error');
  }
}

function cancelPreBooking(roomId, bookingId) {
  const btn = (typeof event !== 'undefined' && event && event.target) ? event.target.closest('button') : null;
  customConfirm(
    'Are you sure you want to cancel this hall reservation? This action will be audited.',
    'Cancel Reservation',
    'Cancel Reservation',
    async () => {
      try {
        await withBtn(btn, { busy: 'Cancelling…', done: 'Cancelled' }, async () => {
          await roomsApi(`/api/timetable/rooms/${roomId}/bookings/${bookingId}`, { method: 'DELETE' });
          await loadAllData();
          if (EXPLORER_STATE.level === 3 && EXPLORER_STATE.unitId === roomId) {
            renderUnitDetail(roomId);
          }
        });
      } catch (err) {
        if (typeof dbToast === 'function') dbToast('The booking wasn’t cancelled', 'error', err);
      }
    }
  );
}

// ── MAINTENANCE & ACTIVITY LOGS VIEWS ──
function renderMaintenanceTable() {
  const tbody = document.getElementById('tbody-maintenance-list');
  if (!tbody) return;

  const maintRooms = ALL_ROOMS.filter(r => r.status === 'Maintenance' || r.status === 'Temporarily Unavailable');

  if (maintRooms.length === 0) {
    tbody.innerHTML = '<tr><td colspan="7" class="td-empty"><span class="status-dot green"></span> All facilities are operational. No units currently under maintenance.</td></tr>';
    return;
  }

  tbody.innerHTML = maintRooms.map(r => {
    const bldg = ALL_BLOCKS.find(b => String(b._id) === String(r.buildingId?._id || r.buildingId));
    return `
      <tr>
        <td><b>${esc(r.hallNo)}</b> (${esc(r.name || '')})</td>
        <td><span class="badge">${esc(r.category || r.type)}</span></td>
        <td>${esc(bldg?.name || 'Block')} • Floor ${r.floor}</td>
        <td><span class="badge badge-warning">${esc(r.status)}</span></td>
        <td><code>${esc(r.ipAddress || '—')}</code></td>
        <td>${esc(r.statusHistory?.length ? r.statusHistory[r.statusHistory.length - 1].reason : 'Routine inspection')}</td>
        <td><button class="btn-out btn-xs" onclick="exploreUnit('${r._id}')">Inspect <re-icon icon="arrow-right"></re-icon></button></td>
      </tr>`;
  }).join('');
}

function renderBoardsTable() {
  const awaitingSec = document.getElementById('boards-awaiting-section');
  const awaitingBody = document.getElementById('tbody-boards-awaiting');
  const awaitingCount = document.getElementById('boards-awaiting-count');
  const tbody = document.getElementById('tbody-boards-list');
  if (!tbody) return;

  const awaitingBoards = ALL_BOARDS.filter(b => b.status === 'Awaiting');
  const regularBoards = ALL_BOARDS.filter(b => b.status !== 'Awaiting');

  if (awaitingSec && awaitingBody) {
    if (awaitingBoards.length > 0) {
      awaitingSec.style.display = 'block';
      if (awaitingCount) awaitingCount.textContent = String(awaitingBoards.length);
      awaitingBody.innerHTML = awaitingBoards.map(b => {
        const dt = b.registeredAt || b.createdAt;
        const when = dt ? new Date(dt).toLocaleString() : '—';
        return `
          <tr>
            <td><b>${esc(b.boardName)}</b></td>
            <td><code>${esc(b.deviceId)}</code></td>
            <td><code>${esc(b.currentIp || '—')}</code></td>
            <td>${esc(when)}</td>
            <td><span class="badge badge-warning">Awaiting</span></td>
            <td>
              <div style="display:flex;gap:6px;flex-wrap:wrap;align-items:center;">
                <button type="button" class="btn-pri btn-xs" onclick="openApproveBoardModal('${esc(b._id)}')">Approve &amp; Assign Room</button>
                <button type="button" class="btn-out btn-xs" onclick="approveBoardPairingOnly('${esc(b._id)}', this)">Approve (Pairing)</button>
                <button type="button" class="btn-out btn-xs text-danger" onclick="openRemoveBoardModal('${esc(b._id)}', '')"><re-icon icon="trash2" size="12"></re-icon> Reject</button>
              </div>
            </td>
          </tr>`;
      }).join('');
    } else {
      awaitingSec.style.display = 'none';
      awaitingBody.innerHTML = '';
    }
  }

  if (regularBoards.length === 0) {
    tbody.innerHTML = '<tr><td colspan="7" class="td-empty">No smart boards registered yet. Click "+ Register Smart Board" to add.</td></tr>';
    return;
  }

  tbody.innerHTML = regularBoards.map(b => {
    const room = ALL_ROOMS.find(r => String(r._id) === String(b.roomId?._id || b.roomId));
    const bldg = ALL_BLOCKS.find(x => String(x._id) === String(b.buildingId?._id || b.buildingId || room?.buildingId));
    const isActive = b.status === 'Active';
    const nextStatus = isActive ? 'Disabled' : 'Active';
    const toggleBtnText = isActive ? 'Disable' : 'Enable';
    const toggleBtnClass = isActive ? 'btn-danger' : 'btn-success';
    const statusBadgeClass = isActive ? 'badge-success' : (b.status === 'Disabled' ? 'badge-danger' : 'badge-warning');
    const connBadge = b.connectionStatus === 'Connected'
      ? '<span class="badge badge-success" style="margin-left:4px;">Online</span>'
      : '<span class="badge" style="margin-left:4px;opacity:.75;">Offline</span>';

    return `
      <tr>
        <td><b>${esc(b.boardName)}</b></td>
        <td><code>${esc(b.deviceId)}</code></td>
        <td>${room ? esc(room.hallNo) : '<span style="color:var(--tmu);">Unassigned</span>'}</td>
        <td>${esc(bldg?.name || '—')}</td>
        <td><code>${esc(b.currentIp || '—')}</code></td>
        <td><span class="badge ${statusBadgeClass}">${esc(b.status)}</span>${connBadge}</td>
        <td>
          <div style="display:flex;gap:6px;flex-wrap:wrap;align-items:center;">
            <button type="button" class="btn-out btn-xs" data-bid="${esc(b._id)}" onclick="openBoardLogsModal(this.dataset.bid)">Logs</button>
            <button type="button" class="btn-out btn-xs" data-bid="${esc(b._id)}" onclick="openRegisterBoardModal(this.dataset.bid)">Edit / Assign</button>
            ${room ? `<button type="button" class="btn-out btn-xs" data-bid="${esc(b._id)}" onclick="disconnectBoardToPairing(this.dataset.bid, this)" title="Soft disconnect into pairing mode (keeps lastRoomId for Wake Up)">Disconnect</button>` : ''}
            <button type="button" class="${toggleBtnClass} btn-xs" data-bid="${esc(b._id)}" data-next="${esc(nextStatus)}" onclick="toggleBoardStatus(this.dataset.bid, this.dataset.next)">${toggleBtnText}</button>
            <button type="button" class="btn-pri btn-xs" data-device-id="${esc(b.deviceId)}" onclick="location.href='/board?device=' + encodeURIComponent(this.dataset.deviceId)" ${!isActive ? 'disabled title="Board is disabled"' : ''}>Open Kiosk</button>
            <button type="button" class="btn-out btn-xs text-danger" data-bid="${esc(b._id)}" data-rid="${esc(room?._id || '')}" onclick="openRemoveBoardModal(this.dataset.bid, this.dataset.rid)"><re-icon icon="trash2" size="12"></re-icon> Remove</button>
          </div>
        </td>
      </tr>`;
  }).join('');
}

async function approveBoardPairingOnly(boardId, btn) {
  try {
    await withBtn(btn, { busy: 'Approving…', done: 'Approved' }, async () => {
      const res = await roomsApi(`/api/timetable/boards/${encodeURIComponent(boardId)}`, {
        method: 'PUT',
        body: JSON.stringify({ status: 'Active', reason: 'Approved into pairing mode' })
      });
      if (res.error) throw new Error(res.error);
      notify('Board approved into pairing mode. A 6-digit pairing code is now active on the screen.', 'success');
      await loadInitialData();
      return res;
    });
  } catch (err) {
    customAlert('Failed to approve board: ' + err.message, 'Server Error');
  }
}

function openApproveBoardModal(boardId) {
  openRegisterBoardModal(boardId);
  const titleEl = document.getElementById('register-board-title');
  const subEl = document.getElementById('register-board-sub');
  const saveBtn = document.getElementById('btn-save-register-board');
  if (titleEl) titleEl.innerHTML = '<re-icon icon="check-circle"></re-icon> Approve &amp; Assign Smart Board';
  if (subEl) subEl.textContent = 'Assign a building and room to approve this self-registered display.';
  if (saveBtn) saveBtn.innerHTML = '<re-icon icon="check" size="14"></re-icon> Approve &amp; Assign';
}

async function disconnectBoardToPairing(boardId, btn) {
  try {
    await withBtn(btn, { busy: 'Disconnecting…', done: 'Pairing Mode' }, async () => {
      const res = await roomsApi(`/api/timetable/boards/${encodeURIComponent(boardId)}/disconnect`, {
        method: 'POST',
        body: JSON.stringify({ reason: 'Soft disconnected to pairing mode' })
      });
      if (res.error) throw new Error(res.error);
      notify(res.message || 'Board switched to pairing mode.', 'success');
      await loadInitialData();
      return res;
    });
  } catch (err) {
    customAlert('Failed to disconnect board: ' + err.message, 'Server Error');
  }
}

async function loadInitialData() {
  await loadAllData();
  if (CURRENT_MAIN_TAB === 'boards' && typeof renderBoardsTable === 'function') {
    renderBoardsTable();
  }
}
window.loadInitialData = loadInitialData;

async function toggleBoardStatus(boardId, newStatus) {
  const btn = (typeof event !== 'undefined' && event && event.target) ? event.target.closest('button') : null;
  const busy = newStatus === 'Active' ? 'Enabling…' : 'Disabling…';
  const done = newStatus === 'Active' ? 'Enabled' : 'Disabled';
  try {
    await withBtn(btn, { busy, done }, async () => {
      const res = await roomsApi(`/api/timetable/boards/${boardId}/status`, {
        method: 'PATCH',
        body: JSON.stringify({ status: newStatus })
      });
      if (res.error) throw new Error(res.error);
      await loadInitialData();
      return res;
    });
  } catch (err) {
    if (typeof dbToast === 'function') dbToast('Unable to change the board status right now', 'error', err);
  }
}
window.toggleBoardStatus = toggleBoardStatus;

async function renderAuditLogsTable() {
  const tbody = document.getElementById('tbody-audit-logs');
  if (!tbody) return;

  try {
    const data = await roomsApi('/api/logs?module=facilities&limit=30').catch(() => []);
    const logs = Array.isArray(data) ? data : (data.data || []);

    if (logs.length === 0) {
      tbody.innerHTML = '<tr><td colspan="6" class="td-empty">No audited facilities activity recorded yet.</td></tr>';
      return;
    }

    tbody.innerHTML = logs.map(l => `
      <tr>
        <td><code>${esc(l.trackId || l._id)}</code></td>
        <td>${new Date(l.createdAt || Date.now()).toLocaleString()}</td>
        <td><b>${esc(l.userName || 'Admin')}</b></td>
        <td><span class="badge badge-info">${esc(l.action || 'Facility Modified')}</span></td>
        <td>${esc(l.target || l.details?.entityId || '—')}</td>
        <td><code>${esc(l.ip || '—')}</code></td>
      </tr>`).join('');
  } catch (err) {
    tbody.innerHTML = '<tr><td colspan="6" class="td-empty">Activity logs accessible in Master Audit Center.</td></tr>';
  }
}

// ── SIDEBAR TOGGLE & USER PROFILE ──
function toggleAdminSidebar() {
  if (window.MusterSidebar) window.MusterSidebar.toggle();
}
window.toggleAdminSidebar = toggleAdminSidebar;

function initUserProfile() {
  const user = typeof getUser === 'function' ? getUser() : null;
  if (!user) return;
  const displayName = user.fullName || user.name || user.username || 'User';
  const isSudo = typeof isSudoAdmin === 'function' ? isSudoAdmin(user) : (['admin', 'sudo'].includes(user.role) && user.adminFlag !== 'subadmin');
  const isAdm = typeof isAdminUser === 'function' ? isAdminUser(user) : (['admin', 'sudo'].includes(user.role) || Boolean(user.isAdmin));
  const roleName = isSudo ? 'Sudo Admin' : (isAdm ? 'Admin' : (user.isTimeTableCoordinator ? 'TT Coordinator' : 'Teacher'));
  const avatarLetter = (displayName[0] || 'A').toUpperCase();

  const avEl = document.getElementById('sb-av');
  const nameEl = document.getElementById('sb-name');
  const roleEl = document.querySelector('.sb-urole');
  if (avEl) avEl.textContent = avatarLetter;
  if (nameEl) nameEl.textContent = displayName;
  if (roleEl) roleEl.textContent = roleName;

}

function exportFacilityReport() {
  if (!ALL_ROOMS || !ALL_ROOMS.length) {
    notify('No facility data available to export', 'warn');
    return;
  }
  const headers = ['Block Name', 'Block Code', 'Floor', 'Hall/Room No', 'Type/Category', 'Capacity', 'Smart Display', 'Status'];
  const rows = [headers];
  ALL_ROOMS.forEach(r => {
    const bldg = ALL_BLOCKS.find(b => String(b._id) === String(r.buildingId?._id || r.buildingId));
    rows.push([
      bldg?.name || '—',
      bldg?.code || '—',
      r.floor !== undefined ? r.floor : '—',
      r.hallNo || r.roomNo || r.name || '—',
      r.category || r.type || 'Room',
      r.capacity || '—',
      r.hasSmartBoard ? 'Yes' : 'No',
      r.status || 'Active'
    ].map(v => '"' + String(v).replace(/"/g, '""') + '"'));
  });
  const btn = (typeof event !== 'undefined' && event && event.target) ? event.target.closest('button') : document.querySelector('[onclick*="exportFacilityReport"]');
  const fileName = `Muster-Campus-Facilities-${todayIST()}.xlsx`;
  if (!window.MusterExport || typeof window.MusterExport.triggerRows !== 'function') {
    notify('Export authorization service is unavailable.', 'error');
    return;
  }
  window.MusterExport.triggerRows({
    button: btn,
    reportType: 'rooms-facility',
    format: 'xlsx',
    sourcePortal: 'rooms',
    sourcePage: window.location.pathname,
    title: 'Campus Facilities Report',
    fileName: fileName,
    headers: headers,
    rows: rows.slice(1).map(r => r.map(v => String(v).replace(/^"|"$/g, '').replace(/""/g, '"')))
  });
}
window.exportFacilityReport = exportFacilityReport;

function copyBoardCredText(text, label) {
  if (!text) {
    notify('No ' + label + ' available to copy', 'warn');
    return;
  }
  navigator.clipboard.writeText(text).then(() => {
    notify(label + ' copied to clipboard', 'success');
  }).catch(() => {
    notify('Failed to copy ' + label, 'warn');
  });
}
window.copyBoardCredText = copyBoardCredText;

function toggleBoardCredVisibility(boardId, actualKey, prefix = 'b-cred-') {
  const el = document.getElementById(`${prefix}pwd-${boardId}`);
  const eye = document.getElementById(`${prefix}eye-${boardId}`);
  if (!el) return;
  const isMasked = el.textContent.includes('•');
  if (isMasked) {
    el.textContent = actualKey || '(Set a new 6-digit code)';
    if (eye) eye.innerHTML = '<re-icon icon="eye-off" size="14"></re-icon>';
  } else {
    el.textContent = '••••••';
    if (eye) eye.innerHTML = '<re-icon icon="eye" size="14"></re-icon>';
  }
}
window.toggleBoardCredVisibility = toggleBoardCredVisibility;

// ── SMART BOARD PASSWORD MANAGEMENT ──
function openChangeBoardPasswordModal(boardId, deviceId, boardName) {
  if (!boardId) {
    notify('Board identifier not found.', 'warn');
    return;
  }
  const board = ALL_BOARDS.find(b => String(b._id) === String(boardId));
  const resolvedDeviceId = (board ? board.deviceId : deviceId) || '';
  const resolvedBoardName = (board ? board.boardName : boardName) || 'Smart Board';

  const idInp = document.getElementById('change-board-pwd-id');
  const devInp = document.getElementById('change-board-pwd-device');
  const subEl = document.getElementById('change-board-pwd-sub');
  const newInp = document.getElementById('change-board-pwd-new');
  const confInp = document.getElementById('change-board-pwd-confirm');

  if (idInp) idInp.value = boardId;
  if (devInp) devInp.value = resolvedDeviceId;
  if (subEl) subEl.textContent = `Update 6-digit sign-in code for ${resolvedBoardName} (${resolvedDeviceId})`;

  if (newInp) {
    newInp.value = '';
    newInp.type = 'password';
  }
  if (confInp) {
    confInp.value = '';
    confInp.type = 'password';
  }

  const btnNew = document.getElementById('btn-toggle-new-board-pwd');
  const btnConf = document.getElementById('btn-toggle-confirm-board-pwd');
  if (btnNew) btnNew.innerHTML = '<re-icon icon="eye" size="14"></re-icon>';
  if (btnConf) btnConf.innerHTML = '<re-icon icon="eye" size="14"></re-icon>';

  openModal('modal-change-board-pwd');
}
window.openChangeBoardPasswordModal = openChangeBoardPasswordModal;

function toggleInputVisibility(inputId, btnEl) {
  const input = document.getElementById(inputId);
  if (!input) return;
  const isPwd = input.type === 'password';
  input.type = isPwd ? 'text' : 'password';
  if (btnEl) {
    btnEl.innerHTML = `<re-icon icon="${isPwd ? 'eye-off' : 'eye'}" size="14"></re-icon>`;
  }
}
window.toggleInputVisibility = toggleInputVisibility;

function generateRandomBoardPassword() {
  const generated = String(Math.floor(100000 + Math.random() * 900000));

  const newInp = document.getElementById('change-board-pwd-new');
  const confInp = document.getElementById('change-board-pwd-confirm');
  if (newInp) {
    newInp.value = generated;
    newInp.type = 'text';
  }
  if (confInp) {
    confInp.value = generated;
    confInp.type = 'text';
  }

  const btnNew = document.getElementById('btn-toggle-new-board-pwd');
  const btnConf = document.getElementById('btn-toggle-confirm-board-pwd');
  if (btnNew) btnNew.innerHTML = '<re-icon icon="eye-off" size="14"></re-icon>';
  if (btnConf) btnConf.innerHTML = '<re-icon icon="eye-off" size="14"></re-icon>';

  notify('Generated secure password', 'info');
}
window.generateRandomBoardPassword = generateRandomBoardPassword;

async function submitChangeBoardPassword() {
  const boardId = document.getElementById('change-board-pwd-id')?.value;
  const newPassword = document.getElementById('change-board-pwd-new')?.value?.trim();
  const confirmPassword = document.getElementById('change-board-pwd-confirm')?.value?.trim();
  const btn = document.getElementById('btn-save-board-pwd');

  if (!boardId) {
    customAlert('No board selected.', 'Error');
    return;
  }
  if (!newPassword) {
    customAlert('Please enter a 6-digit login code.', 'Validation Error');
    return;
  }
  if (!/^\d{6}$/.test(newPassword)) {
    customAlert('Board login code must be exactly 6 numeric digits (0–9).', 'Validation Error');
    return;
  }
  if (newPassword !== confirmPassword) {
    customAlert('New password and confirm password do not match.', 'Validation Error');
    return;
  }

  try {
    await withBtn(btn, {
      busy: 'Updating Password…',
      done: 'Updated Password',
      doneMs: 700,
      onDone: () => closeModal('modal-change-board-pwd')
    }, async () => {
      const res = await roomsApi(`/api/timetable/boards/${boardId}/password`, {
        method: 'PATCH',
        body: JSON.stringify({ password: newPassword })
      });

      notify(res.message || 'Board password updated successfully!', 'success');

      const board = ALL_BOARDS.find(b => String(b._id) === String(boardId));
      if (board) {
        board.boardApiKey = newPassword;
      }

      if (EXPLORER_STATE.level === 3 && EXPLORER_STATE.unitId) {
        renderUnitDetail(EXPLORER_STATE.unitId);
      }

      const logsModal = document.getElementById('modal-board-logs');
      if (logsModal && logsModal.classList.contains('open')) {
        openBoardLogsModal(boardId);
      }

      const regApiKeyInp = document.getElementById('register-board-api-key');
      const regEditIdInp = document.getElementById('register-board-edit-id');
      if (regApiKeyInp && regEditIdInp && String(regEditIdInp.value) === String(boardId)) {
        regApiKeyInp.value = newPassword;
        currentRegisterBoardApiKey = newPassword;
      }
      return res;
    });
  } catch (err) {
    if (typeof dbToast === 'function') dbToast('The board password wasn’t changed', 'error', err);
    customAlert('Failed to update board password: ' + (err.message || err), 'Error');
  }
}
window.submitChangeBoardPassword = submitChangeBoardPassword;

function openBoardLogsModal(boardId) {
  const board = ALL_BOARDS.find(b => String(b._id) === String(boardId));
  const titleEl = document.getElementById('board-logs-title');
  const subEl = document.getElementById('board-logs-sub');
  const metricsEl = document.getElementById('board-logs-metrics');
  const credsEl = document.getElementById('board-logs-creds');
  const contentEl = document.getElementById('board-logs-content');

  if (titleEl) titleEl.innerHTML = `<re-icon icon="radio" size="18"></re-icon> Logs: ${board ? esc(board.boardName) : 'Smart Board'}`;
  if (subEl) subEl.textContent = `Device ID: ${board ? board.deviceId : '—'} • Current IP: ${board?.currentIp || 'Not recorded'}`;

  // Only what the server has stored about this board
  const known = v => esc(v || 'Not recorded');
  const when = v => (v ? new Date(v).toLocaleString('en-IN', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }) : '');
  if (metricsEl) {
    metricsEl.innerHTML = `
      <div class="diag-card"><div class="dc-title">Status</div><div class="dc-val">${known(board?.status)}</div></div>
      <div class="diag-card"><div class="dc-title">Connection</div><div class="dc-val">${board?.connectionStatus === 'Connected' ? 'Online' : 'Offline'}</div></div>
      <div class="diag-card"><div class="dc-title">Firmware</div><div class="dc-val">${known(board?.firmwareVersion)}</div></div>
      <div class="diag-card"><div class="dc-title">Last seen</div><div class="dc-val">${known(when(board?.lastSeenAt))}</div></div>
    `;
  }

  if (credsEl && board) {
    credsEl.innerHTML = `
      <div class="board-cred-box" style="margin-top:0;margin-bottom:12px;">
        <div class="board-cred-header">
          <div class="board-cred-title">
            <re-icon icon="key" size="14"></re-icon> Board Kiosk Sign-In Credentials
          </div>
          <div style="display:flex;align-items:center;gap:8px;">
            <span class="board-cred-badge">6-Digit Kiosk Sign-In</span>
            <button type="button" class="btn-out btn-xs" style="padding:3px 9px;font-size:11px;font-weight:700;display:inline-flex;align-items:center;gap:5px;border-radius:6px;border-color:rgba(46,125,50,0.35);color:var(--gD);background:#fff;" onclick="openChangeBoardPasswordModal('${board._id}', '${esc(board.deviceId)}', '${esc(board.boardName)}')">
              <re-icon icon="key" size="13"></re-icon> Set 6-Digit Code
            </button>
          </div>
        </div>
        <div class="board-cred-row">
          <div class="board-cred-field">
            <div class="board-cred-lbl">Board Device ID</div>
            <div class="board-cred-val-wrap">
              <span class="board-cred-val">${esc(board.deviceId)}</span>
              <button type="button" class="board-cred-btn" title="Copy Device ID" onclick="copyBoardCredText('${esc(board.deviceId)}', 'Device ID')">
                <re-icon icon="copy" size="14"></re-icon>
              </button>
            </div>
          </div>
          <div class="board-cred-field">
            <div class="board-cred-lbl">6-Digit Login Code</div>
            <div class="board-cred-val-wrap">
              <span class="board-cred-val" id="b-log-pwd-${board._id}">••••••</span>
              <div style="display:flex;gap:4px;align-items:center;">
                <button type="button" class="board-cred-btn" id="b-log-eye-${board._id}" title="Toggle Visibility" onclick="toggleBoardCredVisibility('${board._id}', '${esc(board.boardApiKey || '')}', 'b-log-')">
                  <re-icon icon="eye" size="14"></re-icon>
                </button>
                <button type="button" class="board-cred-btn" title="Copy 6-Digit Code" onclick="copyBoardCredText('${esc(board.boardApiKey || '')}', '6-Digit Code')">
                  <re-icon icon="copy" size="14"></re-icon>
                </button>
                <button type="button" class="board-cred-btn" title="Set 6-Digit Code" onclick="openChangeBoardPasswordModal('${board._id}', '${esc(board.deviceId)}', '${esc(board.boardName)}')">
                  <re-icon icon="edit" size="14"></re-icon>
                </button>
              </div>
            </div>
          </div>
        </div>
      </div>
    `;
  } else if (credsEl) {
    credsEl.innerHTML = '';
  }

  if (contentEl) {
    const seen = (Array.isArray(board?.ipHistory) ? board.ipHistory : []).filter(h => h && h.ip)
      .sort((a, b) => new Date(b.detectedAt || 0) - new Date(a.detectedAt || 0));
    const logs = seen.map(h => `[${when(h.detectedAt) || 'Not recorded'}] Connected from ${h.ip}`);
    contentEl.removeAttribute('aria-busy');
    contentEl.innerHTML = (logs.length ? logs : ['No board activity recorded yet']).map(l => `<div class="board-log-line">${esc(l)}</div>`).join('');
  }

  openModal('modal-board-logs');
}
window.openBoardLogsModal = openBoardLogsModal;

// ── REGISTER / EDIT SMART BOARD MODAL ──
let currentRegisterBoardId = null;
let currentRegisterBoardApiKey = null;
let boardDeviceIdManuallyEdited = false;

function autoGenerateDeviceId(force = false) {
  const devIdInp = document.getElementById('register-board-device-id-input');
  const nameInp = document.getElementById('register-board-name');
  const bldgSel = document.getElementById('register-board-building');
  const roomSel = document.getElementById('register-board-room');
  const autoBadge = document.getElementById('register-board-auto-badge');

  if (!devIdInp || devIdInp.readOnly) return;

  if (force) {
    boardDeviceIdManuallyEdited = false;
  }

  // If user typed custom ID and not forced, preserve it
  if (boardDeviceIdManuallyEdited && !force && devIdInp.value.trim()) {
    return;
  }

  // Resolve building & blockCode
  let buildingId = bldgSel?.value;
  let blockCode = 'MB';

  // Resolve room & hallNo
  let roomId = roomSel?.value;
  let hallNoClean = '';

  if (roomId) {
    const r = ALL_ROOMS.find(x => String(x._id) === String(roomId));
    if (r) {
      hallNoClean = (r.hallNo || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
      if (!buildingId && (r.buildingId?._id || r.buildingId)) {
        buildingId = String(r.buildingId?._id || r.buildingId);
        if (bldgSel) bldgSel.value = buildingId;
      }
    }
  }

  if (buildingId) {
    const b = ALL_BLOCKS.find(x => String(x._id) === String(buildingId));
    if (b && b.code) {
      blockCode = b.code.toUpperCase().replace(/[^A-Z0-9]/g, '');
    }
  } else {
    const activeBlockId = EXPLORER_STATE?.blockId || FILTER_BLOCK_ID;
    const b = ALL_BLOCKS.find(x => String(x._id) === String(activeBlockId)) || ALL_BLOCKS[0];
    if (b && b.code) {
      blockCode = b.code.toUpperCase().replace(/[^A-Z0-9]/g, '');
    }
  }

  // If hall number not resolved from room dropdown, infer from Board Name input
  if (!hallNoClean && nameInp && nameInp.value.trim()) {
    const rawName = nameInp.value.trim();
    const cleaned = rawName
      .replace(/\b(display|smart\s*board|smart|board|screen|room|hall|kiosk|tv)\b/gi, '')
      .trim();
    const candidate = cleaned.replace(/[^A-Za-z0-9]/g, '').toUpperCase();
    if (candidate) {
      hallNoClean = candidate;
    }
  }

  if (!hallNoClean) {
    hallNoClean = '01';
  }

  const generatedId = `TR-R${blockCode}-${hallNoClean}`;
  devIdInp.value = generatedId;

  if (autoBadge) {
    autoBadge.style.display = 'inline-flex';
  }

  if (force) {
    devIdInp.classList.remove('highlight-pulse');
    void devIdInp.offsetWidth;
    devIdInp.classList.add('highlight-pulse');
    setTimeout(() => devIdInp.classList.remove('highlight-pulse'), 1200);
    if (typeof notify === 'function') {
      notify(`Generated Device ID: ${generatedId}`, 'success');
    }
  }
}

function onRegisterBoardNameInput() {
  const nameInp = document.getElementById('register-board-name');
  const bldgSel = document.getElementById('register-board-building');
  const roomSel = document.getElementById('register-board-room');
  if (!nameInp) return;

  const rawVal = nameInp.value.trim();
  if (!rawVal) return;

  const normalizedTyped = rawVal.toLowerCase().replace(/[^a-z0-9]/g, '');

  // Attempt to match an existing room from ALL_ROOMS
  if ((!bldgSel || !bldgSel.value) || (!roomSel || !roomSel.value)) {
    const matchedRoom = ALL_ROOMS.find(r => {
      if (!r.hallNo) return false;
      const cleanHall = r.hallNo.toLowerCase().replace(/[^a-z0-9]/g, '');
      if (cleanHall === normalizedTyped) return true;
      if (cleanHall.length >= 2 && normalizedTyped.startsWith(cleanHall)) return true;
      if (r.name) {
        const cleanName = r.name.toLowerCase().replace(/[^a-z0-9]/g, '');
        if (cleanName === normalizedTyped) return true;
      }
      return false;
    });

    if (matchedRoom) {
      const bldgId = matchedRoom.buildingId?._id || matchedRoom.buildingId;
      if (bldgSel && bldgId && bldgSel.value !== String(bldgId)) {
        bldgSel.value = String(bldgId);
        onRegisterBoardBuildingChange();
      }
      if (roomSel && roomSel.value !== String(matchedRoom._id)) {
        roomSel.value = String(matchedRoom._id);
      }
    }
  }

  autoGenerateDeviceId(false);
}

function openRegisterBoardModal(boardId = null) {
  const isEdit = !!boardId;
  const modal = document.getElementById('modal-register-board');
  if (!modal) return;

  const saveBtnEl = document.getElementById('btn-save-register-board');
  if (saveBtnEl) {
    saveBtnEl.innerHTML = isEdit
      ? '<re-icon icon="save" size="14"></re-icon> Save Changes'
      : '<re-icon icon="save" size="14"></re-icon> Register Board';
  }

  document.getElementById('register-board-title').innerHTML = isEdit
    ? '<re-icon icon="edit"></re-icon> Edit Smart Board'
    : '<re-icon icon="tv"></re-icon> Register Smart Board';
  document.getElementById('register-board-sub').textContent = isEdit
    ? 'Update board details. Regenerate API key if compromised.'
    : 'Device provisioning: generates API key once. Store it securely — it won\'t be shown again.';

  document.getElementById('register-board-edit-id').value = '';
  document.getElementById('register-board-device-id').value = '';
  document.getElementById('register-board-name').value = '';
  document.getElementById('register-board-device-id-input').value = '';
  document.getElementById('register-board-firmware').value = '';
  document.getElementById('register-board-api-key').value = '';
  document.getElementById('register-board-key-section').style.display = 'none';
  document.getElementById('register-board-actions-section').style.display = 'none';
  document.getElementById('register-board-status').style.display = 'none';
  document.getElementById('register-board-test-result').style.display = 'none';

  boardDeviceIdManuallyEdited = false;
  const autoBadgeEl = document.getElementById('register-board-auto-badge');
  if (autoBadgeEl) autoBadgeEl.style.display = 'none';
  const autoBtnEl = document.getElementById('btn-auto-gen-device-id');
  if (autoBtnEl) autoBtnEl.style.display = isEdit ? 'none' : 'inline-flex';
  const magicBtnEl = document.getElementById('btn-input-magic-device-id');
  if (magicBtnEl) magicBtnEl.style.display = isEdit ? 'none' : 'inline-flex';

  // Populate building select
  const buildingSelect = document.getElementById('register-board-building');
  if (buildingSelect) {
    buildingSelect.innerHTML = '<option value="">— Select Building —</option>' +
      ALL_BLOCKS.filter(b => b.status === 'Active').map(b =>
        `<option value="${b._id}">${esc(b.name)} (${esc(b.code)})</option>`
      ).join('');
  }

  // Populate room select (will be filtered by building)
  const roomSelect = document.getElementById('register-board-room');
  if (roomSelect) {
    roomSelect.innerHTML = '<option value="">— Select Building First —</option>';
    roomSelect.disabled = true;
  }

  if (isEdit) {
    const board = ALL_BOARDS.find(b => String(b._id) === String(boardId));
    if (board) {
      currentRegisterBoardId = board._id;
      document.getElementById('register-board-edit-id').value = board._id;
      document.getElementById('register-board-device-id').value = board.deviceId;
      document.getElementById('register-board-name').value = board.boardName;
      document.getElementById('register-board-device-id-input').value = board.deviceId;
      document.getElementById('register-board-firmware').value = board.firmwareVersion || '';
      document.getElementById('register-board-device-id-input').readOnly = true;
      document.getElementById('register-board-key-section').style.display = 'block';
      document.getElementById('register-board-api-key').value = board.boardApiKey || '••••••';
      document.getElementById('register-board-actions-section').style.display = 'block';

      if (buildingSelect) buildingSelect.value = board.buildingId?._id || board.buildingId || '';
      onRegisterBoardBuildingChange();
      if (roomSelect && board.roomId) {
        roomSelect.value = board.roomId._id || board.roomId;
      }
    }
  } else {
    currentRegisterBoardId = null;
    document.getElementById('register-board-device-id-input').readOnly = false;

    // Pre-select building/room if already active in explorer
    const activeBldgId = EXPLORER_STATE?.blockId || FILTER_BLOCK_ID;
    if (activeBldgId && buildingSelect) {
      buildingSelect.value = activeBldgId;
      onRegisterBoardBuildingChange();
      if (EXPLORER_STATE?.unitId && roomSelect) {
        roomSelect.value = EXPLORER_STATE.unitId;
        onRegisterBoardRoomChange();
      }
    }
  }

  openModal('modal-register-board');
}

async function onRegisterBoardBuildingChange() {
  const buildingSelect = document.getElementById('register-board-building');
  const roomSelect = document.getElementById('register-board-room');
  if (!buildingSelect || !roomSelect) return;

  const buildingId = buildingSelect.value;
  if (!buildingId) {
    roomSelect.innerHTML = '<option value="">— Select Building First —</option>';
    roomSelect.disabled = true;
    return;
  }

  const rooms = ALL_ROOMS.filter(r =>
    String(r.buildingId?._id || r.buildingId) === String(buildingId) &&
    r.status !== 'Inactive'
  );

  roomSelect.innerHTML = '<option value="">— Select Room —</option>' +
    rooms.map(r => `<option value="${r._id}">${esc(r.hallNo)} — ${esc(r.name || r.hallNo)} (Floor ${r.floor}, ${r.capacity} seats)</option>`).join('');
  roomSelect.disabled = false;
  onRegisterBoardRoomChange();
}

function onRegisterBoardRoomChange() {
  const buildingSelect = document.getElementById('register-board-building');
  const roomSelect = document.getElementById('register-board-room');
  const devIdInp = document.getElementById('register-board-device-id-input');
  const nameInp = document.getElementById('register-board-name');
  if (!buildingSelect || !roomSelect) return;

  const buildingId = buildingSelect.value;
  const roomId = roomSelect.value;
  if (!buildingId || !roomId) {
    autoGenerateDeviceId(false);
    return;
  }

  const room = ALL_ROOMS.find(r => String(r._id) === String(roomId));
  if (room && nameInp) {
    if (!nameInp.value || nameInp.value.includes('Display') || nameInp.value.includes('Smart Board')) {
      nameInp.value = `${room.hallNo} Display`;
    }
  }

  autoGenerateDeviceId(false);
}

async function saveRegisterBoard() {
  const saveBtn = document.getElementById('btn-save-register-board') || document.getElementById('btn-save-board');
  if (saveBtn && (saveBtn.disabled || saveBtn.classList.contains('btn-loading'))) return;

  const editId = document.getElementById('register-board-edit-id').value;
  const isEdit = !!editId;
  const boardName = document.getElementById('register-board-name').value.trim();
  const deviceId = document.getElementById('register-board-device-id-input').value.trim().toUpperCase();
  const buildingId = document.getElementById('register-board-building').value;
  const roomId = document.getElementById('register-board-room').value;
  const firmwareVersion = document.getElementById('register-board-firmware').value.trim();

  if (!boardName) {
    customAlert('Please enter a Board Name.', 'Validation Error');
    return;
  }
  if (!deviceId) {
    customAlert('Please enter a Device ID (e.g. TR-RMB-LH38).', 'Validation Error');
    return;
  }
  if (!buildingId) {
    customAlert('Please select a Building.', 'Validation Error');
    return;
  }
  if (!roomId) {
    customAlert('Please select a Room.', 'Validation Error');
    return;
  }

  const payload = { boardName, deviceId, buildingId, roomId, firmwareVersion, status: 'Active' };

  try {
    await withBtn(saveBtn, {
      busy: isEdit ? 'Saving…' : 'Registering…',
      done: isEdit ? 'Saved' : 'Registered'
    }, async () => {
      let board;
      if (isEdit) {
        board = await roomsApi(`/api/timetable/boards/${editId}`, { method: 'PUT', body: JSON.stringify(payload) });
        notify('Smart Board approved and updated successfully', 'success');
        await loadInitialData();
        closeModal('modal-register-board');
      } else {
        board = await roomsApi('/api/timetable/boards', { method: 'POST', body: JSON.stringify(payload) });
        notify('Smart Board registered successfully', 'success');
        currentRegisterBoardApiKey = board.boardApiKey;
        document.getElementById('register-board-api-key').value = board.boardApiKey;
        document.getElementById('register-board-key-section').style.display = 'block';
        document.getElementById('register-board-key-warning').textContent = 'Copy now — won\'t be shown again';
        document.getElementById('register-board-actions-section').style.display = 'block';
        document.getElementById('register-board-device-id-input').readOnly = true;
        await loadInitialData();
      }
      return board;
    });
  } catch (err) {
    if (typeof dbToast === 'function') dbToast('Couldn’t save the board', 'error', err);
    customAlert('Failed to save board: ' + err.message, 'Server Error');
  }
}

function copyBoardApiKey() {
  const input = document.getElementById('register-board-api-key');
  if (!input || !input.value || input.value.includes('•')) return;
  navigator.clipboard.writeText(input.value).then(() => {
    notify('6-digit login code copied to clipboard', 'success');
  });
}

function confirmRegenerateBoardKey() {
  const btn = (typeof event !== 'undefined' && event && event.target) ? event.target.closest('button') : document.querySelector('[onclick*="confirmRegenerateBoardKey"]');
  customConfirm(
    'Generating a new 6-digit login code will invalidate the current code immediately. You will need the new code to sign back in on the board. Continue?',
    'Generate New 6-Digit Code',
    'Replace Code',
    async () => {
      await regenerateBoardApiKey(btn);
    }
  );
}

async function regenerateBoardApiKey(btnArg) {
  const editId = document.getElementById('register-board-edit-id').value;
  if (!editId) return;
  const btn = btnArg || document.querySelector('[onclick*="confirmRegenerateBoardKey"]');

  try {
    await withBtn(btn, { busy: 'Regenerating…', done: 'Regenerated' }, async () => {
      const data = await roomsApi(`/api/timetable/boards/${editId}/token/regenerate`, { method: 'POST' });
      currentRegisterBoardApiKey = data.boardApiKey;
      document.getElementById('register-board-api-key').value = data.boardApiKey;
      document.getElementById('register-board-key-warning').textContent = 'New 6-digit code generated — copy now';
      return data;
    });
  } catch (err) {
    if (typeof dbToast === 'function') dbToast('Couldn’t create a new board key', 'error', err);
  }
}

async function testBoardConnection() {
  const editId = document.getElementById('register-board-edit-id').value;
  if (!editId) return;

  const resultEl = document.getElementById('register-board-test-result');
  resultEl.style.display = 'block';
  resultEl.textContent = 'Testing connection…';
  resultEl.style.color = 'var(--info)';

  const btn = document.querySelector('[onclick*="testBoardConnection"]');
  try {
    await withBtn(btn, { busy: 'Testing…', done: 'Tested' }, async () => {
      const data = await roomsApi(`/api/timetable/boards/${editId}/command`, {
        method: 'POST',
        body: JSON.stringify({ command: 'ping' })
      });

      if (data.success) {
        resultEl.textContent = `✓ Connection test successful! Board responded in ${data.latencyMs || '?'}ms`;
        resultEl.style.color = 'var(--gD)';
      } else {
        resultEl.textContent = `✗ Test failed: ${data.reason || 'Board offline or unreachable'}`;
        resultEl.style.color = 'var(--red)';
        if (typeof dbToast === 'function') dbToast('Something went wrong while reaching the board. Give it another try.', 'error');
      }
      return data;
    });
  } catch (err) {
    resultEl.textContent = '✗ Connection test could not reach the board.';
    resultEl.style.color = 'var(--red)';
    if (typeof dbToast === 'function') dbToast('Something went wrong while reaching the board', 'error', err);
  }
}

function sendIdentifyCommand() {
  const editId = document.getElementById('register-board-edit-id').value;
  if (!editId) return;
  const btn = (typeof event !== 'undefined' && event && event.target) ? event.target.closest('button') : document.querySelector('[onclick*="sendIdentifyCommand"]');
  sendBoardCommand(editId, 'identify', btn);
}

function sendReloadCommand() {
  const editId = document.getElementById('register-board-edit-id').value;
  if (!editId) return;
  const btn = (typeof event !== 'undefined' && event && event.target) ? event.target.closest('button') : document.querySelector('[onclick*="sendReloadCommand"]');
  sendBoardCommand(editId, 'reload', btn);
}

function sendResyncCommand() {
  const editId = document.getElementById('register-board-edit-id').value;
  if (!editId) return;
  const btn = (typeof event !== 'undefined' && event && event.target) ? event.target.closest('button') : document.querySelector('[onclick*="sendResyncCommand"]');
  sendBoardCommand(editId, 'resync', btn);
}

async function sendBoardCommand(boardId, command, btn) {
  const cmdErrors = {
    identify: 'We couldn’t send the command to the board just now. Give it another try.',
    reload: 'Something went wrong while sending the command to the board. Wait a few seconds and try again.',
    resync: 'Couldn’t send the command to the board. Check your connection and try again.'
  };
  try {
    await withBtn(btn, { busy: 'Sending…', done: 'Sent' }, async () => {
      const data = await roomsApi(`/api/timetable/boards/${boardId}/command`, {
        method: 'POST',
        body: JSON.stringify({ command })
      });
      if (!data.success) throw new Error(data.reason || 'Command failed');
      return data;
    });
  } catch (err) {
    if (typeof dbToast === 'function') dbToast(cmdErrors[command] || 'Couldn’t send the command to the board. Check your connection and try again.', 'error', err);
  }
}

// ── INITIALIZE ON LOAD ──
document.addEventListener('DOMContentLoaded', () => {
  initUserProfile();
  const regDevIdInp = document.getElementById('register-board-device-id-input');
  if (regDevIdInp) {
    regDevIdInp.addEventListener('input', () => {
      const autoBadge = document.getElementById('register-board-auto-badge');
      if (!regDevIdInp.value.trim()) {
        boardDeviceIdManuallyEdited = false;
        if (autoBadge) autoBadge.style.display = 'none';
      } else {
        boardDeviceIdManuallyEdited = true;
        if (autoBadge) autoBadge.style.display = 'none';
      }
    });
  }
  const closeRemoveBtn = document.getElementById('btn-close-remove-board');
  if (closeRemoveBtn) {
    closeRemoveBtn.addEventListener('click', () => closeModal('modal-remove-board'));
  }
  const cancelRemoveBtn = document.getElementById('btn-cancel-remove-board');
  if (cancelRemoveBtn) {
    cancelRemoveBtn.addEventListener('click', () => closeModal('modal-remove-board'));
  }
  const confirmRemoveBtn = document.getElementById('btn-confirm-remove-board');
  if (confirmRemoveBtn) {
    confirmRemoveBtn.addEventListener('click', submitRemoveBoard);
  }
  const unlinkModeRadio = document.getElementById('remove-board-mode-unlink');
  if (unlinkModeRadio) {
    unlinkModeRadio.addEventListener('change', syncRemoveBoardModalState);
  }
  const deleteModeRadio = document.getElementById('remove-board-mode-delete');
  if (deleteModeRadio) {
    deleteModeRadio.addEventListener('change', syncRemoveBoardModalState);
  }
  const urlTab = window.MusterRoute.legacyParams().get('tab');
  if (window.PageRoutes) {
    window.PageRoutes.start(); // URL plan 7f: /rooms/boards
  } else if (urlTab && ['explorer', 'maintenance', 'boards', 'audit'].includes(urlTab.toLowerCase())) {
    switchMainTab(urlTab.toLowerCase());
  }
  loadAllData();
});

// Expose functions globally for HTML onclick handlers
window.openRegisterBoardModal = openRegisterBoardModal;
window.openApproveBoardModal = openApproveBoardModal;
window.approveBoardPairingOnly = approveBoardPairingOnly;
window.disconnectBoardToPairing = disconnectBoardToPairing;
window.openRemoveBoardModal = openRemoveBoardModal;
window.autoGenerateDeviceId = autoGenerateDeviceId;
window.onRegisterBoardNameInput = onRegisterBoardNameInput;
window.onRegisterBoardBuildingChange = onRegisterBoardBuildingChange;
window.onRegisterBoardRoomChange = onRegisterBoardRoomChange;
window.saveRegisterBoard = saveRegisterBoard;
window.copyBoardApiKey = copyBoardApiKey;
window.confirmRegenerateBoardKey = confirmRegenerateBoardKey;
window.testBoardConnection = testBoardConnection;
window.sendIdentifyCommand = sendIdentifyCommand;
window.sendReloadCommand = sendReloadCommand;
window.sendResyncCommand = sendResyncCommand;
window.detectBlockLocation = detectBlockLocation;
window.detectUnitLocation = detectUnitLocation;


// ═══════════════════════════════════════════════════════════
// SMART BOARD WALL, STALE ALERTS, BROADCAST, BULK & TEMP CODE
// ═══════════════════════════════════════════════════════════
let BOARDS_WALL_MODE = false;

function isBoardStaleOffline(board) {
  if (!board || board.status === 'Awaiting') return false;
  // BUG-027: Single heartbeat check shared by the offline banner and table status
  const lastRaw = board.lastSeenAt || board.lastHeartbeatAt || board.lastPingAt;
  const lastMs = lastRaw ? new Date(lastRaw).getTime() : 0;
  if (lastMs && (Date.now() - lastMs) > 5 * 60 * 1000) return true;
  if (board.isOnline || board.online || board.status === 'Online') return false;
  const lastSeen = board.lastPingAt || board.lastSeenAt || board.updatedAt;
  if (!lastSeen) return true;
  return (Date.now() - new Date(lastSeen).getTime()) > 5 * 60 * 1000;
}

function updateBoardsStaleAlertAndWall() {
  const regularBoards = (Array.isArray(ALL_BOARDS) ? ALL_BOARDS : []).filter(b => b.status !== 'Awaiting');
  const stale = regularBoards.filter(isBoardStaleOffline);
  const alertEl = document.getElementById('boards-stale-alert');
  const alertTxt = document.getElementById('boards-stale-alert-text');
  if (alertEl && alertTxt) {
    if (stale.length > 0) {
      const names = stale.slice(0, 3).map(b => b.boardName || b.deviceId).join(', ');
      alertTxt.textContent = `${stale.length} Smart Board${stale.length > 1 ? 's' : ''} offline for > 5 mins (${names}${stale.length > 3 ? '…' : ''}).`;
      alertEl.style.display = 'flex';
    } else {
      alertEl.style.display = 'none';
    }
  }

  const wallEl = document.getElementById('boards-wall-grid');
  const tblWrap = document.getElementById('boards-table-wrap');
  if (!wallEl) return;
  wallEl.style.display = BOARDS_WALL_MODE ? 'grid' : 'none';
  if (tblWrap) tblWrap.style.display = BOARDS_WALL_MODE ? 'none' : 'block';
  if (!BOARDS_WALL_MODE) return;

  if (!regularBoards.length) {
    wallEl.innerHTML = '<div style="grid-column:1/-1;text-align:center;padding:32px;color:#64748b;">No registered Smart Boards yet.</div>';
    return;
  }

  wallEl.innerHTML = regularBoards.map(b => {
    const isStale = isBoardStaleOffline(b);
    const online = !isStale && Boolean(b.isOnline || b.online || b.status === 'Online');
    const roomLabel = (b.roomId && (b.roomId.hallNo || b.roomId.name)) || b.roomName || 'Unassigned Room';
    const bldgLabel = (b.buildingId && b.buildingId.name) || b.buildingName || '';
    const lastPing = b.lastPingAt || b.lastSeenAt ? new Date(b.lastPingAt || b.lastSeenAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }) : 'Never';
    const latency = b.telemetry && b.telemetry.latencyMs ? `${b.telemetry.latencyMs}ms` : '—';
    const borderCol = online ? '#10b981' : (isStale ? '#f59e0b' : '#cbd5e1');
    const dotCol = online ? '#10b981' : (isStale ? '#f59e0b' : '#94a3b8');
    const statusText = online ? 'Online' : (isStale ? 'Stale (>5m)' : 'Offline');
    const safeId = esc(String(b._id));
    return `
      <div style="background:#fff;border:1.5px solid ${borderCol};border-radius:16px;padding:15px;box-shadow:0 4px 14px rgba(15,23,42,0.06);display:flex;flex-direction:column;gap:10px;">
        <div style="display:flex;justify-content:space-between;align-items:flex-start;gap:8px;">
          <div>
            <div style="font-size:14px;font-weight:800;color:#0f172a;">${esc(b.boardName || 'Smart Board')}</div>
            <div style="font-size:12px;color:#475569;margin-top:2px;">${esc(roomLabel)}${bldgLabel ? ' · ' + esc(bldgLabel) : ''}</div>
          </div>
          <span style="display:inline-flex;align-items:center;gap:5px;font-size:11px;font-weight:800;padding:3px 9px;border-radius:999px;background:${online ? '#d1fae5' : (isStale ? '#fef3c7' : '#f1f5f9')};color:${online ? '#065f46' : (isStale ? '#92400e' : '#475569')};">
            <span style="width:7px;height:7px;border-radius:50%;background:${dotCol};"></span>${statusText}
          </span>
        </div>
        <div style="display:flex;justify-content:space-between;font-size:11.5px;color:#64748b;background:#f8fafc;padding:7px 10px;border-radius:10px;">
          <span>ID: <code>${esc(b.deviceId || '—')}</code></span>
          <span>Ping: ${esc(lastPing)} (${esc(latency)})</span>
        </div>
        <div style="display:flex;flex-wrap:wrap;gap:6px;margin-top:2px;">
          <button class="btn-out btn-sm" style="font-size:11px;padding:4px 8px;" onclick="sendBoardCommand('${safeId}','ping')">Ping</button>
          <button class="btn-out btn-sm" style="font-size:11px;padding:4px 8px;" onclick="sendBoardCommand('${safeId}','reload')">Reload</button>
          <button class="btn-out btn-sm" style="font-size:11px;padding:4px 8px;border-color:#059669;color:#047857;" onclick="issueTempBoardLoginCode('${safeId}','${esc(b.boardName || b.deviceId)}')">10m Temp Code</button>
        </div>
      </div>
    `;
  }).join('');
}

function toggleBoardsWallView() {
  BOARDS_WALL_MODE = !BOARDS_WALL_MODE;
  const btn = document.getElementById('btn-toggle-boards-wall');
  if (btn) btn.innerHTML = BOARDS_WALL_MODE ? '<re-icon icon="list"></re-icon> Table View' : '<re-icon icon="grid"></re-icon> Live Wall';
  updateBoardsStaleAlertAndWall();
}

async function dispatchBulkBoardCommand(command) {
  try {
    const res = await roomsApi('/api/timetable/boards/bulk-command', {
      method: 'POST',
      body: JSON.stringify({ command })
    });
    if (typeof dbToast === 'function') {
      dbToast(`Bulk "${command}" dispatched to ${res.sentCount || 0} online board(s).`, 'success');
    }
  } catch (err) {
    if (typeof dbToast === 'function') dbToast('Bulk command failed: ' + err.message, 'error', err);
  }
}

async function issueTempBoardLoginCode(boardId, label) {
  try {
    const res = await roomsApi(`/api/timetable/boards/${encodeURIComponent(boardId)}/temp-code`, {
      method: 'POST',
      body: JSON.stringify({ ttlMin: 10 })
    });
    const expStr = res.expiresAt ? new Date(res.expiresAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }) : '10 mins';
    if (navigator.clipboard && res.tempCode) {
      navigator.clipboard.writeText(res.tempCode).catch(() => {});
    }
    const msg = `Temporary 6-Digit Login Code for ${label || res.deviceId}:\n\n${res.tempCode}\n\nValid for 10 minutes (until ${expStr}). Permanent code unchanged. Copied to clipboard.`;
    if (typeof customAlert === 'function') customAlert(msg, 'Temporary 10-Min Board Code');
    else if (window.MusterPopup && typeof window.MusterPopup.alert === 'function') window.MusterPopup.alert(msg, 'Temporary 10-Min Board Code');
    else if (typeof dbToast === 'function') dbToast(msg, 'info');
  } catch (err) {
    if (typeof dbToast === 'function') dbToast('Failed to generate temp code: ' + err.message, 'error', err);
  }
}

function openBoardBroadcastModal() {
  const modal = document.getElementById('modal-board-broadcast');
  if (!modal) return;
  const bSel = document.getElementById('bc-board-building');
  if (bSel && Array.isArray(ALL_BLOCKS)) {
    bSel.innerHTML = ALL_BLOCKS.map(b => `<option value="${esc(String(b._id))}">${esc(b.name || b.code || 'Building')}</option>`).join('');
  }
  const rSel = document.getElementById('bc-board-room');
  if (rSel && Array.isArray(ALL_ROOMS)) {
    rSel.innerHTML = ALL_ROOMS.map(r => `<option value="${esc(String(r._id))}">${esc(r.hallNo || r.name || 'Room')}</option>`).join('');
  }
  onBoardBroadcastScopeChange();
  openModal('modal-board-broadcast');
}

function closeBoardBroadcastModal() {
  closeModal('modal-board-broadcast');
}

function onBoardBroadcastScopeChange() {
  const scope = (document.getElementById('bc-board-scope') && document.getElementById('bc-board-scope').value) || 'all';
  const bw = document.getElementById('bc-board-building-wrap');
  const rw = document.getElementById('bc-board-room-wrap');
  if (bw) bw.hidden = scope !== 'building';
  if (rw) rw.hidden = scope !== 'room';
}

async function submitBoardBroadcast(active) {
  const scope = (document.getElementById('bc-board-scope') && document.getElementById('bc-board-scope').value) || 'all';
  const priority = (document.getElementById('bc-board-priority') && document.getElementById('bc-board-priority').value) || 'normal';
  const durationMin = Number((document.getElementById('bc-board-duration') && document.getElementById('bc-board-duration').value) || 10);
  const label = (document.getElementById('bc-board-label') && document.getElementById('bc-board-label').value.trim()) || (priority === 'urgent' ? 'URGENT ALERT' : 'Campus Notice');
  const message = (document.getElementById('bc-board-message') && document.getElementById('bc-board-message').value.trim()) || '';
  const buildingId = scope === 'building' ? (document.getElementById('bc-board-building')?.value || null) : null;
  const roomId = scope === 'room' ? (document.getElementById('bc-board-room')?.value || null) : null;

  if (active && !message) {
    if (typeof dbToast === 'function') dbToast('Please enter a broadcast message.', 'warn');
    return;
  }
  try {
    const res = await roomsApi('/api/timetable/boards/broadcast', {
      method: 'POST',
      body: JSON.stringify({
        scope,
        buildingId,
        roomId,
        label,
        message: active ? message : '',
        emergency: priority === 'urgent',
        category: priority === 'urgent' ? 'alert' : 'announcement',
        durationMin,
        active
      })
    });
    closeBoardBroadcastModal();
    if (typeof dbToast === 'function') {
      dbToast(active ? `Broadcast pushed to ${res.sentCount || 0} online board(s).` : 'Active broadcast cleared.', 'success');
    }
  } catch (err) {
    if (typeof dbToast === 'function') dbToast('Broadcast failed: ' + err.message, 'error', err);
  }
}

// Wrap renderBoardsTable to always refresh stale alerts & live wall
(function hookRenderBoardsTable() {
  if (typeof renderBoardsTable === 'function' && !renderBoardsTable._wallHooked) {
    const orig = renderBoardsTable;
    renderBoardsTable = function () {
      const out = orig.apply(this, arguments);
      try { updateBoardsStaleAlertAndWall(); } catch (_) {}
      return out;
    };
    renderBoardsTable._wallHooked = true;
  }
})();


// ─── EXAM HALL SHIFTS (/api/hall-shifts) ────────────────────────────────────
let ALL_HALL_SHIFTS = [];

function _hsEsc(v) {
  if (typeof escapeHtml === 'function') return escapeHtml(v == null ? '' : String(v));
  return String(v == null ? '' : v).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

async function loadHallShifts() {
  const tbody = document.getElementById('tbody-hall-shifts');
  if (!tbody) return;
  const statusSel = document.getElementById('hs-status-filter');
  const statusVal = statusSel ? statusSel.value : '';
  tbody.innerHTML = window.MusterSkeleton ? window.MusterSkeleton.tableRows(6, 4) : '<tr><td colspan="6" style="text-align:center;padding:22px;color:var(--tmu);">Loading exam hall shifts…</td></tr>';
  try {
    const qs = statusVal ? ('?status=' + encodeURIComponent(statusVal)) : '';
    const res = await roomsApi('/api/hall-shifts' + qs);
    ALL_HALL_SHIFTS = Array.isArray(res) ? res : (Array.isArray(res?.data) ? res.data : []);
    renderHallShiftsTable();
  } catch (err) {
    tbody.innerHTML = '<tr><td colspan="6" style="text-align:center;padding:22px;color:var(--red,#dc2626);">' + _hsEsc(err && err.message ? err.message : 'Unable to load hall shifts.') + '</td></tr>';
  }
}

function renderHallShiftsTable() {
  const tbody = document.getElementById('tbody-hall-shifts');
  if (!tbody) return;
  if (!ALL_HALL_SHIFTS.length) {
    tbody.innerHTML = '<tr><td colspan="6" style="text-align:center;padding:28px;color:var(--tmu);">No exam hall shift requests match this filter.</td></tr>';
    return;
  }
  tbody.innerHTML = ALL_HALL_SHIFTS.map(s => {
    const sid = _hsEsc(s._id || '');
    const dateStr = _hsEsc(s.date || '—');
    const examTitle = _hsEsc((s.examId && (s.examId.title || s.examId.examType)) || s.examTitle || 'Exam');
    const clsName = _hsEsc(s.className || s.classCode || 'Class');
    const curHall = _hsEsc((s.currentHallId && (s.currentHallId.hallNo || s.currentHallId.name)) || s.currentHallNo || '—');
    const st = String(s.status || 'pending').toLowerCase();
    const badgeColor = st === 'accepted' ? 'var(--gK,#15803d)' : st === 'released' ? 'var(--tmu,#64748b)' : '#b45309';
    const badgeBg = st === 'accepted' ? 'var(--gLt,#dcfce7)' : st === 'released' ? 'var(--gP,#f1f5f9)' : '#fef3c7';
    const suggestions = Array.isArray(s.suggestedHalls) ? s.suggestedHalls : [];
    const selHtml = st === 'pending' && suggestions.length
      ? '<select class="fc2" id="hs-hall-' + sid + '" style="font-size:12px;padding:4px 8px;min-width:140px;">'
        + suggestions.map(h => {
            const hid = (h.hallId && h.hallId._id) || h.hallId || '';
            const hlbl = (h.hallId && (h.hallId.hallNo || h.hallId.name)) || h.hallNo || 'Free Hall';
            const cap = (h.hallId && h.hallId.capacity) || h.capacity;
            return '<option value="' + _hsEsc(hid) + '">' + _hsEsc(hlbl) + (cap ? ' (Cap ' + _hsEsc(cap) + ')' : '') + '</option>';
          }).join('')
        + '</select>'
      : '<span style="color:var(--tmu);font-size:12px;">' + _hsEsc(s.assignedHallNo || (suggestions[0] && ((suggestions[0].hallId && suggestions[0].hallId.hallNo) || suggestions[0].hallNo)) || '—') + '</span>';

    const actionsHtml = st === 'pending'
      ? '<div style="display:flex;gap:6px;flex-wrap:wrap;">'
        + '<button type="button" class="btn-pri btn-sm" onclick="acceptHallShiftRow(\'' + sid + '\')">Accept</button>'
        + '<button type="button" class="btn-out btn-sm" onclick="releaseHallShiftRow(\'' + sid + '\')">Release</button>'
        + '</div>'
      : '<span style="color:var(--tmu);font-size:12px;">—</span>';

    return '<tr>'
      + '<td><strong>' + dateStr + '</strong></td>'
      + '<td>' + examTitle + '</td>'
      + '<td>' + clsName + '<div style="font-size:11.5px;color:var(--tmu);">Current: ' + curHall + '</div></td>'
      + '<td>' + selHtml + '</td>'
      + '<td><span style="display:inline-block;padding:3px 10px;border-radius:12px;font-size:11px;font-weight:600;text-transform:capitalize;background:' + badgeBg + ';color:' + badgeColor + ';">' + _hsEsc(st === 'pending' ? 'open' : st) + '</span></td>'
      + '<td>' + actionsHtml + '</td>'
      + '</tr>';
  }).join('');
}

async function acceptHallShiftRow(shiftId) {
  if (!shiftId) return;
  const sel = document.getElementById('hs-hall-' + shiftId);
  const chosenHallId = sel ? sel.value : null;
  try {
    await roomsApi('/api/hall-shifts/' + encodeURIComponent(shiftId) + '/accept', {
      method: 'POST',
      body: JSON.stringify(chosenHallId ? { chosenHallId } : {})
    });
    if (typeof dbToast === 'function') dbToast('Hall shift accepted.', 'success');
    await loadHallShifts();
  } catch (err) {
    if (typeof dbToast === 'function') dbToast('Accept failed: ' + (err && err.message ? err.message : 'Error'), 'error', err);
  }
}

async function releaseHallShiftRow(shiftId) {
  if (!shiftId) return;
  try {
    await roomsApi('/api/hall-shifts/' + encodeURIComponent(shiftId) + '/release', {
      method: 'POST',
      body: JSON.stringify({})
    });
    if (typeof dbToast === 'function') dbToast('Hall shift released.', 'info');
    await loadHallShifts();
  } catch (err) {
    if (typeof dbToast === 'function') dbToast('Release failed: ' + (err && err.message ? err.message : 'Error'), 'error', err);
  }
}

window.loadHallShifts = loadHallShifts;
window.acceptHallShiftRow = acceptHallShiftRow;
window.releaseHallShiftRow = releaseHallShiftRow;
