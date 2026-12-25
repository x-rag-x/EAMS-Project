'use strict';

/** One signed-in student whose class has no attendance session open. */

const { seedScheduleWeek } = require('../../_fixtures/scheduleWeek');

module.exports = async function seedStudentHome() {
  const { students: [asha] } = await seedScheduleWeek();
  return {
    token: asha.token,
    user: { _id: String(asha.user._id), trackId: asha.trackId, username: asha.username, role: 'student', name: asha.user.fullName, fullName: asha.user.fullName },
  };
};
