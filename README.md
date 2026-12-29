# CommerceHub

E-commerce management and order processing backend built with Node.js, Express 5, TypeScript, MongoDB and Redis.

**Status:** Phase 13 of 15 (API docs and security review). See [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md).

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

Without Docker, skip the `docker compose` line and set `MONGODB_URI` in `.env` to your Atlas connection string. Redis is optional: leave `REDIS_URL` empty to run without it. Emails about orders, stock, carts and sales are then not sent.

**API docs:** open http://localhost:5000/api-docs. They are generated from the same schemas that check requests, so they list every field, role and error. The OpenAPI document is at `/api-docs/openapi.json`.

| Endpoint | Purpose |
|---|---|
| `GET /api/v1/health` | 200 when the database answers, otherwise 503. Also reports Redis |
| `GET /api/v1/health/live` | 200 while the process is running |
| `POST /api/v1/auth/register` | Create a customer account and log in |
| `POST /api/v1/auth/login` | Log in |
| `POST /api/v1/auth/refresh` | Exchange the refresh cookie for new tokens |
| `POST /api/v1/auth/logout` | End this login |
| `GET /api/v1/auth/me` | Current user (access token) |
| `POST /api/v1/auth/forgot-password` | Email a reset link |
| `POST /api/v1/auth/reset-password` | Set a new password and end all logins |
| `POST /api/v1/users` | Create a staff, manager or admin account (admin) |
| `GET /api/v1/users`, `/users/:id` | List and view users: `role`, `status`, `q`, `page`, `limit` (admin) |
| `PATCH /api/v1/users/:id` | Change a staff role, or disable and enable any account (admin) |
| `GET`, `PATCH /api/v1/customers/me` | Own profile (customer) |
| `POST /api/v1/customers/me/addresses` | Add an address, up to 10 (customer) |
| `PUT`, `DELETE /api/v1/customers/me/addresses/:addressId` | Replace or delete an address (customer) |
| `PUT /api/v1/customers/me/default-address` | Choose the default address (customer) |
| `GET`, `POST`, `PATCH /api/v1/customers` | Find, create and edit customers (manager, admin) |
| `DELETE /api/v1/customers/:id` | Permanently delete a customer's data (admin) |
| `GET /api/v1/categories` | Category tree |
| `GET /api/v1/categories/:id` | One category |
| `POST`, `PATCH`, `DELETE /api/v1/categories` | Manage categories (manager, admin) |
| `GET /api/v1/products` | List products: `q`, `categoryId`, `minPrice`, `maxPrice`, `status`, `sort`, `page`, `limit` |
| `GET /api/v1/products/:id`, `/products/slug/:slug` | One product |
| `POST`, `PATCH`, `DELETE /api/v1/products` | Manage products (manager, admin) |
| `PATCH /api/v1/products/:id/status` | Activate or deactivate (manager, admin) |
| `GET /api/v1/inventory/low-stock` | Active products at or below their threshold (staff, manager, admin) |
| `GET`, `PATCH /api/v1/inventory/:productId` | View stock, or set the low-stock threshold (staff, manager, admin) |
| `POST /api/v1/inventory/:productId/adjustments` | Add or remove stock (staff, manager, admin) |
| `GET /api/v1/inventory/:productId/movements` | Stock history (staff, manager, admin) |
| `GET`, `DELETE /api/v1/cart` | View or clear the cart (customer) |
| `POST /api/v1/cart/items` | Add a product (customer) |
| `PATCH`, `DELETE /api/v1/cart/items/:productId` | Set the quantity, or remove the product (customer) |
| `POST /api/v1/orders` | Check out the cart, with an `Idempotency-Key` header (customer) |
| `GET /api/v1/orders`, `/orders/:id` | Own orders (customer), or all orders with `status`, `customerId`, `orderNumber` (staff, manager, admin) |
| `PATCH /api/v1/orders/:id/status` | Move to `processing`, `shipped` or `delivered` (staff, manager, admin) |
| `POST /api/v1/orders/:id/cancel` | Cancel an order (customer, manager, admin) |
| `POST /api/v1/orders/:id/payment` | Start or resume a payment (customer) |
| `POST /api/v1/orders/:id/payment/verify` | Check a payment after Razorpay's window closes (customer) |
| `GET /api/v1/orders/:id/payment` | Payment status (owner, staff, manager, admin) |
| `POST /api/v1/orders/:id/payment/refund` | Retry a refund that failed or is stuck (manager, admin) |
| `GET /api/v1/analytics/summary` | Orders paid, revenue, average order value and refunds: `from`, `to` (staff, manager, admin) |
| `GET /api/v1/analytics/monthly-sales` | The same per month: `from`, `to`, such as `2026-01` (staff, manager, admin) |
| `GET /api/v1/analytics/top-products` | Most units sold: `from`, `to`, `limit` (staff, manager, admin) |
| `GET /api/v1/activity-logs` | Who did what: `action`, `actorId`, `targetId`, `from`, `to`, `page`, `limit` (admin) |
| `POST /api/v1/webhooks/razorpay` | Signed events from Razorpay |

