/**
 * services/autogen/conditions.js
 * Resolves active condition policies (GEN-5 locked + user-selectable + core structural invariants),
 * provides rich rulebook explanations for Step 3 hover popovers, and filters rule findings cleanly.
 */
'use strict';

const AutoGenShared = require('../../public/js/shared/autogen.shared');
const TTRules = require('../../public/js/shared/ttRules.shared');

const LOCKED_SET = new Set(AutoGenShared.LOCKED_CONDITION_IDS);
const CORE_INVARIANT_SET = new Set(AutoGenShared.CORE_INVARIANT_CONDITION_IDS);
const SELECTABLE_SET = new Set(AutoGenShared.SELECTABLE_CONDITION_IDS);

/**
 * Authoritative explanations from docs/timetable-rulebook.md for Step 3 rule cards & hover popovers.
 */
const RULE_DETAILS = {
  // Timing & Quotas
  'TIM-3': {
    summary: 'Every subject must land within its configured min, target, and max weekly periods.',
    details: 'Checks weekday placed periods (or lab blocks) for each theory, lab, and blend component against the class Semester Subject Set bounds so no subject is under- or over-allocated.',
    example: 'DSA Target 5 (Min 4, Max 6) must place between 4 and 6 weekday periods.',
    categoryLabel: 'Quotas & Timing'
  },
  'TIM-4': {
    summary: 'Never invents dummy subjects or fake courses; only real curriculum subjects & activities may occupy slots.',
    details: 'Every scheduled period must map to a valid curriculum subject or pinned activity. When TIM-9 is unchecked, leftover slots stay empty; when TIM-9 is enabled, gaps are filled exclusively with real curriculum subjects rather than dummy placeholders.',
    example: 'Unknown/dummy placeholder codes are always blocked.',
    categoryLabel: 'Quotas & Timing'
  },
  'TIM-5': {
    summary: 'Flags any subject scheduled below its target weekly periods even if above minimum.',
    details: 'Advisory check when a subject reaches its minimum threshold (TIM-3) cleanly but falls short of its preferred target weekly quota.',
    example: 'Target is 5, Min is 3, and 4 periods were placed -> raises TIM-5 warning.',
    categoryLabel: 'Quotas & Timing'
  },
  'TIM-9': {
    summary: 'No empty weekday slots: every Monday–Friday period must be filled when AutoGen runs.',
    details: 'AutoGen fills leftover empty weekday periods using real curriculum subjects (never fake fillers): first expanding subjects within their Max weekly quota (TIM-3) and daily spread (PER-9), then balancing extra theory singles within faculty & hall limits (STF-4/5/8/14, HALL-2/5/6).',
    example: 'Eliminates empty “–” cells on Mon–Fri P1–P9 across Option 1 and Option 2.',
    categoryLabel: 'Quotas & Timing'
  },
  'TIM-7': {
    summary: 'Fixed non-subject activities count inside total class occupied periods.',
    details: 'Activities such as Library, Mentoring, or Placement Training occupy real weekly grid periods and reduce remaining slots available for academic subjects.',
    example: '2 periods of Library + 41 curriculum periods = 43 occupied weekly periods.',
    categoryLabel: 'Quotas & Timing'
  },
  'SAT-4': {
    summary: 'In Saturday Mode 2, Saturday classes are treated as bonus revision/extra sessions.',
    details: 'Mode 2 Saturday periods are excluded from subject weekday quota totals (TIM-3) while still counting in teacher weekly workload limits (SAT-8) and clash checks (STF-4, HALL-2).',
    example: 'An extra Saturday tutorial adds to faculty weekly load but not weekday quota.',
    categoryLabel: 'Saturday Policy'
  },

  // Period Structure & Blocks
  'PER-1': {
    summary: 'A double session must sit as two consecutive periods of the same subject on the same day.',
    details: 'Prevents a double session from being split into non-adjacent periods or broken across separate days.',
    example: 'P1 & P2 DSA on Tuesday forms a valid 2-period continuous block.',
    categoryLabel: 'Period Structure'
  },
  'PER-2': {
    summary: 'Theory subjects get 1 double/week (up to 2 doubles/week for hard, important, or combined subjects).',
    details: 'Allocates one 2-period double block per week for easy theory subjects, and prefers 2 doubles for hard/important (Subject.category) or combined theory subjects when weekly slots >= 4 (falling back to 1 + singles if tight).',
    example: '5 periods/week hard theory = 2 Doubles (4p) + 1 Single; easy theory = 1 Double + 3 Singles.',
    categoryLabel: 'Period Structure'
  },
  'PER-3': {
    summary: 'Every practical/lab session must be scheduled as one continuous 3-period block.',
    details: 'Requires all lab sessions (standalone Lab subjects or the Lab part of Blend subjects) to occupy 3 uninterrupted period slots.',
    example: 'P1–P3 or P6–P8 in Set 1; never split as 2+1.',
    categoryLabel: 'Period Structure'
  },
  'PER-4': {
    summary: 'Lab 3-period blocks may never straddle the lunch break in the class timing set.',
    details: 'Allowed Set 1 lab windows: P1–3, P2–4, P3–5, P6–8, P7–9 (bars P4–6, P5–7). Allowed Set 2 windows: P1–3, P2–4, P3–5, P4–6, P7–9 (bars P5–7, P6–8). Short break inside a lab is allowed.',
    example: 'In Set 1, lunch sits between P5 and P6, so P4–6 and P5–7 are blocked.',
    categoryLabel: 'Period Structure'
  },
  'PER-5': {
    summary: 'Each class section may have at most one lab block per working day.',
    details: 'Enforces laboratory pacing and student fatigue balance by limiting any single class to a maximum of one 3-period lab on a given day.',
    example: 'Max 5 lab blocks total in a 5-day Monday–Friday week.',
    categoryLabel: 'Period Structure'
  },
  'PER-6': {
    summary: 'Combined classes sit identically on the same day, periods, subject, teacher, and hall across sections.',
    details: 'Synchronizes every member section of a combined group so changes or generated placements match across all participating classes.',
    example: 'P7–P9 OS Lab for CSE-A & CSE-B shares identical timing, staff, and room.',
    categoryLabel: 'Combined Classes'
  },
  'PER-7': {
    summary: 'A 2-period theory double may never cross the class lunch break.',
    details: 'Bars P5–P6 in Timing Set 1 and P6–P7 in Timing Set 2 for double periods. Short break inside a double is permitted.',
    example: 'In Set 1, P4–P5 is allowed; P5–P6 is blocked because lunch splits them.',
    categoryLabel: 'Period Structure'
  },
  'PER-8': {
    summary: 'All sections joined in a combined session must follow the same bell timing set.',
    details: 'Prevents clock misalignment where one section has lunch or bell shifts different from its combined partner section.',
    example: 'Only sections sharing SET_1 (or both SET_2) may share a combined slot.',
    categoryLabel: 'Combined Classes'
  },
  'PER-9': {
    summary: 'Theory subjects appear at most once per day apart from their one double day (max 6/wk).',
    details: 'Spreads theory lectures evenly across the week so students never attend multiple separate lectures of the same theory course on the same day (lab part of blend is independent).',
    example: '5-day week max for a theory course = 2 (double day) + 1×4 = 6 periods.',
    categoryLabel: 'Period Structure'
  },
  'PER-10': {
    summary: 'A class is never split into lab batches or elective sub-groups.',
    details: 'Every scheduled period belongs to the entire class section at once.',
    example: 'Batch A / Batch B split-lab scheduling is disallowed.',
    categoryLabel: 'Class Integrity'
  },
  'PER-11': {
    summary: 'Blend subjects keep their linked theory periods + one 3-period lab with independent part staffing.',
    details: 'Schedules both parts under the linked blend subject while preserving separate Lab teacher and Theory teacher mappings.',
    example: 'ADSA Theory taught by Faculty X + ADSA Lab taught by Faculty Y.',
    categoryLabel: 'Period Structure'
  },
  'PER-12': {
    summary: 'Coordinator-pinned slots and fixed activities are immutable during AutoGen.',
    details: 'AutoGen preserves pinned subject slots and fixed activities (Library, Mentoring, Placement) at their exact day/period/room and builds around them.',
    example: 'Pinned Tue P8 Placement stays fixed in both Option 1 and Option 2.',
    categoryLabel: 'Pins & Activities'
  },
  'PER-13': {
    summary: 'Fallback double theory to single periods with HOD warning when no 2-period window remains.',
    details: 'If tight constraints leave no valid adjacent double window for a theory subject, AutoGen places its 2 periods as separate single-period blocks instead of leaving them unplaced, flagging a PER-13 warning.',
    example: 'When enabled, a blocked Double falls back to two non-adjacent singles cleanly.',
    categoryLabel: 'Period Structure'
  },
  'PER-14': {
    summary: 'Combined classes across departments are owned by the subject department coordinator.',
    details: 'Respects departmental ownership on cross-department combined sessions (including service Maths/English combined courses).',
    example: 'Maths coordinator controls combined Maths sessions across CSE & ECE.',
    categoryLabel: 'Combined Classes'
  },
  'PER-15': {
    summary: 'Combined theory sessions run 1 or 2 periods; only combined labs run 3 periods.',
    details: 'Caps combined session durations according to subject type so combined theory lectures never span 3 periods.',
    example: 'Combined Theory = span 1 or 2; Combined Lab = span 3.',
    categoryLabel: 'Combined Classes'
  },
  'PER-16': {
    summary: 'A class section has at most two 2-period double blocks on any single day.',
    details: 'Balances daily cognitive load by preventing 3 or more double blocks from crowding into one weekday.',
    example: 'Monday may have P1–P2 and P3–P4 doubles, but not a third double.',
    categoryLabel: 'Period Structure'
  },
  'PER-17': {
    summary: 'Balances each class’s weekly labs evenly before and after lunch (~50/50) with clash fallback.',
    details: 'Prefers placing roughly half of each class’s 3-period labs before lunch and half after lunch (e.g. 4 labs = 2 morning / 2 afternoon; 3 labs = 2/1 or 1/2). If room or teacher clashes block the preferred side, AutoGen automatically falls back to any valid non-lunch-crossing lab slot (PER-4).',
    example: 'In Set 2 (lunch after P6), 4 labs aim for 2 in P1–6 and 2 in P7–9.',
    categoryLabel: 'Period Structure'
  },

  // Staffing & Workload
  'STF-1': {
    summary: 'One subject part in a class is taught by a single dedicated teacher.',
    details: 'Prevents splitting one subject across multiple teachers inside a class (Blend theory and Blend lab are separate parts and may have distinct teachers).',
    example: 'All 4 theory periods of OS in CSE-D go to the same OS faculty member.',
    categoryLabel: 'Staffing Consistency'
  },
  'STF-2': {
    summary: 'A faculty member may take at most 2 distinct subjects in the same class section.',
    details: 'Counts a theory subject and its lab (including blend theory + blend lab) as 2 distinct subjects. Fixed activities do not count toward this cap.',
    example: 'Teaching ADSA Theory + ADSA Lab in CSE-D uses 2 of 2 slots for that class.',
    categoryLabel: 'Staffing Limits'
  },
  'STF-3': {
    summary: 'Main and second class advisors each teach 1 or 2 subjects in their advised class.',
    details: 'Prioritizes/verifies that assigned class advisors are actively teaching between 1 and 2 subjects in their advised section.',
    example: 'If Prof. A advises CSE-D, Prof. A handles 1–2 subjects in CSE-D.',
    categoryLabel: 'Advisor Rule'
  },
  'STF-4': {
    summary: 'Zero teacher clock overlap across all sections, including live Production & sibling drafts.',
    details: 'Compares exact clock intervals across Timing Set 1 & Timing Set 2 so no teacher can be scheduled in two places at the same wall-clock time. Combined classes count as one session.',
    example: 'Set 1 P4 (11:00–11:45) and Set 2 P4 (10:45–11:30) overlap in clock time.',
    categoryLabel: 'Clash Prevention'
  },
  'STF-5': {
    summary: 'Teacher total weekly workload + prep load stays within designation weekly limits.',
    details: 'Sums weekly periods across all classes (counting combined classes once) plus responsibility load and STF-16 prep load, enforcing designation weeklyMax minus responsibilities.',
    example: 'Asst Prof max 24 minus coordinator reduction must stay >= total load.',
    categoryLabel: 'Workload Limits'
  },
  'STF-6': {
    summary: 'Prefers assigning a teacher the same subject across multiple sections.',
    details: 'Preference optimization that clusters parallel sections (e.g., DSA in CSE-A & CSE-B) to the same teacher before adding a new preparation subject.',
    example: 'Teaching DBMS in two sections avoids +1 STF-16 prep load overhead.',
    categoryLabel: 'Preference'
  },
  'STF-7': {
    summary: 'A combined class counts once toward teacher weekly workload, not multiplied by sections.',
    details: 'Ensures teaching a 3-period combined lab for 3 classes counts as 3 periods of teacher workload rather than 9.',
    example: 'P7–P9 OS Lab (CSE-A+B+C) = 3 periods in teacher workload.',
    categoryLabel: 'Workload Accounting'
  },
  'STF-8': {
    summary: 'Enforces daily teaching period cap and max consecutive periods in a row per teacher.',
    details: 'Reads per-day and in-a-row caps from department Workload Policy. Note: a 3-period lab block is always permitted and treated as one continuous stretch.',
    example: 'With perDay=6, inARow=3: no 4 consecutive theory hours without break.',
    categoryLabel: 'Workload Limits'
  },
  'STF-9': {
    summary: 'Institutional responsibilities deduct periods from weekly maximum down to floor load.',
    details: 'Subtracts active responsibility credits (HoD, Coordinator, etc.) from designation weeklyMax without dropping below the designation floor load.',
    example: 'Max 20 with 4h coordinator duty -> effective cap 16 (if floor <= 16).',
    categoryLabel: 'Workload Accounting'
  },
  'STF-10': {
    summary: 'Flags any faculty member whose scheduled + prep total load sits below weekly minimum.',
    details: 'Advisory warning highlighting under-utilized teachers relative to their designation weeklyMin policy.',
    example: 'Total load 8 when designation minimum is 12 raises STF-10 warning.',
    categoryLabel: 'Workload Warning'
  },
  'STF-11': {
    summary: 'Gives priority on hard/core subjects to senior faculty (designation then joining date).',
    details: 'Preference optimization ranking teachers by seniority when restaffing or breaking ties on core subjects.',
    example: 'Professors / senior faculty prioritized for core analytical courses.',
    categoryLabel: 'Preference'
  },
  'STF-12': {
    summary: 'Surfaces teacher unavailable or preferred-slot conflicts as advisory warnings.',
    details: 'Never hard-blocks solver feasibility on personal slot preferences, instead scoring preferred slots higher and warning if unavailable slots were needed.',
    example: 'Placing a slot inside a faculty unavailability window logs STF-12.',
    categoryLabel: 'Preference / Warning'
  },
  'STF-13': {
    summary: 'Fixed activities count in a teacher’s weekly workload only when a teacher is assigned.',
    details: 'Unstaffed activities (e.g., Library with no faculty) add 0 teacher load; staffed activities (e.g., Mentoring) count toward STF-5 & STF-8.',
    example: 'Mentoring assigned to Prof. B adds 1p to Prof. B’s weekly load.',
    categoryLabel: 'Workload Accounting'
  },
  'STF-14': {
    summary: 'Guarantees every faculty member at least one free lunch window each day.',
    details: 'Ensures teachers handling classes across both Timing Set 1 (12:30–13:15 lunch) and Timing Set 2 (13:15–14:00 lunch) keep at least one full lunch break unscheduled every day.',
    example: 'Cannot occupy both Set 2 P6 (12:30–13:15) and Set 1 P6 (13:15–14:00) on Monday.',
    categoryLabel: 'Faculty Welfare'
  },
  'STF-15': {
    summary: 'Balances first period (P1) and last period (P9) fairly across a class’s faculty.',
    details: 'Preference optimization preventing one teacher from repeatedly receiving early-morning P1 or late-afternoon P9 sessions every weekday.',
    example: 'Avoids giving the same faculty P1 four days in a row in the same class.',
    categoryLabel: 'Preference'
  },
  'STF-16': {
    summary: 'Adds +1 prep load for each distinct subject beyond a teacher’s first subject.',
    details: 'Total Load = Teaching Periods + Responsibility Load + max(0, distinctSubjects - 1). Counts theory and lab parts separately (fixed activities excluded).',
    example: '3 distinct subjects totaling 18 periods = 18 + 2 prep = 20 Total Load.',
    categoryLabel: 'Workload Accounting'
  },
  'STF-17': {
    summary: 'Offers each subject first to a teacher who listed it as a strong subject.',
    details: 'Strong subjects come from My Profile (up to 5 per teacher). Load and subject limits still apply. If the strong-subject teacher clashes or cannot fit every period, later attempts staff that subject in the normal order.',
    example: 'Kavitha listed DBMS as a strong subject, so DBMS goes to Kavitha before anyone else with free load.',
    categoryLabel: 'Preference'
  },
  'STF-18': {
    summary: 'Never places a teacher in a slot the HOD approved as unavailable.',
    details: 'Teachers request exact slots in My Profile and the HOD approves them. AutoGen leaves approved slots free for that teacher. A slot marked on one timing set also covers the overlapping period of the other set.',
    example: 'Approved: Tuesday 09:20 to 10:10. No class is placed for that teacher at that time in either set.',
    categoryLabel: 'Faculty Welfare'
  },

  // Halls & Space
  'HALL-1': {
    summary: 'Every placed academic session must be assigned a physical classroom or lab hall.',
    details: 'Requires valid room allocation for all scheduled teaching sessions so timetables never leave rooms blank.',
    example: 'Theory sessions get LH rooms; Lab sessions get Lab halls.',
    categoryLabel: 'Halls & Rooms'
  },
  'HALL-2': {
    summary: 'Zero hall clock overlap: no room can host two classes at the same clock time.',
    details: 'Checks real wall-clock intervals across both timing sets and against live Production + sibling drafts so physical double-booking never happens.',
    example: 'LAB 3 cannot host CSE-D Set 1 P1–P3 while ECE-A uses it at overlapping clock time.',
    categoryLabel: 'Clash Prevention'
  },
  'HALL-3': {
    summary: 'Practical & lab sessions are restricted strictly to registered Lab rooms.',
    details: 'Ensures 3-period labs and blend lab parts are only placed inside Available rooms typed as Lab.',
    example: 'ADSA Lab can be placed in LAB 1–4, never in lecture hall LH-39.',
    categoryLabel: 'Halls & Rooms'
  },
  'HALL-4': {
    summary: 'Combined classes require a hall fitting total enrolled seating (+15 margin) and prefer separate blocks.',
    details: 'Checks real enrolled student count (fallback 60 per class) against room capacity + 15 tolerance. Classes only combine if an eligible hall fits; AutoGen prefers separate building blocks or Hall/Seminar rooms, falling back to a large classroom if busy.',
    example: 'Two 55-student sections (110 total) fit a 100-seat Hall (+15 margin), never a 60-seat classroom.',
    categoryLabel: 'Halls & Rooms'
  },
  'HALL-5': {
    summary: 'Rooms marked Maintenance or Unavailable are excluded from AutoGen placement.',
    details: 'Filters hall candidates dynamically so unavailable rooms are never assigned or suggested.',
    example: 'LAB 2 under maintenance is skipped automatically.',
    categoryLabel: 'Halls & Rooms'
  },
  'HALL-6': {
    summary: 'Theory sessions stay inside the class’s designated home hall unless combined.',
    details: 'Pins regular single & double theory periods to the class home lecture room (exceptions: Labs and Combined classes).',
    example: 'CSE-D home room LH-39 receives all CSE-D theory periods.',
    categoryLabel: 'Halls & Rooms'
  },
  'HALL-7': {
    summary: 'Prefers keeping teachers’ and students’ back-to-back sessions inside the same building.',
    details: 'Preference optimization minimizing both faculty and student transit between distant blocks across consecutive periods.',
    example: 'Adjacent periods for a teacher or class in CSE Block vs Main Block scored favorably.',
    categoryLabel: 'Preference'
  },

  // Completeness & Coordination
  'ROLE-4': {
    summary: 'Service-department slots preserve part structure and let service coordinators staff blanks.',
    details: 'Follows GEN-10 & ROLE-4: AutoGen places periods for service subjects (e.g., Maths/English) using assigned teachers if present or leaves unstaffed cleanly for service coordinator edit.',
    example: 'No fake placeholder teacher is ever invented for unstaffed service courses.',
    categoryLabel: 'Department Roles'
  },
  'ENV-10': {
    summary: 'Checks other departments’ open Development drafts and warns on cross-draft clashes.',
    details: 'Manual drafts only block on Production; ENV-10 surfaces advisory warnings if another open department draft uses the same teacher or hall at the same clock time.',
    example: '“Teacher Ravi also scheduled Mon P3 in ECE open draft.”',
    categoryLabel: 'Cross-Draft Warnings'
  }
};

