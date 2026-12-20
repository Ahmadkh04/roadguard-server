// Week 11: routes that avoid dangers.
//
// 1. Ask OSRM (free OpenStreetMap router) for the fastest route and its alternatives.
// 2. For each route, PostGIS finds the active dangers whose zone touches the route line.
// 3. If the fastest route crosses a danger, try detours: a via-point beside the danger zone
//    (left and right of the road) forces the router around it.
// 4. The "safer" route = the one with the fewest dangers (then the quickest), if it beats the fastest.
//
// Search ("Where to?") uses Nominatim, OpenStreetMap's free place search.
import { settings } from './config.js';
import { all } from './db.js';
import { ACTIVE } from './incidents.js';
import { NO_ALERT_TYPES } from './matching.js';

const USER_AGENT = 'RoadGuardAI/1.0 (university graduation project)';
const DANGER_MARGIN_M = 50;     // a route passing this close to a zone counts as crossing it
const MAX_DETOUR_FACTOR = 2.0;  // a "safer" route may take at most twice as long
const EARTH_M = 6371000;
const rad = (d) => (d * Math.PI) / 180;
const deg = (r) => (r * 180) / Math.PI;

export class RoutingUnavailable extends Error {}

async function getJson(url, timeoutMs, what) {
  try {
    const res = await fetch(url, { headers: { 'User-Agent': USER_AGENT }, signal: AbortSignal.timeout(timeoutMs) });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return await res.json();
  } catch (e) {
    console.warn(`${what} failed: ${e.message}`);
    throw new RoutingUnavailable(what === 'Place search'
      ? 'Place search is not available right now.'
      : 'The routing service is not available right now.');
  }
}

// ---------------- place search ----------------

export async function geocode(q, near) {
  const params = new URLSearchParams({
    q, format: 'jsonv2', limit: '6', countrycodes: settings.geocodeCountry,
    'accept-language': 'en', addressdetails: '0',
  });
  if (near) {   // prefer results around the driver (about 50 km box)
    const [lat, lng] = near;
    params.set('viewbox', `${lng - 0.45},${lat + 0.45},${lng + 0.45},${lat - 0.45}`);
  }
  const rows = await getJson(`${settings.geocodeUrl}/search?${params}`, 10000, 'Place search');
  return rows.map((p) => {
    const parts = (p.display_name || '').split(',').map((s) => s.trim());
    return { name: p.name || parts[0], address: parts.slice(1, 4).join(', '), lat: Number(p.lat), lng: Number(p.lon) };
  });
}

// ---------------- routes ----------------

// points = [[lat, lng], ...]. Returns routes as {coords: [[lat, lng]], distance_m, duration_s}
export async function osrm(points, alternatives) {
  const path = points.map(([lat, lng]) => `${lng.toFixed(6)},${lat.toFixed(6)}`).join(';');
  const params = new URLSearchParams({ overview: 'full', geometries: 'geojson', alternatives: alternatives ? '3' : 'false' });
  const data = await getJson(`${settings.osrmUrl}/route/v1/driving/${path}?${params}`, 15000, 'Routing');
  if (data.code !== 'Ok') return [];
  return (data.routes || []).map((rt) => ({
    coords: rt.geometry.coordinates.map(([lng, lat]) => [lat, lng]),
    distance_m: Math.round(rt.distance),
    duration_s: Math.round(rt.duration),
  }));
}

// Active dangers whose zone touches the route line
export async function dangersOn(coords) {
  if (coords.length < 2) return [];
  const line = `LINESTRING(${coords.map(([lat, lng]) => `${lng} ${lat}`).join(',')})`;
  return all(
    `SELECT i.id, t.code AS type_code, t.name AS type_name, i.severity, i.status,
            ST_Y(i.geom::geometry) AS lat, ST_X(i.geom::geometry) AS lng, i.radius_m
     FROM incidents i JOIN incident_types t ON t.id = i.type_id
     WHERE ${ACTIVE}
       AND t.code <> ALL($1)
       AND ST_DWithin(i.geom, ST_GeogFromText('SRID=4326;' || $2), i.radius_m + $3)
     ORDER BY i.severity = 'high' DESC`,
    [NO_ALERT_TYPES, line, DANGER_MARGIN_M],
  );
}

// The point distM away from (lat, lng) in the given compass direction
export function offsetPoint(lat, lng, bearingDeg, distM) {
  const br = rad(bearingDeg);
  const la = rad(lat);
  const lo = rad(lng);
  const d = distM / EARTH_M;
  const la2 = Math.asin(Math.sin(la) * Math.cos(d) + Math.cos(la) * Math.sin(d) * Math.cos(br));
  const lo2 = lo + Math.atan2(Math.sin(br) * Math.sin(d) * Math.cos(la), Math.cos(d) - Math.sin(la) * Math.sin(la2));
  return [deg(la2), deg(lo2)];
}

export function bearing(a, b) {
  const [la1, lo1, la2, lo2] = [a[0], a[1], b[0], b[1]].map(rad);
  const y = Math.sin(lo2 - lo1) * Math.cos(la2);
  const x = Math.cos(la1) * Math.sin(la2) - Math.sin(la1) * Math.cos(la2) * Math.cos(lo2 - lo1);
  return (deg(Math.atan2(y, x)) + 360) % 360;
}

// Two via-points beside the danger zone, to the left and right of the start->end direction
function detourPoints(start, end, danger) {
  const b = bearing(start, end);
  const away = danger.radius_m + 600;
  return [90, 270].map((side) => offsetPoint(danger.lat, danger.lng, (b + side) % 360, away));
}

export async function plan(start, end) {
  const candidates = await osrm([start, end], true);
  if (!candidates.length) return { routes: [], safer_found: false };
  for (const c of candidates) c.dangers = await dangersOn(c.coords);
  const fastest = candidates[0];

  if (fastest.dangers.length && candidates.every((c) => c.dangers.length)) {
    // no alternative avoids them: force detours around the first (most serious) danger
    for (const via of detourPoints(start, end, fastest.dangers[0])) {
      for (const d of (await osrm([start, via, end], false)).slice(0, 1)) {
        d.dangers = await dangersOn(d.coords);
        candidates.push(d);
      }
    }
  }

  // best = fewest dangers, then quickest (the first one wins a tie, like Python's min)
  let best = candidates[0];
  for (const c of candidates) {
    if (c.dangers.length < best.dangers.length
        || (c.dangers.length === best.dangers.length && c.duration_s < best.duration_s)) best = c;
  }
  let safer = null;
  if (fastest.dangers.length && best !== fastest && best.dangers.length < fastest.dangers.length
      && best.duration_s <= fastest.duration_s * MAX_DETOUR_FACTOR) {
    safer = best;
  }

  const out = (c, kind) => ({
    kind, distance_m: c.distance_m, duration_s: c.duration_s,
    coordinates: c.coords.map(([lat, lng]) => ({ lat, lng })),
    dangers: c.dangers,
  });
  const routes = [out(fastest, 'fastest')];
  if (safer) routes.push(out(safer, 'safer'));
  return { routes, safer_found: safer !== null };
}
