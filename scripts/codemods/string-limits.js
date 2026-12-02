#!/usr/bin/env node
'use strict';

/**
 * scripts/codemods/string-limits.js (IV3-T2)
 *
 * Pass 1: Adds trim, maxlength (plus lowercase/match where appropriate) to String & [String] fields.
 * Pass 2: Adds array length validate caps to subdocument arrays ([SubSchema] and [{ ... }]).
 *
 * Usage:
 *   node scripts/codemods/string-limits.js --dry-run
 *   node scripts/codemods/string-limits.js
 */

const fs = require('fs');
const path = require('path');
const acorn = require('acorn');
const walk = require('acorn-walk');

const MODELS_DIR = path.join(process.cwd(), 'models');
const DRY_RUN = process.argv.includes('--dry-run');

function classifyStringField(name) {
  const n = String(name || '');
  const l = n.toLowerCase();

  if (/(encrypted|ciphertext|payload|signature|jwk|pem|certificate|privatekey|publickey|keypair|svg|html|diff|snapshot|filebufferbase64)/i.test(n)) {
    return { maxlength: 524288, trim: false, kind: 'encoded/blob' };
  }
  if (/password|passhash|hash|salt|token|secret|nonce|cookie|useragent|^ua$/i.test(l)) {
    const len = /token|secret|useragent|^ua$/.test(l) ? 2048 : 256;
    return { maxlength: len, trim: !/password|hash|salt/.test(l), kind: 'auth/token' };
  }
  if (/email/.test(l)) {
    return { maxlength: 254, trim: true, lowercase: true, emailMatch: true, kind: 'email' };
  }
  if (/^username$/.test(l)) {
    return { maxlength: 120, trim: true, lowercase: true, kind: 'username' };
  }
  if (/url|link|href|avatar|photo|icon|path|endpoint|webhook|redirect/.test(l)) {
    return { maxlength: 2048, trim: true, kind: 'url/path' };
  }
  if (/note|desc|comment|body|content|bio|text|prompt|summary|details|detail|reason|remark|message|msg|error|warning|feedback|address|location|criteria|rule|formula|statement|oldvalue|newvalue|current$/.test(l)) {
    const isShort = /reason|remark|message|msg|summary|error|warning|address|details|detail/.test(l) && !/note|desc|comment|body|content|statement|oldvalue|newvalue/.test(l);
    return { maxlength: isShort ? 500 : 2000, trim: true, kind: isShort ? 'reason/short-note' : 'note/desc' };
  }
  if (/code$/.test(l) || l === 'code') {
    return { maxlength: 64, trim: true, codeMatch: true, kind: 'code' };
  }
  if (/^(id|_id|by|from|to|part|band|tier|step|unit|flag|tag|tags|tab|page|via|way|cmd|op|env|week|month|year|seed|effort|session|card|start|end|field|ref|perm|ua|screen|lang|number|class|rollno|md5|residency|relation|option|decision|component|timingset|shortform|resolution|slug|campus|coverage|opensat)$|id$|trackid|key$|hash$|checksum|thumbprint|sessionclass|editedfield|pin$|otp$|ip$|sem$|semester|year|day|date|time|slot|period|version|type$|status$|role|mode|scope|level|kind|action|category|severity|module|subtype|platform|browser|os|batch|reg|regulation|dept|room|hall|floor|bed|curfew|phone|mobile|gender|weekday|timezone|tz$|format|mime|ext|state$|method|source|result|provider|countsas|codeused|phase|stage|priority|direction|channel|origin|target|trigger|guard|lock|sha256|duplicateflag|migratedfrom|revertsgroup|wifispeed|employeeno|department|fingerprint/.test(l)) {
    return { maxlength: 64, trim: true, kind: 'id/code/enum-str' };
  }
  if (/by$|name|title|label|subject|teacher|student|faculty|program|course|section|venue|building|block|hostel|branch|degree|designation|club|event|activity|company|sponsor|organizer|city|topic|author|approver|owner|warden|hod|advisor|coordinator|reviewer|actor|sender|recipient|creator|updater|identifier|destination|user$|geo$|headclass|primaryoutcome/.test(l)) {
    return { maxlength: 120, trim: true, kind: 'name/title/label' };
  }

  return { maxlength: 500, trim: true, kind: 'fallback-text', unclassified: true };
}

