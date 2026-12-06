/**
 * tests/helpers/fakeModel.js
 * In-memory stand-in for a mongoose model: filters are evaluated with sift (the matcher mongoose
 * ships), and queries support the chain the routes use. No database is touched.
 */
'use strict';

const mongoose = require('mongoose');
const sift = require('sift').default || require('sift');

function plainIds(value) {
  if (value instanceof mongoose.Types.ObjectId) return String(value);
  if (Array.isArray(value)) return value.map(plainIds);
  if (value && Object.getPrototypeOf(value) === Object.prototype) {
    return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, plainIds(v)]));
  }
  return value;
}

function setPath(target, path, value) {
  const keys = path.split('.');
  let node = target;
  keys.slice(0, -1).forEach(k => { node[k] = node[k] || {}; node = node[k]; });
  node[keys[keys.length - 1]] = value;
}
const apply = (rec, update) => {
  Object.entries(update.$set || {}).forEach(([k, v]) => setPath(rec, k, v));
  Object.entries(update.$inc || {}).forEach(([k, v]) => { rec[k] = (rec[k] || 0) + v; });
  Object.keys(update.$unset || {}).forEach(k => { delete rec[k]; });
};

function query(result) {
  let list = result;
  const q = {
    select: () => q,
    sort: spec => {
      if (Array.isArray(list)) {
        const [[key, dir]] = Object.entries(spec);
        list = [...list].sort((a, b) => (a[key] > b[key] ? 1 : a[key] < b[key] ? -1 : 0) * dir);
      }
      return q;
    },
    skip: n => { list = list.slice(n); return q; },
    limit: n => { list = list.slice(0, n); return q; },
    lean: () => q,
    then: (res, rej) => Promise.resolve(list).then(res, rej)
  };
  return q;
}

/** Replaces the model's query methods and returns the array that holds its records. */
function fakeModel(Model, seed = []) {
  const rows = [];
  const add = doc => {
    const rec = Object.assign({ _id: new mongoose.Types.ObjectId(), createdAt: new Date() }, doc);
    rows.push(rec);
    return rec;
  };
  seed.forEach(add);
  const match = f => {
    const test = sift(plainIds(f || {}));
    return rows.filter(r => test(plainIds(r)));
  };
  Model.find = f => query(match(f));
  Model.findOne = f => query(match(f)[0] || null);
  Model.findById = id => query(rows.find(r => String(r._id) === String(id)) || null);
  Model.countDocuments = async f => match(f).length;
  // Writes go through the schema, so defaults and casting apply as they would in the database.
  const cast = doc => add(Object.assign({ createdAt: new Date() }, new Model(doc).toObject()));
  Model.create = async doc => cast(doc);
  Model.insertMany = async docs => docs.map(cast);
  Model.deleteOne = async f => {
    const i = rows.indexOf(match(f)[0]);
    if (i >= 0) rows.splice(i, 1);
    return { deletedCount: i >= 0 ? 1 : 0 };
  };
  Model.deleteMany = async f => {
    const hit = new Set(match(f));
    for (let i = rows.length - 1; i >= 0; i--) if (hit.has(rows[i])) rows.splice(i, 1);
    return { deletedCount: hit.size };
  };
  Model.updateOne = async (f, u) => {
    const rec = match(f)[0];
    if (rec) apply(rec, u);
    return { matchedCount: rec ? 1 : 0, modifiedCount: rec ? 1 : 0 };
  };
  Model.updateMany = async (f, u) => {
    const hit = match(f);
    hit.forEach(r => apply(r, u));
    return { matchedCount: hit.length, modifiedCount: hit.length };
  };
  Model.findOneAndUpdate = (f, u, opts = {}) => {
    let rec = match(f)[0];
    if (!rec && opts.upsert) rec = add(Object.assign({}, f));
    if (rec) apply(rec, u);
    return query(rec || null);
  };
  Model.findByIdAndUpdate = (id, u, opts) => Model.findOneAndUpdate({ _id: id }, u, opts);
  rows.add = add;
  return rows;
}

module.exports = { fakeModel };
