const express = require('express');
const asyncHandler = require('../utils/asyncHandler');
const router = express.Router();
const { registerParamChecks } = require('../middleware/paramChecks');
registerParamChecks(router);
const crypto = require('crypto');
const M = require('../models');
const { authMiddleware } = require('../middleware/auth');
const { validate } = require('../middleware/validate');
const S = require('../validation/hostel.schema');
const { hostelScopeMiddleware } = require('../middleware/hostelScope');
const { checkHostelPortalGuard } = require('../middleware/portalGuard');
const { generateQRToken, verifyQRToken } = require('../utils/qrToken');
const { canOverrideStatus } = require('../utils/hostelPrecedence');
const { runHostelCrossChecks } = require('../utils/hostelCrossCheck');
const { verifyCampusGeofence } = require('../utils/geofence');
const { sanitizeToString } = require('../utils/sanitizeQuery');
const { todayIST, nowParts } = require('../utils/institutionTime');
const { logAction } = require('../utils/logAction');
const { getSettings } = require('../utils/settingsCache');

const requireWarden = (req, res, next) =>
  (req.hostelScope.isWarden || req.hostelScope.isAdmin)
    ? next()
    : res.status(403).json({ error: 'Warden or Admin access required' });

function isBlockInScope(req, blockId) {
  if (req.hostelScope.isAdmin) return true;
  if (!req.hostelScope.isWarden) return false;
  const target = String(blockId?._id || blockId || '');
  if (!target) return false;
  return (req.hostelScope.assignedBlockIds || []).includes(target);
}

// SSE Tickets Map
const streamTickets = new Map();

function getTodayIST() {
  const d = new Date();
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Kolkata',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit'
  }).formatToParts(d);
  const year = parts.find(p => p.type === 'year')?.value;
  const month = parts.find(p => p.type === 'month')?.value;
  const day = parts.find(p => p.type === 'day')?.value;
  return `${year}-${month}-${day}`;
}

// All hostel routes require authentication, portal enablement guard, and hostel scope resolution
router.use(authMiddleware, checkHostelPortalGuard, hostelScopeMiddleware);

// ── SETUP ENDPOINTS (Admin Only) ──

// List Hostels
router.get('/setup/hostels', validate(S['GET /setup/hostels']), asyncHandler(async (req, res, next) => {
  try {
    const hostels = await M.Hostel.find().sort({ code: 1 }).lean();
    return res.json({ ok: true, data: hostels });
  } catch (err) {
    return next(err);
  }
}));

// Create Hostel
router.post('/setup/hostels', validate(S['POST /setup/hostels']), asyncHandler(async (req, res, next) => {
  try {
    if (!req.hostelScope.isAdmin) return res.status(403).json({ error: 'Admin access required' });
    const { code, name, gender, geofence, curfew } = req.body;
    if (!code || !name || !gender) {
      return res.status(400).json({ error: 'Code, name, and gender are required' });
    }
    const hostel = await M.Hostel.create({
      code: code.trim().toUpperCase(),
      name: name.trim(),
      gender,
      geofence: geofence || { lat: null, lng: null, radiusM: 250 },
      curfew: curfew || '21:00',
    });
    return res.json({ ok: true, message: 'Hostel created successfully', data: hostel });
  } catch (err) {
    return next(err);
  }
}));

// Update Hostel
router.put('/setup/hostels/:id', validate(S['PUT /setup/hostels/:id']), asyncHandler(async (req, res, next) => {
  try {
    if (!req.hostelScope.isAdmin) return res.status(403).json({ error: 'Admin access required' });
    const { name, geofence, curfew, status } = req.body;
    const hostel = await M.Hostel.findByIdAndUpdate(
      req.params.id,
      { $set: { name, geofence, curfew, status } },
      { returnDocument: 'after' }
    );
    return res.json({ ok: true, message: 'Hostel updated successfully', data: hostel });
  } catch (err) {
    return next(err);
  }
}));

// List Blocks
router.get('/setup/blocks', validate(S['GET /setup/blocks']), asyncHandler(async (req, res, next) => {
  try {
    const blocks = await M.Block.find().populate('hostelId').sort({ code: 1 }).lean();
    return res.json({ ok: true, data: blocks });
  } catch (err) {
    return next(err);
  }
}));

// Create Block
router.post('/setup/blocks', validate(S['POST /setup/blocks']), asyncHandler(async (req, res, next) => {
  try {
    if (!req.hostelScope.isAdmin) return res.status(403).json({ error: 'Admin access required' });
    const { hostelId, code, name, floors, wardenTrackId } = req.body;
    if (!hostelId || !code || !name) {
      return res.status(400).json({ error: 'Hostel ID, code, and name are required' });
    }
    const block = await M.Block.create({
      hostelId,
      code: code.trim().toUpperCase(),
      name: name.trim(),
      floors: Number(floors) || 3,
      wardenTrackId: wardenTrackId || null,
    });
    return res.json({ ok: true, message: 'Block created successfully', data: block });
  } catch (err) {
    return next(err);
  }
}));

// Update Block
router.put('/setup/blocks/:id', validate(S['PUT /setup/blocks/:id']), asyncHandler(async (req, res, next) => {
  try {
    if (!req.hostelScope.isAdmin) return res.status(403).json({ error: 'Admin access required' });
    const { name, floors, wardenTrackId } = req.body;
    const block = await M.Block.findByIdAndUpdate(
      req.params.id,
      { $set: { name, floors: Number(floors), wardenTrackId } },
      { returnDocument: 'after' }
    );
    return res.json({ ok: true, message: 'Block updated successfully', data: block });
  } catch (err) {
    return next(err);
  }
}));

// Bulk Room Generator
router.post('/setup/rooms/generate', validate(S['POST /setup/rooms/generate']), asyncHandler(async (req, res, next) => {
  try {
    if (!req.hostelScope.isAdmin) return res.status(403).json({ error: 'Admin access required' });
    const { blockId, floors, roomsPerFloor, bedsPerRoom, startFloor = 1 } = req.body;
    if (!blockId || !floors || !roomsPerFloor) {
      return res.status(400).json({ error: 'blockId, floors, and roomsPerFloor are required' });
    }

    const capacity = Number(bedsPerRoom) || 3;
    const bedLabels = ['A', 'B', 'C', 'D', 'E', 'F'].slice(0, capacity);
    const roomsToInsert = [];

    const fCount = Number(floors);
    const rCount = Number(roomsPerFloor);
    const sFloor = Number(startFloor);

    for (let f = sFloor; f < sFloor + fCount; f++) {
      for (let r = 1; r <= rCount; r++) {
        const roomNo = `${f}${String(r).padStart(2, '0')}`; // e.g. 101, 102
        roomsToInsert.push({
          blockId,
          floor: f,
          roomNo,
          capacity,
          beds: bedLabels,
          status: 'active',
        });
      }
    }

    // Upsert rooms so existing ones aren't wiped
    let createdCount = 0;
    for (const rData of roomsToInsert) {
      const exists = await M.HostelRoom.findOne({ blockId: rData.blockId, roomNo: rData.roomNo });
      if (!exists) {
        await M.HostelRoom.create(rData);
        createdCount++;
      }
    }

    return res.json({
      ok: true,
      message: `Generated ${createdCount} new rooms for block`,
      data: { createdCount, totalPlanned: roomsToInsert.length }
    });
  } catch (err) {
    return next(err);
  }
}));

// Vacate All Allocations for New Academic Year
router.post('/setup/new-year', validate(S['POST /setup/new-year']), asyncHandler(async (req, res, next) => {
  try {
    if (!req.hostelScope.isAdmin) return res.status(403).json({ error: 'Admin access required' });
    const { newAcademicYear } = req.body;
    if (!newAcademicYear) return res.status(400).json({ error: 'newAcademicYear is required' });

    const result = await M.HostelAllocation.updateMany(
      { status: 'approved' },
      {
        $set: { status: 'vacated' },
        $push: {
          history: {
            action: 'vacated_new_year',
            by: req.user.trackId || req.user.username,
            at: new Date(),
            note: `Reset for new academic year: ${newAcademicYear}`
          }
        }
      }
    );

    await M.Student.updateMany(
      { residency: 'hostel' },
      { $set: { currentAllocationId: null } }
    );

    return res.json({
      ok: true,
      message: `All active allocations vacated. Residents can now select beds for ${newAcademicYear}.`,
      data: { modifiedCount: result.modifiedCount }
    });
  } catch (err) {
    return next(err);
  }
}));

// List Wardens (Teachers with isWarden)
router.get('/setup/wardens', validate(S['GET /setup/wardens']), asyncHandler(async (req, res, next) => {
  try {
    const teachers = await M.Teacher.find({
      $or: [
        { 'specials.option': 'isWarden' },
        { designation: /warden/i }
      ]
    }).select('fullName username trackId email department specials').lean();
    return res.json({ ok: true, data: teachers });
  } catch (err) {
    return next(err);
  }
}));

// ── ROOM & ALLOCATION ENDPOINTS ───

