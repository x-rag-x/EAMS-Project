'use strict';

/**
 * The raw writes an archive run makes. They go to the collection directly: documents are restored
 * exactly as they were, and the trust ledger (which refuses deletes by design, A-S11) can be moved.
 * Only the archive runner, undo and the grievance job use this.
 */
const mongoStore = {
  async remove(model, ids) {
    await model.collection.deleteMany({ _id: { $in: ids } });
  },
  async insert(model, docs) {
    if (!docs.length) return;
    // Already-restored documents are skipped, so a repeated undo is harmless.
    await model.collection.insertMany(docs, { ordered: false }).catch(err => {
      const codes = (err.writeErrors || []).map(e => e.code);
      if (!(err.code === 11000 || (codes.length && codes.every(c => c === 11000)))) throw err;
    });
  },
  async replace(model, doc) {
    await model.collection.replaceOne({ _id: doc._id }, doc, { upsert: true });
  }
};

module.exports = { mongoStore };
