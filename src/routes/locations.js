// The driver app sends its position every few seconds while driving mode is on.
// Week 9: each position is checked against active dangers; new alerts come back in the answer.
import { Router } from 'express';

import { checkDriver, deliver, later, toOut } from '../alerts.js';
import { all, one } from '../db.js';
import { body, number } from '../http.js';
import { currentUser } from '../security.js';

const router = Router();

router.post('/location', currentUser, async (req, res) => {
  const b = body(req);
  const lat = number(b.lat, 'lat', { min: -90, max: 90 });
  const lng = number(b.lng, 'lng', { min: -180, max: 180 });
  const speed = number(b.speed_kmh, 'speed_kmh', { min: 0, max: 300, required: false });
  const heading = number(b.heading_deg, 'heading_deg', { min: 0, max: 359.999999, required: false });

  const row = await one(
    `INSERT INTO driver_locations (user_id, geom, speed_kmh, heading_deg)
     VALUES ($1, ST_SetSRID(ST_MakePoint($2, $3), 4326)::geography, $4, $5)
     RETURNING recorded_at`,
    [req.user.id, lng, lat, speed, heading],
  );
  const fresh = await checkDriver(req.user.id);
  later(() => deliver(fresh));   // push / email / sms after the answer is sent
  res.status(201).json({ saved: true, recorded_at: row.recorded_at, alerts: fresh.map(toOut) });
});

// The last 50 dangers you were warned about, newest first
router.get('/alerts', currentUser, async (req, res) => {
  res.json(await all(
    `SELECT a.incident_id, t.name AS type_name, i.severity, i.status AS incident_status,
            array_agg(a.channel ORDER BY a.channel) AS channels,
            min(a.distance_m) AS distance_m, min(a.sent_at) AS sent_at
     FROM alerts a
     JOIN incidents i ON i.id = a.incident_id
     JOIN incident_types t ON t.id = i.type_id
     WHERE a.user_id = $1
     GROUP BY a.incident_id, t.name, i.severity, i.status
     ORDER BY min(a.sent_at) DESC
     LIMIT 50`,
    [req.user.id],
  ));
});

export default router;
