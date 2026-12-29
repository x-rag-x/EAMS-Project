const mongoose = require('mongoose');
const { Schema } = mongoose;

/**
 * GridSlotSchema: Canonical slot shape across workspaces and commits
 */
const GridSlotSchema = new Schema({
  day:                { type: String, required: true, maxlength: 64, trim: true },
  period:             { type: Number, required: true },
  span:               { type: Number, default: 1 },
  spanRootPeriod:     { type: Number, default: null },
  spanIndex:          { type: Number, default: 0 },
  isSpanContinuation: { type: Boolean, default: false },
  subject:            { type: String, default: '', maxlength: 120, trim: true },
  subjectId:          { type: Schema.Types.ObjectId, ref: 'Subject', default: null },
  subjectCode:        { type: String, default: '', maxlength: 64, trim: true, match: /^(?:$|[A-Za-z0-9._:/ -]+)$/ },
  shortName:          { type: String, default: '', maxlength: 64, trim: true },
  teacher:            { type: String, default: '', maxlength: 120, trim: true },
  teacherId:          { type: Schema.Types.ObjectId, ref: 'Teacher', default: null },
  teacherTrackId:     { type: String, default: '', maxlength: 64, trim: true },
  room:               { type: String, default: '', maxlength: 64, trim: true },
  roomId:             { type: Schema.Types.ObjectId, ref: 'Room', default: null },
  kind:               { type: String, enum: ['single', 'double', 'lab', 'combined', 'activity', null], default: null, maxlength: 64, trim: true },
  pinned:             { type: Boolean, default: false },
  part:               { type: String, enum: ['single', 'theory', 'lab', null], default: null, maxlength: 64, trim: true },
  isLab:              { type: Boolean, default: false },
  type:               { type: String, default: 'Theory', maxlength: 64, trim: true },
  combinedWith:       [{ type: String, maxlength: 500, trim: true }],
  combinedGroupId:    { type: Schema.Types.ObjectId, default: null },
  reservedForDeptId:  { type: Schema.Types.ObjectId, ref: 'Department', default: null },
  reservedLabel:      { type: String, default: '', maxlength: 120, trim: true },
  state:              { type: String, default: '', maxlength: 64, trim: true },
  activityId:         { type: Schema.Types.ObjectId, ref: 'SpecialActivity', default: null },
  activityLabel:      { type: String, default: '', maxlength: 120, trim: true },
  primaryClassId:     { type: Schema.Types.ObjectId, ref: 'Class', default: null },
  primaryClassName:   { type: String, default: '', maxlength: 120, trim: true },
  note:               { type: String, default: '', maxlength: 2000, trim: true }
}, { _id: false });

