const { getSettings } = require('./settingsCache');

/**
 * Earth radius in meters
 */
const EARTH_RADIUS_METERS = 6371000;

/**
 * Calculate Haversine distance between two GPS coordinates in meters.
 * @param {number} lat1
 * @param {number} lng1
 * @param {number} lat2
 * @param {number} lng2
 * @returns {number} Distance in meters
 */
function haversineDistanceMeters(lat1, lng1, lat2, lng2) {
  const toRad = deg => (deg * Math.PI) / 180;
  const dLat = toRad(lat2 - lat1);
  const dLng = toRad(lng2 - lng1);

  const a =
    Math.sin(dLat / 2) * Math.sin(dLat / 2) +
    Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) *
    Math.sin(dLng / 2) * Math.sin(dLng / 2);

  const c = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
  return EARTH_RADIUS_METERS * c;
}

/**
 * Verify whether a coordinate falls inside the campus geofence.
 * @param {Object} params
 * @param {number|null} params.lat
 * @param {number|null} params.lng
 * @param {string} [params.geoStatus] - 'denied' if user refused location sharing
 * @param {Object} [params.customGeofence] - Optional { lat, lng, radiusM }
 * @returns {Promise<{ status: 'ok'|'outside'|'denied', inside: boolean, distanceM: number|null, radiusM: number }>}
 */
async function verifyCampusGeofence({ lat, lng, geoStatus = null, customGeofence = null }) {
  if (geoStatus === 'denied' || lat === null || lat === undefined || lng === null || lng === undefined) {
    return {
      status: 'denied',
      inside: false,
      distanceM: null,
      radiusM: 400
    };
  }

  let fence = customGeofence;
  if (!fence) {
    const settings = await getSettings(['controller']);
    fence = settings.controller?.campusGeofence || { lat: null, lng: null, radiusM: 400 };
  }

  const radiusM = Number(fence.radiusM) || 400;

  // If campus geofence coordinates are not configured yet, permit by default
  if (!fence.lat || !fence.lng) {
    return {
      status: 'ok',
      inside: true,
      distanceM: 0,
      radiusM,
      unconfigured: true
    };
  }

  const dist = haversineDistanceMeters(
    Number(lat),
    Number(lng),
    Number(fence.lat),
    Number(fence.lng)
  );

  const inside = dist <= radiusM;
  return {
    status: inside ? 'ok' : 'outside',
    inside,
    distanceM: Math.round(dist),
    radiusM
  };
}

/**
 * Verify attendance geolocation requirements:
 * 1) Require finite GPS coordinates and reject Null Island (0, 0) when enforced.
 * 2) Enforce maxAccuracyM when accuracy is supplied.
 * 3) Enforce campus geofence (via controller.campusGeofence setting).
 * 4) Enforce classroom radius against session coordinates when available.
 * @returns {Promise<{ ok: boolean, status?: number, isClassroomRadiusOk: boolean, isCampusGeofenceOk: boolean, locationOk: boolean, distanceM?: number|null, radiusM?: number, reason?: string }>}
 */
