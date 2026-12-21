// Sending emails (verification codes and danger alerts) through Gmail SMTP.
// Without SMTP settings in .env / Wasmer, emails are printed in the server window instead
// (and kept in `outbox`, which the tests read).
import nodemailer from 'nodemailer';

import { settings } from './config.js';

export const outbox = [];   // console mode only: the last emails "sent"

let transport;
function smtp() {
  transport ||= nodemailer.createTransport({
    host: settings.smtpHost,
    port: settings.smtpPort,
    secure: settings.smtpPort === 465,
    requireTLS: settings.smtpPort !== 465,
    auth: { user: settings.smtpUser, pass: settings.smtpPassword },
    connectionTimeout: 15000,
  });
  return transport;
}

// Returns true when the email left (or was printed in console mode)
export async function sendMail({ to, subject, text, html }) {
  if (!settings.emailEnabled) {
    outbox.push({ to, subject, text });
    if (outbox.length > 50) outbox.shift();
    console.log(`✉️  Email to ${to}: ${subject}\n${text}`);
    return true;
  }
  try {
    await smtp().sendMail({ from: `RoadGuard AI <${settings.smtpUser}>`, to, subject, text, html });
    return true;
  } catch (e) {
    console.error(`Email to ${to} failed:`, e.message);
    return false;
  }
}

export function sendVerificationCode(to, name, code) {
  const minutes = settings.verifyCodeMinutes;
  const text = `Hi ${name},\n\nYour RoadGuard verification code is: ${code}\n\n`
    + `Type it in the app to finish creating your account. It expires in ${minutes} minutes.\n`
    + 'If you did not sign up for RoadGuard, ignore this email.\n\nRoadGuard AI';
  const html = `
  <div style="font-family:Segoe UI,Arial,sans-serif;max-width:460px;margin:auto;background:#0F1B2A;color:#EEF1F4;border-radius:16px;padding:28px">
    <div style="width:48px;height:48px;border-radius:14px;background:#F2994A;color:#16212E;font-size:28px;font-weight:900;text-align:center;line-height:48px">!</div>
    <h2 style="margin:18px 0 6px">Your verification code</h2>
    <p style="color:#B8C4D2;margin:0 0 18px">Hi ${name.replace(/[<>&"]/g, '')}, type this code in the RoadGuard app:</p>
    <div style="font-size:36px;font-weight:900;letter-spacing:10px;background:#1A2A3E;border-radius:12px;padding:16px;text-align:center;color:#F2994A">${code}</div>
    <p style="color:#B8C4D2;font-size:13px;margin:18px 0 0">It expires in ${minutes} minutes. If you did not sign up, ignore this email.</p>
  </div>`;
  return sendMail({ to, subject: `${code} is your RoadGuard code`, text, html });
}