// ── TimetableWorkspace: Workspace Definition ──
const TimetableWorkspaceSchema = new Schema({
  trackId:       { type: String, required: true, unique: true, trim: true, maxlength: 64 }, // e.g. TR-WKSP-0001
  name:          { type: String, required: true, trim: true, maxlength: 120 },
  slug:          { type: String, required: true, trim: true, lowercase: true, maxlength: 64 },
  deptId:        { type: Schema.Types.ObjectId, ref: 'Department', required: true },
  deptName:      { type: String, default: '', maxlength: 64, trim: true },
  ownerId:       { type: Schema.Types.ObjectId, ref: 'Teacher', required: true },
  ownerName:     { type: String, default: '', maxlength: 120, trim: true },
  academicYear:  { type: String, default: '', maxlength: 64, trim: true },
  semester:      { type: Schema.Types.Mixed, default: 'Odd' },
  // Only on the workspace of a coming semester (services/terms/target.js). The normal one is for the running semester.
  targetTerm: {
    academicYear: { type: String, default: '', maxlength: 64, trim: true },
    half:         { type: String, enum: ['Odd', 'Even', ''], default: '', maxlength: 8 }
  },
  label:         { type: String, default: '', maxlength: 120, trim: true },
  status:        { type: String, enum: ['open', 'archived'], default: 'open', maxlength: 64, trim: true },
  isAutogenOnly: { type: Boolean, default: false },
  isDefault:     { type: Boolean, default: false }, // the department's main Development drafts (one per department)
  autogenMeta: {
    runId:               { type: Schema.Types.ObjectId, ref: 'AutoGenRun', default: null },
    runTrackId:          { type: String, default: '', maxlength: 64, trim: true },
    optionNumber:        { type: Number, enum: [1, 2, null], default: null },
    targetWorkspaceId:   { type: Schema.Types.ObjectId, ref: 'TimetableWorkspace', default: null },
    targetWorkspaceName: { type: String, default: '', maxlength: 120, trim: true },
    scope:               { type: String, default: '', maxlength: 32, trim: true },
    strategy:            { type: String, default: '', maxlength: 32, trim: true }
  },
  classIds:      [{ type: Schema.Types.ObjectId, ref: 'Class' }],
  forkedFrom: {
    kind:        { type: String, enum: ['production', 'workspace'], default: 'production', maxlength: 64, trim: true },
    workspaceId: { type: Schema.Types.ObjectId, ref: 'TimetableWorkspace', default: null },
    atTrackId:   { type: String, default: null, maxlength: 64, trim: true }
  },
  collaborators: { type: [{
    teacherId:   { type: Schema.Types.ObjectId, ref: 'Teacher', required: true },
    teacherName: { type: String, default: '', maxlength: 120, trim: true },
    role:        { type: String, enum: ['editor', 'viewer'], default: 'editor', maxlength: 64, trim: true },
    addedBy:     { type: Schema.Types.ObjectId, ref: 'User' },
    addedAt:     { type: Date, default: Date.now }
  }], validate: { validator: v => !Array.isArray(v) || v.length <= 200, message: 'collaborators exceeds max length 200' } },
  versionBucketMinutes: { type: Number, enum: [5, 10, 15, 30, 60], default: 30 },
  seq:           { type: Number, default: 0 },
  draftAllocations: { type: [Schema.Types.Mixed], default: [] },
  pendingClassMeta: {
    type: [{
      classId:                       { type: Schema.Types.ObjectId, ref: 'Class', required: true },
      advisorTeacherId:              { type: Schema.Types.ObjectId, ref: 'Teacher', default: null },
      advisorTeacherName:            { type: String, default: '', maxlength: 120, trim: true },
      advisorTeacherTrackId:         { type: String, default: '', maxlength: 64, trim: true },
      hasAdvisorChange:              { type: Boolean, default: false },
      secondaryAdvisorTeacherId:     { type: Schema.Types.ObjectId, ref: 'Teacher', default: null },
      secondaryAdvisorTeacherName:   { type: String, default: '', maxlength: 120, trim: true },
      secondaryAdvisorTeacherTrackId:{ type: String, default: '', maxlength: 64, trim: true },
      hasSecondaryAdvisorChange:     { type: Boolean, default: false },
      roomId:                        { type: Schema.Types.ObjectId, ref: 'Room', default: null },
      hallNo:                        { type: String, default: '', maxlength: 64, trim: true },
      hasRoomChange:                 { type: Boolean, default: false },
      updatedBy:                     { type: Schema.Types.ObjectId, ref: 'User', default: null },
      updatedByName:                 { type: String, default: '', maxlength: 120, trim: true },
      updatedAt:                     { type: Date, default: Date.now }
    }],
    default: [],
    validate: { validator: v => !Array.isArray(v) || v.length <= 200, message: 'pendingClassMeta exceeds max length 200' }
  },
  lastActivityAt:{ type: Date, default: Date.now },
  createdBy:     { type: Schema.Types.ObjectId, ref: 'User' },
  archivedAt:    { type: Date, default: null },
  archivedBy:    { type: Schema.Types.ObjectId, ref: 'User', default: null }
}, { timestamps: true });

TimetableWorkspaceSchema.index({ deptId: 1, slug: 1 }, { unique: true });
TimetableWorkspaceSchema.index({ deptId: 1, status: 1 });
TimetableWorkspaceSchema.index({ deptId: 1, isAutogenOnly: 1, status: 1 });
TimetableWorkspaceSchema.index({ deptId: 1, isDefault: 1 }, { unique: true, partialFilterExpression: { isDefault: true } });
// One workspace per department for each coming semester
TimetableWorkspaceSchema.index({ deptId: 1, 'targetTerm.academicYear': 1, 'targetTerm.half': 1 }, { unique: true, name: 'one_workspace_per_term', partialFilterExpression: { 'targetTerm.half': { $gt: '' }, status: 'open', isAutogenOnly: false } });
TimetableWorkspaceSchema.index({ ownerId: 1, status: 1 });
TimetableWorkspaceSchema.index({ 'collaborators.teacherId': 1 });

