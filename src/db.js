// Database connection pool (PostgreSQL + PostGIS on Supabase, plain SQL with "pg").
import pg from 'pg';

import { settings } from './config.js';

// count(*) is a bigint: return it as a normal number
pg.types.setTypeParser(20, (v) => Number(v));

function connectionOptions(url) {
  // .env may still use the Python style "postgresql+psycopg://"
  const u = new URL(url.replace('postgresql+psycopg://', 'postgresql://'));
  const sslmode = u.searchParams.get('sslmode');
  u.searchParams.delete('sslmode');
  u.searchParams.delete('channel_binding');
  // sslmode=require: encrypted, like before (Supabase's certificate is not in Node's list)
  const ssl = sslmode && sslmode !== 'disable' ? { rejectUnauthorized: false } : undefined;
  return { connectionString: u.toString(), ssl };
}

export const pool = new pg.Pool({ ...connectionOptions(settings.databaseUrl), max: 5 });
pool.on('error', (err) => console.error('Database connection error:', err.message));

export const query = (sql, params) => pool.query(sql, params);
export const one = async (sql, params, db = pool) => (await db.query(sql, params)).rows[0] ?? null;
export const all = async (sql, params, db = pool) => (await db.query(sql, params)).rows;

// Runs fn(client) in one transaction: everything is saved, or nothing.
export async function transaction(fn) {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const result = await fn(client);
    await client.query('COMMIT');
    return result;
  } catch (e) {
    await client.query('ROLLBACK').catch(() => {});
    throw e;
  } finally {
    client.release();
  }
}
