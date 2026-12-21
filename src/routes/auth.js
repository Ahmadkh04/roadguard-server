// Register (with an email code), verify the code, log in, and "who am I".
//
//   1. POST /auth/register  -> account created but NOT active; a 6-digit code is emailed
//   2. POST /auth/verify    -> right code: the account is active, the app gets its login token
//      POST /auth/resend    -> a new code (at most one per minute)
//   3. POST /auth/login     -> refused (403) until the email is verified
import crypto from 'node:crypto';

import { Router } from 'express';

import { settings } from '../config.js';
import { one, query } from '../db.js';
import { HttpError, body, email, text } from '../http.js';
import { sendVerificationCode } from '../mailer.js';
import { USER_COLUMNS, createToken, currentUser, hashPassword, verifyPassword } from '../security.js';

const router = Router();

export const NOT_VERIFIED = 'Please verify your email first: type the 6-digit code we sent you.';
const MAX_ATTEMPTS = 5;
const RESEND_AFTER_S = 60;

const hashCode = (userId, code) => crypto.createHash('sha256').update(`${userId}:${code}`).digest('hex');

// A new 6-digit code: saved (hashed) on the user and emailed. Returns true if the email left.
async function newCode(user) {
  const code = String(crypto.randomInt(0, 1000000)).padStart(6, '0');
  await query(
    `UPDATE users SET verify_code_hash = $2, verify_expires_at = now() + make_interval(mins => $3),
                      verify_attempts = 0, verify_sent_at = now()
     WHERE id = $1`,
    [user.id, hashCode(user.id, code), settings.verifyCodeMinutes],
  );
  return sendVerificationCode(user.email, user.name, code);
}

const verifyAnswer = (user, sent) => ({ verification_required: true, email: user.email, email_sent: sent });

router.post('/auth/register', async (req, res) => {
  const b = body(req);
  const name = text(b.name, 'name', { min: 2, max: 80 });
  const mail = email(b.email);
  const phone = text(b.phone, 'phone', { max: 20, required: false });
  const password = text(b.password, 'password', { min: 8, max: 72 });

  const existing = await one(
    `SELECT id, email_verified, extract(epoch FROM now() - verify_sent_at) AS since FROM users WHERE email = lower($1)`,
    [mail],
  );
  if (existing?.email_verified) throw new HttpError(409, 'An account with this email already exists.');

  let user;
  if (existing) {   // signed up before but never typed the code: start again with the new details
    user = await one(
      `UPDATE users SET name = $2, phone = $3, password_hash = $4 WHERE id = $1 RETURNING id, name, email`,
      [existing.id, name, phone, hashPassword(password)],
    );
  } else {
    try {
      user = await one(
        `INSERT INTO users (name, email, phone, password_hash, email_verified)
         VALUES ($1, lower($2), $3, $4, false)
         RETURNING id, name, email`,
        [name, mail, phone, hashPassword(password)],
      );
    } catch (e) {
      if (e.code === '23505') throw new HttpError(409, 'An account with this email already exists.');
      throw e;
    }
  }
  // the same person tapping "Create account" twice: the code sent a few seconds ago still works
  const recent = existing && existing.since != null && existing.since < RESEND_AFTER_S;
  res.status(201).json(verifyAnswer(user, recent ? true : await newCode(user)));
});

router.post('/auth/verify', async (req, res) => {
  const b = body(req);
  const mail = email(b.email);
  const code = text(b.code, 'code', { pattern: /^\s*\d{6}\s*$/ }).trim();
  const user = await one(
    `SELECT id, email_verified, verify_code_hash, verify_attempts, verify_expires_at < now() AS expired
     FROM users WHERE email = lower($1)`,
    [mail],
  );
  if (!user) throw new HttpError(404, 'No account with this email. Please sign up again.');
  if (user.email_verified) throw new HttpError(409, 'This email is already verified. You can sign in.');
  {
    if (!user.verify_code_hash || user.expired) throw new HttpError(410, 'This code expired. Tap "Send a new code".');
    if (user.verify_attempts >= MAX_ATTEMPTS) throw new HttpError(429, 'Too many wrong codes. Tap "Send a new code".');
    const a = Buffer.from(hashCode(user.id, code));
    const ok = crypto.timingSafeEqual(a, Buffer.from(user.verify_code_hash));
    if (!ok) {
      await query('UPDATE users SET verify_attempts = verify_attempts + 1 WHERE id = $1', [user.id]);
      const left = MAX_ATTEMPTS - user.verify_attempts - 1;
      throw new HttpError(400, left > 0 ? `Wrong code. ${left} tr${left === 1 ? 'y' : 'ies'} left.` : 'Wrong code. Tap "Send a new code".');
    }
    await query(
      `UPDATE users SET email_verified = true, verify_code_hash = NULL, verify_expires_at = NULL, verify_attempts = 0
       WHERE id = $1`,
      [user.id],
    );
  }
  const row = await one(`SELECT ${USER_COLUMNS} FROM users WHERE id = $1`, [user.id]);
  res.json({ access_token: createToken(row.id, row.role), token_type: 'bearer', user: row });
});

router.post('/auth/resend', async (req, res) => {
  const mail = email(body(req).email);
  const user = await one(
    `SELECT id, name, email, email_verified, extract(epoch FROM now() - verify_sent_at) AS since
     FROM users WHERE email = lower($1)`,
    [mail],
  );
  if (!user) throw new HttpError(404, 'No account with this email. Please sign up again.');
  if (user.email_verified) throw new HttpError(409, 'This email is already verified. You can sign in.');
  if (user.since != null && user.since < RESEND_AFTER_S) {
    throw new HttpError(429, `Please wait ${Math.ceil(RESEND_AFTER_S - user.since)} seconds before asking for a new code.`);
  }
  res.json(verifyAnswer(user, await newCode(user)));
});

// OAuth2 form: the email goes in the "username" field
router.post('/auth/login', async (req, res) => {
  const b = body(req);
  const username = text(b.username, 'username');
  const password = text(b.password, 'password');
  const row = await one(`SELECT ${USER_COLUMNS}, password_hash, email_verified FROM users WHERE email = lower($1)`, [username]);
  if (!row || !verifyPassword(password, row.password_hash)) {
    throw new HttpError(401, 'Wrong email or password.');
  }
  if (!row.email_verified) throw new HttpError(403, NOT_VERIFIED);
  delete row.password_hash;
  delete row.email_verified;
  res.json({ access_token: createToken(row.id, row.role), token_type: 'bearer', user: row });
});

router.get('/me', currentUser, (req, res) => res.json(req.user));

export default router;