// ── WorkspaceClassDraft: Per-Class Working Grid in Workspace ──
const WorkspaceClassDraftSchema = new Schema({
  workspaceId:       { type: Schema.Types.ObjectId, ref: 'TimetableWorkspace', required: true },
  classId:           { type: Schema.Types.ObjectId, ref: 'Class', required: true },
  className:         { type: String, default: '', maxlength: 120, trim: true },
  trackId:           { type: String, default: null, maxlength: 64, trim: true }, // e.g. TR-DDTT-0001
  startedEmpty:      { type: Boolean, default: false }, // created empty (services/devDrafts.js isPristineDraft)
  termId:            { type: String, default: null, maxlength: 64, trim: true }, // the coming semester it is for; null for the running one
  grid:              { type: [GridSlotSchema], validate: { validator: v => !Array.isArray(v) || v.length <= 2000, message: 'grid exceeds max length 2000' } },
  baseTrackId:       { type: String, default: null, maxlength: 64, trim: true },
  baseSeq:           { type: Number, default: 0 },
  slotRevs:          { type: Schema.Types.Mixed, default: {} },
  seq:               { type: Number, default: 0 },
  revision:          { type: Number, default: 1 },
  draftAllocations:  { type: [Schema.Types.Mixed], default: [] },
  state:             { type: String, enum: ['editing', 'submitted', 'approved', 'committed', 'rejected', 'deployed'], default: 'editing', maxlength: 64, trim: true },
  submittedTrackId:  { type: String, default: null, maxlength: 64, trim: true },
  updatedBy:         { type: Schema.Types.ObjectId, ref: 'User', default: null },
  updatedByName:     { type: String, default: '', maxlength: 64, trim: true }
}, { timestamps: true });

WorkspaceClassDraftSchema.index({ workspaceId: 1, classId: 1 }, { unique: true });
WorkspaceClassDraftSchema.index({ classId: 1 });
WorkspaceClassDraftSchema.index({ termId: 1 }, { partialFilterExpression: { termId: { $type: 'string' } } });
WorkspaceClassDraftSchema.index({ trackId: 1 }, { unique: true, partialFilterExpression: { trackId: { $type: 'string' } } });

// ── WorkspaceDraftCopy: a main Development draft set aside when a new one took its place ──
const WorkspaceDraftCopySchema = new Schema({
  trackId:           { type: String, required: true, unique: true, trim: true, maxlength: 64 }, // the id it had as main draft
  workspaceId:       { type: Schema.Types.ObjectId, ref: 'TimetableWorkspace', required: true },
  classId:           { type: Schema.Types.ObjectId, ref: 'Class', required: true },
  className:         { type: String, default: '', maxlength: 120, trim: true },
  grid:              { type: [GridSlotSchema], validate: { validator: v => !Array.isArray(v) || v.length <= 2000, message: 'grid exceeds max length 2000' } },
  baseTrackId:       { type: String, default: null, maxlength: 64, trim: true },
  baseSeq:           { type: Number, default: 0 },
  draftAllocations:  { type: [Schema.Types.Mixed], default: [] },
  reason:            { type: String, default: '', maxlength: 200, trim: true },
  savedBy:           { type: Schema.Types.ObjectId, ref: 'User', default: null },
  savedByName:       { type: String, default: '', maxlength: 120, trim: true }
}, { timestamps: true });

WorkspaceDraftCopySchema.index({ workspaceId: 1, classId: 1, createdAt: -1 });

// ── WorkspaceCheckpoint: Development Snapshot Point ──
const WorkspaceCheckpointSchema = new Schema({
  workspaceId: { type: Schema.Types.ObjectId, ref: 'TimetableWorkspace', required: true },
  seq:         { type: Number, required: true },
  name:        { type: String, required: true, trim: true, maxlength: 120 },
  note:        { type: String, default: '', trim: true, maxlength: 2000 },
  kind:        { type: String, enum: ['checkpoint', 'pre-merge', 'restore', 'submit'], default: 'checkpoint', maxlength: 64, trim: true },
  classes: { type: [{
    classId:   { type: Schema.Types.ObjectId, ref: 'Class', required: true },
    className: { type: String, default: '', maxlength: 120, trim: true },
    grid:      { type: [GridSlotSchema], validate: { validator: v => !Array.isArray(v) || v.length <= 2000, message: 'grid exceeds max length 2000' } },
    stats: {
      slots:    { type: Number, default: 0 },
      added:    { type: Number, default: 0 },
      modified: { type: Number, default: 0 },
      removed:  { type: Number, default: 0 }
    }
  }], validate: { validator: v => !Array.isArray(v) || v.length <= 2000, message: 'classes exceeds max length 2000' } },
  author: {
    id:        { type: Schema.Types.ObjectId, ref: 'User', default: null },
    name:      { type: String, default: '', maxlength: 120, trim: true }
  },
  createdAt:   { type: Date, default: Date.now }
}, { timestamps: true });

