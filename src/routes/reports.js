// Drivers send reports from the "What do you see?" menu.
//
// A new report either joins an existing incident (same type, within 200 m, last 10 minutes)
// or creates a new one. Everything happens in one database transaction.
import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';

import { Router } from 'express';
import multer from 'multer';

import { verifyReport } from '../ai.js';
import { checkIncident, later } from '../alerts.js';
import { settings } from '../config.js';
import { one, transaction } from '../db.js';
import { HttpError, body, number, text } from '../http.js';
import { getIncident, toEvent } from '../incidents.js';
import { publish } from '../live.js';
import { currentUser } from '../security.js';

const router = Router();

const MERGE_DISTANCE_M = 200;
const MERGE_WINDOW = '10 minutes';
const PHOTO_TYPES = { 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp' };
const POINT = 'ST_SetSRID(ST_MakePoint($2, $1), 4326)::geography';   // $1 = lat, $2 = lng

// The photo is kept in memory first and written to disk only after the database rows are saved
const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: settings.maxPhotoMb * 1024 * 1024, files: 1 } });
function photoUpload(req, res, next) {
  upload.single('photo')(req, res, (err) => {
    if (err?.code === 'LIMIT_FILE_SIZE') return next(new HttpError(413, `The photo must be under ${settings.maxPhotoMb} MB.`));
    if (err) return next(new HttpError(422, [{ loc: ['photo'], msg: err.message }]));
    return next();
  });
}

// Types that depend on people (police checkpoints, fuel price, roadside help) are confirmed once
// enough drivers report them. Others are confirmed by the AI photo check or an operator.
function statusAfter(itype, reportCount, current) {
  if (current === 'confirmed') return 'confirmed';
  if (itype.report_needed && reportCount >= itype.confirm_reports) return 'confirmed';
  return 'pending';
}

router.post('/reports', currentUser, photoUpload, async (req, res) => {
  const b = body(req);
  const typeCode = text(b.type_code, 'type_code');
  const lat = number(b.lat, 'lat', { min: -90, max: 90 });
  const lng = number(b.lng, 'lng', { min: -180, max: 180 });
  const note = text(b.note, 'note', { max: 500, required: false }) || null;

  const itype = await one(
    `SELECT id, severity, radius_m, ttl_min, report_needed, confirm_reports
     FROM incident_types WHERE code = $1`,
    [typeCode],
  );
  if (!itype) throw new HttpError(422, `Unknown report type: ${typeCode}`);

  // "photo" may also arrive as an empty text field (Swagger, some apps): that means no photo
  const file = req.file?.originalname ? req.file : null;
  const reportId = crypto.randomUUID();
  let photoPath = null;
  if (file) {
    const ext = PHOTO_TYPES[file.mimetype];
    if (!ext) throw new HttpError(415, 'The photo must be a JPEG, PNG or WebP image.');
    photoPath = `${reportId}.${ext}`;
  }

  const { incidentId, merged, count, status } = await transaction(async (c) => {
    // 1. Is there already an incident for this event? Lock it so two reports can't race.
    const incident = (await c.query(
      `SELECT id, report_count, status FROM incidents
       WHERE type_id = $3
         AND status IN ('pending', 'confirmed')
         AND created_at > now() - interval '${MERGE_WINDOW}'
         AND ST_DWithin(geom, ${POINT}, ${MERGE_DISTANCE_M})
       ORDER BY ST_Distance(geom, ${POINT})
       LIMIT 1
       FOR UPDATE`,
      [lat, lng, itype.id],
    )).rows[0];

    let out;
    if (incident) {
      const n = incident.report_count + 1;
      const st = statusAfter(itype, n, incident.status);
      await c.query('UPDATE incidents SET report_count = $1, status = $2 WHERE id = $3', [n, st, incident.id]);
      out = { incidentId: incident.id, merged: true, count: n, status: st };
    } else {
      const st = statusAfter(itype, 1, 'pending');
      const row = (await c.query(
        `INSERT INTO incidents (type_id, geom, status, source, severity, radius_m, report_count, expires_at)
         VALUES ($3, ${POINT}, $4, 'report', $5, $6, 1,
                 CASE WHEN $7::int IS NULL THEN NULL ELSE now() + make_interval(mins => $7::int) END)
         RETURNING id`,
        [lat, lng, itype.id, st, itype.severity, itype.radius_m, itype.ttl_min],
      )).rows[0];
      out = { incidentId: row.id, merged: false, count: 1, status: st };
    }

    // 2. Save the report itself
    await c.query(
      `INSERT INTO reports (id, user_id, type_id, incident_id, geom, note, photo_path)
       VALUES ($3, $4, $5, $6, ${POINT}, $7, $8)`,
      [lat, lng, reportId, req.user.id, itype.id, out.incidentId, note, photoPath],
    );
    return out;
  });

  // 3. Write the photo only after the database rows are saved
  if (file) {
    await fs.mkdir(settings.uploadDir, { recursive: true });
    await fs.writeFile(path.join(settings.uploadDir, photoPath), file.buffer);
    // Week 8: the AI checks the photo after the driver already got the answer
    later(() => verifyReport(reportId));
  }

  // 4. Tell every open map: a new incident, or an existing one with one more report
  const incident = await getIncident(incidentId);
  if (incident) {
    publish(toEvent(merged ? 'updated' : 'created', incident));
    // Week 9: warn drivers near or heading toward it (only alertable incidents match)
    later(() => checkIncident(incidentId));
  }

  res.status(201).json({
    report_id: reportId, incident_id: incidentId, merged, report_count: count, status, photo_saved: Boolean(file),
  });
});

export default router;