// Free Rooms & Beds
router.get('/rooms/free', validate(S['GET /rooms/free']), asyncHandler(async (req, res, next) => {
  try {
    const { blockId, floor } = req.query;
    const filter = { status: 'active' };
    if (blockId) filter.blockId = blockId;
    if (floor !== undefined) filter.floor = Number(floor);

    const rooms = await M.HostelRoom.find(filter).sort({ floor: 1, roomNo: 1 }).lean();
    if (!rooms.length) return res.json({ ok: true, data: [] });

    const roomIds = rooms.map(r => r._id);
    const activeAllocations = await M.HostelAllocation.find({
      roomId: { $in: roomIds },
      status: { $in: ['pending', 'approved'] },
    }).lean();

    const takenMap = new Map(); // roomId -> Set of taken beds
    for (const alloc of activeAllocations) {
      const rId = String(alloc.roomId);
      if (!takenMap.has(rId)) takenMap.set(rId, new Set());
      takenMap.get(rId).add(alloc.bed);
    }

    const result = rooms.map(r => {
      const taken = takenMap.get(String(r._id)) || new Set();
      const freeBeds = r.beds.filter(b => !taken.has(b));
      return {
        ...r,
        takenBeds: Array.from(taken),
        freeBeds,
        availableCount: freeBeds.length,
      };
    });

    return res.json({ ok: true, data: result });
  } catch (err) {
    return next(err);
  }
}));

// Student's Current Room & Bed Info
router.get('/my-room', validate(S['GET /my-room']), asyncHandler(async (req, res, next) => {
  try {
    if (!req.user.trackId) return res.status(400).json({ error: 'Missing user track ID' });
    const student = await M.Student.findOne({ trackId: req.user.trackId })
      .populate('hostelId')
      .populate('blockId')
      .lean();

    if (!student) return res.status(404).json({ error: 'Student record not found' });

    let allocation = null;
    if (student.currentAllocationId) {
      allocation = await M.HostelAllocation.findById(student.currentAllocationId)
        .populate({
          path: 'roomId',
          populate: { path: 'blockId', populate: { path: 'hostelId' } }
        }).lean();
    } else {
      allocation = await M.HostelAllocation.findOne({
        studentTrackId: student.trackId,
        status: { $in: ['pending', 'approved'] }
      }).populate({
        path: 'roomId',
        populate: { path: 'blockId', populate: { path: 'hostelId' } }
      }).sort({ createdAt: -1 }).lean();
    }

    return res.json({
      ok: true,
      data: {
        student,
        allocation,
        residency: student.residency || 'dayscholar',
      }
    });
  } catch (err) {
    return next(err);
  }
}));

// Student Request Bed Allocation
router.post('/allocations', validate(S['POST /allocations']), asyncHandler(async (req, res, next) => {
  try {
    const { roomId, bed, academicYear = '2026-2027' } = req.body;
    const studentTrackId = req.user.trackId;
    if (!roomId || !bed || !studentTrackId) {
      return res.status(400).json({ error: 'roomId and bed are required' });
    }

    const room = await M.HostelRoom.findById(roomId).populate('blockId').lean();
    if (!room) return res.status(404).json({ error: 'Room not found' });

    // Check if bed is already taken in this academic year
    const existing = await M.HostelAllocation.findOne({
      roomId,
      bed,
      academicYear,
      status: { $in: ['pending', 'approved'] },
    });
    if (existing) {
      return res.status(409).json({ error: `Bed ${bed} in room ${room.roomNo} is already occupied or held by another resident.` });
    }

    // Check if student already has a pending or approved allocation
    const currentStudentAlloc = await M.HostelAllocation.findOne({
      studentTrackId,
      academicYear,
      status: { $in: ['pending', 'approved'] },
    });
    if (currentStudentAlloc) {
      // Mark old allocation as vacated if changing
      currentStudentAlloc.status = 'vacated';
      currentStudentAlloc.history.push({
        action: 'changed_request',
        by: studentTrackId,
        at: new Date(),
        note: `Switched request to Room ${room.roomNo} Bed ${bed}`
      });
      await currentStudentAlloc.save();
    }

    const newAlloc = await M.HostelAllocation.create({
      studentTrackId,
      roomId,
      bed,
      academicYear,
      status: 'pending',
      requestedAt: new Date(),
      history: [{
        action: 'requested',
        by: studentTrackId,
        at: new Date(),
        note: `Resident requested Room ${room.roomNo} Bed ${bed}`
      }]
    });

    // Update student residency to hostel and link block/hostel
    await M.Student.findOneAndUpdate(
      { trackId: studentTrackId },
      {
        $set: {
          residency: 'hostel',
          hostelId: room.blockId.hostelId,
          blockId: room.blockId._id,
        }
      }
    );

    return res.json({
      ok: true,
      message: 'Bed requested successfully. Awaiting warden approval.',
      data: newAlloc
    });
  } catch (err) {
    return next(err);
  }
}));

// Warden: List Allocations (e.g. pending approvals)
router.get('/allocations', validate(S['GET /allocations']), asyncHandler(async (req, res, next) => {
  try {
    if (!req.hostelScope.isWarden && !req.hostelScope.isAdmin && !req.hostelScope.isStudent) {
      return res.status(403).json({ error: 'Warden, Admin, or Student access required' });
    }

    const status = sanitizeToString(req.query.status) || 'pending';
    const blockId = sanitizeToString(req.query.blockId);
    const filter = {};
    if (status && status !== 'all') filter.status = status;

    let targetBlockIds = [];
    if (req.hostelScope.isStudent && !req.hostelScope.isWarden && !req.hostelScope.isAdmin) {
      filter.studentTrackId = req.user.trackId;
    } else if (req.hostelScope.isWarden && !req.hostelScope.isAdmin) {
      const assigned = req.hostelScope.assignedBlockIds || [];
      if (assigned.length === 0) {
        return res.json({ ok: true, data: [] });
      }
      if (blockId) {
        if (!assigned.includes(String(blockId))) {
          return res.status(403).json({ error: 'Access denied: Block is outside your assigned hostel scope' });
        }
        targetBlockIds = [blockId];
      } else {
        targetBlockIds = assigned;
      }
      const scopedRooms = await M.HostelRoom.find({ blockId: { $in: targetBlockIds } }).select('_id').lean();
      filter.roomId = { $in: scopedRooms.map(r => r._id) };
    } else if (blockId) {
      targetBlockIds = [blockId];
      const scopedRooms = await M.HostelRoom.find({ blockId }).select('_id').lean();
      filter.roomId = { $in: scopedRooms.map(r => r._id) };
    }

    const allocs = await M.HostelAllocation.find(filter)
      .populate({
        path: 'roomId',
        populate: { path: 'blockId', populate: { path: 'hostelId' } }
      })
      .sort({ requestedAt: -1 })
      .lean();

    // Filter by warden's assigned blocks & HD15 privacy
    const filtered = allocs.filter(a => {
      if (!a.roomId || !a.roomId.blockId) return false;
      const bId = String(a.roomId.blockId._id || a.roomId.blockId);
      if (targetBlockIds.length && !targetBlockIds.includes(bId)) return false;

      if (!req.hostelScope.isStudent || req.hostelScope.isWarden || req.hostelScope.isAdmin) {
        // HD15 rule: If block belongs to girls' hostel and user cannot see girls detail, exclude
        const isGirls = a.roomId.blockId.hostelId && a.roomId.blockId.hostelId.gender === 'girls';
        if (isGirls && !req.hostelScope.canSeeGirlsDetail) return false;
      }

      return true;
    });

    // Attach student details
    const studentTrackIds = filtered.map(a => a.studentTrackId);
    const students = await M.Student.find({ trackId: { $in: studentTrackIds } })
      .select('fullName registerNo department class section phone guardians trackId')
      .lean();
    const studentMap = new Map(students.map(s => [s.trackId, s]));

    const enriched = filtered.map(a => ({
      ...a,
      student: studentMap.get(a.studentTrackId) || null,
    }));

    return res.json({ ok: true, data: enriched });
  } catch (err) {
    return next(err);
  }
}));

// Warden: Approve Bed Allocation
router.post('/allocations/:id/approve', requireWarden, validate(S['POST /allocations/:id/approve']), asyncHandler(async (req, res, next) => {
  try {
    const alloc = await M.HostelAllocation.findById(req.params.id).populate('roomId');
    if (!alloc) return res.status(404).json({ error: 'Allocation not found' });

    if (!isBlockInScope(req, alloc.roomId?.blockId)) {
      return res.status(403).json({ error: 'Access denied: Allocation block is outside your assigned hostel scope' });
    }

    alloc.status = 'approved';
    alloc.decidedBy = req.user.trackId || req.user.username;
    alloc.decidedAt = new Date();
    alloc.history.push({
      action: 'approved',
      by: req.user.trackId || req.user.username,
      at: new Date(),
      note: 'Warden approved bed allocation'
    });
    await alloc.save();

    // Set currentAllocationId on student
    await M.Student.findOneAndUpdate(
      { trackId: alloc.studentTrackId },
      { $set: { currentAllocationId: alloc._id, residency: 'hostel' } }
    );

    await logAction(
      req.user.trackId || req.user._id,
      req.user.name || req.user.username,
      req.user.role,
      'Hostel Allocation Approved',
      `Approved hostel bed allocation ${alloc._id} for student ${alloc.studentTrackId}`,
      'hostel',
      'info',
      req.ip,
      req.user.sessionId,
      { module: 'hostel', subType: 'allocation-approve', allocationId: String(alloc._id), studentTrackId: alloc.studentTrackId }
    );

    return res.json({ ok: true, message: 'Bed allocation approved successfully', data: alloc });
  } catch (err) {
    return next(err);
  }
}));