const GEN_POLICIES = [
  { id: 'GEN-1', level: 'Hard', when: 'both', section: 'general', locked: true, name: 'Writes Only to Development Drafts', summary: 'AutoGen never alters live Production timetables directly.', details: 'Generated Option 1 & Option 2 drafts stay isolated inside AutoGen Studio until you apply your final selection into a Development workspace draft, which then goes through HoD approval (PUB-1).', example: 'Production attendance and student/teacher views remain completely untouched.', categoryLabel: 'AutoGen Safety' },
  { id: 'GEN-4', level: 'Hard', when: 'both', section: 'general', locked: true, name: '2 Distinct Options Per Class (>= 20% Diversity)', summary: 'Generates two distinct valid timetables per class inside isolated draft workspaces.', details: 'Produces Option 1 (lowest violation / highest preference score) and Option 2 (>= 20% different slot arrangement where math allows), both editable inside Timetable Matrix.', example: 'Open Option 1 or Option 2 in Matrix to tweak slots before final Development apply.', categoryLabel: 'AutoGen Output' },
  { id: 'GEN-6', level: 'Hard', when: 'both', section: 'general', locked: true, name: 'Sibling & Production Occupancy Lock', summary: 'Treats Production and sibling class drafts as busy.', details: 'Even when running AutoGen for a Single Class, teachers and halls already occupied by other sections or live Production cannot be double-booked.', example: 'Single-class run on CSE-D works cleanly around CSE-A/B/C timetables.', categoryLabel: 'Occupancy Safety' },
  { id: 'GEN-7', level: 'Hard', when: 'both', section: 'general', locked: true, name: 'Zero Placeholder Teachers or Halls', summary: 'Never invents fake teachers, fake rooms, or illegal overloads.', details: 'If no valid room/teacher/period satisfies hard constraints, AutoGen reports exact unplaced items and shortfalls instead of hiding violations.', example: 'Reports “1 lab unplaced: no Available lab hall free on remaining days”.', categoryLabel: 'Integrity Guarantee' },
  { id: 'GEN-8', level: 'Hard', when: 'both', section: 'general', locked: true, name: 'Draft Allocations Isolated Until Go-Live', summary: 'AutoGen staffing stays in draftAllocations until published.', details: 'Choosing Auto-Assign Staff writes teacher links only inside the workspace draft so live Assignments and Attendance remain unchanged until HoD-approved Go-Live.', example: 'Draft changes preview faculty workload without touching Production.', categoryLabel: 'Staffing Isolation' },
  { id: 'GEN-9', level: 'Hard', when: 'both', section: 'general', locked: true, name: 'Pinned Slots Never Moved', summary: 'Respects every coordinator pin and fixed activity.', details: 'Both Overwrite and Fix strategies freeze pinned cells at their exact day, period, subject, teacher, and hall.', example: 'Pinned Placement/Library hours stay fixed in every candidate.', categoryLabel: 'Pins Preservation' }
];

