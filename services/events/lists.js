'use strict';

const M = require('../../models');

const KINDS = ['type', 'category', 'subCategory', 'level', 'role'];

const makeKey = name => String(name || '').trim().toLowerCase().replace(/\s+/g, ' ');

async function listItems({ kind = null, includeHidden = false, parentId = undefined } = {}) {
  const filter = {};
  if (kind) {
    if (!KINDS.includes(kind)) {
      const err = new Error(`Invalid list kind: ${kind}`);
      err.status = 400;
      throw err;
    }
    filter.kind = kind;
  }
  if (!includeHidden) {
    filter.hidden = false;
    filter.mergedInto = null;
  }
  if (parentId !== undefined) {
    filter.parentId = parentId || null;
  }
  return M.EventListItem.find(filter).sort({ kind: 1, name: 1 }).lean();
}

async function addItem({ kind, name, parentId = null }, actor) {
  if (!KINDS.includes(kind)) {
    const err = new Error(`Invalid list kind: ${kind}`);
    err.status = 400;
    throw err;
  }
  const cleanName = String(name || '').trim().replace(/\s+/g, ' ');
  if (!cleanName) {
    const err = new Error('Name is required');
    err.status = 400;
    throw err;
  }
  const nameKey = makeKey(cleanName);
  const pid = kind === 'subCategory' ? (parentId || null) : null;

  const existing = await M.EventListItem.findOne({ kind, parentId: pid, nameKey });
  if (existing) {
    if (existing.hidden && !existing.mergedInto) {
      existing.hidden = false;
      existing.name = cleanName;
      await existing.save();
    }
    return existing.toObject();
  }

  const created = await M.EventListItem.create({
    kind,
    name: cleanName,
    nameKey,
    parentId: pid,
    hidden: false,
    mergedInto: null,
    createdBy: { trackId: actor?.trackId || '', name: actor?.fullName || actor?.name || '' }
  });
  return created.toObject();
}

async function updateItem(id, { name, hidden, mergeIntoId }) {
  const item = await M.EventListItem.findById(id);
  if (!item) {
    const err = new Error('List item not found');
    err.status = 404;
    throw err;
  }

  if (mergeIntoId) {
    if (String(mergeIntoId) === String(item._id)) {
      const err = new Error('Cannot merge an item into itself');
      err.status = 400;
      throw err;
    }
    const target = await M.EventListItem.findById(mergeIntoId);
    if (!target || target.kind !== item.kind || target.mergedInto) {
      const err = new Error('Invalid merge target');
      err.status = 400;
      throw err;
    }

    const fieldMap = {
      type: 'typeId',
      category: 'categoryId',
      subCategory: 'subCategoryId',
      level: 'levelId'
    };
    const eventField = fieldMap[item.kind];
    if (eventField) {
      await M.CampusEvent.updateMany({ [eventField]: item._id }, { $set: { [eventField]: target._id } });
    }
    if (item.kind === 'role') {
      await M.CampusEvent.updateMany(
        { 'groups.roleId': item._id },
        { $set: { 'groups.$[g].roleId': target._id } },
        { arrayFilters: [{ 'g.roleId': item._id }] }
      );
    }
    if (item.kind === 'category') {
      await M.EventListItem.updateMany({ kind: 'subCategory', parentId: item._id }, { $set: { parentId: target._id } });
    }

    item.mergedInto = target._id;
    item.hidden = true;
    await item.save();
    return { item: item.toObject(), mergedInto: target.toObject() };
  }

  if (typeof name === 'string') {
    const cleanName = name.trim().replace(/\s+/g, ' ');
    if (!cleanName) {
      const err = new Error('Name cannot be empty');
      err.status = 400;
      throw err;
    }
    const nameKey = makeKey(cleanName);
    const conflict = await M.EventListItem.findOne({
      _id: { $ne: item._id },
      kind: item.kind,
      parentId: item.parentId,
      nameKey
    });
    if (conflict) {
      const err = new Error(`"${cleanName}" already exists in this list`);
      err.status = 409;
      throw err;
    }
    item.name = cleanName;
    item.nameKey = nameKey;
  }

  if (typeof hidden === 'boolean') {
    item.hidden = hidden;
  }

  await item.save();
  return { item: item.toObject() };
}

module.exports = {
  KINDS,
  makeKey,
  listItems,
  addItem,
  updateItem
};