// Warden: Reject Bed Allocation
router.post('/allocations/:id/reject', requireWarden, validate(S['POST /allocations/:id/reject']), asyncHandler(async (req, res, next) => {
  try {
    const { reason = 'Rejected by warden' } = req.body;
    const alloc = await M.HostelAllocation.findById(req.params.id).populate('roomId');
    if (!alloc) return res.status(404).json({ error: 'Allocation not found' });

    if (!isBlockInScope(req, alloc.roomId?.blockId)) {
      return res.status(403).json({ error: 'Access denied: Allocation block is outside your assigned hostel scope' });
    }

    alloc.status = 'rejected';
    alloc.decidedBy = req.user.trackId || req.user.username;
    alloc.decidedAt = new Date();
    alloc.history.push({
      action: 'rejected',
      by: req.user.trackId || req.user.username,
      at: new Date(),
      note: reason
    });
    await alloc.save();

    await logAction(
      req.user.trackId || req.user._id,
      req.user.name || req.user.username,
      req.user.role,
      'Hostel Allocation Rejected',
      `Rejected hostel bed allocation ${alloc._id} for student ${alloc.studentTrackId}`,
      'hostel',
      'warning',
      req.ip,
      req.user.sessionId,
      { module: 'hostel', subType: 'allocation-reject', allocationId: String(alloc._id), studentTrackId: alloc.studentTrackId }
    );

    return res.json({ ok: true, message: 'Bed allocation rejected', data: alloc });
  } catch (err) {
    return next(err);
  }
}));

// Warden: Move Resident to New Bed
router.post('/allocations/move', requireWarden, validate(S['POST /allocations/move']), asyncHandler(async (req, res, next) => {
  try {
    const { studentTrackId, newRoomId, newBed, reason = 'Room relocation' } = req.body;
    if (!studentTrackId || !newRoomId || !newBed) {
      return res.status(400).json({ error: 'studentTrackId, newRoomId, and newBed are required' });
    }

    const newRoom = await M.HostelRoom.findById(newRoomId).lean();
    if (!newRoom) return res.status(404).json({ error: 'Target room not found' });
    if (!isBlockInScope(req, newRoom.blockId)) {
      return res.status(403).json({ error: 'Access denied: Target room block is outside your assigned hostel scope' });
    }
    const student = await M.Student.findOne({ trackId: studentTrackId }).select('blockId').lean();
    if (student && student.blockId && !isBlockInScope(req, student.blockId)) {
      return res.status(403).json({ error: 'Access denied: Resident is outside your assigned hostel scope' });
    }

    // Check if new bed is free
    const isOccupied = await M.HostelAllocation.findOne({
      roomId: newRoomId,
      bed: newBed,
      status: { $in: ['pending', 'approved'] }
    });
    if (isOccupied) return res.status(409).json({ error: 'Target bed is already occupied' });

    // Vacate old allocation
    await M.HostelAllocation.updateMany(
      { studentTrackId, status: 'approved' },
      {
        $set: { status: 'vacated' },
        $push: {
          history: {
            action: 'moved_out',
            by: req.user.trackId || req.user.username,
            at: new Date(),
            note: reason
          }
        }
      }
    );

    // Create new approved allocation
    const newAlloc = await M.HostelAllocation.create({
      studentTrackId,
      roomId: newRoomId,
      bed: newBed,
      academicYear: '2026-2027',
      status: 'approved',
      requestedAt: new Date(),
      decidedBy: req.user.trackId || req.user.username,
      decidedAt: new Date(),
      history: [{
        action: 'moved_in',
        by: req.user.trackId || req.user.username,
        at: new Date(),
        note: reason
      }]
    });

    await M.Student.findOneAndUpdate(
      { trackId: studentTrackId },
      { $set: { currentAllocationId: newAlloc._id, blockId: newRoom.blockId } }
    );

    await logAction(
      req.user.trackId || req.user._id,
      req.user.name || req.user.username,
      req.user.role,
      'Hostel Resident Moved',
      `Moved resident ${studentTrackId} to room ${newRoom.roomNo || newRoomId} bed ${newBed}`,
      'hostel',
      'info',
      req.ip,
      req.user.sessionId,
      { module: 'hostel', subType: 'allocation-move', studentTrackId, newRoomId: String(newRoomId), newBed }
    );

    return res.json({ ok: true, message: 'Resident moved successfully', data: newAlloc });
  } catch (err) {
    return next(err);
  }
}));

// ── ROLL CALL LIFECYCLE & SHEET ENDPOINTS ─

// Get or Prepare Tonight's Roll Call for Warden's Block
router.get('/rollcalls/today', validate(S['GET /rollcalls/today']), asyncHandler(async (req, res, next) => {
  try {
    if (!req.hostelScope.isWarden && !req.hostelScope.isAdmin && !req.hostelScope.isPrincipal) {
      return res.status(403).json({ error: 'Access denied: Only Wardens, Principals, or Administrators may access this hostel resource' });
    }

    const today = getTodayIST();
    let { blockId } = req.query;

    if (!blockId) {
      if (req.hostelScope.assignedBlockIds.length) {
        blockId = req.hostelScope.assignedBlockIds[0];
      } else if (req.hostelScope.isAdmin || req.hostelScope.isPrincipal) {
        const firstBlock = await M.Block.findOne().lean();
        if (firstBlock) blockId = String(firstBlock._id);
      }
    }

    if (!blockId) return res.status(403).json({ error: 'No hostel block assigned to your account' });
    if (!req.hostelScope.isAdmin && !req.hostelScope.isPrincipal && !isBlockInScope(req, blockId)) {
      return res.status(403).json({ error: 'Access denied: Block is outside your assigned hostel scope' });
    }

    let rollCall = await M.RollCall.findOne({ date: today, blockId }).populate('blockId').lean();

    if (!rollCall) {
      const qrSecret = crypto.randomBytes(32).toString('hex');
      const newRc = await M.RollCall.create({
        date: today,
        blockId,
        opensAt: '21:00',
        closesAt: '21:45',
        verifyBy: '22:15',
        status: 'scheduled',
        qrSecret,
        counts: { total: 0, present: 0, late: 0, leave: 0, medical: 0, excused: 0, absent: 0, unmarked: 0 }
      });
      rollCall = await M.RollCall.findById(newRc._id).populate('blockId').lean();
    }

    return res.json({ ok: true, data: rollCall });
  } catch (err) {
    return next(err);
  }
}));

// Warden Opens Roll Call
router.post('/rollcalls/:id/open', requireWarden, validate(S['POST /rollcalls/:id/open']), asyncHandler(async (req, res, next) => {
  try {
    const rollCall = await M.RollCall.findById(req.params.id);
    if (!rollCall) return res.status(404).json({ error: 'Roll call not found' });
    if (!isBlockInScope(req, rollCall.blockId)) {
      return res.status(403).json({ error: 'Access denied: Roll call block is outside your assigned hostel scope' });
    }

    const today = rollCall.date;
    const blockId = rollCall.blockId;

    // Find all approved allocations in this block
    const blockRooms = await M.HostelRoom.find({ blockId }).select('_id').lean();
    const roomIds = blockRooms.map(r => r._id);

    const allocations = await M.HostelAllocation.find({
      roomId: { $in: roomIds },
      status: 'approved',
    }).populate('roomId').lean();

    const studentTrackIds = allocations.map(a => a.studentTrackId);

    // Auto-fill locked leaves/ODs
    const activeLeaves = await M.HostelLeave.find({
      studentTrackId: { $in: studentTrackIds },
      status: { $in: ['out', 'approved'] },
      from: { $lte: new Date(`${today}T23:59:59.999Z`) },
      to:   { $gte: new Date(`${today}T00:00:00.000Z`) },
    }).lean();

    const leaveByStudent = new Map(activeLeaves.map(l => [l.studentTrackId, l]));

    let leaveCount = 0;
    let medicalCount = 0;
    let excusedCount = 0;
    let unmarkedCount = 0;

    for (const alloc of allocations) {
      const sId = alloc.studentTrackId;
      const leave = leaveByStudent.get(sId);

      let initialStatus = 'Absent (unverified)';
      let method = 'system';
      let locked = false;

      if (leave) {
        if (leave.type === 'medical') {
          initialStatus = 'Medical';
          method = 'auto-medical';
          locked = true;
          medicalCount++;
        } else if (leave.type === 'od') {
          initialStatus = 'Excused';
          method = 'auto-od';
          locked = true;
          excusedCount++;
        } else if (leave.status === 'out') {
          initialStatus = 'On leave';
          method = 'auto-leave';
          locked = true;
          leaveCount++;
        } else {
          unmarkedCount++;
        }
      } else {
        unmarkedCount++;
      }

      await M.HostelAttendance.findOneAndUpdate(
        { rollCallId: rollCall._id, studentTrackId: sId, date: today },
        {
          $setOnInsert: {
            rollCallId: rollCall._id,
            date: today,
            blockId,
            roomId: alloc.roomId._id,
            studentTrackId: sId,
            status: initialStatus,
            method,
            locked,
            markedBy: 'system',
            markedAt: new Date(),
          }
        },
        { upsert: true, returnDocument: 'after' }
      );
    }

    rollCall.status = 'open';
    rollCall.openedBy = req.user.trackId || req.user.username;
    rollCall.openedAt = new Date();
    rollCall.counts = {
      total: allocations.length,
      present: 0,
      late: 0,
      leave: leaveCount,
      medical: medicalCount,
      excused: excusedCount,
      absent: 0,
      unmarked: unmarkedCount,
    };
    await rollCall.save();

    await logAction(
      req.user.trackId || req.user._id,
      req.user.name || req.user.username,
      req.user.role,
      'Hostel Roll Call Opened',
      `Opened roll call ${rollCall._id} for block ${rollCall.blockId} on ${rollCall.date}`,
      'hostel',
      'info',
      req.ip,
      req.user.sessionId,
      { module: 'hostel', subType: 'rollcall-open', rollCallId: String(rollCall._id), blockId: String(rollCall.blockId) }
    );

    return res.json({
      ok: true,
      message: 'Roll call opened. Auto-filled approved passes and locked medical/OD records.',
      data: rollCall
    });
  } catch (err) {
    return next(err);
  }
}));

