/**
 * scripts/migrateSlotIds.js
 *
 * Migration tool for Phase 2 · 2.4:
 * - Fills subjectId, teacherId, roomId by name
 * - Derives kind from span, type, and combined fields
 * - Reads drafts from WorkspaceClassDraft.grid and production from SectionTimetable.slots
 * - Resets its changed flag per slot
 * - Runs dry by default (pass --apply to execute updates)
 * - Writes a report of every name it could not match
 *
 * Usage:
 *   node scripts/migrateSlotIds.js          # Dry run (audit only)
 *   node scripts/migrateSlotIds.js --apply  # Execute live DB updates
 */

const mongoose = require('mongoose');
const M = require('../models');
const cfg = require('../config');

function normalizeName(str) {
  return String(str || '').trim().toLowerCase();
}

function processSlot(slot, subjectMap, teacherMap, roomMap) {
  let changed = false;
  const unmatched = { subject: null, teacher: null, room: null };

  // 1. Resolve subjectId
  if (!slot.subjectId && slot.subject) {
    const sKey = normalizeName(slot.subject);
    const sDoc = subjectMap.get(sKey);
    if (sDoc) {
      slot.subjectId = sDoc._id;
      changed = true;
    } else {
      unmatched.subject = slot.subject;
    }
  }

  // 2. Resolve teacherId
  if (!slot.teacherId && slot.teacher) {
    const tKey = normalizeName(slot.teacher);
    const tDoc = teacherMap.get(tKey);
    if (tDoc) {
      slot.teacherId = tDoc._id;
      if (!slot.teacherTrackId && tDoc.trackId) {
        slot.teacherTrackId = tDoc.trackId;
      }
      changed = true;
    } else {
      unmatched.teacher = slot.teacher;
    }
  }

  // 3. Resolve roomId
  if (!slot.roomId && (slot.room || slot.hallNo)) {
    const rKey = normalizeName(slot.room || slot.hallNo);
    const rDoc = roomMap.get(rKey);
    if (rDoc) {
      slot.roomId = rDoc._id;
      changed = true;
    } else {
      unmatched.room = slot.room || slot.hallNo;
    }
  }

  // 4. Derive kind from span, type, and combined fields
  if (!slot.kind) {
    const isComb = (Array.isArray(slot.combinedWith) && slot.combinedWith.length > 0) ||
                   Boolean(slot.combinedGroupId || slot.combinedSessionId || slot.combinedId || slot.type === 'Combined');
    const isLab = Boolean(slot.isLab || slot.type === 'Lab');
    const span = Number(slot.span ?? slot.duration ?? 1) || 1;

    let derivedKind = 'single';
    if (isComb) {
      derivedKind = 'combined';
    } else if (isLab || span === 3) {
      derivedKind = 'lab';
    } else if (span === 2 || slot.type === 'Double') {
      derivedKind = 'double';
    } else if (slot.type === 'activity' || slot.activityId || slot.activityLabel) {
      derivedKind = 'activity';
    }

    slot.kind = derivedKind;
    changed = true;
  }

  return { changed, unmatched };
}

