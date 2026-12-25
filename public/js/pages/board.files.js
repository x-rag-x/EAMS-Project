/**
 * public/js/pages/board.files.js
 * Today's class files, stored on the board itself. They are fetched before the classes, one after the other, so a file
 * opens at once when it is cast or when its class starts, also when the network is slow or gone.
 * A PDF opens from its copy through public/board-files/sw.js. Files that are not for today are deleted.
 */
(function (global) {
  'use strict';

  const SAVED_KEY = 'eams_board_files';
  const RETRY_MS = 5 * 60 * 1000;  // a file that could not be stored is tried again after this
  const SILENCE_MS = 30 * 1000;    // a download that gets no data for so long has failed
  const SPARE_BYTES = 50 * 1024 * 1024;
  const canStore = 'caches' in global && 'serviceWorker' in navigator; // browsers offer both only on https and localhost

  let storeName = 'muster-board-files';
  let isMirror = false;
  let saved = { heardAt: 0, date: '', items: [] }; // what the server said last, also for a start without the network
  let clockOffset = 0;     // the clock of a board can be wrong, so the time of the server counts
  let openId = '';         // the file on screen
  let isStreaming = false; // a video plays from the server and needs the network for itself
  let isStoring = false;
  let job = null;          // the one download that runs: { fileId, promise, stop, onProgress }
  const failedAt = new Map();

  try {
    saved = Object.assign(saved, JSON.parse(localStorage.getItem(SAVED_KEY) || 'null'));
  } catch (_) {}

  function save() {
    if (isMirror) return;
    // The links open the files without a sign-in, so they are not written down
    const items = saved.items.map(i => ({ ...i, cast: { ...i.cast, streamUrl: '' } }));
    try { localStorage.setItem(SAVED_KEY, JSON.stringify({ ...saved, items })); } catch (_) {}
  }

  const addressOf = (fileId) => `/board-files/${fileId}`;
  const copyOf = async (fileId) => (await caches.open(storeName)).match(addressOf(fileId));

  // ── The worker that opens the copies ──
  const worker = !canStore ? Promise.resolve(false) : navigator.serviceWorker.register('/board-files/sw.js')
    .then(reg => new Promise(resolve => {
      const w = reg.active || reg.waiting || reg.installing;
      const check = () => { if (w.state === 'activated') resolve(true); };
      w.addEventListener('statechange', check);
      check();
    }))
    .catch(() => false);
  /** Whether files can be stored and opened here. Without it every file comes from the server, as it is. */
  const isReady = () => Promise.race([worker, new Promise(resolve => setTimeout(resolve, 4000, false))]);

  // ── Fetching ──
  /** Data goes to the disk while it arrives, so a long video does not fill the memory. */
  async function download(cast, stop, onPart) {
    let timer;
    const waitForData = () => { clearTimeout(timer); timer = setTimeout(() => stop.abort(), SILENCE_MS); };
    try {
      waitForData();
      const res = await fetch(cast.streamUrl, { signal: stop.signal, cache: 'no-store' });
      if (!res.ok) throw new Error(`The server answered ${res.status}`);
      const total = Number(res.headers.get('Content-Length')) || cast.sizeBytes;
      let done = 0;
      const count = new TransformStream({
        transform(chunk, out) {
          waitForData();
          done += chunk.byteLength;
          onPart(total ? done / total : 0);
          out.enqueue(chunk);
        }
      });
      const store = await caches.open(storeName);
      await store.put(addressOf(cast.fileId), new Response(res.body.pipeThrough(count), {
        headers: { 'Content-Type': res.headers.get('Content-Type') || 'application/octet-stream' }
      }));
    } finally {
      clearTimeout(timer);
    }
  }

  /** One download at a time. A new one takes the place of the running one, or joins it when it is the same file. */
  function fetchFile(cast, onProgress = null) {
    if (job && job.fileId === cast.fileId) {
      if (onProgress) job.onProgress = onProgress;
      return job.promise;
    }
    if (!cast.streamUrl) return Promise.reject(new Error('This file is not stored on the board'));
    if (job) job.stop.abort();
    const own = { fileId: cast.fileId, stop: new AbortController(), onProgress };
    own.promise = download(cast, own.stop, part => { if (own.onProgress) own.onProgress(part); })
      .finally(() => { if (job === own) job = null; });
    job = own;
    return own.promise;
  }

  // ── Storing today's files ──
  async function freeBytes() {
    if (!navigator.storage || !navigator.storage.estimate) return Infinity;
    const { quota, usage } = await navigator.storage.estimate();
    return quota - usage - SPARE_BYTES;
  }

  /** First what opens by itself, then by the time of the class. Videos are big and come last. */
  const rankOf = (item) => (item.cast.kind === 'video' ? 2 : 0) + (item.autoDisplay ? 0 : 1);

  async function firstMissing() {
    const now = Date.now();
    const free = await freeBytes();
    const todo = saved.items
      .filter(({ cast }) => cast.streamUrl && cast.endsAt > now + clockOffset && cast.sizeBytes < free &&
        now - (failedAt.get(cast.fileId) || 0) > RETRY_MS)
      .sort((a, b) => rankOf(a) - rankOf(b) || a.start.localeCompare(b.start));
    for (const { cast } of todo) if (!(await copyOf(cast.fileId))) return cast;
    return null;
  }

  async function storeFiles() {
    if (isStoring || isMirror) return;
    isStoring = true;
    try {
      const isAble = await worker;
      while (isAble && !isStreaming) {
        if (job) { await job.promise.catch(() => {}); continue; } // a cast goes first
        const cast = await firstMissing();
        if (!cast) break;
        if (job) continue;
        // Without a running job it failed. With one, a cast took its place, and it is tried again after that.
        await fetchFile(cast).catch(() => { if (!job) failedAt.set(cast.fileId, Date.now()); });
      }
    } catch (err) {
      console.warn('[Board files]', err.message);
    } finally {
      isStoring = false;
    }
  }

  async function deleteOld() {
    if (!(await worker)) return;
    const store = await caches.open(storeName);
    const copies = await store.keys();
    const needed = new Set([openId, job && job.fileId, ...saved.items.map(i => i.cast.fileId)].map(addressOf));
    await Promise.all(copies.filter(r => !needed.has(new URL(r.url).pathname)).map(r => store.delete(r)));
  }

  // ── What the server says ──
  /** Today's files of this room, or nothing when they did not change. */
  function setList(files, serverMs) {
    if (!files || isMirror) return;
    clockOffset = serverMs - Date.now();
    saved.date = files.date;
    saved.items = files.items;
    save();
    failedAt.clear();
    deleteOld().catch(() => {});
    setTimeout(storeFiles, Math.random() * 15000); // in the morning all boards are switched on together
  }

  /** The server said what is on this board now. */
  function heard(serverMs) {
    saved.heardAt = serverMs;
    save();
  }

  const autoItem = (block, today) => (saved.date === today &&
    saved.items.find(i => i.autoDisplay && global.TaLogic.toMin(i.start) === block.start)) || null;

  /** The file that opens by itself in this class, when it is stored here. */
  async function autoFile(block, today) {
    const item = autoItem(block, today);
    return item && await isReady() && await copyOf(item.cast.fileId) ? item.cast : null;
  }

  // ── Showing ──
  /**
   * The address that shows a file: its copy on this board, which is fetched first when there is none.
   * A video without a copy plays from the server instead, so nobody waits until all of it is here.
   */
  async function open(cast, onProgress) {
    openId = cast.fileId || '';
    isStreaming = false;
    if (!openId || !(await isReady())) return cast.streamUrl;
    if (!(await copyOf(cast.fileId))) {
      if (cast.kind === 'video' && cast.streamUrl) {
        isStreaming = true;
        if (job) job.stop.abort();
        return cast.streamUrl;
      }
      try {
        await fetchFile(cast, onProgress);
      } catch (err) {
        if (err.name !== 'QuotaExceededError') throw err;
        return cast.streamUrl; // no room on this board
      }
    }
    if (cast.kind !== 'image' && cast.kind !== 'video') return addressOf(cast.fileId);
    return URL.createObjectURL(await (await copyOf(cast.fileId)).blob()); // whoever shows it gives it back
  }

  /** Nothing is on screen any more. */
  function close() {
    openId = '';
    isStreaming = false;
    if (isMirror) clear();
    else storeFiles();
  }

  /** The board lost its room or was signed out. */
  async function clear() {
    if (job) job.stop.abort();
    saved = { heardAt: 0, date: '', items: [] };
    if (!isMirror) localStorage.removeItem(SAVED_KEY);
    if (canStore) await caches.delete(storeName).catch(() => {});
  }

  if (canStore) setInterval(storeFiles, 60 * 1000);

  global.BoardFiles = {
    setList, heard, open, close, clear, autoFile,
    hasAuto: (block, today) => Boolean(block && autoItem(block, today)),
    heardSince: (ms) => saved.heardAt >= ms,
    /** The live view on the teacher page has no list. It keeps the file on screen, in a store of its own. */
    setMirror() {
      isMirror = true;
      storeName = 'muster-board-view';
      clear();
    }
  };
})(window);
