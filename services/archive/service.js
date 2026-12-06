'use strict';

/** The one place the routes get their Drive adapter, runner and undo from. Tests swap the Drive. */
const { createDrive } = require('./drive');
const { createRunner } = require('./runner');
const { createUndo } = require('./undo');

let current = null;

function configure({ drive = createDrive(), store, background = true, backoffMs } = {}) {
  const options = Object.assign({ drive }, store ? { store } : {}, backoffMs === undefined ? {} : { backoffMs });
  current = { drive, store, background, runner: createRunner(options), undo: createUndo(options) };
  return current;
}

const get = () => current || configure();

module.exports = { configure, get };
