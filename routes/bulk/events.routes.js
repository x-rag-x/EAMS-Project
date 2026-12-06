const express = require('express');
const router = express.Router();
const { registerParamChecks } = require('../../middleware/paramChecks');
registerParamChecks(router);
const { authMiddleware } = require('../../middleware/auth');
const { validate } = require('../../middleware/validate');
const S = require('../../validation/bulk.schema');
const { loadBatch, requireBulk } = require('../../services/bulk/access');
const { bus } = require('../../services/bulk/progress');

/**
 * GET /api/bulk/batches/:id/events
 * Real-time Server-Sent Events (SSE) stream for batch progress, status, and messages
 */
router.get('/batches/:id/events', authMiddleware, validate(S['GET /batches/:id/events']), requireBulk('view'), loadBatch('view'), (req, res) => {
  res.writeHead(200, {
    'Content-Type': 'text/event-stream',
    'Cache-Control': 'no-cache, no-transform',
    'Connection': 'keep-alive',
    'X-Accel-Buffering': 'no'
  });

  const sendEvent = (event) => {
    try {
      const idPrefix = event.seq ? `id: ${event.seq}\n` : '';
      const eventName = event.type || 'message';
      const dataPayload = JSON.stringify(event.data || {});
      res.write(`${idPrefix}event: ${eventName}\ndata: ${dataPayload}\n\n`);
      if (typeof res.flush === 'function') res.flush();
    } catch (err) {
      console.warn('[SSE Send Warning]:', err.message);
    }
  };

  // Initial snapshot of current batch state
  sendEvent({
    type: 'snapshot',
    data: {
      status: req.batch.status,
      progress: req.batch.progress || null,
      lastSeq: req.batch.messageSeq || 0
    }
  });

  // Subscribe to event bus for this batch
  const channel = `batch:${req.batch._id}`;
  bus.on(channel, sendEvent);

  // Keep-alive heartbeat every 15s to prevent proxy timeouts
  const heartbeatTimer = setInterval(() => {
    try {
      res.write(':hb\n\n');
      if (typeof res.flush === 'function') res.flush();
    } catch (_) {}
  }, 15000);

  // Clean up listener on connection close
  req.on('close', () => {
    clearInterval(heartbeatTimer);
    bus.off(channel, sendEvent);
  });
});

/**
 * GET /api/bulk/batches/:id/progress
 * Polling fallback endpoint for clients where SSE connection drops or is blocked
 */
router.get('/batches/:id/progress', authMiddleware, validate(S['GET /batches/:id/progress']), requireBulk('view'), loadBatch('view'), (req, res) => {
  res.json({
    ok: true,
    status: req.batch.status,
    progress: req.batch.progress || null,
    lastSeq: req.batch.messageSeq || 0
  });
});

module.exports = router;
