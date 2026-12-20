const M = require('../models');
const { DEFAULT_SETTINGS_MAP } = require('../config/defaultSettings');

function isPlainObject(v) {
  return Boolean(v) && typeof v === 'object' && !Array.isArray(v) && !(v instanceof Date);
}

function deepMergePlain(base, override) {
  if (!isPlainObject(base)) return override !== undefined ? override : base;
  const out = {};
  for (const k of Object.keys(base)) {
    const bv = base[k];
    out[k] = isPlainObject(bv) ? deepMergePlain(bv, {}) : (Array.isArray(bv) ? [...bv] : bv);
  }
  if (!isPlainObject(override)) return out;
  for (const k of Object.keys(override)) {
    if (k === '__proto__' || k === 'constructor' || k === 'prototype') continue;
    const ov = override[k];
    if (ov === undefined) continue;
    if (isPlainObject(ov) && isPlainObject(out[k])) {
      out[k] = deepMergePlain(out[k], ov);
    } else if (Array.isArray(ov)) {
      out[k] = [...ov];
    } else {
      out[k] = ov;
    }
  }
  return out;
}

function mergeSettingValue(defaultValue, rawValue) {
  if (Array.isArray(defaultValue)) {
    return Array.isArray(rawValue) ? [...rawValue] : [...defaultValue];
  }
  // Handle array-valued settings not listed in DEFAULT_SETTINGS_MAP (e.g. college_ips)
  if (Array.isArray(rawValue)) {
    return [...rawValue];
  }
  return deepMergePlain(defaultValue, rawValue || {});
}

const cache = new Map();
const CACHE_TTL_MS = 60 * 1000; // 60-second TTL
let settingsVersion = Date.now();

function getSettingsVersion() {
  return settingsVersion;
}

/**
 * Retrieve domain setting with in-memory caching.
 * @param {string} key - The setting key (e.g. 'security', 'pages', 'advanced', 'maintenance')
 * @returns {Promise<Object>} Setting value object merged with defaults
 */
async function getSetting(key) {
  const now = Date.now();
  const cached = cache.get(key);
  if (cached && cached.expiresAt > now) {
    return cached.value;
  }

  const defaultValue = DEFAULT_SETTINGS_MAP[key]?.value || {};

  // If Mongoose is not connected, immediately return cached or default
  if (!M.Settings || !M.Settings.db || M.Settings.db.readyState !== 1) {
    cache.set(key, { value: defaultValue, expiresAt: now + 5000 });
    return cached ? cached.value : defaultValue;
  }

  try {
    const doc = await M.Settings.findOne({ key }).lean();
    const mergedValue = mergeSettingValue(defaultValue, doc?.value);
    cache.set(key, { value: mergedValue, expiresAt: now + CACHE_TTL_MS });
    return mergedValue;
  } catch (err) {
    cache.set(key, { value: defaultValue, expiresAt: now + 5000 });
    if (cached) return cached.value;
    return defaultValue;
  }
}

/**
 * Retrieve multiple domain settings concurrently with in-memory caching.
 * @param {string[]} keys - Array of setting keys
 * @returns {Promise<Object>} Map of key -> setting value object
 */
async function getSettings(keys) {
  const targetKeys = Array.isArray(keys) ? keys : Object.keys(DEFAULT_SETTINGS_MAP);
  const result = {};
  const missingKeys = [];
  const now = Date.now();

  for (const key of targetKeys) {
    const cached = cache.get(key);
    if (cached && cached.expiresAt > now) {
      result[key] = cached.value;
    } else {
      missingKeys.push(key);
    }
  }

  if (missingKeys.length > 0) {
    const dbConnected = M.Settings && M.Settings.db && M.Settings.db.readyState === 1;
    if (!dbConnected) {
      for (const key of missingKeys) {
        const defaultValue = DEFAULT_SETTINGS_MAP[key]?.value || {};
        cache.set(key, { value: defaultValue, expiresAt: now + 5000 });
        result[key] = defaultValue;
      }
      return result;
    }

    try {
      const docs = await M.Settings.find({ key: { $in: missingKeys } }).lean();
      const docMap = new Map(docs.map(d => [d.key, d.value]));

      for (const key of missingKeys) {
        const val = docMap.get(key);
        const defaultValue = DEFAULT_SETTINGS_MAP[key]?.value || {};
        const mergedValue = mergeSettingValue(defaultValue, val);
        cache.set(key, { value: mergedValue, expiresAt: now + CACHE_TTL_MS });
        result[key] = mergedValue;
      }
    } catch (err) {
      for (const key of missingKeys) {
        const defaultValue = DEFAULT_SETTINGS_MAP[key]?.value || {};
        cache.set(key, { value: defaultValue, expiresAt: now + 5000 });
        result[key] = defaultValue;
      }
    }
  }

  return result;
}

/**
 * Invalidate cached setting value by key or completely.
 * @param {string} [key] - Key to invalidate. If omitted, clears all cache.
 */
function invalidateSettingsCache(key) {
  if (key) {
    cache.delete(key);
  } else {
    cache.clear();
  }
  settingsVersion = Math.max(settingsVersion + 1, Date.now());
  try {
    const { eventBus } = require('./eventBus');
    if (eventBus && typeof eventBus.emit === 'function') {
      eventBus.emit('settings.changed', { key: key || 'all', version: settingsVersion });
    }
  } catch (_) {}
}

async function getCachedSettings(keys) {
  const targetKeys = Array.isArray(keys) && keys.length > 0 ? keys : Object.keys(DEFAULT_SETTINGS_MAP);
  return getSettings(targetKeys);
}

module.exports = {
  getSetting,
  getSettings,
  getCachedSettings,
  invalidateSettingsCache,
  getSettingsVersion
};