// Warden Closes Roll Call (Triggers spot-checks)
router.post('/rollcalls/:id/close', requireWarden, validate(S['POST /rollcalls/:id/close']), asyncHandler(async (req, res, next) => {
  try {
    const rollCall = await M.RollCall.findById(req.params.id);
    if (!rollCall) return res.status(404).json({ error: 'Roll call not found' });
    if (!isBlockInScope(req, rollCall.blockId)) {
      return res.status(403).json({ error: 'Access denied: Roll call block is outside your assigned hostel scope' });
    }

    // Mark remaining unmarked records as Absent (unverified)
    await M.HostelAttendance.updateMany(
      {
        rollCallId: rollCall._id,
        status: 'Absent (unverified)',
        locked: false,
        method: 'system'
      },
      {
        $set: {
          status: 'Absent (unverified)',
          markedBy: 'system_close',
          markedAt: new Date()
        }
      }
    );

    // Pick random spot checks from QR-marked residents
    const qrAttendees = await M.HostelAttendance.find({
      rollCallId: rollCall._id,
      method: 'qr',
      status: 'Present',
    }).select('studentTrackId').lean();

    const hstSettings = await getSettings(['hostel']);
    const spotCheckCount = Math.max(0, Number(hstSettings?.hostel?.selfCheckIn?.spotCheckCount ?? hstSettings?.hostel?.spotCheckCount ?? 5));
    // Unbiased Fisher-Yates shuffle using crypto.randomInt (Checklist B14)
    const shuffled = [...qrAttendees];
    for (let i = shuffled.length - 1; i > 0; i--) {
      const j = crypto.randomInt(0, i + 1);
      [shuffled[i], shuffled[j]] = [shuffled[j], shuffled[i]];
    }
    const selectedSpotChecks = shuffled.slice(0, spotCheckCount).map(a => a.studentTrackId);

    if (selectedSpotChecks.length) {
      await M.HostelAttendance.updateMany(
        { rollCallId: rollCall._id, studentTrackId: { $in: selectedSpotChecks } },
        { $set: { isSpotCheck: true } }
      );
    }

    rollCall.status = 'closed';
    rollCall.closedBy = req.user.trackId || req.user.username;
    rollCall.closedAt = new Date();
    rollCall.spotCheckList = selectedSpotChecks;

    // Recount
    const stats = await M.HostelAttendance.aggregate([
      { $match: { rollCallId: rollCall._id } },
      { $group: { _id: '$status', count: { $sum: 1 } } }
    ]);

    const cMap = {};
    stats.forEach(s => { cMap[s._id] = s.count; });

    rollCall.counts = {
      total: rollCall.counts.total,
      present: cMap['Present'] || 0,
      late: cMap['Late'] || 0,
      leave: cMap['On leave'] || 0,
      medical: cMap['Medical'] || 0,
      excused: cMap['Excused'] || 0,
      absent: (cMap['Absent (unverified)'] || 0) + (cMap['Absent (confirmed)'] || 0),
      unmarked: 0,
    };
    await rollCall.save();

    await logAction(
      req.user.trackId || req.user._id,
      req.user.name || req.user.username,
      req.user.role,
      'Hostel Roll Call Closed',
      `Closed roll call ${rollCall._id} for block ${rollCall.blockId}`,
      'hostel',
      'info',
      req.ip,
      req.user.sessionId,
      { module: 'hostel', subType: 'rollcall-close', rollCallId: String(rollCall._id), blockId: String(rollCall.blockId) }
    );

    const safeRollCall = rollCall.toObject ? rollCall.toObject() : { ...rollCall };
    delete safeRollCall.qrSecret;
    return res.json({
      ok: true,
      message: `Roll call closed. ${selectedSpotChecks.length} residents selected for spot-check. Ready for verification.`,
      data: safeRollCall
    });
  } catch (err) {
    return next(err);
  }
}));

// Warden Verifies Roll Call (Finalizes Night Session)
router.post('/rollcalls/:id/verify', requireWarden, validate(S['POST /rollcalls/:id/verify']), asyncHandler(async (req, res, next) => {
  try {
    const rollCall = await M.RollCall.findById(req.params.id);
    if (!rollCall) return res.status(404).json({ error: 'Roll call not found' });
    if (!isBlockInScope(req, rollCall.blockId)) {
      return res.status(403).json({ error: 'Access denied: Roll call block is outside your assigned hostel scope' });
    }

    rollCall.status = 'verified';
    rollCall.verifiedBy = req.user.trackId || req.user.username;
    rollCall.verifiedAt = new Date();
    await rollCall.save();

    await logAction(
      req.user.trackId || req.user._id,
      req.user.name || req.user.username,
      req.user.role,
      'Hostel Roll Call Verified',
      `Verified roll call ${rollCall._id} for block ${rollCall.blockId}`,
      'hostel',
      'info',
      req.ip,
      req.user.sessionId,
      { module: 'hostel', subType: 'rollcall-verify', rollCallId: String(rollCall._id), blockId: String(rollCall.blockId) }
    );

    return res.json({ ok: true, message: 'Roll call verified and finalized.', data: rollCall });
  } catch (err) {
    return next(err);
  }
}));

// Warden Roster Sheet
router.get('/rollcalls/:id/sheet', requireWarden, validate(S['GET /rollcalls/:id/sheet']), asyncHandler(async (req, res, next) => {
  try {
    const rollCall = await M.RollCall.findById(req.params.id).populate('blockId').lean();
    if (!rollCall) return res.status(404).json({ error: 'Roll call not found' });

    if (!isBlockInScope(req, rollCall.blockId)) {
      return res.status(403).json({ error: 'Access denied: Roll call block is outside your assigned hostel scope' });
    }

    // Check HD15 privacy rule:
    const block = await M.Block.findById(rollCall.blockId._id || rollCall.blockId).populate('hostelId').lean();
    const isGirlsBlock = block && block.hostelId && block.hostelId.gender === 'girls';
    if (isGirlsBlock && !req.hostelScope.canSeeGirlsDetail) {
      return res.status(403).json({ error: 'Access restricted: Girls hostel roster details only visible to women wardens' });
    }

    const attendanceRecords = await M.HostelAttendance.find({ rollCallId: rollCall._id })
      .populate('roomId')
      .sort({ 'roomId.floor': 1, 'roomId.roomNo': 1 })
      .lean();

    const trackIds = attendanceRecords.map(r => r.studentTrackId);
    const students = await M.Student.find({ trackId: { $in: trackIds } })
      .select('fullName registerNo class section department guardians trackId')
      .lean();
    const sMap = new Map(students.map(s => [s.trackId, s]));

    const sheet = attendanceRecords.map(rec => ({
      ...rec,
      student: sMap.get(rec.studentTrackId) || null,
    }));

    return res.json({
      ok: true,
      data: {
        rollCall,
        sheet,
        counts: rollCall.counts,
      }
    });
  } catch (err) {
    return next(err);
  }
}));

// Rotating QR Token for Warden Lobby Display
router.get('/rollcalls/:id/qr', requireWarden, validate(S['GET /rollcalls/:id/qr']), asyncHandler(async (req, res, next) => {
  try {
    const rollCall = await M.RollCall.findById(req.params.id).select('+qrSecret');
    if (!rollCall) return res.status(404).json({ error: 'Roll call not found' });
    if (!isBlockInScope(req, rollCall.blockId)) {
      return res.status(403).json({ error: 'Access denied: Roll call block is outside your assigned hostel scope' });
    }
    if (rollCall.status !== 'open') {
      return res.status(400).json({ error: `Roll call is currently ${rollCall.status}. Please open it first.` });
    }

    const hstSettings = await getSettings(['hostel']);
    const rotateSec = Math.max(5, Number(hstSettings?.hostel?.qrRotateSec ?? 15));
    const token = generateQRToken(String(rollCall._id), rollCall.qrSecret, rotateSec);
    const expiresMs = (rotateSec * 1000) - (Date.now() % (rotateSec * 1000));

    return res.json({
      ok: true,
      data: {
        token,
        expiresInMs: expiresMs,
        rotateSec,
        status: rollCall.status,
      }
    });
  } catch (err) {
    return next(err);
  }
}));

