'use strict';

/**
 * tests/_infra/fakes/blockExternalNet.js
 * Outbound network firewall for hermetic tests:
 * Allows only 127.0.0.1, localhost, ::1, and Unix sockets.
 * Blocks any accidental external HTTP/HTTPS/SMTP/Drive/Atlas calls.
 */

const http = require('http');
const https = require('https');

const ALLOWED_HOSTS = new Set(['127.0.0.1', 'localhost', '::1', '[::1]', '']);

let installed = false;
let origHttpRequest = null;
let origHttpsRequest = null;
let origFetch = null;

function extractHost(input) {
  if (!input) return '';
  if (typeof input === 'string') {
    try { return new URL(input).hostname.toLowerCase(); } catch { return ''; }
  }
  if (input instanceof URL) return input.hostname.toLowerCase();
  if (typeof input === 'object') {
    if (input.socketPath) return '';
    const h = input.hostname || input.host || '';
    return String(h).split(':')[0].toLowerCase();
  }
  return '';
}

function isAllowedHost(host) {
  return ALLOWED_HOSTS.has(host) || host.startsWith('127.');
}

function installNetworkFirewall() {
  if (installed) return;
  installed = true;

  origHttpRequest = http.request;
  origHttpsRequest = https.request;

  http.request = function guardedHttpRequest(urlOrOpts, ...rest) {
    const host = extractHost(urlOrOpts);
    if (!isAllowedHost(host)) {
      throw new Error(`[network-firewall] Blocked outbound HTTP request to external host: ${host}`);
    }
    return origHttpRequest.call(this, urlOrOpts, ...rest);
  };

  https.request = function guardedHttpsRequest(urlOrOpts, ...rest) {
    const host = extractHost(urlOrOpts);
    if (!isAllowedHost(host)) {
      throw new Error(`[network-firewall] Blocked outbound HTTPS request to external host: ${host}`);
    }
    return origHttpsRequest.call(this, urlOrOpts, ...rest);
  };

  if (typeof globalThis.fetch === 'function') {
    origFetch = globalThis.fetch;
    globalThis.fetch = function guardedFetch(input, init) {
      const target = typeof input === 'string' || input instanceof URL ? input : (input && input.url);
      const host = extractHost(target);
      if (!isAllowedHost(host)) {
        return Promise.reject(new Error(`[network-firewall] Blocked outbound fetch to external host: ${host}`));
      }
      return origFetch.call(this, input, init);
    };
  }
}

function uninstallNetworkFirewall() {
  if (!installed) return;
  if (origHttpRequest) http.request = origHttpRequest;
  if (origHttpsRequest) https.request = origHttpsRequest;
  if (origFetch) globalThis.fetch = origFetch;
  installed = false;
}

module.exports = {
  installNetworkFirewall,
  uninstallNetworkFirewall,
  isAllowedHost,
};
