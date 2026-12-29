/**
 * public/js/shared/classPlan.shared.js
 * The popup where a HOD chooses the home hall and the class reps of a class for its next semester, and an advisor the
 * reps. Used on the HOD desk, on My classes and on Manage, Years. The running semester keeps its own.
 *
 *   MusterClassPlan.open(classId, { onSaved: function () {} })
 */
(function (w) {
  'use strict';

  var ID = 'class-plan-bg';
  var ROMAN = ['', 'I', 'II', 'III', 'IV', 'V', 'VI', 'VII', 'VIII'];
  var esc = function (v) { return w.escapeHtml(v == null ? '' : String(v)); };
  var current = null;

  function shell() {
    var bg = document.getElementById(ID);
    if (bg) return bg;
    document.body.insertAdjacentHTML('beforeend', '<div class="modal-bg" id="' + ID + '" data-pop="md"><div class="modal" role="dialog" aria-modal="true" aria-labelledby="class-plan-title">' +
      '<div class="modal-hd"><div><h2 class="modal-title" id="class-plan-title">Next semester</h2><p class="modal-sub" id="class-plan-sub"></p></div><button type="button" class="modal-close" data-plan-close aria-label="Close dialog">×</button></div>' +
      '<div class="modal-body" id="class-plan-body"></div>' +
      '<div class="modal-ft"><button type="button" class="btn-out" data-plan-close>Cancel</button><button type="button" class="btn-pri" data-plan-save>Save</button></div></div></div>');
    bg = document.getElementById(ID);
    bg.addEventListener('click', function (event) {
      if (event.target.closest('[data-plan-close]')) w.closeModal(ID);
      else if (event.target.closest('[data-plan-save]')) save(event.target.closest('[data-plan-save]'));
    });
    return bg;
  }

  function hallField(d) {
    if (!d.rights.hall) return '';
    return '<div class="fg"><label for="class-plan-hall">Home hall</label><select id="class-plan-hall" data-no-draft><option value="">Not chosen</option>' + d.rooms.map(function (r) {
      var note = [r.capacity ? r.capacity + ' seats' : '', r.chosenBy ? 'chosen by ' + r.chosenBy : ''].filter(Boolean).join(', ');
      return '<option value="' + esc(r.id) + '"' + (r.id === d.plan.roomId ? ' selected' : '') + '>' + esc(r.hallNo) + (note ? ' (' + esc(note) + ')' : '') + '</option>';
    }).join('') + '</select><p class="mp-text" style="font-size:12.5px;margin-top:6px;">' + (d.hallNow ? 'Now in ' + esc(d.hallNow) + '.' : 'No home hall now.') + '</p></div>';
  }
  function repField(d, i, label) {
    var chosen = d.plan.repTrackIds[i] || '';
    return '<div class="fg"><label for="class-plan-rep' + i + '">' + label + '</label><select id="class-plan-rep' + i + '" data-no-draft><option value="">Not chosen</option>' + d.students.map(function (s) {
      return '<option value="' + esc(s.trackId) + '"' + (s.trackId === chosen ? ' selected' : '') + '>' + esc(s.name + (s.registerNo ? ', ' + s.registerNo : '')) + '</option>';
    }).join('') + '</select></div>';
  }

  function draw(d) {
    document.getElementById('class-plan-title').textContent = d.name + ', semester ' + ROMAN[d.semester];
    document.getElementById('class-plan-sub').textContent = 'From ' + new Date(d.startDate + 'T00:00:00Z').toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' }) + '. Until then nothing changes.';
    document.getElementById('class-plan-body').innerHTML = hallField(d) + '<div class="mp-two">' + repField(d, 0, 'First class rep') + repField(d, 1, 'Second class rep') + '</div>' +
      (d.students.length ? '' : '<p class="mp-note warn">This class has no students yet.</p>');
  }

  function save(button) {
    var reps = [0, 1].map(function (i) { return document.getElementById('class-plan-rep' + i).value; }).filter(Boolean);
    if (reps.length === 2 && reps[0] === reps[1]) { w.dbToast('Choose two different students', 'warn'); return; }
    var hall = document.getElementById('class-plan-hall');
    var body = { repTrackIds: reps };
    if (hall) body.roomId = hall.value;
    var done = current.onSaved;
    w.withBtn(button, { busy: 'Saving…', done: 'Saved' }, function () { return w.apiCall('PUT', '/class-terms/' + encodeURIComponent(current.id) + '/plan', body); })
      .then(function (res) {
        if (!res) return;
        w.closeModal(ID);
        if (done) done();
      }).catch(function (err) { w.dbToast('The choice was not saved', 'error', err); });
  }

  function open(classId, options) {
    current = { id: classId, onSaved: options && options.onSaved };
    return w.apiCall('GET', '/class-terms/' + encodeURIComponent(classId) + '/plan').then(function (res) {
      shell();
      draw(res.data);
      w.openModal(ID);
    }).catch(function (err) { w.dbToast('The next semester of this class could not be opened', 'error', err); });
  }

  w.MusterClassPlan = { open: open };
})(window);