// Warden Manual Exception Mark / Verification Card
router.post('/rollcalls/:id/mark', requireWarden, validate(S['POST /rollcalls/:id/mark']), asyncHandler(async (req, res, next) => {
  try {
    const { items = [] } = req.body; // [{ studentTrackId, status, note, lateMinutes }]
    if (!Array.isArray(items) || !items.length) {
      return res.status(400).json({ error: 'Items array is required' });
    }

    const rollCall = await M.RollCall.findById(req.params.id);
    if (!rollCall) return res.status(404).json({ error: 'Roll call not found' });
    if (!isBlockInScope(req, rollCall.blockId)) {
      return res.status(403).json({ error: 'Access denied: Roll call block is outside your assigned hostel scope' });
    }

    for (const item of items) {
      const { studentTrackId, status, note = '', lateMinutes = 0 } = item;
      const rec = await M.HostelAttendance.findOne({ rollCallId: rollCall._id, studentTrackId });
      if (rec) {
        rec.history.push({
          prevStatus: rec.status,
          newStatus: status,
          method: 'warden',
          by: req.user.trackId || req.user.username,
          at: new Date(),
          note
        });
        rec.status = status;
        rec.method = 'warden';
        rec.markedBy = req.user.trackId || req.user.username;
        rec.markedAt = new Date();
        rec.note = note;
        rec.lateMinutes = Number(lateMinutes) || 0;
        await rec.save();
      }
    }

    // Refresh roll call counts
    const stats = await M.HostelAttendance.aggregate([
      { $match: { rollCallId: rollCall._id } },
      { $group: { _id: '$status', count: { $sum: 1 } } }
    ]);
    const cMap = {};
    stats.forEach(s => { cMap[s._id] = s.count; });

    rollCall.counts.present = cMap['Present'] || 0;
    rollCall.counts.late = cMap['Late'] || 0;
    rollCall.counts.leave = cMap['On leave'] || 0;
    rollCall.counts.medical = cMap['Medical'] || 0;
    rollCall.counts.excused = cMap['Excused'] || 0;
    rollCall.counts.absent = (cMap['Absent (unverified)'] || 0) + (cMap['Absent (confirmed)'] || 0);
    await rollCall.save();

    await logAction(
      req.user.trackId || req.user._id,
      req.user.name || req.user.username,
      req.user.role,
      'Hostel Roll Call Marked',
      `Marked ${items.length} hostel attendance record(s) in roll call ${rollCall._id}`,
      'hostel',
      'info',
      req.ip,
      req.user.sessionId,
      { module: 'hostel', subType: 'rollcall-mark', rollCallId: String(rollCall._id), count: items.length }
    );

    return res.json({ ok: true, message: 'Roster updated successfully', counts: rollCall.counts });
  } catch (err) {
    return next(err);
  }
}));

// Warden Log Parent Phone Call
router.post('/rollcalls/:id/parent-call', requireWarden, validate(S['POST /rollcalls/:id/parent-call']), asyncHandler(async (req, res, next) => {
  try {
    const { studentTrackId, outcome, number, note = '' } = req.body;
    if (!studentTrackId || !outcome) {
      return res.status(400).json({ error: 'studentTrackId and outcome are required' });
    }

    const rollCall = await M.RollCall.findById(req.params.id).select('blockId').lean();
    if (!rollCall) return res.status(404).json({ error: 'Roll call not found' });
    if (!isBlockInScope(req, rollCall.blockId)) {
      return res.status(403).json({ error: 'Access denied: Roll call block is outside your assigned hostel scope' });
    }

    const rec = await M.HostelAttendance.findOne({ rollCallId: req.params.id, studentTrackId });
    if (!rec) return res.status(404).json({ error: 'Attendance record not found' });

    rec.parentCall = {
      status: outcome,
      number: number || '',
      calledAt: new Date(),
      by: req.user.trackId || req.user.username,
      note,
    };
    await rec.save();

    await logAction(
      req.user.trackId || req.user._id,
      req.user.name || req.user.username,
      req.user.role,
      'Hostel Parent Call Logged',
      `Logged parent call (${outcome}) for student ${studentTrackId} on roll call ${req.params.id}`,
      'hostel',
      'info',
      req.ip,
      req.user.sessionId,
      { module: 'hostel', subType: 'parent-call', rollCallId: String(req.params.id), studentTrackId, outcome }
    );

    return res.json({ ok: true, message: 'Parent call logged successfully', data: rec.parentCall });
  } catch (err) {
    return next(err);
  }
}));

// ── STUDENT SELF CHECK-IN & MOVEMENT ───

// Student Self Check-In via Rotating QR
router.post('/checkin', validate(S['POST /checkin']), asyncHandler(async (req, res, next) => {
  try {
    const hstSettings = await getSettings(['hostel']);
    const hstCfg = hstSettings?.hostel || {};
    if (hstCfg.selfCheckIn === false || hstCfg.selfCheckIn?.enabled === false) {
      return res.status(403).json({
        error: 'Hostel self check-in is currently disabled by administrator.',
        featureDisabled: true,
        disabledSettings: [{ key: 'hostel.selfCheckIn', label: 'Hostel Self Check-In (hostel.selfCheckIn)' }]
      });
    }
    const { token, deviceId, lat, lng } = req.body;
    const studentTrackId = req.user.trackId;

    if (typeof token !== 'string' || !token.trim() || token.length > 128 || !studentTrackId) {
      return res.status(400).json({ error: 'Valid token is required' });
    }
    if (deviceId !== undefined && deviceId !== null && deviceId !== '' && (typeof deviceId !== 'string' || deviceId.length > 128)) {
      return res.status(400).json({ error: 'Invalid deviceId' });
    }
    if (lat !== undefined && lat !== null && lat !== '' && (typeof lat === 'object' || !Number.isFinite(Number(lat)))) {
      return res.status(400).json({ error: 'Invalid latitude' });
    }
    if (lng !== undefined && lng !== null && lng !== '' && (typeof lng === 'object' || !Number.isFinite(Number(lng)))) {
      return res.status(400).json({ error: 'Invalid longitude' });
    }

    // Get student & current allocation
    const student = await M.Student.findOne({ trackId: studentTrackId }).populate('blockId').lean();
    if (!student || student.residency !== 'hostel' || !student.blockId) {
      return res.status(403).json({ error: 'You are not registered as an active hostel resident.' });
    }

    // Token parts
    const parts = token.split('.');
    if (parts.length !== 3) return res.status(400).json({ error: 'Invalid QR token structure' });
    const rollCallId = parts[0];

    const rollCall = await M.RollCall.findById(rollCallId).select('+qrSecret').populate('blockId');
    if (!rollCall) return res.status(404).json({ error: 'Roll call session not found' });
    if (rollCall.status !== 'open') {
      return res.status(400).json({ error: `Roll call is ${rollCall.status}. Check-in is not open.` });
    }

    // Verify block match
    if (String(rollCall.blockId._id || rollCall.blockId) !== String(student.blockId._id || student.blockId)) {
      return res.status(403).json({ error: 'QR does not belong to your assigned block.' });
    }

    // Verify HMAC token
    const rotateSec = Math.max(5, Number(hstCfg.qrRotateSec ?? 15));
    const tokenCheck = verifyQRToken(token, rollCall.qrSecret, rotateSec);
    if (!tokenCheck.valid) {
      return res.status(400).json({ error: tokenCheck.error || 'Token expired or invalid' });
    }

    // Device Binding Check (gated by hostel.selfCheckIn.requireBoundDevice)
    const requireBoundDevice = hstCfg.selfCheckIn?.requireBoundDevice !== false;
    if (requireBoundDevice) {
      const existingBindingCount = await M.DeviceBinding.countDocuments({ studentTrackId });
      const trustedStudentDev = await M.StudentDevice.findOne({ studentTrackId, status: 'TRUSTED' }).select('deviceTrackId').lean();
      if (existingBindingCount > 0 || trustedStudentDev) {
        if (!deviceId || typeof deviceId !== 'string' || !deviceId.trim()) {
          return res.status(403).json({ error: 'Bound deviceId is required to check in.' });
        }
        const binding = await M.DeviceBinding.findOne({ studentTrackId, deviceId, active: true }, null, { sanitizeFilter: true });
        if (!binding && (!trustedStudentDev || trustedStudentDev.deviceTrackId !== deviceId)) {
          return res.status(403).json({
            error: 'Unrecognised device. You can only check in from your approved bound phone. Request a device change from your warden.'
          });
        }
      } else if (deviceId) {
        await M.DeviceBinding.create({
          studentTrackId,
          deviceId,
          label: 'Primary Phone',
          active: true,
          boundAt: new Date()
        });
      }
    }

    // Geofence verification (gated by hostel.selfCheckIn.requireGeofence)
    const blockDoc = await M.Block.findById(student.blockId).populate('hostelId').lean();
    const requireGeofence = hstCfg.selfCheckIn?.requireGeofence !== false;
    const fence = blockDoc && blockDoc.hostelId && blockDoc.hostelId.geofence;
    if (requireGeofence && fence && fence.lat !== undefined && fence.lat !== null && fence.lng !== undefined && fence.lng !== null) {
      const hasLat = lat !== undefined && lat !== null && lat !== '' && Number.isFinite(Number(lat));
      const hasLng = lng !== undefined && lng !== null && lng !== '' && Number.isFinite(Number(lng));
      if (!hasLat || !hasLng) {
        return res.status(403).json({ error: 'GPS coordinates (lat, lng) are required to check in within hostel geofence.' });
      }
      const geoCheck = await verifyCampusGeofence({ lat: Number(lat), lng: Number(lng), customGeofence: fence });
      if (!geoCheck.inside) {
        return res.status(403).json({ error: 'You must be physically inside the hostel premises to check in.' });
      }
    }

    // Record Attendance
    const today = rollCall.date;
    const existingRec = await M.HostelAttendance.findOne({ rollCallId: rollCall._id, studentTrackId });
    if (existingRec && existingRec.locked) {
      return res.status(400).json({ error: `Your attendance is locked as ${existingRec.status} (approved leave or medical).` });
    }

    // Check if back after curfew using institution timezone (utils/institutionTime)
    const curfewStr = (blockDoc && blockDoc.hostelId && blockDoc.hostelId.curfew) || '21:00';
    const [cHour, cMin] = curfewStr.split(':').map(Number);
    const now = new Date();
    const instTime = await nowParts(now);
    const [instHour, instMin] = String(instTime.hhmm || '00:00').split(':').map(Number);
    const isLate = instHour > cHour || (instHour === cHour && instMin > cMin);
    const lateMinutes = isLate ? ((instHour - cHour) * 60 + (instMin - cMin)) : 0;

    const newStatus = isLate ? 'Late' : 'Present';

    const updated = await M.HostelAttendance.findOneAndUpdate(
      { rollCallId: rollCall._id, studentTrackId },
      {
        $set: {
          status: newStatus,
          method: 'qr',
          markedBy: studentTrackId,
          markedAt: now,
          lateMinutes,
        },
        $push: {
          history: {
            prevStatus: existingRec ? existingRec.status : 'Absent (unverified)',
            newStatus,
            method: 'qr',
            by: studentTrackId,
            at: now,
            note: isLate ? `Checked in late by ${lateMinutes}m` : 'QR scan in block lobby'
          }
        }
      },
      { returnDocument: 'after', upsert: true }
    );

    // Increment roll call present/late count
    if (isLate) {
      rollCall.counts.late = (rollCall.counts.late || 0) + 1;
    } else {
      rollCall.counts.present = (rollCall.counts.present || 0) + 1;
    }
    if (rollCall.counts.unmarked > 0) rollCall.counts.unmarked -= 1;
    await rollCall.save();

    await logAction(
      studentTrackId,
      student.fullName || req.user.name || studentTrackId,
      'student',
      'Hostel Check-In',
      `Student ${studentTrackId} checked in for roll call ${rollCall._id} (${newStatus})`,
      'hostel',
      'info',
      req.ip,
      req.user.sessionId,
      { module: 'hostel', subType: 'checkin', rollCallId: String(rollCall._id), status: newStatus }
    );

    return res.json({
      ok: true,
      message: isLate ? `Checked in! Recorded as LATE (${lateMinutes} min after curfew).` : 'Checked in successfully! You are marked PRESENT.',
      data: updated
    });
  } catch (err) {
    return next(err);
  }
}));

