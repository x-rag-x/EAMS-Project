'use strict';

/**
 * Runs a module's own route in-process as the signed-in user, so an action or an access check goes
 * through exactly the same validation, authorization, logging and writes as the page does (N-S4, N-S5).
 * Nothing leaves the process; the caller's already-verified identity is carried over.
 */
const http = require('http');
const express = require('express');

function dispatch(router, { method, path, body, from }) {
  return new Promise(resolve => {
    const app = express();
    app.set('query parser', 'simple');
    app.use((req, res, next) => {
      req.user = from.user;
      req.access = from.access;
      req.body = body || {};
      next();
    });
    app.use(router);
    app.use((req, res) => res.status(404).json({ error: 'Not found' }));
    app.use((err, req, res, _next) => {
      console.warn('[notify] dispatched route failed', method, err.name);
      res.status(err.status || 500).json({ error: 'Internal server error' });
    });

    const req = new http.IncomingMessage({ remoteAddress: from.ip || '127.0.0.1' });
    req.method = method;
    req.url = path;
    req.headers = { 'user-agent': (from.headers && from.headers['user-agent']) || 'muster-inbox', host: 'localhost' };
    const res = new http.ServerResponse(req);
    res.end = chunk => {
      let parsed = null;
      try { parsed = chunk ? JSON.parse(String(chunk)) : null; } catch (_) { parsed = null; }
      resolve({ status: res.statusCode, body: parsed });
      return res;
    };
    app(req, res);
  });
}

module.exports = { dispatch };
