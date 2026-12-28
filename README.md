# CommerceHub

E-commerce management and order processing backend built with Node.js, Express 5, TypeScript and MongoDB.

**Status:** Phase 2 of 15 (authentication). See [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md).

## Run locally

Requires Node.js 24.7+ and a MongoDB **replica set**: either Docker or a free MongoDB Atlas cluster.

```powershell
npm ci
Copy-Item .env.example .env
docker compose up -d --wait
npm run dev
```

Before the first start, set these in `.env`:
- `JWT_SECRET`: generate one with the command shown in the file.
- `ADMIN_EMAIL` and `ADMIN_PASSWORD` (at least 12 characters), then run `npm run seed:admin`.

Without Docker, skip the `docker compose` line and set `MONGODB_URI` in `.env` to your Atlas connection string.

| Endpoint | Purpose |
|---|---|
| `GET /api/v1/health` | 200 when the database answers, otherwise 503 |
| `GET /api/v1/health/live` | 200 while the process is running |
| `POST /api/v1/auth/register` | Create a customer account and log in |
| `POST /api/v1/auth/login` | Log in |
| `POST /api/v1/auth/refresh` | Exchange the refresh cookie for new tokens |
| `POST /api/v1/auth/logout` | End this login |
| `GET /api/v1/auth/me` | Current user (access token) |
| `POST /api/v1/auth/forgot-password` | Email a reset link |
| `POST /api/v1/auth/reset-password` | Set a new password and end all logins |
| `POST /api/v1/users` | Create a staff, manager or admin account (admin only) |

Send the access token as `Authorization: Bearer <token>`. The refresh token is an `HttpOnly` cookie.

Mailpit inbox (Docker only): http://localhost:8025

## Checks

| Command | Purpose |
|---|---|
| `npm run typecheck` | Check types |
| `npm run test:unit` | Tests that need no database |
| `npm run test:integration` | Tests against a real MongoDB replica set |
| `npm test` | All tests |
| `npm run build` | Compile to `dist/` |

Integration tests use the Docker Compose database and Mailpit. To use another replica set, set `TEST_MONGODB_URI`. They create and drop only databases named `test-<uuid>`.