function classifyArrayCap(name) {
  const l = String(name || '').toLowerCase();
  if (/row|grid|slot|entry|entries|item|student|record|attendance|history|log|move|version|change|audit|cell|class|stage|notification|notified|booking/.test(l)) {
    return 2000;
  }
  return 200;
}

function getPropName(prop) {
  if (!prop || !prop.key) return '';
  if (prop.key.type === 'Identifier') return prop.key.name;
  if (prop.key.type === 'Literal') return String(prop.key.value);
  return '';
}

function isIdent(node, name) {
  return node && node.type === 'Identifier' && node.name === name;
}

function isStringArrayExpr(node) {
  return node && node.type === 'ArrayExpression' && node.elements.length === 1 && isIdent(node.elements[0], 'String');
}

function isMongooseTypeDescriptor(objExpr) {
  if (!objExpr || objExpr.type !== 'ObjectExpression') return false;
  const typeProp = objExpr.properties.find(p => p.type === 'Property' && getPropName(p) === 'type');
  if (!typeProp || !typeProp.value) return false;
  // Wait: if `type: { type: String, ... }`, this outer ObjectExpression is a nested subdocument whose field is literally named "type"!
  if (typeProp.value.type === 'ObjectExpression') return false;
  if (typeProp.value.type === 'ArrayExpression' && typeProp.value.elements.length === 1) {
    const el = typeProp.value.elements[0];
    if (el && el.type === 'ObjectExpression') {
      const innerType = el.properties.find(p => p.type === 'Property' && getPropName(p) === 'type');
      // If el has { type: ... } AND other sibling keys in objExpr like required/default/enum -> typeProp IS a descriptor ONLY if el itself is a type descriptor
      if (!innerType) return true; // [{ fieldA: ... }] nested subdoc array
    }
  }
  return true;
}

function isMongooseSchemaCall(node) {
  if (!node || node.type !== 'NewExpression' || !node.arguments.length) return false;
  const c = node.callee;
  if (c.type === 'Identifier' && c.name === 'Schema') return true;
  if (c.type === 'MemberExpression' && c.property?.name === 'Schema') return true;
  return false;
}

function isSubdocArrayExpr(node) {
  if (!node || node.type !== 'ArrayExpression' || node.elements.length !== 1) return false;
  const el = node.elements[0];
  if (!el) return false;
  if (el.type === 'Identifier') {
    return /Schema$/.test(el.name);
  }
  if (el.type === 'ObjectExpression') {
    if (!isMongooseTypeDescriptor(el)) return true; // [{ a: String, ... }]
    const tp = el.properties.find(p => p.type === 'Property' && getPropName(p) === 'type');
    return Boolean(tp && tp.value?.type === 'Identifier' && /Schema$/.test(tp.value.name));
  }
  return false;
}

function parseAst(src) {
  try {
    return acorn.parse(src, { ecmaVersion: 'latest', sourceType: 'script', allowHashBang: true });
  } catch (_) {
    return acorn.parse(src, { ecmaVersion: 'latest', sourceType: 'module' });
  }
}

function applyEdits(src, edits) {
  if (!edits.length) return src;
  edits.sort((a, b) => b.pos - a.pos || b.replaceEnd - a.replaceEnd);
  let out = src;
  let lastStart = Infinity;
  for (const e of edits) {
    if (e.replaceEnd > lastStart) continue;
    out = out.slice(0, e.pos) + e.text + out.slice(e.replaceEnd);
    lastStart = e.pos;
  }
  return out;
}

