'use strict';

/**
 * tests/_infra/fakes/fakeGeocoder.js
 * Deterministic campus geofence & geocoder fake (Chennai campus default).
 */

const CAMPUS_CENTER = { lat: 13.0827, lng: 80.2707 };

function haversineMeters(lat1, lng1, lat2, lng2) {
  const R = 6371000;
  const toRad = (d) => (d * Math.PI) / 180;
  const dLat = toRad(lat2 - lat1);
  const dLng = toRad(lng2 - lng1);
  const a = Math.sin(dLat / 2) ** 2 + Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(a));
}

function createFakeGeocoder(center = CAMPUS_CENTER) {
  return {
    center,
    insidePoint(offsetMeters = 15) {
      return { lat: center.lat + offsetMeters / 111320, lng: center.lng };
    },
    outsidePoint(offsetMeters = 1500) {
      return { lat: center.lat + offsetMeters / 111320, lng: center.lng };
    },
    distanceMeters(pt) {
      return haversineMeters(center.lat, center.lng, pt.lat, pt.lng);
    },
  };
}

module.exports = { CAMPUS_CENTER, haversineMeters, createFakeGeocoder };