WorkspaceCheckpointSchema.index({ workspaceId: 1, seq: -1 });

// ── WorkspaceShare: Cross-Department & Multi-Role Collaborator Share ──
const WorkspaceShareSchema = new Schema({
  workspaceId:    { type: Schema.Types.ObjectId, ref: 'TimetableWorkspace', required: function() { return this.scope !== 'production'; }, default: null },
  scope:          { type: String, enum: ['workspace', 'draft', 'class', 'classes', 'whole', 'fill-in', 'production'], default: 'workspace', maxlength: 64, trim: true },
  draftId:        { type: Schema.Types.ObjectId, ref: 'TimetableDraft', default: null },
  classId:        { type: Schema.Types.ObjectId, ref: 'Class', default: null }, // legacy or single
  classIds:       [{ type: Schema.Types.ObjectId, ref: 'Class' }],
  scopeClassIds:  [{ type: Schema.Types.ObjectId, ref: 'Class' }],
  toDeptId:       { type: Schema.Types.ObjectId, ref: 'Department', default: null },
  toDeptName:     { type: String, default: '', maxlength: 64, trim: true },
  userId:         { type: Schema.Types.ObjectId, ref: 'User', default: null },
  userName:       { type: String, default: '', maxlength: 120, trim: true },
  userDeptId:     { type: Schema.Types.ObjectId, ref: 'Department', default: null },
  level:          { type: String, enum: ['view', 'comment', 'fill', 'edit', 'viewer', 'commenter', 'editor'], default: 'viewer', maxlength: 64, trim: true },
  editorMode:     { type: String, enum: ['full', 'fill'], default: 'full', maxlength: 64, trim: true },
  kind:           { type: String, enum: ['manual', 'auto-supporting', 'approval-hod'], default: 'manual', maxlength: 64, trim: true },
  fill: {
    staff:        { type: Boolean, default: true },
    subject:      { type: Boolean, default: true },
    room:         { type: Boolean, default: false },
    assignStaff:  { type: Boolean, default: true },
    assignSubject:{ type: Boolean, default: true },
    assignRoom:   { type: Boolean, default: false }
  },
  source:         { type: String, enum: ['direct', 'link', 'request', 'submit'], default: 'direct', maxlength: 64, trim: true },
  status:         { type: String, enum: ['active', 'done', 'revoked', 'expired'], default: 'active', maxlength: 64, trim: true },
  expiresAt:      { type: Date, default: null },
  endsAt:         { type: Date, default: null },
  sharedBy: {
    id:           { type: Schema.Types.ObjectId, ref: 'User', default: null },
    name:         { type: String, default: '', maxlength: 120, trim: true }
  },
  sharedAt:       { type: Date, default: Date.now },
  levelChangedAt: { type: Date, default: null },
  doneAt:         { type: Date, default: null },
  revokedAt:      { type: Date, default: null },
  shareCode:      { type: String, default: '', trim: true, maxlength: 64 },
  note:           { type: String, default: '', trim: true, maxlength: 2000 }
}, { timestamps: true });

WorkspaceShareSchema.index({ workspaceId: 1, toDeptId: 1, status: 1 });
WorkspaceShareSchema.index({ toDeptId: 1, status: 1 });
WorkspaceShareSchema.index({ workspaceId: 1, userId: 1, status: 1 });
WorkspaceShareSchema.index({ userId: 1, status: 1 });
WorkspaceShareSchema.index({ status: 1, expiresAt: 1 });
WorkspaceShareSchema.index({ shareCode: 1 }, { sparse: true });

