/**
 * utils/fixedActivities.js
 * A department's fixed activities (Library, Mentoring, Placement training, ...), plan task 2.5
 * (rulebook PER-12, TIM-7, STF-13). Each has a short code, a name and an optional default teacher
 * and hall. Validated here so the department route stores only a clean list.
 */

'use strict';

const OBJECT_ID = /^[0-9a-f]{24}$/i;

function optionalId(value, label) {
  if (value === null || value === undefined || value === '') return null;
  const s = String(value);
  if (!OBJECT_ID.test(s)) throw new Error(`Fixed activity ${label} is not a valid id`);
  return s;
}

/**
 * @param {Array} list  [{ code, name, defaultTeacherId?, defaultRoomId? }]
 * @returns {Array} the cleaned list (codes upper-cased, ids as strings or null)
 * @throws {Error} with a message the route returns as a 400
 */
function sanitizeFixedActivities(list) {
  if (!Array.isArray(list)) throw new Error('Fixed activities must be a list');
  if (list.length > 30) throw new Error('A department can have at most 30 fixed activities');
  const seen = new Set();
  return list.map((raw, i) => {
    const row = raw && typeof raw === 'object' ? raw : {};
    const code = String(row.code || '').trim().toUpperCase();
    const name = String(row.name || '').trim();
    if (!code) throw new Error(`Fixed activity ${i + 1} needs a code`);
    if (code.length > 12) throw new Error(`Fixed activity code "${code}" is longer than 12 characters`);
    if (!name) throw new Error(`Fixed activity ${code} needs a name`);
    if (seen.has(code)) throw new Error(`Duplicate fixed activity code "${code}"`);
    seen.add(code);
    return {
      code,
      name: name.slice(0, 80),
      defaultTeacherId: optionalId(row.defaultTeacherId, 'teacher'),
      defaultRoomId: optionalId(row.defaultRoomId, 'hall')
    };
  });
}

module.exports = { sanitizeFixedActivities };
