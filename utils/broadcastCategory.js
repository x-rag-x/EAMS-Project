'use strict';

const BROADCAST_CATEGORIES = ['announcement', 'news', 'notice', 'update', 'circular', 'alert'];

const BROADCAST_CATEGORY_LABELS = {
  announcement: 'Announcement',
  news: 'News',
  notice: 'Notice',
  update: 'Update',
  circular: 'Circular',
  alert: 'Alert',
};

const LEVEL_FALLBACK_CATEGORY = {
  urgent: 'alert',
  warning: 'notice',
  success: 'update',
  message: 'announcement',
  info: 'announcement',
};

/**
 * Resolve a broadcast category from explicit input or fallback from urgency level.
 */
function resolveBroadcastCategory(category, level) {
  const norm = typeof category === 'string' ? category.trim().toLowerCase() : '';
  if (BROADCAST_CATEGORIES.includes(norm)) return norm;
  const lvl = typeof level === 'string' ? level.trim().toLowerCase() : '';
  return LEVEL_FALLBACK_CATEGORY[lvl] || 'announcement';
}

function getBroadcastCategoryLabel(category, level) {
  const key = resolveBroadcastCategory(category, level);
  return BROADCAST_CATEGORY_LABELS[key] || 'Announcement';
}

module.exports = {
  BROADCAST_CATEGORIES,
  BROADCAST_CATEGORY_LABELS,
  resolveBroadcastCategory,
  getBroadcastCategoryLabel,
};