function enrichRuleEntry(baseDef, locked, rulebookRules = null) {
  const id = baseDef.id;
  const meta = RULE_DETAILS[id] || {};
  const rbActive = (rulebookRules && Object.prototype.hasOwnProperty.call(rulebookRules, id))
    ? Boolean(rulebookRules[id])
    : (id !== 'TIM-9');
  const effectiveLocked = Boolean(locked) && rbActive && (!rulebookRules || rulebookRules['GEN-5'] !== false);
  return {
    id,
    name: baseDef.name || id,
    level: baseDef.level || 'Hard',
    section: baseDef.section || 'general',
    when: baseDef.when || 'both',
    locked: effectiveLocked,
    rulebookEnabled: rbActive,
    summary: meta.summary || baseDef.name || id,
    details: meta.details || meta.summary || baseDef.name || id,
    example: meta.example || '',
    categoryLabel: meta.categoryLabel || baseDef.section || 'General',
    enforcement: effectiveLocked
      ? (CORE_INVARIANT_SET.has(id) ? 'Core Engine Invariant (Always On)' : 'Mandatory GEN-5 Gate (Always On)')
      : (!rbActive
        ? 'Turned OFF in Timetable Rule Book'
        : (baseDef.level === 'Preference' ? 'Optional Preference Rule' : (baseDef.level === 'Warning' ? 'Optional Advisory Check' : 'Optional Hard Rule')))
  };
}

