const mongoose = require('mongoose');
const modelHooks = require('../utils/modelHooks');
const { forget } = require('../utils/registerSums');

const ClassAttendanceSchema = new mongoose.Schema({
    batch: { type: String, required: true, maxlength: 64, trim: true },
    year: { type: Number, required: true },
    sem: { type: Number, required: true },
    classId: { type: String, required: true, maxlength: 64, trim: true },
    departmentCode: { type: String, required: true, maxlength: 64, trim: true, match: /^(?:$|[A-Za-z0-9._:/ -]+)$/ },
    // The term of the class date (services/terms/termOf.js). Null only while the batch has no terms.
    termId: { type: String, default: null, maxlength: 64, trim: true },
    date: { type: Date, required: true },
    periods: { type: [{
        periodNumber: { type: Number },
        periodNumbers: { type: [Number], required: true },
        sessionId: { type: mongoose.Schema.Types.ObjectId, ref: 'ClassSession', default: null },
        slotKey: { type: String, default: '', maxlength: 64, trim: true },
        timetableTrackId: { type: String, default: '', maxlength: 64, trim: true },
        timetableVersion: { type: Number, default: null },
        productionVersionId: { type: String, default: null, maxlength: 120, trim: true },
        scheduledTeacherTrackId: { type: String, default: '', maxlength: 64, trim: true },
        source: {
            method: { type: String, enum: ['Manual', 'QuickPass Code', 'Live QR', 'Rep Share', 'Admin Edit', 'Unknown (legacy)'], default: 'Manual', maxlength: 64, trim: true },
            sessionTrackId: { type: String, default: '', maxlength: 64, trim: true },
            sessionModel: { type: String, default: '', maxlength: 64, trim: true },
            via: { type: String, enum: ['direct', 'substitution', 'admin'], default: 'direct', maxlength: 64, trim: true }
        },
        subjectTrackId: { type: String, required: true, maxlength: 64, trim: true },
        teacherTrackId: { type: String, required: true, maxlength: 64, trim: true },
        markedBy: { type: String, required: true, maxlength: 120, trim: true },
        markedAt: { type: Date, required: true },
        topic: { type: String, default: '', trim: true, maxlength: 120 },
        notes: { type: String, default: '', trim: true, maxlength: 2000 },
        records: { type: [{
            studentTrackId: { type: String, required: true, maxlength: 64, trim: true },
            status: { type: String, enum: ['P', 'AB'], required: true, maxlength: 64, trim: true },
            reason: { type: String, enum: [null, 'od', 'leave'], default: null, maxlength: 500, trim: true },
            source: {
                type: { type: String, enum: ['OD_REQUEST', 'LEAVE_REQUEST', 'HOSTEL_LEAVE', 'EVENT'], maxlength: 64, trim: true },
                id: { type: String, maxlength: 64, trim: true }
            },
            locked: { type: Boolean, default: false },
            history: { type: [{
                status: { type: String, maxlength: 64, trim: true },
                reason: { type: String, maxlength: 500, trim: true },
                by: { type: String, maxlength: 64, trim: true },
                role: { type: String, maxlength: 64, trim: true },
                at: { type: Date, default: Date.now },
                note: { type: String, maxlength: 2000, trim: true }
            }], validate: { validator: v => !Array.isArray(v) || v.length <= 2000, message: 'history exceeds max length 2000' } }
        }], validate: { validator: v => !Array.isArray(v) || v.length <= 500, message: 'records exceeds max length 500' } }
    }], validate: { validator: v => !Array.isArray(v) || v.length <= 200, message: 'periods exceeds max length 200' } },
    isFinalized: { type: Boolean, default: false },
    productionVersionId: { type: String, default: null, maxlength: 120, trim: true },
    timetableVersion: { type: Number, default: null },
    createdAt: { type: Date, default: Date.now },
    updatedAt: { type: Date, default: Date.now }
});

ClassAttendanceSchema.index({ classId: 1, date: 1 }, { unique: true });
// Without these, a search by student or by date alone reads every register of the college
ClassAttendanceSchema.index({ 'periods.records.studentTrackId': 1 });
ClassAttendanceSchema.index({ date: 1 });
ClassAttendanceSchema.index({ termId: 1 });

