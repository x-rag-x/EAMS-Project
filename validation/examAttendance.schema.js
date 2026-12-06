'use strict';

const { z } = require('zod');
const f = require('../validation/fields');

const hallNoSchema = z.string().trim().min(1, 'hallNo is required').max(64, 'hallNo must be at most 64 characters')
  .refine(v => !/[\u0000-\u001F\u007F]/.test(v), { message: 'hallNo contains control characters' });

const examRecordSchema = z.object({
  studentTrackId: f.ref.optional(),
  _id: f.ref.optional(),
  regNo: f.regNo.optional(),
  status: z.enum(['P', 'AB', 'present', 'absent'])
}).strict().refine(r => Boolean(r.studentTrackId || r._id), {
  message: 'Each record requires studentTrackId or _id'
});

module.exports = {
  'GET /': {
    query: z.object({
      examTrackId: f.ref.optional(),
      date: f.dateYmd.optional(),
      teacherTrackId: f.ref.optional(),
      hallNo: hallNoSchema.optional()
    }).strict()
  },
  'GET /halls-today': {
    query: z.object({
      examTrackId: f.ref,
      date: f.dateYmd.optional()
    }).strict()
  },
  'GET /:id': {
    params: z.object({ id: f.ref }).strict()
  },
  'POST /': {
    body: z.object({
      examTrackId: f.ref,
      date: f.dateYmd,
      hallNo: hallNoSchema,
      records: z.array(examRecordSchema).max(500).optional(),
      isFinalized: z.boolean().optional()
    }).strict()
  }
};
