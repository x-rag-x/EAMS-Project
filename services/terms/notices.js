'use strict';

/** Who hears about a semester change, and how. A notice that cannot be sent never stops the work. */
const audience = require('../notify/audience');
const { sendNotice } = require('../notify/legacy');
const { departmentDesk } = require('../departmentDesk');

async function tell(people, message, dedupeKey) {
  try {
    const to = await people();
    if (to.length) await sendNotice('sys.alert', { from: 'Muster', fromRole: 'system', message, dedupeKey }, { to: [to], once: true });
  } catch (err) {
    console.warn('[semester switch] notice not sent', err.name);
  }
}

const tellSudo = (message, key) => tell(() => audience.sudoAdmins(), message, key);
/** The sudo admins and everyone who works with Manage. */
const tellAdmins = (message, key) => tell(async () => [...await audience.sudoAdmins(), ...await audience.pageEditors('manage', 'years')], message, key);
const tellHods = async (deptIds, message, key) => { for (const id of deptIds) await tell(() => departmentDesk(id, { coordinator: true }), message, `${key}:${id}`); };
const tellTeacher = (trackId, message, key) => tell(() => audience.teacherByTrackId(trackId), message, key);

module.exports = { tellSudo, tellAdmins, tellHods, tellTeacher };
