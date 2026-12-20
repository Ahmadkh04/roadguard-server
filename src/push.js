// Sends push notifications to phones through Expo's push service (free, no keys needed for Expo Go).
import { settings } from './config.js';
import { query } from './db.js';

export const isExpoToken = (token) =>
  typeof token === 'string' && (token.startsWith('ExponentPushToken[') || token.startsWith('ExpoPushToken['));

// One notification to each token. Tokens Expo reports as dead are removed from "devices".
// Returns {sent, failed}. Never throws: a failed push must not break the request that caused it.
export async function sendPush(tokens, title, body, data = {}) {
  tokens = tokens.filter(isExpoToken);
  if (!tokens.length) return { sent: 0, failed: 0 };
  // channelId "alerts" = the app's high-importance Android channel (pops up on the screen, vibrates)
  const messages = tokens.map((to) => ({ to, title, body, data, sound: 'default', priority: 'high', channelId: 'alerts' }));
  let tickets;
  try {
    const res = await fetch(settings.expoPushUrl, {
      method: 'POST',
      headers: { Accept: 'application/json', 'Content-Type': 'application/json' },
      body: JSON.stringify(messages),
      signal: AbortSignal.timeout(10000),
    });
    if (!res.ok) throw new Error(`Expo answered ${res.status}`);
    tickets = (await res.json()).data || [];
  } catch (e) {
    console.error('Push request to Expo failed:', e.message);
    return { sent: 0, failed: tokens.length };
  }

  let sent = 0;
  const dead = [];
  tokens.forEach((token, i) => {
    const ticket = tickets[i] || {};
    if (ticket.status === 'ok') sent += 1;
    else if (ticket.details?.error === 'DeviceNotRegistered') dead.push(token);
    else console.warn(`Push to ${token.slice(0, 24)}… failed: ${ticket.message}`);
  });
  if (dead.length) await query('DELETE FROM devices WHERE push_token = ANY($1)', [dead]).catch(() => {});
  return { sent, failed: tokens.length - sent };
}
