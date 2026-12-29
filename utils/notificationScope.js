'use strict';

/** Whether an admin's page grant covers one tab of the admin page (muster-features Notifications N0.4). */
const { isTabAllowed } = require('../config/pageRegistry');

function holdsTab(access, page, tab, action = 'view') {
  const grant = access && access.pages && access.pages[page];
  if (!grant) return false;
  if (Array.isArray(grant.allowedTabs) && !grant.allowedTabs.includes('*') && !grant.allowedTabs.includes(tab)) return false;
  if (!isTabAllowed(page, tab, grant.module)) return false;
  const own = grant.tabActions && grant.tabActions[tab];
  const actions = action !== 'view' && Array.isArray(own) ? own : grant.actions;
  return Array.isArray(actions) && actions.includes(action);
}
const holdsAdminTab = (req, tab) => holdsTab(req.access, 'admin', tab);

module.exports = { holdsAdminTab, holdsTab };