// Safety net: every save gets the semester of its class date, and a register of a closed or unopened semester is refused
ClassAttendanceSchema.pre('save', async function () {
    if (!modelHooks.assertWritable || (!this.isNew && !this.isModified())) return;
    const found = await modelHooks.assertWritable(this.classId, this.date);
    if (found.termId) this.set(found);
});

// The kept sums of a month (utils/registerSums.js) end with any change to one of its registers
ClassAttendanceSchema.post('save', doc => forget(doc.date));
ClassAttendanceSchema.post(['insertMany', 'bulkWrite'], () => forget());
ClassAttendanceSchema.post(
  ['updateOne', 'updateMany', 'replaceOne', 'findOneAndUpdate', 'findOneAndReplace', 'findOneAndDelete', 'deleteOne', 'deleteMany'],
  function (result) { forget((result && result.date) || this.getFilter().date); }
);

const StudentAttendanceSchema = new mongoose.Schema({
    studentTrackId: { type: String, required: true, unique: true, maxlength: 64, trim: true },
    batch: { type: String, required: true, maxlength: 64, trim: true },
    departmentCode: { type: String, required: true, maxlength: 64, trim: true, match: /^(?:$|[A-Za-z0-9._:/ -]+)$/ },
    classId: { type: String, required: true, maxlength: 64, trim: true },
    overallPercentage: { type: Number, default: 100 },
    // Set for arrear students once their class registers are archived: the totals are never recalculated.
    frozenAt: { type: Date, default: null },
    records: { type: [{
        subjectTrackId: { type: String, required: true, maxlength: 64, trim: true },
        sem: { type: Number, required: true },
        classesHeld: { type: Number, required: true },
        classesAttended: { type: Number, required: true },
        updatedAt: { type: Date, required: true }
    }], validate: { validator: v => !Array.isArray(v) || v.length <= 2000, message: 'records exceeds max length 2000' } }
});

StudentAttendanceSchema.index({ overallPercentage: 1 });
StudentAttendanceSchema.index({ classId: 1 });


const ExamAttendanceSchema = new mongoose.Schema({
    examTrackId: { type: String, required: true, maxlength: 64, trim: true },
    examTitle: { type: String, default: '', maxlength: 120, trim: true },
    examType: { type: String, default: '', maxlength: 64, trim: true },
    date: { type: Date, required: true },
    hallNo: { type: String, required: true, trim: true, maxlength: 64 },
    teacherTrackId: { type: String, required: true, maxlength: 64, trim: true },
    teacherName: { type: String, required: true, maxlength: 120, trim: true },
    markedAt: { type: Date, required: true },

    records: { type: [new mongoose.Schema({
        studentTrackId: { type: String, required: true, maxlength: 64, trim: true },
        regNo: { type: String, required: true, maxlength: 64, trim: true },
        status: { type: String, enum: ['P', 'AB'], default: 'P', maxlength: 64, trim: true }
    }, { _id: false })], validate: { validator: v => !Array.isArray(v) || v.length <= 2000, message: 'records exceeds max length 2000' } },

    totalPresent: { type: Number, default: 0 },
    totalAbsent: { type: Number, default: 0 },

    isFinalized: { type: Boolean, default: false },
}, { timestamps: true });

ExamAttendanceSchema.index({ examTrackId: 1, hallNo: 1 }, { unique: true });

