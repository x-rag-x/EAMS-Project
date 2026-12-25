// Database and server runtime configuration

require('dotenv').config();
const crypto = require('crypto');
const os = require('os');

// Treat development as an explicit opt-in; default to production
const isExplicitDev = process.env.NODE_ENV === 'development';
const isTest = process.env.NODE_ENV === 'test';
const nodeEnv = (isExplicitDev || isTest) ? (process.env.NODE_ENV) : (process.env.NODE_ENV || 'production');
process.env.NODE_ENV = nodeEnv;

// Mandatory security and connection invariants: refuse to start if any core secret/connection is missing
const REQUIRED_ENV_VARS = [
  'JWT_SECRET',
  'LOG_ENCRYPTION_KEY',
  'SCRATCHPAD_KEY',
  'QRID_ENCRYPTION_KEY',
  'SID_ENCRYPTION_KEY',
  'MONGO_URI',
];

const missingEnvVars = REQUIRED_ENV_VARS.filter(key => !process.env[key] || !process.env[key].trim());
if (missingEnvVars.length > 0) {
  const errorMsg = `[FATAL] Missing required environment variable(s): ${missingEnvVars.join(', ')}. Refusing to start server.`;
  console.error(errorMsg);
  throw new Error(errorMsg);
}

// L3: Enforce secret quality, minimum length (>= 32 chars), example rejection, and key separation in production
const INSECURE_SECRET_DEFAULTS = new Set([
  'dev-secret', 'secret', 'changeme', 'password', 'default', '123456', 'admin', 'jwt-secret', 'eams-admin@123',
  'your-secret-here', 'change-me', 'replace-me', 'sample-secret', 'test-secret', 'example-secret'
]);
function isWeakOrExampleSecret(val) {
  const s = String(val || '').trim();
  if (!s) return true;
  const lower = s.toLowerCase();
  if (INSECURE_SECRET_DEFAULTS.has(lower)) return true;
  if (/replace[_-]?with|your[_-]|changeme|placeholder|example[_-]?secret/i.test(lower)) return true;
  if (/^(.)\1{15,}$/.test(s)) return true;
  return false;
}

if (nodeEnv === 'production' || process.env.STRICT_PRODUCTION_SECRETS === 'true') {
  const secretsToCheck = ['JWT_SECRET', 'LOG_ENCRYPTION_KEY', 'SCRATCHPAD_KEY', 'QRID_ENCRYPTION_KEY', 'SID_ENCRYPTION_KEY'];
  for (const sName of secretsToCheck) {
    const rawVal = (process.env[sName] || '').trim();
    if (isWeakOrExampleSecret(rawVal)) {
      const errorMsg = `[FATAL] Insecure or example default detected for ${sName}. Refusing to start server.`;
      console.error(errorMsg);
      throw new Error(errorMsg);
    }
    if (rawVal.length < 32) {
      const errorMsg = `[FATAL] ${sName} must be at least 32 characters in production. Refusing to start server.`;
      console.error(errorMsg);
      throw new Error(errorMsg);
    }
  }
  const optionalSeparatedSecrets = ['BOARD_JWT_SECRET', 'BACKUP_ENCRYPTION_KEY', 'BACKUP_RECOVERY_KEY', 'BULK_SECRET_KEY'];
  for (const sName of optionalSeparatedSecrets) {
    const rawVal = (process.env[sName] || '').trim();
    if (!rawVal) continue;
    if (isWeakOrExampleSecret(rawVal) || rawVal.length < 32) {
      const errorMsg = `[FATAL] ${sName} is weak or shorter than 32 characters. Refusing to start server.`;
      console.error(errorMsg);
      throw new Error(errorMsg);
    }
    if (rawVal === process.env.JWT_SECRET.trim()) {
      const errorMsg = `[FATAL] ${sName} must not be identical to JWT_SECRET.`;
      console.error(errorMsg);
      throw new Error(errorMsg);
    }
  }
}

const boardJwtSecret = (process.env.BOARD_JWT_SECRET && process.env.BOARD_JWT_SECRET.trim())
  ? process.env.BOARD_JWT_SECRET.trim()
  : crypto.createHmac('sha256', process.env.JWT_SECRET)
      .update('eams:board-jwt-secret-v1')
      .digest('hex');

// N22: Remove the published fallback timetable share secret ('dev-secret-tt-links')
let ttLinkSecret = process.env.TT_LINK_SECRET;
if (!ttLinkSecret || !ttLinkSecret.trim()) {
  if (process.env.STRICT_PRODUCTION_SECRETS === 'true') {
    const errorMsg = '[FATAL] TT_LINK_SECRET must be explicitly configured.';
    console.error(errorMsg);
    throw new Error(errorMsg);
  }
  // Deterministic HMAC fallback derived from JWT_SECRET when TT_LINK_SECRET is unset (survives restarts unless STRICT_PRODUCTION_SECRETS=true)
  ttLinkSecret = crypto.createHmac('sha256', process.env.JWT_SECRET)
    .update('eams:tt-link-secret-v1')
    .digest('hex');
}