/**
 * Returns full structured condition catalog including rulebook hover explanations for Step 3 UI.
 */
function describeConditions(rulebookRules = null) {
  const defs = TTRules.RULE_DEFS || {};
  const mapEntry = (id, locked) => enrichRuleEntry(defs[id] || { id }, locked, rulebookRules);
  return {
    locked: AutoGenShared.LOCKED_CONDITION_IDS.map(id => mapEntry(id, true)),
    selectable: AutoGenShared.SELECTABLE_CONDITION_IDS.map(id => mapEntry(id, false)),
    invariants: AutoGenShared.CORE_INVARIANT_CONDITION_IDS.map(id => mapEntry(id, true)),
    policies: GEN_POLICIES.map(p => ({
      ...p,
      rulebookEnabled: rulebookRules && Object.prototype.hasOwnProperty.call(rulebookRules, p.id) ? Boolean(rulebookRules[p.id]) : true,
      enforcement: 'AutoGen Architecture Guarantee'
    }))
  };
}

/**
 * Normalizes requested condition IDs into an effective ConditionPolicy object backed by Rule Book toggles.
 */
function buildConditionPolicy(selectedConditions = [], rulebookRules = null) {
  const rb = rulebookRules && typeof rulebookRules === 'object' ? rulebookRules : null;
  const gen5Disabled = Boolean(rb && rb['GEN-5'] === false);
  const gen2Disabled = Boolean(rb && rb['GEN-2'] === false);
  const isOptInRule = (id) => id === 'TIM-9';

  const rawSelected = Array.isArray(selectedConditions) ? selectedConditions.map(x => String(x || '').trim().toUpperCase()) : [];
  const rawSet = new Set(rawSelected);

  let normalizedConditions = AutoGenShared.normalizeConditions(rawSelected);
  if (gen5Disabled) {
    normalizedConditions = normalizedConditions.filter(id => !LOCKED_SET.has(id) || rawSet.has(id));
  }
  if (rb) {
    // Enable TIM-9 automatically if turned ON in the Rule Book
    for (const optId of ['TIM-9']) {
      if (rb[optId] === true && !normalizedConditions.includes(optId)) {
        normalizedConditions.push(optId);
      }
    }
    // Any rule whose Rule Book flag is false disables it unless it is an opt-in rule explicitly chosen in this run's conditions
    normalizedConditions = normalizedConditions.filter(id => {
      if (!Object.prototype.hasOwnProperty.call(rb, id)) return true;
      if (rb[id] !== false) return true;
      return isOptInRule(id) && rawSet.has(id);
    });
  }

  const disabledSelectable = AutoGenShared.SELECTABLE_CONDITION_IDS.filter(
    id => !normalizedConditions.includes(id)
  );
  const enabledSet = new Set([
    ...normalizedConditions,
    ...AutoGenShared.CORE_INVARIANT_CONDITION_IDS
  ]);

  const decide = (id) => {
    const isOptIn = isOptInRule(id);
    if (rb && Object.prototype.hasOwnProperty.call(rb, id) && rb[id] === false) return isOptIn && rawSet.has(id);
    if (rb && isOptIn && rb[id] === true) return true;
    if (LOCKED_SET.has(id)) return !gen5Disabled || enabledSet.has(id);
    return CORE_INVARIANT_SET.has(id) || !SELECTABLE_SET.has(id) || enabledSet.has(id);
  };
  const decided = new Map(); // the solver asks the same questions millions of times

  return {
    normalizedConditions,
    rulebookRules: rb,
    disabledSelectable,
    isRelaxed: disabledSelectable.length > 0 || gen2Disabled || gen5Disabled,
    isEnabled(ruleId) {
      let on = decided.get(ruleId);
      if (on === undefined) decided.set(ruleId, on = decide(String(ruleId || '').trim().toUpperCase()));
      return on;
    },
    isRuleChecked(ruleId) {
      return this.isEnabled(ruleId);
    }
  };
}

