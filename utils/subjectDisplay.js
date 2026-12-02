/**
 * utils/subjectDisplay.js
 *
 * Subject & Teacher display formatting utility (Rule STF-1, PER-11).
 * Whenever a blended course has two teachers, formats output as:
 *   "Teacher A · Teacher B (lab)"
 */

'use strict';

function getTeacherName(teacher) {
  if (!teacher) return '';
  if (typeof teacher === 'string') return teacher.trim();
  return (teacher.fullName || teacher.name || teacher.teacherName || teacher.username || '').trim();
}

/**
 * Formats subject teacher display string.
 *
 * @param {Object|string} subject - Subject object or subject code/name
 * @param {Array|Object|string} teachers - Array of [theoryTeacher, labTeacher] OR { theory, lab } OR single teacher
 * @returns {string} Formatted display string, e.g. "Teacher A · Teacher B (lab)"
 */
function formatSubjectTeacherDisplay(subject, teachers) {
  if (!teachers) return '';

  const isBlend = typeof subject === 'object' && subject !== null
    ? Boolean(subject.isBlend || subject.component === 'both')
    : false;

  let theoryName = '';
  let labName = '';

  if (Array.isArray(teachers)) {
    if (teachers.length >= 2 && isBlend) {
      theoryName = getTeacherName(teachers[0]);
      labName = getTeacherName(teachers[1]);
    } else if (teachers.length > 0) {
      return getTeacherName(teachers[0]);
    } else {
      return '';
    }
  } else if (typeof teachers === 'object') {
    if (teachers.theory || teachers.lab) {
      theoryName = getTeacherName(teachers.theory);
      labName = getTeacherName(teachers.lab);
    } else {
      return getTeacherName(teachers);
    }
  } else {
    return String(teachers).trim();
  }

  // If both theory and lab teachers are present
  if (theoryName && labName) {
    if (theoryName.toLowerCase() === labName.toLowerCase()) {
      return theoryName;
    }
    return `${theoryName} · ${labName} (lab)`;
  }

  if (theoryName) return theoryName;
  if (labName) return `${labName} (lab)`;
  return '';
}

module.exports = {
  formatSubjectTeacherDisplay,
  getTeacherName
};