// Settings a live server works badly without. Named here, never shown.
if (nodeEnv === 'production') {
  const without = {
    PRODUCTION_DOMAIN: 'links in emails and QR codes may use the wrong address',
    CORS_ORIGIN: 'only pages from this server may call it',
    BACKUP_RECOVERY_KEY: 'a backup can only be opened with the password in its email',
    BACKUP_ENCRYPTION_KEY: 'backups are tied to another key, and are lost if that key changes'
  };
  for (const [name, effect] of Object.entries(without)) {
    if (!String(process.env[name] || '').trim()) console.warn(`[Config] ${name} is not set: ${effect}.`);
  }
}

module.exports = {
  // MongoDB database connection settings
  MONGO_URI: process.env.MONGO_URI,
  DB_NAME:   process.env.DB_NAME,

  // Application server settings
  PORT:      process.env.PORT      || 3000,
  NODE_ENV:  nodeEnv,

  // Default credentials and action authorization passwords
  STUDENT_PASSWORD:     process.env.studentPassword,
  TEACHER_PASSWORD:     process.env.teacherPassword,
  ADMIN_PASSWORD:       process.env.adminPassword,
  DELETE_DATA_PASSWORD: process.env.deleteDataPassword,
  EXPORT_DATA_PASSWORD: process.env.exportDataPassword,

  // Authentication tokens and encryption security settings
  JWT_SECRET:         process.env.JWT_SECRET,
  BOARD_JWT_SECRET:   boardJwtSecret,
  JWT_EXPIRES_IN:     process.env.JWT_EXPIRES_IN || '24h',
  BCRYPT_ROUNDS:      parseInt(process.env.BCRYPT_ROUNDS, 10) || 10,
  LOG_ENCRYPTION_KEY: process.env.LOG_ENCRYPTION_KEY,
  SCRATCHPAD_KEY:     process.env.SCRATCHPAD_KEY,
  // Bulk imports: encrypts queued login passwords while mail is off (optional; queueing refuses without it)
  BULK_SECRET_KEY:    process.env.BULK_SECRET_KEY,

  // Allowed cross-origin resource sharing origins
  CORS_ORIGIN: process.env.CORS_ORIGIN || 'http://localhost:5500',

  // How many people may use Muster from one shared college address. The per-address limits follow it.
  CAMPUS_PEOPLE: Math.min(100000, Math.max(500, parseInt(process.env.CAMPUS_PEOPLE, 10) || 5000)),

  // Production domain for QR code generation (use in production, localhost in dev)
  PRODUCTION_DOMAIN: process.env.PRODUCTION_DOMAIN || '',
  GDRIVE_BACKUP_FOLDER_ID: process.env.GDRIVE_BACKUP_FOLDER_ID || '',
  GDRIVE_BULK_FOLDER_ID: process.env.GDRIVE_BULK_FOLDER_ID || '',
  QRID_ENCRYPTION_KEY: process.env.QRID_ENCRYPTION_KEY,
  SID_ENCRYPTION_KEY: process.env.SID_ENCRYPTION_KEY,
  TT_LINK_SECRET: ttLinkSecret,
  isDevServer: () => process.env.NODE_ENV !== 'production',

  // AutoGen solver & worker pool configuration
  AUTOGEN_MAX_CONCURRENT: Math.max(1, parseInt(process.env.AUTOGEN_MAX_CONCURRENT, 10) || 2),
  AUTOGEN_MAX_RUN_MS: Math.max(1000, parseInt(process.env.AUTOGEN_MAX_RUN_MS, 10) || 300000),
  AUTOGEN_MIN_DIVERSITY_PCT: Math.min(100, Math.max(0, Number.isFinite(Number(process.env.AUTOGEN_MIN_DIVERSITY_PCT)) ? Number(process.env.AUTOGEN_MIN_DIVERSITY_PCT) : 20)),
  AUTOGEN_MULTI_INSTANCE: process.env.AUTOGEN_MULTI_INSTANCE === 'true',
  AUTOGEN_NODE_ID: (process.env.AUTOGEN_NODE_ID && process.env.AUTOGEN_NODE_ID.trim())
    || (process.env.AUTOGEN_MULTI_INSTANCE === 'true' ? `${os.hostname()}-${process.pid}` : os.hostname()),
};
