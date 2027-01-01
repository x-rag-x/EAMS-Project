// Button State Management Utility
// Replaces dbToast pattern with inline button feedback
// Usage: withBtn(buttonElement, { busy: 'Saving…', done: 'Saved' }, asyncTask)

/**
 * Execute an async task with button state feedback
 * @param {HTMLElement} btn - The button element
 * @param {Object} options - Configuration
 * @param {string} options.busy - Text to show during execution (e.g., "Saving…")
 * @param {string} options.done - Text to show on success (e.g., "Saved")
 * @param {string} options.fail - Text to show on error (default: "Failed — Retry")
 * @param {number} options.doneMs - Duration to show done state before reverting (default: 1500)
 * @param {number} options.failMs - Duration to show fail/retry state before reverting (default: 5000)
 * @param {boolean} options.stickyError - Keep error state until user clicks again (default: false)
 * @param {Function} task - Async function to execute
 * @returns {Promise} - Resolves with task result or rejects with error
 */
async function withBtn(btn, options, task) {
  var opts = options || {};
  if (!btn) {
    var fallbackRes = await task();
    if (typeof opts.onDone === 'function') opts.onDone(fallbackRes);
    return fallbackRes;
  }

  var busy = opts.busy || 'Working…';
  var done = opts.done || 'Done';
  var fail = opts.fail || 'Failed — Retry';
  var hasOnDone = typeof opts.onDone === 'function';
  var doneMs = typeof opts.doneMs === 'number' ? opts.doneMs : (hasOnDone ? 700 : 1500);
  var failMs = typeof opts.failMs === 'number' ? opts.failMs : 5000;
  var iconOnly = typeof opts.iconOnly === 'boolean'
    ? opts.iconOnly
    : (btn.classList && (btn.classList.contains('ug-ib') || btn.classList.contains('btn-icon')));

  // Clear previous error state if retrying
  btn.classList.remove('is-error');
  if (btn._btnRevertTimer) {
    clearTimeout(btn._btnRevertTimer);
    btn._btnRevertTimer = null;
  }
  if (btn._btnBusyTimer) {
    clearTimeout(btn._btnBusyTimer);
    btn._btnBusyTimer = null;
  }
  if (btn.parentNode) {
    var prevErr = btn.parentNode.querySelector('.btn-error-msg');
    if (prevErr) prevErr.remove();
  }

  // Store true original idle state (reuse if retrying during active fail/done window)
  if (!btn._btnIdleState) {
    btn._btnIdleState = {
      html: btn.innerHTML,
      title: btn.getAttribute('title'),
      ariaLabel: btn.getAttribute('aria-label'),
      disabled: btn.disabled
    };
  }
  var idleState = btn._btnIdleState;

  function restoreIdle() {
    btn._btnIdleState = null;
    if (btn.isConnected === false) return;
    btn.innerHTML = idleState.html;
    btn.disabled = idleState.disabled;
    btn.classList.remove('is-busy', 'is-done', 'is-error');
    btn.removeAttribute('aria-busy');
    if (idleState.title === null) btn.removeAttribute('title');
    else btn.setAttribute('title', idleState.title);
    if (idleState.ariaLabel === null) btn.removeAttribute('aria-label');
    else btn.setAttribute('aria-label', idleState.ariaLabel);
  }

  // Set busy state
  btn.disabled = true;
  btn.setAttribute('aria-busy', 'true');
  btn.classList.add('is-busy');

  // Safely set content with dbToast spinner
  var spinner = document.createElement('div');
  spinner.className = 'db-spin';
  if (iconOnly) {
    btn.innerHTML = '';
    btn.appendChild(spinner);
    btn.setAttribute('title', busy);
    btn.setAttribute('aria-label', busy);
  } else {
    btn.textContent = ' ' + busy;
    btn.insertBefore(spinner, btn.firstChild);
  }

  // Safety watchdog: never leave a button permanently frozen on a hung promise
  var maxBusyMs = typeof opts.maxBusyMs === 'number' ? opts.maxBusyMs : 30000;
  var settled = false;
  var busyTimer = maxBusyMs > 0 ? setTimeout(function() {
    if (settled) return;
    settled = true;
    btn._btnBusyTimer = null;
    if (btn.isConnected === false) return;
    btn.classList.remove('is-busy');
    btn.classList.add('is-error');
    btn.disabled = false;
    btn.removeAttribute('aria-busy');
    if (iconOnly) {
      btn.innerHTML = '<re-icon icon="alert-circle" size="14"></re-icon>';
      btn.setAttribute('title', fail);
      btn.setAttribute('aria-label', fail);
    } else {
      btn.innerHTML = fail;
    }
    if (opts.stickyError !== true) {
      btn._btnRevertTimer = setTimeout(function() {
        btn._btnRevertTimer = null;
        restoreIdle();
      }, failMs);
    }
  }, maxBusyMs) : null;
  btn._btnBusyTimer = busyTimer;

  try {
    var result = await task();
    if (busyTimer) { clearTimeout(busyTimer); busyTimer = null; }
    if (btn._btnBusyTimer === null && settled) return result;
    btn._btnBusyTimer = null;
    if (settled) return result;
    settled = true;

    if (btn.isConnected === false) {
      if (hasOnDone) {
        try { opts.onDone(result); } catch (_) {}
      }
      return result;
    }

    // Set done state
    if (iconOnly) {
      btn.innerHTML = '<re-icon icon="check" size="14"></re-icon>';
      btn.setAttribute('title', done);
      btn.setAttribute('aria-label', done);
    } else {
      btn.innerHTML = done;
    }
    btn.classList.remove('is-busy');
    btn.classList.add('is-done');

    // Revert to idle after delay (and close popup/callback if provided)
    btn._btnRevertTimer = setTimeout(function() {
      btn._btnRevertTimer = null;
      restoreIdle();
      if (hasOnDone) {
        try { opts.onDone(result); } catch (_) {}
      }
    }, doneMs);

    return result;
  } catch (err) {
    if (busyTimer) { clearTimeout(busyTimer); busyTimer = null; }
    if (settled) throw err;
    btn._btnBusyTimer = null;
    settled = true;
    if (btn.isConnected === false) throw err;

    // The server said no for a reason that another click does not change: the caller shows the reason, the button is itself again
    if (err && err.refused) {
      restoreIdle();
      throw err;
    }

    // Set error state
    if (iconOnly) {
      btn.innerHTML = '<re-icon icon="alert-circle" size="14"></re-icon>';
      btn.setAttribute('title', fail);
      btn.setAttribute('aria-label', fail);
    } else {
      btn.innerHTML = fail;
    }
    btn.classList.remove('is-busy');
    btn.classList.add('is-error');
    btn.disabled = false;
    btn.removeAttribute('aria-busy');

    if (opts.stickyError !== true) {
      btn._btnRevertTimer = setTimeout(function() {
        btn._btnRevertTimer = null;
        restoreIdle();
      }, failMs);
    }

    // Show inline error message only when explicitly opted in
    if (opts.inlineError && err && err.message) {
      showInlineError(btn, err.message);
    }

    throw err;
  }
}

/**
 * Show inline error message below button
 * @param {HTMLElement} btn - The button element
 * @param {string} message - Error message to display
 */
function showInlineError(btn, message) {
  // Remove existing error message
  var existingError = btn.parentNode.querySelector('.btn-error-msg');
  if (existingError) existingError.remove();

  // Create new error message
  var errorDiv = document.createElement('div');
  errorDiv.className = 'btn-error-msg';
  errorDiv.style.cssText = 'color: var(--color-error, #ef4444); font-size: 12px; margin-top: 4px;';
  errorDiv.textContent = message;

  // Insert after button
  if (btn.nextSibling) {
    btn.parentNode.insertBefore(errorDiv, btn.nextSibling);
  } else {
    btn.parentNode.appendChild(errorDiv);
  }

  // Auto-remove after 5 seconds
  setTimeout(function() {
    if (errorDiv.parentNode) errorDiv.remove();
  }, 5000);
}

// Global exposure
if (typeof window !== 'undefined') {
  window.withBtn = withBtn;
  window.showInlineError = showInlineError;
}
