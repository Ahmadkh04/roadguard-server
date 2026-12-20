// RoadGuard AI server.
//
// Run from the server/ folder:
//     npm install      (the first time)
//     npm start
// Then open http://localhost:8000/api/health
import http from 'node:http';

import { createApp } from './app.js';
import { settings } from './config.js';
import { pool } from './db.js';
import { startJobs } from './jobs.js';
import { closeAll, handleUpgrade } from './live.js';

if (!settings.databaseUrl) {
  console.error('DATABASE_URL is missing. Put it in the .env file in the project folder.');
  process.exit(1);
}

const server = http.createServer(createApp());
server.on('upgrade', handleUpgrade);   // live map updates (WebSocket)
const stopJobs = startJobs();

server.listen(settings.port, () => {
  console.log(`RoadGuard server on http://localhost:${settings.port}  (health: /api/health)`);
  console.log(`AI service: ${settings.aiEnabled ? settings.aiServiceUrl : 'off'}`);
});

function shutdown() {
  stopJobs();
  closeAll();
  server.close(() => pool.end().finally(() => process.exit(0)));
  setTimeout(() => process.exit(0), 3000).unref();
}
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