async function verifyAttendanceGeofence({ latitude, longitude, accuracy, session = null, attSettings = null }) {
  const settings = attSettings || await getSettings(['attendance']).then(s => s?.attendance || {}).catch(() => ({}));
  const enforceGeofence = settings.enforceAttendanceGeofence !== false;

  if (!enforceGeofence) {
    return {
      ok: true,
      isClassroomRadiusOk: true,
      isCampusGeofenceOk: true,
      locationOk: true,
      distanceM: null
    };
  }

  const hasLat = latitude !== undefined && latitude !== null && String(latitude).trim() !== '';
  const hasLng = longitude !== undefined && longitude !== null && String(longitude).trim() !== '';
  const latNum = hasLat ? Number(latitude) : NaN;
  const lngNum = hasLng ? Number(longitude) : NaN;

  if (!Number.isFinite(latNum) || !Number.isFinite(lngNum) || Math.abs(latNum) > 90 || Math.abs(lngNum) > 180 || (latNum === 0 && lngNum === 0)) {
    return {
      ok: false,
      status: 400,
      isClassroomRadiusOk: false,
      isCampusGeofenceOk: false,
      locationOk: false,
      distanceM: null,
      reason: 'Valid device geolocation (latitude and longitude) is required for attendance'
    };
  }

  const maxAccuracyM = Number(settings.attendanceMaxAccuracyM) || 100;
  if (accuracy !== undefined && accuracy !== null && String(accuracy).trim() !== '') {
    const accNum = Number(accuracy);
    if (!Number.isFinite(accNum) || accNum < 0 || accNum > maxAccuracyM) {
      return {
        ok: false,
        status: 403,
        isClassroomRadiusOk: false,
        isCampusGeofenceOk: false,
        locationOk: false,
        distanceM: null,
        reason: `Device GPS accuracy too low (${Number.isFinite(accNum) ? Math.round(accNum) : 'invalid'}m, max allowed: ${maxAccuracyM}m)`
      };
    }
  }

  const campusGeo = await verifyCampusGeofence({ lat: latNum, lng: lngNum });
  if (!campusGeo.inside && !campusGeo.unconfigured) {
    return {
      ok: false,
      status: 403,
      isClassroomRadiusOk: false,
      isCampusGeofenceOk: false,
      locationOk: false,
      distanceM: campusGeo.distanceM,
      radiusM: campusGeo.radiusM,
      reason: `Location outside campus geofence (${campusGeo.distanceM}m away, max allowed: ${campusGeo.radiusM}m)`
    };
  }

  const rawSessionLat = session?.latitude ?? session?.location?.latitude ?? session?.location?.lat;
  const rawSessionLng = session?.longitude ?? session?.location?.longitude ?? session?.location?.lng;
  const hasSessionLat = rawSessionLat !== undefined && rawSessionLat !== null && String(rawSessionLat).trim() !== '';
  const hasSessionLng = rawSessionLng !== undefined && rawSessionLng !== null && String(rawSessionLng).trim() !== '';
  const sessionLat = hasSessionLat ? Number(rawSessionLat) : NaN;
  const sessionLng = hasSessionLng ? Number(rawSessionLng) : NaN;

  if (Number.isFinite(sessionLat) && Number.isFinite(sessionLng)) {
    const ceilingRadiusM = Number(settings.attendanceMaxRadiusM) || 200;
    const rawSessionRadius = Number(session?.maxRadiusMeters);
    const maxRadiusM = (Number.isFinite(rawSessionRadius) && rawSessionRadius > 0)
      ? Math.min(rawSessionRadius, ceilingRadiusM)
      : ceilingRadiusM;
    const distance = haversineDistanceMeters(latNum, lngNum, sessionLat, sessionLng);
    if (!Number.isFinite(distance) || distance > maxRadiusM) {
      return {
        ok: false,
        status: 403,
        isClassroomRadiusOk: false,
        isCampusGeofenceOk: Boolean(campusGeo.inside),
        locationOk: false,
        distanceM: Number.isFinite(distance) ? Math.round(distance) : null,
        radiusM: maxRadiusM,
        reason: `Location too far from classroom (${Number.isFinite(distance) ? Math.round(distance) : 'unknown'}m away, max allowed: ${maxRadiusM}m)`
      };
    }
    return {
      ok: true,
      isClassroomRadiusOk: true,
      isCampusGeofenceOk: Boolean(campusGeo.inside),
      locationOk: true,
      distanceM: Math.round(distance),
      radiusM: maxRadiusM
    };
  }

  return {
    ok: true,
    isClassroomRadiusOk: true,
    isCampusGeofenceOk: Boolean(campusGeo.inside),
    locationOk: true,
    distanceM: campusGeo.distanceM,
    radiusM: campusGeo.radiusM
  };
}

module.exports = {
  haversineDistanceMeters,
  verifyCampusGeofence,
  verifyAttendanceGeofence
};
