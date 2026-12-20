// Incidents for the maps: what's near me, and one incident's details.
// (Live updates: see live.js, ws://.../api/ws/incidents?token=...)
import { Router } from 'express';

import { all, one } from '../db.js';
import { HttpError, number, uuidParam } from '../http.js';
import { ACTIVE, INCIDENT_COLUMNS, getIncident } from '../incidents.js';
import { currentUser } from '../security.js';

const router = Router();

// Active incidents (pending or confirmed, not expired) around a point, nearest first
router.get('/incidents', currentUser, async (req, res) => {
  const lat = number(req.query.lat, 'lat', { min: -90, max: 90 });
  const lng = number(req.query.lng, 'lng', { min: -180, max: 180 });
  const radius = number(req.query.radius_m, 'radius_m', { min: 100, max: 50000, integer: true, required: false, def: 5000 });
  const POINT = 'ST_SetSRID(ST_MakePoint($2, $1), 4326)::geography';
  res.json(await all(
    `SELECT ${INCIDENT_COLUMNS},
            round(ST_Distance(i.geom, ${POINT}))::int AS distance_m
     FROM incidents i JOIN incident_types t ON t.id = i.type_id
     WHERE ${ACTIVE} AND ST_DWithin(i.geom, ${POINT}, $3)
     ORDER BY distance_m
     LIMIT 200`,
    [lat, lng, radius],
  ));
});

router.get('/incidents/:id', currentUser, async (req, res) => {
  const id = uuidParam(req.params.id, 'incident_id');
  const incident = await getIncident(id);
  if (!incident) throw new HttpError(404, 'Incident not found.');
  incident.reports = await all(
    `SELECT r.id, t.code AS type_code, r.note, r.photo_path IS NOT NULL AS has_photo,
            v.label AS ai_label, v.confidence AS ai_confidence, r.created_at
     FROM reports r JOIN incident_types t ON t.id = r.type_id
     LEFT JOIN ai_verifications v ON v.report_id = r.id
     WHERE r.incident_id = $1 ORDER BY r.created_at`,
    [id],
  );
  Object.assign(incident, await one(
    `SELECT count(*) FILTER (WHERE still_there) AS votes_yes, count(*) FILTER (WHERE NOT still_there) AS votes_no
     FROM incident_votes WHERE incident_id = $1`,
    [id],
  ));
  res.json(incident);
});

export default router;