function processFile(filePath) {
  const origSrc = fs.readFileSync(filePath, 'utf8');
  const unclassified = [];

  // ── PASS 1: String & [String] fields ──
  const ast1 = parseAst(origSrc);
  const stringEdits = [];

  function handleStringDescriptor(val, key, prefix) {
    const hasMax = val.properties.some(p => p.type === 'Property' && /^maxlength$/i.test(getPropName(p)));
    const hasTrim = val.properties.some(p => p.type === 'Property' && getPropName(p) === 'trim');
    const hasLower = val.properties.some(p => p.type === 'Property' && getPropName(p) === 'lowercase');
    const hasUpper = val.properties.some(p => p.type === 'Property' && getPropName(p) === 'uppercase');
    const hasMatch = val.properties.some(p => p.type === 'Property' && getPropName(p) === 'match');
    const hasEnum = val.properties.some(p => p.type === 'Property' && getPropName(p) === 'enum');

    const cls = classifyStringField(key);
    if (cls.unclassified) unclassified.push(`${path.basename(filePath)}:${prefix}${key}`);
    const additions = [];
    if (!hasMax) additions.push(`maxlength: ${cls.maxlength}`);
    if (!hasTrim && cls.trim) additions.push('trim: true');
    if (!hasLower && !hasUpper && cls.lowercase) additions.push('lowercase: true');
    if (!hasMatch && !hasEnum && cls.emailMatch) additions.push('match: /^(?:$|[^\\s@]+@[^\\s@]+\\.[^\\s@]+)$/');
    if (!hasMatch && !hasEnum && cls.codeMatch) additions.push('match: /^(?:$|[A-Za-z0-9._:/ -]+)$/');

    if (additions.length && val.properties.length > 0) {
      const last = val.properties[val.properties.length - 1];
      stringEdits.push({ pos: last.end, replaceEnd: last.end, text: ', ' + additions.join(', ') });
    }
  }

  function walkPass1(objExpr, prefix = '') {
    if (!objExpr || objExpr.type !== 'ObjectExpression') return;
    for (const prop of objExpr.properties) {
      if (prop.type !== 'Property') continue;
      const key = getPropName(prop);
      if (!key || key === '_id' || key === '__v') continue;
      const val = prop.value;
      if (!val) continue;

      if (val.type === 'ObjectExpression') {
        if (isMongooseTypeDescriptor(val)) {
          const typeProp = val.properties.find(p => p.type === 'Property' && getPropName(p) === 'type');
          if (isIdent(typeProp.value, 'String')) {
            handleStringDescriptor(val, key, prefix);
            continue;
          }
          if (isStringArrayExpr(typeProp.value)) {
            const cls = classifyStringField(key);
            const parts = ['type: String', `maxlength: ${cls.maxlength}`];
            if (cls.trim) parts.push('trim: true');
            stringEdits.push({ pos: typeProp.value.start, replaceEnd: typeProp.value.end, text: `[{ ${parts.join(', ')} }]` });
            continue;
          }
          if (typeProp.value.type === 'ArrayExpression' && typeProp.value.elements.length === 1) {
            const el = typeProp.value.elements[0];
            if (el && el.type === 'ObjectExpression') {
              if (isMongooseTypeDescriptor(el) && isIdent(el.properties.find(p => getPropName(p) === 'type')?.value, 'String')) {
                handleStringDescriptor(el, key, prefix);
              } else if (!isMongooseTypeDescriptor(el)) {
                walkPass1(el, `${prefix}${key}.`);
              }
            }
            continue;
          }
        } else {
          walkPass1(val, `${prefix}${key}.`);
          continue;
        }
      }

      if (isIdent(val, 'String')) {
        const cls = classifyStringField(key);
        if (cls.unclassified) unclassified.push(`${path.basename(filePath)}:${prefix}${key}`);
        const parts = ['type: String', `maxlength: ${cls.maxlength}`];
        if (cls.trim) parts.push('trim: true');
        if (cls.lowercase) parts.push('lowercase: true');
        if (cls.emailMatch) parts.push('match: /^(?:$|[^\\s@]+@[^\\s@]+\\.[^\\s@]+)$/');
        if (cls.codeMatch) parts.push('match: /^(?:$|[A-Za-z0-9._:/ -]+)$/');
        stringEdits.push({ pos: val.start, replaceEnd: val.end, text: `{ ${parts.join(', ')} }` });
        continue;
      }

      if (isStringArrayExpr(val)) {
        const cls = classifyStringField(key);
        const parts = ['type: String', `maxlength: ${cls.maxlength}`];
        if (cls.trim) parts.push('trim: true');
        stringEdits.push({ pos: val.start, replaceEnd: val.end, text: `[{ ${parts.join(', ')} }]` });
        continue;
      }

      if (val.type === 'ArrayExpression' && val.elements.length === 1) {
        const el = val.elements[0];
        if (el && el.type === 'ObjectExpression') {
          if (isMongooseTypeDescriptor(el) && isIdent(el.properties.find(p => getPropName(p) === 'type')?.value, 'String')) {
            handleStringDescriptor(el, key, prefix);
          } else if (!isMongooseTypeDescriptor(el)) {
            walkPass1(el, `${prefix}${key}.`);
          }
        }
      }
    }
  }

  walk.simple(ast1, {
    NewExpression(node) {
      if (isMongooseSchemaCall(node) && node.arguments[0]?.type === 'ObjectExpression') {
        walkPass1(node.arguments[0]);
      }
    }
  });

  const midSrc = DRY_RUN ? origSrc : applyEdits(origSrc, stringEdits);

  // ── PASS 2: Subdocument Array Caps ──
  const ast2 = parseAst(midSrc);
  const arrayEdits = [];

  function walkPass2(objExpr) {
    if (!objExpr || objExpr.type !== 'ObjectExpression') return;
    for (const prop of objExpr.properties) {
      if (prop.type !== 'Property') continue;
      const key = getPropName(prop);
      if (!key || key === '_id' || key === '__v') continue;
      const val = prop.value;
      if (!val) continue;

      if (val.type === 'ObjectExpression') {
        if (isMongooseTypeDescriptor(val)) {
          const typeProp = val.properties.find(p => p.type === 'Property' && getPropName(p) === 'type');
          if (typeProp && isSubdocArrayExpr(typeProp.value)) {
            const el = typeProp.value.elements[0];
            if (el && el.type === 'ObjectExpression' && !isMongooseTypeDescriptor(el)) {
              walkPass2(el);
            }
            const hasValidate = val.properties.some(p => p.type === 'Property' && getPropName(p) === 'validate');
            if (!hasValidate && val.properties.length > 0) {
              const cap = classifyArrayCap(key);
              const last = val.properties[val.properties.length - 1];
              arrayEdits.push({
                pos: last.end,
                replaceEnd: last.end,
                text: `, validate: { validator: v => !Array.isArray(v) || v.length <= ${cap}, message: '${key} exceeds max length ${cap}' }`
              });
            }
          }
        } else {
          walkPass2(val);
        }
        continue;
      }

      if (isSubdocArrayExpr(val)) {
        const el = val.elements[0];
        if (el && el.type === 'ObjectExpression' && !isMongooseTypeDescriptor(el)) {
          walkPass2(el);
        }
        const cap = classifyArrayCap(key);
        const rawEl = midSrc.slice(val.start, val.end);
        arrayEdits.push({
          pos: val.start,
          replaceEnd: val.end,
          text: `{ type: ${rawEl}, validate: { validator: v => !Array.isArray(v) || v.length <= ${cap}, message: '${key} exceeds max length ${cap}' } }`
        });
      }
    }
  }

  walk.simple(ast2, {
    NewExpression(node) {
      if (isMongooseSchemaCall(node) && node.arguments[0]?.type === 'ObjectExpression') {
        walkPass2(node.arguments[0]);
      }
    }
  });

  let finalSrc = midSrc;
  if (!DRY_RUN && arrayEdits.length > 0) {
    // Innermost arrays first if nested; skip outer overlap OR actually wrap bottom-up cleanly:
    // Because inner array literals sit strictly inside outer array literal spans, we process in descending length?
    // No: applyEdits skips nested overlaps; instead, apply nested edits recursively by running single-level or iterating once!
    finalSrc = applyEdits(midSrc, arrayEdits);
  }

  // Re-run a quick Pass 2b for outer parent subdoc arrays that enclosed inner subdoc arrays
  let pass2bCount = 0;
  if (!DRY_RUN) {
    const ast2b = parseAst(finalSrc);
    const outerEdits = [];
    const curWalk = (objExpr) => {
      if (!objExpr || objExpr.type !== 'ObjectExpression') return;
      for (const prop of objExpr.properties) {
        if (prop.type !== 'Property') continue;
        const key = getPropName(prop);
        const val = prop.value;
        if (!val) continue;
        if (val.type === 'ObjectExpression') {
          if (isMongooseTypeDescriptor(val)) {
            const tp = val.properties.find(p => p.type === 'Property' && getPropName(p) === 'type');
            if (tp && isSubdocArrayExpr(tp.value)) {
              const el = tp.value.elements[0];
              if (el && el.type === 'ObjectExpression' && !isMongooseTypeDescriptor(el)) curWalk(el);
              if (!val.properties.some(p => p.type === 'Property' && getPropName(p) === 'validate')) {
                const cap = classifyArrayCap(key);
                const last = val.properties[val.properties.length - 1];
                outerEdits.push({ pos: last.end, replaceEnd: last.end, text: `, validate: { validator: v => !Array.isArray(v) || v.length <= ${cap}, message: '${key} exceeds max length ${cap}' }` });
              }
            }
          } else curWalk(val);
        } else if (isSubdocArrayExpr(val)) {
          const cap = classifyArrayCap(key);
          outerEdits.push({ pos: val.start, replaceEnd: val.end, text: `{ type: ${finalSrc.slice(val.start, val.end)}, validate: { validator: v => !Array.isArray(v) || v.length <= ${cap}, message: '${key} exceeds max length ${cap}' } }` });
        }
      }
    };
    walk.simple(ast2b, { NewExpression(n) { if (isMongooseSchemaCall(n) && n.arguments[0]?.type === 'ObjectExpression') curWalk(n.arguments[0]); } });
    if (outerEdits.length) {
      finalSrc = applyEdits(finalSrc, outerEdits);
      pass2bCount = outerEdits.length;
    }
    if (finalSrc !== origSrc) fs.writeFileSync(filePath, finalSrc, 'utf8');
  }

  return { file: path.basename(filePath), edits: stringEdits.length + arrayEdits.length + pass2bCount, unclassified };
}

const files = fs.readdirSync(MODELS_DIR).filter(f => f.endsWith('.model.js')).sort();
let totalEdits = 0;
const allUnclassified = [];

for (const f of files) {
  const res = processFile(path.join(MODELS_DIR, f));
  totalEdits += res.edits;
  allUnclassified.push(...res.unclassified);
  if (res.edits > 0) {
    console.log(`${DRY_RUN ? '[DRY] ' : ''}${res.file}: ${res.edits} update(s)`);
  }
}

console.log(`Total edits ${DRY_RUN ? '(dry-run)' : 'applied'}: ${totalEdits}`);
if (allUnclassified.length) {
  console.log(`Unclassified fields (${allUnclassified.length}): ${allUnclassified.join(', ')}`);
}
