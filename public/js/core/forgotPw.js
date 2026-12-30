/**
 * Forgot password in three steps: who you are, the 6-digit code from the email, the new password.
 * Used by the sign-in page and by every profile page.
 *
 *   MusterForgotPw.mount(box, { username, email, onDone(message), onCancel() })
 */
(function (window, document) {
  'use strict';

  function el(tag, attrs, children) {
    var node = document.createElement(tag);
    Object.keys(attrs || {}).forEach(function (k) {
      if (k === 'text') node.textContent = attrs[k];
      else if (k === 'onclick') node.addEventListener('click', attrs[k]);
      else if (attrs[k] !== undefined && attrs[k] !== null && attrs[k] !== false) node.setAttribute(k, attrs[k] === true ? '' : attrs[k]);
    });
    (children || []).forEach(function (c) { if (c) node.appendChild(c); });
    return node;
  }

  function post(path, body) {
    return fetch('/api/auth/forgot/' + path, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) })
      .then(function (r) {
        return r.json().catch(function () { return {}; }).then(function (data) {
          if (r.ok && !data.error) return data;
          var first = Array.isArray(data.fields) && data.fields[0] && data.fields[0].message;
          throw new Error(first || data.error || 'That didn’t work. Please try again.');
        });
      }, function () { throw new Error('Cannot reach the server. Check your network and try again.'); });
  }

  function field(id, label, attrs) {
    var input = el('input', Object.assign({ id: id, class: 'fp-input', required: true }, attrs));
    return { input: input, row: el('div', { class: 'fp-field' }, [el('label', { for: id, text: label }), input]) };
  }

  function mount(box, options) {
    var opts = options || {};
    var state = { resetId: '', token: '', username: opts.username || '', email: opts.email || '', until: 0, timer: 0 };

    var CHECK_SVG = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m5.5 12.5 4.3 4.3L18.5 8"></path></svg>';
    var BACK_SVG = '<svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M14.5 5.5 8 12l6.5 6.5"></path></svg>';

    function makeProg(step) {
      var wrap = el('div', { class: 'fp-prog', 'aria-hidden': 'true' });
      for (var i = 1; i <= 3; i++) {
        wrap.appendChild(el('i', { class: i < step ? 'd' : (i === step ? 'on' : '') }));
      }
      wrap.appendChild(el('span', { text: 'Step ' + step + ' of 3' }));
      return wrap;
    }

    function screen(title, lead, fields, submitLabel, onSubmit, extra, stepNum, backFn) {
      clearInterval(state.timer);
      box.textContent = '';
      var backBtn = el('button', { type: 'button', class: 'fp-mob-back', 'aria-label': 'Back', onclick: function () {
        clearInterval(state.timer);
        if (backFn) backFn();
        else if (opts.onCancel) opts.onCancel();
      } });
      backBtn.innerHTML = BACK_SVG;
      var mobHead = el('div', { class: 'fp-mob-hd' }, [backBtn, el('h2', { text: 'Forgot password' })]);
      var error = el('div', { class: 'fp-error', role: 'alert', hidden: true });
      var button = el('button', { type: 'submit', class: 'fp-main', text: submitLabel });
      var form = el('form', { class: 'fp-form', novalidate: true }, [
        mobHead,
        stepNum ? makeProg(stepNum) : null,
        el('h2', { class: 'fp-title', text: title }), el('p', { class: 'fp-lead', text: lead }), error
      ].concat(fields.map(function (f) { return f.row || f; }), [button, extra || null]));
      form.addEventListener('submit', function (e) {
        e.preventDefault();
        error.hidden = true;
        button.disabled = true;
        button.textContent = 'Please wait…';
        Promise.resolve().then(onSubmit).catch(function (err) {
          error.textContent = err.message;
          error.hidden = false;
        }).then(function () {
          button.disabled = false;
          button.textContent = submitLabel;
        });
      });
      box.appendChild(form);
      var first = fields.find(function (f) { return f.input && !f.input.value; });
      if (first) first.input.focus();
    }

    function back(label) {
      return el('button', { type: 'button', class: 'fp-link', text: label || 'Back to sign in', onclick: function () { clearInterval(state.timer); if (opts.onCancel) opts.onCancel(); } });
    }

    function send() {
      return post('start', { username: state.username, email: state.email }).then(function (res) {
        state.resetId = res.data.resetId;
        state.minutes = res.data.minutes;
        stepCode();
      });
    }

    function stepWho() {
      var user = field('fp-user', 'Username', { type: 'text', autocomplete: 'username', maxlength: 120, value: state.username });
      var mail = field('fp-mail', 'Email on your account', { type: 'email', autocomplete: 'email', maxlength: 254, value: state.email });
      screen('Which account is it?', 'We send a 6-digit code to the email saved on your account.', [user, mail], 'Send the code', function () {
        state.username = user.input.value.trim();
        state.email = mail.input.value.trim();
        if (!state.username || !state.email) throw new Error('Enter your username and email.');
        return send();
      }, back(opts.cancelLabel), 1, opts.onCancel);
    }

    function stepCode() {
      var codeInput = el('input', { id: 'fp-code', type: 'text', inputmode: 'numeric', autocomplete: 'one-time-code', maxlength: 6, class: 'fp-input fp-code', placeholder: '••••••', required: true });
      var boxes = el('div', { class: 'fp-otp-boxes', 'aria-hidden': 'true' });
      var boxEls = [];
      for (var bi = 0; bi < 6; bi++) {
        var sp = el('span', { class: bi === 0 ? 'on' : '' });
        boxEls.push(sp);
        boxes.appendChild(sp);
      }
      function syncBoxes() {
        var v = codeInput.value;
        boxEls.forEach(function (sp, idx) {
          sp.textContent = v[idx] || '';
          sp.className = v[idx] ? 'f' : (idx === v.length ? 'on' : '');
        });
      }
      codeInput.addEventListener('input', function () {
        codeInput.value = codeInput.value.replace(/\D/g, '').slice(0, 6);
        syncBoxes();
      });
      var otpWrap = el('div', { class: 'fp-otp-wrap' }, [codeInput, boxes]);
      var code = { input: codeInput, row: el('div', { class: 'fp-field' }, [el('label', { for: 'fp-code', text: '6-digit code' }), otpWrap]) };
      var again = el('button', { type: 'button', class: 'fp-link', disabled: true });
      again.addEventListener('click', function () {
        again.disabled = true;
        send().catch(function (err) { again.textContent = err.message; });
      });
      var tip = el('div', { class: 'fp-tip-box' });
      tip.appendChild(el('b', { text: 'No email? ' }));
      tip.appendChild(document.createTextNode('Look in spam, or ask your department office which email is saved.'));
      screen('Check your email', 'If the username and email belong together, a code is on its way. It works for ' + (state.minutes || 10) + ' minutes.',
        [code, tip], 'Check the code', function () {
          if (code.input.value.length !== 6) throw new Error('Enter all 6 digits.');
          return post('verify', { resetId: state.resetId, code: code.input.value }).then(function (res) {
            state.token = res.data.token;
            stepPassword();
          });
        }, el('div', { class: 'fp-links' }, [again, back(opts.cancelLabel)]), 2, stepWho);
      state.until = Date.now() + 60000;
      function tick() {
        var left = Math.ceil((state.until - Date.now()) / 1000);
        again.disabled = left > 0;
        again.textContent = left > 0 ? 'New code in ' + left + ' s' : 'Send a new code';
        if (left <= 0) clearInterval(state.timer);
      }
      tick();
      state.timer = setInterval(tick, 1000);
    }

    function stepPassword() {
      var next = field('fp-new', 'New password', { type: 'password', autocomplete: 'new-password', maxlength: 72 });
      var again = field('fp-again', 'New password again', { type: 'password', autocomplete: 'new-password', maxlength: 72 });
      var ruleSpecs = [
        ['8 characters', function (v) { return v.length >= 8; }],
        ['Capital letter', function (v) { return /[A-Z]/.test(v); }],
        ['Small letter', function (v) { return /[a-z]/.test(v); }],
        ['Number', function (v) { return /\d/.test(v); }],
        ['Symbol', function (v) { return /[^A-Za-z0-9]/.test(v); }]
      ];
      var rulesList = el('ul', { class: 'fp-rules', 'aria-label': 'Password strength progress' });
      var ruleItems = ruleSpecs.map(function (spec) {
        var li = el('li');
        li.innerHTML = CHECK_SVG;
        li.appendChild(document.createTextNode(spec[0]));
        rulesList.appendChild(li);
        return { el: li, test: spec[1] };
      });
      var sameNote = el('p', { class: 'fp-same', 'aria-live': 'polite' });
      function syncProgress() {
        var v = next.input.value;
        var v2 = again.input.value;
        // Chips show progress only — never disable the Save button (server enforces policy).
        ruleItems.forEach(function (r) { r.el.classList.toggle('ok', r.test(v)); });
        if (!v2) { sameNote.textContent = ''; }
        else if (v === v2) { sameNote.textContent = 'Both are the same'; sameNote.style.color = '#1b5e20'; }
        else { sameNote.textContent = 'The two passwords are not the same yet'; sameNote.style.color = '#b42318'; }
      }
      next.input.addEventListener('input', syncProgress);
      again.input.addEventListener('input', syncProgress);
      var show = el('input', { type: 'checkbox', id: 'fp-show' });
      show.addEventListener('change', function () { next.input.type = again.input.type = show.checked ? 'text' : 'password'; });
      screen('Choose a new password', 'Pick one you have not used on Muster before.',
        [next, rulesList, again, sameNote, el('label', { class: 'fp-check', for: 'fp-show' }, [el('span', { text: 'Show password' }), show])], 'Save the new password', function () {
          if (next.input.value !== again.input.value) throw new Error('The two passwords are not the same.');
          return post('finish', { resetId: state.resetId, token: state.token, newPassword: next.input.value }).then(function (res) {
            box.textContent = '';
            if (opts.onDone) opts.onDone(res.message, state.username);
          });
        }, back(opts.cancelLabel), 3, opts.onCancel);
    }

    if (opts.username && opts.email && opts.auto) {
      screen('Email me a code', 'We send a 6-digit code to ' + opts.email + '.', [], 'Send the code', send, back(opts.cancelLabel));
    } else stepWho();
  }

  /** The same steps in a popup, for someone who is signed in. Every session ends when the password changes. */
  function openDialog(options) {
    var opts = options || {};
    var dialog = el('dialog', { class: 'fp-dialog', 'aria-label': 'Forgot password' });
    var box = el('div');
    dialog.appendChild(box);
    document.body.appendChild(dialog);
    dialog.addEventListener('close', function () { dialog.remove(); });
    if (!opts.email) {
      box.appendChild(el('h2', { class: 'fp-title', text: 'No email on your account' }));
      box.appendChild(el('p', { class: 'fp-lead', text: 'We send the code by email. Ask your department office to add your email address first.' }));
      box.appendChild(el('button', { type: 'button', class: 'fp-main', text: 'Close', onclick: function () { dialog.close(); } }));
    } else {
      mount(box, {
        username: opts.username, email: opts.email, auto: true, cancelLabel: 'Cancel',
        onCancel: function () { dialog.close(); },
        onDone: function (message) {
          box.appendChild(el('h2', { class: 'fp-title', text: 'Password changed' }));
          box.appendChild(el('p', { class: 'fp-lead', text: message }));
          setTimeout(function () { if (typeof window.doLogout === 'function') window.doLogout('password_change'); else window.location.href = '/signin'; }, 2000);
        }
      });
    }
    dialog.showModal();
  }

  window.MusterForgotPw = { mount: mount, openDialog: openDialog };
})(window, document);
