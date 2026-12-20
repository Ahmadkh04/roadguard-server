// Passwords (bcrypt) and login tokens (JWT).
import bcrypt from 'bcryptjs';
import jwt from 'jsonwebtoken';

import { settings } from './config.js';
import { one } from './db.js';
import { HttpError } from './http.js';

export const USER_COLUMNS = 'id, name, email, phone, role, created_at';

export const hashPassword = (password) => bcrypt.hashSync(password, settings.bcryptRounds);

// Also accepts hashes made by PostgreSQL's crypt(..., gen_salt('bf')) in seed.sql
export function verifyPassword(password, hash) {
  try {
    return bcrypt.compareSync(password, hash);
  } catch {
    return false;
  }
}

export function createToken(userId, role) {
  return jwt.sign({ sub: String(userId), role }, settings.jwtSecret, {
    algorithm: 'HS256',
    expiresIn: settings.jwtExpireMinutes * 60,
  });
}

export function readToken(token) {
  try {
    return jwt.verify(token, settings.jwtSecret, { algorithms: ['HS256'] });
  } catch {
    return null;
  }
}

const unauthorized = () => new HttpError(401, 'Please log in again.', { 'WWW-Authenticate': 'Bearer' });

// Express middleware: the request must carry "Authorization: Bearer <token>"
export async function currentUser(req, _res, next) {
  const header = req.get('authorization') || '';
  const [scheme, token] = header.split(' ');
  if (scheme?.toLowerCase() !== 'bearer' || !token) {
    throw new HttpError(401, 'Not authenticated', { 'WWW-Authenticate': 'Bearer' });
  }
  const payload = readToken(token);
  if (!payload?.sub) throw unauthorized();
  const user = await one(`SELECT ${USER_COLUMNS} FROM users WHERE id = $1`, [payload.sub]).catch(() => null);
  if (!user) throw unauthorized();
  req.user = user;
  next();
}

export function requireAdmin(req, _res, next) {
  if (req.user?.role !== 'admin') throw new HttpError(403, 'Admins only.');
  next();
}
