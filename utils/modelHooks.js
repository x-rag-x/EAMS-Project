'use strict';

/**
 * What a model needs from code that needs the models itself. The owner puts its function here when it loads,
 * so models/ requires no service and no circle of require() calls arises.
 *
 *   nextTrackId(code)               utils/requestIds.js, used by models/term.model.js
 *   assertWritable(classRef, date)  services/terms/termOf.js, used by models/attendance.model.js
 */
module.exports = { nextTrackId: null, assertWritable: null };
