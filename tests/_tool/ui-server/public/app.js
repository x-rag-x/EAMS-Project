'use strict';

(function () {
  const params = new URLSearchParams(window.location.search);
  const token = params.get('token') || '';
  const apiUrl = (p) => `${p}${p.includes('?') ? '&' : '?'}token=${encodeURIComponent(token)}`;

  const liveLog = document.getElementById('liveLog');
  const statusBadge = document.getElementById('runStatusBadge');
  const btnAbort = document.getElementById('btnAbort');
  document.getElementById('btnExportHtml').href = apiUrl('/api/export/html');
  document.getElementById('btnExportSarif').href = apiUrl('/api/export/sarif');

  let appState = null;

  function el(tag, attrs, text) {
    const node = document.createElement(tag);
    if (attrs) {
      for (const [k, v] of Object.entries(attrs)) {
        if (k === 'className') node.className = v;
        else node.setAttribute(k, v);
      }
    }
    if (text !== undefined && text !== null) node.textContent = String(text);
    return node;
  }

  function appendLog(line) {
    const row = el('div', null, `[${new Date().toLocaleTimeString()}] ${line}`);
    liveLog.appendChild(row);
    liveLog.scrollTop = liveLog.scrollHeight;
  }

  function renderOverview() {
    const root = document.getElementById('tab-overview');
    root.textContent = '';
    const run = appState.latestRun;
    const inv = appState.inventory;

    const kpis = el('div', { className: 'kpi-row' });
    const items = [
      ['Release Gate', run ? run.verdict : 'NO RUN'],
      ['Tests Passed', run ? `${run.totals.passed} / ${run.totals.total}` : '0'],
      ['Mounted Routes', inv ? String(inv.counts.mountedRoutes) : '0'],
      ['Models / Jobs', inv ? `${inv.counts.models} / ${inv.counts.jobs}` : '0'],
      ['HTML Portals', inv ? String(inv.counts.portals) : '0'],
    ];
    for (const [label, val] of items) {
      const k = el('div', { className: 'kpi' });
      k.appendChild(el('div', { className: 'label' }, label));
      k.appendChild(el('div', { className: 'val' }, val));
      kpis.appendChild(k);
    }
    root.appendChild(kpis);

    const grid = el('div', { className: 'grid' });
    for (const ring of appState.rings) {
      const rStat = run && run.rings ? run.rings[ring.id] : null;
      const card = el('div', { className: 'card' });
      const head = el('div', { className: 'card-head' });
      head.appendChild(el('strong', null, ring.label));
      const status = rStat ? rStat.status : 'not-run';
      head.appendChild(el('span', { className: `badge ${status}` }, status));
      card.appendChild(head);
      const summary = rStat && rStat.files > 0
        ? `${rStat.passed} pass · ${rStat.failed} fail · ${(rStat.durationMs / 1000).toFixed(2)}s`
        : `Directory: tests/${ring.dir}`;
      card.appendChild(el('div', { className: 'meta' }, summary));
      grid.appendChild(card);
    }
    root.appendChild(grid);
  }

  function renderRoutes() {
    const root = document.getElementById('tab-routes');
    root.textContent = '';
    const routes = (appState.inventory && appState.inventory.mountedRoutes) || [];
    const input = el('input', { className: 'search-input', placeholder: `Filter ${routes.length} mounted routes...` });
    const tbl = el('table');
    const thead = el('thead');
    const tr = el('tr');
    for (const h of ['Method', 'Path', 'Tier', 'Public', 'Validated', 'ArchiveGuard', 'Destructive']) tr.appendChild(el('th', null, h));
    thead.appendChild(tr);
    tbl.appendChild(thead);
    const tbody = el('tbody');
    tbl.appendChild(tbody);

    const draw = (q) => {
      tbody.textContent = '';
      const needle = (q || '').toLowerCase();
      const filtered = routes.filter((r) => !needle || r.id.toLowerCase().includes(needle) || r.accessTier.includes(needle));
      for (const r of filtered.slice(0, 250)) {
        const row = el('tr');
        for (const v of [r.method, r.path, r.accessTier, r.isPublic ? 'Yes' : 'No', r.hasValidation ? 'Yes' : '—', r.hasArchiveGuard ? 'Yes' : '—', r.isDestructive ? 'Flagged' : 'Safe']) {
          row.appendChild(el('td', null, v));
        }
        tbody.appendChild(row);
      }
    };
    input.addEventListener('input', () => draw(input.value));
    draw('');
    root.appendChild(input);
    root.appendChild(tbl);
  }

  function renderCoverageAndDrift() {
    const root = document.getElementById('tab-coverage');
    root.textContent = '';
    const inv = appState.inventory;
    if (!inv) return;
    const grid = el('div', { className: 'grid' });
    for (const [k, v] of Object.entries(inv.counts)) {
      const c = el('div', { className: 'card' });
      c.appendChild(el('strong', null, k));
      c.appendChild(el('div', { className: 'meta' }, `Discovered: ${v}`));
      grid.appendChild(c);
    }
    root.appendChild(grid);
  }

  function renderSecurity() {
    const root = document.getElementById('tab-security');
    root.textContent = '';
    const run = appState.latestRun;
    const secFails = run ? (run.failures || []).filter((f) => [0, 3, 7].includes(f.ring)) : [];
    root.appendChild(el('h2', null, `Security & OWASP Findings (${secFails.length})`));
    if (secFails.length === 0) {
      root.appendChild(el('p', { className: 'meta' }, 'No P0–P4 security findings in the latest recorded run.'));
      return;
    }
    for (const f of secFails) {
      const c = el('div', { className: 'card' });
      c.appendChild(el('strong', null, `[Ring ${f.ring}] ${f.file} — ${f.title}`));
      c.appendChild(el('div', { className: 'meta' }, f.error || ''));
      root.appendChild(c);
    }
  }

  function renderAutoGen() {
    const root = document.getElementById('tab-autogen');
    root.textContent = '';
    root.appendChild(el('h2', null, 'AutoGen 149-Rule & Deterministic Matrix Explorer'));
    const run = appState.latestRun;
    const agCases = run ? (run.cases || []).filter((c) => c.file.includes('autogen') || c.file.includes('rulebook')) : [];
    const grid = el('div', { className: 'grid' });
    if (agCases.length === 0) {
      root.appendChild(el('p', { className: 'meta' }, 'Run Ring 1 (Rulebook) or Ring 5 (AutoGen) to populate deterministic solver metrics.'));
      return;
    }
    for (const c of agCases) {
      const card = el('div', { className: 'card' });
      const head = el('div', { className: 'card-head' });
      head.appendChild(el('strong', null, c.title));
      head.appendChild(el('span', { className: `badge ${c.status}` }, c.status));
      card.appendChild(head);
      card.appendChild(el('div', { className: 'meta' }, `${c.file} · ${c.durationMs}ms`));
      grid.appendChild(card);
    }
    root.appendChild(grid);
  }

  function renderRealtime() {
    const root = document.getElementById('tab-realtime');
    root.textContent = '';
    const inv = appState.inventory;
    root.appendChild(el('h2', null, '4 WebSocket Endpoints & 20 Background Jobs'));
    const wsGrid = el('div', { className: 'grid' });
    for (const ep of ['/ws/board', '/ws/monitor', '/ws/timetable', '/ws/notify']) {
      const c = el('div', { className: 'card' });
      c.appendChild(el('strong', null, ep));
      c.appendChild(el('div', { className: 'meta' }, 'Upgrade auth · Origin CSWSH guard · Listener cleanup'));
      wsGrid.appendChild(c);
    }
    root.appendChild(wsGrid);
    const tbl = el('table');
    const tbody = el('tbody');
    for (const job of (inv && inv.jobs) || []) {
      const tr = el('tr');
      tr.appendChild(el('td', null, job));
      tr.appendChild(el('td', null, 'Double-tick idempotency · Lock safety'));
      tbody.appendChild(tr);
    }
    tbl.appendChild(tbody);
    root.appendChild(tbl);
  }

  function renderE2E() {
    const root = document.getElementById('tab-e2e');
    root.textContent = '';
    const portals = (appState.inventory && appState.inventory.portals) || [];
    root.appendChild(el('h2', null, `Playwright Normal-Desktop E2E (${portals.length} Portals · 1366x768 & 1280x720)`));
    const grid = el('div', { className: 'grid' });
    for (const p of portals) {
      const c = el('div', { className: 'card' });
      c.appendChild(el('strong', null, p));
      c.appendChild(el('div', { className: 'meta' }, 'Chromium · 0 console/page/CSP errors · Overflow & A11y smoke'));
      grid.appendChild(c);
    }
    root.appendChild(grid);
  }

  function renderHistory() {
    const root = document.getElementById('tab-history');
    root.textContent = '';
    root.appendChild(el('h2', null, 'Recorded Run History (20-Run / 50 MB FIFO Cap)'));
    const hist = appState.history || [];
    const tbl = el('table');
    const thead = el('thead');
    const htr = el('tr');
    for (const h of ['Run ID', 'Timestamp', 'Command', 'Verdict', 'Passed', 'Failed', 'Duration']) htr.appendChild(el('th', null, h));
    thead.appendChild(htr);
    tbl.appendChild(thead);
    const tbody = el('tbody');
    for (const h of hist) {
      const tr = el('tr');
      for (const v of [h.runId, h.timestamp, h.command, h.verdict, h.totals?.passed ?? 0, h.totals?.failed ?? 0, `${((h.durationMs || 0) / 1000).toFixed(2)}s`]) {
        tr.appendChild(el('td', null, v));
      }
      tbody.appendChild(tr);
    }
    tbl.appendChild(tbody);
    root.appendChild(tbl);
  }

  function renderAll() {
    if (!appState) return;
    btnAbort.disabled = !appState.running;
    renderOverview();
    renderRoutes();
    renderCoverageAndDrift();
    renderSecurity();
    renderAutoGen();
    renderRealtime();
    renderE2E();
    renderHistory();
  }

  async function refreshState() {
    const res = await fetch(apiUrl('/api/state'));
    appState = await res.json();
    renderAll();
  }

  // Tab switching
  document.getElementById('tabBar').addEventListener('click', (e) => {
    const btn = e.target.closest('.tab');
    if (!btn) return;
    document.querySelectorAll('.tab').forEach((t) => t.classList.remove('active'));
    document.querySelectorAll('.panel').forEach((p) => p.classList.remove('active'));
    btn.classList.add('active');
    document.getElementById(`tab-${btn.dataset.tab}`).classList.add('active');
  });

  // Allowlisted run buttons
  document.querySelectorAll('[data-action]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const action = btn.dataset.action;
      statusBadge.className = 'badge running';
      statusBadge.textContent = 'RUNNING';
      btnAbort.disabled = false;
      appendLog(`Starting allowlisted action: ${action}`);
      await fetch(apiUrl(`/api/run?action=${encodeURIComponent(action)}`), { method: 'POST' });
    });
  });

  btnAbort.addEventListener('click', async () => {
    await fetch(apiUrl('/api/abort'), { method: 'POST' });
  });

  // Live WS stream
  const wsProto = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
  const ws = new WebSocket(`${wsProto}//${window.location.host}/ws?token=${encodeURIComponent(token)}`);
  ws.onmessage = (ev) => {
    try {
      const msg = JSON.parse(ev.data);
      if (msg.type === 'test:start') appendLog(`[W${msg.workerId}] START R${msg.ring} ${msg.file}`);
      else if (msg.type === 'test:end') appendLog(`[W${msg.workerId}] ${msg.ok ? 'PASS' : 'FAIL'} R${msg.ring} ${msg.file} (${msg.durationMs}ms)`);
      else if (msg.type === 'run:complete') {
        statusBadge.className = `badge ${msg.result.verdict}`;
        statusBadge.textContent = msg.result.verdict;
        btnAbort.disabled = true;
        appendLog(`COMPLETED ${msg.result.runId} — ${msg.result.verdict} (${msg.result.totals.passed} pass, ${msg.result.totals.failed} fail)`);
        refreshState();
      }
    } catch (_) {}
  };

  refreshState();
})();
