'use strict';

/** Small query helpers shared by the services and jobs. */
const mongoose = require('mongoose');

const isDbConnected = () => Boolean(mongoose.connection && mongoose.connection.readyState === 1);

/** True when a test has put its own function in place of this model method. */
function isModelOverridden(model, method) {
  if (!model || typeof model[method] !== 'function') return false;
  return Object.prototype.hasOwnProperty.call(model, method) || model[method] !== mongoose.Model[method];
}

/** True when the model can answer: the database is connected, or a test answers in its place. */
function isModelQueryable(model, method = 'findOne') {
  if (!model || typeof model[method] !== 'function') return false;
  return isDbConnected() || isModelOverridden(model, method);
}

/** Runs a query as plain objects. Also takes the plain value a test double may return. */
async function safeExec(q) {
  if (!q) return null;
  if (typeof q.lean === 'function') q = q.lean();
  return q && typeof q.exec === 'function' ? q.exec() : q;
}

module.exports = { isDbConnected, isModelOverridden, isModelQueryable, safeExec };
