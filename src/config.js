// Settings read from the .env file in the project root (same names as before).
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import dotenv from 'dotenv';

const SERVER_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');   // server/
export const ROOT = path.resolve(SERVER_DIR, '..');                                     // roadguard-ai/
dotenv.config({ path: path.join(ROOT, '.env'), quiet: true });

const env = process.env;
const num = (name, def) => (env[name] !== undefined && env[name] !== '' ? Number(env[name]) : def);
const str = (name, def) => (env[name] !== undefined ? env[name] : def);
const bool = (name, def) => (env[name] === undefined ? def : ['1', 'true', 'yes', 'on'].includes(env[name].toLowerCase()));

export const settings = {
  port: num('PORT', 8000),
  databaseUrl: str('DATABASE_URL', ''),
  jwtSecret: str('JWT_SECRET', 'change-me'),
  jwtExpireMinutes: num('JWT_EXPIRE_MINUTES', 60),
  bcryptRounds: num('BCRYPT_ROUNDS', 10),          // password hashing strength (10 = fast enough online)
  uploadDir: str('UPLOAD_DIR', path.join(SERVER_DIR, 'uploads')),
  maxPhotoMb: num('MAX_PHOTO_MB', 8),

  // Week 5: background jobs and locations
  expireEveryS: num('EXPIRE_EVERY_S', 60),         // check for expired incidents every minute
  cleanupEveryS: num('CLEANUP_EVERY_S', 3600),     // delete old GPS history every hour
  locationKeepHours: num('LOCATION_KEEP_HOURS', 24), // privacy: keep GPS history for 24 h
  locationFreshS: num('LOCATION_FRESH_S', 120),    // a driver counts as "on the road" if seen in the last 2 min

  // Week 8: AI photo check. The AI (YOLOv8) is a separate Python service: ai-service/
  aiEnabled: bool('AI_ENABLED', true),
  aiServiceUrl: str('AI_SERVICE_URL', 'http://localhost:8001'),
  aiServiceKey: str('AI_SERVICE_KEY', ''),
  aiConfirmAt: num('AI_CONFIRM_AT', 0.5),          // a photo this sure confirms a pending incident

  // Week 9: alerts
  alertAheadM: num('ALERT_AHEAD_M', 3000),         // warn about dangers up to 3 km ahead (beyond their zone)
  alertConeDeg: num('ALERT_CONE_DEG', 45),         // "ahead" = within ±45° of the driver's direction
  alertMinSpeedKmh: num('ALERT_MIN_SPEED_KMH', 10), // below this the phone's direction is unreliable
  smtpHost: str('SMTP_HOST', 'smtp.gmail.com'),
  smtpPort: num('SMTP_PORT', 587),
  smtpUser: str('SMTP_USER', ''),
  smtpPassword: str('SMTP_PASSWORD', ''),
  brevoApiKey: str('BREVO_API_KEY', ''),          // email through Brevo (HTTPS): works where SMTP is blocked
  emailFrom: str('EMAIL_FROM', ''),               // the sender address (verified in Brevo)
  smsProvider: str('SMS_PROVIDER', 'none'),        // "none" or "console" (prints SMS in the server window)
  verifyCodeMinutes: num('VERIFY_CODE_MINUTES', 15), // the sign-up email code works for 15 minutes
  expoPushUrl: str('EXPO_PUSH_URL', 'https://exp.host/--/api/v2/push/send'),

  // Week 11: routes and place search (free OpenStreetMap services, no key needed)
  osrmUrl: str('OSRM_URL', 'https://router.project-osrm.org'),
  geocodeUrl: str('GEOCODE_URL', 'https://nominatim.openstreetmap.org'),
  geocodeCountry: str('GEOCODE_COUNTRY', 'lb'),

  // Week 12: the built website (npm run build) is served by the server itself.
  // Online (Wasmer) the website is copied into server/public by deploy-wasmer.ps1.
  webDist: str('WEB_DIST', fs.existsSync(path.join(SERVER_DIR, 'public', 'index.html'))
    ? path.join(SERVER_DIR, 'public')
    : path.join(ROOT, 'web', 'dist')),

  // "brevo", "smtp" (Gmail) or "console" (printed in the server window)
  get emailProvider() {
    if (this.brevoApiKey && (this.emailFrom || this.smtpUser)) return 'brevo';
    if (this.smtpUser && this.smtpPassword && this.smtpPassword !== 'your-app-password') return 'smtp';
    return 'console';
  },

  get emailEnabled() {
    return this.emailProvider !== 'console';
  },
};
