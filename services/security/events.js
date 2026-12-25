'use strict';

/** Writes the lasting security record. A write that fails never stops a sign-in; it is reported on the console. */
const M = require('../../models');

const KEEP_MS = 365 * 24 * 60 * 60 * 1000;
const str = (v, max) => String(v === undefined || v === null ? '' : v).slice(0, max);

function deviceOf(d = {}, details = {}) {
  const screen = d.screen && typeof d.screen === 'object' ? `${d.screen.width || '?'}x${d.screen.height || '?'}` : d.screen;
  return {
    installId: str(d.installId || d.deviceInstallId, 100), id: str(d.deviceId, 100), name: str(d.deviceName, 150),
    type: str(d.deviceType || details.deviceType, 32), browser: str(details.browser || d.browser, 64), os: str(details.os || d.os, 64),
    screen: str(screen, 64), timezone: str(d.timezone, 64), language: str(d.language, 64),
    touch: typeof d.touchSupport === 'boolean' ? d.touchSupport : null,
    cores: Number.isFinite(Number(d.hardwareConcurrency)) && d.hardwareConcurrency ? Number(d.hardwareConcurrency) : null
  };
}

function locationOf(l) {
  if (!l || !Number.isFinite(Number(l.latitude)) || l.latitude === null) return undefined;
  return { latitude: Number(l.latitude), longitude: Number(l.longitude), accuracy: Number.isFinite(l.accuracy) ? l.accuracy : null, address: str(l.address, 500) };
}

/**
 * record('login', { user, sessionId, reason, client, device, location, report })
 * user: { trackId, username, name, role }; client: what getClientDetails returned (ip, userAgent, browser, os).
 */
async function record(kind, { user = {}, sessionId, reason, client = {}, device, location, report } = {}) {
  try {
    const dev = deviceOf(device, client);
    let newDevice = false;
    if (kind === 'login' && user.trackId && dev.installId) {
      newDevice = !(await M.SecurityEvent.exists({ trackId: user.trackId, kind: 'login', 'device.installId': dev.installId }))
        && Boolean(await M.SecurityEvent.exists({ trackId: user.trackId, kind: 'login' }));
    }
    return await M.SecurityEvent.create({
      kind, trackId: str(user.trackId, 64), username: str(user.username, 120), name: str(user.name, 120), role: str(user.role, 32),
      sessionId: str(sessionId, 64), reason: str(reason, 64), ip: str(client.ip, 64), userAgent: str(client.userAgent, 2048),
      device: dev, location: locationOf(location), newDevice, report, expireAt: new Date(Date.now() + KEEP_MS)
    });
  } catch (err) {
    console.error('[security] record not written:', kind, err.message);
    return null;
  }
}

/** The street address arrives after the sign-in reply; copy it to the record. */
async function setAddress(sessionId, address) {
  if (!sessionId || !address) return;
  await M.SecurityEvent.updateOne({ sessionId, kind: 'login' }, { $set: { 'location.address': str(address, 500) } }).catch(() => {});
}

module.exports = { record, setAddress };
