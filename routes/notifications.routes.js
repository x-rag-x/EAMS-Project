'use strict';

/**
 * The first notification inbox. Every notice now lives in /api/inbox; its old rows stay in the database
 * but are no longer read. This answer is for a page that was already open when the server was updated.
 */
const express = require('express');
const router = express.Router();
const { authMiddleware } = require('../middleware/auth');

router.use(authMiddleware, (req, res) => {
  res.status(410).json({ error: 'Notifications have moved. Reload the page to see them.', code: 'MOVED' });
});

module.exports = router;
