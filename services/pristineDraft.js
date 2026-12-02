/**
 * services/pristineDraft.js
 * Draft content checks with no dependencies, so any reader (effective timetable, rule checks, Autogen
 * snapshot, services/devDrafts.js) can use them without a require cycle.
 */

'use strict';

const TTBlocks = require('../utils/spanBlocks');

const blocksIn = draft => TTBlocks.blocksOf((draft && draft.grid) || []);

const isEmptyDraft = draft => blocksIn(draft).length === 0;

/**
 * A draft that was created empty and never edited. It shows as empty when opened, but it does not
 * stand in for the class's Production when other classes are checked against it (ENV-8, ENV-10).
 */
function isPristineDraft(draft) {
  return Boolean(draft && draft.startedEmpty === true && Number(draft.revision || 1) <= 1 && isEmptyDraft(draft));
}

module.exports = { blocksIn, isEmptyDraft, isPristineDraft };