// Student Movement: "Leaving now" / "I'm back"
router.post('/movement', validate(S['POST /movement']), asyncHandler(async (req, res, next) => {
  try {
    const { direction, leaveId, lat, lng, deviceId } = req.body;
    const studentTrackId = req.user.trackId;

    if (!direction || !leaveId || !studentTrackId) {
      return res.status(400).json({ error: 'direction (out|back) and leaveId are required' });
    }

    const leave = await M.HostelLeave.findById(leaveId);
    if (!leave) return res.status(404).json({ error: 'Pass record not found' });
    if (leave.studentTrackId !== studentTrackId) {
      return res.status(403).json({ error: 'Unauthorized: Pass does not belong to you' });
    }
    if (!['approved', 'out'].includes(leave.status)) {
      return res.status(400).json({ error: `Cannot record movement for pass with status ${leave.status}` });
    }

    // Device binding check if configured
    const existingBindingCount = await M.DeviceBinding.countDocuments({ studentTrackId });
    if (existingBindingCount > 0) {
      if (!deviceId || typeof deviceId !== 'string' || !deviceId.trim()) {
        return res.status(403).json({ error: 'Bound deviceId is required to record movement.' });
      }
      const binding = await M.DeviceBinding.findOne({ studentTrackId, deviceId, active: true }, null, { sanitizeFilter: true });
      if (!binding) {
        return res.status(403).json({ error: 'Unrecognised device. Movement must be recorded from your approved bound phone.' });
      }
    }

    // Geofence check (required whenever hostel geofence is configured)
    const student = await M.Student.findOne({ trackId: studentTrackId }).populate('blockId').lean();
    let geoStatus = 'ok';
    if (student && student.blockId) {
      const blockDoc = await M.Block.findById(student.blockId).populate('hostelId').lean();
      const fence = blockDoc && blockDoc.hostelId && blockDoc.hostelId.geofence;
      if (fence && fence.lat !== undefined && fence.lat !== null && fence.lng !== undefined && fence.lng !== null) {
        const hasLat = lat !== undefined && lat !== null && lat !== '' && Number.isFinite(Number(lat));
        const hasLng = lng !== undefined && lng !== null && lng !== '' && Number.isFinite(Number(lng));
        if (!hasLat || !hasLng) {
          return res.status(403).json({ error: 'GPS coordinates (lat, lng) are required to record hostel movement.' });
        }
        const geoCheck = await verifyCampusGeofence({ lat: Number(lat), lng: Number(lng), customGeofence: fence });
        geoStatus = geoCheck.inside ? 'ok' : 'outside';
        if (!geoCheck.inside) {
          return res.status(403).json({ error: 'You must be physically inside the hostel premises to record movement.' });
        }
      }
    }

    const now = new Date();
    let isLate = false;
    let lateMinutes = 0;

    if (direction === 'out') {
      leave.status = 'out';
      leave.actualOut = now;
      await leave.save();
    } else if (direction === 'back') {
      leave.status = 'returned';
      leave.actualBack = now;

      // Check if returned after scheduled pass time
      if (now > new Date(leave.to)) {
        isLate = true;
        lateMinutes = Math.round((now.getTime() - new Date(leave.to).getTime()) / 60000);
        leave.isLate = true;
        leave.lateMinutes = lateMinutes;
      }
      await leave.save();
    }

    const movement = await M.MovementEvent.create({
      studentTrackId,
      leaveId: leave._id,
      direction,
      at: now,
      geo: geoStatus,
      late: isLate,
      lateMinutes,
      deviceId: deviceId || '',
    });

    await logAction(
      studentTrackId,
      req.user.name || studentTrackId,
      'student',
      'Hostel Movement Recorded',
      `Student ${studentTrackId} recorded ${direction} for pass ${leave._id}`,
      'hostel',
      'info',
      req.ip,
      req.user.sessionId,
      { module: 'hostel', subType: 'movement', direction, leaveId: String(leave._id), isLate }
    );

    return res.json({
      ok: true,
      message: direction === 'out' ? 'Recorded departure! Safe travels.' : (isLate ? `Recorded return! Logged as LATE (${lateMinutes} min).` : 'Welcome back! Return recorded.'),
      data: { leave, movement }
    });
  } catch (err) {
    return next(err);
  }
}));

// Device Binding Request
router.post('/device/bind', validate(S['POST /device/bind']), asyncHandler(async (req, res, next) => {
  try {
    const { deviceId, label = 'Mobile Device' } = req.body;
    const studentTrackId = req.user.trackId;
    if (!deviceId || typeof deviceId !== 'string' || deviceId.trim().length < 6) {
      return res.status(400).json({ error: 'Valid deviceId (min 6 characters) is required' });
    }

    const trustedDev = await M.StudentDevice.findOne({ studentTrackId, status: 'TRUSTED' }).select('deviceTrackId').lean();
    if (trustedDev && trustedDev.deviceTrackId !== deviceId) {
      return res.status(403).json({ error: 'Device ID does not match your registered trusted device. Request approval from your warden.' });
    }

    const existing = await M.DeviceBinding.findOne({ studentTrackId, deviceId }, null, { sanitizeFilter: true });
    if (existing) {
      return res.json({ ok: true, message: 'Device already registered', data: existing });
    }

    const count = await M.DeviceBinding.countDocuments({ studentTrackId });
    // First device requires matching trusted device if one exists; otherwise auto-approved only for first bind, secondary requires warden approval
    const isAuto = count === 0 && !trustedDev;

    const binding = await M.DeviceBinding.create({
      studentTrackId,
      deviceId,
      label,
      active: isAuto,
      approvedBy: isAuto ? 'system_auto' : null,
      boundAt: new Date()
    });

    await logAction(
      studentTrackId,
      req.user.name || studentTrackId,
      'student',
      'Hostel Device Bind Requested',
      `Student ${studentTrackId} bound device ${deviceId} (autoApproved=${isAuto})`,
      'hostel',
      'info',
      req.ip,
      req.user.sessionId,
      { module: 'hostel', subType: 'device-bind', bindingId: String(binding._id), isAuto }
    );

    return res.json({
      ok: true,
      message: isAuto ? 'Device bound successfully!' : 'Device binding request submitted to warden for approval.',
      data: binding
    });
  } catch (err) {
    return next(err);
  }
}));

// Warden: Approve Device Binding
router.post('/devices/:id/approve', requireWarden, validate(S['POST /devices/:id/approve']), asyncHandler(async (req, res, next) => {
  try {
    const binding = await M.DeviceBinding.findById(req.params.id);
    if (!binding) return res.status(404).json({ error: 'Binding request not found' });

    const student = await M.Student.findOne({ trackId: binding.studentTrackId }).select('blockId').lean();
    if (!isBlockInScope(req, student?.blockId)) {
      return res.status(403).json({ error: 'Access denied: Resident block is outside your assigned hostel scope' });
    }

    // Deactivate previous devices
    await M.DeviceBinding.updateMany(
      { studentTrackId: binding.studentTrackId, _id: { $ne: binding._id } },
      { $set: { active: false } }
    );

    binding.active = true;
    binding.approvedBy = req.user.trackId || req.user.username;
    await binding.save();

    await logAction(
      req.user.trackId || req.user._id,
      req.user.name || req.user.username,
      req.user.role,
      'Hostel Device Binding Approved',
      `Approved device binding ${binding._id} for student ${binding.studentTrackId}`,
      'hostel',
      'info',
      req.ip,
      req.user.sessionId,
      { module: 'hostel', subType: 'device-bind-approve', bindingId: String(binding._id), studentTrackId: binding.studentTrackId }
    );

    return res.json({ ok: true, message: 'Device binding approved. Previous devices deactivated.', data: binding });
  } catch (err) {
    return next(err);
  }
}));

// ── LEAVES & OUTINGS ENDPOINTS ─

