// Phones register their push token so the server can send them alerts.
import { Router } from 'express';

import { all, query } from '../db.js';
import { HttpError, body, text } from '../http.js';
import { isExpoToken, sendPush } from '../push.js';
import { currentUser } from '../security.js';

const router = Router();

// Save (or move to this user) the phone's Expo push token. Called by the app after sign-in.
router.post('/devices', currentUser, async (req, res) => {
  const b = body(req);
  const pushToken = text(b.push_token, 'push_token', { min: 10, max: 200 });
  const platform = text(b.platform, 'platform', { pattern: /^(android|ios)$/ });
  if (!isExpoToken(pushToken)) throw new HttpError(422, 'This is not an Expo push token.');
  await query(
    `INSERT INTO devices (user_id, push_token, platform) VALUES ($1, $2, $3)
     ON CONFLICT (push_token) DO UPDATE SET user_id = EXCLUDED.user_id, platform = EXCLUDED.platform`,
    [req.user.id, pushToken, platform],
  );
  res.status(204).end();
});

// Called on sign-out, so a shared phone stops getting the previous driver's alerts
router.delete('/devices', currentUser, async (req, res) => {
  const pushToken = text(req.query.push_token, 'push_token');
  await query('DELETE FROM devices WHERE push_token = $1 AND user_id = $2', [pushToken, req.user.id]);
  res.status(204).end();
});

// Sends a test alert to all of my phones
router.post('/devices/test', currentUser, async (req, res) => {
  const tokens = (await all('SELECT push_token FROM devices WHERE user_id = $1', [req.user.id])).map((r) => r.push_token);
  if (!tokens.length) {
    throw new HttpError(404, 'No phone registered for push yet. Open the app and allow notifications.');
  }
  res.json(await sendPush(tokens, 'RoadGuard test alert',
    "Push notifications work. You'll be warned about dangers ahead.", { kind: 'test' }));
});

export default router;
