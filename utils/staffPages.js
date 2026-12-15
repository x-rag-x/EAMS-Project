'use strict';

/**
 * utils/staffPages.js
 * Canonical catalog and access evaluation for staff portal pages.
 * Used by profile preferences (default login page & sidebar shortcut designer)
 * and login landing resolution.
 */

const STAFF_PAGE_META = [
  { key: 'selector', file: 'selector.html', route: '/home', label: 'Workspace Selector', settingKey: 'pageSelector', icon: 'home' },
  { key: 'teacher', file: 'teacher.html', route: '/teacher', label: 'Teacher Portal', settingKey: 'pageTeachers', icon: 'teacher' },
  { key: 'controller', file: 'controller.html', route: '/hod', label: 'Controller Hub', settingKey: 'pageController', icon: 'building2' },
  { key: 'admin', file: 'admin.html', route: '/admin', label: 'Admin Console', settingKey: null, icon: 'shield' },
  { key: 'control', file: 'control.html', route: '/control', label: 'Control Panel', settingKey: 'pageControl', icon: 'settings' },
  { key: 'manage', file: 'manage.html', route: '/manage', label: 'Data & Exam Manager', settingKey: 'pageManage', icon: 'clipboard-list' },
  { key: 'timetable', file: 'timetable.html', route: '/timetable/dashboard', label: 'Timetable Manager', settingKey: 'pageTimeTable', icon: 'calendar' },
  { key: 'timetable-share', file: 'timetable-share.html', route: '/timetable/share', label: 'Shared Timetables', settingKey: 'pageTimeTable', icon: 'link' },
  { key: 'bulk', file: 'bulk.html', route: '/bulk', label: 'Bulk Upload', settingKey: 'pageBulk', icon: 'package' },
  { key: 'export', file: 'export.html', route: '/export', label: 'Export Center', settingKey: 'pageExport', icon: 'grid' },
  { key: 'logs', file: 'logs.html', route: '/logs', label: 'Activity Logs', settingKey: 'pageLogs', icon: 'shield-lock' },
  { key: 'rooms', file: 'rooms.html', route: '/rooms', label: 'Room & Board Manager', settingKey: 'pageRooms', icon: 'building2' },
  { key: 'settings', file: 'settings.html', route: '/settings', label: 'System Settings', settingKey: null, icon: 'settings' },
  { key: 'hostel', file: 'hostel.html', route: '/hostel', label: 'Hostel Portal', settingKey: 'pageHostel', icon: 'building' },
  { key: 'maintenance', file: 'maintenance-admin.html', route: '/maintenance-admin.html', label: 'Maintenance Controls', settingKey: null, icon: 'settings' }
];

const PAGE_META_BY_KEY = new Map(STAFF_PAGE_META.map(p => [p.key, p]));

function isPortalHidden(pagesSettings, settingKey) {
  if (!pagesSettings || !settingKey) return false;
  const val = pagesSettings[settingKey];
  return val === false || String(val || '').toLowerCase() === 'hidden';
}

function isPortalDisabled(pagesSettings, settingKey) {
  if (!pagesSettings || !settingKey) return false;
  return String(pagesSettings[settingKey] || '').toLowerCase() === 'disabled';
}

function hasWardenAccess(userDoc) {
  if (!userDoc) return false;
  const specials = Array.isArray(userDoc.specials) ? userDoc.specials : [];
  if (specials.some(s => s && s.option === 'isWarden' && s.value !== false && s.value !== 'false')) return true;
  if (typeof userDoc.designation === 'string' && /warden/i.test(userDoc.designation)) return true;
  return false;
}

/**
 * Returns the staff user's accessible pages (respecting portal settings & permissions)
 * and whether they hold any special page access beyond the default teacher portal.
 */
function getAccessibleStaffPages(userDoc, resolvedAccess, portalPagesSettings = {}) {
  const access = resolvedAccess || {};
  const pages = access.pages || {};
  const flags = access.flags || {};
  const isSudo = Boolean(flags.isSudo || access.isSudoAdmin);
  const warden = hasWardenAccess(userDoc);
  const accessiblePages = [];

  for (const meta of STAFF_PAGE_META) {
    if (isPortalHidden(portalPagesSettings, meta.settingKey)) continue;
    if (!isSudo && isPortalDisabled(portalPagesSettings, meta.settingKey)) continue;

    let allowed = false;
    if (isSudo) {
      allowed = meta.key !== 'timetable-share';
    } else if (meta.key === 'hostel') {
      allowed = Boolean(pages.hostel || warden);
    } else if (meta.key === 'timetable-share') {
      allowed = Boolean(pages['timetable-share'] && !pages.timetable);
    } else if (meta.key === 'selector') {
      allowed = Boolean(pages.selector);
    } else {
      allowed = Boolean(pages[meta.key]);
    }

    if (!allowed) continue;

    let route = meta.route;
    if (meta.key === 'timetable' && pages.timetable && pages.timetable.via === 'share:edit') {
      route = '/timetable/grid';
    }

    accessiblePages.push({
      key: meta.key,
      file: meta.file,
      route,
      label: meta.label,
      icon: meta.icon
    });
  }

  const hasSpecialPageAccess = Boolean(
    isSudo ||
    flags.isSuper ||
    flags.isSub ||
    flags.isAdmin ||
    flags.isPrincipal ||
    flags.isHod ||
    flags.isTimeTableCoordinator ||
    access.isAdmin ||
    access.isHod ||
    access.isPrincipal ||
    access.isTimeTableCoordinator ||
    warden ||
    (Array.isArray(access.pageRights) && access.pageRights.length > 0) ||
    accessiblePages.some(p => p.key !== 'teacher' && p.key !== 'selector')
  );

  return { accessiblePages, hasSpecialPageAccess };
}

/**
 * Resolves a user's preferred default landing page to its safe local page file (or null if invalid/unauthorized).
 */
function resolvePreferredLandingFile(preferredKey, userDoc, resolvedAccess, portalPagesSettings = {}) {
  const key = typeof preferredKey === 'string' ? preferredKey.trim().toLowerCase() : '';
  if (!key) return null;
  const { accessiblePages, hasSpecialPageAccess } = getAccessibleStaffPages(userDoc, resolvedAccess, portalPagesSettings);
  if (!hasSpecialPageAccess) return null;
  const match = accessiblePages.find(p => p.key === key);
  if (!match) return null;
  if (match.key === 'timetable-share') return 'timetable/share';
  if (match.key === 'timetable' && resolvedAccess?.pages?.timetable?.via === 'share:edit') {
    return 'timetable/grid';
  }
  return match.file;
}

module.exports = {
  STAFF_PAGE_META,
  PAGE_META_BY_KEY,
  getAccessibleStaffPages,
  resolvePreferredLandingFile
};
