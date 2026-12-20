// The 12 report types + Danger sub-types (for the "What do you see?" menu).
import { Router } from 'express';

import { all } from '../db.js';
import { currentUser } from '../security.js';

const router = Router();

router.get('/incident-types', currentUser, async (_req, res) => {
  res.json(await all(
    `SELECT t.id, t.code, t.name, p.code AS parent_code, t.severity, t.radius_m,
            t.ttl_min, t.report_needed, t.confirm_reports
     FROM incident_types t
     LEFT JOIN incident_types p ON p.id = t.parent_id
     ORDER BY t.id`,
  ));
});

export default router;
