// Week 10: the operator dashboard. Every route here needs an admin account.
import fs from 'node:fs';
import path from 'node:path';

import { Router } from 'express';

import { checkIncident, later } from '../alerts.js';
import { settings } from '../config.js';
import { all, one, transaction } from '../db.js';
import { HttpError, number, text, uuidParam } from '../http.js';
import { ACTIVE, INCIDENT_COLUMNS, getIncident, toEvent } from '../incidents.js';
import { publish } from '../live.js';
import { currentUser, requireAdmin } from '../security.js';

const router = Router();
router.use('/admin', currentUser, requireAdmin);

// The incident list adds when it was last reported, its photos and the AI's best result
const LIST_SQL = `
  SELECT ${INCIDENT_COLUMNS},
         (SELECT max(r.created_at) FROM reports r WHERE r.incident_id = i.id) AS last_report_at,
         (SELECT count(*) FROM reports r WHERE r.incident_id = i.id AND r.photo_path IS NOT NULL) AS photo_count,
         (SELECT r.id FROM reports r WHERE r.incident_id = i.id AND r.photo_path IS NOT NULL
          ORDER BY r.created_at LIMIT 1) AS photo_report_id,
         (SELECT v.label FROM ai_verifications v JOIN reports r ON r.id = v.report_id
          WHERE r.incident_id = i.id ORDER BY v.confidence DESC LIMIT 1) AS ai_label
  FROM incidents i JOIN incident_types t ON t.id = i.type_id
`;

// Active incidents still waiting for confirmation, oldest first (they have waited longest)
router.get('/admin/pending', async (_req, res) => {
  res.json(await all(`${LIST_SQL} WHERE i.status = 'pending' AND ${ACTIVE} ORDER BY i.created_at`));
});

// Incident history, newest first, with filters
router.get('/admin/incidents', async (req, res) => {
  const q = req.query;
  const status = text(q.status, 'status', { required: false, pattern: /^(pending|confirmed|rejected|expired)$/ });
  const typeCode = text(q.type_code, 'type_code', { required: false });
  const search = text(q.q, 'q', { required: false, max: 50 });
  const days = number(q.days, 'days', { min: 1, max: 90, integer: true, required: false, def: 7 });
  const limit = number(q.limit, 'limit', { min: 1, max: 200, integer: true, required: false, def: 50 });
  const offset = number(q.offset, 'offset', { min: 0, integer: true, required: false, def: 0 });

  const params = [days];
  const where = ['i.created_at > now() - make_interval(days => $1)'];
  if (status) { params.push(status); where.push(`i.status = $${params.length}`); }
  if (typeCode) { params.push(typeCode); where.push(`t.code = $${params.length}`); }
  if (search) { params.push(`%${search}%`); where.push(`t.name ILIKE $${params.length}`); }
  params.push(limit, offset);
  res.json(await all(
    `${LIST_SQL} WHERE ${where.join(' AND ')} ORDER BY i.created_at DESC LIMIT $${params.length - 1} OFFSET $${params.length}`,
    params,
  ));
});

async function change(id, newStatus, admin) {
  return transaction(async (c) => {
    const row = (await c.query('SELECT status FROM incidents WHERE id = $1 FOR UPDATE', [id])).rows[0];
    if (!row) throw new HttpError(404, 'Incident not found.');
    if (['rejected', 'expired'].includes(row.status)) throw new HttpError(409, `This incident is already ${row.status}.`);
    if (newStatus === 'confirmed') {
      await c.query("UPDATE incidents SET status = 'confirmed', confirmed_by = $1 WHERE id = $2", [admin.id, id]);
    } else if (newStatus === 'rejected') {
      await c.query("UPDATE incidents SET status = 'rejected' WHERE id = $1", [id]);
    } else {   // resolved: the danger is over
      await c.query("UPDATE incidents SET status = 'expired', expires_at = now() WHERE id = $1", [id]);
    }
    return getIncident(id, c);
  });
}

// Confirm it: it stays on the maps and drivers heading there are alerted (week 9)
router.post('/admin/incidents/:id/confirm', async (req, res) => {
  const id = uuidParam(req.params.id, 'incident_id');
  const incident = await change(id, 'confirmed', req.user);
  publish(toEvent('updated', incident));
  later(() => checkIncident(id));
  res.json({ incident_id: id, status: incident.status });
});

// False report: it disappears from every map
router.post('/admin/incidents/:id/reject', async (req, res) => {
  const id = uuidParam(req.params.id, 'incident_id');
  const incident = await change(id, 'rejected', req.user);
  publish(toEvent('expired', incident));
  res.json({ incident_id: id, status: incident.status });
});

// The danger is over (fire put out, road cleared): it disappears from every map
router.post('/admin/incidents/:id/resolve', async (req, res) => {
  const id = uuidParam(req.params.id, 'incident_id');
  const incident = await change(id, 'resolved', req.user);
  publish(toEvent('expired', incident));
  res.json({ incident_id: id, status: incident.status });
});

// The photo a driver attached to a report
router.get('/admin/reports/:id/photo', async (req, res) => {
  const id = uuidParam(req.params.id, 'report_id');
  const row = await one('SELECT photo_path FROM reports WHERE id = $1', [id]);
  if (!row?.photo_path) throw new HttpError(404, 'No photo for this report.');
  const dir = path.resolve(settings.uploadDir);
  const file = path.resolve(dir, row.photo_path);
  if (!file.startsWith(dir + path.sep) || !fs.existsSync(file)) throw new HttpError(404, 'Photo file is missing.');
  res.sendFile(file);
});

// Numbers for the statistics page. "Today" = since midnight, Beirut time.
router.get('/admin/stats', async (_req, res) => {
  const today = "date_trunc('day', now() AT TIME ZONE 'Asia/Beirut') AT TIME ZONE 'Asia/Beirut'";
  const totals = await one(
    `SELECT
       (SELECT count(*) FROM incidents i WHERE ${ACTIVE}) AS active_now,
       (SELECT count(*) FROM reports WHERE created_at >= ${today}) AS reports_today,
       (SELECT count(*) FROM incidents WHERE status = 'confirmed' AND created_at >= ${today}) AS confirmed_today,
       (SELECT count(*) FROM alerts WHERE sent_at >= ${today}) AS alerts_today,
       (SELECT count(*) FROM incidents WHERE status = 'pending' AND (expires_at IS NULL OR expires_at > now())) AS pending_now`,
  );
  const byType = await all(
    `SELECT t.name, count(r.id) AS count
     FROM reports r JOIN incident_types t ON t.id = r.type_id
     WHERE r.created_at > now() - interval '7 days'
     GROUP BY t.name ORDER BY count DESC`,
  );
  const perHour = await all(
    `SELECT h AS hour, count(r.id) AS count
     FROM generate_series(0, 23) AS h
     LEFT JOIN reports r ON r.created_at >= ${today}
          AND extract(hour FROM r.created_at AT TIME ZONE 'Asia/Beirut') = h
     GROUP BY h ORDER BY h`,
  );
  res.json({ ...totals, by_type: byType, per_hour: perHour, generated_at: new Date() });
});

export default router;
