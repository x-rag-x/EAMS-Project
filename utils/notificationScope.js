'use strict';

/** Whether an admin's page grant covers one tab of the admin page (muster-features Notifications N0.4). */
const { isTabAllowed } = require('../config/pageRegistry');

function holdsAdminTab(req, tab) {
  const grant = req.access && req.access.pages && req.access.pages.admin;
  if (!grant) return false;
  if (Array.isArray(grant.allowedTabs) && !grant.allowedTabs.includes('*') && !grant.allowedTabs.includes(tab)) return false;
  if (!isTabAllowed('admin', tab, grant.module)) return false;
  return Array.isArray(grant.actions) && grant.actions.includes('view');
}

module.exports = { holdsAdminTab };
