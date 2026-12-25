
async function migrateDateFields() {
  // Migrations deprecated: All dates are stored as standard Date objects in database
  return;
}

async function migrateCredentials(options) {
  const { migratePasswords } = require('../scripts/migratePasswords');
  return migratePasswords(options);
}

async function verifyCredentialMigration() {
  const { verifyCredentialMigration: verify } = require('../scripts/migratePasswords');
  return verify();
}

module.exports = {
  migrateDateFields,
  migrateCredentials,
  verifyCredentialMigration,
};