// Quick Pass Session Schema (Item 13 & 14)
const QuickPassSessionSchema = new mongoose.Schema({
    sessionTrackId: { type: String, required: true, unique: true, index: true, maxlength: 64, trim: true },
    teacherId: { type: mongoose.Schema.Types.ObjectId, ref: 'Teacher' },
    teacherTrackId: { type: String, required: true, maxlength: 64, trim: true },
    classId: { type: mongoose.Schema.Types.ObjectId, ref: 'Class', required: true },
    combinedClassIds: { type: [mongoose.Schema.Types.ObjectId], ref: 'Class', default: [] },
    savedClassIds: { type: [mongoose.Schema.Types.ObjectId], ref: 'Class', default: [] },
    subjectId: { type: mongoose.Schema.Types.ObjectId, ref: 'Subject', required: true },
    roomId: { type: mongoose.Schema.Types.ObjectId, ref: 'Room', default: null },
    showOnBoard: { type: Boolean, default: false },
    boardPushedAt: { type: Date, default: null },
    date: { type: String, required: true, maxlength: 64, trim: true },
    periodNumber: { type: Number, default: 1 },
    periodNumbers: { type: [Number], default: [] },
    latitude: { type: Number },
    longitude: { type: Number },
    maxRadiusMeters: { type: Number },

    // Rotation config (snapshot from settings at creation time)
    rotationCount: { type: Number, default: 2 },
    rotationTimeSec: { type: Number, default: 60 },
    currentRotation: { type: Number, default: 1 },

    // Code history — one per rotation
    codes: { type: [{
        code: { type: String, required: true, maxlength: 64, trim: true, match: /^(?:$|[A-Za-z0-9._:/ -]+)$/ }, // 12-char uppercase alphanumeric
        rotation: { type: Number, required: true },
        generatedAt: { type: Date, default: Date.now },
        expiresAt: { type: Date, required: true },
    }], validate: { validator: v => !Array.isArray(v) || v.length <= 200, message: 'codes exceeds max length 200' } },

    active: { type: Boolean, default: true },
    startedAt: { type: Date, default: Date.now },
    endedAt: { type: Date },

    // Student records
    records: { type: [{
        studentId: { type: mongoose.Schema.Types.ObjectId, ref: 'Student' },
        studentTrackId: { type: String, required: true, maxlength: 64, trim: true },
        classId: { type: mongoose.Schema.Types.ObjectId, ref: 'Class', default: null },
        className: { type: String, default: '', maxlength: 120, trim: true },
        regNo: { type: String, default: '', maxlength: 64, trim: true },
        studentName: { type: String, default: '', maxlength: 120, trim: true },
        codeUsed: { type: String, maxlength: 64, trim: true },       // which 12-char code they entered
        rotation: { type: Number },       // which rotation they joined in
        markedAt: { type: Date, default: Date.now },
        latitude: { type: Number },
        longitude: { type: Number },
        locationAccuracy: { type: Number },
        ipAddress: { type: String, default: '', maxlength: 500, trim: true },
        deviceId: { type: String, default: '', maxlength: 64, trim: true },
        deviceSessionId: { type: String, default: '', maxlength: 64, trim: true },
        idempotencyKey: { type: String, default: null, maxlength: 64, trim: true },
        userAgent: { type: String, default: '', maxlength: 2048, trim: true },
        status: { type: String, enum: ['pending', 'completed'], default: 'completed', maxlength: 64, trim: true },
        late: { receivedAt: { type: Date }, sentByName: { type: String, maxlength: 120, trim: true }, sentByTrackId: { type: String, maxlength: 64, trim: true } }, // signed without network, services/lateMark.js
        security: {
            deviceTrackId: { type: String, default: '', maxlength: 64, trim: true },
            deviceProofOk: { type: Boolean, default: false },
            trustScoreAtMark: { type: Number, default: 100 },
            deviceScoreAtMark: { type: Number, default: 0 },
            combinedScoreAtMark: { type: Number, default: 50 },
            riskLevelAtMark: { type: String, enum: ['low', 'medium', 'high', 'very_high'], default: 'low', maxlength: 64, trim: true },
            riskReasons: { type: [{ type: String, maxlength: 500, trim: true }], default: [] },
            teacherVerification: {
                required: { type: Boolean, default: false },
                result: { type: String, default: null, maxlength: 64, trim: true },
                by: { type: String, default: null, maxlength: 64, trim: true },
                at: { type: Date, default: null }
            }
        }
    }], validate: { validator: v => !Array.isArray(v) || v.length <= 2000, message: 'records exceeds max length 2000' } },

    // Extra pass for latecomers: one per session, only after the last rotation (utils/extraPass.js)
    extraPassUsed: { type: Boolean, default: false },
    extraPassSeconds: { type: Number, default: 0 },
    extraPassAt: { type: Date },
    isFinalSaved: { type: Boolean, default: false },
    autoClosedByMaintenance: { type: Boolean, default: false },
    maintenanceWindowTrackId: { type: String, default: '', maxlength: 64, trim: true },
}, { timestamps: true });

