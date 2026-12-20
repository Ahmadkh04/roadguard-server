// Try the AI on any photo (for testing and for the demo in front of the jury).
// The AI itself runs in the Python service (ai-service/).
import { Router } from 'express';
import multer from 'multer';

import { aiStatus, checkPhoto } from '../ai.js';
import { settings } from '../config.js';
import { HttpError, body, text } from '../http.js';
import { currentUser } from '../security.js';

const router = Router();
const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: settings.maxPhotoMb * 1024 * 1024, files: 1 } });

// Which models are ready, and which report types the AI checks
router.get('/ai/status', currentUser, async (_req, res) => {
  const s = await aiStatus();
  res.json({
    enabled: settings.aiEnabled,
    service: Object.keys(s).length > 0,
    general_model: Boolean(s.general),
    fire_model: Boolean(s.fire),
    hazard_model: Boolean(s.hazards),
    checked_types: s.checked_types || [],
    confirm_at: settings.aiConfirmAt,
  });
});

// Runs the same check a report photo gets, without saving anything
router.post('/ai/check', currentUser, (req, res, next) => {
  upload.single('photo')(req, res, (err) => {
    if (err?.code === 'LIMIT_FILE_SIZE') return next(new HttpError(413, 'Photo too large.'));
    return next(err);
  });
}, async (req, res) => {
  const typeCode = text(body(req).type_code, 'type_code');
  if (!req.file) throw new HttpError(422, [{ loc: ['photo'], msg: 'Field required' }]);
  const r = await checkPhoto(typeCode, req.file.buffer, req.file.mimetype);
  if (r.status === 404) {
    throw new HttpError(422, `The AI checks only: ${(r.data?.detail?.checked_types || []).join(', ')}`);
  }
  if (!r.ok) throw new HttpError(503, 'The AI model for this type is not available. See GET /api/ai/status.');
  const d = r.data;
  res.json({
    model: d.model,
    label: d.label,
    confidence: d.confidence,
    would_confirm: d.confidence >= settings.aiConfirmAt,
    detections: (d.detections || []).map(({ label, confidence }) => ({ label, confidence })),
  });
});

export default router;
