/**
 * bulk.api.js
 * API client for the Bulk imports page: XHR upload, SSE streaming with polling fallback,
 * and every endpoint of the role-based workspace (PROMPT §7).
 */
(function (root) {
  'use strict';
  root.Bulk = root.Bulk || {};

  function getToken() {
    return sessionStorage.getItem('eams_token') || (typeof root.TOKEN !== 'undefined' ? root.TOKEN : '');
  }

  function req(method, path, body, options) {
    options = options || {};
    var headers = Object.assign({
      'Content-Type': 'application/json',
      'Authorization': 'Bearer ' + getToken()
    }, options.headers || {});

    var config = {
      method: method,
      headers: headers,
      signal: options.signal
    };

    if (body !== undefined && body !== null) {
      config.body = typeof body === 'string' ? body : JSON.stringify(body);
    }

    function unwrap(res) {
      return res && res.data && typeof res.data === 'object' ? Object.assign({}, res, res.data) : res;
    }

    return root.confirmFetch(path, config).then(function (res) {
      return res.json().catch(function () {
        return { error: 'The server sent an unreadable response (HTTP ' + res.status + ').' };
      }).then(function (data) {
        if (res.status === 401 && typeof root.doLogout === 'function') {
          var reason = typeof root.resolveAuthLogoutReason === 'function' ? root.resolveAuthLogoutReason(data) : 'timeout';
          root.doLogout(reason);
        }
        if (!res.ok) {
          var err = new Error(data.error || data.message || ('HTTP ' + res.status));
          err.status = res.status;
          err.details = data.details || data;
          throw err;
        }
        return unwrap(data);
      });
    });
  }

  function upload(batchId, file, onProgress) {
    return new Promise(function (resolve, reject) {
      var xhr = new XMLHttpRequest();
      xhr.open('POST', '/api/bulk/batches/' + batchId + '/upload');
      xhr.setRequestHeader('Authorization', 'Bearer ' + getToken());

      if (xhr.upload && onProgress) {
        xhr.upload.onprogress = function (e) {
          if (e.lengthComputable) {
            onProgress(e.loaded, e.total);
          }
        };
      }

      xhr.onload = function () {
        var resp;
        try {
          resp = JSON.parse(xhr.responseText || '{}');
        } catch (e) {
          resp = { error: 'Invalid response from server' };
        }
        if (xhr.status >= 200 && xhr.status < 300) {
          resolve(resp);
        } else {
          var err = new Error(resp.error || ('Upload failed with status ' + xhr.status));
          err.status = xhr.status;
          reject(err);
        }
      };

      xhr.onerror = function () {
        reject(new Error('Network error during upload'));
      };

      var fd = new FormData();
      fd.append('file', file);
      xhr.send(fd);
    });
  }

  function parseFrame(frame) {
    var lines = frame.split('\n');
    var eventType = 'message';
    var dataStr = '';
    var idStr = '';

    for (var i = 0; i < lines.length; i++) {
      var line = lines[i];
      if (line.startsWith(':')) continue; // comment/heartbeat
      if (line.startsWith('event:')) {
        eventType = line.slice(6).trim();
      } else if (line.startsWith('data:')) {
        var val = line.slice(5).trim();
        dataStr = dataStr ? (dataStr + '\n' + val) : val;
      } else if (line.startsWith('id:')) {
        idStr = line.slice(3).trim();
      }
    }

    var parsedData = dataStr;
    try {
      parsedData = JSON.parse(dataStr);
    } catch (e) {}

    return { type: eventType, data: parsedData, id: idStr };
  }

  function streamEvents(batchId, onEvent, signal) {
    var failCount = 0;
    var stopped = false;
    var pollTimer = null;
    var currentReader = null;

    if (signal) {
      signal.addEventListener('abort', function () {
        stopped = true;
        if (pollTimer) clearInterval(pollTimer);
        if (currentReader) {
          try { currentReader.cancel(); } catch (e) {}
          currentReader = null;
        }
      });
    }

    function startPollingFallback() {
      if (stopped) return;
      pollTimer = setInterval(function () {
        if (stopped) {
          clearInterval(pollTimer);
          return;
        }
        req('GET', '/api/bulk/batches/' + batchId + '/progress')
          .then(function (res) {
            if (!res) return;
            var prog = res.progress || res.data || null;
            if (prog) {
              onEvent({ type: 'progress', data: prog });
            }
            if (res.status) {
              onEvent({ type: 'status', data: { status: res.status } });
            }
            if (res.lastSeq) {
              onEvent({ type: 'snapshot', data: { status: res.status, progress: prog, lastSeq: res.lastSeq } });
            }
          })
          .catch(function () {});
      }, 1500);
    }

    function connect() {
      if (stopped) return;
      fetch('/api/bulk/batches/' + batchId + '/events', {
        headers: {
          'Authorization': 'Bearer ' + getToken()
        },
        signal: signal
      }).then(function (response) {
        if (!response.ok || !response.body) {
          throw new Error('SSE not available: ' + response.status);
        }
        failCount = 0;
        var reader = response.body.getReader();
        currentReader = reader;
        var decoder = new TextDecoder();
        var buffer = '';

        function readNext() {
          if (stopped) return;
          reader.read().then(function (result) {
            if (result.done) {
              reconnect();
              return;
            }
            buffer += decoder.decode(result.value, { stream: true });
            var idx;
            while ((idx = buffer.indexOf('\n\n')) >= 0) {
              var frameStr = buffer.slice(0, idx);
              buffer = buffer.slice(idx + 2);
              if (frameStr.trim()) {
                var ev = parseFrame(frameStr);
                if (ev && ev.type) onEvent(ev);
              }
            }
            readNext();
          }).catch(function (err) {
            if (!stopped) reconnect();
          });
        }

        readNext();
      }).catch(function (err) {
        if (stopped) return;
        reconnect();
      });
    }

    function reconnect() {
      if (stopped) return;
      failCount++;
      if (failCount >= 3) {
        console.warn('SSE stream failed 3 times. Falling back to active polling.');
        startPollingFallback();
        return;
      }
      var delay = Math.min(1000 * Math.pow(2, failCount), 8000);
      setTimeout(connect, delay);
    }

    connect();

    return function cleanup() {
      stopped = true;
      if (pollTimer) clearInterval(pollTimer);
    };
  }

  function qs(params) {
    var parts = [];
    Object.keys(params || {}).forEach(function (k) {
      var v = params[k];
      if (v !== undefined && v !== null && v !== '') parts.push(encodeURIComponent(k) + '=' + encodeURIComponent(v));
    });
    return parts.length ? '?' + parts.join('&') : '';
  }
  var B = '/api/bulk';
  function id(x) { return encodeURIComponent(String(x)); }

  root.Bulk.api = {
    request: req,
    upload: upload,
    stream: streamEvents,

    // meta
    getCapabilities: function () { return req('GET', B + '/capabilities'); },
    getSchema: function (type) { return req('GET', B + '/schema' + qs({ type: type })); },

    // batches
    getBatches: function (params) { return req('GET', B + '/batches' + qs(params)); },
    createBatch: function (body) { return req('POST', B + '/batches', body); },
    getBatch: function (bid) { return req('GET', B + '/batches/' + id(bid) + qs({ previewLimit: 1 })); },
    getMessages: function (bid, afterSeq) { return req('GET', B + '/batches/' + id(bid) + '/messages' + qs({ afterSeq: afterSeq || 0, limit: 500 })); },
    getRows: function (bid, params) { return req('GET', B + '/batches/' + id(bid) + '/rows' + qs(Object.assign({ limit: 1000 }, params || {}))); },
    getRow: function (bid, rowNumber) { return req('GET', B + '/batches/' + id(bid) + '/rows/' + id(rowNumber)); },
    rename: function (bid, title) { return req('PATCH', B + '/batches/' + id(bid), { title: title }); },
    comment: function (bid, text) { return req('POST', B + '/batches/' + id(bid) + '/comments', { text: text }); },
    seen: function (bid, seq) { return req('POST', B + '/batches/' + id(bid) + '/seen', { seq: seq }); },
    archive: function (bid, archived) { return req('POST', B + '/batches/' + id(bid) + '/archive', { archived: archived }); },
    clone: function (bid) { return req('POST', B + '/batches/' + id(bid) + '/clone'); },

    // upload and checks
    stop: function (bid) { return req('POST', B + '/batches/' + id(bid) + '/stop'); },
    replaceFile: function (bid) { return req('POST', B + '/batches/' + id(bid) + '/replace-file'); },
    retry: function (bid) { return req('POST', B + '/batches/' + id(bid) + '/retry'); },
    rescan: function (bid) { return req('POST', B + '/batches/' + id(bid) + '/rescan'); },
    retryDrive: function (bid) { return req('POST', B + '/batches/' + id(bid) + '/retry-drive'); },
    retryBackup: function (bid) { return req('POST', B + '/batches/' + id(bid) + '/retry-backup'); },
    resolveSkipped: function (bid, rows) { return req('POST', B + '/batches/' + id(bid) + '/resolve-skipped', { doneRows: rows }); },
    reviewFix: function (bid, rowNumber, undo) { return req('POST', B + '/batches/' + id(bid) + '/review/fix', { rowNumber: rowNumber, undo: Boolean(undo) }); },
    forwardSudo: function (bid) { return req('POST', B + '/batches/' + id(bid) + '/forward-sudo'); },
    withdraw: function (bid) { return req('POST', B + '/batches/' + id(bid) + '/withdraw'); },

    // approvals
    approveInitial: function (bid) { return req('POST', B + '/batches/' + id(bid) + '/approve-initial', {}); },
    sendBack: function (bid, reason) { return req('POST', B + '/batches/' + id(bid) + '/send-back', { reason: reason }); },
    getChanges: function (bid) { return req('GET', B + '/batches/' + id(bid) + '/changes'); },
    finalize: function (bid, body) { return req('POST', B + '/batches/' + id(bid) + '/final', body); },

    // verification
    verifyEntry: function (bid, body) { return req('POST', B + '/batches/' + id(bid) + '/verify-entry', body); },
    verifyEntries: function (bid, rowNumbers) { return req('POST', B + '/batches/' + id(bid) + '/verify-entries', { rowNumbers: rowNumbers }); },
    verifyAll: function (bid) { return req('POST', B + '/batches/' + id(bid) + '/verify-all', {}); },

    // sharing and catch-up
    shareCandidates: function (bid, q) { return req('GET', B + '/batches/' + id(bid) + '/share-candidates' + qs({ q: q })); },
    addShare: function (bid, userId, perm) { return req('POST', B + '/batches/' + id(bid) + '/shares', { userId: userId, perm: perm || 'chat' }); },
    setShare: function (bid, userId, perm) { return req('PATCH', B + '/batches/' + id(bid) + '/shares/' + id(userId), { perm: perm }); },
    removeShare: function (bid, userId) { return req('DELETE', B + '/batches/' + id(bid) + '/shares/' + id(userId)); },
    splitRows: function (bid) { return req('POST', B + '/batches/' + id(bid) + '/assignments/split'); },
    people: function (bid) { return req('GET', B + '/batches/' + id(bid) + '/people'); },
    catchup: function (bid) { return req('GET', B + '/batches/' + id(bid) + '/catchup'); },

    // import window
    getWindow: function () { return req('GET', B + '/window'); },
    createWindow: function (body) { return req('POST', B + '/window', body); },
    updateWindow: function (wid, body) { return req('PATCH', B + '/window/' + id(wid), body); },
    windowSections: function (wid) { return req('GET', B + (wid ? '/window/' + id(wid) + '/sections' : '/window/sections')); },
    remind: function (wid, classIds) { return req('POST', B + '/window/' + id(wid) + '/remind', classIds && classIds.length ? { classIds: classIds } : {}); },

    // Sudo Admin pages
    overview: function () { return req('GET', B + '/overview'); },
    mailQueue: function () { return req('GET', B + '/mail-queue'); },
    sendMail: function (batchIds) { return req('POST', B + '/mail-queue/send', batchIds && batchIds.length ? { batchIds: batchIds } : {}); },
    scheduleMail: function (batchIds, when) {
      var body = { batchIds: batchIds };
      if (when === 'finalize') body.onFinalize = true;
      else body.sendAt = when;
      return req('POST', B + '/mail-queue/schedule', body);
    },
    unscheduleMail: function (bid) { return req('DELETE', B + '/mail-queue/schedule/' + id(bid)); },
    keepMail: function (bid) { return req('POST', B + '/mail-queue/keep', { batchId: bid }); },

    // restore (Sudo Admin only, /api/system)
    restore: {
      backups: function () { return req('GET', '/api/system/backups'); },
      inspect: function (body) { return req('POST', '/api/system/restore/inspect', body); },
      inspectUpload: function (file, password) {
        return new Promise(function (resolve, reject) {
          var xhr = new XMLHttpRequest();
          xhr.open('POST', '/api/system/restore/inspect');
          xhr.setRequestHeader('Authorization', 'Bearer ' + getToken());
          xhr.onload = function () {
            var resp;
            try { resp = JSON.parse(xhr.responseText || '{}'); } catch (e) { resp = { error: 'Invalid response from server' }; }
            if (xhr.status >= 200 && xhr.status < 300) resolve(resp && resp.data ? Object.assign({}, resp, resp.data) : resp);
            else { var err = new Error(resp.error || ('Upload failed with status ' + xhr.status)); err.status = xhr.status; reject(err); }
          };
          xhr.onerror = function () { reject(new Error('Network error during upload')); };
          var fd = new FormData();
          fd.append('backupFile', file);
          if (password) fd.append('backupPassword', password);
          xhr.send(fd);
        });
      },
      diff: function (sid, collection, page) { return req('GET', '/api/system/restore/' + id(sid) + '/diff' + qs({ collection: collection, page: page || 1 })); },
      plan: function (sid, body) { return req('POST', '/api/system/restore/' + id(sid) + '/plan', body); },
      execute: function (sid, body) { return req('POST', '/api/system/restore/' + id(sid) + '/execute', body); },
      progress: function (sid) { return req('GET', '/api/system/restore/' + id(sid) + '/progress'); },
      undo: function (rid) { return req('POST', '/api/system/restore/' + id(rid) + '/undo', {}); },
      history: function () { return req('GET', '/api/system/restore/history'); }
    }
  };
})(window);
