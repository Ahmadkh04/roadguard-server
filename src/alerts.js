// Alerts: turn matches into messages and send them by push, email and SMS.
//
//   1. record()  - insert one row per (incident, driver, channel). The UNIQUE constraint means
//                  a driver is never alerted twice for the same incident on the same channel.
//                  Only NEW rows come back, so only new alerts are sent.
//   2. deliver() - send them (slow network calls, so it runs after the answer) and mark delivered.
//
// Channels:
//   app   - every alert: the red banner in the app while driving mode is on, and the alert history
//   push  - every alert, if the driver has a phone registered (week 7)
//   email - only high-severity dangers (fire, accident, flood), if SMTP is set in .env
//   sms   - only high severity, if the driver has a phone number. SMS_PROVIDER=console prints the
//           SMS in the server window (a real provider such as Twilio costs money: future work)
import nodemailer from 'nodemailer';

import { settings } from './config.js';
import { all, one, query } from './db.js';
import { findMatches } from './matching.js';
import { sendPush } from './push.js';

export const formatDistance = (m) => (m < 1000 ? `${m} m` : `${(m / 1000).toFixed(1)} km`);

// Title and body shown to the driver
export function message(m) {
  const where = m.reason === 'inside' ? 'near you' : `ahead · ${formatDistance(m.distanceM)}`;
  const title = `⚠ ${m.typeName} ${where}`;
  let trust;
  if (m.confidence != null && m.confidence >= settings.aiConfirmAt) {
    trust = `Confirmed by AI (${Math.round(m.confidence * 100)}%).`;
  } else if (m.status === 'confirmed') {
    trust = 'Confirmed by other drivers.';
  } else {
    trust = 'Reported by a driver.';
  }
  const advice = m.reason === 'inside' ? 'Slow down and be careful.' : 'Slow down or take another road.';
  return [title, `${trust} ${advice}`];
}

export function channelsFor(m, user, hasDevice) {
  const out = [];
  if (hasDevice) out.push('push');
  if (m.severity === 'high') {
    if (settings.emailEnabled) out.push('email');
    if (user?.phone && settings.smsProvider !== 'none') out.push('sms');
  }
  return out;
}

// Saves the alerts that are new and returns them. Every match gets an "app" alert (the banner
// in the app and the alert history); push / email / sms are added when they apply.
export async function record(matches) {
  const fresh = [];
  for (const m of matches) {
    const user = await one('SELECT id, name, email, phone FROM users WHERE id = $1', [m.userId]);
    const hasDevice = await one('SELECT 1 FROM devices WHERE user_id = $1 LIMIT 1', [m.userId]);
    const channels = [];
    for (const channel of ['app', ...channelsFor(m, user, Boolean(hasDevice))]) {
      const row = await one(
        `INSERT INTO alerts (incident_id, user_id, channel, distance_m, delivered)
         VALUES ($1, $2, $3, $4, $5)
         ON CONFLICT (incident_id, user_id, channel) DO NOTHING
         RETURNING id`,
        [m.incidentId, m.userId, channel, m.distanceM, channel === 'app'],
      );
      if (row) channels.push(channel);
    }
    if (channels.length) {
      const [title, body] = message(m);
      fresh.push({ match: m, user, channels, title, body });
    }
  }
  return fresh;
}

// Sends the new alerts. Runs in the background; never throws.
export async function deliver(fresh) {
  for (const a of fresh) {
    const { match: m, user } = a;
    for (const channel of a.channels) {
      if (channel === 'app') continue;   // shown by the app itself
      let ok = false;
      try {
        if (channel === 'push') {
          const tokens = (await all('SELECT push_token FROM devices WHERE user_id = $1', [m.userId]))
            .map((r) => r.push_token);
          const data = { incident_id: m.incidentId, lat: m.lat, lng: m.lng };
          ok = (await sendPush(tokens, a.title, a.body, data)).sent > 0;
        } else if (channel === 'email') {
          ok = await sendEmail(user.email, a.title, a.body, m);
        } else if (channel === 'sms') {
          ok = sendSms(user.phone, `${a.title}. ${a.body}`);
        }
        await query(
          'UPDATE alerts SET delivered = $1 WHERE incident_id = $2 AND user_id = $3 AND channel = $4',
          [ok, m.incidentId, m.userId, channel],
        );
      } catch (e) {
        console.error('Delivering alerts failed:', e.message);
      }
    }
  }
}

export async function sendEmail(to, title, body, m) {
  const maps = `https://www.google.com/maps/search/?api=1&query=${m.lat},${m.lng}`;
  try {
    const transport = nodemailer.createTransport({
      host: settings.smtpHost,
      port: settings.smtpPort,
      secure: settings.smtpPort === 465,
      requireTLS: settings.smtpPort !== 465,
      auth: { user: settings.smtpUser, pass: settings.smtpPassword },
      connectionTimeout: 15000,
    });
    await transport.sendMail({
      from: settings.smtpUser,
      to,
      subject: title.replace('⚠ ', 'RoadGuard: '),
      text: `${title}\n\n${body}\n\nLocation: ${maps}\n\nRoadGuard AI`,
    });
    return true;
  } catch (e) {
    console.error(`Email to ${to} failed:`, e.message);
    return false;
  }
}

export function sendSms(phone, textMsg) {
  if (settings.smsProvider === 'console') {
    console.log(`📱 SMS to ${phone}: ${textMsg}`);
    return true;
  }
  return false;
}

// ---- the two moments we look for matches ----

// A driver just sent a position: dangers near or ahead of them. Returns the new alerts.
export async function checkDriver(userId) {
  return record(await findMatches({ userId }));
}

// An incident was just created or confirmed: drivers near or heading toward it. Runs in the background.
export async function checkIncident(incidentId) {
  try {
    await deliver(await record(await findMatches({ incidentId })));
  } catch (e) {
    console.error(`Checking incident ${incidentId} for alerts failed:`, e.message);
  }
}

export function toOut(a) {
  const m = a.match;
  return {
    incident_id: m.incidentId, type_code: m.typeCode, type_name: m.typeName, severity: m.severity,
    distance_m: m.distanceM, reason: m.reason, lat: m.lat, lng: m.lng,
    title: a.title, body: a.body, channels: a.channels,
  };
}

// Run something after the answer was sent, without ever crashing the server
export function later(fn) {
  setImmediate(() => Promise.resolve().then(fn).catch((e) => console.error('Background task failed:', e.message)));
}
