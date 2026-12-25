'use strict';

const isLocal = u => /\/\/(localhost|127\.0\.0\.1|\[::1\])/i.test(u);

/**
 * The address people open Muster at, without a slash at the end: PRODUCTION_DOMAIN, then the public address Railway
 * gives the service, then the first public address in CORS_ORIGIN. In production it is never localhost: with nothing
 * set it is empty, and an email then has no button instead of a dead one.
 */
function siteUrl() {
  const live = [process.env.PRODUCTION_DOMAIN, process.env.RAILWAY_PUBLIC_DOMAIN, ...String(process.env.CORS_ORIGIN || '').split(',')]
    .map(v => String(v || '').trim().replace(/\/+$/, ''))
    .filter(v => v && v !== '*')
    .map(v => (/^https?:\/\//i.test(v) ? v : `${/^(localhost|127\.0\.0\.1)/i.test(v) ? 'http' : 'https'}://${v}`));
  const found = live.find(u => !isLocal(u));
  if (found) return found;
  return process.env.NODE_ENV === 'production' ? '' : `http://localhost:${Number(process.env.PORT) || 3000}`;
}

module.exports = { siteUrl };
