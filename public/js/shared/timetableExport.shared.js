/* =============================================================================
 * timetableExport.shared.js  —  Muster timetable export (v4 — Exact Sheet Format)
 *
 *  COPIES   sharable   pastel grid fills · Muster & Weft header logos · TrackId /
 *                      Effective From / Exported At + Class / AY & SEM / Advisor / Hall ·
 *                      period matrix (cols B–K) · Subject & Faculty Details (Blended
 *                      vertical merges on Type & Credits) · Semester Totals · Footer
 *           executive  portrait monochrome · Muster & Weft header logos · College
 *                      Header Logo Banner (from Settings) · Department heading ·
 *                      metadata rows · monochrome matrix · Subject & Faculty Details ·
 *                      Class Advisor / Head of the Department / Principal signatures
 *           both       generates both 'Shareable' and 'Executive' tabs in one workbook
 *  FORMATS  xlsx (ExcelJS)   |   pdf (pdfmake)
 *  HISTORY  every export reserves a track id  TR-EPTT-0001, -0002 …  from the server
 *           (/api/timetable/exports) and prints it on the file
 *  KINDS    class (default) | faculty | room
 * ========================================================================== */
(function (root) {
  'use strict';

  // ---------- defaults (timing set 2 from the timetable page) -----------------
  const DEFAULT_PERIODS = [
    { no: 1, start: '8:30',  end: '9:15'  }, { no: 2, start: '9:15',  end: '10:00' },
    { no: 3, start: '10:00', end: '10:45' }, { no: 4, start: '11:00', end: '11:45' },
    { no: 5, start: '11:45', end: '12:30' }, { no: 6, start: '12:30', end: '1:15'  },
    { no: 7, start: '2:00',  end: '2:45'  }, { no: 8, start: '2:45',  end: '3:30'  },
    { no: 9, start: '3:45',  end: '4:30'  },
  ];
  const DEFAULT_LUNCH  = { after: 6, start: '1:15', end: '2:00' };
  const DEFAULT_BREAKS = [3, 8];
  const DEFAULT_FACULTY_TIMING_SETS = [
    {
      code: 'S1',
      name: 'Timing Set 1 (Years I & IV)',
      yearsLabel: 'Yr I & IV',
      periods: [
        { no: 1, start: '8:30 AM',  end: '9:15 AM'  },
        { no: 2, start: '9:15 AM',  end: '10:00 AM' },
        { no: 3, start: '10:15 AM', end: '11:00 AM' },
        { no: 4, start: '11:00 AM', end: '11:45 AM' },
        { no: 5, start: '11:45 AM', end: '12:30 PM' },
        { no: 6, start: '1:15 PM',  end: '2:00 PM'  },
        { no: 7, start: '2:00 PM',  end: '2:45 PM'  },
        { no: 8, start: '3:00 PM',  end: '3:45 PM'  },
        { no: 9, start: '3:45 PM',  end: '4:30 PM'  },
      ],
    },
    {
      code: 'S2',
      name: 'Timing Set 2 (Years II & III)',
      yearsLabel: 'Yr II & III',
      periods: [
        { no: 1, start: '8:30 AM',  end: '9:15 AM'  },
        { no: 2, start: '9:15 AM',  end: '10:00 AM' },
        { no: 3, start: '10:00 AM', end: '10:45 AM' },
        { no: 4, start: '11:00 AM', end: '11:45 AM' },
        { no: 5, start: '11:45 AM', end: '12:30 PM' },
        { no: 6, start: '12:30 PM', end: '1:15 PM'  },
        { no: 7, start: '2:00 PM',  end: '2:45 PM'  },
        { no: 8, start: '2:45 PM',  end: '3:30 PM'  },
        { no: 9, start: '3:45 PM',  end: '4:30 PM'  },
      ],
    },
  ];
  const ALL_DAYS = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
  const COPY_LABEL = { sharable: 'Sharable Copy', executive: 'Executive Copy' };
  const KIND_LABEL = { class: 'CLASS TIMETABLE', faculty: 'FACULTY TIMETABLE', room: 'ROOM TIMETABLE' };

  // Default brand logo paths (Muster wordmark + Weft mark in row 1)
  const DEFAULT_MUSTER_LOGO_URL      = '/assets/muster-logo.png';
  const DEFAULT_MUSTER_LOGO_FALLBACK = '/assets/logo.png';
  const DEFAULT_WEFT_LOGO_URL        = '/assets/weft-logo.png';

  // Exact pastel palette from the uploaded Shareable sheet
  // Labs always use LAB_FILL ('FFF2CC'); theory subjects cycle through THEORY_PALETTE
  const LAB_FILL = 'FFF2CC';
  const THEORY_PALETTE = [
    'D9D9D9', // soft grey   (e.g. DBMS)
    '99F8FF', // bright cyan (e.g. ENG)
    'D9EAD3', // mint green  (e.g. OS)
    'FCE5CD', // soft peach  (e.g. SMD)
    'F4CCCC', // soft rose   (e.g. KVD)
    'CFE2F3', // sky blue    (e.g. DSA2)
    'D9D2E9', // lavender
    'D0E0E3', // teal mist
    'EAD1DC', // blush
    'E6B8AF', // terracotta tint
    'C9DAF8', // periwinkle
    'E2EFDA', // sage
  ];

  // Exact template fonts, sizes, row heights, and column widths
  const FONT_TNR     = 'Times New Roman';
  const FONT_CAMBRIA = 'Cambria';
  const FONT_CALIBRI = 'Calibri';

  const COL_WIDTHS = {
    margin: 8.71,   // Col A (and trailing col L)
    day:    14.0,   // Col B (DAY / TIME)
    period: 16.71,  // Cols C–K (periods)
  };

  const ROW_H = {
    logoBar:      43.5,
    collegeRow:   20.25, // Rows 2–9 on Executive (8 rows behind college banner)
    deptRow:      20.25, // Row 10 on Executive
    spacerThin:   14.25,
    spacerStd:    20.25,
    infoRow1:     24.75,
    infoRow2:     32.25,
    gridHead:     45.0,
    gridDay:      52.5,
    sectionTitle: 24.0,
    tableHead:    21.75,
    tableRow:     31.5,
    footerRow:    20.25,
  };

  // Exact OneCellAnchor positions & pixel extents (EMU / 9525 = px) from uploaded .xlsx
  const IMG_ANCHORS = {
    sharable: {
      muster: { nativeCol: 4, nativeColOff: 666750, nativeRow: 0, nativeRowOff: 57150, width: 204, height: 46 },
      weft:   { nativeCol: 6, nativeColOff: 619125, nativeRow: 0, nativeRowOff: 47625, width: 93,  height: 39 },
    },
    executive: {
      muster:  { nativeCol: 4, nativeColOff: 762000, nativeRow: 0, nativeRowOff: 57150,  width: 204,  height: 46  },
      weft:    { nativeCol: 6, nativeColOff: 666750, nativeRow: 0, nativeRowOff: 47625,  width: 93,   height: 39  },
      college: { nativeCol: 0, nativeColOff: 409575, nativeRow: 0, nativeRowOff: 495300, width: 1182, height: 213 },
    },
  };

  // ---------- helpers ----------------------------------------------------------
  const argb   = (hex) => ({ argb: 'FF' + hex });
  const fill   = (hex) => ({ type: 'pattern', pattern: 'solid', fgColor: argb(hex) });
  const side   = (style, hex) => ({ style, color: argb(hex) });
  const txtArgb = (exec, hex) => argb(exec ? '000000' : hex);
  const txtHex  = (exec, hex) => (exec ? '#000000' : hex);
  const dayKey = (d) => String(d || '').trim().slice(0, 3).toLowerCase();
  const toNum  = (p) => parseInt(String(p).replace(/\D/g, ''), 10);
  const join   = (set) => [...set].join(' / ') || '—';
  const slug   = (s) => String(s || 'timetable').replace(/[^\w-]+/g, '_').replace(/^_+|_+$/g, '');
  const isLab  = (s) => /^lab/i.test(s.type || '') || /-L$|\blab\b|\blaboratory\b/i.test((s.name || '') + ' ' + (s.title || ''));
  const THIN_BLACK = {
    top: side('thin', '000000'),
    bottom: side('thin', '000000'),
    left: side('thin', '000000'),
    right: side('thin', '000000'),
  };

  function fmtDate(iso) {
    if (!iso) return '';
    const d = new Date(/^\d{4}-\d{2}-\d{2}$/.test(iso) ? iso + 'T00:00:00' : iso);
    return isNaN(d) ? String(iso) : d.toLocaleDateString('en-GB', { day: '2-digit', month: 'short', year: 'numeric' });
  }

  function fmtStamp(dt) {
    const d = dt ? new Date(dt) : new Date();
    return d.toLocaleDateString('en-GB', { day: '2-digit', month: 'short', year: 'numeric' }) + ', ' +
           d.toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' });
  }

  function toRoman(n) {
    const num = parseInt(String(n || '').replace(/\D/g, ''), 10);
    if (!num || num < 1 || num > 12) return String(n || '').trim();
    const map = ['', 'I', 'II', 'III', 'IV', 'V', 'VI', 'VII', 'VIII', 'IX', 'X', 'XI', 'XII'];
    return map[num] || String(num);
  }

  // Strip salutation and trailing single-letter initial for compact grid display
  // e.g. "Ms. Deepthi Nair P  AP CSE" -> "DEEPTHI NAIR"
  function shortFacultyForGrid(rawName, explicitShort) {
    if (explicitShort && String(explicitShort).trim()) return String(explicitShort).trim().toUpperCase();
    let s = String(rawName || '').trim();
    if (!s) return '';
    if (s.includes('  ')) s = s.split('  ')[0].trim();
    s = s.replace(/^(?:mr|mrs|ms|miss|dr|prof)\.?\s+/i, '').trim();
    s = s.replace(/(?:\s+[A-Za-z]\.?)+$/, '').trim();
    return s.toUpperCase();
  }

  // Shorten academic designations so table always displays compact codes (AP, ASP, Prof., HOD, Lect.)
  function shortDesignationCode(desig) {
    const d = String(desig || '').trim();
    if (!d) return '';
    if (/^(?:asst\.?|assistant)\s+prof(?:essor)?/i.test(d) || /^ap$/i.test(d)) return 'AP';
    if (/^(?:assoc\.?|associate)\s+prof(?:essor)?/i.test(d) || /^asp$/i.test(d)) return 'ASP';
    if (/^(?:sr\.?\s+|senior\s+)?prof(?:essor)?\.?$/i.test(d)) return 'Prof.';
    if (/^head\s+of|^hod$/i.test(d)) return 'HOD';
    if (/^(?:sr\.?\s+|senior\s+)?lect(?:urer)?\.?$/i.test(d)) return 'Lect.';
    return d;
  }

  function abbreviateDesignationsInText(text) {
    return String(text || '')
      .replace(/\b(?:Assistant|Asst\.?)\s+Professor\b/gi, 'AP')
      .replace(/\b(?:Associate|Assoc\.?)\s+Professor\b/gi, 'ASP')
      .replace(/\bHead\s+of\s+(?:the\s+)?Department\b/gi, 'HOD')
      .replace(/\b(?:Senior\s+|Sr\.?\s+)?Professor\b/gi, 'Prof.')
      .replace(/\b(?:Senior\s+|Sr\.?\s+)?Lecturer\b/gi, 'Lect.');
  }

  // Format faculty display name for the Subject & Faculty Details table:
  // Uses teacher's dedicated displayName field (e.g. "Ms. Deepthi Nair P  AP CSE") when present;
  // otherwise builds a clean fallback from name + short designation + deptCode.
  function formatFacultyDisplayName(s) {
    if (s.facultyDisplayName && String(s.facultyDisplayName).trim()) {
      return abbreviateDesignationsInText(String(s.facultyDisplayName).trim());
    }
    const name = String(s.faculty || '').trim();
    if (!name) return '—';
    const desig = shortDesignationCode(s.facultyDesignation);
    const dept  = String(s.facultyDept || '').trim().toUpperCase();
    const suffix = [desig, dept].filter(Boolean).join(' ');
    return suffix ? `${name}  ${suffix}` : name;
  }

  // Build semester string for AY & SEM cell and Totals footer
  function resolveSemesterInfo(data) {
    const rawSem = data.semester != null ? data.semester : (data.sem != null ? data.sem : '');
    let semRoman = '';
    if (/^[IVX]+$/i.test(String(rawSem).trim())) {
      semRoman = String(rawSem).trim().toUpperCase();
    } else if (rawSem !== '' && rawSem != null) {
      semRoman = toRoman(rawSem);
    }
    let parity = String(data.semesterParity || data.semParity || '').trim().toUpperCase();
    if (!parity && semRoman) {
      const idx = ['', 'I', 'II', 'III', 'IV', 'V', 'VI', 'VII', 'VIII', 'IX', 'X', 'XI', 'XII'].indexOf(semRoman);
      if (idx > 0) parity = idx % 2 === 1 ? 'ODD' : 'EVEN';
    }
    const ay = String(data.academicYear || '').trim();
    const aySemSharable = ay && semRoman
      ? `${ay} & ${semRoman}${parity ? ` (${parity})` : ''}`
      : (ay || semRoman || '—');
    const aySemExec = ay && semRoman
      ? `${ay} & ${semRoman}`
      : (ay || semRoman || '—');
    return { semRoman, parity, aySemSharable, aySemExec };
  }

  // ---------- logos ---------------------------------------------------------------
  function b64ToBytes(b64) {
    if (typeof atob === 'function') {
      const s = atob(b64);
      const u = new Uint8Array(s.length);
      for (let i = 0; i < s.length; i++) u[i] = s.charCodeAt(i);
      return u;
    }
    return Uint8Array.from(globalThis.Buffer.from(b64, 'base64'));
  }

  // png / jpeg data-URL -> { dataUrl, ext, w, h } (sync, no DOM needed)
  function logoFromDataUrl(dataUrl) {
    const m = /^data:image\/(png|jpe?g);base64,(.+)$/i.exec(dataUrl || '');
    if (!m) return null;
    const u = b64ToBytes(m[2]);
    if (u[0] === 0x89 && u[1] === 0x50) {
      const dv = new DataView(u.buffer, u.byteOffset);
      return { dataUrl, ext: 'png', w: dv.getUint32(16), h: dv.getUint32(20) };
    }
    for (let i = 2; i < u.length - 9;) {
      if (u[i] !== 0xFF) { i++; continue; }
      const mk = u[i + 1];
      if (mk >= 0xC0 && mk <= 0xCF && mk !== 0xC4 && mk !== 0xC8 && mk !== 0xCC) {
        return { dataUrl, ext: 'jpeg', h: (u[i + 5] << 8) | u[i + 6], w: (u[i + 7] << 8) | u[i + 8] };
      }
      i += 2 + ((u[i + 2] << 8) | u[i + 3]);
    }
    return null;
  }

  // browser: any image URL / data-URL -> png data-URL (high-res default 2048px so wide college header stays crisp)
  async function prepareLogo(src, gray, maxDim) {
    if (!src) return null;
    if (typeof src === 'object' && src.dataUrl) return src;
    if (typeof document === 'undefined') return logoFromDataUrl(src);
    try {
      const img = await new Promise((res, rej) => {
        const im = new Image();
        im.crossOrigin = 'anonymous';
        im.onload = () => res(im);
        im.onerror = () => rej(new Error('logo not loadable: ' + String(src).slice(0, 60)));
        im.src = src;
      });
      const nw = img.naturalWidth || 300;
      const nh = img.naturalHeight || 300;
      const limit = maxDim || 2048;
      const k = Math.min(1, limit / Math.max(nw, nh));
      const c = document.createElement('canvas');
      c.width = Math.max(1, Math.round(nw * k));
      c.height = Math.max(1, Math.round(nh * k));
      const g = c.getContext('2d');
      g.drawImage(img, 0, 0, c.width, c.height);
      if (gray) {
        const px = g.getImageData(0, 0, c.width, c.height);
        const d = px.data;
        for (let i = 0; i < d.length; i += 4) {
          const y = (d[i] * 0.3 + d[i + 1] * 0.59 + d[i + 2] * 0.11) | 0;
          d[i] = d[i + 1] = d[i + 2] = y;
        }
        g.putImageData(px, 0, 0);
      }
      return { dataUrl: c.toDataURL('image/png'), ext: 'png', w: c.width, h: c.height };
    } catch (e) {
      if (typeof console !== 'undefined' && console.warn) {
        console.warn('Timetable export: logo skipped –', e.message);
      }
      return null;
    }
  }

  async function prepareLogoWithFallback(primarySrc, fallbackSrc, maxDim) {
    const img = await prepareLogo(primarySrc, false, maxDim);
    if (img) return img;
    return fallbackSrc ? prepareLogo(fallbackSrc, false, maxDim) : null;
  }

  // Settings -> branding. Maps Muster institution schema + new collegeHeaderLogo field.
  function brandingFromSettings(s) {
    s = s || {};
    const inst = s.institution || (s.data && s.data.institution) || s;
    const pick = (...keys) => {
      for (const k of keys) {
        if (inst[k] && typeof inst[k] === 'string' && inst[k].trim()) return inst[k].trim();
      }
      return '';
    };
    return {
      collegeName: pick('institutionName', 'collegeName', 'name', 'institutionShort', 'instName', 'college'),
      // New college header banner uploaded in settings.html (used on Executive copy)
      collegeHeaderLogo: pick(
        'collegeHeaderLogo',
        'collegeHeaderLogoUrl',
        'institutionHeaderLogoUrl',
        'headerLogoUrl',
        'executiveHeaderLogo'
      ),
      musterLogo: pick('musterLogoUrl', 'musterExportLogo') || DEFAULT_MUSTER_LOGO_URL,
      weftLogo:   pick('weftLogoUrl', 'weftExportLogo')     || DEFAULT_WEFT_LOGO_URL,
      logos: [
        pick('institutionLogoUrl', 'logoUrl', 'logo1', 'logoUrl1', 'collegeLogo1', 'logo'),
        pick('institutionLogoUrl2', 'logoUrl2', 'logo2', 'collegeLogo2'),
        pick('institutionLogoUrl3', 'logoUrl3', 'logo3', 'collegeLogo3'),
      ],
      principalName: pick('principalName', 'principal'),
    };
  }

  async function prepareBranding(b, _gray) {
    b = b || {};
    const [collegeHeaderLogo, musterLogo, weftLogo, legacyLogos] = await Promise.all([
      prepareLogo(b.collegeHeaderLogo, false, 2048),
      prepareLogoWithFallback(b.musterLogo || DEFAULT_MUSTER_LOGO_URL, DEFAULT_MUSTER_LOGO_FALLBACK, 1024),
      prepareLogo(b.weftLogo || DEFAULT_WEFT_LOGO_URL, false, 1024),
      Promise.all((b.logos || []).map((l) => prepareLogo(l, false, 1024))),
    ]);
    return {
      collegeName: b.collegeName || '',
      principalName: b.principalName || '',
      collegeHeaderLogo,
      musterLogo,
      weftLogo,
      logos: legacyLogos.filter(Boolean),
    };
  }

  const syncBranding = (b) => {
    b = b || {};
    const resolveSync = (img) => (img && typeof img === 'object' && img.dataUrl) ? img : logoFromDataUrl(img);
    return {
      collegeName: b.collegeName || '',
      principalName: b.principalName || '',
      collegeHeaderLogo: resolveSync(b.collegeHeaderLogo),
      musterLogo: resolveSync(b.musterLogo),
      weftLogo: resolveSync(b.weftLogo),
      logos: (b.logos || []).map(resolveSync).filter(Boolean),
    };
  };

  // Legacy helper retained for API compatibility
  const splitLogos = (logos) => logos.length < 2
    ? { left: logos, right: [] }
    : logos.length === 2
      ? { left: [logos[0]], right: [logos[1]] }
      : { left: logos.slice(0, 2), right: [logos[2]] };

  // ===========================================================================
  //  Model – normalise the input once; both renderers read from it
  // ===========================================================================
  function buildModel(data, opt) {
    data = data || {};
    opt = opt || {};
    const copy = opt.copy === 'executive' ? 'executive' : (opt.copy === 'both' ? 'both' : 'sharable');
    const kind = data.kind === 'faculty' || data.kind === 'room' ? data.kind : 'class';
    const periods = (data.periods && data.periods.length ? data.periods : DEFAULT_PERIODS)
      .slice()
      .sort((a, b) => a.no - b.no);
    const nP = periods.length;
    const lunch = data.lunch === false ? null : Object.assign({}, DEFAULT_LUNCH, data.lunch || {});
    const breaks = data.breaksAfter || DEFAULT_BREAKS;

    // Exact sheet layout: Col A (1) = margin, Col B (2) = Day/Time, Col C..K (3..2+nP) = periods
    const DAY_COL = 2;
    const colOf = (p) => DAY_COL + p; // P1 -> col 3 (C), P9 -> col 11 (K)
    const LAST_COL = colOf(nP);       // 11 (K) for 9 periods

    const raw = (data.slots || []).map((s) => {
      const p1 = toNum(s.period);
      return Object.assign({}, s, { p1, p2: p1 + Math.max(1, toNum(s.span || s.duration || 1)) - 1 });
    }).filter((s) => s.p1 >= 1 && s.p1 <= nP);

    let days = data.days;
    if (!days) {
      days = ALL_DAYS.slice(0, 5);
      if (raw.some((s) => dayKey(s.day) === 'sat')) days = ALL_DAYS.slice();
    }

    // Assign pastel colors: Labs -> LAB_FILL ('FFF2CC'), Theory subjects -> THEORY_PALETTE
    const theoryKeys = [];
    raw.forEach((s) => {
      if (!isLab(s)) {
        const k = s.code || s.name;
        if (!theoryKeys.includes(k)) theoryKeys.push(k);
      }
    });
    const fillFor = (s) => {
      if (isLab(s)) return LAB_FILL;
      const idx = theoryKeys.indexOf(s.code || s.name);
      return THEORY_PALETTE[(idx >= 0 ? idx : 0) % THEORY_PALETTE.length];
    };

    // Place slots on grid (deduplicating overlaps)
    const taken = new Set();
    const placed = [];
    raw.forEach((s) => {
      const di = days.findIndex((d) => dayKey(d) === dayKey(s.day));
      if (di < 0) return;
      const p2 = Math.min(s.p2, nP);
      for (let p = s.p1; p <= p2; p++) {
        if (taken.has(di + ':' + p)) {
          if (typeof console !== 'undefined' && console.warn) {
            console.warn(`Timetable export: overlapping slot skipped (${s.day} P${s.p1}, ${s.code || s.name})`);
          }
          return;
        }
      }
      for (let p = s.p1; p <= p2; p++) taken.add(di + ':' + p);
      placed.push(Object.assign({}, s, {
        di, p2,
        fillHex: fillFor(s),
        lab: isLab(s),
        section: s.section || data.section,
      }));
    });

    // Coalesce adjacent identical slots on the same day into merged horizontal segments
    // (never merging across lunch boundary)
    const segments = [];
    days.forEach((_, di) => {
      const daySlots = placed
        .filter((s) => s.di === di)
        .sort((a, b) => a.p1 - b.p1);
      daySlots.forEach((slot) => {
        const isMultiSetKind = kind === 'faculty' || kind === 'room';
        const splitAtLunch = !isMultiSetKind && lunch && slot.p1 <= lunch.after && slot.p2 > lunch.after;
        const parts = splitAtLunch
          ? [[slot.p1, lunch.after], [lunch.after + 1, slot.p2]]
          : [[slot.p1, slot.p2]];
        parts.forEach(([a, b]) => {
          const prev = segments[segments.length - 1];
          const sameRun = prev &&
            prev.di === di &&
            prev.p2 + 1 === a &&
            !(!isMultiSetKind && lunch && prev.p2 === lunch.after) &&
            (prev.slot.code || prev.slot.name) === (slot.code || slot.name) &&
            String(prev.slot.faculty || '') === String(slot.faculty || '') &&
            String(prev.slot.room || '') === String(slot.room || '') &&
            (!isMultiSetKind || String(prev.slot.section || '') === String(slot.section || ''));
          if (sameRun) {
            prev.p2 = b;
            prev.c2 = colOf(b);
          } else {
            segments.push({ slot, di, p1: a, p2: b, c1: colOf(a), c2: colOf(b) });
          }
        });
      });
    });

    // Build Subject & Faculty Details list
    // Supports explicit `data.subjects` list OR auto-aggregates from placed slots,
    // and pairs Blended courses (Theory + Lab) so Type & Credits merge vertically.
    const subjMap = new Map();
    const codeModes = new Map();
    placed.forEach((s) => {
      const base = s.code || s.name;
      if (!codeModes.has(base)) codeModes.set(base, new Set());
      codeModes.get(base).add(s.lab ? 'L' : 'T');
    });

    placed.forEach((s) => {
      const base = s.code || s.name;
      const splitByPart = codeModes.get(base) && codeModes.get(base).size > 1;
      const key = splitByPart ? `${base}::${s.lab ? 'L' : 'T'}` : base;
      if (!subjMap.has(key)) {
        subjMap.set(key, {
          subjectId: String(s.subjectId || ''),
          code: s.code || '',
          name: s.name || '',
          title: (splitByPart && s.lab && !/lab/i.test(s.title || '')) ? `${s.title || s.name} Laboratory` : (s.title || s.name || ''),
          type: s.courseType || s.type || (s.lab ? 'Lab' : 'Theory'),
          isBlend: Boolean(s.isBlend || splitByPart || /^blend/i.test(s.courseType || s.type || '')),
          labComponentId: String(s.labComponentId || ''),
          theoryComponentId: String(s.theoryComponentId || ''),
          labComponentCode: String(s.labComponentCode || ''),
          theoryComponentCode: String(s.theoryComponentCode || ''),
          blendGroupId: String(s.blendGroupId || s.theoryComponentCode || s.labComponentCode || ''),
          credits: s.credits,
          lab: s.lab,
          fillHex: s.fillHex,
          faculty: new Set(),
          rooms: new Set(),
          sections: new Set(),
          hours: 0,
        });
      }
      const e = subjMap.get(key);
      const facDisplay = formatFacultyDisplayName(s);
      if (facDisplay && facDisplay !== '—') e.faculty.add(facDisplay);
      if (s.room) e.rooms.add(s.room);
      if (s.section) e.sections.add(s.section);
      if (s.title && !e.title) e.title = s.title;
      if (s.credits != null && e.credits == null) e.credits = s.credits;
      if (s.isBlend || /^blend/i.test(s.courseType || s.type || '')) e.isBlend = true;
      if (s.subjectId && !e.subjectId) e.subjectId = String(s.subjectId);
      if (s.labComponentId && !e.labComponentId) e.labComponentId = String(s.labComponentId);
      if (s.theoryComponentId && !e.theoryComponentId) e.theoryComponentId = String(s.theoryComponentId);
      if (s.labComponentCode && !e.labComponentCode) e.labComponentCode = String(s.labComponentCode);
      if (s.theoryComponentCode && !e.theoryComponentCode) e.theoryComponentCode = String(s.theoryComponentCode);
      if (s.blendGroupId && !e.blendGroupId) e.blendGroupId = String(s.blendGroupId);
      e.hours += s.p2 - s.p1 + 1;
    });

    let rawSubjects;
    if (Array.isArray(data.subjects) && data.subjects.length) {
      rawSubjects = data.subjects.map((sub) => {
        const key = sub.code || sub.name;
        const agg = subjMap.get(key) || subjMap.get(`${key}::${isLab(sub) ? 'L' : 'T'}`);
        const facSet = new Set();
        const disp = formatFacultyDisplayName(sub);
        if (disp && disp !== '—') facSet.add(disp);
        if (agg) agg.faculty.forEach((f) => facSet.add(f));
        return {
          subjectId: String(sub.subjectId || sub._id || (agg ? agg.subjectId : '')),
          code: sub.code || '',
          name: sub.name || sub.shortForm || '',
          title: sub.title || sub.name || '',
          type: sub.isBlend || /^blend/i.test(sub.type || '') ? 'Blended' : (sub.type || (isLab(sub) ? 'Lab' : 'Theory')),
          isBlend: Boolean(sub.isBlend || /^blend/i.test(sub.type || '')),
          labComponentId: String(sub.labComponentId || (agg ? agg.labComponentId : '')),
          theoryComponentId: String(sub.theoryComponentId || (agg ? agg.theoryComponentId : '')),
          labComponentCode: String(sub.labComponentCode || (agg ? agg.labComponentCode : '')),
          theoryComponentCode: String(sub.theoryComponentCode || (agg ? agg.theoryComponentCode : '')),
          blendGroupId: String(sub.blendGroupId || sub.labComponentCode || sub.theoryComponentCode || (agg ? agg.blendGroupId : '')),
          credits: sub.credits != null ? sub.credits : (agg ? agg.credits : null),
          lab: isLab(sub),
          faculty: facSet,
          rooms: agg ? agg.rooms : new Set(sub.room ? [sub.room] : []),
          sections: agg ? agg.sections : new Set(),
          hours: sub.hours != null ? sub.hours : (agg ? agg.hours : 0),
        };
      });
    } else {
      rawSubjects = [...subjMap.values()];
    }

    // Group Blended Theory + Lab pairs contiguously & mark vertical merge metadata
    const subjects = [];
    const usedIdx = new Set();
    const normShortStem = (s) => String(s.name || '')
      .replace(/\s*[-_/]?\s*lab(?:oratory)?\s*$/i, '')
      .replace(/-L$/i, '')
      .replace(/[0-9]+$/g, '')
      .replace(/[^A-Za-z]/g, '')
      .toUpperCase();
    const normTitleStem = (s) => String(s.title || s.name || '')
      .toLowerCase()
      .replace(/\b(?:laboratory|lab|practical|practicals)\b/g, ' ')
      .replace(/[-–—,:()]/g, ' ')
      .replace(/\b(?:i|ii|iii|iv|v|1|2|3)\b/g, ' ')
      .replace(/\bsystems\b/g, 'system')
      .replace(/\balgorithms\b/g, 'algorithm')
      .replace(/\bstructures\b/g, 'structure')
      .replace(/\bdatabases\b/g, 'database')
      .replace(/\s+/g, ' ')
      .trim();
    const stemsMatch = (a, b) => {
      const sa = normShortStem(a);
      const sb = normShortStem(b);
      if (sa && sb && sa.length >= 2 && sa === sb) return true;
      const ta = normTitleStem(a);
      const tb = normTitleStem(b);
      if (ta && tb && ta.length >= 6 && (ta === tb || ta.includes(tb) || tb.includes(ta))) return true;
      return false;
    };
    const isExplicitLink = (th, lb) => {
      if (th.labComponentId && lb.subjectId && th.labComponentId === lb.subjectId) return true;
      if (lb.theoryComponentId && th.subjectId && lb.theoryComponentId === th.subjectId) return true;
      if (th.labComponentCode && lb.code && th.labComponentCode.toUpperCase() === lb.code.toUpperCase()) return true;
      if (lb.theoryComponentCode && th.code && lb.theoryComponentCode.toUpperCase() === th.code.toUpperCase()) return true;
      if (th.blendGroupId && (lb.blendGroupId === th.blendGroupId || lb.code === th.blendGroupId || lb.subjectId === th.blendGroupId)) return true;
      if (lb.blendGroupId && (lb.blendGroupId === th.code || lb.blendGroupId === th.subjectId)) return true;
      if (th.subjectId && lb.subjectId && th.subjectId === lb.subjectId) return true;
      if (th.code && lb.code && th.code === lb.code) return true;
      return false;
    };

    rawSubjects.forEach((item, idx) => {
      if (usedIdx.has(idx) || item.lab) return;
      // 1) Explicit ID / code / blendGroup / isBlend flag match
      let labIdx = rawSubjects.findIndex((cand, j) => {
        if (j === idx || usedIdx.has(j) || !cand.lab) return false;
        if (isExplicitLink(item, cand)) return true;
        if ((item.isBlend || cand.isBlend) && stemsMatch(item, cand)) return true;
        return false;
      });
      // 2) Fallback for unflagged DB records where Blended Theory (credits >= 4) + Lab (credits >= 3)
      //    share the exact same course stem (standalone 1–2 credit labs like OS Lab stay unmerged)
      if (labIdx < 0) {
        const thCr = Number(item.credits);
        if (Number.isFinite(thCr) && thCr >= 4) {
          labIdx = rawSubjects.findIndex((cand, j) => {
            if (j === idx || usedIdx.has(j) || !cand.lab) return false;
            const lbCr = Number(cand.credits);
            if (!Number.isFinite(lbCr) || lbCr < 3) return false;
            return stemsMatch(item, cand);
          });
        }
      }
      if (labIdx >= 0) {
        usedIdx.add(idx);
        usedIdx.add(labIdx);
        subjects.push(Object.assign({}, item, { displayType: 'Blended', _blendSpan: 2, _blendChild: false }));
        subjects.push(Object.assign({}, rawSubjects[labIdx], { displayType: 'Blended', _blendSpan: 0, _blendChild: true }));
      }
    });
    rawSubjects.forEach((item, idx) => {
      if (usedIdx.has(idx)) return;
      usedIdx.add(idx);
      const displayType = item.lab ? 'Lab' : 'Theory';
      subjects.push(Object.assign({}, item, { displayType, _blendSpan: 1, _blendChild: false }));
    });

    // Totals (for Shareable summary row)
    const totalSubjects = subjects.length;
    const totalCredits = subjects.reduce((sum, s) => {
      if (s._blendChild) return sum;
      const cr = Number(s.credits);
      return sum + (Number.isFinite(cr) ? cr : 0);
    }, 0);
    const totalSlots = data.totalSlots != null ? data.totalSlots : segments.length;

    const semInfo = resolveSemesterInfo(data);
    const isPub = /pub/i.test(data.status || '');
    const deptRaw = data.department ? (/^dep/i.test(data.department) ? data.department : 'Department of ' + data.department) : '';
    const signatures = data.signatures || [
      { label: kind === 'class' ? 'Class Advisor' : 'Time Table Coordinator', name: kind === 'class' ? (data.advisor || '') : (data.coordinatorName || '') },
      { label: 'Head of the Department', name: data.hodName || '' },
      { label: 'Principal', name: (opt.branding && opt.branding.principalName) || data.principalName || '' },
    ];

    // Faculty-specific allocation rows (grouped by Course + Type + Section) and dual-set period headers
    const facultyAllocMap = new Map();
    if (kind === 'faculty') {
      placed.forEach((s) => {
        const sec = String(s.section || '—').trim();
        const codeOrName = String(s.code || s.name || '').trim();
        const typeStr = s.lab ? 'Lab' : 'Theory';
        const aKey = `${codeOrName}::${typeStr}::${sec}`;
        if (!facultyAllocMap.has(aKey)) {
          facultyAllocMap.set(aKey, {
            code: s.code || '—',
            name: s.name || '',
            title: s.title || s.name || '—',
            type: typeStr,
            section: sec,
            rooms: new Set(),
            hours: 0,
          });
        }
        const rec = facultyAllocMap.get(aKey);
        if (s.room) rec.rooms.add(String(s.room).trim());
        rec.hours += (s.p2 - s.p1 + 1);
      });
    }
    const facultyAllocations = [...facultyAllocMap.values()].map((rec) => ({
      code: rec.code,
      name: rec.name,
      title: rec.title,
      type: rec.type,
      section: rec.section,
      room: [...rec.rooms].join(' / ') || '—',
      hours: rec.hours,
    }));

    const dualTimingSets = (Array.isArray(data.dualTimingSets) && data.dualTimingSets.length >= 2)
      ? data.dualTimingSets
      : DEFAULT_FACULTY_TIMING_SETS;

    const stripMeridiem = (t) => String(t || '').replace(/\s*[AP]M$/i, '').trim();
    const normRange = (p) => p ? `${stripMeridiem(p.start)}–${stripMeridiem(p.end)}` : '';
    const facultyPeriodHeaders = periods.map((p) => {
      const s1 = dualTimingSets[0] && dualTimingSets[0].periods.find((x) => Number(x.no) === Number(p.no));
      const s2 = dualTimingSets[1] && dualTimingSets[1].periods.find((x) => Number(x.no) === Number(p.no));
      const r1 = normRange(s1);
      const r2 = normRange(s2);
      const isDual = Boolean(s1 && s2 && r1 && r2 && r1 !== r2);
      let headerText;
      if (isDual) {
        const c1 = (dualTimingSets[0] && dualTimingSets[0].code) || 'S1';
        const c2 = (dualTimingSets[1] && dualTimingSets[1].code) || 'S2';
        headerText = `P${p.no} (By Set)\n${c1}: ${r1}\n${c2}: ${r2}`;
      } else {
        const refP = s1 || s2 || p;
        headerText = `P${p.no}\n${refP.start} – ${refP.end}`;
      }
      return { no: p.no, isDual, headerText };
    });

    // Room-specific utilization rows (grouped by Course + Type + Section)
    const roomAllocMap = new Map();
    if (kind === 'room') {
      placed.forEach((s) => {
        const sec = String(s.section || '—').trim();
        const codeOrName = String(s.code || s.name || '').trim();
        const typeStr = s.lab ? 'Lab' : 'Theory';
        const rKey = `${codeOrName}::${typeStr}::${sec}`;
        if (!roomAllocMap.has(rKey)) {
          roomAllocMap.set(rKey, {
            code: s.code || '—',
            name: s.name || '',
            title: s.title || s.name || '—',
            type: typeStr,
            section: sec,
            faculties: new Set(),
            hours: 0,
          });
        }
        const rec = roomAllocMap.get(rKey);
        const facDisp = formatFacultyDisplayName(s);
        if (facDisp && facDisp !== '—') rec.faculties.add(facDisp);
        rec.hours += (s.p2 - s.p1 + 1);
      });
    }
    const roomAllocations = [...roomAllocMap.values()].map((rec) => ({
      code: rec.code,
      name: rec.name,
      title: rec.title,
      type: rec.type,
      section: rec.section,
      faculty: [...rec.faculties].join(' / ') || '—',
      hours: rec.hours,
    }));

    const facultyMaxHours = Number(data.maxHours || 24);
    const facultyDesignation = data.designation || '';
    const facultyDeptCode = data.deptCode || '';
    const roomType = data.roomType || (/lab/i.test(data.title || '') ? 'Laboratory' : 'Lecture Hall');
    const roomCapacity = data.roomCapacity || '—';
    const roomBuilding = data.roomBuilding || data.department || 'Academic Block';
    const roomMaxSlots = Number(data.roomMaxSlots || Math.max(1, days.length * nP));
    const roomInCharge = data.roomInCharge || '';

    return {
      copy, kind, periods, nP, lunch, breaks, days,
      DAY_COL, colOf, LAST_COL,
      placed, segments, subjects,
      facultyAllocations, roomAllocations, dualTimingSets, facultyPeriodHeaders,
      facultyMaxHours, facultyDesignation, facultyDeptCode,
      roomType, roomCapacity, roomBuilding, roomMaxSlots, roomInCharge,
      totalSubjects, totalCredits, totalSlots,
      semInfo, isPub,
      title: data.title || data.section || '',
      className: data.className || data.title || data.section || '',
      homeRoom: data.homeRoom || '',
      advisor: data.advisor || '',
      effectiveFrom: fmtDate(data.effectiveDate),
      dept: deptRaw,
      deptUpper: deptRaw.toUpperCase(),
      signatures,
      kindLabel: data.kindLabel || KIND_LABEL[kind],
      weeklySchedule: (data.weeklySchedule && Array.isArray(data.weeklySchedule.rows) && data.weeklySchedule.rows.length)
        ? { label: String(data.weeklySchedule.label || ''), rows: data.weeklySchedule.rows }
        : null,
      branding: syncBranding(opt.branding),
      trackId: opt.trackId || '',
      stamp: fmtStamp(data.generatedAt),
      opt,
    };
  }

  // Exact cell text for timetable grid slots:
  //   Same room as class hall -> "DBMS\nGAYATHRI"
  //   Lab or alternate room   -> "DBMS-L · LAB 1\nMITHUN"  /  "DSA2 · LH-38\nDEEPTHI NAIR"
  function gridSlotLines(s, M) {
    const subjLabel = String(s.name || s.code || '').trim().toUpperCase();
    const roomStr = String(s.room || '').trim().toUpperCase();
    const homeStr = String(M.homeRoom || '').trim().toUpperCase();
    const showRoom = Boolean(roomStr && (s.lab || !homeStr || roomStr !== homeStr));

    if (M.kind === 'faculty') {
      const line1 = subjLabel + (s.section ? ' · ' + String(s.section).toUpperCase() : '');
      return { line1, line1Bold: line1, line1Meta: '', line2: roomStr || '' };
    }
    if (M.kind === 'room') {
      const line1 = subjLabel + (s.section ? ' · ' + String(s.section).toUpperCase() : '');
      const fac = shortFacultyForGrid(s.faculty, s.facultyShort);
      return { line1, line1Bold: line1, line1Meta: '', line2: fac || '' };
    }
    const line1Meta = showRoom ? ` · ${roomStr}` : '';
    const line1 = showRoom ? `${subjLabel}${line1Meta}` : subjLabel;
    const fac = shortFacultyForGrid(s.faculty, s.facultyShort);
    return { line1, line1Bold: subjLabel, line1Meta, line2: fac || '' };
  }

  function gridSlotText(s, M) {
    const { line1, line2 } = gridSlotLines(s, M);
    return line2 ? `${line1}\n${line2}` : line1;
  }

  // ExcelJS richText value: Subject short name = Cambria 13.5pt Bold, Hall (· LH-36) & Faculty = Cambria 12pt Regular
  function gridSlotRichText(s, M) {
    const { line1Bold, line1Meta, line2 } = gridSlotLines(s, M);
    const runs = [
      {
        font: { name: FONT_CAMBRIA, size: 13.5, bold: true, color: argb('000000') },
        text: line1Meta ? line1Bold : (line2 ? `${line1Bold}\n` : line1Bold),
      },
    ];
    if (line1Meta) {
      runs.push({
        font: { name: FONT_CAMBRIA, size: 12, bold: false, color: argb('000000') },
        text: line2 ? `${line1Meta}\n` : line1Meta,
      });
    }
    if (line2) {
      runs.push({
        font: { name: FONT_CAMBRIA, size: 12, bold: false, color: argb('000000') },
        text: line2,
      });
    }
    return { richText: runs };
  }

  // ===========================================================================
  //  XLSX renderer — exact match to uploaded Shareable & Executive sheets
  // ===========================================================================
  function addAnchoredImage(wb, ws, logo, anchor) {
    if (!logo || !logo.dataUrl) return;
    const id = wb.addImage({ base64: logo.dataUrl, extension: logo.ext || 'png' });
    ws.addImage(id, {
      tl: {
        nativeCol: anchor.nativeCol,
        nativeColOff: anchor.nativeColOff,
        nativeRow: anchor.nativeRow,
        nativeRowOff: anchor.nativeRowOff,
      },
      ext: { width: anchor.width, height: anchor.height },
      editAs: 'oneCell',
    });
  }

  function sanitizeSheetName(raw, usedSet) {
    let base = String(raw || 'Sheet').replace(/[\\/*?:\[\]]/g, ' ').replace(/\s+/g, ' ').trim() || 'Sheet';
    if (base.length > 31) base = base.slice(0, 31).trim();
    if (!usedSet) return base;
    let name = base;
    let idx = 2;
    while (usedSet.has(name.toLowerCase())) {
      const suf = ` (${idx++})`;
      name = base.slice(0, Math.max(1, 31 - suf.length)).trim() + suf;
    }
    usedSet.add(name.toLowerCase());
    return name;
  }

  function renderWorksheet(wb, M, mode, customSheetName) {
    const exec = mode === 'executive';
    const sheetName = customSheetName || (exec ? 'Executive' : 'Shareable');
    const { nP, days, periods, DAY_COL, colOf, LAST_COL } = M;

    const ws = wb.addWorksheet(sheetName, {
      views: [{ showGridLines: false }],
      pageSetup: {
        paperSize: 9,
        orientation: 'portrait',
        fitToPage: true,
        fitToWidth: 1,
        fitToHeight: 0,
        horizontalCentered: true,
        margins: exec
          ? { left: 0.5, right: 0.45, top: 0.35, bottom: 0.35, header: 0.0, footer: 0.0 }
          : { left: 0.35, right: 0.35, top: 0.45, bottom: 0.5, header: 0.0, footer: 0.0 },
      },
    });

    // Exact column widths (A=8.71, B=14, C..K=16.71, L=8.71)
    ws.getColumn(1).width = COL_WIDTHS.margin;
    ws.getColumn(DAY_COL).width = COL_WIDTHS.day;
    for (let c = DAY_COL + 1; c <= LAST_COL; c++) {
      ws.getColumn(c).width = COL_WIDTHS.period;
    }
    ws.getColumn(LAST_COL + 1).width = COL_WIDTHS.margin;

    const mergeRow = (row, c1, c2) => {
      if (c2 > c1) ws.mergeCells(row, c1, row, c2);
      return ws.getCell(row, c1);
    };
    const paintRow = (row, c1, c2, fn) => {
      for (let c = c1; c <= c2; c++) fn(ws.getCell(row, c), c);
    };
    // In ExcelJS, all slave cells in a merged range share the master cell's style object.
    // Setting a complete outer border on the master cell preserves left/right/top/bottom cleanly
    // without slave-cell iterations clobbering the master cell's left border.
    const boxBorders = (row, c1, c2, includeBottom) => {
      const brd = {
        top: side('thin', '000000'),
        left: side('thin', '000000'),
        right: side('thin', '000000'),
      };
      if (includeBottom) brd.bottom = side('thin', '000000');
      ws.getCell(row, c1).border = brd;
    };

    const WHITE = fill('FFFFFF');
    const b = M.branding || {};
    let r = 1;

    // -------------------------------------------------------------------------
    // 1. TOP BRANDING ROW (Row 1: Muster + Weft logos)
    // -------------------------------------------------------------------------
    ws.getRow(r).height = ROW_H.logoBar;
    mergeRow(r, DAY_COL, LAST_COL);
    if (!exec) {
      paintRow(r, 1, LAST_COL, (cell) => { cell.fill = WHITE; });
    }
    const anchors = exec ? IMG_ANCHORS.executive : IMG_ANCHORS.sharable;
    addAnchoredImage(wb, ws, b.weftLogo, anchors.weft);
    addAnchoredImage(wb, ws, b.musterLogo, anchors.muster);
    r++;

    // -------------------------------------------------------------------------
    // 2. EXECUTIVE COLLEGE HEADER BANNER (Rows 2–9) + DEPARTMENT (Row 10)
    // -------------------------------------------------------------------------
    if (exec) {
      const bannerStartRow = r;
      for (let i = 0; i < 8; i++) {
        ws.getRow(r).height = ROW_H.collegeRow;
        r++;
      }
      if (b.collegeHeaderLogo) {
        addAnchoredImage(wb, ws, b.collegeHeaderLogo, anchors.college);
      } else if (b.collegeName) {
        ws.mergeCells(bannerStartRow, DAY_COL, bannerStartRow + 7, LAST_COL);
        const fb = ws.getCell(bannerStartRow, DAY_COL);
        fb.value = b.collegeName.toUpperCase();
        fb.font = { name: FONT_TNR, size: 18, bold: true, color: argb('000000') };
        fb.alignment = { horizontal: 'center', vertical: 'middle', wrapText: true };
      }

      // Row 10: Department Header (B10:K10, Times New Roman 15pt Bold, white fill)
      ws.getRow(r).height = ROW_H.deptRow;
      const deptCell = mergeRow(r, DAY_COL, LAST_COL);
      deptCell.value = M.deptUpper || '';
      deptCell.font = { name: FONT_TNR, size: 15, bold: true, color: argb('000000') };
      deptCell.alignment = { horizontal: 'center', vertical: 'middle', wrapText: false };
      r++;

      // Row 11: Spacer
      ws.getRow(r).height = ROW_H.spacerStd;
      r++;
    } else {
      // Row 2 (Shareable): Spacer (14.25pt, white fill)
      ws.getRow(r).height = ROW_H.spacerThin;
      paintRow(r, 1, LAST_COL, (cell) => { cell.fill = WHITE; });
      r++;
    }

    // -------------------------------------------------------------------------
    // 3. METADATA ROW 1 (TrackId | Effective From | Exported At)
    //    Shareable: Row 3   |   Executive: Row 12
    // -------------------------------------------------------------------------
    ws.getRow(r).height = ROW_H.infoRow1;
    if (!exec) paintRow(r, 1, LAST_COL, (cell) => { cell.fill = WHITE; });

    const cTrack = mergeRow(r, 2, 4);  // B:D
    cTrack.value = `TrackId: ${M.trackId || '—'}`;
    cTrack.font = { name: FONT_TNR, size: 13, bold: true, color: argb('000000') };
    cTrack.alignment = { horizontal: 'center', vertical: 'middle' };
    boxBorders(r, 2, 4, true);

    const cEff = mergeRow(r, 5, 8);    // E:H
    cEff.value = `Effective From: ${M.effectiveFrom || '—'}`;
    cEff.font = { name: FONT_TNR, size: 13, bold: true, color: argb('000000') };
    cEff.alignment = { horizontal: 'center', vertical: 'middle' };
    boxBorders(r, 5, 8, true);

    const cExp = mergeRow(r, 9, LAST_COL); // I:K
    cExp.value = `Exported At: ${M.stamp}`;
    cExp.font = { name: FONT_CAMBRIA, size: 13, bold: true, color: argb('000000') };
    cExp.alignment = { horizontal: 'center', vertical: 'middle', wrapText: true };
    boxBorders(r, 9, LAST_COL, true);
    r++;

    // Spacer row (Shareable R4 / Executive R13 — 14.25pt)
    ws.getRow(r).height = ROW_H.spacerThin;
    if (!exec) paintRow(r, 1, LAST_COL, (cell) => { cell.fill = WHITE; });
    r++;

    // -------------------------------------------------------------------------
    // 4. METADATA ROW 2 (Class | AY & SEM | Class Advisor | Hall)
    //    Shareable: Row 5  (B5:C5, D5:F5, G5:J5, K5)
    //    Executive: Row 14 (B14:C14, D14:E14, F14:I14, J14:K14)
    // -------------------------------------------------------------------------
    ws.getRow(r).height = ROW_H.infoRow2;
    if (!exec) paintRow(r, 1, LAST_COL, (cell) => { cell.fill = WHITE; });

    const meta2Spans = exec
      ? { cls: [2, 3], ay: [4, 5], adv: [6, 9], hall: [10, LAST_COL] }
      : { cls: [2, 3], ay: [4, 6], adv: [7, 10], hall: [LAST_COL, LAST_COL] };

    const cCls = mergeRow(r, meta2Spans.cls[0], meta2Spans.cls[1]);
    cCls.value = `${M.kind === 'faculty' ? 'Faculty' : M.kind === 'room' ? 'Room' : 'Class'}: ${M.className || '—'}`;
    cCls.font = { name: FONT_TNR, size: 13, bold: true, color: argb('000000') };
    cCls.alignment = { horizontal: 'center', vertical: 'middle' };
    boxBorders(r, meta2Spans.cls[0], meta2Spans.cls[1], false);

    const cAy = mergeRow(r, meta2Spans.ay[0], meta2Spans.ay[1]);
    cAy.value = `AY & SEM: ${exec ? M.semInfo.aySemExec : M.semInfo.aySemSharable}`;
    cAy.font = { name: FONT_TNR, size: 13, bold: true, color: argb('000000') };
    cAy.alignment = { horizontal: 'center', vertical: 'middle' };
    boxBorders(r, meta2Spans.ay[0], meta2Spans.ay[1], false);

    const cAdv = mergeRow(r, meta2Spans.adv[0], meta2Spans.adv[1]);
    cAdv.value = `Class Advisor: ${M.advisor || '—'}`;
    cAdv.font = { name: FONT_CAMBRIA, size: 13, bold: true, color: argb('000000') };
    cAdv.alignment = { horizontal: 'center', vertical: 'middle', wrapText: true };
    boxBorders(r, meta2Spans.adv[0], meta2Spans.adv[1], false);

    const cHall = mergeRow(r, meta2Spans.hall[0], meta2Spans.hall[1]);
    cHall.value = `Hall: ${M.homeRoom || '—'}`;
    cHall.font = { name: FONT_CAMBRIA, size: 12, bold: true, color: argb('000000') };
    cHall.alignment = { horizontal: 'center', vertical: 'middle', wrapText: true };
    boxBorders(r, meta2Spans.hall[0], meta2Spans.hall[1], !exec);
    r++;

    // Framed spacer strip between Info Row 2 and Grid Header (Shareable R6 / Executive R15)
    ws.getRow(r).height = ROW_H.spacerThin;
    if (!exec) paintRow(r, 1, LAST_COL, (cell) => { cell.fill = WHITE; });
    paintRow(r, DAY_COL, LAST_COL, (cell, c) => {
      cell.border = {
        top: side('thin', '000000'),
        bottom: side('thin', '000000'),
        left: c === DAY_COL ? side('thin', '000000') : undefined,
        right: c === LAST_COL ? side('thin', '000000') : undefined,
      };
    });
    r++;

    // -------------------------------------------------------------------------
    // 5. TIMETABLE GRID HEADER (Shareable R7 / Executive R16 — 45pt)
    // -------------------------------------------------------------------------
    ws.getRow(r).height = ROW_H.gridHead;
    if (!exec) paintRow(r, 1, LAST_COL, (cell) => { cell.fill = WHITE; });

    const dayHead = ws.getCell(r, DAY_COL);
    dayHead.value = 'DAY / TIME';
    dayHead.font = { name: FONT_TNR, size: 13, bold: true, color: argb('000000') };
    dayHead.alignment = { horizontal: 'center', vertical: 'middle' };
    dayHead.border = {
      bottom: side('thin', '000000'),
      left: side('thin', '000000'),
      right: side('thin', '000000'),
    };

    periods.forEach((p) => {
      const pc = ws.getCell(r, colOf(p.no));
      pc.value = `${p.start} – ${p.end}`;
      pc.font = { name: FONT_CAMBRIA, size: 13, bold: true, color: argb('000000') };
      pc.alignment = { horizontal: 'center', vertical: 'middle', wrapText: true };
      pc.border = {
        bottom: side('thin', '000000'),
        left: side('thin', '000000'),
        right: side('thin', '000000'),
      };
    });
    r++;

    // -------------------------------------------------------------------------
    // 6. TIMETABLE GRID DAY ROWS (Shareable R8–R12 / Executive R17–R21 — 52.5pt)
    // -------------------------------------------------------------------------
    const firstDayRow = r;
    days.forEach((dayName, di) => {
      const row = firstDayRow + di;
      ws.getRow(row).height = ROW_H.gridDay;
      if (!exec) ws.getCell(row, 1).fill = WHITE;

      const dc = ws.getCell(row, DAY_COL);
      dc.value = dayName;
      dc.font = { name: FONT_TNR, size: 13, bold: true, color: argb('000000') };
      if (!exec) dc.fill = WHITE;
      dc.alignment = { horizontal: 'center', vertical: 'middle' };
      dc.border = THIN_BLACK;

      for (let p = 1; p <= nP; p++) {
        const cell = ws.getCell(row, colOf(p));
        cell.font = { name: FONT_CAMBRIA, size: 13, bold: false, color: argb('000000') };
        if (!exec) cell.fill = WHITE;
        cell.alignment = { horizontal: 'center', vertical: 'middle', wrapText: true };
        cell.border = THIN_BLACK;
      }
    });

    M.segments.forEach(({ slot: s, di, c1, c2 }) => {
      const row = firstDayRow + di;
      if (c2 > c1) ws.mergeCells(row, c1, row, c2);
      const cell = ws.getCell(row, c1);
      cell.value = gridSlotRichText(s, M);
      cell.font = { name: FONT_CAMBRIA, size: 12, bold: false, color: argb('000000') };
      cell.alignment = { horizontal: 'center', vertical: 'middle', wrapText: true };
      if (!exec) {
        cell.fill = fill(s.fillHex);
      }
      cell.border = THIN_BLACK;
    });

    r = firstDayRow + days.length;

    // Spacer row after grid (Shareable R13 / Executive R22 — 20.25pt)
    ws.getRow(r).height = ROW_H.spacerStd;
    r++;

    // -------------------------------------------------------------------------
    // 7. SUBJECT & FACULTY DETAILS TABLE
    //    Heading: Shareable R14 / Executive R23 (24pt, Calibri 15pt regular)
    //    Header:  Shareable R15 (Calibri 14pt bold, fill E0E7FF)
    //             Executive R24 (Calibri 15pt bold, NO fill)
    //    Rows:    31.5pt each; B=S.No, C=Code, D:F=Title, G=Type, H=Credits,
    //             I:J=Faculty (displayName), K=Hours/Week
    // -------------------------------------------------------------------------
    if (M.subjects.length) {
      ws.getRow(r).height = ROW_H.sectionTitle;
      const secTitle = mergeRow(r, DAY_COL, LAST_COL - 1); // B:J
      secTitle.value = 'SUBJECT & FACULTY DETAILS';
      secTitle.font = { name: FONT_CALIBRI, size: 15, bold: false, color: argb('000000') };
      secTitle.alignment = { horizontal: 'left', vertical: 'middle' };
      r++;

      const tCols = [
        { label: 'S.No',         c1: 2,  c2: 2 },
        { label: 'Course Code',  c1: 3,  c2: 3 },
        { label: 'Course Title', c1: 4,  c2: 6 },
        { label: 'Type',         c1: 7,  c2: 7 },
        { label: 'Credits',      c1: 8,  c2: 8 },
        { label: 'Faculty',      c1: 9,  c2: 10 },
        { label: 'Hours / Week', c1: 11, c2: LAST_COL },
      ];

      ws.getRow(r).height = ROW_H.tableHead;
      const headFontSize = exec ? 15 : 14;
      tCols.forEach((tc) => {
        const cell = mergeRow(r, tc.c1, tc.c2);
        cell.value = tc.label;
        cell.font = { name: FONT_CALIBRI, size: headFontSize, bold: true, color: txtArgb(exec, '1E1B4B') };
        cell.alignment = { horizontal: 'center', vertical: 'middle' };
        if (!exec) cell.fill = fill('E0E7FF');
        cell.border = THIN_BLACK;
      });
      r++;

      const firstSubjRow = r;
      M.subjects.forEach((sub, i) => {
        const row = firstSubjRow + i;
        ws.getRow(row).height = ROW_H.tableRow;

        const cSno = ws.getCell(row, 2);
        cSno.value = i + 1;
        cSno.font = { name: FONT_CALIBRI, size: 13, bold: true, color: txtArgb(exec, '1F2937') };
        cSno.alignment = { horizontal: 'center', vertical: 'middle', wrapText: true };
        cSno.border = THIN_BLACK;

        const cCode = ws.getCell(row, 3);
        cCode.value = sub.code || '—';
        cCode.font = { name: FONT_CALIBRI, size: 13, bold: true, color: txtArgb(exec, '1F2937') };
        cCode.alignment = { horizontal: 'center', vertical: 'middle', wrapText: true };
        cCode.border = THIN_BLACK;

        const cTitle = mergeRow(row, 4, 6);
        cTitle.value = sub.title || sub.name || '—';
        cTitle.font = { name: FONT_CALIBRI, size: 13, bold: false, color: txtArgb(exec, '1F2937') };
        cTitle.alignment = { horizontal: 'left', vertical: 'middle', wrapText: true };
        boxBorders(row, 4, 6, true);

        if (!sub._blendChild) {
          const cType = ws.getCell(row, 7);
          cType.value = sub.displayType;
          cType.font = { name: FONT_CALIBRI, size: 12, bold: false, color: argb('000000') };
          cType.alignment = { horizontal: 'center', vertical: 'middle', wrapText: true };
          cType.border = THIN_BLACK;

          const cCred = ws.getCell(row, 8);
          cCred.value = (sub.credits != null && sub.credits !== '') ? Number(sub.credits) : '—';
          cCred.font = { name: FONT_CALIBRI, size: 13, bold: false, color: txtArgb(exec, '1F2937') };
          cCred.alignment = { horizontal: 'center', vertical: 'middle', wrapText: true };
          cCred.border = THIN_BLACK;

          if (sub._blendSpan > 1) {
            const endRow = row + sub._blendSpan - 1;
            ws.mergeCells(row, 7, endRow, 7);
            ws.mergeCells(row, 8, endRow, 8);
            ws.getCell(row, 7).border = THIN_BLACK;
            ws.getCell(row, 8).border = THIN_BLACK;
          }
        }

        const cFac = mergeRow(row, 9, 10);
        cFac.value = join(sub.faculty);
        cFac.font = { name: FONT_CAMBRIA, size: 12, bold: false, color: argb('000000') };
        cFac.alignment = { horizontal: 'left', vertical: 'middle', wrapText: true };
        boxBorders(row, 9, 10, true);

        const cHrs = mergeRow(row, 11, LAST_COL);
        cHrs.value = sub.hours;
        cHrs.font = { name: FONT_CALIBRI, size: 13, bold: false, color: txtArgb(exec, '1F2937') };
        cHrs.alignment = { horizontal: 'center', vertical: 'middle', wrapText: true };
        boxBorders(row, 11, LAST_COL, true);
      });

      r = firstSubjRow + M.subjects.length;
    }

    // -------------------------------------------------------------------------
    // 8. BOTTOM SECTION:
    //    Shareable -> Spacer (R26) + Totals Row (R27) + 2 Spacers (R28–R29) + Footer (R30)
    //    Executive -> 4 Spacer Rows (R35–R38) + Signature Labels (R39) + Signature Names (R40)
    // -------------------------------------------------------------------------
    if (exec) {
      // 4 baseline spacer rows + 2 extra empty rows above Signing Executives
      for (let i = 0; i < 6; i++) {
        ws.getRow(r).height = ROW_H.spacerStd;
        r++;
      }

      // Signature Titles Row (R39: C39, F39, J39 — Calibri 15pt Bold)
      ws.getRow(r).height = ROW_H.footerRow;
      const sigs = M.signatures;
      const titleCols = [3, 6, 10]; // C, F, J
      titleCols.forEach((colIdx, idx) => {
        const sg = sigs[idx];
        if (!sg) return;
        const c = ws.getCell(r, colIdx);
        c.value = sg.label;
        c.font = { name: FONT_CALIBRI, size: 15, bold: true, color: argb('000000') };
      });
      r++;

      // Signature Names Row (R40: B40:D40, E40:H40, I40:K40 — Calibri 13pt Regular, center/middle)
      ws.getRow(r).height = ROW_H.footerRow;
      const nameSpans = [[2, 4], [5, 8], [9, LAST_COL]];
      nameSpans.forEach(([c1, c2], idx) => {
        const sg = sigs[idx];
        const cell = mergeRow(r, c1, c2);
        cell.value = (sg && sg.name) ? sg.name : '';
        cell.font = { name: FONT_CALIBRI, size: 13, bold: false, color: argb('000000') };
        cell.alignment = { horizontal: 'center', vertical: 'middle' };
      });
    } else {
      ws.getRow(r).height = ROW_H.spacerStd;
      r++;

      // Summary Totals Row (R27: C27:E27, F27:H27, I27:K27 — Calibri 13pt Italic)
      ws.getRow(r).height = ROW_H.footerRow;
      const semTag = M.semInfo.semRoman ? `Semester ${M.semInfo.semRoman}` : 'Semester';

      const cTotSub = mergeRow(r, 3, 5); // C:E
      cTotSub.value = `Total Subjects in ${semTag}: ${M.totalSubjects}`;
      cTotSub.font = { name: FONT_CALIBRI, size: 13, italic: true, color: argb('000000') };
      cTotSub.alignment = { horizontal: 'left', vertical: 'middle' };

      const cTotCred = mergeRow(r, 6, 8); // F:H
      cTotCred.value = `Total Credits of ${semTag}: ${M.totalCredits}`;
      cTotCred.font = { name: FONT_CALIBRI, size: 13, italic: true, color: argb('000000') };
      cTotCred.alignment = { horizontal: 'left', vertical: 'middle' };

      const cTotSlots = mergeRow(r, 9, LAST_COL); // I:K
      cTotSlots.value = `Total Slots Timetable: ${M.totalSlots}`;
      cTotSlots.font = { name: FONT_CALIBRI, size: 13, italic: true, color: argb('000000') };
      cTotSlots.alignment = { horizontal: 'left', vertical: 'middle' };
      r++;

      ws.getRow(r).height = ROW_H.spacerStd; r++;
      ws.getRow(r).height = ROW_H.spacerStd; r++;

      // Footer Row (R30: B30:E30 left, F30:K30 right — 6 cols wide so Draft text never clips)
      ws.getRow(r).height = ROW_H.footerRow;
      const fl = mergeRow(r, 2, 5); // B:E
      fl.value = `${COPY_LABEL.sharable}   ·   Track ID ${M.trackId || '—'}`;
      fl.font = { name: FONT_CALIBRI, size: 13, italic: true, color: argb('000000') };
      fl.alignment = { horizontal: 'left', vertical: 'middle' };

      const fr = mergeRow(r, 6, LAST_COL); // F:K
      fr.value = `Generated from Muster on ${M.stamp}` + (M.isPub ? '' : '   ·   DRAFT — for review only');
      fr.font = { name: FONT_CALIBRI, size: 13, italic: true, color: argb('6B7280') };
      fr.alignment = { horizontal: 'right', vertical: 'middle', wrapText: false };
    }

    ws.pageSetup.printArea = `A1:${ws.getColumn(LAST_COL).letter}${r}`;
    ensureVisibleSheet(ws);
    return ws;
  }

  function ensureVisibleSheet(ws) {
    if (!ws) return;
    if (Array.isArray(ws.columns)) {
      ws.columns.forEach((col) => { if (col && col.hidden) col.hidden = false; });
    }
    ws.eachRow({ includeEmpty: true }, (row) => {
      if (row && row.hidden) row.hidden = false;
    });
  }

  // ===========================================================================
  //  Faculty Weekly Timetable XLSX renderer (9-period dual-set B:L layout)
  //  Matches Class Section matrix template branding & typography, adapted for
  //  individual faculty weekly schedules (Shareable & Executive copies).
  // ===========================================================================
  function renderFacultyWorksheet(wb, M, mode) {
    const exec = mode === 'executive';
    const sheetName = exec ? 'Executive' : 'Shareable';
    const { nP, days, DAY_COL, colOf } = M;
    const HRS_COL = colOf(nP) + 1;   // Col L (12) for 9 periods
    const LAST_COL = HRS_COL;        // Unified B..L master width

    const ws = wb.addWorksheet(sheetName, {
      views: [{ showGridLines: true }],
      pageSetup: {
        paperSize: 9,
        orientation: 'landscape',
        fitToPage: true,
        fitToWidth: 1,
        fitToHeight: 1,
        horizontalCentered: true,
        margins: { left: 0.3, right: 0.3, top: 0.35, bottom: 0.35, header: 0.0, footer: 0.0 },
      },
    });

    // Column widths: A=2.5, B=15.0 (DAY/PERIOD), C..K=15.5 (17.0 for dual-set cols), L=15.0 (Hrs/Day & Hours/Week)
    ws.getColumn(1).width = 2.5;
    ws.getColumn(DAY_COL).width = 15.0;
    const dualSetNos = new Set((M.facultyPeriodHeaders || []).filter((h) => h.isDual).map((h) => h.no));
    for (let p = 1; p <= nP; p++) {
      ws.getColumn(colOf(p)).width = dualSetNos.has(p) ? 17.0 : 15.5;
    }
    ws.getColumn(HRS_COL).width = 15.0;
    ws.getColumn(HRS_COL + 1).width = 2.5;

    const mergeRow = (row, c1, c2) => {
      if (c2 > c1) ws.mergeCells(row, c1, row, c2);
      return ws.getCell(row, c1);
    };
    const boxBorders = (row, c1, c2) => {
      for (let c = c1; c <= c2; c++) {
        ws.getCell(row, c).border = {
          top: side('thin', '000000'),
          bottom: side('thin', '000000'),
          left: c === c1 ? side('thin', '000000') : undefined,
          right: c === c2 ? side('thin', '000000') : undefined,
        };
      }
      if (c2 > c1) ws.getCell(row, c1).border = THIN_BLACK;
    };

    const WHITE = fill('FFFFFF');
    const b = M.branding || {};
    let r = 1;

    // -------------------------------------------------------------------------
    // 1. TOP BRANDING ROW (Row 1 — unmerged so OneCellAnchor logos never stretch,
    //    centered across B..LAST_COL matching the Class Section matrix template)
    // -------------------------------------------------------------------------
    ws.getRow(r).height = 46;
    const centerCol0 = Math.floor((DAY_COL + LAST_COL) / 2) - 1; // 0-indexed center col (F = 5 for B:L)
    const facMusterAnchor = {
      nativeCol: Math.max(2, centerCol0 - 1),
      nativeColOff: 520000,
      nativeRow: 0,
      nativeRowOff: 57150,
      width: 196,
      height: 44,
    };
    const facWeftAnchor = {
      nativeCol: Math.min(LAST_COL - 2, centerCol0 + 1),
      nativeColOff: 380000,
      nativeRow: 0,
      nativeRowOff: 47625,
      width: 90,
      height: 38,
    };
    addAnchoredImage(wb, ws, b.musterLogo, facMusterAnchor);
    addAnchoredImage(wb, ws, b.weftLogo, facWeftAnchor);
    r++;

    // -------------------------------------------------------------------------
    // 2. EXECUTIVE HEADER (College Banner + Department + Subtitle)
    // -------------------------------------------------------------------------
    if (exec) {
      const bannerStartRow = r;
      for (let i = 0; i < 6; i++) {
        ws.getRow(r).height = 18;
        r++;
      }
      if (b.collegeHeaderLogo && b.collegeHeaderLogo.dataUrl) {
        addAnchoredImage(wb, ws, b.collegeHeaderLogo, {
          nativeCol: 1,
          nativeColOff: 95250,
          nativeRow: bannerStartRow - 1,
          nativeRowOff: 38100,
          width: 1180,
          height: 136,
        });
      } else {
        ws.mergeCells(bannerStartRow, DAY_COL, bannerStartRow + 5, LAST_COL);
        const fb = ws.getCell(bannerStartRow, DAY_COL);
        fb.value = (b.collegeName || 'INSTITUTION HEADER').toUpperCase();
        fb.font = { name: FONT_TNR, size: 16, bold: true, color: argb('000000') };
        fb.alignment = { horizontal: 'center', vertical: 'middle', wrapText: true };
        fb.border = THIN_BLACK;
      }

      ws.getRow(r).height = 22;
      const deptCell = mergeRow(r, DAY_COL, LAST_COL);
      deptCell.value = M.deptUpper || '';
      deptCell.font = { name: FONT_TNR, size: 14, bold: true, color: argb('000000') };
      deptCell.fill = WHITE;
      deptCell.alignment = { horizontal: 'center', vertical: 'middle' };
      r++;

      ws.getRow(r).height = 19;
      const subCell = mergeRow(r, DAY_COL, LAST_COL);
      subCell.value = 'INDIVIDUAL FACULTY WEEKLY TIMETABLE (EXECUTIVE COPY)';
      subCell.font = { name: FONT_TNR, size: 11.5, bold: true, color: txtArgb(exec, '1F2937') };
      subCell.alignment = { horizontal: 'center', vertical: 'middle' };
      r++;
    } else {
      ws.getRow(r).height = 8;
      r++;
    }

    // -------------------------------------------------------------------------
    // 3. METADATA ROW 1 (TrackId | Effective From | Exported At)
    // -------------------------------------------------------------------------
    ws.getRow(r).height = 24;
    const m1a = mergeRow(r, 2, 4);
    m1a.value = `TrackId: ${M.trackId || '—'}`;
    m1a.font = { name: FONT_TNR, size: 12, bold: true, color: argb('000000') };
    m1a.alignment = { horizontal: 'center', vertical: 'middle' };
    boxBorders(r, 2, 4);

    const m1b = mergeRow(r, 5, 8);
    m1b.value = `Effective From: ${M.effectiveFrom || '—'}`;
    m1b.font = { name: FONT_TNR, size: 12, bold: true, color: argb('000000') };
    m1b.alignment = { horizontal: 'center', vertical: 'middle' };
    boxBorders(r, 5, 8);

    const m1c = mergeRow(r, 9, LAST_COL);
    m1c.value = `Exported At: ${M.stamp}`;
    m1c.font = { name: FONT_CAMBRIA, size: 12, bold: true, color: argb('000000') };
    m1c.alignment = { horizontal: 'center', vertical: 'middle', wrapText: true };
    boxBorders(r, 9, LAST_COL);
    r++;

    ws.getRow(r).height = 8;
    r++;

    // -------------------------------------------------------------------------
    // 4. METADATA ROW 2 (Faculty | AY & SEM | Designation | Load formula)
    // -------------------------------------------------------------------------
    const meta2Row = r;
    ws.getRow(r).height = 28;
    const cFacName = mergeRow(r, 2, 4);
    cFacName.value = `Faculty: ${M.facultyDeptCode ? `${M.className} (${M.facultyDeptCode})` : (M.className || '—')}`;
    cFacName.font = { name: FONT_TNR, size: 12.5, bold: true, color: argb('000000') };
    cFacName.alignment = { horizontal: 'center', vertical: 'middle', wrapText: true };
    boxBorders(r, 2, 4);

    const cAy = mergeRow(r, 5, 6);
    cAy.value = `AY & SEM: ${exec ? M.semInfo.aySemExec : M.semInfo.aySemSharable}`;
    cAy.font = { name: FONT_TNR, size: 12, bold: true, color: argb('000000') };
    cAy.alignment = { horizontal: 'center', vertical: 'middle', wrapText: true };
    boxBorders(r, 5, 6);

    const cDesig = mergeRow(r, 7, LAST_COL - 2);
    cDesig.value = `Designation: ${M.facultyDesignation || 'Faculty'}`;
    cDesig.font = { name: FONT_CAMBRIA, size: 12, bold: true, color: argb('000000') };
    cDesig.alignment = { horizontal: 'center', vertical: 'middle', wrapText: true };
    boxBorders(r, 7, LAST_COL - 2);

    const cLoadMeta = mergeRow(r, LAST_COL - 1, LAST_COL);
    cLoadMeta.font = { name: FONT_CAMBRIA, size: 12, bold: true, color: argb('000000') };
    cLoadMeta.alignment = { horizontal: 'center', vertical: 'middle' };
    boxBorders(r, LAST_COL - 1, LAST_COL);
    r++;

    ws.getRow(r).height = 8;
    r++;

    // -------------------------------------------------------------------------
    // 5. TIMETABLE GRID HEADER (DAY / PERIOD | P1..P9 | Hrs / Day)
    // -------------------------------------------------------------------------
    ws.getRow(r).height = 46;
    const dayHead = ws.getCell(r, DAY_COL);
    dayHead.value = 'DAY /\nPERIOD';
    dayHead.font = { name: FONT_TNR, size: 11.5, bold: true, color: txtArgb(exec, '1E1B4B') };
    dayHead.alignment = { horizontal: 'center', vertical: 'middle', wrapText: true };
    if (!exec) dayHead.fill = fill('E0E7FF');
    dayHead.border = THIN_BLACK;

    (M.facultyPeriodHeaders || []).forEach((ph) => {
      const pc = ws.getCell(r, colOf(ph.no));
      pc.value = ph.headerText;
      pc.font = { name: FONT_CAMBRIA, size: ph.isDual ? 9.5 : 10.5, bold: true, color: txtArgb(exec, '1E1B4B') };
      pc.alignment = { horizontal: 'center', vertical: 'middle', wrapText: true };
      if (!exec) pc.fill = ph.isDual ? fill('EEF2FF') : fill('E0E7FF');
      pc.border = THIN_BLACK;
    });

    const hrsHead = ws.getCell(r, HRS_COL);
    hrsHead.value = 'Hrs /\nDay';
    hrsHead.font = { name: FONT_TNR, size: 11, bold: true, color: txtArgb(exec, '1E1B4B') };
    hrsHead.alignment = { horizontal: 'center', vertical: 'middle', wrapText: true };
    if (!exec) hrsHead.fill = fill('E0E7FF');
    hrsHead.border = THIN_BLACK;
    r++;

    // -------------------------------------------------------------------------
    // 6. TIMETABLE GRID DAY ROWS (Mon–Sat)
    // -------------------------------------------------------------------------
    const firstDayRow = r;
    const dayHours = days.map(() => 0);
    M.segments.forEach(({ di, p1, p2 }) => {
      if (di >= 0 && di < dayHours.length) dayHours[di] += (p2 - p1 + 1);
    });

    days.forEach((dayName, di) => {
      const row = firstDayRow + di;
      ws.getRow(row).height = 52.5;

      const dc = ws.getCell(row, DAY_COL);
      dc.value = dayName;
      dc.font = { name: FONT_TNR, size: 12, bold: true, color: argb('000000') };
      dc.alignment = { horizontal: 'center', vertical: 'middle' };
      dc.border = THIN_BLACK;

      for (let p = 1; p <= nP; p++) {
        const cell = ws.getCell(row, colOf(p));
        cell.font = { name: FONT_CAMBRIA, size: 11, color: argb('000000') };
        cell.alignment = { horizontal: 'center', vertical: 'middle', wrapText: true };
        cell.border = THIN_BLACK;
      }

      const hc = ws.getCell(row, HRS_COL);
      hc.value = dayHours[di];
      hc.font = { name: FONT_CALIBRI, size: 12, bold: dayHours[di] > 0, color: txtArgb(exec, dayHours[di] > 0 ? '1F2937' : '9CA3AF') };
      hc.alignment = { horizontal: 'center', vertical: 'middle' };
      if (!exec) hc.fill = fill('F8FAFC');
      hc.border = THIN_BLACK;
    });

    M.segments.forEach(({ slot: s, di, p1, p2, c1, c2 }) => {
      const row = firstDayRow + di;
      if (c2 > c1) ws.mergeCells(row, c1, row, c2);
      const cell = ws.getCell(row, c1);
      const subjLabel = String(s.name || s.code || '').trim().toUpperCase();
      const secLabel = String(s.section || '').trim();
      const roomLabel = String(s.room || '').trim();
      const span = p2 - p1 + 1;
      const touchesDual = (() => {
        for (let pp = p1; pp <= p2; pp++) if (dualSetNos.has(pp)) return true;
        return false;
      })();
      const detailParts = [];
      if (roomLabel) detailParts.push(roomLabel);
      if (s.timeRange && (span > 1 || touchesDual)) detailParts.push(s.timeRange);
      const line3 = detailParts.join(' · ');

      const runs = [
        { font: { name: FONT_CAMBRIA, size: 13.5, bold: true, color: argb('000000') }, text: subjLabel },
      ];
      if (secLabel) {
        runs.push({ font: { name: FONT_CAMBRIA, size: 12, bold: false, color: txtArgb(exec, '1F2937') }, text: `\n${secLabel}` });
      }
      if (line3) {
        runs.push({ font: { name: FONT_CAMBRIA, size: 12, bold: false, color: txtArgb(exec, '334155') }, text: `\n${line3}` });
      }
      cell.value = { richText: runs };
      cell.alignment = { horizontal: 'center', vertical: 'middle', wrapText: true };
      if (!exec) {
        cell.fill = fill(s.combined ? 'EDE9FE' : (s.lab ? 'E8E8FB' : 'E6F4EA'));
      }
      cell.border = THIN_BLACK;
    });

    r = firstDayRow + days.length;
    // 2 empty rows between Faculty Matrix and listed courses & classes
    ws.getRow(r).height = 16; r++;
    ws.getRow(r).height = 16; r++;

    // -------------------------------------------------------------------------
    // 7. SUBJECT & SECTION ALLOCATION DETAILS TABLE + WORKLOAD SUMMARY BAR
    // -------------------------------------------------------------------------
    const allocs = M.facultyAllocations || [];
    ws.getRow(r).height = 22;
    const secTitle = mergeRow(r, DAY_COL, LAST_COL);
    secTitle.value = 'SUBJECT & SECTION ALLOCATION DETAILS';
    secTitle.font = { name: FONT_CALIBRI, size: 13, bold: true, color: txtArgb(exec, '1E1B4B') };
    secTitle.alignment = { horizontal: 'left', vertical: 'middle' };
    r++;

    const tCols = [
      { label: 'S.No',            c1: 2,  c2: 2 },
      { label: 'Course Code',     c1: 3,  c2: 3 },
      { label: 'Course Title',    c1: 4,  c2: 7 },
      { label: 'Type',            c1: 8,  c2: 8 },
      { label: 'Section Handled', c1: 9,  c2: 10 },
      { label: 'Room / Lab',      c1: 11, c2: 11 },
      { label: 'Hours / Week',    c1: HRS_COL, c2: HRS_COL },
    ];
    ws.getRow(r).height = 26;
    tCols.forEach((tc) => {
      const cell = mergeRow(r, tc.c1, tc.c2);
      cell.value = tc.label;
      cell.font = { name: FONT_CALIBRI, size: 12, bold: true, color: txtArgb(exec, '1E1B4B') };
      cell.alignment = { horizontal: 'center', vertical: 'middle', wrapText: true };
      if (!exec) cell.fill = fill('E0E7FF');
      boxBorders(r, tc.c1, tc.c2);
    });
    r++;

    const firstAllocRow = r;
    const totalHoursComputed = allocs.reduce((acc, a) => acc + Number(a.hours || 0), 0);
    const theoryHoursComputed = allocs.filter((a) => a.type === 'Theory').reduce((acc, a) => acc + Number(a.hours || 0), 0);
    const labHoursComputed = allocs.filter((a) => a.type === 'Lab').reduce((acc, a) => acc + Number(a.hours || 0), 0);

    if (allocs.length) {
      allocs.forEach((al, idx) => {
        const row = firstAllocRow + idx;
        ws.getRow(row).height = 24;

        const cSno = ws.getCell(row, 2);
        cSno.value = idx + 1;
        cSno.font = { name: FONT_CALIBRI, size: 11.5, bold: true, color: txtArgb(exec, '1F2937') };
        cSno.alignment = { horizontal: 'center', vertical: 'middle' };
        cSno.border = THIN_BLACK;

        const cCode = ws.getCell(row, 3);
        cCode.value = al.code || '—';
        cCode.font = { name: FONT_CALIBRI, size: 11.5, bold: true, color: txtArgb(exec, '1F2937') };
        cCode.alignment = { horizontal: 'center', vertical: 'middle' };
        cCode.border = THIN_BLACK;

        const cTitle = mergeRow(row, 4, 7);
        cTitle.value = al.title || al.name || '—';
        cTitle.font = { name: FONT_CALIBRI, size: 11.5, color: txtArgb(exec, '1F2937') };
        cTitle.alignment = { horizontal: 'left', vertical: 'middle', wrapText: true };
        boxBorders(row, 4, 7);

        const cType = ws.getCell(row, 8);
        cType.value = al.type;
        cType.font = { name: FONT_CALIBRI, size: 11.5, color: txtArgb(exec, '1F2937') };
        cType.alignment = { horizontal: 'center', vertical: 'middle' };
        cType.border = THIN_BLACK;

        const cSec = mergeRow(row, 9, 10);
        cSec.value = al.section;
        cSec.font = { name: FONT_CALIBRI, size: 11.5, bold: true, color: txtArgb(exec, '1F2937') };
        cSec.alignment = { horizontal: 'center', vertical: 'middle' };
        boxBorders(row, 9, 10);

        const cRm = ws.getCell(row, 11);
        cRm.value = al.room;
        cRm.font = { name: FONT_CALIBRI, size: 11.5, color: txtArgb(exec, '1F2937') };
        cRm.alignment = { horizontal: 'center', vertical: 'middle' };
        cRm.border = THIN_BLACK;

        const cHr = ws.getCell(row, HRS_COL);
        cHr.value = al.hours;
        cHr.font = { name: FONT_CALIBRI, size: 12, bold: true, color: txtArgb(exec, '1F2937') };
        cHr.alignment = { horizontal: 'center', vertical: 'middle' };
        cHr.border = THIN_BLACK;
      });
      r = firstAllocRow + allocs.length;
    } else {
      ws.getRow(r).height = 24;
      const emptyCell = mergeRow(r, DAY_COL, LAST_COL);
      emptyCell.value = 'No teaching slots assigned.';
      emptyCell.font = { name: FONT_CALIBRI, size: 11.5, italic: true, color: txtArgb(exec, '6B7280') };
      emptyCell.alignment = { horizontal: 'center', vertical: 'middle' };
      boxBorders(r, DAY_COL, LAST_COL);
      r++;
    }

    // Workload Summary Bar with live formulas
    const totRow = r;
    const hrsColLet = ws.getColumn(HRS_COL).letter;
    const maxH = M.facultyMaxHours || 24;
    ws.getRow(totRow).height = 26;

    const cThSum = mergeRow(totRow, 2, 4);
    cThSum.value = allocs.length
      ? { formula: `"Theory Load: "&SUMIF(H${firstAllocRow}:H${totRow - 1},"Theory",${hrsColLet}${firstAllocRow}:${hrsColLet}${totRow - 1})&" hrs"`, result: `Theory Load: ${theoryHoursComputed} hrs` }
      : 'Theory Load: 0 hrs';
    cThSum.font = { name: FONT_CALIBRI, size: 11.5, bold: true, color: txtArgb(exec, '1F2937') };
    cThSum.alignment = { horizontal: 'center', vertical: 'middle' };
    boxBorders(totRow, 2, 4);

    const cLabSum = mergeRow(totRow, 5, 7);
    cLabSum.value = allocs.length
      ? { formula: `"Lab Load: "&SUMIF(H${firstAllocRow}:H${totRow - 1},"Lab",${hrsColLet}${firstAllocRow}:${hrsColLet}${totRow - 1})&" hrs"`, result: `Lab Load: ${labHoursComputed} hrs` }
      : 'Lab Load: 0 hrs';
    cLabSum.font = { name: FONT_CALIBRI, size: 11.5, bold: true, color: txtArgb(exec, '1F2937') };
    cLabSum.alignment = { horizontal: 'center', vertical: 'middle' };
    boxBorders(totRow, 5, 7);

    const cStat = mergeRow(totRow, 8, HRS_COL - 1);
    const rangeTag = totalHoursComputed <= maxH ? 'Within Range' : 'Overloaded';
    cStat.value = {
      formula: `"Total Load: "&${hrsColLet}${totRow}&" / ${maxH} hrs ("&IF(${hrsColLet}${totRow}<=${maxH},"Within Range","Overloaded")&")"`,
      result: `Total Load: ${totalHoursComputed} / ${maxH} hrs (${rangeTag})`,
    };
    cStat.font = { name: FONT_CALIBRI, size: 11.5, bold: true, color: txtArgb(exec, totalHoursComputed <= maxH ? '166534' : '991B1B') };
    cStat.alignment = { horizontal: 'center', vertical: 'middle' };
    if (!exec) cStat.fill = fill(totalHoursComputed <= maxH ? 'DCFCE7' : 'FEE2E2');
    boxBorders(totRow, 8, HRS_COL - 1);

    const cTotHr = ws.getCell(totRow, HRS_COL);
    cTotHr.value = allocs.length
      ? { formula: `SUM(${hrsColLet}${firstAllocRow}:${hrsColLet}${totRow - 1})`, result: totalHoursComputed }
      : 0;
    cTotHr.font = { name: FONT_CALIBRI, size: 12, bold: true, color: txtArgb(exec, '1E1B4B') };
    cTotHr.alignment = { horizontal: 'center', vertical: 'middle' };
    if (!exec) cTotHr.fill = fill('E0E7FF');
    cTotHr.border = THIN_BLACK;

    // Bind Meta Row 2 Load cell to the live Total Load cell
    cLoadMeta.value = {
      formula: `"Load: "&${hrsColLet}${totRow}&" / ${maxH} hrs"`,
      result: `Load: ${totalHoursComputed} / ${maxH} hrs`,
    };
    r++;

    // -------------------------------------------------------------------------
    // 8. EXECUTIVE SIGNATURES & FOOTER
    // -------------------------------------------------------------------------
    if (exec) {
      // 1 baseline spacer + 2 extra empty rows above Signing Executives
      ws.getRow(r).height = 20; r++;
      ws.getRow(r).height = 20; r++;
      ws.getRow(r).height = 20; r++;
      ws.getRow(r).height = 20;
      const sigSpecs = [
        { label: 'Faculty Signature',           name: M.className || '',                                c1: 2, c2: 4 },
        { label: 'Timetable Coordinator / HOD', name: M.signatures[1]?.name || M.signatures[0]?.name || '', c1: 5, c2: 8 },
        { label: 'Principal',                   name: M.signatures[2]?.name || '',                      c1: 9, c2: LAST_COL },
      ];
      sigSpecs.forEach((sg) => {
        const c = mergeRow(r, sg.c1, sg.c2);
        c.value = sg.label;
        c.font = { name: FONT_CALIBRI, size: 12, bold: true, color: argb('000000') };
        c.alignment = { horizontal: 'center', vertical: 'middle' };
      });
      r++;
      ws.getRow(r).height = 18;
      sigSpecs.forEach((sg) => {
        const c = mergeRow(r, sg.c1, sg.c2);
        c.value = sg.name;
        c.font = { name: FONT_CALIBRI, size: 11, color: txtArgb(exec, '374151') };
        c.alignment = { horizontal: 'center', vertical: 'middle' };
      });
      r++;
    } else {
      ws.getRow(r).height = 10; r++;
    }

    // Footer row
    ws.getRow(r).height = 18;
    const dualList = [...dualSetNos].sort((a, b2) => a - b2).map((n) => `P${n}`);
    const dualNote = dualList.length
      ? `Note: ${dualList.join(', ')} follow ${M.dualTimingSets[0]?.name || 'Set 1 (Yr I & IV)'} / ${M.dualTimingSets[1]?.name || 'Set 2 (Yr II & III)'} timings.`
      : `${COPY_LABEL[mode] || 'Sharable Copy'} · Track ID ${M.trackId || '—'}`;
    const fl = mergeRow(r, 2, 6);
    fl.value = dualNote;
    fl.font = { name: FONT_CALIBRI, size: 10, italic: true, color: txtArgb(exec, '6B7280') };
    fl.alignment = { horizontal: 'left', vertical: 'middle' };

    const fr = mergeRow(r, 7, LAST_COL);
    fr.value = `Generated from Muster on ${M.stamp}` + (M.isPub ? `  ·  ${exec ? 'EXECUTIVE COPY' : 'SHAREABLE COPY'}` : '  ·  DRAFT — for review only');
    fr.font = { name: FONT_CALIBRI, size: 10, italic: true, color: txtArgb(exec, '6B7280') };
    fr.alignment = { horizontal: 'right', vertical: 'middle' };

    ws.pageSetup.printArea = `A1:${ws.getColumn(LAST_COL).letter}${r}`;
    ensureVisibleSheet(ws);
    return ws;
  }

  // ===========================================================================
  //  Room Load / Utilization Weekly Timetable XLSX renderer (9-period dual-set B:L)
  //  Matches Class Section & Faculty matrix branding, adapted for Room Utilization.
  // ===========================================================================
  function renderRoomWorksheet(wb, M, mode) {
    const exec = mode === 'executive';
    const sheetName = exec ? 'Executive' : 'Shareable';
    const { nP, days, DAY_COL, colOf } = M;
    const HRS_COL = colOf(nP) + 1;   // Col L (12) for 9 periods
    const LAST_COL = HRS_COL;        // Unified B..L master width

    const ws = wb.addWorksheet(sheetName, {
      views: [{ showGridLines: true }],
      pageSetup: {
        paperSize: 9,
        orientation: 'landscape',
        fitToPage: true,
        fitToWidth: 1,
        fitToHeight: 1,
        horizontalCentered: true,
        margins: { left: 0.3, right: 0.3, top: 0.35, bottom: 0.35, header: 0.0, footer: 0.0 },
      },
    });

    // Column widths: A=2.5, B=15.0, C..K=15.5 (17.0 for dual-set cols P3/P6/P8), L=15.0
    ws.getColumn(1).width = 2.5;
    ws.getColumn(DAY_COL).width = 15.0;
    const dualSetNos = new Set((M.facultyPeriodHeaders || []).filter((h) => h.isDual).map((h) => h.no));
    for (let p = 1; p <= nP; p++) {
      ws.getColumn(colOf(p)).width = dualSetNos.has(p) ? 17.0 : 15.5;
    }
    ws.getColumn(HRS_COL).width = 15.0;
    ws.getColumn(HRS_COL + 1).width = 2.5;

    const mergeRow = (row, c1, c2) => {
      if (c2 > c1) ws.mergeCells(row, c1, row, c2);
      return ws.getCell(row, c1);
    };
    const boxBorders = (row, c1, c2) => {
      for (let c = c1; c <= c2; c++) {
        ws.getCell(row, c).border = {
          top: side('thin', '000000'),
          bottom: side('thin', '000000'),
          left: c === c1 ? side('thin', '000000') : undefined,
          right: c === c2 ? side('thin', '000000') : undefined,
        };
      }
      if (c2 > c1) ws.getCell(row, c1).border = THIN_BLACK;
    };

    const WHITE = fill('FFFFFF');
    const b = M.branding || {};
    let r = 1;

    // -------------------------------------------------------------------------
    // 1. TOP BRANDING ROW (Centered Muster + Weft logos matching matrix template)
    // -------------------------------------------------------------------------
    ws.getRow(r).height = 46;
    const centerCol0 = Math.floor((DAY_COL + LAST_COL) / 2) - 1;
    addAnchoredImage(wb, ws, b.musterLogo, {
      nativeCol: Math.max(2, centerCol0 - 1),
      nativeColOff: 520000,
      nativeRow: 0,
      nativeRowOff: 57150,
      width: 196,
      height: 44,
    });
    addAnchoredImage(wb, ws, b.weftLogo, {
      nativeCol: Math.min(LAST_COL - 2, centerCol0 + 1),
      nativeColOff: 380000,
      nativeRow: 0,
      nativeRowOff: 47625,
      width: 90,
      height: 38,
    });
    r++;

    // -------------------------------------------------------------------------
    // 2. EXECUTIVE HEADER (College Banner + Building/Block + Subtitle)
    // -------------------------------------------------------------------------
    if (exec) {
      const bannerStartRow = r;
      for (let i = 0; i < 6; i++) {
        ws.getRow(r).height = 18;
        r++;
      }
      if (b.collegeHeaderLogo && b.collegeHeaderLogo.dataUrl) {
        addAnchoredImage(wb, ws, b.collegeHeaderLogo, {
          nativeCol: 1,
          nativeColOff: 95250,
          nativeRow: bannerStartRow - 1,
          nativeRowOff: 38100,
          width: 1180,
          height: 136,
        });
      } else {
        ws.mergeCells(bannerStartRow, DAY_COL, bannerStartRow + 5, LAST_COL);
        const fb = ws.getCell(bannerStartRow, DAY_COL);
        fb.value = (b.collegeName || 'INSTITUTION HEADER').toUpperCase();
        fb.font = { name: FONT_TNR, size: 16, bold: true, color: argb('000000') };
        fb.alignment = { horizontal: 'center', vertical: 'middle', wrapText: true };
        fb.border = THIN_BLACK;
      }

      ws.getRow(r).height = 22;
      const bldgCell = mergeRow(r, DAY_COL, LAST_COL);
      bldgCell.value = String(M.roomBuilding || M.deptUpper || 'ACADEMIC BLOCK').toUpperCase();
      bldgCell.font = { name: FONT_TNR, size: 14, bold: true, color: argb('000000') };
      bldgCell.fill = WHITE;
      bldgCell.alignment = { horizontal: 'center', vertical: 'middle' };
      r++;

      ws.getRow(r).height = 19;
      const subCell = mergeRow(r, DAY_COL, LAST_COL);
      subCell.value = 'ROOM UTILIZATION WEEKLY TIMETABLE (EXECUTIVE COPY)';
      subCell.font = { name: FONT_TNR, size: 11.5, bold: true, color: txtArgb(exec, '1F2937') };
      subCell.alignment = { horizontal: 'center', vertical: 'middle' };
      r++;
    } else {
      ws.getRow(r).height = 8;
      r++;
    }

    // -------------------------------------------------------------------------
    // 3. METADATA ROW 1 (TrackId | Effective From | Exported At)
    // -------------------------------------------------------------------------
    ws.getRow(r).height = 24;
    const m1a = mergeRow(r, 2, 4);
    m1a.value = `TrackId: ${M.trackId || '—'}`;
    m1a.font = { name: FONT_TNR, size: 12, bold: true, color: argb('000000') };
    m1a.alignment = { horizontal: 'center', vertical: 'middle' };
    boxBorders(r, 2, 4);

    const m1b = mergeRow(r, 5, 8);
    m1b.value = `Effective From: ${M.effectiveFrom || '—'}`;
    m1b.font = { name: FONT_TNR, size: 12, bold: true, color: argb('000000') };
    m1b.alignment = { horizontal: 'center', vertical: 'middle' };
    boxBorders(r, 5, 8);

    const m1c = mergeRow(r, 9, LAST_COL);
    m1c.value = `Exported At: ${M.stamp}`;
    m1c.font = { name: FONT_CAMBRIA, size: 12, bold: true, color: argb('000000') };
    m1c.alignment = { horizontal: 'center', vertical: 'middle', wrapText: true };
    boxBorders(r, 9, LAST_COL);
    r++;

    ws.getRow(r).height = 8;
    r++;

    // -------------------------------------------------------------------------
    // 4. METADATA ROW 2 (Room | AY & SEM | Block & Capacity | Utilization formula)
    // -------------------------------------------------------------------------
    ws.getRow(r).height = 28;
    const cRoom = mergeRow(r, 2, 4);
    cRoom.value = `Room: ${M.roomType ? `${M.className} (${M.roomType})` : (M.className || '—')}`;
    cRoom.font = { name: FONT_TNR, size: 12.5, bold: true, color: argb('000000') };
    cRoom.alignment = { horizontal: 'center', vertical: 'middle', wrapText: true };
    boxBorders(r, 2, 4);

    const cAy = mergeRow(r, 5, 6);
    cAy.value = `AY & SEM: ${exec ? M.semInfo.aySemExec : M.semInfo.aySemSharable}`;
    cAy.font = { name: FONT_TNR, size: 12, bold: true, color: argb('000000') };
    cAy.alignment = { horizontal: 'center', vertical: 'middle', wrapText: true };
    boxBorders(r, 5, 6);

    const cBlockCap = mergeRow(r, 7, LAST_COL - 2);
    cBlockCap.value = `Block: ${M.roomBuilding || '—'}  ·  Capacity: ${M.roomCapacity || '—'}`;
    cBlockCap.font = { name: FONT_CAMBRIA, size: 12, bold: true, color: argb('000000') };
    cBlockCap.alignment = { horizontal: 'center', vertical: 'middle', wrapText: true };
    boxBorders(r, 7, LAST_COL - 2);

    const cUtilMeta = mergeRow(r, LAST_COL - 1, LAST_COL);
    cUtilMeta.font = { name: FONT_CAMBRIA, size: 11.5, bold: true, color: argb('000000') };
    cUtilMeta.alignment = { horizontal: 'center', vertical: 'middle', wrapText: true };
    boxBorders(r, LAST_COL - 1, LAST_COL);
    r++;

    ws.getRow(r).height = 8;
    r++;

    // -------------------------------------------------------------------------
    // 5. TIMETABLE GRID HEADER (DAY / PERIOD | P1..P9 | Hrs / Day)
    // -------------------------------------------------------------------------
    ws.getRow(r).height = 46;
    const dayHead = ws.getCell(r, DAY_COL);
    dayHead.value = 'DAY /\nPERIOD';
    dayHead.font = { name: FONT_TNR, size: 11.5, bold: true, color: txtArgb(exec, '1E1B4B') };
    dayHead.alignment = { horizontal: 'center', vertical: 'middle', wrapText: true };
    if (!exec) dayHead.fill = fill('E0E7FF');
    dayHead.border = THIN_BLACK;

    (M.facultyPeriodHeaders || []).forEach((ph) => {
      const pc = ws.getCell(r, colOf(ph.no));
      pc.value = ph.headerText;
      pc.font = { name: FONT_CAMBRIA, size: ph.isDual ? 9.5 : 10.5, bold: true, color: txtArgb(exec, '1E1B4B') };
      pc.alignment = { horizontal: 'center', vertical: 'middle', wrapText: true };
      if (!exec) pc.fill = ph.isDual ? fill('EEF2FF') : fill('E0E7FF');
      pc.border = THIN_BLACK;
    });

    const hrsHead = ws.getCell(r, HRS_COL);
    hrsHead.value = 'Hrs /\nDay';
    hrsHead.font = { name: FONT_TNR, size: 11, bold: true, color: txtArgb(exec, '1E1B4B') };
    hrsHead.alignment = { horizontal: 'center', vertical: 'middle', wrapText: true };
    if (!exec) hrsHead.fill = fill('E0E7FF');
    hrsHead.border = THIN_BLACK;
    r++;

    // -------------------------------------------------------------------------
    // 6. TIMETABLE GRID DAY ROWS (Mon–Sat)
    // -------------------------------------------------------------------------
    const firstDayRow = r;
    const dayHours = days.map(() => 0);
    M.segments.forEach(({ di, p1, p2 }) => {
      if (di >= 0 && di < dayHours.length) dayHours[di] += (p2 - p1 + 1);
    });

    days.forEach((dayName, di) => {
      const row = firstDayRow + di;
      ws.getRow(row).height = 52.5;

      const dc = ws.getCell(row, DAY_COL);
      dc.value = dayName;
      dc.font = { name: FONT_TNR, size: 12, bold: true, color: argb('000000') };
      dc.alignment = { horizontal: 'center', vertical: 'middle' };
      dc.border = THIN_BLACK;

      for (let p = 1; p <= nP; p++) {
        const cell = ws.getCell(row, colOf(p));
        cell.font = { name: FONT_CAMBRIA, size: 11, color: argb('000000') };
        cell.alignment = { horizontal: 'center', vertical: 'middle', wrapText: true };
        cell.border = THIN_BLACK;
      }

      const hc = ws.getCell(row, HRS_COL);
      hc.value = dayHours[di];
      hc.font = { name: FONT_CALIBRI, size: 12, bold: dayHours[di] > 0, color: txtArgb(exec, dayHours[di] > 0 ? '1F2937' : '9CA3AF') };
      hc.alignment = { horizontal: 'center', vertical: 'middle' };
      if (!exec) hc.fill = fill('F8FAFC');
      hc.border = THIN_BLACK;
    });

    M.segments.forEach(({ slot: s, di, p1, p2, c1, c2 }) => {
      const row = firstDayRow + di;
      if (c2 > c1) ws.mergeCells(row, c1, row, c2);
      const cell = ws.getCell(row, c1);
      const subjLabel = String(s.name || s.code || '').trim().toUpperCase();
      const secLabel = String(s.section || '').trim();
      const facShort = shortFacultyForGrid(s.faculty, s.facultyShort);
      const span = p2 - p1 + 1;
      const touchesDual = (() => {
        for (let pp = p1; pp <= p2; pp++) if (dualSetNos.has(pp)) return true;
        return false;
      })();
      const detailParts = [];
      if (facShort) detailParts.push(facShort);
      if (s.timeRange && (span > 1 || touchesDual)) detailParts.push(s.timeRange);
      const line3 = detailParts.join(' · ');

      const runs = [
        { font: { name: FONT_CAMBRIA, size: 13.5, bold: true, color: argb('000000') }, text: subjLabel },
      ];
      if (secLabel) {
        runs.push({ font: { name: FONT_CAMBRIA, size: 12, bold: false, color: txtArgb(exec, '1F2937') }, text: `\n${secLabel}` });
      }
      if (line3) {
        runs.push({ font: { name: FONT_CAMBRIA, size: 12, bold: false, color: txtArgb(exec, '334155') }, text: `\n${line3}` });
      }
      cell.value = { richText: runs };
      cell.alignment = { horizontal: 'center', vertical: 'middle', wrapText: true };
      if (!exec) {
        cell.fill = fill(s.combined ? 'EDE9FE' : (s.lab ? 'E8E8FB' : 'E6F4EA'));
      }
      cell.border = THIN_BLACK;
    });

    r = firstDayRow + days.length;
    ws.getRow(r).height = 16; r++;
    ws.getRow(r).height = 16; r++;

    // -------------------------------------------------------------------------
    // 7. SUBJECT & SECTION UTILIZATION DETAILS TABLE + ROOM LOAD SUMMARY BAR
    // -------------------------------------------------------------------------
    const allocs = M.roomAllocations || [];
    ws.getRow(r).height = 22;
    const secTitle = mergeRow(r, DAY_COL, LAST_COL);
    secTitle.value = 'SUBJECT & SECTION UTILIZATION DETAILS';
    secTitle.font = { name: FONT_CALIBRI, size: 13, bold: true, color: txtArgb(exec, '1E1B4B') };
    secTitle.alignment = { horizontal: 'left', vertical: 'middle' };
    r++;

    const tCols = [
      { label: 'S.No',         c1: 2,  c2: 2 },
      { label: 'Course Code',  c1: 3,  c2: 3 },
      { label: 'Course Title', c1: 4,  c2: 7 },
      { label: 'Type',         c1: 8,  c2: 8 },
      { label: 'Section',      c1: 9,  c2: 9 },
      { label: 'Faculty',      c1: 10, c2: 11 },
      { label: 'Hours / Week', c1: HRS_COL, c2: HRS_COL },
    ];
    ws.getRow(r).height = 26;
    tCols.forEach((tc) => {
      const cell = mergeRow(r, tc.c1, tc.c2);
      cell.value = tc.label;
      cell.font = { name: FONT_CALIBRI, size: 12, bold: true, color: txtArgb(exec, '1E1B4B') };
      cell.alignment = { horizontal: 'center', vertical: 'middle', wrapText: true };
      if (!exec) cell.fill = fill('E0E7FF');
      boxBorders(r, tc.c1, tc.c2);
    });
    r++;

    const firstAllocRow = r;
    const totalHoursComputed = allocs.reduce((acc, a) => acc + Number(a.hours || 0), 0);
    const theoryHoursComputed = allocs.filter((a) => a.type === 'Theory').reduce((acc, a) => acc + Number(a.hours || 0), 0);
    const labHoursComputed = allocs.filter((a) => a.type === 'Lab').reduce((acc, a) => acc + Number(a.hours || 0), 0);

    if (allocs.length) {
      allocs.forEach((al, idx) => {
        const row = firstAllocRow + idx;
        ws.getRow(row).height = 24;

        const cSno = ws.getCell(row, 2);
        cSno.value = idx + 1;
        cSno.font = { name: FONT_CALIBRI, size: 11.5, bold: true, color: txtArgb(exec, '1F2937') };
        cSno.alignment = { horizontal: 'center', vertical: 'middle' };
        cSno.border = THIN_BLACK;

        const cCode = ws.getCell(row, 3);
        cCode.value = al.code || '—';
        cCode.font = { name: FONT_CALIBRI, size: 11.5, bold: true, color: txtArgb(exec, '1F2937') };
        cCode.alignment = { horizontal: 'center', vertical: 'middle' };
        cCode.border = THIN_BLACK;

        const cTitle = mergeRow(row, 4, 7);
        cTitle.value = al.title || al.name || '—';
        cTitle.font = { name: FONT_CALIBRI, size: 11.5, color: txtArgb(exec, '1F2937') };
        cTitle.alignment = { horizontal: 'left', vertical: 'middle', wrapText: true };
        boxBorders(row, 4, 7);

        const cType = ws.getCell(row, 8);
        cType.value = al.type;
        cType.font = { name: FONT_CALIBRI, size: 11.5, color: txtArgb(exec, '1F2937') };
        cType.alignment = { horizontal: 'center', vertical: 'middle' };
        cType.border = THIN_BLACK;

        const cSec = ws.getCell(row, 9);
        cSec.value = al.section;
        cSec.font = { name: FONT_CALIBRI, size: 11.5, bold: true, color: txtArgb(exec, '1F2937') };
        cSec.alignment = { horizontal: 'center', vertical: 'middle' };
        cSec.border = THIN_BLACK;

        const cFac = mergeRow(row, 10, 11);
        cFac.value = al.faculty;
        cFac.font = { name: FONT_CALIBRI, size: 11.5, color: txtArgb(exec, '1F2937') };
        cFac.alignment = { horizontal: 'left', vertical: 'middle', wrapText: true };
        boxBorders(row, 10, 11);

        const cHr = ws.getCell(row, HRS_COL);
        cHr.value = al.hours;
        cHr.font = { name: FONT_CALIBRI, size: 12, bold: true, color: txtArgb(exec, '1F2937') };
        cHr.alignment = { horizontal: 'center', vertical: 'middle' };
        cHr.border = THIN_BLACK;
      });
      r = firstAllocRow + allocs.length;
    } else {
      ws.getRow(r).height = 24;
      const emptyCell = mergeRow(r, DAY_COL, LAST_COL);
      emptyCell.value = 'No classes scheduled in this room.';
      emptyCell.font = { name: FONT_CALIBRI, size: 11.5, italic: true, color: txtArgb(exec, '6B7280') };
      emptyCell.alignment = { horizontal: 'center', vertical: 'middle' };
      boxBorders(r, DAY_COL, LAST_COL);
      r++;
    }

    // Room Utilization Summary Bar with live formulas
    const totRow = r;
    const hrsColLet = ws.getColumn(HRS_COL).letter;
    const maxSlots = M.roomMaxSlots || Math.max(1, days.length * nP);
    const utilPct = Math.round((totalHoursComputed / maxSlots) * 100);
    const freeHrs = Math.max(0, maxSlots - totalHoursComputed);
    ws.getRow(totRow).height = 26;

    const cThSum = mergeRow(totRow, 2, 4);
    cThSum.value = allocs.length
      ? { formula: `"Theory Used: "&SUMIF(H${firstAllocRow}:H${totRow - 1},"Theory",${hrsColLet}${firstAllocRow}:${hrsColLet}${totRow - 1})&" hrs"`, result: `Theory Used: ${theoryHoursComputed} hrs` }
      : 'Theory Used: 0 hrs';
    cThSum.font = { name: FONT_CALIBRI, size: 11.5, bold: true, color: txtArgb(exec, '1F2937') };
    cThSum.alignment = { horizontal: 'center', vertical: 'middle' };
    boxBorders(totRow, 2, 4);

    const cLabSum = mergeRow(totRow, 5, 7);
    cLabSum.value = allocs.length
      ? { formula: `"Lab Used: "&SUMIF(H${firstAllocRow}:H${totRow - 1},"Lab",${hrsColLet}${firstAllocRow}:${hrsColLet}${totRow - 1})&" hrs"`, result: `Lab Used: ${labHoursComputed} hrs` }
      : 'Lab Used: 0 hrs';
    cLabSum.font = { name: FONT_CALIBRI, size: 11.5, bold: true, color: txtArgb(exec, '1F2937') };
    cLabSum.alignment = { horizontal: 'center', vertical: 'middle' };
    boxBorders(totRow, 5, 7);

    const cStat = mergeRow(totRow, 8, HRS_COL - 1);
    cStat.value = {
      formula: `"Room Utilization: "&${hrsColLet}${totRow}&" / ${maxSlots} hrs ("&ROUND(${hrsColLet}${totRow}/${maxSlots}*100,0)&"% · Free: "&(${maxSlots}-${hrsColLet}${totRow})&" hrs)"`,
      result: `Room Utilization: ${totalHoursComputed} / ${maxSlots} hrs (${utilPct}% · Free: ${freeHrs} hrs)`,
    };
    const highLoad = utilPct > 85;
    cStat.font = { name: FONT_CALIBRI, size: 11.5, bold: true, color: txtArgb(exec, highLoad ? '92400E' : '166534') };
    cStat.alignment = { horizontal: 'center', vertical: 'middle' };
    if (!exec) cStat.fill = fill(highLoad ? 'FEF3C7' : 'DCFCE7');
    boxBorders(totRow, 8, HRS_COL - 1);

    const cTotHr = ws.getCell(totRow, HRS_COL);
    cTotHr.value = allocs.length
      ? { formula: `SUM(${hrsColLet}${firstAllocRow}:${hrsColLet}${totRow - 1})`, result: totalHoursComputed }
      : 0;
    cTotHr.font = { name: FONT_CALIBRI, size: 12, bold: true, color: txtArgb(exec, '1E1B4B') };
    cTotHr.alignment = { horizontal: 'center', vertical: 'middle' };
    if (!exec) cTotHr.fill = fill('E0E7FF');
    cTotHr.border = THIN_BLACK;

    // Bind Meta Row 2 Utilization cell to live Total Used cell
    cUtilMeta.value = {
      formula: `"Used: "&${hrsColLet}${totRow}&" / ${maxSlots} hrs ("&ROUND(${hrsColLet}${totRow}/${maxSlots}*100,0)&"%)"`,
      result: `Used: ${totalHoursComputed} / ${maxSlots} hrs (${utilPct}%)`,
    };
    r++;

    // -------------------------------------------------------------------------
    // 8. EXECUTIVE SIGNATURES & FOOTER
    // -------------------------------------------------------------------------
    if (exec) {
      // 1 baseline spacer + 2 extra empty rows above Signing Executives
      ws.getRow(r).height = 20; r++;
      ws.getRow(r).height = 20; r++;
      ws.getRow(r).height = 20; r++;
      ws.getRow(r).height = 20;
      const sigSpecs = [
        { label: 'Room / Lab In-Charge',        name: M.roomInCharge || '',                                 c1: 2, c2: 4 },
        { label: 'Timetable Coordinator / HOD', name: M.signatures[1]?.name || M.signatures[0]?.name || '', c1: 5, c2: 8 },
        { label: 'Principal',                   name: M.signatures[2]?.name || '',                          c1: 9, c2: LAST_COL },
      ];
      sigSpecs.forEach((sg) => {
        const c = mergeRow(r, sg.c1, sg.c2);
        c.value = sg.label;
        c.font = { name: FONT_CALIBRI, size: 12, bold: true, color: argb('000000') };
        c.alignment = { horizontal: 'center', vertical: 'middle' };
      });
      r++;
      ws.getRow(r).height = 18;
      sigSpecs.forEach((sg) => {
        const c = mergeRow(r, sg.c1, sg.c2);
        c.value = sg.name;
        c.font = { name: FONT_CALIBRI, size: 11, color: txtArgb(exec, '374151') };
        c.alignment = { horizontal: 'center', vertical: 'middle' };
      });
      r++;
    } else {
      ws.getRow(r).height = 10; r++;
    }

    // Footer row
    ws.getRow(r).height = 18;
    const dualList = [...dualSetNos].sort((a, b2) => a - b2).map((n) => `P${n}`);
    const dualNote = dualList.length
      ? `Note: ${dualList.join(', ')} follow ${M.dualTimingSets[0]?.name || 'Set 1 (Yr I & IV)'} / ${M.dualTimingSets[1]?.name || 'Set 2 (Yr II & III)'} timings.`
      : `${COPY_LABEL[mode] || 'Sharable Copy'} · Track ID ${M.trackId || '—'}`;
    const fl = mergeRow(r, 2, 6);
    fl.value = dualNote;
    fl.font = { name: FONT_CALIBRI, size: 10, italic: true, color: txtArgb(exec, '6B7280') };
    fl.alignment = { horizontal: 'left', vertical: 'middle' };

    const fr = mergeRow(r, 7, LAST_COL);
    fr.value = `Generated from Muster on ${M.stamp}` + (M.isPub ? `  ·  ${exec ? 'EXECUTIVE COPY' : 'SHAREABLE COPY'}` : '  ·  DRAFT — for review only');
    fr.font = { name: FONT_CALIBRI, size: 10, italic: true, color: txtArgb(exec, '6B7280') };
    fr.alignment = { horizontal: 'right', vertical: 'middle' };

    ws.pageSetup.printArea = `A1:${ws.getColumn(LAST_COL).letter}${r}`;
    ensureVisibleSheet(ws);
    return ws;
  }

  function renderXlsx(lib, M) {
    const wb = new lib.Workbook();
    wb.creator = 'Muster';
    wb.created = new Date();
    wb.title = `${M.kindLabel} – ${M.title}`;
    wb.subject = `${COPY_LABEL[M.copy] || 'Sharable & Executive'} · ${M.trackId}`;
    wb.keywords = M.trackId;
    wb.description = `Exported from Muster · Track ID ${M.trackId}`;

    const renderer = M.kind === 'faculty'
      ? renderFacultyWorksheet
      : (M.kind === 'room' ? renderRoomWorksheet : renderWorksheet);
    if (M.copy === 'both') {
      renderer(wb, M, 'sharable');
      renderer(wb, M, 'executive');
    } else {
      renderer(wb, M, M.copy);
    }
    return wb;
  }

  // ===========================================================================
  //  PDF renderer (pdfmake — single-page per Class, per Faculty, per Room)
  // ===========================================================================
  function renderPdfPageContent(M, pageWidth, isFirstPage) {
    const exec = M.copy === 'executive';
    const isFac = M.kind === 'faculty';
    const isRm = M.kind === 'room';
    const isMultiSet = isFac || isRm;
    const isPortrait = pageWidth <= 650;
    const isLandscape = !isPortrait;
    const H = (h) => '#' + h;
    const { nP, days, periods } = M;
    const W = pageWidth;
    const b = M.branding || {};
    const dualSetNos = new Set((M.facultyPeriodHeaders || []).filter((h) => h.isDual).map((h) => h.no));
    const itemRowsCount = isMultiSet ? (isRm ? (M.roomAllocations || []) : (M.facultyAllocations || [])).length : (M.subjects || []).length;
    const compactRows = isPortrait ? (itemRowsCount >= 6 || exec) : (isMultiSet ? (itemRowsCount >= 5 || exec) : (itemRowsCount >= 7 || exec));

    const content = [];
    const pushFirst = (node) => {
      if (!isFirstPage && content.length === 0) {
        content.push(Object.assign({}, node, { pageBreak: 'before' }));
      } else {
        content.push(node);
      }
    };

    const topLogoCols = [];
    if (b.musterLogo && b.musterLogo.dataUrl) {
      topLogoCols.push({ image: b.musterLogo.dataUrl, fit: [76, 22], alignment: 'right', margin: [0, 0, 8, 0] });
    }
    if (b.weftLogo && b.weftLogo.dataUrl) {
      topLogoCols.push({ image: b.weftLogo.dataUrl, fit: [36, 22], alignment: 'left', margin: [8, 1, 0, 0] });
    }
    if (topLogoCols.length) {
      pushFirst({
        columns: [{ width: '*', text: '' }, ...topLogoCols.map((c) => Object.assign({ width: 'auto' }, c)), { width: '*', text: '' }],
        margin: [0, 0, 0, compactRows ? 2 : 4],
      });
    }

    if (exec) {
      if (b.collegeHeaderLogo && b.collegeHeaderLogo.dataUrl) {
        pushFirst({
          image: b.collegeHeaderLogo.dataUrl,
          fit: [Math.min(W, 540), isLandscape ? 50 : 76],
          alignment: 'center',
          margin: [0, 0, 0, 2],
        });
      } else if (b.collegeName) {
        pushFirst({ text: b.collegeName.toUpperCase(), fontSize: compactRows ? 11 : 13, bold: true, alignment: 'center', margin: [0, 1, 0, 2] });
      }
      const deptHeading = isRm ? String(M.roomBuilding || M.deptUpper || 'ACADEMIC BLOCK').toUpperCase() : M.deptUpper;
      if (deptHeading) {
        pushFirst({ text: deptHeading, fontSize: compactRows ? 9 : 10, bold: true, alignment: 'center', margin: [0, 0, 0, 3] });
      }
    }

    const thinLayout = {
      hLineWidth: () => 0.55,
      vLineWidth: () => 0.55,
      hLineColor: () => '#000000',
      vLineColor: () => '#000000',
      paddingTop: () => (isPortrait ? (compactRows ? 1.5 : 2.0) : (compactRows ? 1.8 : 2.5)),
      paddingBottom: () => (isPortrait ? (compactRows ? 1.5 : 2.0) : (compactRows ? 1.8 : 2.5)),
      paddingLeft: () => (isPortrait ? 1.5 : 3.5),
      paddingRight: () => (isPortrait ? 1.5 : 3.5),
    };

    pushFirst({
      table: {
        widths: ['30%', '40%', '30%'],
        body: [[
          { text: `TrackId: ${M.trackId || '—'}`, bold: true, fontSize: 8, alignment: 'center' },
          { text: `Effective From: ${M.effectiveFrom || '—'}`, bold: true, fontSize: 8, alignment: 'center' },
          { text: `Exported At: ${M.stamp}`, bold: true, fontSize: 8, alignment: 'center' },
        ]],
      },
      layout: thinLayout,
      margin: [0, 0, 0, 3],
    });

    if (isMultiSet) {
      const allocs = isRm ? (M.roomAllocations || []) : (M.facultyAllocations || []);
      const totHrs = allocs.reduce((s, a) => s + Number(a.hours || 0), 0);
      const maxSlots = isRm ? (M.roomMaxSlots || Math.max(1, days.length * nP)) : (M.facultyMaxHours || 24);
      const utilPct = Math.round((totHrs / Math.max(1, maxSlots)) * 100);
      content.push({
        table: {
          widths: ['26%', '18%', '36%', '20%'],
          body: [[
            { text: isRm ? `Room: ${M.className || '—'}${M.roomType ? ' (' + M.roomType + ')' : ''}` : `Faculty: ${M.className || '—'}${M.facultyDeptCode ? ' (' + M.facultyDeptCode + ')' : ''}`, bold: true, fontSize: 8, alignment: 'center' },
            { text: `AY & SEM: ${exec ? M.semInfo.aySemExec : M.semInfo.aySemSharable}`, bold: true, fontSize: 8, alignment: 'center' },
            { text: isRm ? `Block: ${M.roomBuilding || '—'} · Capacity: ${M.roomCapacity || '—'}` : `Designation: ${M.facultyDesignation || 'Faculty'}`, bold: true, fontSize: 8, alignment: 'center' },
            { text: isRm ? `Used: ${totHrs} / ${maxSlots} hrs (${utilPct}%)` : `Load: ${totHrs} / ${maxSlots} hrs`, bold: true, fontSize: 8, alignment: 'center' },
          ]],
        },
        layout: thinLayout,
        margin: [0, 0, 0, 4],
      });

      // 9-period dual-set grid with Hrs / Day (Portrait Fit-to-Width)
      const dayW = isPortrait ? 32 : 50;
      const hrsW = isPortrait ? 22 : 34;
      const widths = [dayW, ...periods.map(() => '*'), hrsW];
      const headRow = [
        { text: 'DAY /\nPERIOD', bold: true, fontSize: isPortrait ? 5.8 : 7, alignment: 'center', color: txtHex(exec, '#1E1B4B'), fillColor: exec ? undefined : '#E0E7FF', margin: [0, 1.5, 0, 1.5] },
        ...(M.facultyPeriodHeaders || []).map((ph) => ({
          text: ph.headerText,
          bold: true,
          fontSize: isPortrait ? (ph.isDual ? 5.0 : 5.6) : (ph.isDual ? 6.2 : 6.8),
          alignment: 'center',
          color: txtHex(exec, '#1E1B4B'),
          fillColor: exec ? undefined : (ph.isDual ? '#EEF2FF' : '#E0E7FF'),
          margin: [0, 1.5, 0, 1.5],
        })),
        { text: 'Hrs /\nDay', bold: true, fontSize: isPortrait ? 5.8 : 7, alignment: 'center', color: txtHex(exec, '#1E1B4B'), fillColor: exec ? undefined : '#E0E7FF', margin: [0, 1.5, 0, 1.5] },
      ];
      const gridBody = [headRow];
      days.forEach((dayName, di) => {
        const daySegs = M.segments.filter((s) => s.di === di);
        const dayHrs = daySegs.reduce((acc, s) => acc + (s.p2 - s.p1 + 1), 0);
        const row = Array.from({ length: nP + 2 }, (_, i) => {
          if (i === 0) return { text: dayName, bold: true, fontSize: isPortrait ? 6.4 : 7.5, alignment: 'center', margin: [0, compactRows ? 3 : 5, 0, compactRows ? 3 : 5] };
          if (i === nP + 1) return { text: String(dayHrs), bold: dayHrs > 0, fontSize: isPortrait ? 6.4 : 7.5, alignment: 'center', color: txtHex(exec, dayHrs > 0 ? '#1F2937' : '#9CA3AF'), fillColor: exec ? undefined : '#F8FAFC', margin: [0, compactRows ? 3 : 5, 0, compactRows ? 3 : 5] };
          return { text: '' };
        });
        daySegs.forEach(({ slot: s, p1, p2 }) => {
          const subjLabel = String(s.name || s.code || '').trim().toUpperCase();
          const secLabel = String(s.section || '').trim();
          const thirdBase = isRm ? shortFacultyForGrid(s.faculty, s.facultyShort) : String(s.room || '').trim();
          const span = p2 - p1 + 1;
          let touchesDual = false;
          for (let pp = p1; pp <= p2; pp++) if (dualSetNos.has(pp)) touchesDual = true;
          const parts3 = [];
          if (thirdBase) parts3.push(thirdBase);
          if (s.timeRange && (span > 1 || touchesDual)) parts3.push(s.timeRange);
          const line3 = parts3.join(' · ');
          const runs = [{
            text: subjLabel,
            bold: true,
            font: FONT_CAMBRIA,
            fontSize: isPortrait ? (span > 1 ? 8.2 : (subjLabel.length > 8 ? 6.2 : 7.2)) : 10.5,
            color: '#000000',
          }];
          if (secLabel) {
            runs.push({
              text: `\n${secLabel}`,
              font: FONT_CAMBRIA,
              fontSize: isPortrait ? (span > 1 ? 6.4 : (secLabel.length > 22 ? 4.9 : 5.6)) : 8.2,
              color: txtHex(exec, '#1F2937'),
            });
          }
          if (s.combined) {
            runs.push({
              text: '\n[COMBINED]',
              bold: true,
              font: FONT_CAMBRIA,
              fontSize: isPortrait ? 4.6 : 6.0,
              color: txtHex(exec, '#5B21B6'),
            });
          }
          if (line3) {
            runs.push({
              text: `\n${line3}`,
              font: FONT_CAMBRIA,
              fontSize: isPortrait ? (span > 1 ? 5.8 : 5.0) : 7.2,
              color: txtHex(exec, '#334155'),
            });
          }
          const cell = {
            text: runs,
            alignment: 'center',
            fillColor: exec ? undefined : (s.combined ? '#EDE9FE' : (s.lab ? '#E8E8FB' : '#E6F4EA')),
            margin: [isPortrait ? 1 : 2, compactRows ? 2 : 3, isPortrait ? 1 : 2, compactRows ? 2 : 3],
          };
          if (p2 > p1) cell.colSpan = p2 - p1 + 1;
          row[p1] = cell;
          for (let p = p1 + 1; p <= p2; p++) row[p] = {};
        });
        gridBody.push(row);
      });
      content.push({
        table: { widths, body: gridBody, dontBreakRows: true },
        layout: thinLayout,
        margin: [0, 0, 0, 12],
      });

      // Allocation / Utilization Table + Summary Bar
      content.push({
        text: isRm ? 'SUBJECT & SECTION UTILIZATION DETAILS' : 'SUBJECT & CLASS ALLOCATION DETAILS',
        bold: true,
        fontSize: 8.5,
        color: txtHex(exec, '#1E1B4B'),
        margin: [0, 1, 0, 3],
      });
      const thLabels = isRm
        ? ['S.No', 'Course Code', 'Course Title', 'Type', 'Section', 'Faculty', 'Hrs/Wk']
        : ['S.No', 'Course Code', 'Course Title', 'Type', 'Class / Section', 'Room / Lab', 'Hrs/Wk'];
      const dh = thLabels.map((lbl) => ({
        text: lbl, bold: true, fontSize: 7.5, alignment: 'center', color: txtHex(exec, '#1E1B4B'), fillColor: exec ? undefined : '#E0E7FF',
      }));
      const dRows = allocs.length
        ? allocs.map((al, i) => [
            { text: String(i + 1), bold: true, fontSize: 7.5, alignment: 'center' },
            { text: al.code || '—', bold: true, fontSize: 7.5, alignment: 'center' },
            { text: al.title || al.name || '—', fontSize: 7.5, alignment: 'left' },
            { text: al.type, fontSize: 7.5, alignment: 'center' },
            { text: al.section, bold: true, fontSize: 7.2, alignment: 'center' },
            { text: isRm ? al.faculty : al.room, fontSize: 7.5, alignment: isRm ? 'left' : 'center' },
            { text: String(al.hours), bold: true, fontSize: 7.5, alignment: 'center' },
          ])
        : [[{ text: isRm ? 'No classes scheduled in this room.' : 'No teaching slots assigned.', colSpan: 7, italics: true, alignment: 'center', fontSize: 7.5, color: txtHex(exec, '#6B7280') }, {}, {}, {}, {}, {}, {}]];

      const thHrs = allocs.filter((a) => a.type === 'Theory').reduce((s, a) => s + Number(a.hours || 0), 0);
      const lbHrs = allocs.filter((a) => a.type === 'Lab').reduce((s, a) => s + Number(a.hours || 0), 0);
      const freeHrs = Math.max(0, maxSlots - totHrs);
      const sumRow = [
        { text: `${isRm ? 'Theory Used' : 'Theory Load'}: ${thHrs} hrs`, colSpan: 2, bold: true, fontSize: 7.5, alignment: 'center' }, {},
        { text: `${isRm ? 'Lab Used' : 'Lab Load'}: ${lbHrs} hrs`, colSpan: 2, bold: true, fontSize: 7.5, alignment: 'center' }, {},
        {
          text: isRm
            ? `Utilization: ${totHrs} / ${maxSlots} hrs (${utilPct}% · Free: ${freeHrs} hrs)`
            : `Total Load: ${totHrs} / ${maxSlots} hrs (${totHrs <= maxSlots ? 'Within Range' : 'Overloaded'})`,
          colSpan: 2,
          bold: true,
          fontSize: 7.5,
          alignment: 'center',
          fillColor: exec ? undefined : (isRm ? (utilPct > 85 ? '#FEF3C7' : '#DCFCE7') : (totHrs <= maxSlots ? '#DCFCE7' : '#FEE2E2')),
        }, {},
        { text: String(totHrs), bold: true, fontSize: 8, alignment: 'center', fillColor: exec ? undefined : '#E0E7FF' },
      ];
      content.push({
        table: {
          widths: isPortrait ? [20, 50, '*', 34, isRm ? 62 : 94, isRm ? 92 : 48, 34] : [22, 56, '*', 38, 110, isRm ? 115 : 64, 38],
          body: [dh, ...dRows, sumRow],
          dontBreakRows: true,
        },
        layout: thinLayout,
      });

      if (M.weeklySchedule && Array.isArray(M.weeklySchedule.rows) && M.weeklySchedule.rows.length) {
        const wsLabel = M.weeklySchedule.label ? `  ·  ${M.weeklySchedule.label}` : '';
        content.push({
          text: `WEEKLY SCHEDULE DETAILS${wsLabel}`,
          bold: true,
          fontSize: 8.5,
          color: txtHex(exec, '#1E1B4B'),
          margin: [0, 12, 0, 3],
        });
        const wsHead = ['Day', 'Date', 'Period', 'Time', 'Subject', 'Class / Section', 'Room', 'Status'].map((lbl) => ({
          text: lbl,
          bold: true,
          fontSize: 7.2,
          alignment: 'center',
          color: txtHex(exec, '#1E1B4B'),
          fillColor: exec ? undefined : '#E0E7FF',
        }));
        const wsBody = M.weeklySchedule.rows.map((r) => {
          const vals = Array.isArray(r) ? r : [];
          const st = String(vals[7] || '').trim();
          const stLow = st.toLowerCase();
          let stFill = exec ? undefined : undefined;
          let stColor = '#1F2937';
          if (!exec) {
            if (stLow.includes('holiday')) { stFill = '#FEF3C7'; stColor = '#92400E'; }
            else if (stLow.includes('leave') || stLow.includes('cancel')) { stFill = '#FEE2E2'; stColor = '#991B1B'; }
            else if (stLow.includes('sub')) { stFill = '#DBEAFE'; stColor = '#1E40AF'; }
            else if (stLow === 'free') { stFill = '#F8FAFC'; stColor = '#64748B'; }
            else if (stLow === 'scheduled') { stFill = '#DCFCE7'; stColor = '#166534'; }
          }
          return [
            { text: String(vals[0] || '—'), bold: true, fontSize: 7.0, alignment: 'center' },
            { text: String(vals[1] || '—'), fontSize: 6.8, alignment: 'center' },
            { text: String(vals[2] || '—'), bold: true, fontSize: 7.0, alignment: 'center' },
            { text: String(vals[3] || '—'), fontSize: 6.6, alignment: 'center' },
            { text: String(vals[4] || '—'), fontSize: 7.0, alignment: 'left' },
            { text: String(vals[5] || '—'), fontSize: 6.8, alignment: 'left' },
            { text: String(vals[6] || '—'), fontSize: 6.8, alignment: 'center' },
            { text: st || '—', bold: true, fontSize: 6.8, alignment: 'center', color: stColor, fillColor: stFill },
          ];
        });
        content.push({
          table: {
            widths: isPortrait ? [28, 48, 36, 52, '*', 116, 40, 50] : [36, 58, 44, 66, '*', 150, 52, 60],
            body: [wsHead, ...wsBody],
            dontBreakRows: true,
          },
          layout: thinLayout,
        });
      }

      if (exec) {
        const sigs = isRm
          ? [
              { label: 'Room / Lab In-Charge', name: M.roomInCharge || '' },
              { label: 'Timetable Coordinator / HOD', name: M.signatures[1]?.name || M.signatures[0]?.name || '' },
              { label: 'Principal', name: M.signatures[2]?.name || '' },
            ]
          : [
              { label: 'Faculty Signature', name: M.className || '' },
              { label: 'Timetable Coordinator / HOD', name: M.signatures[1]?.name || M.signatures[0]?.name || '' },
              { label: 'Principal', name: M.signatures[2]?.name || '' },
            ];
        content.push({
          columns: sigs.map((sg) => ({
            width: '*',
            stack: [
              { text: sg.label, bold: true, fontSize: 8.5, alignment: 'center', margin: [0, 38, 0, 2] },
              { text: sg.name || '', fontSize: 7.8, alignment: 'center' },
            ],
          })),
          unbreakable: true,
        });
      }
      return content;
    }

    // Class timetable PDF page
    content.push({
      table: {
        widths: ['20%', '26%', '40%', '14%'],
        body: [[
          { text: `Class: ${M.className || '—'}`, bold: true, fontSize: 8.5, alignment: 'center' },
          { text: `AY & SEM: ${exec ? M.semInfo.aySemExec : M.semInfo.aySemSharable}`, bold: true, fontSize: 8.5, alignment: 'center' },
          { text: `Class Advisor: ${M.advisor || '—'}`, bold: true, fontSize: 8.5, alignment: 'center' },
          { text: `Hall: ${M.homeRoom || '—'}`, bold: true, font: FONT_CAMBRIA, fontSize: 12, alignment: 'center' },
        ]],
      },
      layout: thinLayout,
      margin: [0, 0, 0, 5],
    });

    const dayW = isPortrait ? 36 : (exec ? 46 : 58);
    const widths = [dayW, ...periods.map(() => '*')];
    const headRow = [
      { text: 'DAY / TIME', bold: true, fontSize: isPortrait ? 6.5 : 7.5, alignment: 'center', margin: [0, 2.5, 0, 2.5] },
      ...periods.map((p) => ({ text: `${p.start} – ${p.end}`, bold: true, fontSize: isPortrait ? 6.2 : 7.5, alignment: 'center', margin: [0, 2.5, 0, 2.5] })),
    ];
    const gridBody = [headRow];
    days.forEach((dayName, di) => {
      const row = Array.from({ length: nP + 1 }, (_, i) => i === 0
        ? { text: dayName, bold: true, fontSize: 8, alignment: 'center', margin: [0, compactRows ? 3.5 : 7, 0, compactRows ? 3.5 : 7] }
        : { text: '' });
      M.segments.filter((s) => s.di === di).forEach(({ slot: s, p1, p2 }) => {
        const { line1Bold, line1Meta, line2 } = gridSlotLines(s, M);
        const cellText = [
          { text: line1Meta ? line1Bold : (line2 ? `${line1Bold}\n` : line1Bold), bold: true, font: FONT_CAMBRIA, fontSize: 13.5, color: '#000000' },
        ];
        if (line1Meta) {
          cellText.push({ text: line2 ? `${line1Meta}\n` : line1Meta, bold: false, font: FONT_CAMBRIA, fontSize: 12, color: '#000000' });
        }
        if (line2) {
          cellText.push({ text: line2, bold: false, font: FONT_CAMBRIA, fontSize: 12, color: '#000000' });
        }
        const cell = {
          text: cellText,
          alignment: 'center',
          fillColor: exec ? undefined : H(s.fillHex),
          margin: [1, compactRows ? 2 : 4, 1, compactRows ? 2 : 4],
        };
        if (p2 > p1) cell.colSpan = p2 - p1 + 1;
        row[p1] = cell;
        for (let p = p1 + 1; p <= p2; p++) row[p] = {};
      });
      gridBody.push(row);
    });

    content.push({
      table: { widths, body: gridBody, dontBreakRows: true },
      layout: thinLayout,
      margin: [0, 0, 0, 6],
    });

    if (M.subjects.length) {
      content.push({ text: 'SUBJECT & FACULTY DETAILS', fontSize: 9, margin: [0, 1, 0, 3] });
      const dh = ['S.No', 'Course Code', 'Course Title', 'Type', 'Credits', 'Faculty', 'Hours / Week'].map((lbl) => ({
        text: lbl, bold: true, fontSize: 7.8, alignment: 'center', color: txtHex(exec, '#1E1B4B'), fillColor: exec ? undefined : '#E0E7FF',
      }));
      const dRows = M.subjects.map((sub, i) => {
        const typeCell = sub._blendChild
          ? {}
          : Object.assign({ text: sub.displayType, fontSize: 7.5, alignment: 'center' }, sub._blendSpan > 1 ? { rowSpan: sub._blendSpan } : {});
        const credCell = sub._blendChild
          ? {}
          : Object.assign({ text: (sub.credits != null && sub.credits !== '') ? String(sub.credits) : '—', fontSize: 7.8, alignment: 'center' }, sub._blendSpan > 1 ? { rowSpan: sub._blendSpan } : {});
        return [
          { text: String(i + 1), bold: true, fontSize: 7.8, alignment: 'center', color: txtHex(exec, '#1F2937') },
          { text: sub.code || '—', bold: true, fontSize: 7.8, alignment: 'center', color: txtHex(exec, '#1F2937') },
          { text: sub.title || sub.name || '—', fontSize: 7.8, alignment: 'left', color: txtHex(exec, '#1F2937') },
          typeCell,
          credCell,
          { text: join(sub.faculty), fontSize: 7.4, alignment: 'left' },
          { text: String(sub.hours), fontSize: 7.8, alignment: 'center', color: txtHex(exec, '#1F2937') },
        ];
      });
      content.push({
        table: {
          widths: isPortrait ? [20, 48, '*', 38, 32, 94, 38] : [22, 56, '*', 44, 36, 118, 46],
          body: [dh, ...dRows],
          dontBreakRows: true,
        },
        layout: thinLayout,
      });
    }

    if (exec) {
      content.push({
        columns: M.signatures.map((sg) => ({
          width: '*',
          stack: [
            { text: sg.label, bold: true, fontSize: 9, alignment: 'center', margin: [0, 42, 0, 2] },
            { text: sg.name || '', fontSize: 8, alignment: 'center' },
          ],
        })),
        unbreakable: true,
      });
    } else {
      const semTag = M.semInfo.semRoman ? `Semester ${M.semInfo.semRoman}` : 'Semester';
      content.push({
        columns: [
          { text: `Total Subjects in ${semTag}: ${M.totalSubjects}`, italics: true, fontSize: 8 },
          { text: `Total Credits of ${semTag}: ${M.totalCredits}`, italics: true, fontSize: 8 },
          { text: `Total Slots Timetable: ${M.totalSlots}`, italics: true, fontSize: 8 },
        ],
        margin: [0, 6, 0, 0],
      });
    }
    return content;
  }

  function renderPdf(M) {
    const exec = M.copy === 'executive';
    const orientation = 'portrait';
    const PW = 595;
    const MX = 12, MT = 12, MB = 18, W = PW - 2 * MX;
    const content = renderPdfPageContent(M, W, true);

    return {
      pageSize: 'A4',
      pageOrientation: orientation,
      pageMargins: [MX, MT, MX, MB],
      info: {
        title: `${M.kindLabel} – ${M.title}`,
        author: 'Muster',
        subject: `${COPY_LABEL[M.copy] || 'Timetable'} · ${M.trackId}`,
        keywords: M.trackId,
      },
      defaultStyle: { font: FONT_CAMBRIA, fontSize: 8.5, color: '#000000' },
      content,
      footer: (currentPage, pageCount) => ({
        margin: [MX, 4, MX, 0],
        columns: [
          { text: `${COPY_LABEL[M.copy] || 'Sharable Copy'}   ·   Track ID ${M.trackId || '—'}`, italics: true, fontSize: 7.5, color: '#000000' },
          { text: `Page ${currentPage} of ${pageCount}   ·   Generated from Muster on ${M.stamp}` + (M.isPub ? '' : '   ·   DRAFT'), italics: true, fontSize: 7.5, color: txtHex(exec, '#6B7280'), alignment: 'right' },
        ],
      }),
    };
  }

  // ===========================================================================
  //  Public API
  // ===========================================================================
  const buildTimetableWorkbook = (lib, data, options) => renderXlsx(lib, buildModel(data, options || {}));
  const buildTimetablePdf      = (data, options) => renderPdf(buildModel(data, options || {}));

  function resolveAuthHeaders(customHeaders) {
    const hdrs = Object.assign({ 'Content-Type': 'application/json' }, customHeaders || {});
    if (!hdrs.Authorization && !hdrs.authorization) {
      let tok = '';
      if (typeof root.getToken === 'function') tok = root.getToken() || '';
      else if (typeof sessionStorage !== 'undefined') tok = sessionStorage.getItem('eams_token') || '';
      if (tok) hdrs.Authorization = 'Bearer ' + tok;
    }
    return hdrs;
  }

  // reserve the history track id (TR-EPTT-XXXX) from the server
  async function reserveTrackId(info, o) {
    o = o || {};
    if (o.trackId) return o.trackId;
    const f = o.fetch || (typeof fetch !== 'undefined' ? fetch : null);
    if (!f) throw new Error('fetch is not available – pass options.trackId or options.fetch');
    const res = await f(o.historyUrl || '/api/timetable/exports', {
      method: 'POST',
      credentials: 'same-origin',
      headers: resolveAuthHeaders(o.headers),
      body: JSON.stringify(info || {}),
    });
    if (!res.ok) {
      let msg = `Could not reserve an export Track ID (HTTP ${res.status})`;
      try {
        const errBody = await res.json();
        if (errBody && errBody.error) msg = errBody.error;
      } catch (_) {}
      throw new Error(msg);
    }
    const j = await res.json();
    const tid = j && (j.trackId || (j.data && j.data.trackId));
    if (!tid) throw new Error('Server did not return a trackId');
    return tid;
  }

  function ensurePdfCambriaFont(pm) {
    if (!pm) return false;
    const vfs = pm.vfs || (pm.pdfMake && pm.pdfMake.vfs) || (root.pdfMake && root.pdfMake.vfs);
    const cambriaVfs = root.MusterCambriaVfs || null;
    if (cambriaVfs && vfs) {
      Object.keys(cambriaVfs).forEach((k) => {
        if (!vfs[k]) vfs[k] = cambriaVfs[k];
      });
    }
    const hasCambriaVfs = !!(vfs && vfs['Cambria-Regular.ttf'] && vfs['Cambria-Bold.ttf']);
    if (hasCambriaVfs) {
      pm.fonts = Object.assign({}, pm.fonts || {
        Roboto: {
          normal: 'Roboto-Regular.ttf',
          bold: 'Roboto-Medium.ttf',
          italics: 'Roboto-Italic.ttf',
          bolditalics: 'Roboto-MediumItalic.ttf',
        },
      }, {
        Cambria: {
          normal: 'Cambria-Regular.ttf',
          bold: 'Cambria-Bold.ttf',
          italics: 'Cambria-Italic.ttf',
          bolditalics: 'Cambria-BoldItalic.ttf',
        },
      });
      return true;
    }
    return false;
  }

  function replacePdfFontRecursive(node, fromFont, toFont) {
    if (!node || typeof node !== 'object') return;
    if (Array.isArray(node)) {
      node.forEach((n) => replacePdfFontRecursive(n, fromFont, toFont));
      return;
    }
    if (node.font === fromFont) node.font = toFont;
    Object.keys(node).forEach((k) => {
      if (k !== 'image' && typeof node[k] === 'object' && node[k] !== null) {
        replacePdfFontRecursive(node[k], fromFont, toFont);
      }
    });
  }

  async function pdfBlobFromDoc(pm, docDef) {
    if (!ensurePdfCambriaFont(pm) && docDef) {
      replacePdfFontRecursive(docDef, FONT_CAMBRIA, 'Roboto');
    }
    const docObj = pm.createPdf(docDef);
    return new Promise((resolve, reject) => {
      let settled = false;
      const done = (blob) => {
        if (!settled) {
          settled = true;
          resolve(blob);
        }
      };
      try {
        const maybePromise = docObj.getBlob(done);
        if (maybePromise && typeof maybePromise.then === 'function') {
          maybePromise.then(done, reject);
        }
      } catch (err) {
        reject(err);
      }
    });
  }

  // browser: reserve id -> build -> download. Resolves to { trackId, fileName }.
  async function exportTimetable(o) {
    o = o || {};
    const copy = o.copy === 'executive' ? 'executive' : (o.copy === 'both' ? 'both' : 'sharable');
    const format = o.format === 'pdf' ? 'pdf' : 'xlsx';
    const data = o.data || {};
    const useAuthPipeline = !o.skipAuthPipeline && !!(root.MusterExport && typeof root.MusterExport.trigger === 'function');
    if (useAuthPipeline) {
      const resolvedDeptId = String(o.deptId || data.deptId || '').trim();
      const ttFilters = { classId: data.classId || '', section: data.section || '', status: /pub/i.test(data.status || '') ? 'published' : 'draft', draftRef: data.ref || '', effectiveDate: data.effectiveDate || '' };
      if (resolvedDeptId) ttFilters.deptId = resolvedDeptId;
      return root.MusterExport.trigger({
        button: o.button,
        initialPhase: 'preparing',
        reportType: 'timetable-' + (data.kind || 'class'),
        format,
        sourcePortal: window.location.pathname.indexOf('/export') === 0 ? 'export' : 'timetable',
        sourcePage: window.location.pathname,
        copy: copy === 'both' ? 'executive' : copy,
        kind: data.kind || 'class',
        title: data.title || data.section || '',
        filters: ttFilters,
        payloadSnapshot: {
          clientRender: 'timetable',
          copy,
          format,
          filename: o.filename || '',
          showCombined: o.showCombined !== false,
          data,
          settings: o.settings || {},
          recordCount: (data.slots || []).length
        }
      });
    }
    const branding = await prepareBranding(o.branding || brandingFromSettings(o.settings), false);
    const trackId = o.trackId || await reserveTrackId({
      kind: data.kind || 'class',
      classId: data.classId || '',
      section: data.section || '',
      title: data.title || data.section || '',
      copy: copy === 'both' ? 'executive' : copy,
      format,
      status: /pub/i.test(data.status || '') ? 'published' : 'draft',
      draftRef: data.ref || '',
      effectiveDate: data.effectiveDate || '',
      slotCount: (data.slots || []).length,
    }, o);

    const copyTag = copy === 'executive' ? 'Executive' : (copy === 'both' ? 'Complete' : 'Sharable');
    const base = o.filename || `Timetable_${slug(data.title || data.section)}_${copyTag}_${trackId}`;
    const opt = Object.assign({}, o, { copy, trackId, branding });
    let blob, mimeType, fileName;
    if (format === 'pdf') {
      const pm = o.pdfMake || (root.MusterLibs ? await root.MusterLibs.pdf() : root.pdfMake) || null;
      if (!pm) throw new Error('pdfmake is not loaded – add the pdfmake + vfs_fonts script tags.');
      blob = await pdfBlobFromDoc(pm, buildTimetablePdf(data, opt));
      mimeType = 'application/pdf';
      fileName = base + '.pdf';
    } else {
      const lib = o.ExcelJS || (root.MusterLibs ? await root.MusterLibs.excel() : root.ExcelJS) || null;
      if (!lib) throw new Error('ExcelJS is not loaded – add the exceljs script tag.');
      const buf = await buildTimetableWorkbook(lib, data, opt).xlsx.writeBuffer();
      mimeType = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
      blob = new Blob([buf], { type: mimeType });
      fileName = base + '.xlsx';
    }
    if (!o.renderOnly) {
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = fileName;
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 3000);
    }
    return { trackId, fileName, blob, mimeType };
  }

  // ===========================================================================
  //  BULK WORKBOOK BUILDERS
  //  1) buildBatchTimetableWorkbook   — Each class/section on its own sheet tab
  //  2) buildAllFacultyMatrixWorkbook — All department faculty stacked in 1 tab
  //  3) buildAllRoomsMatrixWorkbook   — All rooms stacked in 1 tab
  // ===========================================================================
  function buildBatchTimetableWorkbook(lib, items, opt) {
    opt = opt || {};
    const mode = opt.copy === 'executive' ? 'executive' : 'sharable';
    const wb = new lib.Workbook();
    wb.creator = 'Muster';
    wb.created = new Date();
    wb.title = opt.title || 'Batch Timetable Workbook';
    wb.subject = `${COPY_LABEL[mode]} · ${opt.trackId || ''}`;
    wb.keywords = opt.trackId || '';
    const usedNames = new Set();
    const list = Array.isArray(items) ? items : [];
    list.forEach((data, idx) => {
      const M = buildModel(Object.assign({}, data, { kind: 'class' }), Object.assign({}, opt, { copy: mode }));
      const tabName = sanitizeSheetName(data.section || data.title || `Class_${idx + 1}`, usedNames);
      renderWorksheet(wb, M, mode, tabName);
    });
    return wb;
  }

  function appendStackedMatrixBlock(ws, M, startRow, seqNo, exec, isRoom) {
    const { nP, days, DAY_COL, colOf } = M;
    const HRS_COL = colOf(nP) + 1;
    const LAST_COL = HRS_COL;
    const dualSetNos = new Set((M.facultyPeriodHeaders || []).filter((h) => h.isDual).map((h) => h.no));
    const mergeRow = (row, c1, c2) => {
      if (c2 > c1) ws.mergeCells(row, c1, row, c2);
      return ws.getCell(row, c1);
    };
    const boxBorders = (row, c1, c2) => {
      for (let c = c1; c <= c2; c++) {
        ws.getCell(row, c).border = {
          top: side('thin', '000000'),
          bottom: side('thin', '000000'),
          left: c === c1 ? side('thin', '000000') : undefined,
          right: c === c2 ? side('thin', '000000') : undefined,
        };
      }
      if (c2 > c1) ws.getCell(row, c1).border = THIN_BLACK;
    };

    let r = startRow;

    // 1) Entity Banner Row (Faculty or Room header bar)
    ws.getRow(r).height = 28;
    const titleLabel = isRoom
      ? `#${seqNo}  ·  Room: ${M.className || '—'}${M.roomType ? ' (' + M.roomType + ')' : ''}`
      : `#${seqNo}  ·  Faculty: ${M.className || '—'}${M.facultyDeptCode ? ' (' + M.facultyDeptCode + ')' : ''}`;
    const cEnt = mergeRow(r, 2, 5);
    cEnt.value = titleLabel;
    cEnt.font = { name: FONT_TNR, size: 12.5, bold: true, color: txtArgb(exec, exec ? '000000' : '1E1B4B') };
    cEnt.alignment = { horizontal: 'left', vertical: 'middle', wrapText: true };
    if (!exec) cEnt.fill = fill('DBEAFE');
    boxBorders(r, 2, 5);

    const cMid = mergeRow(r, 6, LAST_COL - 2);
    cMid.value = isRoom
      ? `Block: ${M.roomBuilding || '—'}  ·  Capacity: ${M.roomCapacity || '—'}  ·  AY & SEM: ${exec ? M.semInfo.aySemExec : M.semInfo.aySemSharable}`
      : `Designation: ${M.facultyDesignation || 'Faculty'}  ·  AY & SEM: ${exec ? M.semInfo.aySemExec : M.semInfo.aySemSharable}`;
    cMid.font = { name: FONT_CAMBRIA, size: 11, bold: true, color: txtArgb(exec, '1F2937') };
    cMid.alignment = { horizontal: 'center', vertical: 'middle', wrapText: true };
    if (!exec) cMid.fill = fill('EFF6FF');
    boxBorders(r, 6, LAST_COL - 2);

    const cMetaLoad = mergeRow(r, LAST_COL - 1, LAST_COL);
    cMetaLoad.font = { name: FONT_CAMBRIA, size: 11.5, bold: true, color: txtArgb(exec, '1E1B4B') };
    cMetaLoad.alignment = { horizontal: 'center', vertical: 'middle', wrapText: true };
    if (!exec) cMetaLoad.fill = fill('DBEAFE');
    boxBorders(r, LAST_COL - 1, LAST_COL);
    r++;

    // 2) Matrix Header (DAY / PERIOD | P1..P9 | Hrs / Day)
    ws.getRow(r).height = 44;
    const dayHead = ws.getCell(r, DAY_COL);
    dayHead.value = 'DAY /\nPERIOD';
    dayHead.font = { name: FONT_TNR, size: 11, bold: true, color: txtArgb(exec, '1E1B4B') };
    dayHead.alignment = { horizontal: 'center', vertical: 'middle', wrapText: true };
    if (!exec) dayHead.fill = fill('E0E7FF');
    dayHead.border = THIN_BLACK;

    (M.facultyPeriodHeaders || []).forEach((ph) => {
      const pc = ws.getCell(r, colOf(ph.no));
      pc.value = ph.headerText;
      pc.font = { name: FONT_CAMBRIA, size: ph.isDual ? 9.5 : 10.5, bold: true, color: txtArgb(exec, '1E1B4B') };
      pc.alignment = { horizontal: 'center', vertical: 'middle', wrapText: true };
      if (!exec) pc.fill = ph.isDual ? fill('EEF2FF') : fill('E0E7FF');
      pc.border = THIN_BLACK;
    });

    const hrsHead = ws.getCell(r, HRS_COL);
    hrsHead.value = 'Hrs /\nDay';
    hrsHead.font = { name: FONT_TNR, size: 11, bold: true, color: txtArgb(exec, '1E1B4B') };
    hrsHead.alignment = { horizontal: 'center', vertical: 'middle', wrapText: true };
    if (!exec) hrsHead.fill = fill('E0E7FF');
    hrsHead.border = THIN_BLACK;
    r++;

    // 3) Day Rows
    const firstDayRow = r;
    const dayHours = days.map(() => 0);
    M.segments.forEach(({ di, p1, p2 }) => {
      if (di >= 0 && di < dayHours.length) dayHours[di] += (p2 - p1 + 1);
    });

    days.forEach((dayName, di) => {
      const row = firstDayRow + di;
      ws.getRow(row).height = 48;
      const dc = ws.getCell(row, DAY_COL);
      dc.value = dayName;
      dc.font = { name: FONT_TNR, size: 11.5, bold: true, color: argb('000000') };
      dc.alignment = { horizontal: 'center', vertical: 'middle' };
      dc.border = THIN_BLACK;

      for (let p = 1; p <= nP; p++) {
        const cell = ws.getCell(row, colOf(p));
        cell.font = { name: FONT_CAMBRIA, size: 10.5, color: argb('000000') };
        cell.alignment = { horizontal: 'center', vertical: 'middle', wrapText: true };
        cell.border = THIN_BLACK;
      }

      const hc = ws.getCell(row, HRS_COL);
      hc.value = dayHours[di];
      hc.font = { name: FONT_CALIBRI, size: 11.5, bold: dayHours[di] > 0, color: txtArgb(exec, dayHours[di] > 0 ? '1F2937' : '9CA3AF') };
      hc.alignment = { horizontal: 'center', vertical: 'middle' };
      if (!exec) hc.fill = fill('F8FAFC');
      hc.border = THIN_BLACK;
    });

    M.segments.forEach(({ slot: s, di, p1, p2, c1, c2 }) => {
      const row = firstDayRow + di;
      if (c2 > c1) ws.mergeCells(row, c1, row, c2);
      const cell = ws.getCell(row, c1);
      const subjLabel = String(s.name || s.code || '').trim().toUpperCase();
      const secLabel = String(s.section || '').trim();
      const thirdBase = isRoom ? shortFacultyForGrid(s.faculty, s.facultyShort) : String(s.room || '').trim();
      const span = p2 - p1 + 1;
      const touchesDual = (() => {
        for (let pp = p1; pp <= p2; pp++) if (dualSetNos.has(pp)) return true;
        return false;
      })();
      const detailParts = [];
      if (thirdBase) detailParts.push(thirdBase);
      if (s.timeRange && (span > 1 || touchesDual)) detailParts.push(s.timeRange);
      const line3 = detailParts.join(' · ');

      const runs = [
        { font: { name: FONT_CAMBRIA, size: 13.5, bold: true, color: argb('000000') }, text: subjLabel },
      ];
      if (secLabel) runs.push({ font: { name: FONT_CAMBRIA, size: 12, bold: false, color: txtArgb(exec, '1F2937') }, text: `\n${secLabel}` });
      if (line3) runs.push({ font: { name: FONT_CAMBRIA, size: 12, bold: false, color: txtArgb(exec, '334155') }, text: `\n${line3}` });
      cell.value = { richText: runs };
      cell.alignment = { horizontal: 'center', vertical: 'middle', wrapText: true };
      if (!exec) cell.fill = fill(s.combined ? 'EDE9FE' : (s.lab ? 'E8E8FB' : 'E6F4EA'));
      cell.border = THIN_BLACK;
    });

    r = firstDayRow + days.length;
    // 2 empty rows between Faculty/Room Matrix and listed courses & classes below it
    ws.getRow(r).height = 16; r++;
    ws.getRow(r).height = 16; r++;

    // 4) Allocation / Utilization Details Table
    const allocs = isRoom ? (M.roomAllocations || []) : (M.facultyAllocations || []);
    const tCols = isRoom
      ? [
          { label: 'S.No',         c1: 2,  c2: 2 },
          { label: 'Course Code',  c1: 3,  c2: 3 },
          { label: 'Course Title', c1: 4,  c2: 7 },
          { label: 'Type',         c1: 8,  c2: 8 },
          { label: 'Section',      c1: 9,  c2: 9 },
          { label: 'Faculty',      c1: 10, c2: 11 },
          { label: 'Hours / Week', c1: HRS_COL, c2: HRS_COL },
        ]
      : [
          { label: 'S.No',            c1: 2,  c2: 2 },
          { label: 'Course Code',     c1: 3,  c2: 3 },
          { label: 'Course Title',    c1: 4,  c2: 7 },
          { label: 'Type',            c1: 8,  c2: 8 },
          { label: 'Section Handled', c1: 9,  c2: 10 },
          { label: 'Room / Lab',      c1: 11, c2: 11 },
          { label: 'Hours / Week',    c1: HRS_COL, c2: HRS_COL },
        ];

    ws.getRow(r).height = 24;
    tCols.forEach((tc) => {
      const cell = mergeRow(r, tc.c1, tc.c2);
      cell.value = tc.label;
      cell.font = { name: FONT_CALIBRI, size: 11.5, bold: true, color: txtArgb(exec, '1E1B4B') };
      cell.alignment = { horizontal: 'center', vertical: 'middle', wrapText: true };
      if (!exec) cell.fill = fill('E0E7FF');
      boxBorders(r, tc.c1, tc.c2);
    });
    r++;

    const firstAllocRow = r;
    const totalHoursComputed = allocs.reduce((acc, a) => acc + Number(a.hours || 0), 0);
    const theoryHoursComputed = allocs.filter((a) => a.type === 'Theory').reduce((acc, a) => acc + Number(a.hours || 0), 0);
    const labHoursComputed = allocs.filter((a) => a.type === 'Lab').reduce((acc, a) => acc + Number(a.hours || 0), 0);

    if (allocs.length) {
      allocs.forEach((al, idx) => {
        const row = firstAllocRow + idx;
        ws.getRow(row).height = 22;
        const cSno = ws.getCell(row, 2);
        cSno.value = idx + 1;
        cSno.font = { name: FONT_CALIBRI, size: 11, bold: true, color: txtArgb(exec, '1F2937') };
        cSno.alignment = { horizontal: 'center', vertical: 'middle' };
        cSno.border = THIN_BLACK;

        const cCode = ws.getCell(row, 3);
        cCode.value = al.code || '—';
        cCode.font = { name: FONT_CALIBRI, size: 11, bold: true, color: txtArgb(exec, '1F2937') };
        cCode.alignment = { horizontal: 'center', vertical: 'middle' };
        cCode.border = THIN_BLACK;

        const cTitle = mergeRow(row, 4, 7);
        cTitle.value = al.title || al.name || '—';
        cTitle.font = { name: FONT_CALIBRI, size: 11, color: txtArgb(exec, '1F2937') };
        cTitle.alignment = { horizontal: 'left', vertical: 'middle', wrapText: true };
        boxBorders(row, 4, 7);

        const cType = ws.getCell(row, 8);
        cType.value = al.type;
        cType.font = { name: FONT_CALIBRI, size: 11, color: txtArgb(exec, '1F2937') };
        cType.alignment = { horizontal: 'center', vertical: 'middle' };
        cType.border = THIN_BLACK;

        if (isRoom) {
          const cSec = ws.getCell(row, 9);
          cSec.value = al.section;
          cSec.font = { name: FONT_CALIBRI, size: 11, bold: true, color: txtArgb(exec, '1F2937') };
          cSec.alignment = { horizontal: 'center', vertical: 'middle' };
          cSec.border = THIN_BLACK;

          const cFac = mergeRow(row, 10, 11);
          cFac.value = al.faculty;
          cFac.font = { name: FONT_CALIBRI, size: 11, color: txtArgb(exec, '1F2937') };
          cFac.alignment = { horizontal: 'left', vertical: 'middle', wrapText: true };
          boxBorders(row, 10, 11);
        } else {
          const cSec = mergeRow(row, 9, 10);
          cSec.value = al.section;
          cSec.font = { name: FONT_CALIBRI, size: 11, bold: true, color: txtArgb(exec, '1F2937') };
          cSec.alignment = { horizontal: 'center', vertical: 'middle' };
          boxBorders(row, 9, 10);

          const cRm = ws.getCell(row, 11);
          cRm.value = al.room;
          cRm.font = { name: FONT_CALIBRI, size: 11, color: txtArgb(exec, '1F2937') };
          cRm.alignment = { horizontal: 'center', vertical: 'middle' };
          cRm.border = THIN_BLACK;
        }

        const cHr = ws.getCell(row, HRS_COL);
        cHr.value = al.hours;
        cHr.font = { name: FONT_CALIBRI, size: 11.5, bold: true, color: txtArgb(exec, '1F2937') };
        cHr.alignment = { horizontal: 'center', vertical: 'middle' };
        cHr.border = THIN_BLACK;
      });
      r = firstAllocRow + allocs.length;
    } else {
      ws.getRow(r).height = 22;
      const emptyCell = mergeRow(r, DAY_COL, LAST_COL);
      emptyCell.value = isRoom ? 'No classes scheduled in this room.' : 'No teaching slots assigned.';
      emptyCell.font = { name: FONT_CALIBRI, size: 11, italic: true, color: txtArgb(exec, '6B7280') };
      emptyCell.alignment = { horizontal: 'center', vertical: 'middle' };
      boxBorders(r, DAY_COL, LAST_COL);
      r++;
    }

    // 5) Live Formula Workload / Utilization Summary Bar
    const totRow = r;
    const hrsColLet = ws.getColumn(HRS_COL).letter;
    ws.getRow(totRow).height = 25;

    const cThSum = mergeRow(totRow, 2, 4);
    cThSum.value = allocs.length
      ? { formula: `"${isRoom ? 'Theory Used' : 'Theory Load'}: "&SUMIF(H${firstAllocRow}:H${totRow - 1},"Theory",${hrsColLet}${firstAllocRow}:${hrsColLet}${totRow - 1})&" hrs"`, result: `${isRoom ? 'Theory Used' : 'Theory Load'}: ${theoryHoursComputed} hrs` }
      : `${isRoom ? 'Theory Used' : 'Theory Load'}: 0 hrs`;
    cThSum.font = { name: FONT_CALIBRI, size: 11, bold: true, color: txtArgb(exec, '1F2937') };
    cThSum.alignment = { horizontal: 'center', vertical: 'middle' };
    boxBorders(totRow, 2, 4);

    const cLabSum = mergeRow(totRow, 5, 7);
    cLabSum.value = allocs.length
      ? { formula: `"${isRoom ? 'Lab Used' : 'Lab Load'}: "&SUMIF(H${firstAllocRow}:H${totRow - 1},"Lab",${hrsColLet}${firstAllocRow}:${hrsColLet}${totRow - 1})&" hrs"`, result: `${isRoom ? 'Lab Used' : 'Lab Load'}: ${labHoursComputed} hrs` }
      : `${isRoom ? 'Lab Used' : 'Lab Load'}: 0 hrs`;
    cLabSum.font = { name: FONT_CALIBRI, size: 11, bold: true, color: txtArgb(exec, '1F2937') };
    cLabSum.alignment = { horizontal: 'center', vertical: 'middle' };
    boxBorders(totRow, 5, 7);

    const cStat = mergeRow(totRow, 8, HRS_COL - 1);
    if (isRoom) {
      const maxSlots = M.roomMaxSlots || Math.max(1, days.length * nP);
      const utilPct = Math.round((totalHoursComputed / maxSlots) * 100);
      const freeHrs = Math.max(0, maxSlots - totalHoursComputed);
      cStat.value = {
        formula: `"Room Utilization: "&${hrsColLet}${totRow}&" / ${maxSlots} hrs ("&ROUND(${hrsColLet}${totRow}/${maxSlots}*100,0)&"% · Free: "&(${maxSlots}-${hrsColLet}${totRow})&" hrs)"`,
        result: `Room Utilization: ${totalHoursComputed} / ${maxSlots} hrs (${utilPct}% · Free: ${freeHrs} hrs)`,
      };
      const highLoad = utilPct > 85;
      cStat.font = { name: FONT_CALIBRI, size: 11, bold: true, color: txtArgb(exec, highLoad ? '92400E' : '166534') };
      if (!exec) cStat.fill = fill(highLoad ? 'FEF3C7' : 'DCFCE7');
      cMetaLoad.value = {
        formula: `"Used: "&${hrsColLet}${totRow}&" / ${maxSlots} hrs ("&ROUND(${hrsColLet}${totRow}/${maxSlots}*100,0)&"%)"`,
        result: `Used: ${totalHoursComputed} / ${maxSlots} hrs (${utilPct}%)`,
      };
    } else {
      const maxH = M.facultyMaxHours || 24;
      const rangeTag = totalHoursComputed <= maxH ? 'Within Range' : 'Overloaded';
      cStat.value = {
        formula: `"Total Load: "&${hrsColLet}${totRow}&" / ${maxH} hrs ("&IF(${hrsColLet}${totRow}<=${maxH},"Within Range","Overloaded")&")"`,
        result: `Total Load: ${totalHoursComputed} / ${maxH} hrs (${rangeTag})`,
      };
      cStat.font = { name: FONT_CALIBRI, size: 11, bold: true, color: txtArgb(exec, totalHoursComputed <= maxH ? '166534' : '991B1B') };
      if (!exec) cStat.fill = fill(totalHoursComputed <= maxH ? 'DCFCE7' : 'FEE2E2');
      cMetaLoad.value = {
        formula: `"Load: "&${hrsColLet}${totRow}&" / ${maxH} hrs"`,
        result: `Load: ${totalHoursComputed} / ${maxH} hrs`,
      };
    }
    cStat.alignment = { horizontal: 'center', vertical: 'middle' };
    boxBorders(totRow, 8, HRS_COL - 1);

    const cTotHr = ws.getCell(totRow, HRS_COL);
    cTotHr.value = allocs.length
      ? { formula: `SUM(${hrsColLet}${firstAllocRow}:${hrsColLet}${totRow - 1})`, result: totalHoursComputed }
      : 0;
    cTotHr.font = { name: FONT_CALIBRI, size: 11.5, bold: true, color: txtArgb(exec, '1E1B4B') };
    cTotHr.alignment = { horizontal: 'center', vertical: 'middle' };
    if (!exec) cTotHr.fill = fill('E0E7FF');
    cTotHr.border = THIN_BLACK;
    r++;

    return { nextRow: r, totalHours: totalHoursComputed };
  }

  function buildStackedSingleSheetWorkbook(lib, items, opt, isRoom) {
    opt = opt || {};
    const mode = opt.copy === 'executive' ? 'executive' : 'sharable';
    const wb = new lib.Workbook();
    wb.creator = 'Muster';
    wb.created = new Date();
    wb.title = opt.title || (isRoom ? 'All Rooms Utilization Matrices' : 'All Faculty Workload Matrices');
    wb.subject = `${COPY_LABEL[mode]} · ${opt.trackId || ''}`;
    wb.keywords = opt.trackId || '';

    const tabName = sanitizeSheetName(opt.sheetName || (isRoom ? 'All_Rooms_Load' : 'All_Faculty_Workload'));
    const headerTitle = opt.headerTitle || (isRoom
      ? 'CONSOLIDATED ROOM UTILIZATION & WEEKLY MATRICES'
      : `${opt.department ? String(opt.department).toUpperCase() + ' — ' : ''}ALL FACULTY WORKLOAD & WEEKLY MATRICES`);
    appendStackedSheetToWorkbook(wb, items, Object.assign({}, opt, { copy: mode }), isRoom, tabName, headerTitle);
    return wb;
  }

  function buildAllFacultyMatrixWorkbook(lib, items, opt) {
    return buildStackedSingleSheetWorkbook(lib, items, opt, false);
  }

  function buildAllRoomsMatrixWorkbook(lib, items, opt) {
    return buildStackedSingleSheetWorkbook(lib, items, opt, true);
  }

  // Append a stacked single-sheet tab onto an EXISTING workbook (reused by Block-grouped Rooms & Department Matrix)
  function appendStackedSheetToWorkbook(wb, items, opt, isRoom, tabNameRaw, headerTitle) {
    opt = opt || {};
    const mode = opt.copy === 'executive' ? 'executive' : 'sharable';
    const exec = mode === 'executive';
    const list = Array.isArray(items) ? items : [];
    const models = list.map((data) => buildModel(Object.assign({}, data, { kind: isRoom ? 'room' : 'faculty' }), Object.assign({}, opt, { copy: mode })));
    const refM = models[0] || buildModel({ kind: isRoom ? 'room' : 'faculty', title: isRoom ? 'Rooms' : 'Faculty' }, Object.assign({}, opt, { copy: mode }));
    const { nP, DAY_COL, colOf } = refM;
    const HRS_COL = colOf(nP) + 1;
    const LAST_COL = HRS_COL;
    const dualSetNos = new Set((refM.facultyPeriodHeaders || []).filter((h) => h.isDual).map((h) => h.no));

    const ws = wb.addWorksheet(tabNameRaw, {
      views: [{ showGridLines: true }],
      pageSetup: {
        paperSize: 9,
        orientation: 'landscape',
        fitToPage: true,
        fitToWidth: 1,
        fitToHeight: 0,
        horizontalCentered: true,
        margins: { left: 0.3, right: 0.3, top: 0.35, bottom: 0.35, header: 0.0, footer: 0.0 },
      },
    });

    ws.getColumn(1).width = 2.5;
    ws.getColumn(DAY_COL).width = 15.0;
    for (let p = 1; p <= nP; p++) ws.getColumn(colOf(p)).width = dualSetNos.has(p) ? 17.0 : 15.5;
    ws.getColumn(HRS_COL).width = 15.0;
    ws.getColumn(HRS_COL + 1).width = 2.5;

    const mergeRow = (row, c1, c2) => {
      if (c2 > c1) ws.mergeCells(row, c1, row, c2);
      return ws.getCell(row, c1);
    };
    const boxBorders = (row, c1, c2) => {
      for (let c = c1; c <= c2; c++) {
        ws.getCell(row, c).border = {
          top: side('thin', '000000'),
          bottom: side('thin', '000000'),
          left: c === c1 ? side('thin', '000000') : undefined,
          right: c === c2 ? side('thin', '000000') : undefined,
        };
      }
      if (c2 > c1) ws.getCell(row, c1).border = THIN_BLACK;
    };

    const b = refM.branding || {};
    let r = 1;
    ws.getRow(r).height = 46;
    const centerCol0 = Math.floor((DAY_COL + LAST_COL) / 2) - 1;
    addAnchoredImage(wb, ws, b.musterLogo, { nativeCol: Math.max(2, centerCol0 - 1), nativeColOff: 520000, nativeRow: 0, nativeRowOff: 57150, width: 196, height: 44 });
    addAnchoredImage(wb, ws, b.weftLogo, { nativeCol: Math.min(LAST_COL - 2, centerCol0 + 1), nativeColOff: 380000, nativeRow: 0, nativeRowOff: 47625, width: 90, height: 38 });
    r++;

    if (exec) {
      const bannerStartRow = r;
      for (let i = 0; i < 6; i++) { ws.getRow(r).height = 18; r++; }
      if (b.collegeHeaderLogo && b.collegeHeaderLogo.dataUrl) {
        addAnchoredImage(wb, ws, b.collegeHeaderLogo, { nativeCol: 1, nativeColOff: 95250, nativeRow: bannerStartRow - 1, nativeRowOff: 38100, width: 1180, height: 136 });
      } else if (b.collegeName) {
        ws.mergeCells(bannerStartRow, DAY_COL, bannerStartRow + 5, LAST_COL);
        const fb = ws.getCell(bannerStartRow, DAY_COL);
        fb.value = b.collegeName.toUpperCase();
        fb.font = { name: FONT_TNR, size: 16, bold: true, color: argb('000000') };
        fb.alignment = { horizontal: 'center', vertical: 'middle', wrapText: true };
        fb.border = THIN_BLACK;
      }
    }

    ws.getRow(r).height = 24;
    const headTitle = mergeRow(r, DAY_COL, LAST_COL);
    headTitle.value = String(headerTitle || (isRoom ? 'ROOM UTILIZATION & WEEKLY MATRICES' : 'ALL FACULTY WORKLOAD & WEEKLY MATRICES')).toUpperCase();
    headTitle.font = { name: FONT_TNR, size: 14, bold: true, color: txtArgb(exec, '1E1B4B') };
    headTitle.alignment = { horizontal: 'center', vertical: 'middle' };
    r++;

    ws.getRow(r).height = 24;
    const h1 = mergeRow(r, 2, 4);
    h1.value = `TrackId: ${refM.trackId || '—'}`;
    h1.font = { name: FONT_TNR, size: 11.5, bold: true, color: argb('000000') };
    h1.alignment = { horizontal: 'center', vertical: 'middle' };
    boxBorders(r, 2, 4);

    const h2 = mergeRow(r, 5, 8);
    h2.value = `${isRoom ? 'Total Rooms' : 'Total Faculty'}: ${models.length}  ·  Effective From: ${refM.effectiveFrom || '—'}`;
    h2.font = { name: FONT_TNR, size: 11.5, bold: true, color: argb('000000') };
    h2.alignment = { horizontal: 'center', vertical: 'middle' };
    boxBorders(r, 5, 8);

    const h3 = mergeRow(r, 9, LAST_COL);
    h3.value = `Exported At: ${refM.stamp}`;
    h3.font = { name: FONT_CAMBRIA, size: 11.5, bold: true, color: argb('000000') };
    h3.alignment = { horizontal: 'center', vertical: 'middle' };
    boxBorders(r, 9, LAST_COL);
    r++;

    ws.getRow(r).height = 12;
    r++;

    models.forEach((M, idx) => {
      const res = appendStackedMatrixBlock(ws, M, r, idx + 1, exec, isRoom);
      r = res.nextRow;
      if (idx < models.length - 1) {
        // 4 empty rows (within 3-5 requirement) between consecutive stacked matrices
        for (let gap = 0; gap < 4; gap++) {
          ws.getRow(r).height = 16;
          if (gap === 3 && typeof ws.getRow(r).addPageBreak === 'function') ws.getRow(r).addPageBreak();
          r++;
        }
      }
    });

    if (exec) {
      // 3 empty rows (including 2 extra empty rows) above Signing Executives
      for (let sgGap = 0; sgGap < 3; sgGap++) { ws.getRow(r).height = 20; r++; }
      ws.getRow(r).height = 20;
      const stackedSigs = [
        { label: isRoom ? 'Room / Lab Coordinator' : 'Timetable Coordinator', name: refM.signatures[0]?.name || '', c1: 2, c2: 4 },
        { label: 'Head of Department', name: refM.signatures[1]?.name || '', c1: 5, c2: 8 },
        { label: 'Principal', name: refM.signatures[2]?.name || '', c1: 9, c2: LAST_COL },
      ];
      stackedSigs.forEach((sg) => {
        const c = mergeRow(r, sg.c1, sg.c2);
        c.value = sg.label;
        c.font = { name: FONT_CALIBRI, size: 12, bold: true, color: argb('000000') };
        c.alignment = { horizontal: 'center', vertical: 'middle' };
      });
      r++;
      ws.getRow(r).height = 18;
      stackedSigs.forEach((sg) => {
        const c = mergeRow(r, sg.c1, sg.c2);
        c.value = sg.name;
        c.font = { name: FONT_CALIBRI, size: 11, color: txtArgb(exec, '374151') };
        c.alignment = { horizontal: 'center', vertical: 'middle' };
      });
      r++;
    }

    ws.getRow(r).height = 12; r++;
    ws.getRow(r).height = 18;
    const dualList = [...dualSetNos].sort((a, b2) => a - b2).map((n) => `P${n}`);
    const fl = mergeRow(r, 2, 6);
    fl.value = dualList.length
      ? `Note: ${dualList.join(', ')} follow ${refM.dualTimingSets[0]?.name || 'Set 1 (Yr I & IV)'} / ${refM.dualTimingSets[1]?.name || 'Set 2 (Yr II & III)'} timings.`
      : `${COPY_LABEL[mode]} · Track ID ${refM.trackId || '—'}`;
    fl.font = { name: FONT_CALIBRI, size: 10, italic: true, color: txtArgb(exec, '6B7280') };
    fl.alignment = { horizontal: 'left', vertical: 'middle' };

    const fr = mergeRow(r, 7, LAST_COL);
    fr.value = `Generated from Muster on ${refM.stamp}` + (refM.isPub ? `  ·  ${exec ? 'EXECUTIVE COPY' : 'SHAREABLE COPY'}` : '  ·  DRAFT — for review only');
    fr.font = { name: FONT_CALIBRI, size: 10, italic: true, color: txtArgb(exec, '6B7280') };
    fr.alignment = { horizontal: 'right', vertical: 'middle' };

    ws.pageSetup.printArea = `A1:${ws.getColumn(LAST_COL).letter}${r}`;
    ensureVisibleSheet(ws);
    return ws;
  }

  // Room Utilization Workbook: each Building/Block gets its own sheet tab, rooms stacked one by one
  function buildRoomsByBlockWorkbook(lib, items, opt) {
    opt = opt || {};
    const mode = opt.copy === 'executive' ? 'executive' : 'sharable';
    const wb = new lib.Workbook();
    wb.creator = 'Muster';
    wb.created = new Date();
    wb.title = opt.title || 'Room Utilization by Block';
    wb.subject = `${COPY_LABEL[mode]} · ${opt.trackId || ''}`;
    wb.keywords = opt.trackId || '';

    const list = Array.isArray(items) ? items : [];
    const byBlock = new Map();
    list.forEach((rm) => {
      const blk = String(rm.roomBuilding || rm.department || 'Academic Block').trim() || 'Academic Block';
      if (!byBlock.has(blk)) byBlock.set(blk, []);
      byBlock.get(blk).push(rm);
    });

    const usedNames = new Set();
    [...byBlock.entries()].sort((a, b) => a[0].localeCompare(b[0])).forEach(([blkName, blkRooms]) => {
      const tabName = sanitizeSheetName(blkName, usedNames);
      appendStackedSheetToWorkbook(wb, blkRooms, opt, true, tabName, `${blkName} — ROOM UTILIZATION & WEEKLY MATRICES`);
    });
    return wb;
  }

  // Faculty Workload Overview Sheet (for Department Matrix workbook)
  function renderFacultyWorkloadOverviewSheet(wb, facultyModels, opt, tabName) {
    opt = opt || {};
    const mode = opt.copy === 'executive' ? 'executive' : 'sharable';
    const exec = mode === 'executive';
    const refM = facultyModels[0] || buildModel({ kind: 'faculty', title: 'Faculty' }, opt);
    const ws = wb.addWorksheet(tabName || 'Faculty Workload Overview', {
      views: [{ showGridLines: true }],
      pageSetup: {
        paperSize: 9, orientation: 'landscape', fitToPage: true, fitToWidth: 1, fitToHeight: 0, horizontalCentered: true,
        margins: { left: 0.3, right: 0.3, top: 0.35, bottom: 0.35, header: 0.0, footer: 0.0 },
      },
    });
    const widths = [2.5, 7, 24, 18, 22, 20, 11, 11, 12, 11, 13, 15, 2.5];
    widths.forEach((w, i) => { ws.getColumn(i + 1).width = w; });
    const LAST_COL = 12; // Col L
    const mergeRow = (row, c1, c2) => { if (c2 > c1) ws.mergeCells(row, c1, row, c2); return ws.getCell(row, c1); };
    const boxBorders = (row, c1, c2) => {
      for (let c = c1; c <= c2; c++) {
        ws.getCell(row, c).border = { top: side('thin', '000000'), bottom: side('thin', '000000'), left: c === c1 ? side('thin', '000000') : undefined, right: c === c2 ? side('thin', '000000') : undefined };
      }
      if (c2 > c1) ws.getCell(row, c1).border = THIN_BLACK;
    };

    const b = refM.branding || {};
    let r = 1;
    ws.getRow(r).height = 46;
    addAnchoredImage(wb, ws, b.musterLogo, { nativeCol: 4, nativeColOff: 520000, nativeRow: 0, nativeRowOff: 57150, width: 196, height: 44 });
    addAnchoredImage(wb, ws, b.weftLogo, { nativeCol: 6, nativeColOff: 380000, nativeRow: 0, nativeRowOff: 47625, width: 90, height: 38 });
    r++;

    ws.getRow(r).height = 24;
    const ttl = mergeRow(r, 2, LAST_COL);
    ttl.value = `${opt.department ? String(opt.department).toUpperCase() + ' — ' : ''}FACULTY WORKLOAD OVERVIEW`;
    ttl.font = { name: FONT_TNR, size: 14, bold: true, color: txtArgb(exec, '1E1B4B') };
    ttl.alignment = { horizontal: 'center', vertical: 'middle' };
    r++;

    ws.getRow(r).height = 24;
    const m1 = mergeRow(r, 2, 4); m1.value = `TrackId: ${refM.trackId || '—'}`; m1.font = { name: FONT_TNR, size: 11.5, bold: true }; m1.alignment = { horizontal: 'center', vertical: 'middle' }; boxBorders(r, 2, 4);
    const m2 = mergeRow(r, 5, 8); m2.value = `Total Faculty: ${facultyModels.length}  ·  Effective From: ${refM.effectiveFrom || '—'}`; m2.font = { name: FONT_TNR, size: 11.5, bold: true }; m2.alignment = { horizontal: 'center', vertical: 'middle' }; boxBorders(r, 5, 8);
    const m3 = mergeRow(r, 9, LAST_COL); m3.value = `Exported At: ${refM.stamp}`; m3.font = { name: FONT_CAMBRIA, size: 11.5, bold: true }; m3.alignment = { horizontal: 'center', vertical: 'middle' }; boxBorders(r, 9, LAST_COL);
    r++;

    ws.getRow(r).height = 10; r++;

    const headers = ['S.No', 'Faculty Name', 'Designation', 'Sections Handled', 'Subjects', 'Theory Hrs', 'Lab Hrs', 'Total Load', 'Max Load', 'Utilization', 'Status'];
    ws.getRow(r).height = 26;
    headers.forEach((h, i) => {
      const c = ws.getCell(r, 2 + i);
      c.value = h;
      c.font = { name: FONT_CALIBRI, size: 11.5, bold: true, color: txtArgb(exec, '1E1B4B') };
      c.alignment = { horizontal: 'center', vertical: 'middle', wrapText: true };
      if (!exec) c.fill = fill('E0E7FF');
      c.border = THIN_BLACK;
    });
    r++;

    const startDataRow = r;
    let sumTh = 0, sumLab = 0, sumTot = 0, sumMax = 0;
    facultyModels.forEach((M, idx) => {
      const row = startDataRow + idx;
      ws.getRow(row).height = 24;
      const allocs = M.facultyAllocations || [];
      const thHrs = allocs.filter((a) => a.type === 'Theory').reduce((s, a) => s + Number(a.hours || 0), 0);
      const lbHrs = allocs.filter((a) => a.type === 'Lab').reduce((s, a) => s + Number(a.hours || 0), 0);
      const totHrs = thHrs + lbHrs;
      const maxH = M.facultyMaxHours || 24;
      const pct = Math.round((totHrs / Math.max(1, maxH)) * 100);
      const statusStr = totHrs > maxH ? 'Overloaded' : (totHrs === 0 ? 'Unassigned' : 'Within Range');
      const secs = [...new Set(allocs.map((a) => a.section).filter(Boolean))].join(', ') || '—';
      const subjs = [...new Set(allocs.map((a) => a.name || a.code).filter(Boolean))].join(', ') || '—';
      sumTh += thHrs; sumLab += lbHrs; sumTot += totHrs; sumMax += maxH;

      const vals = [
        idx + 1,
        M.className || '—',
        M.facultyDesignation || 'Faculty',
        secs,
        subjs,
        thHrs,
        lbHrs,
        { formula: `G${row}+H${row}`, result: totHrs },
        maxH,
        { formula: `ROUND(I${row}/MAX(1,J${row})*100,0)&"%"`, result: `${pct}%` },
        { formula: `IF(I${row}>J${row},"Overloaded",IF(I${row}=0,"Unassigned","Within Range"))`, result: statusStr },
      ];
      vals.forEach((v, i) => {
        const c = ws.getCell(row, 2 + i);
        c.value = v;
        c.font = { name: FONT_CALIBRI, size: 11, bold: i === 0 || i === 1 || i === 7 || i === 10, color: txtArgb(exec, i === 10 ? (totHrs > maxH ? '991B1B' : (totHrs === 0 ? '6B7280' : '166534')) : '1F2937') };
        c.alignment = { horizontal: (i === 1 || i === 2 || i === 3 || i === 4) ? 'left' : 'center', vertical: 'middle', wrapText: true };
        if (!exec && i === 10) c.fill = fill(totHrs > maxH ? 'FEE2E2' : (totHrs === 0 ? 'F3F4F6' : 'DCFCE7'));
        c.border = THIN_BLACK;
      });
    });

    const endDataRow = Math.max(startDataRow, startDataRow + facultyModels.length - 1);
    const totRow = startDataRow + facultyModels.length;
    ws.getRow(totRow).height = 26;
    const cTotLbl = mergeRow(totRow, 2, 6);
    cTotLbl.value = `DEPARTMENT TOTALS (${facultyModels.length} Faculty)`;
    cTotLbl.font = { name: FONT_CALIBRI, size: 11.5, bold: true, color: txtArgb(exec, '1E1B4B') };
    cTotLbl.alignment = { horizontal: 'right', vertical: 'middle' };
    if (!exec) cTotLbl.fill = fill('E0E7FF');
    boxBorders(totRow, 2, 6);

    const avgPct = Math.round((sumTot / Math.max(1, sumMax)) * 100);
    const totCells = [
      { col: 7, val: facultyModels.length ? { formula: `SUM(G${startDataRow}:G${endDataRow})`, result: sumTh } : 0 },
      { col: 8, val: facultyModels.length ? { formula: `SUM(H${startDataRow}:H${endDataRow})`, result: sumLab } : 0 },
      { col: 9, val: facultyModels.length ? { formula: `SUM(I${startDataRow}:I${endDataRow})`, result: sumTot } : 0 },
      { col: 10, val: facultyModels.length ? { formula: `SUM(J${startDataRow}:J${endDataRow})`, result: sumMax } : 0 },
      { col: 11, val: facultyModels.length ? { formula: `ROUND(I${totRow}/MAX(1,J${totRow})*100,0)&"%"`, result: `${avgPct}%` } : '0%' },
      { col: 12, val: facultyModels.length ? { formula: `COUNTIF(L${startDataRow}:L${endDataRow},"Overloaded")&" Overloaded"`, result: `${facultyModels.filter((M) => (M.facultyAllocations || []).reduce((s, a) => s + Number(a.hours || 0), 0) > (M.facultyMaxHours || 24)).length} Overloaded` } : '0 Overloaded' },
    ];
    totCells.forEach(({ col, val }) => {
      const c = ws.getCell(totRow, col);
      c.value = val;
      c.font = { name: FONT_CALIBRI, size: 11.5, bold: true, color: txtArgb(exec, '1E1B4B') };
      c.alignment = { horizontal: 'center', vertical: 'middle' };
      if (!exec) c.fill = fill('E0E7FF');
      c.border = THIN_BLACK;
    });

    ws.pageSetup.printArea = `A1:L${totRow}`;
    ensureVisibleSheet(ws);
    return ws;
  }

  // Department Matrix Workbook:
  //   1) Each class in its own tab
  //   2) Faculty Workload Overview tab
  //   3) All Faculty Matrix in one single tab
  function buildDepartmentMatrixWorkbook(lib, payload, opt) {
    opt = opt || {};
    const mode = opt.copy === 'executive' ? 'executive' : 'sharable';
    const wb = new lib.Workbook();
    wb.creator = 'Muster';
    wb.created = new Date();
    wb.title = opt.title || 'Department Matrix Workbook';
    wb.subject = `${COPY_LABEL[mode]} · ${opt.trackId || ''}`;
    wb.keywords = opt.trackId || '';

    const classItems = Array.isArray(payload.classItems) ? payload.classItems : [];
    const facultyItems = Array.isArray(payload.facultyItems) ? payload.facultyItems : [];
    const usedNames = new Set();

    // 1) Each class on its own tab
    classItems.forEach((data, idx) => {
      const M = buildModel(Object.assign({}, data, { kind: 'class' }), Object.assign({}, opt, { copy: mode }));
      const tabName = sanitizeSheetName(data.section || data.title || `Class_${idx + 1}`, usedNames);
      renderWorksheet(wb, M, mode, tabName);
    });

    // 2) Faculty Workload Overview tab
    const facultyModels = facultyItems.map((data) => buildModel(Object.assign({}, data, { kind: 'faculty' }), Object.assign({}, opt, { copy: mode })));
    const ovTab = sanitizeSheetName('Faculty Workload Overview', usedNames);
    renderFacultyWorkloadOverviewSheet(wb, facultyModels, Object.assign({}, opt, { copy: mode }), ovTab);

    // 3) All Faculty Matrix in one single tab
    const matTab = sanitizeSheetName('All Faculty Matrix', usedNames);
    appendStackedSheetToWorkbook(wb, facultyItems, Object.assign({}, opt, { copy: mode }), false, matTab, `${opt.department ? String(opt.department).toUpperCase() + ' — ' : ''}ALL FACULTY WEEKLY MATRICES`);
    return wb;
  }

  // Faculty Workload Overview PDF page (for Department Matrix PDF)
  function renderFacultyWorkloadOverviewPdfContent(facultyModels, opt, isFirstPage) {
    const exec = opt.copy === 'executive';
    const refM = facultyModels[0] || buildModel({ kind: 'faculty', title: 'Faculty' }, opt);
    const thinLayout = {
      hLineWidth: () => 0.55, vLineWidth: () => 0.55, hLineColor: () => '#000000', vLineColor: () => '#000000',
      paddingTop: () => 2.0, paddingBottom: () => 2.0, paddingLeft: () => 2.0, paddingRight: () => 2.0,
    };
    const content = [];
    const b = refM.branding || {};
    const topLogoCols = [];
    if (b.musterLogo && b.musterLogo.dataUrl) topLogoCols.push({ image: b.musterLogo.dataUrl, fit: [76, 22], alignment: 'right', margin: [0, 0, 8, 0] });
    if (b.weftLogo && b.weftLogo.dataUrl) topLogoCols.push({ image: b.weftLogo.dataUrl, fit: [36, 22], alignment: 'left', margin: [8, 1, 0, 0] });
    const pushOvFirst = (node) => {
      if (!isFirstPage && content.length === 0) content.push(Object.assign({}, node, { pageBreak: 'before' }));
      else content.push(node);
    };
    if (topLogoCols.length) {
      pushOvFirst({
        columns: [{ width: '*', text: '' }, ...topLogoCols.map((c) => Object.assign({ width: 'auto' }, c)), { width: '*', text: '' }],
        margin: [0, 0, 0, 4],
      });
    }
    pushOvFirst({
      text: `${opt.department ? String(opt.department).toUpperCase() + ' — ' : ''}FACULTY WORKLOAD OVERVIEW`,
      fontSize: 12, bold: true, alignment: 'center', color: txtHex(exec, '#1E1B4B'), margin: [0, 0, 0, 4],
    });
    content.push({
      table: {
        widths: ['30%', '40%', '30%'],
        body: [[
          { text: `TrackId: ${refM.trackId || '—'}`, bold: true, fontSize: 8, alignment: 'center' },
          { text: `Total Faculty: ${facultyModels.length} · Effective From: ${refM.effectiveFrom || '—'}`, bold: true, fontSize: 8, alignment: 'center' },
          { text: `Exported At: ${refM.stamp}`, bold: true, fontSize: 8, alignment: 'center' },
        ]],
      },
      layout: thinLayout,
      margin: [0, 0, 0, 6],
    });

    const dh = ['S.No', 'Faculty Name', 'Designation', 'Sections', 'Subjects', 'Theory', 'Lab', 'Total', 'Max', 'Util %', 'Status'].map((h) => ({
      text: h, bold: true, fontSize: 7.5, alignment: 'center', color: txtHex(exec, '#1E1B4B'), fillColor: exec ? undefined : '#E0E7FF',
    }));
    let sumTh = 0, sumLab = 0, sumTot = 0, sumMax = 0;
    const rows = facultyModels.map((M, idx) => {
      const allocs = M.facultyAllocations || [];
      const thHrs = allocs.filter((a) => a.type === 'Theory').reduce((s, a) => s + Number(a.hours || 0), 0);
      const lbHrs = allocs.filter((a) => a.type === 'Lab').reduce((s, a) => s + Number(a.hours || 0), 0);
      const totHrs = thHrs + lbHrs;
      const maxH = M.facultyMaxHours || 24;
      const pct = Math.round((totHrs / Math.max(1, maxH)) * 100);
      const statusStr = totHrs > maxH ? 'Overloaded' : (totHrs === 0 ? 'Unassigned' : 'Within Range');
      sumTh += thHrs; sumLab += lbHrs; sumTot += totHrs; sumMax += maxH;
      return [
        { text: String(idx + 1), bold: true, fontSize: 7.2, alignment: 'center' },
        { text: M.className || '—', bold: true, fontSize: 7.2, alignment: 'left' },
        { text: M.facultyDesignation || 'Faculty', fontSize: 7, alignment: 'left' },
        { text: [...new Set(allocs.map((a) => a.section).filter(Boolean))].join(', ') || '—', fontSize: 6.8, alignment: 'left' },
        { text: [...new Set(allocs.map((a) => a.name || a.code).filter(Boolean))].join(', ') || '—', fontSize: 6.8, alignment: 'left' },
        { text: String(thHrs), fontSize: 7.2, alignment: 'center' },
        { text: String(lbHrs), fontSize: 7.2, alignment: 'center' },
        { text: String(totHrs), bold: true, fontSize: 7.2, alignment: 'center' },
        { text: String(maxH), fontSize: 7.2, alignment: 'center' },
        { text: `${pct}%`, fontSize: 7.2, alignment: 'center' },
        { text: statusStr, bold: true, fontSize: 7, alignment: 'center', color: txtHex(exec, totHrs > maxH ? '#991B1B' : (totHrs === 0 ? '#6B7280' : '#166534')), fillColor: exec ? undefined : (totHrs > maxH ? '#FEE2E2' : (totHrs === 0 ? '#F3F4F6' : '#DCFCE7')) },
      ];
    });
    const avgPct = Math.round((sumTot / Math.max(1, sumMax)) * 100);
    rows.push([
      { text: `DEPARTMENT TOTALS (${facultyModels.length} Faculty)`, colSpan: 5, bold: true, fontSize: 7.5, alignment: 'right', fillColor: exec ? undefined : '#E0E7FF' }, {}, {}, {}, {},
      { text: String(sumTh), bold: true, fontSize: 7.5, alignment: 'center', fillColor: exec ? undefined : '#E0E7FF' },
      { text: String(sumLab), bold: true, fontSize: 7.5, alignment: 'center', fillColor: exec ? undefined : '#E0E7FF' },
      { text: String(sumTot), bold: true, fontSize: 7.5, alignment: 'center', fillColor: exec ? undefined : '#E0E7FF' },
      { text: String(sumMax), bold: true, fontSize: 7.5, alignment: 'center', fillColor: exec ? undefined : '#E0E7FF' },
      { text: `${avgPct}%`, bold: true, fontSize: 7.5, alignment: 'center', fillColor: exec ? undefined : '#E0E7FF' },
      { text: '', fillColor: exec ? undefined : '#E0E7FF' },
    ]);
    content.push({
      table: { headerRows: 1, widths: [18, 76, 56, '*', 64, 24, 22, 24, 22, 26, 48], body: [dh, ...rows], dontBreakRows: true },
      layout: thinLayout,
    });
    return content;
  }

  // Multi-page Bulk PDF builder: guarantees 1 page per Class, 1 page per Faculty, 1 page per Room
  function buildBulkTimetablePdf(bulkType, payload, opt) {
    opt = opt || {};
    const copy = opt.copy === 'executive' ? 'executive' : 'sharable';
    const exec = copy === 'executive';
    const orientation = 'portrait';
    const PW = 595;
    const MX = 12, MT = 12, MB = 18, W = PW - 2 * MX;
    const content = [];
    let pageIdx = 0;

    if (bulkType === 'department-matrix') {
      const classItems = Array.isArray(payload.classItems) ? payload.classItems : [];
      const facultyItems = Array.isArray(payload.facultyItems) ? payload.facultyItems : [];
      classItems.forEach((data) => {
        const M = buildModel(Object.assign({}, data, { kind: 'class' }), Object.assign({}, opt, { copy }));
        content.push(...renderPdfPageContent(M, W, pageIdx === 0));
        pageIdx++;
      });
      const facultyModels = facultyItems.map((data) => buildModel(Object.assign({}, data, { kind: 'faculty' }), Object.assign({}, opt, { copy })));
      if (facultyModels.length) {
        content.push(...renderFacultyWorkloadOverviewPdfContent(facultyModels, Object.assign({}, opt, { copy }), pageIdx === 0));
        pageIdx++;
        facultyModels.forEach((M) => {
          content.push(...renderPdfPageContent(M, W, pageIdx === 0));
          pageIdx++;
        });
      }
    } else {
      const items = Array.isArray(payload) ? payload : (Array.isArray(payload.items) ? payload.items : []);
      const kind = (bulkType === 'all-faculty') ? 'faculty' : ((bulkType === 'all-rooms' || bulkType === 'rooms-by-block') ? 'room' : 'class');
      const ordered = (bulkType === 'rooms-by-block')
        ? items.slice().sort((a, b) => String(a.roomBuilding || a.department || '').localeCompare(String(b.roomBuilding || b.department || '')) || String(a.title || '').localeCompare(String(b.title || ''), undefined, { numeric: true }))
        : items;
      ordered.forEach((data) => {
        const M = buildModel(Object.assign({}, data, { kind }), Object.assign({}, opt, { copy }));
        content.push(...renderPdfPageContent(M, W, pageIdx === 0));
        pageIdx++;
      });
    }

    const stamp = fmtStamp();
    return {
      pageSize: 'A4',
      pageOrientation: orientation,
      pageMargins: [MX, MT, MX, MB],
      info: {
        title: opt.title || 'Muster Bulk Timetable',
        author: 'Muster',
        subject: `${COPY_LABEL[copy]} · ${opt.trackId || ''}`,
        keywords: opt.trackId || '',
      },
      defaultStyle: { font: FONT_CAMBRIA, fontSize: 8.5, color: '#000000' },
      content,
      footer: (currentPage, pageCount) => ({
        margin: [MX, 4, MX, 0],
        columns: [
          { text: `${COPY_LABEL[copy]}   ·   Track ID ${opt.trackId || '—'}`, italics: true, fontSize: 7.5, color: '#000000' },
          { text: `Page ${currentPage} of ${pageCount}   ·   Generated from Muster on ${stamp}`, italics: true, fontSize: 7.5, color: txtHex(exec, '#6B7280'), alignment: 'right' },
        ],
      }),
    };
  }

  function _cleanSnapshotVal(val, depth) {
    if (depth > 8 || val === null || val === undefined) return undefined;
    if (typeof val !== 'object') return val;
    if (Array.isArray(val)) return val.map((x) => _cleanSnapshotVal(x, depth + 1)).filter((x) => x !== undefined);
    const out = {};
    for (const k of Object.keys(val)) {
      if (!k || k.startsWith('$') || k.includes('.') || k === '__proto__' || k === 'constructor' || k === 'prototype') continue;
      const cv = _cleanSnapshotVal(val[k], depth + 1);
      if (cv !== undefined) out[k] = cv;
    }
    return out;
  }

  function _packBulkItems(list, sharedMeta) {
    const sharedKeys = ['periods', 'dualTimingSets', 'days', 'breaksAfter', 'semester', 'academicYear', 'hodName', 'coordinatorName', 'principalName'];
    return (list || []).map((it) => {
      if (!it || typeof it !== 'object') return it;
      const copy = Object.assign({}, it);
      for (const sk of sharedKeys) {
        if (copy[sk] !== undefined && sharedMeta[sk] === undefined) {
          sharedMeta[sk] = copy[sk];
        }
        if (copy[sk] !== undefined && JSON.stringify(copy[sk]) === JSON.stringify(sharedMeta[sk])) {
          delete copy[sk];
        }
      }
      return copy;
    });
  }

  function _unpackBulkItems(list, sharedMeta) {
    if (!sharedMeta || typeof sharedMeta !== 'object') return list || [];
    return (list || []).map((it) => {
      if (!it || typeof it !== 'object') return it;
      return Object.assign({}, sharedMeta, it);
    });
  }

  // Unified browser bulk exporter (XLSX + PDF):
  //   bulkType = 'batch' | 'rooms-by-block' | 'all-rooms' | 'all-faculty' | 'department-matrix'
  async function exportBulkTimetable(o) {
    o = o || {};
    const bulkType = o.bulkType || 'batch';
    const copy = o.copy === 'executive' ? 'executive' : 'sharable';
    const format = o.format === 'pdf' ? 'pdf' : 'xlsx';
    const sharedMetaIn = o.sharedMeta || null;
    const items = _unpackBulkItems(Array.isArray(o.items) ? o.items : [], sharedMetaIn);
    const classItems = _unpackBulkItems(Array.isArray(o.classItems) ? o.classItems : [], sharedMetaIn);
    const facultyItems = _unpackBulkItems(Array.isArray(o.facultyItems) ? o.facultyItems : [], sharedMetaIn);
    const totalCount = bulkType === 'department-matrix' ? (classItems.length + facultyItems.length) : items.length;
    if (!totalCount) throw new Error('No records available to export.');

    const first = (bulkType === 'department-matrix' ? (classItems[0] || facultyItems[0]) : items[0]) || {};
    const kindTag = bulkType === 'all-faculty' ? 'faculty' : ((bulkType === 'all-rooms' || bulkType === 'rooms-by-block') ? 'room' : 'class');
    const allForSlotCount = bulkType === 'department-matrix' ? classItems.concat(facultyItems) : items;
    const totalSlots = allForSlotCount.reduce((s, it) => s + ((it.slots || []).length), 0);

    const useAuthPipeline = !o.skipAuthPipeline && !!(root.MusterExport && typeof root.MusterExport.trigger === 'function');
    if (useAuthPipeline) {
      const sharedMeta = {};
      const packedItems = _packBulkItems(items, sharedMeta);
      const packedClassItems = _packBulkItems(classItems, sharedMeta);
      const packedFacultyItems = _packBulkItems(facultyItems, sharedMeta);
      const safeSettings = {
        institution: _cleanSnapshotVal((o.settings && o.settings.institution) || {}, 3) || {}
      };
      const uniqueDeptIds = Array.from(new Set(allForSlotCount.map(it => String((it && it.deptId) || '').trim()).filter(Boolean)));
      const resolvedBulkDeptId = String(o.deptId || (uniqueDeptIds.length === 1 ? uniqueDeptIds[0] : '') || '').trim();
      const bulkFilters = { section: o.title || '', status: /pub/i.test(first.status || '') ? 'published' : 'draft', draftRef: first.ref || '', effectiveDate: first.effectiveDate || '' };
      if (resolvedBulkDeptId) bulkFilters.deptId = resolvedBulkDeptId;
      return root.MusterExport.trigger({
        button: o.button,
        initialPhase: 'preparing',
        reportType: 'timetable-bulk-' + bulkType,
        format,
        sourcePortal: window.location.pathname.indexOf('/export') === 0 ? 'export' : 'timetable',
        sourcePage: window.location.pathname,
        copy,
        kind: kindTag,
        title: o.title || bulkType,
        filters: bulkFilters,
        payloadSnapshot: _cleanSnapshotVal({
          clientRender: 'timetable-bulk',
          bulkType,
          copy,
          format,
          title: o.title || bulkType,
          department: o.department || '',
          sheetName: o.sheetName || '',
          filename: o.filename || '',
          sharedMeta,
          items: packedItems,
          classItems: packedClassItems,
          facultyItems: packedFacultyItems,
          settings: safeSettings,
          recordCount: totalSlots
        }, 2)
      });
    }

    const branding = await prepareBranding(o.branding || brandingFromSettings(o.settings), false);
    const trackId = o.trackId || await reserveTrackId({
      kind: kindTag,
      section: o.title || '',
      title: o.title || bulkType,
      copy,
      format,
      status: /pub/i.test(first.status || '') ? 'published' : 'draft',
      draftRef: first.ref || '',
      effectiveDate: first.effectiveDate || '',
      slotCount: totalSlots,
    }, o);

    const opt = Object.assign({}, o, { copy, trackId, branding });
    const copyTag = copy === 'executive' ? 'Executive' : 'Sharable';
    const base = o.filename || `${slug(o.title || bulkType)}_${copyTag}_${trackId}`;
    let blob, mimeType, fileName;
    if (format === 'pdf') {
      const pm = o.pdfMake || (root.MusterLibs ? await root.MusterLibs.pdf() : root.pdfMake) || null;
      if (!pm) throw new Error('pdfmake is not loaded – add the pdfmake + vfs_fonts script tags.');
      const payload = bulkType === 'department-matrix' ? { classItems, facultyItems } : items;
      blob = await pdfBlobFromDoc(pm, buildBulkTimetablePdf(bulkType, payload, opt));
      mimeType = 'application/pdf';
      fileName = base + '.pdf';
    } else {
      const lib = o.ExcelJS || (root.MusterLibs ? await root.MusterLibs.excel() : root.ExcelJS) || null;
      if (!lib) throw new Error('ExcelJS is not loaded – add the exceljs script tag.');
      let wb;
      if (bulkType === 'department-matrix') {
        wb = buildDepartmentMatrixWorkbook(lib, { classItems, facultyItems }, opt);
      } else if (bulkType === 'rooms-by-block') {
        wb = buildRoomsByBlockWorkbook(lib, items, opt);
      } else if (bulkType === 'all-rooms') {
        wb = buildAllRoomsMatrixWorkbook(lib, items, opt);
      } else if (bulkType === 'all-faculty') {
        wb = buildAllFacultyMatrixWorkbook(lib, items, opt);
      } else {
        wb = buildBatchTimetableWorkbook(lib, items, opt);
      }
      const buf = await wb.xlsx.writeBuffer();
      mimeType = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
      blob = new Blob([buf], { type: mimeType });
      fileName = base + '.xlsx';
    }
    if (!o.renderOnly) {
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = fileName;
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 3000);
    }
    return { trackId, fileName, blob, mimeType, count: totalCount };
  }

  const api = {
    exportTimetable,
    exportBulkTimetable,
    buildTimetableWorkbook,
    buildBatchTimetableWorkbook,
    buildAllFacultyMatrixWorkbook,
    buildAllRoomsMatrixWorkbook,
    buildRoomsByBlockWorkbook,
    buildDepartmentMatrixWorkbook,
    buildBulkTimetablePdf,
    buildTimetablePdf,
    brandingFromSettings,
    prepareBranding,
    reserveTrackId,
    splitLogos,
    formatFacultyDisplayName,
    shortFacultyForGrid,
  };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else {
    root.TimetableExport = api;
    root.exportTimetable = exportTimetable;
  }
})(typeof window !== 'undefined' ? window : globalThis);