// ── TimetableUserState: Replaces localStorage / sessionStorage for Timetable State ──
const TimetableUserStateSchema = new Schema({
  userId:            { type: Schema.Types.ObjectId, ref: 'User', required: true, unique: true },
  env:               { type: String, enum: ['production', 'development'], default: 'production', maxlength: 64, trim: true },
  activeWorkspaceId: { type: Schema.Types.ObjectId, ref: 'TimetableWorkspace', default: null },
  openTabs: { type: [{
    id:              { type: String, required: true, maxlength: 64, trim: true },
    title:           { type: String, default: '', maxlength: 120, trim: true },
    sectionName:     { type: String, default: '', maxlength: 120, trim: true },
    viewType:        { type: String, default: 'section', maxlength: 64, trim: true },
    classId:         { type: Schema.Types.Mixed, default: null },
    viewParams:      { type: Schema.Types.Mixed, default: {} },
    mode:            { type: String, default: 'production', maxlength: 64, trim: true }
  }], validate: { validator: v => !Array.isArray(v) || v.length <= 200, message: 'openTabs exceeds max length 200' } },
  prefs: {
    freezePanes:     { type: Boolean, default: true }
  }
}, { timestamps: true });

// userId index is declared unique on field definition above


// ── TimetableDraft: Named scenario draft within a Development Workspace ──
const TimetableDraftSchema = new Schema({
  trackId:       { type: String, required: true, unique: true, trim: true, maxlength: 64 }, // e.g. DR-2026-000001 or TR-DR-0004
  urlCode:       { type: String, default: '', maxlength: 2048, trim: true },
  workspaceId:   { type: Schema.Types.ObjectId, ref: 'TimetableWorkspace', required: true, index: true },
  name:          { type: String, required: true, trim: true, maxlength: 120 },
  classIds:      [{ type: Schema.Types.ObjectId, ref: 'Class' }],
  state:         { type: String, enum: ['editing', 'submitted', 'approved', 'deployed', 'archived'], default: 'editing', maxlength: 64, trim: true },
  seq:           { type: Number, default: 0 },
  lastEditAt:    { type: Date, default: Date.now },
  lastEditBy:    { type: Schema.Types.ObjectId, ref: 'User' },
  versionCount:  { type: Number, default: 0 },
  createdBy:     { type: Schema.Types.ObjectId, ref: 'User' }
}, { timestamps: true });

TimetableDraftSchema.index({ workspaceId: 1, seq: -1 });

// ── DraftOp: Append-only granular cell operation log ──
const DraftOpSchema = new Schema({
  draftId:     { type: Schema.Types.ObjectId, required: true, index: true },
  workspaceId: { type: Schema.Types.ObjectId, ref: 'TimetableWorkspace', default: null, index: true },
  classId:     { type: Schema.Types.ObjectId, ref: 'Class', default: null },
  seq:         { type: Number, required: true },
  slotKey:     { type: String, default: '', maxlength: 64, trim: true }, // e.g. 'Monday_1'
  type:        { type: String, enum: ['slot.set', 'slot.clear', 'slot.move', 'slot.swap', 'slot.span', 'slot.pin', 'slot.comment', 'comment.add', 'comment.resolve', 'class.add', 'class.remove', 'autogen', 'autogen.option', 'autogen.clash_resolve', 'autogen.apply', 'restore', 'merge', 'import'], required: true, maxlength: 64, trim: true },
  actionLabel: { type: String, default: '', maxlength: 200, trim: true },
  meta:        { type: Schema.Types.Mixed, default: null },
  before:      { type: Schema.Types.Mixed, default: null },
  after:       { type: Schema.Types.Mixed, default: null },
  userId:      { type: Schema.Types.ObjectId, ref: 'User', required: true },
  userName:    { type: String, default: '', maxlength: 120, trim: true },
  deviceId:    { type: String, default: '', maxlength: 64, trim: true },
  clientOpId:  { type: String, required: true, maxlength: 64, trim: true }, // ULID from client
  editedAt:    { type: Date, required: true },
  receivedAt:  { type: Date, default: Date.now },
  groupId:     { type: String, default: null, maxlength: 64, trim: true },       // actions of one user step (one save in the page)
  kind:        { type: String, enum: ['edit', 'undo', 'redo'], default: 'edit', maxlength: 64, trim: true },
  revertsGroup:{ type: String, default: null, maxlength: 64, trim: true },       // for undo/redo: the step it undoes or redoes
  replaced:    { type: [Schema.Types.Mixed], default: [] }, // sessions this action displaced (so undo can bring them back)
  offline:     { type: Boolean, default: false },
  expiresAt:   { type: Date, default: null }
}, { timestamps: true });

