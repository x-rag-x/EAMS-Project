/**
 * scripts/migrateTerms.js
 *
 * Gives every batch its terms and every register, correction, timetable version, assignment, subject set and exam
 * the term it belongs to. Repairs the Sem IV registers that were saved as 5, by their class date.
 *
 * First enter the start date of every semester on Manage, Years, "Semester dates". No date is guessed.
 *
 * Usage:
 *   node scripts/migrateTerms.js            dry run: prints what it would change, writes nothing
 *   node scripts/migrateTerms.js --apply    takes a full backup, then writes
 */
const mongoose = require('mongoose');
const cfg = require('../config');
const { migrateTerms } = require('../services/terms/migrate');
const { toRoman } = require('../utils/semester');

const say = t => `${t.registers} registers, ${t.held} periods held, ${t.present} present`;

function print(report) {
  for (const b of report.batches) {
    console.log(`\n${b.batch}${b.current ? `, semester ${toRoman(b.current)}` : ''}`);
    b.problems.forEach(p => console.log(`  STOP  ${p}`));
    console.log(`  before        ${say(b.before)}`);
    for (const t of b.terms) {
      console.log(`  Sem ${toRoman(t.semester).padEnd(9)} ${say(t)}, from ${t.startDate}${t.endDate ? ` to ${t.endDate}` : ''}, ${t.status}${t.repaired ? `, ${t.repaired} saved with another semester` : ''}`);
    }
    if (b.after) console.log(`  after         ${say(b.after)}  ${b.equal ? 'EQUAL' : 'DIFFERENT'}`);
    if (b.correctionsWithoutTerm) console.log(`  ${b.correctionsWithoutTerm} corrections are older than the first term and stay without one`);
    if (b.tagged) console.log(`  tagged        ${Object.entries(b.tagged).map(([k, n]) => `${n} ${k}`).join(', ')}; ${b.results} final results`);
    if (b.unknownStudents) console.log(`  ${b.unknownStudents} students of old registers no longer exist and have no final result`);
    if (b.changed?.length) {
      console.log(`  ${b.changed.length} students get another percentage once attendance is counted by semester:`);
      b.changed.forEach(c => console.log(`    ${c.registerNo}  ${c.name}  ${c.before ?? 'no classes'} -> ${c.after ?? 'no classes'}`));
    }
  }
  report.problems.forEach(p => console.log(`\nSTOP  ${p}`));
  console.log(report.applied ? '\nApplied.' : '\nDry run, nothing was written.');
  console.log(report.ok ? 'All totals are equal.' : 'Not ready: correct the points marked STOP and run it again.');
}

async function main() {
  const apply = process.argv.includes('--apply');
  await mongoose.connect(cfg.MONGO_URI, { dbName: cfg.DB_NAME });
  const report = await migrateTerms({
    apply,
    backup: () => require('../services/backupRestoreService').createFullBackup({ user: { name: 'Term migration' }, kind: 'Before the term migration' })
  });
  print(report);
  await mongoose.disconnect();
  process.exit(report.ok ? 0 : 1);
}

if (require.main === module) {
  main().catch(err => { console.error(err); process.exit(1); });
}

module.exports = { print };
