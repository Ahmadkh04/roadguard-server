// Week 11: "Where to?" search, routes that avoid dangers, and "Still there?" votes.
import { Router } from 'express';

import { transaction } from '../db.js';
import { HttpError, body, invalid, number, uuidParam } from '../http.js';
import { getIncident, toEvent } from '../incidents.js';
import { publish } from '../live.js';
import { RoutingUnavailable, geocode, plan } from '../routing.js';
import { currentUser } from '../security.js';

const router = Router();

const unavailable = (e) => {
  if (e instanceof RoutingUnavailable) throw new HttpError(503, e.message);
  throw e;
};

// Search a destination (OpenStreetMap / Nominatim), near the driver when lat/lng are given
router.get('/places', currentUser, async (req, res) => {
  const q = String(req.query.q ?? '');
  if (q.length < 2 || q.length > 100) throw invalid('q', 'String should have 2 to 100 characters');
  const lat = number(req.query.lat, 'lat', { required: false });
  const lng = number(req.query.lng, 'lng', { required: false });
  res.json(await geocode(q, lat != null && lng != null ? [lat, lng] : null).catch(unavailable));
});

function latLng(v, field) {
  if (!v || typeof v !== 'object') throw invalid(field, 'Field required');
  return [number(v.lat, `${field}.lat`, { min: -90, max: 90 }), number(v.lng, `${field}.lng`, { min: -180, max: 180 })];
}

// The fastest route, and a safer one if the fastest crosses a danger zone
router.post('/route', currentUser, async (req, res) => {
  const b = body(req);
  res.json(await plan(latLng(b.from, 'from'), latLng(b.to, 'to')).catch(unavailable));
});

// Drivers passing a danger answer "Still there?".
// Yes: it stays longer (and counts toward confirmation). Two more No than Yes: it is removed.
router.post('/incidents/:id/vote', currentUser, async (req, res) => {
  const id = uuidParam(req.params.id, 'incident_id');
  const stillThere = body(req).still_there;
  if (typeof stillThere !== 'boolean') throw invalid('still_there', 'Input should be a valid boolean');

  const { newStatus, event, counts } = await transaction(async (c) => {
    const inc = (await c.query(
      `SELECT i.status, i.report_count, t.ttl_min, t.report_needed, t.confirm_reports
       FROM incidents i JOIN incident_types t ON t.id = i.type_id
       WHERE i.id = $1 AND i.status IN ('pending', 'confirmed')
         AND (i.expires_at IS NULL OR i.expires_at > now())
       FOR UPDATE OF i`,
      [id],
    )).rows[0];
    if (!inc) throw new HttpError(404, 'This danger is no longer active.');
    const own = await c.query('SELECT 1 FROM reports WHERE incident_id = $1 AND user_id = $2', [id, req.user.id]);
    if (own.rowCount) throw new HttpError(409, 'You reported this one yourself.');

    await c.query(
      `INSERT INTO incident_votes (incident_id, user_id, still_there) VALUES ($1, $2, $3)
       ON CONFLICT (incident_id, user_id) DO UPDATE SET still_there = EXCLUDED.still_there, created_at = now()`,
      [id, req.user.id, stillThere],
    );
    const n = (await c.query(
      `SELECT count(*) FILTER (WHERE still_there) AS yes, count(*) FILTER (WHERE NOT still_there) AS no
       FROM incident_votes WHERE incident_id = $1`,
      [id],
    )).rows[0];

    let st = inc.status;
    let ev = 'updated';
    if (stillThere) {
      if (inc.ttl_min) {   // still there: keep it on the map for another full lifetime
        await c.query(
          'UPDATE incidents SET expires_at = GREATEST(expires_at, now() + make_interval(mins => $1)) WHERE id = $2',
          [inc.ttl_min, id],
        );
      }
      if (inc.status === 'pending' && inc.report_needed && inc.report_count + n.yes >= inc.confirm_reports) {
        st = 'confirmed';
        await c.query("UPDATE incidents SET status = 'confirmed' WHERE id = $1", [id]);
      }
    } else if (n.no >= 2 && n.no - n.yes >= 2) {
      st = 'expired';
      ev = 'expired';
      await c.query("UPDATE incidents SET status = 'expired', expires_at = now() WHERE id = $1", [id]);
    }
    return { newStatus: st, event: ev, counts: n };
  });

  const incident = await getIncident(id);
  if (incident) publish(toEvent(event, incident));
  res.json({ incident_id: id, status: newStatus, yes: counts.yes, no: counts.no });
});

export default router;
