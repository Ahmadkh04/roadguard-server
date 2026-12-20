# RoadGuard server (Node.js + Express)

The API used by the iPhone app and the operator website, the live map updates (WebSocket),
the background jobs and the alerts. It talks to Supabase (PostgreSQL + PostGIS) with plain SQL.

## Run

```powershell
cd $env:USERPROFILE\Projects\roadguard-ai\server
npm install        # the first time
npm run dev        # restarts by itself when a file changes (npm start = without restart)
```

Open http://localhost:8000/api/health → `"incident_types": 16`.
Settings come from `.env` in the project folder (same names as before: `DATABASE_URL`, `JWT_SECRET`, ...).

## Files

| File | What it does |
| --- | --- |
| `src/index.js` | Starts the server, the live updates and the background jobs |
| `src/app.js` | Connects the routes, serves the built website, turns errors into `{"detail": "..."}` |
| `src/config.js` | Reads `.env` |
| `src/db.js` | Connection pool to PostgreSQL (`pg`), transactions |
| `src/security.js` | Password hashing (bcrypt) and login tokens (JWT) |
| `src/live.js` | Live map: WebSocket at `/api/ws/incidents?token=...` |
| `src/jobs.js` | Every minute: expire old dangers. Every hour: delete GPS history older than 24 h |
| `src/matching.js` | Which drivers are inside a danger zone or driving toward it |
| `src/alerts.js` | Alert messages and channels: in-app, push, email, SMS |
| `src/push.js` | Push notifications through Expo |
| `src/ai.js` | Sends report photos to the AI service and saves its answer |
| `src/routing.js` | Fastest and safer routes (OSRM), place search (Nominatim) |
| `src/routes/*.js` | The API endpoints (see docs/api.md) |
| `test/` | 36 automated tests |

## Tests

They need a separate, empty test database (never the real one) with `db/schema.sql` and `db/seed.sql`:

```powershell
$env:TEST_DATABASE_URL = "postgresql://...test database..."
npm test
```

GitHub runs them by itself after every push (Actions tab).
