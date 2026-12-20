// RoadGuard AI server (Node.js + Express). Same API as before: /api/...
import fs from 'node:fs';
import path from 'node:path';

import cors from 'cors';
import express from 'express';

import { settings } from './config.js';
import { one } from './db.js';
import { HttpError } from './http.js';
import { clients } from './live.js';
import admin from './routes/admin.js';
import ai from './routes/ai.js';
import auth from './routes/auth.js';
import devices from './routes/devices.js';
import incidents from './routes/incidents.js';
import locations from './routes/locations.js';
import reports from './routes/reports.js';
import routes from './routes/routes.js';
import types from './routes/types.js';

export function createApp() {
  const app = express();
  app.set('trust proxy', true);   // behind the Cloudflare tunnel / Hugging Face

  // The website and the Expo app call the API from other addresses during development
  app.use(cors());
  app.use(express.json({ limit: '1mb' }));
  app.use(express.urlencoded({ extended: false }));

  app.get('/api/health', async (_req, res) => {
    const row = await one('SELECT postgis_version() AS postgis, (SELECT count(*) FROM incident_types) AS types');
    res.json({ status: 'ok', postgis: row.postgis, incident_types: row.types, live_clients: clients.size });
  });

  for (const r of [auth, types, reports, locations, incidents, devices, ai, admin, routes]) app.use('/api', r);

  app.use('/api', () => { throw new HttpError(404, 'Not Found'); });

  // ---- Week 12: the website, served from the same address as the API ----
  // Works once web/dist exists (after "npm run build" in web/). During development keep using
  // "npm run dev" on port 5173.
  app.use((req, res, next) => {
    if (req.method !== 'GET' && req.method !== 'HEAD') return next();
    const web = path.resolve(settings.webDist);
    const index = path.join(web, 'index.html');
    if (!fs.existsSync(index)) return next();
    let file;
    try {
      file = path.resolve(web, `.${decodeURIComponent(req.path)}`);
    } catch {
      return next();
    }
    if (req.path !== '/' && file.startsWith(web + path.sep) && fs.statSync(file, { throwIfNoEntry: false })?.isFile()) {
      return res.sendFile(file);   // a real file: script, style, icon
    }
    return res.sendFile(index);    // a page: React Router shows it
  });

  app.use(() => { throw new HttpError(404, 'Not Found'); });

  // Errors are answered as {"detail": "..."}, like before
  // eslint-disable-next-line no-unused-vars
  app.use((err, req, res, _next) => {
    if (err instanceof HttpError) {
      if (err.headers) res.set(err.headers);
      return res.status(err.status).json({ detail: err.detail });
    }
    if (err.type === 'entity.parse.failed') {
      return res.status(422).json({ detail: [{ loc: ['body'], msg: 'JSON decode error' }] });
    }
    if (err.code === '22P02') {   // database: not a valid uuid / number
      return res.status(422).json({ detail: [{ loc: ['path'], msg: 'Invalid value' }] });
    }
    console.error(`${req.method} ${req.path} failed:`, err);
    return res.status(500).json({ detail: 'Internal Server Error' });
  });

  return app;
}