/**
 * Filters raw TTRules findings by active ConditionPolicy & optional target class scope.
 */
function filterEvaluation(evaluation, policy, targetClassIds = null) {
  const targetSet = Array.isArray(targetClassIds) && targetClassIds.length
    ? new Set(targetClassIds.map(String))
    : null;

  const keepFinding = (f) => {
    if (!f) return false;
    if (!policy.isEnabled(f.id)) return false;
    if (!targetSet) return true;
    const d = f.details || {};
    if (d.classId && !targetSet.has(String(d.classId))) return false;
    return true;
  };

  const hardBlocks = (evaluation?.hardBlocks || []).filter(keepFinding);
  const warnings = (evaluation?.warnings || []).filter(keepFinding);
  const preferences = (evaluation?.preferences || []).filter(keepFinding);

  return {
    ok: hardBlocks.length === 0,
    hardBlocks,
    warnings,
    preferences,
    all: [...hardBlocks, ...warnings, ...preferences]
  };
}

module.exports = {
  AUTOGEN_STEPS: AutoGenShared.AUTOGEN_STEPS,
  LOCKED_CONDITION_IDS: AutoGenShared.LOCKED_CONDITION_IDS,
  SELECTABLE_CONDITION_IDS: AutoGenShared.SELECTABLE_CONDITION_IDS,
  CORE_INVARIANT_CONDITION_IDS: AutoGenShared.CORE_INVARIANT_CONDITION_IDS,
  TIME_BUDGETS: AutoGenShared.TIME_BUDGETS,
  TIME_BUDGET_MS_MAP: AutoGenShared.TIME_BUDGET_MS_MAP,
  RULE_DETAILS,
  GEN_POLICIES,
  describeConditions,
  buildConditionPolicy,
  filterEvaluation
};