Prices are whole paise: `49900` means ₹499.00. Guests and customers see only active products.

Report dates are days in India, such as `2026-01-31`, and both ends are included. Staff see quantities but no amounts of money.

Send the access token as `Authorization: Bearer <token>`. The refresh token is an `HttpOnly` cookie.

Mailpit inbox (Docker only): http://localhost:8025

## Postman

1. In Postman, import [docs/postman/CommerceHub.postman_collection.json](docs/postman/CommerceHub.postman_collection.json).
2. Under the collection's **Variables**, set `adminEmail` and `adminPassword` as current values. Do not save them in the file.
3. Run the **Purchase flow** folder from top to bottom. It creates its own test data and saves the tokens and IDs that later requests need.

The other folders contain every endpoint. After changing an endpoint, run `npm run build:postman`.

## Background jobs

By default the API process also runs the jobs, which suits free hosting. To run them separately, set `RUN_WORKER=false` for the API and start the worker with `npm run dev:worker`, or `npm run start:worker` after a build.

| Job | When |
|---|---|
| Order, low-stock and cart emails | Right after the event |
| Close unpaid orders, send stuck refunds, find missed emails | Every 5 minutes |
| Look for abandoned carts (24 hours without a change) | Every hour |
| Sales report for yesterday, to admins and managers | 6:00 in India |

## Live updates

Connect with a [Socket.IO client](https://socket.io/docs/v4/client-api/) to the API's address and send an access token:

```js
const socket = io('http://localhost:5000', { auth: (send) => send({ token: getAccessToken() }) });
socket.on('order:status', ({ orderNumber, status }) => { /* ... */ });
```

| Event | Data | Who receives it |
|---|---|---|
| `order:created` | `orderId`, `orderNumber`, `totalPaise` | Staff, managers, admins |
| `order:status` | `orderId`, `orderNumber`, `status` | The order's customer, staff, managers, admins |
| `stock:low` | `productId`, `available`, `lowStockThreshold` | Staff, managers, admins |

- The server closes the connection when the token expires. Get a new token, then call `socket.connect()`.
- Events are not repeated. After every `connect`, load the current data from the API.

To watch events in a terminal, set `ACCESS_TOKEN` and run `npm run listen`.

## Try a test payment

Payments use Razorpay's test mode, so no real money moves. The API refuses live keys.

1. In the Razorpay dashboard, switch to test mode and create an API key.
2. Set `RAZORPAY_KEY_ID`, `RAZORPAY_KEY_SECRET` and `RAZORPAY_WEBHOOK_SECRET` in `.env`. The webhook secret can be any random text of 16 or more characters. Restart the API.
3. Place an order, then run `npm run checkout:page` and open http://localhost:3000.
4. Paste the customer's access token and the order ID, and pay.

Razorpay cannot send webhooks to localhost. Locally, the `verify` request confirms the payment.

## Checks

| Command | Purpose |
|---|---|
| `npm run typecheck` | Check types |
| `npm run test:unit` | Tests that need no database or Redis |
| `npm run test:integration` | Tests against real MongoDB and Redis servers |
| `npm test` | All tests |
| `npm run build` | Compile to `dist/` |
| `npm run build:postman` | Update the Postman collection |
| `npm run explain:products` | Compare product queries with and without indexes |
| `npm run benchmark:cache` | Compare product requests with and without Redis (needs both) |
| `npm run listen` | Print live events |
| `npm run measure:idle` | Count the Redis commands of an idle worker (needs both) |

Integration tests use the Docker Compose services. To use other servers, set `TEST_MONGODB_URI` and `TEST_REDIS_URL`. They create and delete only databases and keys that start with `test-<uuid>`.
