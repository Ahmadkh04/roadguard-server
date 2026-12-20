// Register, log in, and "who am I".
import { Router } from 'express';

import { one } from '../db.js';
import { HttpError, body, email, text } from '../http.js';
import { USER_COLUMNS, createToken, currentUser, hashPassword, verifyPassword } from '../security.js';

const router = Router();

router.post('/auth/register', async (req, res) => {
  const b = body(req);
  const name = text(b.name, 'name', { min: 2, max: 80 });
  const mail = email(b.email);
  const phone = text(b.phone, 'phone', { max: 20, required: false });
  const password = text(b.password, 'password', { min: 8, max: 72 });
  let user;
  try {
    user = await one(
      `INSERT INTO users (name, email, phone, password_hash)
       VALUES ($1, lower($2), $3, $4)
       RETURNING ${USER_COLUMNS}`,
      [name, mail, phone, hashPassword(password)],
    );
  } catch (e) {
    if (e.code === '23505') throw new HttpError(409, 'An account with this email already exists.');
    throw e;
  }
  res.status(201).json({ access_token: createToken(user.id, user.role), token_type: 'bearer', user });
});

// OAuth2 form: the email goes in the "username" field
router.post('/auth/login', async (req, res) => {
  const b = body(req);
  const username = text(b.username, 'username');
  const password = text(b.password, 'password');
  const row = await one(`SELECT ${USER_COLUMNS}, password_hash FROM users WHERE email = lower($1)`, [username]);
  if (!row || !verifyPassword(password, row.password_hash)) {
    throw new HttpError(401, 'Wrong email or password.');
  }
  delete row.password_hash;
  res.json({ access_token: createToken(row.id, row.role), token_type: 'bearer', user: row });
});

router.get('/me', currentUser, (req, res) => res.json(req.user));

export default router;
