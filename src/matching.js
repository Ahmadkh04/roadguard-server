// Matching: which drivers are in danger, or driving toward a danger?
//
// For every (driver, active incident) pair the database gives us:
//   distance - metres from the driver to the incident (PostGIS ST_Distance)
//   bearing  - compass direction from the driver to the incident (PostGIS ST_Azimuth)
//   heading  - the direction the driver is moving (sent by the phone)
//
// A driver is alerted when:
//   1. they are INSIDE the danger zone (distance <= radius of the incident), or
//   2. the incident is AHEAD: closer than radius + ALERT_AHEAD_M, the driver is moving
//      (speed >= ALERT_MIN_SPEED_KMH) and the incident is within ±ALERT_CONE_DEG of their heading.
import { settings } from './config.js';
import { all } from './db.js';
import { ACTIVE } from './incidents.js';

// Types that are information, not danger: shown on the map but no alert
export const NO_ALERT_TYPES = ['map_issue', 'fuel_price', 'place'];

// Smallest difference between two compass directions: angleDiff(350, 10) === 20
export function angleDiff(a, b) {
  const d = Math.abs(a - b) % 360;
  return d > 180 ? 360 - d : d;
}

// Pure decision, easy to test: 'inside', 'ahead' or null (no alert)
export function alertReason(distanceM, radiusM, bearing, heading, speedKmh) {
  if (distanceM <= radiusM) return 'inside';
  if (distanceM > radiusM + settings.alertAheadM) return null;
  if (heading == null || bearing == null || (speedKmh || 0) < settings.alertMinSpeedKmh) return null; // parked
  return angleDiff(bearing, heading) <= settings.alertConeDeg ? 'ahead' : null;
}

// Pairs of (fresh driver position, alertable incident) that should be alerted.
// Limit to one driver (they just sent a position) or one incident (it was just created/confirmed).
export async function findMatches({ userId = null, incidentId = null } = {}, db) {
  const rows = await all(
    `WITH latest AS (
        SELECT DISTINCT ON (user_id) user_id, geom, speed_kmh, heading_deg
        FROM driver_locations
        WHERE recorded_at > now() - make_interval(secs => $1)
          AND ($2::uuid IS NULL OR user_id = $2::uuid)
        ORDER BY user_id, recorded_at DESC)
     SELECT l.user_id, i.id AS incident_id, t.code AS type_code, t.name AS type_name,
            i.severity, i.status, i.confidence, i.radius_m,
            ST_Y(i.geom::geometry) AS lat, ST_X(i.geom::geometry) AS lng,
            ST_Distance(l.geom, i.geom) AS distance_m,
            degrees(ST_Azimuth(l.geom, i.geom)) AS bearing,
            l.heading_deg, l.speed_kmh
     FROM latest l
     JOIN incidents i ON ST_DWithin(l.geom, i.geom, i.radius_m + $3)
     JOIN incident_types t ON t.id = i.type_id
     WHERE ${ACTIVE}
       AND ($4::uuid IS NULL OR i.id = $4::uuid)
       AND t.code <> ALL($5)
       -- alert on confirmed incidents, and on serious ones right away (fire, accident, flood)
       AND (i.status = 'confirmed' OR i.severity = 'high')
       -- the people who reported it already know
       AND NOT EXISTS (SELECT 1 FROM reports r WHERE r.incident_id = i.id AND r.user_id = l.user_id)`,
    [settings.locationFreshS, userId, settings.alertAheadM, incidentId, NO_ALERT_TYPES],
    db,
  );

  const matches = [];
  for (const r of rows) {
    const reason = alertReason(r.distance_m, r.radius_m, r.bearing, r.heading_deg, r.speed_kmh);
    if (reason) {
      matches.push({
        userId: r.user_id, incidentId: r.incident_id, typeCode: r.type_code, typeName: r.type_name,
        severity: r.severity, status: r.status, confidence: r.confidence,
        lat: r.lat, lng: r.lng, distanceM: Math.round(r.distance_m), reason,
      });
    }
  }
  return matches;
}
