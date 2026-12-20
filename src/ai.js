// The AI photo check. YOLOv8 runs in the separate Python service (ai-service/),
// because the AI libraries (PyTorch, Ultralytics) only exist for Python.
//
//   photo -> AI service -> verdict -> ai_verifications row -> incident.confidence
//   if confidence >= AI_CONFIRM_AT, a pending incident becomes "confirmed"
import fs from 'node:fs/promises';
import path from 'node:path';

import { checkIncident } from './alerts.js';
import { settings } from './config.js';
import { one, transaction } from './db.js';
import { getIncident, toEvent } from './incidents.js';
import { publish } from './live.js';

const headers = () => (settings.aiServiceKey ? { 'X-AI-Key': settings.aiServiceKey } : {});
const base = () => settings.aiServiceUrl.replace(/\/+$/, '');

// Asks the AI service. Returns {ok, status, data}: ok=false when the AI is off or unreachable.
export async function checkPhoto(typeCode, bytes, mimeType = 'image/jpeg') {
  if (!settings.aiEnabled) return { ok: false, status: 503 };
  const form = new FormData();
  form.append('type_code', typeCode);
  form.append('photo', new Blob([bytes], { type: mimeType }), 'photo');
  try {
    const res = await fetch(`${base()}/check`, {
      method: 'POST', body: form, headers: headers(), signal: AbortSignal.timeout(90000),
    });
    const data = await res.json().catch(() => null);
    return { ok: res.ok, status: res.status, data };
  } catch (e) {
    console.warn(`AI service not reachable at ${base()}: ${e.message}`);
    return { ok: false, status: 503 };
  }
}

// {general, fire, hazards, checked_types}, or {} if the AI service is not running
export async function aiStatus() {
  if (!settings.aiEnabled) return {};
  try {
    const res = await fetch(`${base()}/status`, { headers: headers(), signal: AbortSignal.timeout(10000) });
    return res.ok ? await res.json() : {};
  } catch {
    return {};
  }
}

const MIME = { jpg: 'image/jpeg', png: 'image/png', webp: 'image/webp' };

// Checks a report's photo after the driver already got the answer. Never throws.
export async function verifyReport(reportId) {
  try {
    const row = await one(
      `SELECT r.photo_path, r.incident_id, t.code
       FROM reports r JOIN incident_types t ON t.id = r.type_id WHERE r.id = $1`,
      [reportId],
    );
    if (!row?.photo_path) return;
    const bytes = await fs.readFile(path.join(settings.uploadDir, row.photo_path));
    const ext = row.photo_path.split('.').pop();
    const result = await checkPhoto(row.code, bytes, MIME[ext]);
    if (!result.ok) return;   // type not checked (404), no model (503) or AI not running
    const { model, label, confidence } = result.data;
    console.log(`AI: report ${reportId} -> ${label} (${confidence.toFixed(2)})`);

    await transaction(async (c) => {
      await c.query(
        `INSERT INTO ai_verifications (report_id, model, label, confidence)
         VALUES ($1, $2, $3, $4)
         ON CONFLICT (report_id) DO UPDATE
         SET model = EXCLUDED.model, label = EXCLUDED.label, confidence = EXCLUDED.confidence`,
        [reportId, model, label, confidence],
      );
      // The incident keeps the BEST AI score of all its photos
      await c.query(
        `UPDATE incidents
         SET confidence = GREATEST(COALESCE(confidence, 0), $1::real),
             status = CASE WHEN status = 'pending' AND $1::real >= $2::real THEN 'confirmed' ELSE status END
         WHERE id = $3`,
        [confidence, settings.aiConfirmAt, row.incident_id],
      );
    });

    const incident = await getIncident(row.incident_id);
    if (incident) {
      publish(toEvent('updated', incident));
      // Week 9: newly confirmed by the AI -> drivers heading there are warned
      if (incident.status === 'confirmed') await checkIncident(row.incident_id);
    }
  } catch (e) {
    console.error(`AI: checking report ${reportId} failed:`, e.message);
  }
}
