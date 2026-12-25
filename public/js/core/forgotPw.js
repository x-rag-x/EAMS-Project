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

    function screen(title, lead, fields, submitLabel, onSubmit, extra) {
      clearInterval(state.timer);
      box.textContent = '';
      var error = el('div', { class: 'fp-error', role: 'alert', hidden: true });
      var button = el('button', { type: 'submit', class: 'fp-main', text: submitLabel });
      var form = el('form', { class: 'fp-form', novalidate: true }, [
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
      screen('Forgot your password?', 'We send a 6-digit code to the email saved on your account.', [user, mail], 'Send the code', function () {
        state.username = user.input.value.trim();
        state.email = mail.input.value.trim();
        if (!state.username || !state.email) throw new Error('Enter your username and email.');
        return send();
      }, back(opts.cancelLabel));
    }

    function stepCode() {
      var code = field('fp-code', '6-digit code', { type: 'text', inputmode: 'numeric', autocomplete: 'one-time-code', maxlength: 6, class: 'fp-input fp-code', placeholder: '••••••' });
      code.input.addEventListener('input', function () { code.input.value = code.input.value.replace(/\D/g, '').slice(0, 6); });
      var again = el('button', { type: 'button', class: 'fp-link', disabled: true });
      again.addEventListener('click', function () {
        again.disabled = true;
        send().catch(function (err) { again.textContent = err.message; });
      });
      screen('Check your email', 'If the username and email belong together, a code is on its way. It works for ' + (state.minutes || 10) + ' minutes. No email? Look in spam, or ask your department office which email is saved.',
        [code], 'Check the code', function () {
          if (code.input.value.length !== 6) throw new Error('Enter all 6 digits.');
          return post('verify', { resetId: state.resetId, code: code.input.value }).then(function (res) {
            state.token = res.data.token;
            stepPassword();
          });
        }, el('div', { class: 'fp-links' }, [again, back(opts.cancelLabel)]));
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
      var show = el('input', { type: 'checkbox', id: 'fp-show' });
      show.addEventListener('change', function () { next.input.type = again.input.type = show.checked ? 'text' : 'password'; });
      screen('Choose a new password', 'Use at least 8 characters with a capital letter, a small letter, a number and a symbol.',
        [next, again, el('label', { class: 'fp-check', for: 'fp-show' }, [show, el('span', { text: 'Show password' })])], 'Save the new password', function () {
          if (next.input.value !== again.input.value) throw new Error('The two passwords are not the same.');
          return post('finish', { resetId: state.resetId, token: state.token, newPassword: next.input.value }).then(function (res) {
            box.textContent = '';
            if (opts.onDone) opts.onDone(res.message, state.username);
          });
        }, back(opts.cancelLabel));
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
