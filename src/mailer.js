// Sending emails (verification codes and danger alerts).
//   brevo   - Brevo's email API over HTTPS (BREVO_API_KEY + EMAIL_FROM): works on Wasmer
//   smtp    - Gmail SMTP (SMTP_USER + SMTP_PASSWORD): works on a laptop, may be blocked online
//   console - no settings: emails are printed in the server window (and kept in `outbox` for the tests)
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

async function viaBrevo({ to, subject, text, html }) {
  const res = await fetch('https://api.brevo.com/v3/smtp/email', {
    method: 'POST',
    headers: { 'api-key': settings.brevoApiKey, 'content-type': 'application/json', accept: 'application/json' },
    body: JSON.stringify({
      sender: { name: 'RoadGuard AI', email: settings.emailFrom || settings.smtpUser },
      to: [{ email: to }],
      subject,
      textContent: text,
      ...(html ? { htmlContent: html } : {}),
    }),
    signal: AbortSignal.timeout(15000),
  });
  if (!res.ok) throw new Error(`Brevo answered ${res.status}: ${(await res.text()).slice(0, 300)}`);
}

// Returns true when the email left (or was printed in console mode)
export async function sendMail({ to, subject, text, html }) {
  const provider = settings.emailProvider;
  if (provider === 'console') {
    outbox.push({ to, subject, text });
    if (outbox.length > 50) outbox.shift();
    console.log(`✉️  Email to ${to}: ${subject}\n${text}`);
    return true;
  }
  try {
    if (provider === 'brevo') await viaBrevo({ to, subject, text, html });
    else await smtp().sendMail({ from: `RoadGuard AI <${settings.smtpUser}>`, to, subject, text, html });
    console.log(`Email sent to ${to} (${provider}): ${subject.replace(/\d{6}/, '******')}`);
    return true;
  } catch (e) {
    console.error(`Email to ${to} failed (${provider}):`, e.message);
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
