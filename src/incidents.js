// Shared incident queries, used by the routes, the background jobs and the live updates.
import { one } from './db.js';

export const INCIDENT_COLUMNS = `
    i.id, t.code AS type_code, t.name AS type_name, i.status, i.source, i.severity,
    i.radius_m, i.confidence, i.report_count,
    ST_Y(i.geom::geometry) AS lat, ST_X(i.geom::geometry) AS lng,
    i.created_at, i.expires_at
`;

export const ACTIVE = "i.status IN ('pending', 'confirmed') AND (i.expires_at IS NULL OR i.expires_at > now())";

export function getIncident(incidentId, db) {
  return one(
    `SELECT ${INCIDENT_COLUMNS}
     FROM incidents i JOIN incident_types t ON t.id = i.type_id
     WHERE i.id = $1`,
    [incidentId],
    db,
  );
}

// Message sent to live map clients over the WebSocket
export const toEvent = (event, incident) => ({ event, incident });