DraftOpSchema.index({ draftId: 1, clientOpId: 1 }, { unique: true });
DraftOpSchema.index({ draftId: 1, seq: -1 });
DraftOpSchema.index({ draftId: 1, classId: 1, slotKey: 1, seq: -1 });
DraftOpSchema.index({ expiresAt: 1 }, { expireAfterSeconds: 0 });

// ── DraftVersion: 30-Minute IST Time Bucket Version (20-day TTL unless permanently saved) ──
const DraftVersionSchema = new Schema({
  draftId:     { type: Schema.Types.ObjectId, required: true, index: true },
  workspaceId: { type: Schema.Types.ObjectId, ref: 'TimetableWorkspace', default: null },
  ownerUserId: { type: Schema.Types.ObjectId, ref: 'User', default: null },
  bucketKey:   { type: String, required: true, maxlength: 64, trim: true }, // e.g. '2026-10-31T16:00'
  startedAt:   { type: Date, required: true },
  endedAt:     { type: Date, required: true },
  firstSeq:    { type: Number, required: true },
  lastSeq:     { type: Number, required: true },
  opCount:     { type: Number, default: 0 },
  status:      { type: String, enum: ['open', 'closed'], default: 'open', maxlength: 64, trim: true },
  authors: { type: [{
    userId:    { type: Schema.Types.ObjectId, ref: 'User' },
    name:      { type: String, default: '', maxlength: 120, trim: true }
  }], validate: { validator: v => !Array.isArray(v) || v.length <= 200, message: 'authors exceeds max length 200' } },
  classIds:    [{ type: Schema.Types.ObjectId, ref: 'Class' }],
  stats: {
    added:     { type: Number, default: 0 },
    changed:   { type: Number, default: 0 },
    removed:   { type: Number, default: 0 },
    moved:     { type: Number, default: 0 },
    comments:  { type: Number, default: 0 },
    autogen:   { type: Number, default: 0 }
  },
  endSnapshot: { type: Schema.Types.Mixed, default: {} }, // { [classId]: [GridSlot] }
  pinned:      { type: Boolean, default: false },
  savedAt:     { type: Date, default: null },
  savedBy:     { type: Schema.Types.ObjectId, ref: 'User', default: null },
  savedByName: { type: String, default: '', maxlength: 120, trim: true },
  expiresAt:   { type: Date, default: () => new Date(Date.now() + 20 * 24 * 60 * 60 * 1000) },
  label:       { type: String, default: '', maxlength: 120, trim: true },
  source:      { type: String, enum: ['auto', 'manual', 'autogen', 'restore', 'merge', 'comment', 'move'], default: 'auto', maxlength: 64, trim: true },
  late:        { type: Boolean, default: false }
}, { timestamps: true });

DraftVersionSchema.index({ draftId: 1, bucketKey: 1, source: 1 });
DraftVersionSchema.index({ draftId: 1, startedAt: -1 });
DraftVersionSchema.index({ draftId: 1, ownerUserId: 1, status: 1 });
DraftVersionSchema.index({ expiresAt: 1 }, { expireAfterSeconds: 0 });

// ── WorkspaceLink: Shareable Cryptographic URL State ──
const WorkspaceLinkSchema = new Schema({
  workspaceId:    { type: Schema.Types.ObjectId, ref: 'TimetableWorkspace', required: true },
  scope:          { type: String, enum: ['workspace', 'draft'], default: 'workspace', maxlength: 64, trim: true },
  draftId:        { type: Schema.Types.ObjectId, ref: 'TimetableDraft', default: null },
  level:          { type: String, enum: ['viewer', 'commenter', 'editor'], default: 'viewer', maxlength: 64, trim: true },
  enabled:        { type: Boolean, default: false },
  requireApproval:{ type: Boolean, default: false }, // ALWAYS true for level='editor'
  code:           { type: String, default: '', index: true, maxlength: 64, trim: true, match: /^(?:$|[A-Za-z0-9._:/ -]+)$/ },
  epoch:          { type: Number, default: 0 },
  expiresAt:      { type: Date, default: null },
  createdBy:      { type: Schema.Types.ObjectId, ref: 'User' }
}, { timestamps: true });

