# Architecture

Routes → Middleware → Controllers → Services → Repositories → MongoDB

- **Controllers** handle HTTP only.
- **Services** hold business logic and know nothing about Express.
- **Repositories** are the only layer that queries collections.
- Code is grouped by feature in `src/modules`. Shared code lives in `src/config`, `src/middleware` and `src/utils`.

## Request flow

Request ID and logging → Helmet → CORS → JSON parser → route → not-found → error handler

Expected failures throw `AppError`. Anything else is logged and returned as a generic 500.

## Decisions

| Decision | Reason |
|---|---|
| `createApp()` separate from `server.ts` | Tests use the app without a port or database |
| MongoDB replica set everywhere | Standalone MongoDB rejects transactions |
| Separate unit and integration tests | Unit tests run on machines that cannot run MongoDB |
| Babel for tests, `tsc` for type checks | `ts-jest` does not support TypeScript 7; SWC's native file is blocked by some Windows policies |

## Phases

| # | Phase | Status |
|---|---|---|
| 1 | Project setup | In review |
| 2 | Authentication and authorization | |
| 3 | Products and categories | |
| 4 | Customers | |
| 5 | Inventory | |
| 6 | Cart | |
| 7 | Orders | |
| 8 | Payments | |
| 9 | Redis | |
| 10 | Background jobs | |
| 11 | Analytics and activity logs | |
| 12 | Real-time notifications | |
| 13 | API docs and security review | |
| 14 | Deployment | |
| 15 | Portfolio and interview preparation | |