QuickPassSessionSchema.index({ classId: 1, active: 1 });
QuickPassSessionSchema.index({ combinedClassIds: 1, active: 1 });
QuickPassSessionSchema.index({ teacherTrackId: 1, active: 1 });

// Scan Live Session Schema (Item 14 - migrated and expanded from LiveSessionsAtt)
const ScanLiveSessionSchema = new mongoose.Schema({
    sessionTrackId: { type: String, required: true, unique: true, index: true, maxlength: 64, trim: true },
    teacherId: { type: mongoose.Schema.Types.ObjectId, ref: 'Teacher' },
    teacherTrackId: { type: String, required: true, maxlength: 64, trim: true },
    classId: { type: mongoose.Schema.Types.ObjectId, ref: 'Class', required: true },
    combinedClassIds: { type: [mongoose.Schema.Types.ObjectId], ref: 'Class', default: [] },
    savedClassIds: { type: [mongoose.Schema.Types.ObjectId], ref: 'Class', default: [] },
    subjectId: { type: mongoose.Schema.Types.ObjectId, ref: 'Subject', required: true },
    roomId: { type: mongoose.Schema.Types.ObjectId, ref: 'Room', default: null },
    showOnBoard: { type: Boolean, default: false },
    boardPushedAt: { type: Date, default: null },
    date: { type: String, required: true, maxlength: 64, trim: true },
    periodNumber: { type: Number, default: 1 },
    periodNumbers: { type: [Number], default: [] },
    latitude: { type: Number },
    longitude: { type: Number },
    maxRadiusMeters: { type: Number },

    // Rotation config (snapshot from settings at creation time)
    rotationCount: { type: Number, default: 2 },
    rotationTimeSec: { type: Number, default: 60 },
    currentRotation: { type: Number, default: 1 },

    qrSecret: { type: String, default: '', maxlength: 2048, trim: true },
    active: { type: Boolean, default: true },
    startedAt: { type: Date, default: Date.now },
    endedAt: { type: Date },

    // QR code history — one per rotation
    qrCodes: { type: [{
        qrTrackId: { type: String, required: true, maxlength: 64, trim: true },
        rotation: { type: Number, required: true },
        generatedAt: { type: Date, default: Date.now },
        expiresAt: { type: Date, required: true },
        loadedAt: { type: Date },  // when teacher's browser rendered it
    }], validate: { validator: v => !Array.isArray(v) || v.length <= 200, message: 'qrCodes exceeds max length 200' } },

    // Student records
    records: { type: [{
        studentId: { type: mongoose.Schema.Types.ObjectId, ref: 'Student' },
        studentTrackId: { type: String, required: true, maxlength: 64, trim: true },
        classId: { type: mongoose.Schema.Types.ObjectId, ref: 'Class', default: null },
        className: { type: String, default: '', maxlength: 120, trim: true },
        studentName: { type: String, default: '', maxlength: 120, trim: true },
        regNo: { type: String, default: '', maxlength: 64, trim: true },
        qrTrackId: { type: String, required: true, maxlength: 64, trim: true },
        qrWindowIndex: { type: Number },
        qrWindowType: { type: String, enum: ['current', 'grace', 'expired', 'invalid'], default: 'current', maxlength: 64, trim: true },
        qrDetails: { type: mongoose.Schema.Types.Mixed },
        rotation: { type: Number },
        markedAt: { type: Date, default: Date.now },
        loginTime: { type: Date },
        latitude: { type: Number },
        longitude: { type: Number },
        locationAccuracy: { type: Number },
        ipAddress: { type: String, default: '', maxlength: 500, trim: true },
        deviceId: { type: String, default: '', maxlength: 64, trim: true },
        deviceSessionId: { type: String, default: '', maxlength: 64, trim: true },
        idempotencyKey: { type: String, default: null, maxlength: 64, trim: true },
        userAgent: { type: String, default: '', maxlength: 2048, trim: true },
        status: { type: String, enum: ['pending', 'completed'], default: 'pending', maxlength: 64, trim: true },
        verificationDetails: { type: mongoose.Schema.Types.Mixed },
        verificationCompletedAt: { type: Date },
        late: { receivedAt: { type: Date }, sentByName: { type: String, maxlength: 120, trim: true }, sentByTrackId: { type: String, maxlength: 64, trim: true } }, // signed without network, services/lateMark.js
        security: {
            deviceTrackId: { type: String, default: '', maxlength: 64, trim: true },
            deviceProofOk: { type: Boolean, default: false },
            trustScoreAtMark: { type: Number, default: 100 },
            deviceScoreAtMark: { type: Number, default: 0 },
            combinedScoreAtMark: { type: Number, default: 50 },
            riskLevelAtMark: { type: String, enum: ['low', 'medium', 'high', 'very_high'], default: 'low', maxlength: 64, trim: true },
            riskReasons: { type: [{ type: String, maxlength: 500, trim: true }], default: [] },
            teacherVerification: {
                required: { type: Boolean, default: false },
                result: { type: String, default: null, maxlength: 64, trim: true },
                by: { type: String, default: null, maxlength: 64, trim: true },
                at: { type: Date, default: null }
            }
        }
    }], validate: { validator: v => !Array.isArray(v) || v.length <= 2000, message: 'records exceeds max length 2000' } },

    // Extra pass for latecomers: one per session, only after the last rotation (utils/extraPass.js)
    extraPassUsed: { type: Boolean, default: false },
    extraPassSeconds: { type: Number, default: 0 },
    extraPassAt: { type: Date },
    extraPassEndsAt: { type: Date },
    isFinalSaved: { type: Boolean, default: false },
    autoClosedByMaintenance: { type: Boolean, default: false },
    maintenanceWindowTrackId: { type: String, default: '', maxlength: 64, trim: true },
}, { timestamps: true });