// Apply for Outing / Home Leave
router.post('/leaves', validate(S['POST /leaves']), asyncHandler(async (req, res, next) => {
  try {
    const { type, from, to, destination, reason } = req.body;
    const studentTrackId = req.user.trackId;

    const hstSettings = await getSettings(['hostel']);
    const hstCfg = hstSettings?.hostel || {};
    if (type === 'outing' && (hstCfg.outing === false || hstCfg.outing?.enabled === false)) {
      return res.status(403).json({
        error: 'Hostel outing passes are currently disabled by administrator.',
        featureDisabled: true,
        disabledSettings: [{ key: 'hostel.outing', label: 'Hostel Outing Pass (hostel.outing)' }]
      });
    }
    if (type === 'home' && (hstCfg.homeLeave === false || hstCfg.homeLeave?.enabled === false)) {
      return res.status(403).json({
        error: 'Hostel home leave applications are currently disabled by administrator.',
        featureDisabled: true,
        disabledSettings: [{ key: 'hostel.homeLeave', label: 'Hostel Home Leave (hostel.homeLeave)' }]
      });
    }

    if (!type || !from || !to || !destination || !reason) {
      return res.status(400).json({ error: 'type, from, to, destination, and reason are required' });
    }

    const fromDate = new Date(from);
    const toDate = new Date(to);
    if (isNaN(fromDate) || isNaN(toDate) || fromDate >= toDate) {
      return res.status(400).json({ error: 'Invalid dates: to date must be after from date' });
    }

    let autoApproved = false;
    let initialStatus = 'pending_warden';

    // Smart checks for Local Outing (governed by hostel.outing settings)
    if (type === 'outing') {
      const outingCfg = (hstCfg.outing && typeof hstCfg.outing === 'object') ? hstCfg.outing : {};
      const autoApproveEnabled = outingCfg.autoApprove !== false;
      const sameDayOnly = outingCfg.sameDayOnly !== false;
      const notDuringClassHours = outingCfg.notDuringClassHours !== false;
      const maxPerWeek = Number.isFinite(Number(outingCfg.maxPerWeek)) ? Number(outingCfg.maxPerWeek) : 3;

      const isSameDay = fromDate.toDateString() === toDate.toDateString();
      if (sameDayOnly && !isSameDay) {
        return res.status(400).json({ error: 'Outing passes must start and end on the same day.' });
      }

      if (notDuringClassHours && isSameDay) {
        const fromParts = await nowParts(fromDate);
        const toParts = await nowParts(toDate);
        if (fromParts.dateStr && fromParts.hhmm && toParts.hhmm) {
          const { loadTodayPlan } = require('../services/studentPortal/todayPlan');
          const plan = await loadTodayPlan({ trackId: studentTrackId }, fromParts);
          if (plan && !plan.error && !plan.noClass && !plan.isHoliday && Array.isArray(plan.todaySchedule)) {
            const conflictingSlot = plan.todaySchedule.find(s => {
              if (!s || s.isCancelled || !s.start || !s.end || s.start === '—' || s.end === '—') return false;
              return fromParts.hhmm < s.end && toParts.hhmm > s.start;
            });
            if (conflictingSlot) {
              return res.status(400).json({
                error: `Outing passes cannot overlap scheduled class hours (${conflictingSlot.label || ('Period ' + conflictingSlot.period)}: ${conflictingSlot.start}–${conflictingSlot.end}).`
              });
            }
          }
        }
      }

      const toHour = toDate.getHours();
      const beforeCurfew = toHour < 21 || (toHour === 21 && toDate.getMinutes() === 0);

      const oneWeekAgo = new Date(Date.now() - 7 * 86400000);
      const pastOutingsCount = await M.HostelLeave.countDocuments({
        studentTrackId,
        type: 'outing',
        createdAt: { $gte: oneWeekAgo },
        status: { $in: ['approved', 'out', 'returned'] }
      });

      if (autoApproveEnabled && (!sameDayOnly || isSameDay) && beforeCurfew && pastOutingsCount < maxPerWeek) {
        autoApproved = true;
        initialStatus = 'approved';
      }
    }

    // Home leave policy checks (governed by hostel.homeLeave settings)
    if (type === 'home') {
      const hlCfg = (hstCfg.homeLeave && typeof hstCfg.homeLeave === 'object') ? hstCfg.homeLeave : {};
      const blackoutDates = Array.isArray(hlCfg.blackoutDates) ? hlCfg.blackoutDates : [];
      if (blackoutDates.length > 0) {
        const fromStr = todayIST(fromDate);
        const toStr = todayIST(toDate);
        const hitBlackout = blackoutDates.find(d => typeof d === 'string' && d >= fromStr && d <= toStr);
        if (hitBlackout) {
          return res.status(400).json({ error: `Home leave cannot include blackout date (${hitBlackout}).` });
        }
      }
      const daysPerMonth = Number(hlCfg.daysPerMonth);
      if (Number.isFinite(daysPerMonth) && daysPerMonth > 0) {
        const requestedDays = Math.max(1, Math.ceil((toDate - fromDate) / 86400000));
        const monthStart = new Date(fromDate.getFullYear(), fromDate.getMonth(), 1);
        const monthEnd = new Date(fromDate.getFullYear(), fromDate.getMonth() + 1, 0, 23, 59, 59, 999);
        const existingLeaves = await M.HostelLeave.find({
          studentTrackId,
          type: 'home',
          from: { $gte: monthStart, $lte: monthEnd },
          status: { $in: ['pending_warden', 'approved', 'out', 'returned'] }
        }).select('from to').lean();
        const usedDays = existingLeaves.reduce((acc, l) => acc + Math.max(1, Math.ceil((new Date(l.to) - new Date(l.from)) / 86400000)), 0);
        if (usedDays + requestedDays > daysPerMonth) {
          return res.status(400).json({ error: `Monthly home leave limit (${daysPerMonth} days) exceeded.` });
        }
      }
    }

    // Smart checks for Home Leave
    let academicLeaveId = null;
    if (type === 'home') {
      // Check if dates span working days
      const daysDiff = Math.ceil((toDate - fromDate) / 86400000);
      const includesWorkingDays = daysDiff > 2 || [1, 2, 3, 4, 5].includes(fromDate.getDay()) || [1, 2, 3, 4, 5].includes(toDate.getDay());

      if (includesWorkingDays && (M.StudentLeaveRequest || M.StudentLeave)) {
        // Auto-create linked academic leave
        const student = await M.Student.findOne({ trackId: studentTrackId }).lean();
        if (student) {
          const cls = student.classId ? await M.Class.findById(student.classId).lean() : null;
          const fromDateStr = todayIST(fromDate);
          const toDateStr = todayIST(toDate);
          const { getNextRequestId } = require('../utils/requestIds');
          const requestId = await getNextRequestId('LV').catch(() => 'LV-' + Date.now());

          let advisorId = null;
          let advisorTrackId = '';
          let advisorName = '';
          if (cls) {
            const adv = await M.Teacher.findOne({
              'specials.option': 'isClassAdvisor',
              $or: [
                { 'specials.key': cls.name },
                { 'specials.key': cls.trackId },
                { 'specials.value': cls.name },
                { 'specials.value': cls.trackId },
                { 'specials.value': true, 'specials.key': cls.name }
              ]
            }, 'trackId fullName name').lean();
            if (adv) {
              advisorTrackId = adv.trackId;
              advisorName = adv.fullName || adv.name;
              advisorId = adv._id;
            }
          }

          if (student.classId) {
            const LeaveModel = M.StudentLeaveRequest || M.StudentLeave;
            const acadLeave = await LeaveModel.create({
              requestId,
              studentId: student._id,
              studentTrackId: student.trackId,
              studentName: student.fullName || student.name || 'Student',
              studentRegNo: student.registerNo || student.admissionNo || '—',
              classId: student.classId,
              className: cls?.name || student.class || 'Unknown Class',
              deptId: student.deptId || cls?.deptId || null,
              deptName: student.department || cls?.deptName || '',
              advisorId,
              advisorTrackId,
              advisorName,
              category: 'Leave',
              leaveCategory: 'Personal',
              leaveType: 'Casual Leave',
              slot: 'Full Day',
              coverage: 'full_day',
              periods: [],
              fromDate: fromDateStr,
              toDate: toDateStr,
              dates: [fromDateStr, toDateStr],
              daysCount: Math.max(1, daysDiff),
              reason: `Hostel Home Leave: ${reason}`,
              status: 'Pending',
              filedByAdvisor: false,
            });
            academicLeaveId = acadLeave._id;
          }
        }
        initialStatus = 'pending_parent_call';
      } else {
        initialStatus = 'pending_parent_call';
      }
    }

    const newLeave = await M.HostelLeave.create({
      studentTrackId,
      type,
      from: fromDate,
      to: toDate,
      destination,
      reason,
      autoApproved,
      status: initialStatus,
      academicLeaveId,
      parentCall: { status: 'pending' },
    });

    return res.json({
      ok: true,
      message: autoApproved ? 'Outing auto-approved within allowance! Your pass is active.' : 'Leave application submitted. Awaiting approval.',
      data: newLeave
    });
  } catch (err) {
    return next(err);
  }
}));