WorkspaceLinkSchema.index({ workspaceId: 1, scope: 1, draftId: 1 });

// ── WorkspaceAccessRequest: Pending Approval Queue ──
const WorkspaceAccessRequestSchema = new Schema({
  workspaceId:    { type: Schema.Types.ObjectId, ref: 'TimetableWorkspace', required: true },
  draftId:        { type: Schema.Types.ObjectId, ref: 'TimetableDraft', default: null },
  requesterId:    { type: Schema.Types.ObjectId, ref: 'User', required: true },
  requesterName:  { type: String, required: true, maxlength: 120, trim: true },
  requestedLevel: { type: String, enum: ['viewer', 'commenter', 'editor'], required: true, maxlength: 64, trim: true },
  expiresAt:      { type: Date, default: null },
  endsAt:         { type: Date, default: null },
  via:            { type: String, enum: ['link', 'manual'], default: 'link', maxlength: 64, trim: true },
  status:         { type: String, enum: ['pending', 'approved', 'declined', 'expired'], default: 'pending', maxlength: 64, trim: true },
  decidedBy:      { type: Schema.Types.ObjectId, ref: 'User', default: null },
  decidedAt:      { type: Date, default: null },
  note:           { type: String, default: '', maxlength: 2000, trim: true }
}, { timestamps: true });

WorkspaceAccessRequestSchema.index({ workspaceId: 1, requesterId: 1, status: 1 });

// ── WorkspaceComment: Threaded Comments ──
const WorkspaceCommentSchema = new Schema({
  workspaceId:    { type: Schema.Types.ObjectId, ref: 'TimetableWorkspace', required: true, index: true },
  draftId:        { type: Schema.Types.ObjectId, ref: 'TimetableDraft', default: null },
  anchor: {
    type:         { type: String, enum: ['slot', 'class', 'workspace'], required: true, maxlength: 64, trim: true },
    classId:      { type: Schema.Types.ObjectId, ref: 'Class', default: null },
    slotKey:      { type: String, default: '', maxlength: 64, trim: true },
    slotHash:     { type: String, default: '', maxlength: 256 },
    headTrackId:  { type: String, default: '', maxlength: 64, trim: true }
  },
  threadId:       { type: Schema.Types.ObjectId, default: null },
  parentId:       { type: Schema.Types.ObjectId, default: null },
  body:           { type: String, required: true, maxlength: 1000, trim: true },
  authorId:       { type: Schema.Types.ObjectId, ref: 'User', required: true },
  authorName:     { type: String, required: true, maxlength: 120, trim: true },
  mentions:       [{ type: Schema.Types.ObjectId, ref: 'User' }],
  status:         { type: String, enum: ['open', 'resolved'], default: 'open', maxlength: 64, trim: true },
  resolvedBy:     { type: Schema.Types.ObjectId, ref: 'User', default: null },
  resolvedAt:     { type: Date, default: null }
}, { timestamps: true });

WorkspaceCommentSchema.index({ workspaceId: 1, 'anchor.classId': 1, 'anchor.slotKey': 1 });

module.exports = {
  GridSlotSchema,
  TimetableWorkspace:     mongoose.model('TimetableWorkspace', TimetableWorkspaceSchema),
  WorkspaceClassDraft:    mongoose.model('WorkspaceClassDraft', WorkspaceClassDraftSchema),
  WorkspaceDraftCopy:     mongoose.model('WorkspaceDraftCopy', WorkspaceDraftCopySchema),
  WorkspaceCheckpoint:    mongoose.model('WorkspaceCheckpoint', WorkspaceCheckpointSchema),
  WorkspaceShare:         mongoose.model('WorkspaceShare', WorkspaceShareSchema),
  TimetableUserState:     mongoose.model('TimetableUserState', TimetableUserStateSchema),
  TimetableDraft:         mongoose.model('TimetableDraft', TimetableDraftSchema),
  DraftOp:                mongoose.model('DraftOp', DraftOpSchema),
  DraftVersion:           mongoose.model('DraftVersion', DraftVersionSchema),
  WorkspaceLink:          mongoose.model('WorkspaceLink', WorkspaceLinkSchema),
  WorkspaceAccessRequest: mongoose.model('WorkspaceAccessRequest', WorkspaceAccessRequestSchema),
  WorkspaceComment:       mongoose.model('WorkspaceComment', WorkspaceCommentSchema)
};
