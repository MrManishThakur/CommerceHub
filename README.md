# CommerceHub

E-commerce management and order processing backend built with Node.js, Express 5, TypeScript and MongoDB.

**Status:** Phase 1 of 15 (project setup). See [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md).

## Run locally

Requires Node.js 24+ and a MongoDB **replica set**: either Docker or a free MongoDB Atlas cluster.

```powershell
npm ci
Copy-Item .env.example .env
docker compose up -d --wait
npm run dev
```

Without Docker, skip the `docker compose` line and set `MONGODB_URI` in `.env` to your Atlas connection string.

| Endpoint | Purpose |
|---|---|
| `GET /api/v1/health` | 200 when the database answers, otherwise 503 |
| `GET /api/v1/health/live` | 200 while the process is running |

Mailpit inbox (Docker only): http://localhost:8025

## Checks

| Command | Purpose |
|---|---|
| `npm run typecheck` | Check types |
| `npm run test:unit` | Tests that need no database |
| `npm run test:integration` | Tests against a real MongoDB replica set |
| `npm test` | All tests |
| `npm run build` | Compile to `dist/` |

Integration tests download and start MongoDB themselves. To use an existing replica set, set `TEST_MONGODB_URI`. They create and drop only databases named `test-<uuid>`.