// List Leaves
router.get('/leaves', validate(S['GET /leaves']), asyncHandler(async (req, res, next) => {
  try {
    if (!req.hostelScope.isStudent && !req.hostelScope.isWarden && !req.hostelScope.isAdmin) {
      return res.status(403).json({ error: 'Warden, Admin, or Student access required' });
    }

    const status = sanitizeToString(req.query.status);
    const studentTrackId = sanitizeToString(req.query.studentTrackId);
    const filter = {};
    if (status) filter.status = status;
    if (studentTrackId) filter.studentTrackId = studentTrackId;

    if (req.hostelScope.isStudent && !req.hostelScope.isWarden && !req.hostelScope.isAdmin) {
      filter.studentTrackId = req.user.trackId;
    } else if (req.hostelScope.isWarden && !req.hostelScope.isAdmin && !(req.hostelScope.assignedBlockIds || []).length) {
      return res.json({ ok: true, data: [] });
    }

    const leaves = await M.HostelLeave.find(filter).sort({ createdAt: -1 }).lean();
    const trackIds = leaves.map(l => l.studentTrackId);

    const students = await M.Student.find({ trackId: { $in: trackIds } })
      .select('fullName registerNo class section department guardians trackId blockId')
      .populate({ path: 'blockId', populate: { path: 'hostelId' } })
      .lean();
    const sMap = new Map(students.map(s => [s.trackId, s]));

    const isStudentOnly = req.hostelScope.isStudent && !req.hostelScope.isWarden && !req.hostelScope.isAdmin;
    const filteredLeaves = leaves.filter(l => {
      if (isStudentOnly) return l.studentTrackId === req.user.trackId;
      const stu = sMap.get(l.studentTrackId);
      if (!stu || !stu.blockId) return false;
      if (req.hostelScope.isWarden && !req.hostelScope.isAdmin) {
        if (!isBlockInScope(req, stu.blockId)) return false;
      }
      const isGirls = stu.blockId.hostelId && stu.blockId.hostelId.gender === 'girls';
      if (isGirls && !req.hostelScope.canSeeGirlsDetail) return false;
      return true;
    });

    const enriched = filteredLeaves.map(l => ({
      ...l,
      student: sMap.get(l.studentTrackId) || null,
    }));

    return res.json({ ok: true, data: enriched });
  } catch (err) {
    return next(err);
  }
}));

// Warden: Approve Leave
router.post('/leaves/:id/approve', requireWarden, validate(S['POST /leaves/:id/approve']), asyncHandler(async (req, res, next) => {
  try {
    const leave = await M.HostelLeave.findById(req.params.id);
    if (!leave) return res.status(404).json({ error: 'Leave not found' });

    const student = await M.Student.findOne({ trackId: leave.studentTrackId }).select('blockId').lean();
    if (!isBlockInScope(req, student?.blockId)) {
      return res.status(403).json({ error: 'Access denied: Resident block is outside your assigned hostel scope' });
    }

    leave.status = 'approved';
    leave.decidedBy = req.user.trackId || req.user.username;
    leave.decidedAt = new Date();
    await leave.save();

    await logAction(
      req.user.trackId || req.user._id,
      req.user.name || req.user.username,
      req.user.role,
      'Hostel Leave Approved',
      `Approved hostel pass ${leave._id} for student ${leave.studentTrackId}`,
      'hostel',
      'info',
      req.ip,
      req.user.sessionId,
      { module: 'hostel', subType: 'leave-approve', leaveId: String(leave._id), studentTrackId: leave.studentTrackId }
    );

    return res.json({ ok: true, message: 'Pass approved', data: leave });
  } catch (err) {
    return next(err);
  }
}));

// Warden: Reject Leave
router.post('/leaves/:id/reject', requireWarden, validate(S['POST /leaves/:id/reject']), asyncHandler(async (req, res, next) => {
  try {
    const { reason = 'Rejected by warden' } = req.body;
    const leave = await M.HostelLeave.findById(req.params.id);
    if (!leave) return res.status(404).json({ error: 'Leave not found' });

    const student = await M.Student.findOne({ trackId: leave.studentTrackId }).select('blockId').lean();
    if (!isBlockInScope(req, student?.blockId)) {
      return res.status(403).json({ error: 'Access denied: Resident block is outside your assigned hostel scope' });
    }

    leave.status = 'rejected';
    leave.decisionNote = reason;
    leave.decidedBy = req.user.trackId || req.user.username;
    leave.decidedAt = new Date();
    await leave.save();

    await logAction(
      req.user.trackId || req.user._id,
      req.user.name || req.user.username,
      req.user.role,
      'Hostel Leave Rejected',
      `Rejected hostel pass ${leave._id} for student ${leave.studentTrackId}`,
      'hostel',
      'warning',
      req.ip,
      req.user.sessionId,
      { module: 'hostel', subType: 'leave-reject', leaveId: String(leave._id), studentTrackId: leave.studentTrackId }
    );

    return res.json({ ok: true, message: 'Pass rejected', data: leave });
  } catch (err) {
    return next(err);
  }
}));

// ── REPORTS & SNAPSHOTS ───

// Night Report (07:00 summary)
router.get('/reports/night', validate(S['GET /reports/night']), asyncHandler(async (req, res, next) => {
  try {
    if (!req.hostelScope.isWarden && !req.hostelScope.isAdmin && !req.hostelScope.isPrincipal) {
      return res.status(403).json({ error: 'Access denied: Only Wardens, Principals, or Administrators may access this hostel resource' });
    }

    const date = sanitizeToString(req.query.date) || getTodayIST();
    const blockId = sanitizeToString(req.query.blockId);

    const query = { date };
    const isScopedWarden = req.hostelScope.isWarden && !req.hostelScope.isAdmin && !req.hostelScope.isPrincipal;
    if (blockId) {
      if (isScopedWarden && !(req.hostelScope.assignedBlockIds || []).some(bid => String(bid) === String(blockId))) {
        return res.status(403).json({ error: 'Access denied: block is outside your assigned hostel scope' });
      }
      query.blockId = blockId;
    } else if (isScopedWarden) {
      query.blockId = { $in: req.hostelScope.assignedBlockIds };
    }

    const rollCalls = await M.RollCall.find(query).select('-qrSecret').populate({
      path: 'blockId',
      populate: { path: 'hostelId' }
    }).lean();
    const reports = [];

    for (const rc of rollCalls) {
      const hostelGender = String(rc.blockId?.hostelId?.gender || '').toLowerCase();
      const canSeeDetail = !hostelGender.includes('girl') && !hostelGender.includes('female')
        ? true
        : Boolean(req.hostelScope.canSeeGirlsDetail || req.hostelScope.isAdmin || req.hostelScope.isPrincipal);
      const absences = await M.HostelAttendance.find({
        rollCallId: rc._id,
        status: { $in: ['Absent (unverified)', 'Absent (confirmed)', 'Overdue'] }
      }).populate('roomId').lean();

      const studentTrackIds = absences.map(a => a.studentTrackId);
      const studentSelect = canSeeDetail
        ? 'fullName registerNo class section department guardians trackId'
        : 'fullName registerNo class section department trackId';
      const students = await M.Student.find({ trackId: { $in: studentTrackIds } })
        .select(studentSelect)
        .lean();
      const sMap = new Map(students.map(s => [s.trackId, s]));

      reports.push({
        rollCall: rc,
        counts: rc.counts,
        absentResidents: absences.map(a => ({
          ...a,
          student: sMap.get(a.studentTrackId) || null,
        }))
      });
    }

    return res.json({ ok: true, data: reports });
  } catch (err) {
    return next(err);
  }
}));

// Controller / Principal Hostel Snapshot
router.get('/summary', validate(S['GET /summary']), asyncHandler(async (req, res, next) => {
  try {
    if (!req.hostelScope.isWarden && !req.hostelScope.isAdmin && !req.hostelScope.isPrincipal) {
      return res.status(403).json({ error: 'Access denied: Only Wardens, Principals, or Administrators may access this hostel resource' });
    }

    const today = getTodayIST();
    const hostels = await M.Hostel.find().lean();
    const summary = [];

    for (const h of hostels) {
      const blocks = await M.Block.find({ hostelId: h._id }).select('_id').lean();
      const bIds = blocks.map(b => b._id);

      const rollCalls = await M.RollCall.find({ date: today, blockId: { $in: bIds } }).lean();

      let total = 0, present = 0, late = 0, leave = 0, medical = 0, absent = 0, overdue = 0;
      rollCalls.forEach(rc => {
        total += rc.counts.total || 0;
        present += rc.counts.present || 0;
        late += rc.counts.late || 0;
        leave += rc.counts.leave || 0;
        medical += rc.counts.medical || 0;
        absent += rc.counts.absent || 0;
      });

      // Find overdue leaves
      const overdues = await M.HostelLeave.countDocuments({
        status: 'overdue',
        from: { $lte: new Date(`${today}T23:59:59.999Z`) },
      });

      summary.push({
        hostelId: h._id,
        code: h.code,
        name: h.name,
        gender: h.gender,
        curfew: h.curfew,
        counts: {
          totalResidents: total,
          inside: present + late,
          onLeave: leave,
          medical,
          late,
          absent,
          overdue: overdues,
        },
        // HD15 rule: If girls' hostel and user cannot see girls' detail, mark as counts-only
        countsOnly: h.gender === 'girls' && !req.hostelScope.canSeeGirlsDetail,
      });
    }

    return res.json({ ok: true, data: summary });
  } catch (err) {
    return next(err);
  }
}));

// Cross-checks endpoint
router.get('/cross-checks', validate(S['GET /cross-checks']), asyncHandler(async (req, res, next) => {
  try {
    if (!req.hostelScope.isWarden && !req.hostelScope.isAdmin && !req.hostelScope.isPrincipal) {
      return res.status(403).json({ error: 'Access denied: Only Wardens, Principals, or Administrators may access this hostel resource' });
    }

    const date = req.query.date || getTodayIST();
    const alerts = await runHostelCrossChecks(date);
    return res.json({ ok: true, data: alerts });
  } catch (err) {
    return next(err);
  }
}));

module.exports = router;
