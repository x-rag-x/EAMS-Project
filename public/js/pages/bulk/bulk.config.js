/**
 * bulk.config.js
 * Steps, stages and plain-wording status labels for the Bulk imports page (PROMPT §3, §6).
 */
(function (root) {
  'use strict';
  root.Bulk = root.Bulk || {};

  // Type tiles: tone class for .tic/.tpick, icon name from bulk.icons.js
  var TYPES = {
    dept:    { key: 'dept', label: 'Departments', singular: 'Department', icon: 'dept', tone: 't-dept', needsVerification: false, desc: 'Academic and service departments' },
    teacher: { key: 'teacher', label: 'Teachers', singular: 'Teacher', icon: 'teacher', tone: 't-tea', needsVerification: true, desc: 'Staff accounts with designations' },
    class:   { key: 'class', label: 'Classes', singular: 'Class', icon: 'class', tone: 't-cls', needsVerification: false, desc: 'Class sections, semesters and batches' },
    subject: { key: 'subject', label: 'Subjects', singular: 'Subject', icon: 'subject', tone: 't-sub', needsVerification: false, desc: 'Subjects with codes and credits' },
    student: { key: 'student', label: 'Students', singular: 'Student', icon: 'student', tone: 't-stu', needsVerification: true, desc: 'Student accounts for a class' }
  };

  // The six steps in the top bar. Departments, classes and subjects have no Verify step;
  // a Sudo Admin's own import ('direct' flow) skips both approval steps.
  var STEPS = [
    { key: 'file', label: 'Class & file' },
    { key: 'checks', label: 'Checks' },
    { key: 'approval', label: 'Sudo approval' },
    { key: 'verify', label: 'Verify' },
    { key: 'final', label: 'Final approval' },
    { key: 'done', label: 'Done' }
  ];

  /** Stage key for a batch status: file | checks | approval | verify | final | done */
  function stageKey(batch) {
    var s = batch.status;
    if (s === 'draft' || s === 'uploading') return 'file';
    if (s === 'processing' || s === 'staged' || s === 'skipped_resolved') return 'checks';
    if (s === 'pending_sudo_initial') return 'approval';
    if (s === 'sudo_initial_approved' || s === 'verifying') return 'verify';
    if (s === 'verified_all' || s === 'pending_final_approval' || s === 'committing') return 'final';
    if (s === 'committed') return 'done';
    if (s === 'failed') return (batch.progress && batch.progress.jobKind === 'commit') ? 'final' : 'checks';
    return 'checks';
  }

  function stepsFor(batch) {
    var noVerify = !TYPES[batch.type] || !TYPES[batch.type].needsVerification;
    var direct = batch.flow === 'direct';
    return STEPS.filter(function (st) {
      if (st.key === 'verify' && noVerify) return false;
      if ((st.key === 'approval' || st.key === 'final') && direct) return false;
      return true;
    });
  }

  /** { steps, index } for the compact tracker */
  function stageFor(batch) {
    var steps = stepsFor(batch);
    var key = stageKey(batch);
    var idx = steps.findIndex(function (st) { return st.key === key; });
    if (idx < 0) {
      // e.g. a direct import in 'verify' with no Verify step: show the nearest earlier step
      var order = STEPS.map(function (x) { return x.key; });
      var want = order.indexOf(key);
      idx = 0;
      steps.forEach(function (st, i) { if (order.indexOf(st.key) <= want) idx = i; });
    }
    return { steps: steps, index: idx };
  }

  /**
   * Sidebar status text and dot class (PROMPT §6). Sudo Admins see "Needs your approval" / "Ready to finalize".
   */
  function statusLabel(batch, role) {
    var s = batch.status;
    var sudo = role === 'sudo';
    if (s === 'draft' || s === 'uploading') return ['Waiting for the file', 'dot'];
    if (s === 'processing') return ['Checking the file', 'dot run'];
    if (s === 'staged' || s === 'skipped_resolved') return ['Fixing problems', 'dot amb'];
    if (s === 'pending_sudo_initial') return sudo ? ['Needs your approval', 'dot amb'] : ['Waiting for Sudo Admin', 'dot vio'];
    if (s === 'sudo_initial_approved' || s === 'verifying') {
      var total = batch.eligibleCount || 0;
      return ['Verifying · ' + (batch.verifiedCount || 0) + ' of ' + total, 'dot blu'];
    }
    if (s === 'verified_all' || s === 'pending_final_approval') return sudo ? ['Ready to finalize', 'dot vio'] : ['Waiting for final approval', 'dot vio'];
    if (s === 'committing') return ['Finalizing', 'dot run'];
    if (s === 'committed') return ['Done', 'dot grn'];
    if (s === 'failed') return ['Stopped by an error', 'dot red'];
    if (s === 'rejected') return ['Rejected', 'dot red'];
    if (s === 'cancelled') return ['Cancelled', 'dot'];
    return [s, 'dot'];
  }

  /** Status pill on the advisor's class cards and the window's section table */
  function classPill(status) {
    if (!status || status === 'none') return ['Not imported yet', ''];
    if (status === 'committed') return ['Done', 'done'];
    if (status === 'pending_sudo_initial') return ['Waiting for Sudo Admin', 'fin'];
    if (status === 'verified_all' || status === 'pending_final_approval' || status === 'committing') return ['Waiting for final approval', 'fin'];
    if (status === 'sudo_initial_approved' || status === 'verifying') return ['Verifying', 'run2'];
    if (status === 'staged' || status === 'skipped_resolved') return ['Fixing problems', 'run2'];
    if (status === 'processing') return ['Checking the file', 'run2'];
    if (status === 'failed') return ['Stopped by an error', 'run2'];
    return ['Waiting for the file', 'run2'];
  }

  // Chat role tags (PROMPT §4 Transcript)
  var ROLE_TAGS = {
    advisor: ['Class advisor', ''],
    verifier: ['Helping verify', ' help'],
    chat: ['In the chat', ' help'],
    sudo: ['Sudo Admin', ' sudo'],
    super: ['Super Admin', ' sudo'],
    viewer: ['Reading', ' help'],
    system: ['', '']
  };

  // Avatar tones (t1..t6 in the design), picked by name
  function tone(name) {
    var s = String(name || '');
    var h = 0;
    for (var i = 0; i < s.length; i++) h = (h * 31 + s.charCodeAt(i)) >>> 0;
    return 't' + ((h % 6) + 1);
  }

  var FIELD_LABELS = {
    fullName: 'Full name', registerNo: 'Register number', rollNo: 'Roll number', trackId: 'Track ID', gender: 'Gender', residency: 'Residency',
    admissionType: 'Admission', courseType: 'Course', email: 'Email', username: 'Username', batch: 'Batch',
    academicYear: 'Academic year', branch: 'Branch', name: 'Name', employeeNo: 'Employee number', designation: 'Designation'
  };

  root.Bulk.config = {
    TYPES: TYPES,
    STEPS: STEPS,
    stageKey: stageKey,
    stepsFor: stepsFor,
    stageFor: stageFor,
    statusLabel: statusLabel,
    classPill: classPill,
    ROLE_TAGS: ROLE_TAGS,
    FIELD_LABELS: FIELD_LABELS,
    tone: tone
  };
})(window);
