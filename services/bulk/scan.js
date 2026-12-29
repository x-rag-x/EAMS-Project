const ExcelJS = require('exceljs');
const { Readable } = require('stream');
const M = require('../../models');
const { getSchema, findColumn, normalizeHeader } = require('./schema');
const { isSudoCaller } = require('./access');
const { assertInScope } = require('../../middleware/auth');
const { normalizeYearRange, buildStudentTrackId, buildTeacherTrackId } = require('../../utils/yearFormat');
const { splitFirstLastName } = require('../../utils/nameFormat');
const { todayIST } = require('../../utils/institutionTime');
const { activeBatches, placeInBatch } = require('../terms/batches');

function isUnresolvedSharedString(cell) {
  const val = cell && cell.value !== undefined ? cell.value : cell;
  return Boolean(val && typeof val === 'object' && typeof val.sharedString === 'number');
}

function unresolvedSharedStringsError() {
  const err = new Error('UNRESOLVED_SHARED_STRINGS');
  err.code = 'UNRESOLVED_SHARED_STRINGS';
  return err;
}

/**
 * Robust cell value extraction handling strings, numbers, dates, richText, formulas, and hyperlinks
 */
function cellToText(cell) {
  if (cell === null || cell === undefined) return '';
  const val = cell.value !== undefined ? cell.value : cell;
  if (val === null || val === undefined) return '';
  if (typeof val === 'string') return val.trim();
  if (typeof val === 'number' || typeof val === 'boolean') return String(val).trim();
  if (val instanceof Date) return todayIST(val);
  if (typeof val === 'object') {
    if (val.text !== undefined) return String(val.text).trim();
    if (Array.isArray(val.richText)) {
      return val.richText.map(t => (t && t.text ? t.text : '')).join('').trim();
    }
    if (val.result !== undefined) return String(val.result).trim();
    if (val.error !== undefined) return '';
    return JSON.stringify(val);
  }
  return String(val).trim();
}

/**
 * Data cell text for the row reader. Formula cells and text starting with = + - @ are kept
 * as plain text with a leading apostrophe, so they can never run as formulas later
 * (security check "formulas"). Plain numbers such as -5 or +91 98400 are left alone.
 */
function dataCellText(cell, rowNumber, safety) {
  const val = cell && cell.value !== undefined ? cell.value : cell;
  const isFormula = Boolean(val && typeof val === 'object' && !(val instanceof Date) &&
    (val.formula !== undefined || val.sharedFormula !== undefined));
  let text = isFormula ? '=' + String(val.formula || val.sharedFormula || '').trim() : cellToText(cell);
  const risky = isFormula || (/^[=+\-@]/.test(text) && !/^[+-]?\d[\d\s().-]*$/.test(text));
  if (risky) {
    if (safety) {
      safety.formulaCount = (safety.formulaCount || 0) + 1;
      safety.formulaRows = safety.formulaRows || [];
      if (safety.formulaRows.length < 50 && !safety.formulaRows.includes(rowNumber)) safety.formulaRows.push(rowNumber);
    }
    text = "'" + text;
  }
  return text;
}

/** Columns the server fills from the class for an advisor's student import. */
const ADVISOR_LOCKED_KEYS = ['department', 'class', 'academicYear', 'batch'];

function lockedKeysFor(type, req) {
  const sc = req && req.scope;
  return (type === 'student' && sc && sc.locked && sc.classId) ? new Set(ADVISOR_LOCKED_KEYS) : new Set();
}

