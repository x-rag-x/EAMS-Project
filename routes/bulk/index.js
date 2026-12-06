const express = require('express');
const router = express.Router();

const metaRoutes = require('./meta.routes');
const eventsRoutes = require('./events.routes');
const batchesRoutes = require('./batches.routes');
const uploadRoutes = require('./upload.routes');
const reviewRoutes = require('./review.routes');
const windowRoutes = require('./window.routes');
const sudoRoutes = require('./sudo.routes');
const collabRoutes = require('./collab.routes');

// Route-order rule: Register literal endpoints before parameterized /batches/:id routes
router.use('/', metaRoutes);
router.use('/', eventsRoutes);
router.use('/', uploadRoutes);
router.use('/', reviewRoutes);
router.use('/', windowRoutes);
router.use('/', sudoRoutes);
router.use('/', collabRoutes);
router.use('/', batchesRoutes);

module.exports = router;
