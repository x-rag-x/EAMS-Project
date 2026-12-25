'use strict';

/**
 * A class at 10:45 in a room with a board. The clock of the server stands still and the spec moves it:
 *   GET {controlUrl}/start          a new day with nothing attached, at 10:40. Gives who and what is in it.
 *   GET {controlUrl}/time?to=10:45  the server is at this time, and rings the bell as it does every half minute.
 *   GET {controlUrl}/board?status=Disabled  an administrator changes the status of the board.
 */

const http = require('http');
const mongoose = require('mongoose');
const M = require('../../../models');
const { freezeIST } = require('../../_infra/clock');
const { clearDatabase } = require('../../_infra/mongo');
const { createRoom } = require('../../_infra/factories');
const { TODAY, seedScheduleWeek } = require('../../_fixtures/scheduleWeek');
const { invalidateEffectiveCache } = require('../../../services/timetableEffective');
const { invalidateProductionCache } = require('../../../utils/teacherSchedule');
const boardCast = require('../../../services/boardCast.service');
const boardSocket = require('../../../services/board.socket');
const bell = require('../../../services/bellScheduler');

module.exports = async function seedBoardFiles() {
  const clock = freezeIST(`${TODAY}T10:40:00+05:30`);
  // The database itself has the real date, and would throw away the sign-ins of this day
  await mongoose.connection.db.admin().command({ setParameter: 1, ttlMonitorEnabled: false });

  const actions = {
    async start() {
      clock.setTime(`${TODAY}T10:40:00+05:30`);
      boardCast.clearRoomCastState('LH-204');
      await clearDatabase();
      const { anu, dept, clsA } = await seedScheduleWeek();
      // The class of this morning is tomorrow instead: its missing attendance would cover the page with a reminder
      const { slots } = await M.SectionTimetable.findOne({ classId: clsA._id }).lean();
      await M.SectionTimetable.updateOne({ classId: clsA._id }, { $unset: { 'slots.Tue_1': 1 }, $set: { 'slots.Wed_1': { ...slots.Tue_1, day: 'Wednesday' } } });
      await M.ClassSession.deleteMany({ date: TODAY, periodNumber: 1 });
      invalidateEffectiveCache();
      invalidateProductionCache();
      const room = await createRoom({ hallNo: 'LH-204', type: 'Theory', deptId: dept._id });
      const board = await M.SmartBoard.create({ boardName: 'LH-204 Display', deviceId: 'TR-BOD-901', roomId: room._id, status: 'Active' });
      return {
        now: new Date(),
        boardId: board._id,
        deviceId: board.deviceId,
        token: anu.token,
        user: { _id: anu.user._id, trackId: anu.trackId, username: anu.username, role: 'teacher', name: 'Anu Raman', fullName: 'Anu Raman' },
      };
    },
    async time(query) {
      clock.setTime(`${query.get('date') || TODAY}T${query.get('to')}:00+05:30`);
      await M.LoginSession.updateMany({}, { $set: { lastActivity: new Date(), expiresAt: new Date(Date.now() + 3600000) } });
      for (const s of boardSocket.activeBoardSockets.values()) s.lastHeartbeat = Date.now(); // the clock jumped, not the board
      await bell.tick();
      return {};
    },
    async board(query) {
      boardSocket.closeInactiveBoard(await M.SmartBoard.findOneAndUpdate({ deviceId: 'TR-BOD-901' }, { status: query.get('status') }, { returnDocument: 'after' }));
      return {};
    },
  };

  const control = http.createServer((req, res) => {
    const url = new URL(req.url, 'http://control');
    actions[url.pathname.slice(1)](url.searchParams)
      .then(data => res.end(JSON.stringify(data)))
      .catch(err => { res.statusCode = 500; res.end(err.stack); });
  });
  await new Promise(resolve => control.listen(0, '127.0.0.1', resolve));
  return { controlUrl: `http://127.0.0.1:${control.address().port}` };
};
