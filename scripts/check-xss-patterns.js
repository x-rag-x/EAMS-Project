#!/usr/bin/env node
/**
 * Security audit script: detects unescaped user input and dynamic field interpolations in frontend files.
 * Flags: reason, name, regNo, className, subjectName, message concatenated outside escapeHtml / textContent.
 */
const fs = require('fs');
const path = require('path');

const targetArg = process.argv[2];
const TARGET_PATH = targetArg ? path.resolve(process.cwd(), targetArg) : path.resolve(__dirname, '..', 'public', 'js');

// Patterns targeting potential stored-XSS sinks in HTML string concatenation
const DYNAMIC_FIELD_PATTERNS = [
  // 1. reason variables
  /(\+\s*[\w\.]*reason\b[^\+]*\+|title=["']\s*\+\s*[\w\.]*reason\b|`[^`]*\$\{[\w\.]*reason\}[^`]*`)/i,
  // 2. regNo / registerNo variables
  /(\+\s*[\w\.]*(?:regNo|registerNo)\b[^\+]*\+|`[^`]*\$\{[\w\.]*(?:regNo|registerNo)\}[^`]*`)/i,
  // 3. className variables in HTML markup
  /(\+\s*[\w\.]*className\b[^\+]*\+|`[^`]*\$\{[\w\.]*className\}[^`]*`)/i,
  // 4. subjectName variables in HTML markup
  /(\+\s*[\w\.]*subjectName\b[^\+]*\+|`[^`]*\$\{[\w\.]*subjectName\}[^`]*`)/i,
  // 5. entity name variables (studentName, deptName, c.name, s.name, row.name, item.name, student.name, substituteTeacherName)
  /(\+\s*[\w\.]*(?:studentName|deptName|substituteTeacherName|(?:\b(?:c|s|row|item|student|institution)\.name))\b[^\+]*\+|`[^`]*\$\{[\w\.]*(?:studentName|deptName|substituteTeacherName|(?:\b(?:c|s|row|item|student|institution)\.name))\}[^`]*`)/i,
  // 6. error/response message variables concatenated in HTML contexts
  /(\+\s*[\w\.]*(?:err|error|res)\.message\b[^\+]*\+|`[^`]*\$\{[\w\.]*(?:err|error|res)\.message\}[^`]*`)/i,
  // 7. academicYear, courseType variables in HTML markup
  /(\+\s*[\w\.]*(?:academicYear|courseType)\b[^\+]*\+|`[^`]*\$\{[\w\.]*(?:academicYear|courseType)\}[^`]*`)/i,
  // 8. cleanName, displayName variables in HTML markup
  /(\+\s*[\w\.]*(?:cleanName|displayName)\b[^\+]*\+|`[^`]*\$\{[\w\.]*(?:cleanName|displayName)\}[^`]*`)/i,
  // 9. device and ip variables in HTML markup
  /(\+\s*[\w\.]*(?:\b[as]\.(?:device|ip))\b[^\+]*\+|`[^`]*\$\{[\w\.]*(?:\b[as]\.(?:device|ip))\}[^`]*`)/i,
  // 10. a student record field concatenated straight after markup, e.g. '<td>' + (student.name || x)
  />[^'"]*['"]\s*\+\s*\(?\s*(?:student|stu|st)\.(?:name|fullName|firstName|regNo|registerNo|rollNo|className|deptName|branch|batch|courseType|email|phone|username|trackId)\b/,
];

let violations = 0;

function isExpressionEscaped(snippet) {
  return /(?:escapeHtml|esc|encodeURIComponent)\s*\(/.test(snippet);
}

function isWrappedInEscapeCall(line, pos) {
  // Walk backwards from pos tracking parenthesis depth to check whether match lies inside escapeHtml(...) / esc(...) / encodeURIComponent(...)
  let depth = 0;
  for (let i = pos - 1; i >= 0; i--) {
    const ch = line[i];
    if (ch === ')') depth++;
    else if (ch === '(') {
      if (depth > 0) {
        depth--;
      } else {
        const before = line.slice(Math.max(0, i - 24), i);
        if (/(?:^|[^\w$])(?:escapeHtml|esc|encodeURIComponent)\s*$/.test(before)) {
          return true;
        }
      }
    }
  }
  return false;
}

function isLinePureNonHtmlCall(line) {
  // Pure DOM text assignment
  if (/\.(?:textContent|innerText|value)\s*=/.test(line)) {
    return true;
  }
  // Safe logging / toast / notification calls only when NOT inside HTML string concatenation
  if (
    /^\s*(?:console\.\w+|addLog|showToast|dbToast|notify|showPopup|recordHistory|logDiag)\s*\(/.test(line)
  ) {
    return true;
  }
  return false;
}

function scanFile(filePath) {
  const content = fs.readFileSync(filePath, 'utf8');
  const lines = content.split(/\r?\n/);
  lines.forEach((line, lineNum) => {
    const trimmed = line.trim();
    // Skip comments and blank lines
    if (!trimmed || trimmed.startsWith('//') || trimmed.startsWith('/*') || trimmed.startsWith('*')) return;
    if (isLinePureNonHtmlCall(trimmed)) return;

    for (const pattern of DYNAMIC_FIELD_PATTERNS) {
      const globalRe = new RegExp(pattern.source, pattern.flags.includes('g') ? pattern.flags : pattern.flags + 'g');
      let match;
      let flagged = false;
      while ((match = globalRe.exec(line)) !== null) {
        const matchedText = match[0] || '';
        // L13: Require THIS specific dynamic match to be inside escapeHtml/esc/encodeURIComponent, never letting another escaped arg silence it
        if (!isExpressionEscaped(matchedText) && !isWrappedInEscapeCall(line, match.index)) {
          console.error(`[XSS Violation] ${path.relative(process.cwd(), filePath)}:${lineNum + 1}: ${trimmed.substring(0, 120)}`);
          violations++;
          flagged = true;
          break;
        }
      }
      if (flagged) break;
    }
  });
}

function scanDir(dir) {
  const entries = fs.readdirSync(dir, { withFileTypes: true });
  for (const entry of entries) {
    const fullPath = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      scanDir(fullPath);
    } else if (entry.isFile() && entry.name.endsWith('.js')) {
      scanFile(fullPath);
    }
  }
}

console.log(`> Running frontend XSS scan for unescaped output on: ${path.relative(process.cwd(), TARGET_PATH)}`);
if (fs.existsSync(TARGET_PATH)) {
  if (fs.statSync(TARGET_PATH).isDirectory()) {
    scanDir(TARGET_PATH);
  } else {
    scanFile(TARGET_PATH);
  }
} else {
  console.error(`Error: Path ${TARGET_PATH} does not exist`);
  process.exit(1);
}

if (violations > 0) {
  console.error(`\n[FAIL] Found ${violations} unescaped dynamic output pattern(s). Please wrap with escapeHtml().`);
  process.exit(1);
} else {
  console.log('[PASS] No unescaped dynamic output patterns found.');
  process.exit(0);
}
