'use strict';

const BROADCAST_CATEGORIES = ['alert', 'circular', 'announcement', 'reminder', 'update'];

const BROADCAST_CATEGORY_LABELS = {
  alert: 'Alert',
  circular: 'Circular',
  announcement: 'Announcement',
  reminder: 'Reminder',
  update: 'Update',
};

const BROADCAST_STATUS_TIERS = ['imp', 'normal', 'new'];

const BROADCAST_CATEGORY_ALIASES = {
  news: 'update',
  notice: 'circular',
};

const LEVEL_FALLBACK_CATEGORY = {
  urgent: 'alert',
  warning: 'reminder',
  success: 'update',
  message: 'announcement',
  info: 'announcement',
};

const BROADCAST_TYPE_SPECS = {
  alert: {
    key: 'alert',
    label: 'Alert',
    defaultStatus: 'imp',
    defaultPush: 'P2',
    defaultPriority: 'High',
    defaultExpiryHours: 24,
    inboxType: 'ann.alert',
  },
  emergency: {
    key: 'alert',
    label: 'Emergency Alert',
    defaultStatus: 'imp',
    defaultPush: 'P3',
    defaultPriority: 'Urgent',
    defaultExpiryHours: null, // Manual retract
    inboxType: 'ann.emergency',
  },
  circular: {
    key: 'circular',
    label: 'Circular',
    defaultStatus: 'normal',
    defaultPush: 'P1',
    defaultPriority: 'Normal',
    defaultExpiryHours: null, // Kept permanently in archive
    inboxType: 'ann.circular',
  },
  announcement: {
    key: 'announcement',
    label: 'Announcement',
    defaultStatus: 'normal',
    defaultPush: 'P1',
    defaultPriority: 'Normal',
    defaultExpiryHours: 168, // 7d
    inboxType: 'ann.announcement',
  },
  reminder: {
    key: 'reminder',
    label: 'Reminder',
    defaultStatus: 'imp',
    defaultPush: 'P1',
    defaultPriority: 'Normal',
    defaultExpiryHours: null, // Uses endsAt (or 24h fallback if omitted)
    inboxType: 'ann.reminder',
  },
  update: {
    key: 'update',
    label: 'Update',
    defaultStatus: 'new',
    defaultPush: 'P0',
    defaultPriority: 'Normal',
    defaultExpiryHours: 72, // 3d
    inboxType: 'ann.update',
  },
};

/**
 * Resolve a canonical broadcast category from explicit input, alias, or urgency level.
 */
function resolveBroadcastCategory(category, level) {
  const norm = typeof category === 'string' ? category.trim().toLowerCase() : '';
  if (BROADCAST_CATEGORIES.includes(norm)) return norm;
  if (BROADCAST_CATEGORY_ALIASES[norm]) return BROADCAST_CATEGORY_ALIASES[norm];
  const lvl = typeof level === 'string' ? level.trim().toLowerCase() : '';
  return LEVEL_FALLBACK_CATEGORY[lvl] || 'announcement';
}

function getBroadcastCategoryLabel(category, level, emergency = false) {
  const key = resolveBroadcastCategory(category, level);
  if (key === 'alert' && emergency) return 'Emergency Alert';
  return BROADCAST_CATEGORY_LABELS[key] || 'Announcement';
}

/**
 * Resolve full broadcast delivery metadata (priority, status tier, expiry, surface routing).
 */
function resolveBroadcastMeta({ category, level, emergency = false, statusTier = '', endsAt = null, now = new Date() } = {}) {
  const cat = resolveBroadcastCategory(category, level);
  const isEmergency = Boolean(cat === 'alert' && emergency === true);
  const spec = isEmergency ? BROADCAST_TYPE_SPECS.emergency : (BROADCAST_TYPE_SPECS[cat] || BROADCAST_TYPE_SPECS.announcement);
  const normStatus = typeof statusTier === 'string' && BROADCAST_STATUS_TIERS.includes(statusTier.trim().toLowerCase())
    ? statusTier.trim().toLowerCase()
    : spec.defaultStatus;

  let parsedEndsAt = null;
  if (endsAt) {
    const dt = new Date(endsAt);
    if (Number.isFinite(dt.getTime())) parsedEndsAt = dt;
  }

  let expiresAt = null;
  if (isEmergency) {
    expiresAt = null; // Manual retract only
  } else if (cat === 'circular') {
    expiresAt = null; // Kept permanently
  } else if (cat === 'reminder' && parsedEndsAt) {
    expiresAt = parsedEndsAt;
  } else if (spec.defaultExpiryHours) {
    expiresAt = new Date(now.getTime() + spec.defaultExpiryHours * 3600 * 1000);
  } else if (cat === 'reminder') {
    expiresAt = new Date(now.getTime() + 24 * 3600 * 1000);
  }

  return {
    category: cat,
    label: isEmergency && cat === 'alert' ? 'Emergency Alert' : (BROADCAST_CATEGORY_LABELS[cat] || 'Announcement'),
    emergency: Boolean(cat === 'alert' && isEmergency),
    statusTier: normStatus,
    pushPriority: spec.defaultPush,
    inboxType: spec.inboxType,
    notifPriority: spec.defaultPriority,
    endsAt: parsedEndsAt,
    expiresAt,
    surfaces: getBroadcastSurfaces({ category: cat, emergency: cat === 'alert' && isEmergency }),
  };
}

/**
 * Type-by-surface visibility matrix.
 */
function getBroadcastSurfaces({ category, emergency = false } = {}) {
  const cat = resolveBroadcastCategory(category);
  const isEmergency = Boolean(cat === 'alert' && emergency);
  return {
    loginBanner: isEmergency || cat === 'circular' || cat === 'announcement',
    portalBanner: cat === 'alert' || isEmergency || cat === 'announcement' || cat === 'reminder',
    inbox: true,
    circularArchive: cat === 'circular',
    blockingModal: isEmergency,
    smartBoard: cat === 'alert' || isEmergency || cat === 'announcement',
  };
}

module.exports = {
  BROADCAST_CATEGORIES,
  BROADCAST_CATEGORY_LABELS,
  BROADCAST_STATUS_TIERS,
  BROADCAST_TYPE_SPECS,
  resolveBroadcastCategory,
  getBroadcastCategoryLabel,
  resolveBroadcastMeta,
  getBroadcastSurfaces,
};