ScanLiveSessionSchema.index({ classId: 1, active: 1 });
ScanLiveSessionSchema.index({ combinedClassIds: 1, active: 1 });
ScanLiveSessionSchema.index({ teacherTrackId: 1, active: 1 });

// Rep Share Session Schema (Item 12 & 14)
const RepShareSessionSchema = new mongoose.Schema({
    sessionTrackId: { type: String, required: true, unique: true, index: true, maxlength: 64, trim: true },
    teacherId: { type: mongoose.Schema.Types.ObjectId, ref: 'Teacher' },
    teacherTrackId: { type: String, required: true, maxlength: 64, trim: true },
    teacherName: { type: String, default: '', maxlength: 120, trim: true },
    classId: { type: mongoose.Schema.Types.ObjectId, ref: 'Class', required: true },
    className: { type: String, default: '', maxlength: 120, trim: true },
    combinedGroupId: { type: String, default: '', maxlength: 64, trim: true },
    subjectId: { type: mongoose.Schema.Types.ObjectId, ref: 'Subject', required: true },
    subjectName: { type: String, default: '', maxlength: 120, trim: true },
    date: { type: String, required: true, maxlength: 64, trim: true },
    periodNumber: { type: Number, default: 1 },
    periodNumbers: { type: [Number], default: [] },
    latitude: { type: Number },
    longitude: { type: Number },
    maxRadiusMeters: { type: Number },
    topic: { type: String, default: '', maxlength: 120, trim: true },

    // Selected Rep
    repStudentId: { type: mongoose.Schema.Types.ObjectId, ref: 'Student' },
    repStudentTrackId: { type: String, default: '', maxlength: 64, trim: true },
    repStudentName: { type: String, default: '', maxlength: 120, trim: true },
    repRegNo: { type: String, default: '', maxlength: 64, trim: true },
    notifiedAt: { type: Date, default: Date.now },

    // Status flow: pending -> in-progress -> submitted -> finalized -> rejected
    status: { type: String, enum: ['pending', 'in-progress', 'submitted', 'finalized', 'rejected'], default: 'pending', maxlength: 64, trim: true },

    // Anti-fraud: rep-confirmed class count must match actual marked present student count
    actualClassCount: { type: Number, default: 0 },        // total roster count or marked present count
    repConfirmedCount: { type: Number },                    // entered by rep in confirmation modal

    // Attendance records marked by rep
    records: { type: [{
        studentId: { type: mongoose.Schema.Types.ObjectId, ref: 'Student' },
        studentTrackId: { type: String, required: true, maxlength: 64, trim: true },
        regNo: { type: String, default: '', maxlength: 64, trim: true },
        studentName: { type: String, default: '', maxlength: 120, trim: true },
        status: { type: String, default: 'Present', maxlength: 64, trim: true },
        remarks: { type: String, default: '', maxlength: 500, trim: true },
        markedBy: { type: String, default: 'rep', maxlength: 120, trim: true },
        markedAt: { type: Date, default: Date.now },
    }], validate: { validator: v => !Array.isArray(v) || v.length <= 2000, message: 'records exceeds max length 2000' } },

    submittedAt: { type: Date },
    // Shared draft (Rep Share v2): every recipient rep edits the same draft; last write wins per student.
    repStudentIds: { type: [mongoose.Schema.Types.ObjectId], default: [] },
    reps: { type: [{
        studentId: { type: mongoose.Schema.Types.ObjectId, ref: 'Student' },
        trackId: { type: String, default: '', maxlength: 64, trim: true },
        name: { type: String, default: '', maxlength: 120, trim: true },
        regNo: { type: String, default: '', maxlength: 64, trim: true },
        isSubstitute: { type: Boolean, default: false },
        substituteForTrackId: { type: String, default: '', maxlength: 64, trim: true },
        substituteForName: { type: String, default: '', maxlength: 120, trim: true },
        reason: { type: String, default: '', maxlength: 500, trim: true },
        lastSeenAt: { type: Date }
    }], validate: { validator: v => !Array.isArray(v) || v.length <= 200, message: 'reps exceeds max length 200' } },
    draft: { type: [{
        studentTrackId: { type: String, required: true, maxlength: 64, trim: true },
        status: { type: String, enum: ['Present', 'Absent'], required: true, maxlength: 64, trim: true },
        remarks: { type: String, default: '', maxlength: 500, trim: true },
        markedBy: { type: String, default: '', maxlength: 120, trim: true },
        updatedBy: { type: String, default: '', maxlength: 64, trim: true },
        updatedAt: { type: Date, default: Date.now }
    }], validate: { validator: v => !Array.isArray(v) || v.length <= 200, message: 'draft exceeds max length 200' } },
    teacherDecisions: { type: [{
        studentTrackId: { type: String, required: true, maxlength: 64, trim: true },
        status: { type: String, enum: ['Present', 'Absent'], required: true, maxlength: 64, trim: true },
        at: { type: Date, default: Date.now }
    }], validate: { validator: v => !Array.isArray(v) || v.length <= 200, message: 'teacherDecisions exceeds max length 200' } },
    sentBackAt: { type: Date },
    remindedAt: { type: Date },
    isFinalSaved: { type: Boolean, default: false },
    autoClosedByMaintenance: { type: Boolean, default: false },
    maintenanceWindowTrackId: { type: String, default: '', maxlength: 64, trim: true },
}, { timestamps: true });

RepShareSessionSchema.index({ classId: 1, status: 1 });
RepShareSessionSchema.index({ repStudentTrackId: 1, status: 1 });
RepShareSessionSchema.index({ teacherTrackId: 1, status: 1 });
RepShareSessionSchema.index({ combinedGroupId: 1 });

module.exports = {
    ClassAttendance: mongoose.model('ClassAttendance', ClassAttendanceSchema),
    StudentAttendance: mongoose.model('StudentAttendance', StudentAttendanceSchema),
    ExamAttendance: mongoose.model('ExamAttendance', ExamAttendanceSchema),
    QuickPassSession: mongoose.model('QuickPassSession', QuickPassSessionSchema),
    ScanLiveSession: mongoose.model('ScanLiveSession', ScanLiveSessionSchema),
    RepShareSession: mongoose.model('RepShareSession', RepShareSessionSchema),
};
