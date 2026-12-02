/**
 * tests/helpers/memoryStore.js
 * The raw write operations of the archive (insert, remove, replace by _id) on the fake tables.
 * `fail.remove = n` makes the n-th removal call throw, to stop a run half-way.
 */
'use strict';

function memoryStore(w) {
  const rows = model => w.tables[w.key(model.modelName)];
  const calls = [];
  const fail = {};
  return {
    calls,
    fail,
    async remove(model, ids) {
      calls.push(`remove:${model.modelName}:${ids.length}`);
      if (fail.remove !== undefined && --fail.remove === 0) throw new Error('disk full');
      const wanted = new Set(ids.map(String));
      const list = rows(model);
      for (let i = list.length - 1; i >= 0; i--) if (wanted.has(String(list[i]._id))) list.splice(i, 1);
    },
    async insert(model, docs) {
      const list = rows(model);
      const have = new Set(list.map(r => String(r._id)));
      for (const doc of docs) if (!have.has(String(doc._id))) list.push(doc);
    },
    async replace(model, doc) {
      const list = rows(model);
      const i = list.findIndex(r => String(r._id) === String(doc._id));
      if (i >= 0) list[i] = doc;
      else list.push(doc);
    }
  };
}

module.exports = { memoryStore };
