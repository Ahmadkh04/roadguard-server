// Background jobs that keep the data clean: expire old incidents, delete old GPS history.
import { settings } from './config.js';
import { all, query } from './db.js';
import { INCIDENT_COLUMNS, toEvent } from './incidents.js';
import { publish } from './live.js';

// Incidents past their expiry time become 'expired' (e.g. a fire after 45 min, a jam after 60)
export function expireIncidents() {
  return all(
    `WITH done AS (
        UPDATE incidents SET status = 'expired'
        WHERE status IN ('pending', 'confirmed') AND expires_at < now()
        RETURNING id)
     SELECT ${INCIDENT_COLUMNS.replace('i.status', "'expired' AS status")}
     FROM incidents i JOIN done ON done.id = i.id
     JOIN incident_types t ON t.id = i.type_id`,
  );
}

// Privacy: GPS history older than 24 hours is deleted
export async function deleteOldLocations() {
  const r = await query(
    'DELETE FROM driver_locations WHERE recorded_at < now() - make_interval(hours => $1)',
    [settings.locationKeepHours],
  );
  return r.rowCount;
}

export async function runExpire() {
  const expired = await expireIncidents();
  for (const incident of expired) publish(toEvent('expired', incident));
  if (expired.length) console.log(`Expired ${expired.length} incident(s)`);
}

export async function runCleanup() {
  const deleted = await deleteOldLocations();
  if (deleted) console.log(`Deleted ${deleted} old location row(s)`);
}

// Expire every minute, clean GPS history every hour. Errors are logged, never stop the timer.
export function startJobs() {
  let seconds = 0;
  const timer = setInterval(async () => {
    seconds += settings.expireEveryS;
    try {
      await runExpire();
      if (seconds >= settings.cleanupEveryS) {
        seconds = 0;
        await runCleanup();
      }
    } catch (e) {
      console.error('Background job failed; will retry next round:', e.message);
    }
  }, settings.expireEveryS * 1000);
  timer.unref();
  return () => clearInterval(timer);
}
