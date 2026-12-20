// Live updates: every connected map (phone or website) gets new, changed and expired incidents.
import { WebSocketServer } from 'ws';

import { readToken } from './security.js';

const wss = new WebSocketServer({ noServer: true });
export const clients = new Set();

// Called by index.js when a browser or phone opens ws://.../api/ws/incidents?token=...
export function handleUpgrade(req, socket, head) {
  const url = new URL(req.url, 'http://x');
  if (url.pathname !== '/api/ws/incidents') {
    socket.destroy();
    return;
  }
  wss.handleUpgrade(req, socket, head, (ws) => {
    if (!readToken(url.searchParams.get('token') || '')) {
      ws.close(1008, 'Please log in again.');   // policy violation: bad or missing token
      return;
    }
    ws.isAlive = true;
    ws.on('pong', () => { ws.isAlive = true; });
    ws.on('close', () => clients.delete(ws));
    ws.on('error', () => clients.delete(ws));
    clients.add(ws);
  });
}

export function publish(message) {
  const data = JSON.stringify(message);
  for (const ws of clients) {
    try {
      ws.send(data);
    } catch {
      clients.delete(ws);   // a closed phone or tab: forget it
    }
  }
}

// Ping every 25 s so tunnels and phones keep the connection open; drop dead ones
const timer = setInterval(() => {
  for (const ws of clients) {
    if (!ws.isAlive) {
      clients.delete(ws);
      ws.terminate();
      continue;
    }
    ws.isAlive = false;
    ws.ping();
  }
}, 25000);
timer.unref();

export function closeAll() {
  for (const ws of clients) ws.terminate();
  clients.clear();
}
