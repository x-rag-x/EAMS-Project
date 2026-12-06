(function (global) {
  'use strict';

  var CATEGORIES = [
    {
      key: 'alert',
      label: 'Alert',
      badge: 'ALERT',
      icon: 'alert-triangle',
      defaultStatus: 'imp',
      defaultPush: 'P2',
      expiryLabel: '24h',
      senders: 'Principal, HOD (own dept), Admin',
      description: 'Class cancelled, hall change, same-day deadline',
      softBg: '#fff7ed',
      softText: '#9a3412',
      softBorder: '#fdba74'
    },
    {
      key: 'circular',
      label: 'Circular',
      badge: 'CIRCULAR',
      icon: 'bookmark',
      defaultStatus: 'normal',
      defaultPush: 'P1',
      expiryLabel: 'Permanent Archive',
      senders: 'Principal, HOD, Admin',
      description: 'Formal or policy notices (archived permanently)',
      softBg: '#f1f5f9',
      softText: '#1e293b',
      softBorder: '#cbd5e1'
    },
    {
      key: 'announcement',
      label: 'Announcement',
      badge: 'ANNOUNCEMENT',
      icon: 'bullhorn',
      defaultStatus: 'normal',
      defaultPush: 'P1',
      expiryLabel: '7d',
      senders: 'Principal, HOD, Admin',
      description: 'General institutional or department notices',
      softBg: '#eff6ff',
      softText: '#1e40af',
      softBorder: '#bfdbfe'
    },
    {
      key: 'reminder',
      label: 'Reminder',
      badge: 'REMINDER',
      icon: 'clock',
      defaultStatus: 'imp',
      defaultPush: 'P1',
      expiryLabel: 'Until deadline',
      senders: 'Principal, HOD, Admin',
      description: 'Dated fees, exams, submissions, events',
      softBg: '#fffbeb',
      softText: '#92400e',
      softBorder: '#fde68a'
    },
    {
      key: 'update',
      label: 'Update',
      badge: 'UPDATE',
      icon: 'sparkles',
      defaultStatus: 'new',
      defaultPush: 'P0',
      expiryLabel: '3d',
      senders: 'Permitted Senders & TT Coordinator',
      description: 'News, release notes, timetable publications',
      softBg: '#f0fdf4',
      softText: '#166534',
      softBorder: '#bbf7d0'
    }
  ];

  var EMERGENCY_META = {
    key: 'alert',
    emergency: true,
    label: 'Emergency Alert',
    badge: 'EMERGENCY',
    icon: 'siren',
    defaultStatus: 'imp',
    defaultPush: 'P3',
    expiryLabel: 'Manual retract',
    senders: 'Principal / Sudo Admin only',
    description: 'Campus safety (blocking modal + sticky banner + all Smart Boards)',
    softBg: '#fef2f2',
    softText: '#7f1d1d',
    softBorder: '#f87171'
  };

  var STATUS_TIERS = {
    imp: { key: 'imp', label: 'IMP' },
    normal: { key: 'normal', label: 'NORMAL' },
    new: { key: 'new', label: 'NEW' }
  };

  var ALIASES = {
    news: 'update',
    notice: 'circular'
  };

  var META_BY_KEY = {};
  CATEGORIES.forEach(function (c) { META_BY_KEY[c.key] = c; });

  var LEVEL_FALLBACK = {
    urgent: 'alert',
    warning: 'reminder',
    success: 'update',
    message: 'announcement',
    info: 'announcement'
  };

  function resolveCategory(category, level) {
    var norm = typeof category === 'string' ? category.trim().toLowerCase() : '';
    if (norm === 'emergency') return 'alert';
    if (META_BY_KEY[norm]) return norm;
    if (ALIASES[norm]) return ALIASES[norm];
    var lvl = typeof level === 'string' ? level.trim().toLowerCase() : '';
    return LEVEL_FALLBACK[lvl] || 'announcement';
  }

  function resolveStatusTier(statusTier, category, emergency) {
    var s = typeof statusTier === 'string' ? statusTier.trim().toLowerCase() : '';
    if (STATUS_TIERS[s]) return s;
    if (emergency && resolveCategory(category) === 'alert') return 'imp';
    var base = META_BY_KEY[resolveCategory(category)];
    return (base && base.defaultStatus) ? base.defaultStatus : 'normal';
  }

  function getMeta(category, level, emergency) {
    var norm = typeof category === 'string' ? category.trim().toLowerCase() : '';
    var key = resolveCategory(category, level);
    var isEmg = Boolean(key === 'alert' && (emergency === true || norm === 'emergency'));
    if (isEmg) return EMERGENCY_META;
    return META_BY_KEY[key] || META_BY_KEY.announcement;
  }

  function getSurfaces(category, emergency) {
    var cat = resolveCategory(category);
    var norm = typeof category === 'string' ? category.trim().toLowerCase() : '';
    var isEmg = Boolean(cat === 'alert' && (emergency === true || norm === 'emergency'));
    return {
      loginBanner: isEmg || cat === 'circular' || cat === 'announcement',
      portalBanner: cat === 'alert' || isEmg || cat === 'announcement' || cat === 'reminder',
      inbox: true,
      circularArchive: cat === 'circular',
      blockingModal: isEmg,
      smartBoard: cat === 'alert' || isEmg || cat === 'announcement'
    };
  }

  function getBannerTheme(level, category, emergency) {
    var cat = resolveCategory(category, level);
    var norm = typeof category === 'string' ? category.trim().toLowerCase() : '';
    var isEmg = Boolean(cat === 'alert' && (emergency === true || norm === 'emergency'));
    if (isEmg) {
      return { bg: '#fef2f2', border: '#f87171', text: '#7f1d1d', pillBg: '#dc2626', pillText: '#ffffff' };
    }
    if (cat === 'alert') {
      return { bg: '#fff7ed', border: '#fdba74', text: '#9a3412', pillBg: '#ea580c', pillText: '#ffffff' };
    }
    if (cat === 'reminder') {
      return { bg: '#fffbeb', border: '#fde68a', text: '#92400e', pillBg: '#d97706', pillText: '#ffffff' };
    }
    if (cat === 'update') {
      return { bg: '#f0fdf4', border: '#bbf7d0', text: '#166534', pillBg: '#16a34a', pillText: '#ffffff' };
    }
    if (cat === 'circular') {
      return { bg: '#f1f5f9', border: '#cbd5e1', text: '#1e293b', pillBg: '#334155', pillText: '#ffffff' };
    }
    return { bg: '#eff6ff', border: '#bfdbfe', text: '#1e40af', pillBg: '#2563eb', pillText: '#ffffff' };
  }

  var api = {
    CATEGORIES: CATEGORIES,
    EMERGENCY_META: EMERGENCY_META,
    STATUS_TIERS: STATUS_TIERS,
    resolveCategory: resolveCategory,
    resolveStatusTier: resolveStatusTier,
    getMeta: getMeta,
    getSurfaces: getSurfaces,
    getBannerTheme: getBannerTheme
  };

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = api;
  }
  if (global) {
    global.MusterBroadcast = api;
  }
})(typeof window !== 'undefined' ? window : globalThis);
