(function (global) {
  'use strict';

  var CATEGORIES = [
    {
      key: 'announcement',
      label: 'Announcement',
      badge: 'ANNOUNCEMENT',
      icon: 'bullhorn',
      softBg: '#fef3c7',
      softText: '#92400e',
      softBorder: '#fde68a'
    },
    {
      key: 'news',
      label: 'News',
      badge: 'NEWS',
      icon: 'file-text',
      softBg: '#e0f2f1',
      softText: '#00695c',
      softBorder: '#80cbc4'
    },
    {
      key: 'notice',
      label: 'Notice',
      badge: 'NOTICE',
      icon: 'info-circle',
      softBg: '#fff7ed',
      softText: '#9a3412',
      softBorder: '#fed7aa'
    },
    {
      key: 'update',
      label: 'Update',
      badge: 'UPDATE',
      icon: 'sparkles',
      softBg: '#e8f5e9',
      softText: '#1b5e20',
      softBorder: '#a5d6a7'
    },
    {
      key: 'circular',
      label: 'Circular',
      badge: 'CIRCULAR',
      icon: 'bookmark',
      softBg: '#f4f7f4',
      softText: '#1a2e1a',
      softBorder: '#a5d6a7'
    },
    {
      key: 'alert',
      label: 'Alert',
      badge: 'ALERT',
      icon: 'siren',
      softBg: '#fef2f2',
      softText: '#991b1b',
      softBorder: '#fecaca'
    }
  ];

  var META_BY_KEY = {};
  CATEGORIES.forEach(function (c) { META_BY_KEY[c.key] = c; });

  var LEVEL_FALLBACK = {
    urgent: 'alert',
    warning: 'notice',
    success: 'update',
    message: 'announcement',
    info: 'announcement'
  };

  function resolveCategory(category, level) {
    var norm = typeof category === 'string' ? category.trim().toLowerCase() : '';
    if (META_BY_KEY[norm]) return norm;
    var lvl = typeof level === 'string' ? level.trim().toLowerCase() : '';
    return LEVEL_FALLBACK[lvl] || 'announcement';
  }

  function getMeta(category, level) {
    var key = resolveCategory(category, level);
    return META_BY_KEY[key] || META_BY_KEY.announcement;
  }

  function getBannerTheme(level, category) {
    var lvl = typeof level === 'string' ? level.trim().toLowerCase() : 'info';
    if (lvl === 'urgent' || category === 'alert') {
      return { bg: '#fef2f2', border: '#fecaca', text: '#991b1b', pillBg: '#dc2626', pillText: '#ffffff' };
    }
    if (lvl === 'success' || category === 'update') {
      return { bg: '#f0fdf4', border: '#bbf7d0', text: '#166534', pillBg: '#16a34a', pillText: '#ffffff' };
    }
    if (lvl === 'warning') {
      return { bg: '#fef3c7', border: '#fde68a', text: '#92400e', pillBg: '#d97706', pillText: '#ffffff' };
    }
    if (category === 'news') {
      return { bg: '#e0f2f1', border: '#80cbc4', text: '#004d40', pillBg: '#00897b', pillText: '#ffffff' };
    }
    return { bg: '#fef3c7', border: '#fde68a', text: '#92400e', pillBg: '#b45309', pillText: '#ffffff' };
  }

  var api = {
    CATEGORIES: CATEGORIES,
    resolveCategory: resolveCategory,
    getMeta: getMeta,
    getBannerTheme: getBannerTheme
  };

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = api;
  }
  if (global) {
    global.MusterBroadcast = api;
  }
})(typeof window !== 'undefined' ? window : globalThis);