async function run() {
  const isApply = process.argv.includes('--apply');
  const uriArg = process.argv.find(a => a.startsWith('--uri='));
  const mongoUri = (uriArg ? uriArg.slice(6) : null) || cfg.MONGO_URI || process.env.MONGO_URI || 'mongodb://localhost:27017/eams';

  console.log('====================================================');
  console.log('  EAMS Slot IDs & Kind Migration Tool (Phase 2 · 2.4)');
  console.log(`  Mode: ${isApply ? '🚀 APPLY (Live DB Updates)' : '🔍 DRY RUN (Audit Only — pass --apply to write)'}`);
  console.log('====================================================\n');

  try {
    // Same database as the server (config/db.js uses cfg.DB_NAME); without it Mongo falls back to "test".
    await mongoose.connect(mongoUri, cfg.DB_NAME ? { dbName: cfg.DB_NAME } : {});
    console.log('✓ Connected to MongoDB.\n');

    // ── Build Subject Lookup Map ──
    const subjects = await M.Subject.find().lean();
    const subjectMap = new Map();
    subjects.forEach(s => {
      if (s.name) subjectMap.set(normalizeName(s.name), s);
      if (s.code) subjectMap.set(normalizeName(s.code), s);
      if (s.courseCode) subjectMap.set(normalizeName(s.courseCode), s);
      if (s.shortForm) subjectMap.set(normalizeName(s.shortForm), s);
      if (s.shortName) subjectMap.set(normalizeName(s.shortName), s);
      if (s.subjectCode) subjectMap.set(normalizeName(s.subjectCode), s);
      if (s.code && s.shortName) {
        subjectMap.set(normalizeName(`${s.code} ${s.shortName}`), s);
        subjectMap.set(normalizeName(`${s.code} - ${s.shortName}`), s);
      }
      if (s.courseCode && s.shortForm) {
        subjectMap.set(normalizeName(`${s.courseCode} ${s.shortForm}`), s);
      }
    });
    console.log(`Indexed ${subjects.length} subjects.`);

    // ── Build Teacher Lookup Map ──
    const teachers = await M.Teacher.find().lean();
    const teacherMap = new Map();
    teachers.forEach(t => {
      if (t.fullName) teacherMap.set(normalizeName(t.fullName), t);
      if (t.name) teacherMap.set(normalizeName(t.name), t);
      if (t.username) teacherMap.set(normalizeName(t.username), t);
      const combined = `${t.firstName || ''} ${t.lastName || ''}`.trim();
      if (combined) teacherMap.set(normalizeName(combined), t);
      if (t.trackId) teacherMap.set(normalizeName(t.trackId), t);
    });
    console.log(`Indexed ${teachers.length} teachers.`);

    // ── Build Room Lookup Map ──
    const rooms = await M.Room.find().lean();
    const roomMap = new Map();
    rooms.forEach(r => {
      if (r.hallNo) roomMap.set(normalizeName(r.hallNo), r);
      if (r.name) roomMap.set(normalizeName(r.name), r);
      if (r.hallNo && r.name) {
        roomMap.set(normalizeName(`${r.hallNo} ${r.name}`), r);
      }
    });
    console.log(`Indexed ${rooms.length} rooms.\n`);

    const unmatchedSubjects = new Set();
    const unmatchedTeachers = new Set();
    const unmatchedRooms = new Set();

    let draftSlotsUpdated = 0;
    let prodSlotsUpdated = 0;

    // ── 1. WorkspaceClassDraft.grid ──
    const drafts = await M.WorkspaceClassDraft.find();
    console.log(`Checking ${drafts.length} WorkspaceClassDraft record(s)...`);

    for (const draft of drafts) {
      if (!Array.isArray(draft.grid) || draft.grid.length === 0) continue;
      let draftChanged = false;

      for (const slot of draft.grid) {
        const { changed, unmatched } = processSlot(slot, subjectMap, teacherMap, roomMap);
        if (changed) {
          draftChanged = true;
          draftSlotsUpdated++;
        }
        if (unmatched.subject) unmatchedSubjects.add(unmatched.subject);
        if (unmatched.teacher) unmatchedTeachers.add(unmatched.teacher);
        if (unmatched.room) unmatchedRooms.add(unmatched.room);
      }

      if (draftChanged && isApply) {
        draft.markModified('grid');
        await draft.save();
      }
    }

    // ── 2. SectionTimetable.slots ──
    const prodTables = await M.SectionTimetable.find();
    console.log(`Checking ${prodTables.length} SectionTimetable record(s)...`);

    for (const table of prodTables) {
      const rawSlots = table.slots || {};
      let prodChanged = false;

      for (const [key, slot] of Object.entries(rawSlots)) {
        if (!slot || typeof slot !== 'object') continue;
        const { changed, unmatched } = processSlot(slot, subjectMap, teacherMap, roomMap);
        if (changed) {
          prodChanged = true;
          prodSlotsUpdated++;
        }
        if (unmatched.subject) unmatchedSubjects.add(unmatched.subject);
        if (unmatched.teacher) unmatchedTeachers.add(unmatched.teacher);
        if (unmatched.room) unmatchedRooms.add(unmatched.room);
      }

      if (prodChanged && isApply) {
        table.markModified('slots');
        await table.save();
      }
    }

    console.log('\n--- Migration Statistics ---');
    console.log(`Workspace Draft Slots Updated:   ${draftSlotsUpdated}`);
    console.log(`Production Section Slots Updated: ${prodSlotsUpdated}`);
    console.log(`Unmatched Subject Names:         ${unmatchedSubjects.size}`);
    console.log(`Unmatched Teacher Names:         ${unmatchedTeachers.size}`);
    console.log(`Unmatched Room Names:            ${unmatchedRooms.size}`);

    if (unmatchedSubjects.size > 0 || unmatchedTeachers.size > 0 || unmatchedRooms.size > 0) {
      console.log('\n--- Unmatched Report ---');
      if (unmatchedSubjects.size > 0) {
        console.log(`Unmatched Subjects (${unmatchedSubjects.size}):`);
        Array.from(unmatchedSubjects).slice(0, 25).forEach(s => console.log(` - "${s}"`));
        if (unmatchedSubjects.size > 25) console.log(`   ...and ${unmatchedSubjects.size - 25} more`);
      }
      if (unmatchedTeachers.size > 0) {
        console.log(`\nUnmatched Teachers (${unmatchedTeachers.size}):`);
        Array.from(unmatchedTeachers).slice(0, 25).forEach(t => console.log(` - "${t}"`));
        if (unmatchedTeachers.size > 25) console.log(`   ...and ${unmatchedTeachers.size - 25} more`);
      }
      if (unmatchedRooms.size > 0) {
        console.log(`\nUnmatched Rooms (${unmatchedRooms.size}):`);
        Array.from(unmatchedRooms).slice(0, 25).forEach(r => console.log(` - "${r}"`));
        if (unmatchedRooms.size > 25) console.log(`   ...and ${unmatchedRooms.size - 25} more`);
      }
    }

    if (isApply) {
      console.log('\n✓ Updates committed to MongoDB.');
    } else {
      console.log('\n[DRY RUN] Complete. No database modifications committed. Run with --apply to apply.');
    }

  } catch (err) {
    console.error('Slot migration failed:', err);
    process.exitCode = 1;
  } finally {
    await mongoose.disconnect();
    console.log('\n✓ Disconnected from MongoDB.');
  }
}

if (require.main === module) {
  run();
}

module.exports = {
  processSlot,
  run
};