function editDistance(a, b) {
  a = String(a || '').toLowerCase().replace(/[^a-z0-9]/g, '');
  b = String(b || '').toLowerCase().replace(/[^a-z0-9]/g, '');
  const dp = Array.from({ length: a.length + 1 }, (_, i) => [i]);
  for (let j = 1; j <= b.length; j++) dp[0][j] = j;
  for (let i = 1; i <= a.length; i++) {
    for (let j = 1; j <= b.length; j++) {
      dp[i][j] = Math.min(dp[i - 1][j] + 1, dp[i][j - 1] + 1, dp[i - 1][j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    }
  }
  return dp[a.length][b.length];
}

/** "Missing column" error that lists what was found and the closest header for each missing column. */
function missingColumnsError(missing, unknownColumns, mappedHeaders) {
  const names = missing.map(c => c.label).join(', ');
  const found = mappedHeaders.concat(unknownColumns.map(u => u.header)).filter(Boolean);
  let msg = `Spreadsheet is missing required column(s): ${names}.`;
  if (found.length) msg += ` Columns found: ${found.slice(0, 30).join(', ')}.`;
  const hints = [];
  for (const c of missing) {
    let best = null;
    for (const u of unknownColumns) {
      const d = Math.min(editDistance(u.header, c.label), ...(c.aliases || []).map(a => editDistance(u.header, a)));
      if (d <= 3 && (!best || d < best.d)) best = { d, header: u.header };
    }
    if (best) hints.push(`"${best.header}" looks like ${c.label}`);
  }
  if (hints.length) msg += ` Closest match: ${hints.join('; ')}. Rename that column and upload again.`;
  const err = new Error(msg);
  err.missingColumns = missing.map(c => c.label);
  err.foundColumns = found;
  return err;
}

const EMAIL_OK = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

/** A one-field fix the advisor can accept on the review card ("Use kavin.p@college.edu"). */
function suggestFix(type, raw) {
  if (type !== 'student' || !raw) return null;
  const email = String(raw.email || '');
  if (email && !EMAIL_OK.test(email.trim())) {
    const to = email.trim().toLowerCase().replace(/\s+/g, '').replace(/,/g, '.').replace(/\.{2,}/g, '.').replace(/\.$/, '').replace(/@{2,}/g, '@');
    if (to !== email && EMAIL_OK.test(to)) return { field: 'email', label: 'Email', from: email, to };
  }
  const g = String(raw.gender || '').trim().toLowerCase();
  const genderMap = { m: 'Male', f: 'Female', boy: 'Male', girl: 'Female', o: 'Other' };
  if (genderMap[g]) return { field: 'gender', label: 'Gender', from: String(raw.gender), to: genderMap[g] };
  return null;
}

function classifyIssues(issues) {
  const text = (issues || []).join(' | ');
  if (/already exists|already taken|Duplicate/i.test(text)) return 'duplicate';
  return 'invalid';
}

/**
 * Executes chunked $in queries to prevent N+1 query performance degradation
 */
async function chunkedInLookup(model, field, values) {
  const uniqueVals = Array.from(new Set(values.filter(Boolean)));
  const foundSet = new Set();
  const CHUNK_SIZE = 1000;

  for (let i = 0; i < uniqueVals.length; i += CHUNK_SIZE) {
    const chunk = uniqueVals.slice(i, i + CHUNK_SIZE);
    const docs = await model.find({ [field]: { $in: chunk } }, { [field]: 1 }).lean();
    for (const d of docs) {
      if (d[field] !== undefined && d[field] !== null) {
        foundSet.add(String(d[field]).toLowerCase());
      }
    }
  }
  return foundSet;
}

/**
 * Core validation engine: parses workbook buffer, checks headers, detects in-file duplicates,
 * validates foreign keys with preloaded context, and reports progress.
 */
async function scanAndValidateWorkbook(type, buffer, req, { onProgress, safety } = {}) {
  const schema = getSchema(type);
  const lockedKeys = lockedKeysFor(type, req);
  const mappedHeaders = [];
  const { inspectZipCentralDirectory } = require('../../utils/uploadPolicy');

  const isXlsx = buffer && buffer.length >= 4 && buffer[0] === 0x50 && buffer[1] === 0x4B;
  const MAX_ROWS = 5000;
  const colIndexToKey = {};
  const unknownColumns = [];
  const mappedKeys = new Set();
  const parsedRows = [];
  let hasSheet = false;

  const initialFormulaCount = safety ? (safety.formulaCount || 0) : 0;
  const initialFormulaRows = safety && Array.isArray(safety.formulaRows) ? safety.formulaRows.slice() : [];

  const resetParseState = () => {
    Object.keys(colIndexToKey).forEach(k => delete colIndexToKey[k]);
    unknownColumns.length = 0;
    mappedKeys.clear();
    mappedHeaders.length = 0;
    parsedRows.length = 0;
    if (safety) {
      safety.formulaCount = initialFormulaCount;
      safety.formulaRows = initialFormulaRows.slice();
    }
  };

  const mapHeaderCell = (cell, colNum) => {
    const rawHeader = cellToText(cell);
    if (!rawHeader) return;
    const matchedCol = findColumn(type, rawHeader);
    if (matchedCol) {
      if (!mappedKeys.has(matchedCol.key)) {
        colIndexToKey[colNum] = matchedCol;
        mappedKeys.add(matchedCol.key);
        mappedHeaders.push(rawHeader);
      } else {
        const normRaw = normalizeHeader(rawHeader);
        const isCanonical = normRaw === normalizeHeader(matchedCol.label) || normRaw === normalizeHeader(matchedCol.key);
        if (isCanonical) {
          for (const k of Object.keys(colIndexToKey)) {
            if (colIndexToKey[k] && colIndexToKey[k].key === matchedCol.key) delete colIndexToKey[k];
          }
          colIndexToKey[colNum] = matchedCol;
          mappedHeaders.push(rawHeader);
        }
      }
    } else {
      unknownColumns.push({ colNum, header: rawHeader });
    }
  };

  const extractFromWorksheet = (worksheet) => {
    const headerRow = worksheet.getRow(1);
    headerRow.eachCell({ includeEmpty: false }, (cell, colNum) => {
      mapHeaderCell(cell, colNum);
    });

    const missingRequired = schema.columns.filter(c => c.required && !mappedKeys.has(c.key) && !lockedKeys.has(c.key));
    if (type === 'student' && !mappedKeys.has('registerNo') && !mappedKeys.has('rollNo')) {
      missingRequired.push({ key: 'registerNo', label: 'RegisterNo (or RollNo)' });
    }

    if (missingRequired.length > 0) {
      throw missingColumnsError(missingRequired, unknownColumns, mappedHeaders);
    }

    worksheet.eachRow({ includeEmpty: false }, (row, rowNum) => {
      if (rowNum === 1) return;
      if (parsedRows.length >= MAX_ROWS) {
        throw new Error(`Spreadsheet exceeds maximum limit of ${MAX_ROWS} rows. Please split into smaller batches.`);
      }
      const rowObj = {};
      let hasAnyData = false;
      row.eachCell({ includeEmpty: true }, (cell, colNum) => {
        const colDef = colIndexToKey[colNum];
        if (colDef) {
          const textVal = dataCellText(cell, rowNum, safety);
          rowObj[colDef.key] = textVal;
          if (textVal !== '') hasAnyData = true;
        }
      });
      if (hasAnyData) {
        parsedRows.push({ rowNumber: rowNum, data: rowObj });
      }
    });
  };

  if (isXlsx) {
    const zipCheck = inspectZipCentralDirectory(buffer, { maxEntries: 1000, maxUncompressedBytes: 50 * 1024 * 1024 });
    if (!zipCheck.ok) {
      throw new Error(zipCheck.error);
    }

    try {
      const reader = new ExcelJS.stream.xlsx.WorkbookReader(Readable.from(buffer), {
        worksheets: 'emit',
        sharedStrings: 'cache'
      });

      for await (const worksheetReader of reader) {
        if (hasSheet) break;
        hasSheet = true;
        let rowNum = 0;

        for await (const row of worksheetReader) {
          rowNum++;
          if (rowNum === 1) {
            row.eachCell({ includeEmpty: false }, (cell, colNum) => {
              if (isUnresolvedSharedString(cell)) throw unresolvedSharedStringsError();
              mapHeaderCell(cell, colNum);
            });

            const missingRequired = schema.columns.filter(c => c.required && !mappedKeys.has(c.key) && !lockedKeys.has(c.key));

            if (missingRequired.length > 0) {

              throw missingColumnsError(missingRequired, unknownColumns, mappedHeaders);

            }
            continue;
          }

          if (parsedRows.length >= MAX_ROWS) {
            throw new Error(`Spreadsheet exceeds maximum limit of ${MAX_ROWS} rows. Please split into smaller batches.`);
          }

          const rowObj = {};
          let hasAnyData = false;
          row.eachCell({ includeEmpty: true }, (cell, colNum) => {
            if (isUnresolvedSharedString(cell)) throw unresolvedSharedStringsError();
            const colDef = colIndexToKey[colNum];
            if (colDef) {
              const textVal = dataCellText(cell, rowNum, safety);
              rowObj[colDef.key] = textVal;
              if (textVal !== '') hasAnyData = true;
            }
          });
          if (hasAnyData) {
            parsedRows.push({ rowNumber: rowNum, data: rowObj });
          }
        }
      }
    } catch (err) {
      if (/reading 'sheets'/.test(String(err.message)) || err.code === 'UNRESOLVED_SHARED_STRINGS') {
        // Fallback for XLSX archives where sheet XML precedes workbook.xml or sharedStrings are unresolved by WorkbookReader
        resetParseState();
        const workbook = new ExcelJS.Workbook();
        try {
          await workbook.xlsx.load(buffer);
        } catch (loadErr) {
          throw new Error('Invalid spreadsheet file: ' + loadErr.message);
        }
        const worksheet = workbook.worksheets[0];
        if (!worksheet) throw new Error('Spreadsheet contains no sheets');
        hasSheet = true;
        extractFromWorksheet(worksheet);
      } else {
        if (/missing required column|exceeds maximum limit|Central Directory|uncompressed/i.test(err.message)) throw err;
        throw new Error('Invalid spreadsheet file: ' + err.message);
      }
    }

    if (!hasSheet) throw new Error('Spreadsheet contains no sheets');
  } else {
    const workbook = new ExcelJS.Workbook();
    try {
      await workbook.csv.read(Readable.from(buffer));
    } catch (err) {
      throw new Error('Invalid spreadsheet file: ' + err.message);
    }

    const worksheet = workbook.worksheets[0];
    if (!worksheet) throw new Error('Spreadsheet contains no sheets');
    extractFromWorksheet(worksheet);
  }

  if (!parsedRows.length) {
    throw new Error('Spreadsheet has no data rows');
  }

  // Scope check for department creation — fail-fast before preloading reference context
  const isSudo = isSudoCaller(req?.user);
  if (type === 'dept' && !isSudo) {
    throw new Error('Department creation requires global administrator privileges');
  }

  // Preload reference context & Chunked DB lookups
  const canQueryRooms = type === 'class' && M.Room && typeof M.Room.find === 'function' && (!M.Room.db || M.Room.db.readyState === 1);
  const [allDepts, allClasses, allSubjects, allRooms, activeYearDoc, activeYears] = await Promise.all([
    M.Department.find({}).lean(),
    M.Class.find({}).lean(),
    M.Subject.find({}).lean(),
    canQueryRooms ? M.Room.find({}).lean() : Promise.resolve([]),
    M.Year.findOne({ isCurrent: true }).select('academicYear').lean(),
    activeBatches()
  ]);

  // Advisor class lock: department, class, academic year and batch come from the class.
  let lock = null;
  if (lockedKeys.size) {
    const cls = allClasses.find(c => String(c._id) === String(req.scope.classId));
    const dept = cls ? allDepts.find(d => String(d._id) === String(cls.deptId)) : null;
    if (!cls || !dept) throw new Error('The class for this import no longer exists. Ask the Sudo Admin to check Admin › Classes.');
    lock = {
      cls,
      dept,
      values: {
        department: dept.name,
        class: cls.name,
        academicYear: (activeYearDoc && activeYearDoc.academicYear) || '',
        batch: cls.batch || ''
      }
    };
  }

  const knownBatches = activeYears.map(b => b.toLowerCase());
  const placeRefusal = new Map(); // one lookup per batch, year and semester of the file

  // Preload DB existence sets in chunks of 1000
  let existingUsernames = new Set();
  let existingRegNos = new Set();
  let existingRollNos = new Set();
  let existingEmpNos = new Set();

  if (type === 'student') {
    const fileUsernames = parsedRows.map(r => r.data.username).filter(Boolean);
    const fileRegNos = parsedRows.map(r => r.data.registerNo).filter(Boolean);
    const fileRollNos = parsedRows.map(r => r.data.rollNo).filter(Boolean).map(v => String(v).trim().toUpperCase());
    [existingUsernames, existingRegNos, existingRollNos] = await Promise.all([
      chunkedInLookup(M.User, 'username', fileUsernames.map(u => u.toLowerCase())),
      chunkedInLookup(M.Student, 'registerNo', fileRegNos),
      chunkedInLookup(M.Student, 'rollNo', fileRollNos)
    ]);
  } else if (type === 'teacher') {
    const fileUsernames = parsedRows.map(r => r.data.username).filter(Boolean);
    const fileEmpNos = parsedRows.map(r => r.data.employeeNo).filter(Boolean);
    [existingUsernames, existingEmpNos] = await Promise.all([
      chunkedInLookup(M.User, 'username', fileUsernames.map(u => u.toLowerCase())),
      chunkedInLookup(M.Teacher, 'employeeNo', fileEmpNos)
    ]);
  }

  // In-file duplicate tracking maps
  const seenUsernames = new Map();
  const seenRegNos = new Map();
  const seenRollNos = new Map();
  const seenEmpNos = new Map();
  const seenDeptCodes = new Map();
  const seenDeptNames = new Map();
  const seenClassNames = new Map();
  const seenSubjectCodes = new Map();
  const seenSubjectCourseCodes = new Map();

  const eligibleRows = [];
  const skippedRows = [];

  // Validate rows with batch yielding
  for (let i = 0; i < parsedRows.length; i++) {
    const { rowNumber, data: rawData } = parsedRows[i];
    const rowIssues = [];
    const normalizedData = {};
    let outsideScope = null;
    let fix = null;
    const sheetData = { ...rawData };

    if (lock) {
      const dv = String(rawData.department || '').trim().toLowerCase();
      const cv = String(rawData.class || '').trim().toLowerCase();
      if (dv && dv !== String(lock.dept.name).toLowerCase() && dv !== String(lock.dept.code || '').toLowerCase()) {
        outsideScope = `Department says ${String(rawData.department).trim()}. You can only import students into ${lock.cls.name}.`;
      } else if (cv && cv !== String(lock.cls.name).toLowerCase()) {
        outsideScope = `Class says ${String(rawData.class).trim()}. You can only import students into ${lock.cls.name}.`;
      }
      Object.assign(rawData, lock.values);
    }
    if (!outsideScope) {
      fix = suggestFix(type, rawData);
      if (fix) rawData[fix.field] = fix.to;
    }

    // Column normalization and schema validation
    for (const col of schema.columns) {
      const rawVal = rawData[col.key] || '';
      const normVal = col.normalize ? col.normalize(rawVal) : rawVal;
      normalizedData[col.key] = normVal;

      if (col.validate) {
        const issue = col.validate(normVal, rawVal);
        if (issue) rowIssues.push(issue);
      }
    }

    // Business domain validation per type
    if (type === 'student') {
      const { fullName, registerNo, rollNo, gender, academicYear, batch, courseType, branch, department: deptName, class: className, email, username, residency, admissionType, password } = normalizedData;
      const { firstName, lastName } = splitFirstLastName(fullName);

      if (!registerNo && !rollNo) {
        rowIssues.push('RegisterNo or RollNo missing');
      }

      // In-file duplicate checks
      if (registerNo) {
        const regLower = registerNo.toLowerCase();
        if (seenRegNos.has(regLower)) {
          rowIssues.push(`Duplicate RegisterNo "${registerNo}" in file (previously seen on row ${seenRegNos.get(regLower)})`);
        } else {
          seenRegNos.set(regLower, rowNumber);
        }
      }
      if (rollNo) {
        const rollLower = rollNo.toLowerCase();
        if (seenRollNos.has(rollLower)) {
          rowIssues.push(`Duplicate RollNo "${rollNo}" in file (previously seen on row ${seenRollNos.get(rollLower)})`);
        } else {
          seenRollNos.set(rollLower, rowNumber);
        }
      }

      if (username) {
        const uLower = username.toLowerCase();
        const RESERVED_USERNAMES = ['admin', 'administrator', 'system', 'root', 'sudo', 'superuser'];
        if (RESERVED_USERNAMES.includes(uLower) || uLower.startsWith('sb-') || uLower.startsWith('tr-')) {
          rowIssues.push(`Username "${username}" is reserved by the system`);
        } else if (seenUsernames.has(uLower)) {
          rowIssues.push(`Duplicate Username "${username}" in file (previously seen on row ${seenUsernames.get(uLower)})`);
        } else {
          seenUsernames.set(uLower, rowNumber);
        }
      }

      // Live DB duplicate checks
      if (registerNo && existingRegNos.has(registerNo.toLowerCase())) {
        rowIssues.push(`RegisterNo ${registerNo} already exists in database`);
      }
      if (rollNo && existingRollNos.has(rollNo.toLowerCase())) {
        rowIssues.push(`RollNo ${rollNo} already exists in database`);
      }
      if (username && existingUsernames.has(username.toLowerCase())) {
        rowIssues.push(`Username "${username}" already taken`);
      }

      // Department scope isolation
      const matchedDept = allDepts.find(d =>
        d.name.toLowerCase() === deptName.toLowerCase() ||
        d.code.toLowerCase() === deptName.toLowerCase()
      );
      if (!matchedDept && deptName) {
        rowIssues.push(`Department "${deptName}" not found`);
      } else if (matchedDept && !lock && !assertInScope(req, matchedDept._id, 'bulk')) {
        rowIssues.push(`Department "${deptName}" is outside your administrative scope`);
      }

      // Class verification & validation
      const matchedClass = allClasses.find(c => c.name.toLowerCase() === className.toLowerCase());
      if (!matchedClass && className) {
        rowIssues.push(`Class "${className}" not found in database`);
      } else if (matchedClass && matchedDept) {
        if (String(matchedClass.deptId) !== String(matchedDept._id)) {
          rowIssues.push(`Class "${className}" belongs to a different department`);
        }
      }

      if (outsideScope) {
        skippedRows.push({ rowNumber, name: fullName || '(blank)', issues: [outsideScope], data: sheetData, kind: 'outside_scope' });
      } else if (rowIssues.length) {
        if (fix) {
          // The suggested fix alone doesn't make the row valid: report it as it was in the sheet.
          rowIssues.unshift(`${fix.label} "${fix.from}" is not valid`);
        }
        skippedRows.push({ rowNumber, name: fullName || '(blank)', issues: rowIssues, data: sheetData, kind: classifyIssues(rowIssues) });
      } else {
        const trackId = buildStudentTrackId(registerNo || rollNo, matchedDept || deptName, batch, academicYear, allDepts);
        const readyRow = {
          rowNumber,
          data: {
            fullName,
            firstName,
            lastName,
            registerNo,
            rollNo: rollNo || '',
            trackId,
            gender,
            batch,
            academicYear,
            courseType,
            branch,
            department: matchedDept ? matchedDept.name : deptName,
            deptId: matchedDept ? matchedDept._id : null,
            class: className,
            classId: matchedClass ? matchedClass._id : null,
            residency,
            admissionType: (admissionType && String(admissionType).toLowerCase().includes('lateral')) ? 'Lateral Entry' : 'Regular',
            admissionCategory: /lateral/i.test(admissionType || '') ? 'lateral' : (/manage/i.test(admissionType || '') ? 'management' : 'regular'),
            email,
            username,
            password
          },
          isVerified: false,
          emailSent: false
        };
        if (fix) {
          // Ready once the advisor accepts the fix on the review card.
          skippedRows.push({
            rowNumber,
            name: fullName || '(blank)',
            issues: [`${fix.label} "${fix.from}" looks mistyped. Use ${fix.to}?`],
            data: sheetData,
            kind: 'fixable',
            fix: { field: fix.field, from: fix.from, to: fix.to },
            fixedData: readyRow.data
          });
        } else {
          eligibleRows.push(readyRow);
        }
      }
    } else if (type === 'teacher') {
      const { name, department: dn, employeeNo: empId, designation, username: user, password: pass, email, gender } = normalizedData;
      const { firstName, lastName } = splitFirstLastName(name);

      // In-file duplicate checks
      if (empId) {
        const empLower = empId.toLowerCase();
        if (seenEmpNos.has(empLower)) {
          rowIssues.push(`Duplicate EmployeeID "${empId}" in file (previously seen on row ${seenEmpNos.get(empLower)})`);
        } else {
          seenEmpNos.set(empLower, rowNumber);
        }
      }

      if (user) {
        const uLower = user.toLowerCase();
        const RESERVED_USERNAMES = ['admin', 'administrator', 'system', 'root', 'sudo', 'superuser'];
        if (RESERVED_USERNAMES.includes(uLower) || uLower.startsWith('sb-') || uLower.startsWith('tr-')) {
          rowIssues.push(`Username "${user}" is reserved by the system`);
        } else if (seenUsernames.has(uLower)) {
          rowIssues.push(`Duplicate Username "${user}" in file (previously seen on row ${seenUsernames.get(uLower)})`);
        } else {
          seenUsernames.set(uLower, rowNumber);
        }
      }

      // DB duplicates
      if (user && existingUsernames.has(user.toLowerCase())) {
        rowIssues.push(`Username "${user}" already taken`);
      }
      if (empId && existingEmpNos.has(empId.toLowerCase())) {
        rowIssues.push(`EmployeeID "${empId}" already exists`);
      }

      const matchedDept = allDepts.find(d =>
        d.name.toLowerCase() === dn.toLowerCase() ||
        d.code.toLowerCase() === dn.toLowerCase()
      );
      if (!matchedDept && dn) {
        rowIssues.push(`Department "${dn}" not found`);
      } else if (matchedDept && !assertInScope(req, matchedDept._id, 'bulk')) {
        rowIssues.push(`Department "${dn}" is outside your administrative scope`);
      }

      if (rowIssues.length) {
        skippedRows.push({ rowNumber, name: name || '(blank)', issues: rowIssues, data: rawData });
      } else {
        eligibleRows.push({
          rowNumber,
          data: {
            fullName: name,
            firstName,
            lastName,
            employeeNo: empId,
            trackId: buildTeacherTrackId(empId),
            department: matchedDept ? matchedDept.name : dn,
            deptId: matchedDept ? matchedDept._id : null,
            deptCode: matchedDept ? matchedDept.code : '',
            designation,
            username: user.toLowerCase(),
            password: pass,
            email,
            gender
          },
          isVerified: false,
          emailSent: false
        });
      }
    } else if (type === 'dept') {
      const { name, code, number, twoLetterCode, category } = normalizedData;

      if (category === 'programme') {
        if (!number) rowIssues.push('Number missing for Programme department');
        if (!twoLetterCode) rowIssues.push('TwoLetterCode missing for Programme department');
      }

      // In-file duplicate check
      if (code) {
        const cLower = code.toLowerCase();
        if (seenDeptCodes.has(cLower)) {
          rowIssues.push(`Duplicate Department Code "${code}" in file (previously seen on row ${seenDeptCodes.get(cLower)})`);
        } else {
          seenDeptCodes.set(cLower, rowNumber);
        }
      }
      if (name) {
        const nLower = name.toLowerCase();
        if (seenDeptNames.has(nLower)) {
          rowIssues.push(`Duplicate Department Name "${name}" in file (previously seen on row ${seenDeptNames.get(nLower)})`);
        } else {
          seenDeptNames.set(nLower, rowNumber);
        }
      }

      // Existing DB check
      if (code && allDepts.some(d => d.code.toUpperCase() === code.toUpperCase())) {
        rowIssues.push(`Department code "${code.toUpperCase()}" already exists`);
      }
      if (name && allDepts.some(d => d.name.toLowerCase() === name.toLowerCase())) {
        rowIssues.push(`Department name "${name}" already exists`);
      }

      if (rowIssues.length) {
        skippedRows.push({ rowNumber, name: name || '(blank)', issues: rowIssues, data: rawData });
      } else {
        const codeUpper = code.toUpperCase();
        eligibleRows.push({
          rowNumber,
          data: {
            name,
            code: codeUpper,
            twoLetterCode: twoLetterCode || '',
            threeLetterCode: codeUpper,
            number: number || '',
            category
          },
          isVerified: true
        });
      }
    } else if (type === 'class') {
      const { department: dn, hallNo: hall, sem, batch: batchVal, year: yr, name: explicitName } = normalizedData;

      if (batchVal && knownBatches.length && !knownBatches.includes(batchVal.toLowerCase())) {
        rowIssues.push(`Batch "${batchVal}" has no running semester. Add it on Manage, Years.`);
      }
      if (batchVal) {
        const key = [batchVal, yr, sem].join('|');
        if (!placeRefusal.has(key)) placeRefusal.set(key, await placeInBatch(batchVal, { year: yr, sem }).then(() => '', err => { if (err.code !== 'USE_SEMESTER_SWITCH') throw err; return err.message; }));
        if (placeRefusal.get(key)) rowIssues.push(placeRefusal.get(key));
      }

      const dept = allDepts.find(d =>
        d.name.toLowerCase() === dn.toLowerCase() ||
        d.code.toLowerCase() === dn.toLowerCase()
      );

      if (dept && !assertInScope(req, dept._id, 'bulk')) {
        rowIssues.push(`Department "${dn}" is outside your administrative scope`);
      }

      const batchParts = (batchVal || '').split('-').map(s => s.trim());
      const batchShort = batchParts.length === 2 ? `${batchParts[0].slice(-2)}-${batchParts[1].slice(-2)}` : (batchVal || '');
      const deptCodeVal = dept ? dept.code : dn;
      const className = explicitName || `${batchShort} ${deptCodeVal}`;
      const hallClean = hall ? String(hall).trim() : '';
      const matchedRoom = hallClean
        ? allRooms.find(r => (r.roomCode && r.roomCode.toLowerCase() === hallClean.toLowerCase()) || (r.name && r.name.toLowerCase() === hallClean.toLowerCase()))
        : null;

      // In-file duplicate check
      if (className) {
        const clLower = className.toLowerCase();
        if (seenClassNames.has(clLower)) {
          rowIssues.push(`Duplicate Class "${className}" in file (previously seen on row ${seenClassNames.get(clLower)})`);
        } else {
          seenClassNames.set(clLower, rowNumber);
        }
      }

      // DB check
      if (className && allClasses.some(c => c.name.toLowerCase() === className.toLowerCase())) {
        rowIssues.push(`Class "${className}" already exists`);
      }

      if (rowIssues.length) {
        skippedRows.push({ rowNumber, name: dn || '(blank)', issues: rowIssues, data: rawData });
      } else {
        eligibleRows.push({
          rowNumber,
          data: {
            name: className,
            deptId: dept ? dept._id : null,
            deptName: dept ? dept.name : dn,
            deptCode: deptCodeVal,
            batch: batchVal,
            year: yr,
            sem: sem ? String(sem).trim() : '',
            hallNo: hallClean,
            roomId: matchedRoom ? matchedRoom._id : null,
            semester: sem ? String(sem).trim() : '',
            hall: hallClean
          },
          isVerified: true
        });
      }
    } else if (type === 'subject') {
      const {
        name,
        code,
        shortForm,
        department: dn,
        credits,
        type: subType,
        regulation
      } = normalizedData;

      const dept = allDepts.find(d =>
        d.name.toLowerCase() === dn.toLowerCase() ||
        d.code.toLowerCase() === dn.toLowerCase()
      );

      if (!dept && dn) {
        rowIssues.push(`Department "${dn}" not found`);
      } else if (dept && !assertInScope(req, dept._id, 'bulk')) {
        rowIssues.push(`Department "${dn}" is outside your administrative scope`);
      }

      const courseCode = code ? code.toUpperCase() : '';
      const resolvedShortForm = shortForm ? String(shortForm).trim().toUpperCase() : '';
      const subjectCode = (courseCode && resolvedShortForm) ? `${courseCode}-${resolvedShortForm}` : courseCode;

      const isLab = subType === 'Lab';
      const component = isLab ? 'lab' : 'theory';
      const resolvedBlockLength = isLab ? 3 : 1;
      const sMin = isLab ? 3 : 1;
      const sTarget = 3;
      const sMax = isLab ? 3 : 6;

      // In-file duplicate checks (both composite subjectCode and courseCode)
      if (subjectCode) {
        const scLower = subjectCode.toLowerCase();
        if (seenSubjectCodes.has(scLower)) {
          rowIssues.push(`Duplicate SubjectCode "${subjectCode}" in file (previously seen on row ${seenSubjectCodes.get(scLower)})`);
        } else {
          seenSubjectCodes.set(scLower, rowNumber);
        }
      }
      if (courseCode) {
        const ccLower = courseCode.toLowerCase();
        if (seenSubjectCourseCodes.has(ccLower)) {
          rowIssues.push(`Duplicate CourseCode "${courseCode}" in file (previously seen on row ${seenSubjectCourseCodes.get(ccLower)})`);
        } else {
          seenSubjectCourseCodes.set(ccLower, rowNumber);
        }
      }

      // DB checks (case-insensitive against code, courseCode, and subjectCode)
      if (subjectCode || courseCode) {
        const scLow = subjectCode.toLowerCase();
        const ccLow = courseCode.toLowerCase();
        const sfLow = resolvedShortForm.toLowerCase();
        const existingSubj = allSubjects.find(s => {
          const sSubCode = String(s.subjectCode || '').trim().toLowerCase();
          const sCode = String(s.code || '').trim().toLowerCase();
          const sCourse = String(s.courseCode || '').trim().toLowerCase();
          const sShort = String(s.shortForm || '').trim().toLowerCase();
          if (scLow && sSubCode === scLow) return true;
          if (ccLow && (sCode === ccLow || sCourse === ccLow)) {
            return !sfLow || !sShort || sShort === sfLow || true;
          }
          return false;
        });
        if (existingSubj) {
          rowIssues.push(`CourseCode "${courseCode || subjectCode}" already exists (${existingSubj.name || existingSubj.subjectCode})`);
        }
      }

      if (rowIssues.length) {
        skippedRows.push({ rowNumber, name: name || '(blank)', issues: rowIssues, data: rawData });
      } else {
        eligibleRows.push({
          rowNumber,
          data: {
            name,
            code: courseCode,
            courseCode,
            shortForm: resolvedShortForm,
            shortName: resolvedShortForm,
            subjectCode,
            credits,
            type: subType,
            regulation: regulation || '',
            blockLength: resolvedBlockLength,
            slotsMin: sMin,
            slotsTarget: sTarget,
            slotsMax: sMax,
            component,
            deptId: dept ? dept._id : null,
            deptName: dept ? dept.name : dn,
            deptCode: dept ? dept.code : ''
          },
          isVerified: true
        });
      }
    }

    // Yield every 200 rows to keep event loop responsive & emit progress
    if ((i + 1) % 200 === 0 || i === parsedRows.length - 1) {
      if (typeof onProgress === 'function') {
        onProgress({
          processed: i + 1,
          total: parsedRows.length,
          eligible: eligibleRows.length,
          skipped: skippedRows.length
        });
      }
      await new Promise(resolve => setImmediate(resolve));
    }
  }

  for (const r of skippedRows) {
    if (!r.kind) r.kind = classifyIssues(r.issues);
  }

  return {
    totalRows: parsedRows.length,
    eligibleRows,
    skippedRows,
    unknownColumns,
    lock: lock ? { classId: String(lock.cls._id), className: lock.cls.name, deptName: lock.dept.name } : null
  };
}

module.exports = {
  ADVISOR_LOCKED_KEYS,
  suggestFix,
  dataCellText,
  cellToText,
  chunkedInLookup,
  scanAndValidateWorkbook
};
