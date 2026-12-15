/**
 * EAMS TabWorkspace Core Module
 * Provides persistent in-app tab management with zero-lag DOM-retained switching,
 * per-tab state isolation (mode, scroll, undo/redo stacks), full W3C ARIA accessibility,
 * dirty-draft guard rails, database user state restoration with server revalidation,
 * and a Dual-Mode Split Screen engine with width-aware sidebar auto-hiding.
 * Invariants:
 * - Plain vanilla ES6+, zero external libraries.
 * - Steady-state hidden tabs use display: none / hidden attribute (0 paint/composite cost).
 * - Animations use transform and opacity only with prefers-reduced-motion support.
 * - Tab identity is built from sorted semantic parameters.
 */

(function () {
  'use strict';

  /**
   * Builds a canonical sorted tab identifier from viewType and parameters.
   * Example: buildTabId('overview', { deptId: 'CSE', year: 2 }) => 'overview:deptId=CSE&year=2'
   */
  function buildTabId(viewType, params = {}) {
    if (!params || typeof params !== 'object') return String(viewType);
    const keys = Object.keys(params).sort();
    if (!keys.length) return String(viewType);
    const query = keys
      .map(k => `${encodeURIComponent(k)}=${encodeURIComponent(params[k] ?? '')}`)
      .join('&');
    return `${viewType}:${query}`;
  }

  /**
   * Resolves a clean, human-friendly tab title from any tab configuration or tab ID.
   * Prevents raw internal IDs like 'section:classId=25-29%20CSE-D' from appearing in UI.
   */
  function resolveFriendlyTabTitle(config = {}) {
    if (config.id === 'main-matrix' || config.viewType === 'matrix-launcher') {
      return 'Workspaces Hub';
    }
    const rawTitle = config.title;
    // If already clean and does not look like an internal query string:
    if (rawTitle && typeof rawTitle === 'string' && !rawTitle.startsWith('section:') && !rawTitle.includes('=')) {
      return rawTitle;
    }

    // Try viewParams first
    const vp = config.viewParams || {};
    if (vp.sectionName && typeof vp.sectionName === 'string' && !vp.sectionName.includes('=')) {
      return decodeURIComponent(vp.sectionName);
    }
    if (vp.classId && typeof vp.classId === 'string' && !vp.classId.includes('=')) {
      const decoded = decodeURIComponent(vp.classId);
      if (typeof _masterData !== 'undefined' && Array.isArray(_masterData?.classes)) {
        const found = _masterData.classes.find(c => String(c._id) === String(decoded) || c.name === decoded);
        if (found) return found.name;
      }
      return decoded;
    }

    // Extract from tab id (e.g. 'section:classId=25-29%20CSE-D')
    const id = String(config.id || '');
    if (id.includes(':')) {
      const query = id.split(':').slice(1).join(':');
      try {
        const search = new URLSearchParams(query);
        const candidate = search.get('sectionName') || search.get('classId') || search.get('section') || search.get('className');
        if (candidate) {
          const decoded = decodeURIComponent(candidate);
          if (typeof _masterData !== 'undefined' && Array.isArray(_masterData?.classes)) {
            const found = _masterData.classes.find(c => String(c._id) === String(decoded) || c.name === decoded);
            if (found) return found.name;
          }
          return decoded;
        }
      } catch (_) {}
    }

    // Clean up rawTitle if needed
    if (rawTitle && typeof rawTitle === 'string') {
      try {
        let clean = decodeURIComponent(rawTitle);
        if (clean.startsWith('section:')) clean = clean.replace(/^section:/, '');
        if (clean.includes('=')) clean = clean.split('=').pop() || clean;
        if (clean.trim()) return clean.trim();
      } catch (_) {}
    }

    return 'Timetable View';
  }

  class TabWorkspace {
    constructor(options = {}) {
      this.tabstripEl = options.tabstripEl || document.querySelector('.tt-tabstrip');
      this.viewportEl = options.viewportEl || document.querySelector('.tt-viewport-container');
      this.renderTab = typeof options.renderTab === 'function' ? options.renderTab : () => {};
      this.onActivate = typeof options.onActivate === 'function' ? options.onActivate : () => {};
      this.onClose = typeof options.onClose === 'function' ? options.onClose : () => {};
      this.onDirtyChange = typeof options.onDirtyChange === 'function' ? options.onDirtyChange : () => {};
      this.confirmCloseDirty = typeof options.confirmCloseDirty === 'function' ? options.confirmCloseDirty : null;
      this.onLaunchView = typeof options.onLaunchView === 'function' ? options.onLaunchView : null;

      this.tabs = new Map(); // tabId -> TabObject
      this.activeTabId = null;
      this.activationHistory = [];
      this.tabCapSoft = 8;
      this.tabCapHard = 12;

      // Split Screen State
      this.isSplit = false;
      this.splitMode = 'vertical'; // 'vertical' (side-by-side) or 'horizontal'
      this.secondaryTabId = null;
      this.splitRatio = 0.5; // 50:50 default
      this.splitContainerEl = null;
      this._isDraggingDivider = false;

      // Drag & Move State
      this._draggedTabId = null;
      this._dragOverTabId = null;

      // Bound event listeners
      this._onKeyDown = this._handleKeyNav.bind(this);
      this._onGlobalShortcut = this._handleGlobalShortcuts.bind(this);
      this._onDividerMouseMove = this._handleDividerDrag.bind(this);
      this._onDividerMouseUp = this._stopDividerDrag.bind(this);

      this._initAccessibility();
      this._initControls();

      this._onResize = () => this._updateOverflowButtonState();
      window.addEventListener('resize', this._onResize);
    }

    _initAccessibility() {
      if (this.tabstripEl) {
        this.tabstripEl.setAttribute('role', 'tablist');
        this.tabstripEl.setAttribute('aria-orientation', 'horizontal');
        this.tabstripEl.setAttribute('aria-label', 'Open Timetable Views');
        this.tabstripEl.removeEventListener('keydown', this._onKeyDown);
        this.tabstripEl.addEventListener('keydown', this._onKeyDown);
      }
      window.removeEventListener('keydown', this._onGlobalShortcut);
      window.addEventListener('keydown', this._onGlobalShortcut);
    }

    _positionLauncherMenu(newTabBtn, launcherMenu) {
      if (!newTabBtn || !launcherMenu) return;
      const bar = document.getElementById('tt-tabstrip-bar');
      const btnRect = newTabBtn.getBoundingClientRect();
      const barRect = bar ? bar.getBoundingClientRect() : { left: 0, top: 0, width: window.innerWidth };
      const menuWidth = 290;
      let left = btnRect.left - barRect.left;
      if (left + menuWidth > barRect.width - 12) {
        left = Math.max(8, barRect.width - menuWidth - 12);
      }
      launcherMenu.style.left = `${Math.max(8, Math.round(left))}px`;
      launcherMenu.style.right = 'auto';
      launcherMenu.style.top = `${Math.round(btnRect.bottom - barRect.top + 6)}px`;
    }

    _hideTabHoverTip() {
      const tip = document.getElementById('tt-tab-hover-tip');
      if (tip) tip.remove();
    }

    _showTabHoverTip(chip, fullTitle) {
      this._hideTabHoverTip();
      if (!chip || !fullTitle) return;
      const tip = document.createElement('div');
      tip.id = 'tt-tab-hover-tip';
      tip.className = 'tt-tab-hover-tip';
      tip.textContent = fullTitle;
      document.body.appendChild(tip);
      const rect = chip.getBoundingClientRect();
      const tipRect = tip.getBoundingClientRect();
      let left = rect.left + (rect.width / 2) - (tipRect.width / 2);
      left = Math.max(8, Math.min(left, window.innerWidth - tipRect.width - 8));
      const top = Math.max(4, rect.top - tipRect.height - 8);
      tip.style.left = `${Math.round(left)}px`;
      tip.style.top = `${Math.round(top)}px`;
    }

    _closeTabContextMenu() {
      const existing = document.getElementById('tt-tab-context-menu');
      if (existing) existing.remove();
    }

    _showTabContextMenu(e, tab) {
      e.preventDefault();
      e.stopPropagation();
      this._closeTabContextMenu();
      this._hideTabHoverTip();

      const menu = document.createElement('div');
      menu.id = 'tt-tab-context-menu';
      menu.className = 'tt-tab-context-menu';
      menu.setAttribute('role', 'menu');

      const activeTab = this.activeTabId ? this.tabs.get(this.activeTabId) : null;
      const otherClosable = Array.from(this.tabs.values()).filter(t => !t.isPinned && t.id !== tab.id);

      const addItem = (label, onClick, isDanger = false) => {
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'tt-tab-ctx-item' + (isDanger ? ' danger' : '');
        btn.setAttribute('role', 'menuitem');
        btn.textContent = label;
        btn.addEventListener('click', (ev) => {
          ev.stopPropagation();
          this._closeTabContextMenu();
          onClick();
        });
        menu.appendChild(btn);
      };

      const addSep = () => {
        const sep = document.createElement('div');
        sep.className = 'tt-tab-ctx-sep';
        menu.appendChild(sep);
      };

      if (this.isSplit) {
        addItem('Exit Split View', () => this.exitSplit());
      } else if (activeTab && activeTab.id !== tab.id) {
        addItem(`Split with ${activeTab.title}`, () => this.toggleSplit(tab.id));
      } else if (this.tabs.size >= 2) {
        addItem('Split View', () => this.toggleSplit());
      }

      if (tab.id !== this.activeTabId) {
        addItem(`Switch to ${tab.title}`, () => this.activateTab(tab.id));
      }

      if (!tab.isPinned || otherClosable.length > 0) {
        addSep();
      }
      if (!tab.isPinned) {
        addItem('Close Tab', () => this.closeTab(tab.id), true);
      }
      if (otherClosable.length > 0) {
        addItem('Close Other Tabs', () => {
          otherClosable.forEach(t => this.closeTab(t.id));
        }, true);
      }

      document.body.appendChild(menu);
      const mRect = menu.getBoundingClientRect();
      const left = Math.max(8, Math.min(e.clientX, window.innerWidth - mRect.width - 8));
      const top = Math.max(8, Math.min(e.clientY, window.innerHeight - mRect.height - 8));
      menu.style.left = `${Math.round(left)}px`;
      menu.style.top = `${Math.round(top)}px`;
    }

    _initControls() {
      // New Tab Button
      const newTabBtn = document.getElementById('tt-new-tab-btn');
      const launcherMenu = document.getElementById('tt-tab-launcher');
      if (newTabBtn && launcherMenu) {
        newTabBtn.addEventListener('click', (e) => {
          e.stopPropagation();
          const isOpen = launcherMenu.style.display !== 'none';
          if (!isOpen && typeof this.onPopulateLauncher === 'function') {
            this.onPopulateLauncher(launcherMenu);
          }
          launcherMenu.style.display = isOpen ? 'none' : 'flex';
          if (!isOpen) this._positionLauncherMenu(newTabBtn, launcherMenu);
          const overflowMenu = document.getElementById('tt-overflow-menu');
          if (overflowMenu) overflowMenu.style.display = 'none';
        });

        // Launcher items click handling (delegated for dynamic class items)
        launcherMenu.addEventListener('click', (e) => {
          const item = e.target.closest('[data-launcher]');
          if (!item) return;
          e.stopPropagation();
          const launcherKey = item.dataset.launcher;
          const targetSection = item.dataset.section;
          launcherMenu.style.display = 'none';
          if (typeof this.onLaunchView === 'function') {
            this.onLaunchView(launcherKey, targetSection);
          }
        });
      }

      // Overflow Menu Button
      const overflowBtn = document.getElementById('tt-overflow-btn');
      const overflowMenu = document.getElementById('tt-overflow-menu');
      if (overflowBtn && overflowMenu) {
        overflowBtn.addEventListener('click', (e) => {
          e.stopPropagation();
          const isOpen = overflowMenu.style.display !== 'none';
          if (!isOpen) this._populateOverflowMenu();
          overflowMenu.style.display = isOpen ? 'none' : 'block';
          if (launcherMenu) launcherMenu.style.display = 'none';
        });
      }

      // Split View Button
      const splitBtn = document.getElementById('tt-split-btn');
      if (splitBtn) {
        splitBtn.addEventListener('click', () => {
          this.toggleSplit();
        });
      }

      // Floating Sidebar Toggle (Auto-hide pill)
      const floatToggle = document.getElementById('sb-float-toggle');
      if (floatToggle) {
        floatToggle.addEventListener('click', () => {
          const sb = document.querySelector('aside.sb');
          const mc = document.querySelector('main.mc');
          if (sb) {
            const isCollapsed = sb.classList.contains('sb-split-collapsed');
            if (isCollapsed) {
              sb.classList.remove('sb-split-collapsed');
              if (mc) mc.classList.remove('mc-split-expanded');
            } else {
              sb.classList.add('sb-split-collapsed');
              if (mc) mc.classList.add('mc-split-expanded');
            }
          }
        });
      }

      // Close menus on outside click
      document.addEventListener('click', (e) => {
        if (!e.target.closest('#tt-tab-launcher') && !e.target.closest('#tt-new-tab-btn')) {
          if (launcherMenu) launcherMenu.style.display = 'none';
        }
        if (!e.target.closest('#tt-overflow-menu') && !e.target.closest('#tt-overflow-btn')) {
          if (overflowMenu) overflowMenu.style.display = 'none';
        }
        if (!e.target.closest('#tt-tab-context-menu')) {
          this._closeTabContextMenu();
        }
      });

      // Tabstrip Drag-over & Drop (for dropping onto empty tabstrip space)
      if (this.tabstripEl) {
        this.tabstripEl.addEventListener('dragover', (e) => {
          if (!this._draggedTabId) return;
          e.preventDefault();
          e.dataTransfer.dropEffect = 'move';
        });

        this.tabstripEl.addEventListener('drop', (e) => {
          if (!this._draggedTabId) return;
          if (e.target === this.tabstripEl || e.target.id === 'tt-tabstrip-scroll-wrap') {
            e.preventDefault();
            const fromTab = this.tabs.get(this._draggedTabId);
            if (fromTab && fromTab.chipEl) {
              this.tabstripEl.appendChild(fromTab.chipEl);
              const entries = Array.from(this.tabs.entries());
              const fromIdx = entries.findIndex(([k]) => k === this._draggedTabId);
              if (fromIdx !== -1) {
                const [moved] = entries.splice(fromIdx, 1);
                entries.push(moved);
                this.tabs = new Map(entries);
                this._saveSession();
              }
            }
          }
        });
      }
    }

    /**
     * Opens a new tab or activates an existing tab if already open.
     */
    openTab(config = {}) {
      const viewType = config.viewType || 'section';
      let viewParams = config.viewParams ? { ...config.viewParams } : {};
      const id = config.id || buildTabId(viewType, viewParams);

      // If viewParams is missing classId or sectionName but id contains query string, recover them:
      if ((!viewParams.classId && !viewParams.sectionName) && String(id).includes(':')) {
        try {
          const search = new URLSearchParams(String(id).split(':').slice(1).join(':'));
          const cId = search.get('classId') || search.get('sectionName') || search.get('section');
          if (cId) {
            viewParams.classId = decodeURIComponent(cId);
            viewParams.sectionName = decodeURIComponent(cId);
          }
        } catch (_) {}
      }

      const title = resolveFriendlyTabTitle({ ...config, id, viewType, viewParams });
      const rawIcon = config.icon || 'calendar';
      const icon = rawIcon.includes('<') ? rawIcon : `<re-icon icon="${rawIcon}"></re-icon>`;
      const isPinned = Boolean(config.isPinned);
      const mode = config.mode || 'production';
      const activate = config.activate !== false;

      // Invariant: Tabs are exclusively for class timetable views or the main matrix launcher
      const isMatrixAllowed = (id === 'main-matrix' || viewType === 'matrix-launcher' || viewType === 'section' || String(id).startsWith('section:'));
      if (!isMatrixAllowed) {
        if (typeof window.switchTab === 'function') {
          window.switchTab(viewType);
        }
        return null;
      }

      // Deduplication: activate existing tab
      if (this.tabs.has(id)) {
        const existing = this.tabs.get(id);
        const resolvedTitle = resolveFriendlyTabTitle({ ...config, title: config.title || existing.title, id, viewType, viewParams });
        if (resolvedTitle && resolvedTitle !== existing.title) {
          existing.title = resolvedTitle;
          this._updateChipTitle(existing);
        }
        if (activate) this.activateTab(id);
        return existing;
      }

      // Tab Hard Cap Guard (Limit = 12) with Quick Action
      if (this.tabs.size >= this.tabCapHard) {
        const canAutoClose = Array.from(this.tabs.values()).some(t => !t.isPinned && !t.isDirty && t.id !== this.activeTabId);
        if (canAutoClose && typeof (window.showConfirm || showConfirm) === 'function') {
          const confFn = window.showConfirm || showConfirm;
          confFn('Tab limit reached (12 open tabs). Close oldest unused tab to make room?', 'Tab Limit Reached').then(confirmed => {
            if (confirmed) {
              this.closeOldestUnpinnedTab();
              this.openTab(config);
            }
          });
          return null;
        } else {
          if (typeof showToast === 'function') {
            showToast(`Tab limit reached (12 open tabs). Please close an unused tab.`, 'warn');
          } else if (typeof (window.showPopup || showPopup) === 'function') {
            (window.showPopup || showPopup)('Tab limit reached (12 open tabs). Please close an unused tab.', 'Tab Limit Reached', 'warn');
          }
          return null;
        }
      }

      // Tab Soft Warning (Limit = 8)
      if (this.tabs.size === this.tabCapSoft) {
        if (typeof showToast === 'function') {
          showToast(`8 tabs open in workspace. Consider closing unused tabs for optimal performance.`, 'info');
        }
      }

      // Create Tab State Object
      const tab = {
        id,
        title,
        icon,
        viewType,
        viewParams,
        isPinned,
        isDirty: false,
        mode, // in-tab state: 'development' | 'production'
        renderedEnv: config.renderedEnv || null,
        scrollPos: { top: 0, left: 0 },
        undoStack: [],
        redoStack: [],
        chipEl: null,
        paneEl: null,
        createdAt: Date.now()
      };

      this.tabs.set(id, tab);

      // Mount Chip & Pane DOM Nodes
      this._mountTabChip(tab);
      this._mountTabPane(tab);

      // Invoke page renderer only when the tab is activated (avoid background restore clobbering full-page views)
      if (activate) {
        try {
          this.renderTab(tab, tab.paneEl);
        } catch (err) {
          console.error(`[TabWorkspace] Error rendering tab "${id}":`, err);
        }
      }

      // Update tabstrip overflow button state
      this._updateOverflowButtonState();

      // Activate if requested
      if (activate) {
        this.activateTab(id);
      } else {
        tab.paneEl.hidden = true;
        tab.paneEl.style.display = 'none';
        tab.chipEl.setAttribute('aria-selected', 'false');
        tab.chipEl.setAttribute('tabindex', '-1');
      }

      this._saveSession();
      return tab;
    }

    _mountTabChip(tab) {
      if (!this.tabstripEl) return;

      const isHubTab = tab.id === 'main-matrix';
      const isLockedTab = isHubTab || Boolean(tab.isPinned);

      const chip = document.createElement('div');
      chip.className = 'tt-tab-chip'
        + (tab.isPinned ? ' tt-tab-pinned' : '')
        + (isHubTab ? ' tt-tab-hub' : '');
      chip.id = `tab-${tab.id.replace(/[^a-zA-Z0-9-_]/g, '_')}`;
      chip.dataset.tabId = tab.id;
      chip.setAttribute('role', 'tab');
      chip.setAttribute('aria-controls', `pane-${tab.id.replace(/[^a-zA-Z0-9-_]/g, '_')}`);
      chip.setAttribute('aria-selected', 'false');
      chip.setAttribute('tabindex', '-1');
      chip.setAttribute('draggable', isLockedTab ? 'false' : 'true');

      chip.innerHTML = `
        <span class="tt-tab-icon" aria-hidden="true">${tab.icon}</span>
        <span class="tt-tab-title">${this._escapeHtml(tab.title)}</span>
        <span class="tt-tab-dirty-dot" title="Unsaved draft changes" aria-hidden="true" style="display:${tab.isDirty ? 'inline-block' : 'none'};">●</span>
        ${tab.isPinned ? '' : `<button type="button" class="tt-tab-close" aria-label="Close tab ${this._escapeHtml(tab.title)}" tabindex="-1">×</button>`}
      `;

      // Click to activate
      chip.addEventListener('click', (e) => {
        if (e.target.closest('.tt-tab-close')) return;
        this._hideTabHoverTip();
        this.activateTab(tab.id);
      });

      // Right-click Chrome-style context menu (Split with active tab, Close, etc.)
      chip.addEventListener('contextmenu', (e) => {
        this._showTabContextMenu(e, tab);
      });

      // Hover full tab name tooltip
      chip.addEventListener('mouseenter', () => {
        this._showTabHoverTip(chip, tab.title);
      });
      chip.addEventListener('mouseleave', () => {
        this._hideTabHoverTip();
      });

      // Close button
      const closeBtn = chip.querySelector('.tt-tab-close');
      if (closeBtn) {
        closeBtn.addEventListener('click', (e) => {
          e.stopPropagation();
          this._hideTabHoverTip();
          this.closeTab(tab.id);
        });
      }

      // Drag & Move Event Listeners (disabled for Workspaces Hub / pinned tabs)
      chip.addEventListener('dragstart', (e) => {
        if (isLockedTab || e.target.closest('.tt-tab-close')) {
          e.preventDefault();
          return false;
        }
        this._hideTabHoverTip();
        this._draggedTabId = tab.id;
        e.dataTransfer.setData('text/plain', tab.id);
        e.dataTransfer.effectAllowed = 'move';
        setTimeout(() => {
          chip.classList.add('tt-tab-dragging');
        }, 0);
      });

      chip.addEventListener('dragenter', (e) => {
        if (!this._draggedTabId || this._draggedTabId === tab.id) return;
        e.preventDefault();
      });

      chip.addEventListener('dragover', (e) => {
        if (!this._draggedTabId || this._draggedTabId === tab.id) return;
        e.preventDefault();
        e.dataTransfer.dropEffect = 'move';

        const rect = chip.getBoundingClientRect();
        const isAfter = isHubTab ? true : ((e.clientX - rect.left) > (rect.width / 2));

        chip.classList.toggle('tt-tab-drop-before', !isAfter);
        chip.classList.toggle('tt-tab-drop-after', isAfter);
      });

      chip.addEventListener('dragleave', (e) => {
        if (!chip.contains(e.relatedTarget)) {
          chip.classList.remove('tt-tab-drop-before', 'tt-tab-drop-after');
        }
      });

      chip.addEventListener('drop', (e) => {
        e.preventDefault();
        chip.classList.remove('tt-tab-drop-before', 'tt-tab-drop-after');
        const draggedId = this._draggedTabId || e.dataTransfer.getData('text/plain');
        if (draggedId && draggedId !== tab.id) {
          const rect = chip.getBoundingClientRect();
          const isAfter = isHubTab ? true : ((e.clientX - rect.left) > (rect.width / 2));
          this.moveTab(draggedId, tab.id, isAfter ? 'after' : 'before');
        }
      });

      chip.addEventListener('dragend', () => {
        chip.classList.remove('tt-tab-dragging');
        this._cleanupTabDragIndicators();
        this._draggedTabId = null;
      });

      tab.chipEl = chip;
      this.tabstripEl.appendChild(chip);
    }

    /**
     * Reorders a tab before or after target tab in the tabstrip and internal Map.
     */
    moveTab(fromTabId, toTabId, position = 'before') {
      if (!fromTabId || !toTabId || fromTabId === toTabId) return;
      if (fromTabId === 'main-matrix') return;
      if (toTabId === 'main-matrix' && position === 'before') position = 'after';
      const fromTab = this.tabs.get(fromTabId);
      const toTab = this.tabs.get(toTabId);
      if (!fromTab || !toTab || fromTab.isPinned) return;

      // Reorder DOM chips in tabstrip
      if (fromTab.chipEl && toTab.chipEl && this.tabstripEl) {
        if (position === 'before') {
          this.tabstripEl.insertBefore(fromTab.chipEl, toTab.chipEl);
        } else {
          this.tabstripEl.insertBefore(fromTab.chipEl, toTab.chipEl.nextSibling);
        }
      }

      // Reorder internal Map
      const entries = Array.from(this.tabs.entries());
      const fromIdx = entries.findIndex(([k]) => k === fromTabId);
      if (fromIdx === -1) return;
      const [movedEntry] = entries.splice(fromIdx, 1);

      let toIdx = entries.findIndex(([k]) => k === toTabId);
      if (toIdx === -1) return;
      if (position === 'after') {
        toIdx += 1;
      }
      entries.splice(toIdx, 0, movedEntry);
      this.tabs = new Map(entries);

      // Persist new tab order
      this._saveSession();
    }

    _cleanupTabDragIndicators() {
      if (this.tabstripEl) {
        this.tabstripEl.querySelectorAll('.tt-tab-chip').forEach(el => {
          el.classList.remove('tt-tab-dragging', 'tt-tab-drop-before', 'tt-tab-drop-after');
        });
      }
      const secondaryPane = document.getElementById('tt-split-secondary-pane');
      if (secondaryPane) secondaryPane.classList.remove('tt-split-drop-target');
    }

    _mountTabPane(tab) {
      if (!this.viewportEl) return;

      const pane = document.createElement('div');
      pane.className = 'tt-tab-pane';
      pane.id = `pane-${tab.id.replace(/[^a-zA-Z0-9-_]/g, '_')}`;
      pane.dataset.tabId = tab.id;
      pane.setAttribute('role', 'tabpanel');
      pane.setAttribute('aria-labelledby', tab.chipEl ? tab.chipEl.id : '');
      pane.setAttribute('tabindex', '0');
      pane.hidden = true;
      pane.style.display = 'none';

      tab.paneEl = pane;

      // If in split mode, append to the primary pane
      const primaryContainer = document.getElementById('tt-split-primary-body');
      if (this.isSplit && primaryContainer) {
        primaryContainer.appendChild(pane);
      } else {
        this.viewportEl.appendChild(pane);
      }
    }

    _updateChipTitle(tab) {
      if (!tab.chipEl) return;
      tab.chipEl.title = tab.title;
      const titleEl = tab.chipEl.querySelector('.tt-tab-title');
      if (titleEl) titleEl.textContent = tab.title;
    }

    _updateOverflowButtonState() {
      const overflowBtn = document.getElementById('tt-overflow-btn');
      const badge = document.getElementById('tt-overflow-badge');
      const wrap = document.getElementById('tt-tabstrip-scroll-wrap');
      if (overflowBtn) {
        const count = this.tabs.size;
        const isOverflowing = wrap ? (wrap.scrollWidth > wrap.clientWidth + 8) : count > 5;
        overflowBtn.style.display = isOverflowing ? 'inline-flex' : 'none';
        if (badge) badge.textContent = count;
      }
    }

    _populateOverflowMenu() {
      const overflowMenu = document.getElementById('tt-overflow-menu');
      if (!overflowMenu) return;
      overflowMenu.innerHTML = '';

      this.tabs.forEach((tab) => {
        const item = document.createElement('button');
        item.type = 'button';
        item.className = 'tt-overflow-item' + (tab.id === this.activeTabId ? ' active' : '');
        item.innerHTML = `
          <span style="display:flex;align-items:center;gap:8px;">
            <span>${tab.icon}</span>
            <span>${this._escapeHtml(tab.title)}</span>
            ${tab.isDirty ? '<span style="color:#d97706;font-size:9px;">●</span>' : ''}
          </span>
          ${tab.isPinned ? '<span style="font-size:11px;opacity:0.6;"><re-icon icon="pin"></re-icon></span>' : ''}
        `;
        item.addEventListener('click', () => {
          this.activateTab(tab.id);
          overflowMenu.style.display = 'none';
        });
        overflowMenu.appendChild(item);
      });
    }

    /**
     * Activates a tab in 0ms (steady-state display toggling).
     */
    activateTab(tabId) {
      const tab = this.tabs.get(tabId);
      if (!tab) return false;

      // If activating the current active tab and not in split mode, return early
      if (this.activeTabId === tabId && tab.chipEl?.classList.contains('active') && !this.isSplit) {
        return true;
      }

      // Deactivate current primary tab
      if (this.activeTabId && this.tabs.has(this.activeTabId) && this.activeTabId !== tabId) {
        const prevTab = this.tabs.get(this.activeTabId);
        if (prevTab.paneEl && prevTab.id !== this.secondaryTabId) {
          prevTab.scrollPos.top = prevTab.paneEl.scrollTop || 0;
          prevTab.scrollPos.left = prevTab.paneEl.scrollLeft || 0;
          prevTab.paneEl.classList.remove('active', 'pane-animating');
          prevTab.paneEl.hidden = true;
          prevTab.paneEl.style.display = 'none';
        }
        if (prevTab.chipEl) {
          prevTab.chipEl.classList.remove('active');
          prevTab.chipEl.setAttribute('aria-selected', 'false');
          prevTab.chipEl.setAttribute('tabindex', '-1');
        }
      }

      // Activate target tab
      this.activeTabId = tabId;
      this.activationHistory.push(tabId);
      if (this.activationHistory.length > 30) this.activationHistory.shift();

      if (tab.chipEl) {
        tab.chipEl.classList.add('active');
        tab.chipEl.setAttribute('aria-selected', 'true');
        tab.chipEl.setAttribute('tabindex', '0');
        this._ensureChipVisible(tab.chipEl);
      }

      if (tab.paneEl) {
        tab.paneEl.hidden = false;
        tab.paneEl.style.display = 'block';
        tab.paneEl.classList.add('active');

        // Micro-transition if motion permitted
        const prefersReduced = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
        if (!prefersReduced) {
          tab.paneEl.classList.add('pane-animating');
          setTimeout(() => {
            tab.paneEl?.classList.remove('pane-animating');
          }, 140);
        }

        // Restore scroll position
        requestAnimationFrame(() => {
          if (tab.paneEl) {
            tab.paneEl.scrollTop = tab.scrollPos.top;
            tab.paneEl.scrollLeft = tab.scrollPos.left;
          }
        });
      }

      try {
        this.onActivate(tab);
      } catch (err) {
        console.error(`[TabWorkspace] onActivate callback error for tab "${tabId}":`, err);
      }

      this._saveSession();
      return true;
    }

    _ensureChipVisible(chipEl) {
      if (!chipEl) return;
      const scroller = chipEl.closest('#tt-tabstrip-scroll-wrap') || chipEl.parentElement;
      if (scroller && scroller.scrollWidth > scroller.clientWidth) {
        const left = chipEl.offsetLeft;
        const right = left + chipEl.offsetWidth;
        if (left < scroller.scrollLeft) {
          scroller.scrollLeft = Math.max(0, left - 8);
        } else if (right > scroller.scrollLeft + scroller.clientWidth) {
          scroller.scrollLeft = right - scroller.clientWidth + 8;
        }
        return;
      }
      if (!scroller) {
        chipEl.scrollIntoView({ behavior: 'auto', block: 'nearest', inline: 'nearest' });
      }
    }

    /**
     * Closes a tab with dirty protection and neighbor activation.
     */
    async closeTab(tabId, force = false) {
      const tab = this.tabs.get(tabId);
      if (!tab) return false;
      if (tab.isPinned) {
        if (typeof showToast === 'function') showToast('Pinned tabs cannot be closed.', 'info');
        return false;
      }

      // Dirty check
      if (tab.isDirty && !force) {
        if (typeof this.confirmCloseDirty === 'function') {
          const userConfirmed = await this.confirmCloseDirty(tab);
          if (!userConfirmed) return false;
        } else {
          const confFn = window.showConfirm || window.customConfirm || showConfirm;
          const confirmed = typeof confFn === 'function'
            ? await confFn(`Tab "${tab.title}" has unsaved draft changes. Discard changes and close?`, 'Discard Draft Changes', null, null, { danger: true, confirmText: 'Discard & Close' })
            : true;
          if (!confirmed) return false;
        }
      }

      // If closing a split secondary tab, exit split view
      if (this.isSplit && this.secondaryTabId === tabId) {
        this.exitSplit();
      }

      // Determine neighbor to activate if active tab is being closed
      const isClosingActive = this.activeTabId === tabId;
      let nextTabId = null;

      if (isClosingActive) {
        const tabKeys = Array.from(this.tabs.keys());
        const currentIndex = tabKeys.indexOf(tabId);
        if (currentIndex > 0) {
          nextTabId = tabKeys[currentIndex - 1]; // Left neighbor
        } else if (currentIndex < tabKeys.length - 1) {
          nextTabId = tabKeys[currentIndex + 1]; // Right neighbor
        } else {
          for (let i = this.activationHistory.length - 1; i >= 0; i--) {
            const histId = this.activationHistory[i];
            if (histId !== tabId && this.tabs.has(histId)) {
              nextTabId = histId;
              break;
            }
          }
        }
      }

      // Teardown DOM
      if (tab.chipEl) {
        tab.chipEl.remove();
        tab.chipEl = null;
      }
      if (tab.paneEl) {
        tab.paneEl.remove();
        tab.paneEl = null;
      }

      this.tabs.delete(tabId);
      this.activationHistory = this.activationHistory.filter(id => id !== tabId);

      this._updateOverflowButtonState();

      try {
        this.onClose(tab);
      } catch (err) {
        console.error(`[TabWorkspace] onClose callback error:`, err);
      }

      if (isClosingActive && nextTabId && this.tabs.has(nextTabId)) {
        this.activateTab(nextTabId);
      } else if (isClosingActive) {
        this.activeTabId = null;
      }

      this._saveSession();
      return true;
    }

    /**
     * Marks a tab as dirty (unsaved draft modifications).
     */
    markDirty(tabId, isDirty = true) {
      const tab = this.tabs.get(tabId);
      if (!tab) return;
      tab.isDirty = Boolean(isDirty);

      if (tab.chipEl) {
        const dot = tab.chipEl.querySelector('.tt-tab-dirty-dot');
        if (dot) dot.style.display = tab.isDirty ? 'inline-block' : 'none';
      }

      try {
        this.onDirtyChange(tab, tab.isDirty);
      } catch (err) {
        console.error(`[TabWorkspace] onDirtyChange callback error:`, err);
      }
    }

    setTabMode(tabId, mode) {
      const tab = this.tabs.get(tabId);
      if (!tab) return;
      tab.mode = mode === 'development' ? 'development' : 'production';
      this._saveSession();
    }

    getActiveTab() {
      return this.activeTabId ? this.tabs.get(this.activeTabId) || null : null;
    }

    getTab(tabId) {
      return this.tabs.get(tabId) || null;
    }

    getAllTabs() {
      return Array.from(this.tabs.values());
    }

    closeOldestUnpinnedTab() {
      for (const [id, tab] of this.tabs.entries()) {
        if (!tab.isPinned && !tab.isDirty && id !== this.activeTabId) {
          this.closeTab(id, true);
          return true;
        }
      }
      return false;
    }

    refreshTab(tabId = null) {
      const id = tabId || this.activeTabId;
      if (!id) return;
      const tab = this.tabs.get(id);
      if (!tab || !tab.paneEl) return;
      try {
        this.renderTab(tab, tab.paneEl);
      } catch (err) {
        console.error(`[TabWorkspace] Error refreshing tab "${id}":`, err);
      }
    }

    init() {
      if (!this.tabstripEl) this.tabstripEl = document.querySelector('.tt-tabstrip');
      if (!this.viewportEl) this.viewportEl = document.querySelector('.tt-viewport-container');
      this._initAccessibility();
      this._initControls();
    }

    // =========================================================================
    // DUAL-MODE SPLIT SCREEN & SIDEBAR AUTO-HIDE
    // =========================================================================

    /**
     * Toggles Split View mode.
     */
    toggleSplit(targetSecondaryId = null) {
      if (this.isSplit) {
        this.exitSplit();
        return;
      }

      if (this.tabs.size < 2) {
        // Automatically open a companion class section tab if only 1 tab open
        const openSectionNames = new Set(
          Array.from(this.tabs.values())
            .filter(t => t.viewType === 'section')
            .map(t => t.viewParams?.sectionName || t.viewParams?.classId || t.title)
        );
        const candidate = (window.SECTIONS || []).find(s => !openSectionNames.has(s)) || 'Section B';
        const comp = this.openTab({
          id: buildTabId('section', { classId: candidate }),
          title: candidate,
          icon: '<re-icon icon="calendar"></re-icon>',
          viewType: 'section',
          viewParams: { classId: candidate, sectionName: candidate },
          mode: this.getActiveTab()?.mode || 'production',
          activate: false
        });
        targetSecondaryId = comp ? comp.id : null;
      }

      if (!targetSecondaryId) {
        // Pick the most recent alternate tab
        for (let i = this.activationHistory.length - 1; i >= 0; i--) {
          const id = this.activationHistory[i];
          if (id !== this.activeTabId && this.tabs.has(id)) {
            targetSecondaryId = id;
            break;
          }
        }
        if (!targetSecondaryId) {
          const keys = Array.from(this.tabs.keys());
          targetSecondaryId = keys.find(k => k !== this.activeTabId);
        }
      }

      if (!targetSecondaryId || !this.tabs.has(targetSecondaryId)) {
        if (typeof showToast === 'function') showToast('Please open at least two views to split screen.', 'info');
        return;
      }

      this.isSplit = true;
      this.secondaryTabId = targetSecondaryId;

      const splitBtn = document.getElementById('tt-split-btn');
      if (splitBtn) splitBtn.classList.add('active');

      // Auto-collapse sidebar if screen width < 1600px
      this._applySidebarAutoCollapse();

      // Render split viewport container
      this._mountSplitViewport();

      // Setup cross-pane hover linking
      this._initCrossPaneHoverLinking();

      if (typeof showToast === 'function') {
        showToast('Dual-pane split view active. Drag divider to resize.', 'success');
      }
    }

    exitSplit() {
      if (!this.isSplit) return;
      this.isSplit = false;

      const splitBtn = document.getElementById('tt-split-btn');
      if (splitBtn) splitBtn.classList.remove('active');

      // Restore sidebar
      this._restoreSidebar();

      // Unmount split container & move panes back to main viewport
      const splitEl = document.getElementById('tt-split-viewport');
      if (splitEl) {
        this.tabs.forEach((tab) => {
          if (tab.paneEl && tab.paneEl.parentElement !== this.viewportEl) {
            this.viewportEl.appendChild(tab.paneEl);
          }
        });
        splitEl.remove();
        this.splitContainerEl = null;
      }

      // Ensure active tab is visible and secondary tab returns to steady-state hidden
      if (this.secondaryTabId && this.secondaryTabId !== this.activeTabId) {
        const sec = this.tabs.get(this.secondaryTabId);
        if (sec && sec.paneEl) {
          sec.paneEl.hidden = true;
          sec.paneEl.style.display = 'none';
          sec.paneEl.classList.remove('active');
        }
      }
      this.secondaryTabId = null;

      if (this.activeTabId) {
        const active = this.tabs.get(this.activeTabId);
        if (active && active.paneEl) {
          active.paneEl.hidden = false;
          active.paneEl.style.display = 'block';
          active.paneEl.classList.add('active');
        }
      }

      if (typeof showToast === 'function') {
        showToast('Split view closed.', 'info');
      }
    }

    _applySidebarAutoCollapse() {
      if (window.innerWidth < 1600) {
        const sb = document.querySelector('aside.sb');
        const mc = document.querySelector('main.mc');
        const floatToggle = document.getElementById('sb-float-toggle');

        if (sb && !sb.classList.contains('sb-split-collapsed')) {
          sb.classList.add('sb-split-collapsed');
          if (floatToggle) floatToggle.style.display = 'inline-flex';

          // Snap margin on transitionend
          const onTransitionEnd = (e) => {
            if (e.propertyName === 'transform') {
              if (mc) mc.classList.add('mc-split-expanded');
              sb.removeEventListener('transitionend', onTransitionEnd);
            }
          };
          sb.addEventListener('transitionend', onTransitionEnd);
        }
      }
    }

    _restoreSidebar() {
      const sb = document.querySelector('aside.sb');
      const mc = document.querySelector('main.mc');
      const floatToggle = document.getElementById('sb-float-toggle');

      if (sb) {
        sb.classList.remove('sb-split-collapsed');
        if (mc) mc.classList.remove('mc-split-expanded');
        if (floatToggle) floatToggle.style.display = 'none';
      }
    }

    _mountSplitViewport() {
      const primaryTab = this.tabs.get(this.activeTabId);
      const secondaryTab = this.tabs.get(this.secondaryTabId);
      if (!primaryTab || !secondaryTab || !this.viewportEl) return;

      let splitEl = document.getElementById('tt-split-viewport');
      if (!splitEl) {
        splitEl = document.createElement('div');
        splitEl.id = 'tt-split-viewport';
        splitEl.className = `tt-split-viewport mode-${this.splitMode}`;
        this.viewportEl.appendChild(splitEl);
      }
      this.splitContainerEl = splitEl;

      const isVertical = this.splitMode === 'vertical';
      const primaryBasis = `${Math.round(this.splitRatio * 100)}%`;

      splitEl.innerHTML = `
        <div class="tt-split-pane-primary" id="tt-split-primary-pane" style="${isVertical ? `width:${primaryBasis};` : `height:${primaryBasis};`}">
          <div id="tt-split-primary-body" style="height:100%;"></div>
        </div>
        <div class="tt-split-divider" id="tt-split-divider" title="Drag to resize · Double-click for 50:50"></div>
        <div class="tt-split-pane-secondary" id="tt-split-secondary-pane">
          <div class="tt-split-header">
            <div style="display:flex;align-items:center;gap:8px;">
              <span>${secondaryTab.icon}</span>
              <span>${this._escapeHtml(secondaryTab.title)}</span>
              <span style="font-size:10px;font-weight:700;color:var(--tmu,#5a7a5a);background:var(--gLt,#e8f5e9);padding:2px 6px;border-radius:4px;">SPLIT</span>
            </div>
            <div class="tt-split-controls">
              <button type="button" class="tt-split-ctrl-btn" id="btn-toggle-split-orient" title="Toggle Side-by-Side / Top-Bottom">
                ${isVertical ? '⬒ Top/Bottom' : '⧉ Side-by-Side'}
              </button>
              <button type="button" class="tt-split-ctrl-btn" id="btn-swap-split" title="Swap Left and Right Panes">⇄ Swap</button>
              <button type="button" class="tt-split-ctrl-btn" id="btn-close-split" title="Exit Split View"><re-icon icon="x"></re-icon> Close</button>
            </div>
          </div>
          <div id="tt-split-secondary-body" style="height:calc(100% - 35px);overflow:auto;"></div>
        </div>
      `;

      // Move primary pane
      const primBody = document.getElementById('tt-split-primary-body');
      if (primBody && primaryTab.paneEl) {
        primBody.appendChild(primaryTab.paneEl);
        primaryTab.paneEl.hidden = false;
        primaryTab.paneEl.style.display = 'block';
        primaryTab.paneEl.classList.add('active');
      }

      // Move secondary pane
      const secBody = document.getElementById('tt-split-secondary-body');
      if (secBody && secondaryTab.paneEl) {
        secBody.appendChild(secondaryTab.paneEl);
        secondaryTab.paneEl.hidden = false;
        secondaryTab.paneEl.style.display = 'block';
        secondaryTab.paneEl.classList.add('active');
      }

      // Controls bindings
      document.getElementById('btn-close-split')?.addEventListener('click', () => this.exitSplit());
      document.getElementById('btn-swap-split')?.addEventListener('click', () => this._swapSplitPanes());
      document.getElementById('btn-toggle-split-orient')?.addEventListener('click', () => {
        this.setSplitOrientation(this.splitMode === 'vertical' ? 'horizontal' : 'vertical');
      });

      // Divider Drag Resizing
      const divider = document.getElementById('tt-split-divider');
      if (divider) {
        divider.addEventListener('mousedown', (e) => {
          e.preventDefault();
          this._isDraggingDivider = true;
          divider.classList.add('dragging');
          document.body.style.cursor = this.splitMode === 'vertical' ? 'col-resize' : 'row-resize';
          document.body.style.userSelect = 'none';
          window.addEventListener('mousemove', this._onDividerMouseMove);
          window.addEventListener('mouseup', this._onDividerMouseUp);
        });

        // Double click reset to 50:50
        divider.addEventListener('dblclick', () => {
          this.setSplitRatio(0.5);
        });
      }

      // Secondary pane drop zone (drag tab from tabstrip to display in secondary split pane)
      const secPane = document.getElementById('tt-split-secondary-pane');
      if (secPane) {
        secPane.addEventListener('dragover', (e) => {
          if (!this._draggedTabId || this._draggedTabId === this.activeTabId || this._draggedTabId === this.secondaryTabId) return;
          e.preventDefault();
          e.dataTransfer.dropEffect = 'move';
          secPane.classList.add('tt-split-drop-target');
        });

        secPane.addEventListener('dragleave', (e) => {
          if (!secPane.contains(e.relatedTarget)) {
            secPane.classList.remove('tt-split-drop-target');
          }
        });

        secPane.addEventListener('drop', (e) => {
          secPane.classList.remove('tt-split-drop-target');
          const draggedId = this._draggedTabId || e.dataTransfer.getData('text/plain');
          if (draggedId && draggedId !== this.activeTabId && draggedId !== this.secondaryTabId) {
            e.preventDefault();
            this.setSecondaryTab(draggedId);
          }
        });
      }
    }

    /**
     * Switches the active tab displayed in the secondary split pane.
     */
    setSecondaryTab(tabId) {
      if (!this.isSplit) {
        this.toggleSplit(tabId);
        return;
      }
      if (!tabId || !this.tabs.has(tabId) || tabId === this.activeTabId) return;

      const oldSecTab = this.tabs.get(this.secondaryTabId);
      if (oldSecTab && oldSecTab.paneEl) {
        oldSecTab.paneEl.hidden = true;
        oldSecTab.paneEl.style.display = 'none';
        oldSecTab.paneEl.classList.remove('active');
        if (oldSecTab.paneEl.parentElement && oldSecTab.paneEl.parentElement !== this.viewportEl) {
          this.viewportEl.appendChild(oldSecTab.paneEl);
        }
      }

      this.secondaryTabId = tabId;
      const newSecTab = this.tabs.get(tabId);
      const secBody = document.getElementById('tt-split-secondary-body');
      if (secBody && newSecTab && newSecTab.paneEl) {
        secBody.appendChild(newSecTab.paneEl);
        newSecTab.paneEl.hidden = false;
        newSecTab.paneEl.style.display = 'block';
        newSecTab.paneEl.classList.add('active');
      }

      // Update secondary header title
      const secHeaderTitle = document.querySelector('#tt-split-secondary-pane .tt-split-header > div:first-child');
      if (secHeaderTitle && newSecTab) {
        secHeaderTitle.innerHTML = `
          <span>${newSecTab.icon}</span>
          <span>${this._escapeHtml(newSecTab.title)}</span>
          <span style="font-size:10px;font-weight:700;color:var(--tmu,#5a7a5a);background:var(--gLt,#e8f5e9);padding:2px 6px;border-radius:4px;">SPLIT</span>
        `;
      }
      this._saveSession();
    }

    _handleDividerDrag(e) {
      if (!this._isDraggingDivider || !this.splitContainerEl) return;
      const rect = this.splitContainerEl.getBoundingClientRect();

      if (this.splitMode === 'vertical') {
        const offset = e.clientX - rect.left;
        const ratio = Math.max(0.2, Math.min(0.8, offset / rect.width));
        this.setSplitRatio(ratio);
      } else {
        const offset = e.clientY - rect.top;
        const ratio = Math.max(0.2, Math.min(0.8, offset / rect.height));
        this.setSplitRatio(ratio);
      }
    }

    _stopDividerDrag() {
      if (!this._isDraggingDivider) return;
      this._isDraggingDivider = false;
      const divider = document.getElementById('tt-split-divider');
      if (divider) divider.classList.remove('dragging');
      document.body.style.cursor = '';
      document.body.style.userSelect = '';
      window.removeEventListener('mousemove', this._onDividerMouseMove);
      window.removeEventListener('mouseup', this._onDividerMouseUp);
    }

    setSplitRatio(ratio) {
      this.splitRatio = ratio;
      const primPane = document.getElementById('tt-split-primary-pane');
      if (primPane) {
        const pct = `${Math.round(ratio * 100)}%`;
        if (this.splitMode === 'vertical') {
          primPane.style.width = pct;
          primPane.style.height = '100%';
        } else {
          primPane.style.height = pct;
          primPane.style.width = '100%';
        }
      }
    }

    setSplitOrientation(orientation) {
      this.splitMode = orientation === 'horizontal' ? 'horizontal' : 'vertical';
      if (this.splitContainerEl) {
        this.splitContainerEl.className = `tt-split-viewport mode-${this.splitMode}`;
        this.setSplitRatio(this.splitRatio);
        const orientBtn = document.getElementById('btn-toggle-split-orient');
        if (orientBtn) {
          orientBtn.textContent = this.splitMode === 'vertical' ? '⬒ Top/Bottom' : '⧉ Side-by-Side';
        }
      }
    }

    _swapSplitPanes() {
      const temp = this.activeTabId;
      this.activeTabId = this.secondaryTabId;
      this.secondaryTabId = temp;
      this._mountSplitViewport();
    }

    // ── Cross-Pane Hover-Linking ──
    _initCrossPaneHoverLinking() {
      if (!this.splitContainerEl) return;

      const onSlotEnter = (e) => {
        const slot = e.target.closest('.slot');
        if (!slot) return;
        const teacherName = slot.dataset.teacher || slot.querySelector('.slot-teacher')?.textContent?.trim();
        const roomName = slot.dataset.room || slot.querySelector('.slot-room')?.textContent?.trim();

        if (teacherName || roomName) {
          slot.classList.add('tt-slot-linked-active');
          const allSlots = this.splitContainerEl.querySelectorAll('.slot');
          allSlots.forEach(s => {
            if (s === slot) return;
            const sTeacher = s.dataset.teacher || s.querySelector('.slot-teacher')?.textContent?.trim();
            const sRoom = s.dataset.room || s.querySelector('.slot-room')?.textContent?.trim();
            if ((teacherName && sTeacher === teacherName) || (roomName && sRoom === roomName)) {
              s.classList.add('tt-slot-linked-match');
            }
          });
        }
      };

      const onSlotLeave = (e) => {
        const slot = e.target.closest('.slot');
        if (slot) slot.classList.remove('tt-slot-linked-active');
        const matches = this.splitContainerEl?.querySelectorAll('.tt-slot-linked-match');
        matches?.forEach(m => m.classList.remove('tt-slot-linked-match'));
      };

      this.splitContainerEl.removeEventListener('mouseover', onSlotEnter);
      this.splitContainerEl.removeEventListener('mouseout', onSlotLeave);
      this.splitContainerEl.addEventListener('mouseover', onSlotEnter);
      this.splitContainerEl.addEventListener('mouseout', onSlotLeave);
    }

    // ── Keyboard Navigation (ARIA Tablist Standard) ──
    _handleKeyNav(e) {
      const chips = Array.from(this.tabstripEl.querySelectorAll('.tt-tab-chip'));
      if (!chips.length) return;

      const activeChip = document.activeElement && chips.includes(document.activeElement)
        ? document.activeElement
        : chips.find(c => c.getAttribute('aria-selected') === 'true') || chips[0];

      const currentIndex = chips.indexOf(activeChip);
      let targetIndex = -1;

      switch (e.key) {
        case 'ArrowRight':
          targetIndex = (currentIndex + 1) % chips.length;
          break;
        case 'ArrowLeft':
          targetIndex = (currentIndex - 1 + chips.length) % chips.length;
          break;
        case 'Home':
          targetIndex = 0;
          break;
        case 'End':
          targetIndex = chips.length - 1;
          break;
        case 'Enter':
        case ' ':
          if (activeChip?.dataset.tabId) {
            e.preventDefault();
            this.activateTab(activeChip.dataset.tabId);
          }
          return;
        case 'Delete':
        case 'Backspace':
          if (activeChip?.dataset.tabId) {
            e.preventDefault();
            this.closeTab(activeChip.dataset.tabId);
          }
          return;
        default:
          return;
      }

      if (targetIndex >= 0 && chips[targetIndex]) {
        e.preventDefault();
        chips[targetIndex].focus();
        if (chips[targetIndex].dataset.tabId) {
          this.activateTab(chips[targetIndex].dataset.tabId);
        }
      }
    }

    // ── Global Shortcuts (Alt + 1..9, Alt + W, Alt + S, Alt + T) ──
    _handleGlobalShortcuts(e) {
      const tag = (e.target.tagName || '').toLowerCase();
      if (tag === 'input' || tag === 'textarea' || e.target.isContentEditable) return;

      if (e.altKey && !e.ctrlKey && !e.shiftKey && !e.metaKey) {
        // Alt + 1..9
        if (/^[1-9]$/.test(e.key)) {
          const index = parseInt(e.key, 10) - 1;
          const tabKeys = Array.from(this.tabs.keys());
          if (tabKeys[index]) {
            e.preventDefault();
            this.activateTab(tabKeys[index]);
          }
          return;
        }

        // Alt + W: Close active tab
        if (e.key === 'w' || e.key === 'W') {
          if (this.activeTabId) {
            e.preventDefault();
            this.closeTab(this.activeTabId);
          }
          return;
        }

        // Alt + S: Toggle split view
        if (e.key === 's' || e.key === 'S') {
          e.preventDefault();
          this.toggleSplit();
          return;
        }

        // Alt + T: Open new tab launcher
        if (e.key === 't' || e.key === 'T') {
          e.preventDefault();
          const launcher = document.getElementById('tt-tab-launcher');
          const newTabBtn = document.getElementById('tt-new-tab-btn');
          if (launcher) {
            const isOpen = launcher.style.display !== 'none';
            if (!isOpen && typeof this.onPopulateLauncher === 'function') {
              this.onPopulateLauncher(launcher);
            }
            launcher.style.display = isOpen ? 'none' : 'flex';
            if (!isOpen && newTabBtn) this._positionLauncherMenu(newTabBtn, launcher);
          }
          return;
        }
      }
    }

    // ── Database User State Persistence ──
    _saveSession() {
      try {
        if (typeof window.syncUserStateToDb === 'function') {
          window.syncUserStateToDb();
        }
      } catch (err) {
        console.warn('[TabWorkspace] Unable to persist user state:', err);
      }
    }

    serializeTabs() {
      return Array.from(this.tabs.values())
        .filter(t => t && t.id && t.id !== 'main-matrix')
        .map(t => {
          const cleanTitle = resolveFriendlyTabTitle(t);
          return {
            id: t.id,
            title: cleanTitle,
            sectionName: t.viewParams?.sectionName || cleanTitle,
            icon: t.icon,
            viewType: t.viewType || 'section',
            viewParams: t.viewParams,
            classId: t.viewParams?.classId || null,
            isPinned: Boolean(t.isPinned),
            mode: t.mode || 'production'
          };
        });
    }

    /**
     * Restores tabs from database TimetableUserState (Z7).
     * Takes an optional asynchronous revalidateDraftFn to check if server draft still exists.
     */
    async restoreSession(revalidateDraftFn, options = {}) {
      try {
        let tabsData = [];
        const ctrl = typeof AbortController !== 'undefined' ? new AbortController() : null;
        const timer = ctrl ? setTimeout(() => ctrl.abort(), 8000) : null;
        try {
          const token = (typeof getToken === 'function' ? getToken() : null) || (window.sessionStorage ? (sessionStorage.getItem('eams_token') || sessionStorage.getItem('token')) : null);
          const res = await fetch('/api/timetable/user-state', {
            headers: token ? { 'Authorization': 'Bearer ' + token } : {},
            signal: ctrl ? ctrl.signal : undefined
          });
          if (res.ok) {
            const data = await res.json();
            if (data && Array.isArray(data.openTabs)) {
              tabsData = data.openTabs;
            }
          }
        } catch (_) {} finally {
          if (timer) clearTimeout(timer);
        }

        if (!tabsData || !tabsData.length) return false;

        const validTabs = tabsData.filter(item => item.id === 'main-matrix' || item.viewType === 'matrix-launcher' || item.viewType === 'section' || String(item.id).startsWith('section:'));
        if (!validTabs.length) return false;

        // Parallelize per-tab server revalidation so N saved tabs cost 1 RTT instead of N serial RTTs
        const resolvedModes = await Promise.all(validTabs.map(async (item) => {
          let verifiedMode = item.mode || 'production';
          if (item.viewType === 'section' && typeof revalidateDraftFn === 'function') {
            try {
              const hasDraft = await revalidateDraftFn(item);
              if (!hasDraft && verifiedMode === 'development') {
                verifiedMode = 'production';
              }
            } catch {
              verifiedMode = 'production';
            }
          }
          return verifiedMode;
        }));

        validTabs.forEach((item, idx) => {
          const verifiedMode = resolvedModes[idx] || 'production';

          let vp = item.viewParams ? { ...item.viewParams } : (item.classId ? { classId: item.classId, sectionName: item.classId } : {});
          if ((!vp.classId && !vp.sectionName) && String(item.id).includes(':')) {
            try {
              const search = new URLSearchParams(String(item.id).split(':').slice(1).join(':'));
              const cId = search.get('classId') || search.get('sectionName') || search.get('section');
              if (cId) {
                vp.classId = decodeURIComponent(cId);
                vp.sectionName = decodeURIComponent(cId);
              }
            } catch (_) {}
          }

          const friendlyTitle = resolveFriendlyTabTitle({
            id: item.id,
            title: item.title,
            viewType: item.viewType,
            viewParams: vp
          });

          this.openTab({
            id: item.id,
            title: friendlyTitle,
            icon: item.icon,
            viewType: item.viewType || (item.id === 'main-matrix' ? 'matrix-launcher' : 'section'),
            viewParams: vp,
            isPinned: Boolean(item.isPinned),
            mode: verifiedMode,
            activate: false
          });
        });

        if (options.activate !== false && this.tabs.size > 0) {
          const firstId = this.tabs.keys().next().value;
          this.activateTab(firstId);
        }

        return true;
      } catch (err) {
        console.error('[TabWorkspace] Error restoring user state:', err);
        return false;
      }
    }

    _escapeHtml(str) {
      if (!str) return '';
      return String(str)
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#39;');
    }
  }

  // Expose to window
  window.TabWorkspace = TabWorkspace;
  window.buildTabId = buildTabId;
  window.resolveFriendlyTabTitle = resolveFriendlyTabTitle;
})();
