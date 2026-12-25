'use strict';

/** Sends a file stream to the client. A read error ends this one response and never reaches the process-level handler. */
function pipeSafe(stream, res) {
  stream.on('error', (err) => {
    console.warn('[File stream] Could not read a stored file:', err && err.message);
    if (!res.headersSent) {
      ['Content-Length', 'Content-Range', 'Content-Disposition', 'Cache-Control'].forEach(h => res.removeHeader(h));
      res.status(500).json({ error: 'The file could not be read' });
    } else {
      res.destroy();
    }
  });
  res.on('close', () => { if (typeof stream.destroy === 'function') stream.destroy(); });
  return stream.pipe(res);
}

module.exports = { pipeSafe };
