'use strict';

/** Plain-text notice rendering: no markup, no control characters, every value length-capped. */
const { TYPES } = require('./types');

const LIMITS = { title: 140, body: 600, param: 200, message: 600 };

function plain(value, max) {
  if (value === null || value === undefined) return '';
  const text = String(value)
    .replace(/<[^>]*>/g, ' ')
    .replace(/[<>]/g, ' ')
    .replace(/[\u0000-\u001f\u007f]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (text.length <= max) return text;
  // Cut by code points so an emoji is never split in half.
  let out = '';
  for (const ch of text) {
    if (out.length + ch.length > max - 1) break;
    out += ch;
  }
  return out + '…';
}

function render(typeName, params) {
  const def = Object.prototype.hasOwnProperty.call(TYPES, typeName) ? TYPES[typeName] : null;
  if (!def) throw new Error(`Unknown notification type: ${plain(typeName, 64)}`);
  const clean = {};
  for (const [key, value] of Object.entries(params || {})) {
    clean[key] = plain(value, key === 'message' || key === 'detail' ? LIMITS.message : LIMITS.param);
  }
  const out = def.template(clean);
  // `detail` is the module's own sentence for this person; it replaces the template body.
  return { title: plain(out.title, LIMITS.title), body: plain(clean.detail || out.body, LIMITS.body) };
}

module.exports = { render, plain };
