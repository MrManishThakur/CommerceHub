# Architecture

Routes → Middleware → Controllers → Services → Repositories → MongoDB

- **Controllers** handle HTTP only.
- **Services** hold business logic and know nothing about Express.
- **Repositories** are the only layer that queries collections.
- Code is grouped by feature in `src/modules`. Shared code lives in `src/config`, `src/middleware` and `src/utils`.

## Request flow

Request ID and logging → Helmet → CORS → JSON parser → cookies → route → not-found → error handler

Shoppers' product pages are answered from Redis when possible.

Expected failures throw `AppError`. Anything else is logged and returned as a generic 500.

## Decisions

| Decision | Reason |
|---|---|
| `createApp()` separate from `server.ts` | Tests use the app without a port or database |
| MongoDB replica set everywhere | Standalone MongoDB rejects transactions |
| Separate unit and integration tests | Unit tests run on machines that cannot run MongoDB |
| Babel for tests, `tsc` for type checks | `ts-jest` does not support TypeScript 7; SWC's native file is blocked by some Windows policies |
| One `users` collection with roles | One login system to secure and test |
| 15-minute JWT access tokens | No database call per request; a role change takes up to 15 minutes to apply |
| One `sessions` document per login | Refresh rotation and revocation are single atomic updates |
| Argon2id from `node:crypto` | No native package to install |
| Categories store all their ancestors | A category and its subcategories are found with one indexed query |
| MongoDB text index for search | Free and built in; matches whole words, not typos or parts of words |
| A customer profile has the same ID as its user | One ID for tokens, profiles and orders |
| Addresses embedded in the profile, at most 10 | Always read together; the limit is enforced in one atomic update |
| Stock in its own collection | Stock changes often and products rarely, so they do not conflict |
| Carts store no trusted price | Totals always use the current product price |
| Checkout in one transaction | Stock, order and cart change together or not at all |
| Required `Idempotency-Key` | A retried checkout returns the first order |
| Webhook and API check share one function | A payment is confirmed the same way whichever arrives first |
| Refunds are saved before they are sent | A network failure cannot lose one |
| Redis is optional | An outage makes the API slower, not unavailable |
| One version for the whole product cache | One write clears every affected page; the cost is that unrelated pages reload too |
| Emails are promised in an outbox | The promise and the change are saved in one transaction, so neither can exist alone |
| Reports are calculated from orders on request | Running totals would be faster, but could drift from the real orders |
| Orders store `paidAt` | Reports find paid orders with one small index |
| Activity is saved in the same transaction as the change | The log cannot miss a change, or show one that was rolled back |
| Live events are sent after the commit, without an outbox | They only save a page refresh, so losing one is acceptable |
| Jobs contain only IDs | They act on current data, and Redis holds no tokens or addresses |

## API docs

- `src/docs/operations.ts` lists every endpoint. The rules for requests come from the Zod schemas that the controllers use; the shapes of responses are in `src/docs/entities.ts`.
- A unit test compares that list with the routes Express really serves, and checks each endpoint's roles.
- During integration tests, `tests/setup/documented-responses.ts` compares every response with the docs. An undocumented status or field fails the test.

## Rate limits

| Limit | Counted in |
|---|---|
| 300 requests per minute from one IP address (`RATE_LIMIT_PER_MINUTE`) | Memory of each server |
| 300 new live connections per minute from one IP address | Memory of each server |
| 50 sensitive auth requests per 15 minutes from one IP address | Redis |
| 5 failed logins per 15 minutes for one account and IP address | Redis |
| 5 reset emails per 15 minutes to one address | Redis |

The general limits stay in memory, because counting every request in Redis would use up a free plan. Health checks and webhooks have no limit.

## Background jobs

```text
change + promised email  ->  MongoDB (one transaction)
                                 |  half a second later, or the scheduler
                                 v
                              BullMQ  ->  worker  ->  mail server
```

MongoDB remembers the work and Redis only delivers it. If Redis is lost, the scheduler finds unsent emails, unsent refunds and expired orders again.

| Job | Why running it twice is safe |
|---|---|
| `send-notification` | One worker claims the email in MongoDB; a sent email cannot be claimed |
| `send-refund` | Razorpay's idempotency key |
| `send-password-reset` | Sends a new link; the earlier link stops working |
| Scheduler: expire orders | The status changes only while it is still pending |
| Scheduler: cart reminders, sales report | The notification ID describes the event, so it is created once |

- **Retries:** 5 attempts, waiting 30 s, 1, 2 and 4 minutes. Refunds get 8, about an hour, and start again every hour.
- **Failed jobs:** logged as errors and kept in Redis for 7 days. A failed email is marked `failed` and not tried again.
- **Limit:** if the process dies between sending an email and saving that, the email is sent again. No system can fully prevent this, because the mail server is not part of our transaction.
- **Expiry:** unpaid orders are closed 5 minutes after their 30 minutes end, so a last-moment payment can still arrive.

### Why the scheduler is a plain timer

Upstash's free plan allows 500,000 commands a month and counts each command inside a Lua script. BullMQ polls every 10 seconds while a scheduled job is waiting, so its own scheduler would use the plan up by itself. Our timer looks for work in MongoDB and uses Redis only when there is something to send. `npm run measure:idle` shows the current cost.

## Live updates

`src/sockets/realtime.ts` sends events through Socket.IO, on the same port as the API.

- **Login:** the access token is checked once, when connecting, together with the account in the database. The connection closes when the token expires, and at once when the account is disabled, deleted, or gets a new role or password.
- **Rooms:** the server puts each connection in `user:<id>`, and in `staff` if the account is not a customer. Clients cannot choose a room, and nothing listens to what they send.
- **After the commit:** services use `afterCommit`, so a rolled-back change is never announced and a retried transaction is announced once.
- **Not guaranteed:** an event is lost when a client is offline or the server stops. Emails use the outbox and are not lost.
- **One API server:** each server knows only its own connections. Several servers would need Socket.IO's Redis adapter. For the same reason, orders expired by the separate worker are not announced.

## Analytics

- An order counts on the day it was **paid**, in Indian time, even if it is cancelled later. Refunds count on the day the money went back. So numbers for past months never change.
- Net revenue is revenue minus refunds in the same period. It can be negative.
- A payment that arrived too late never confirmed its order, so neither it nor its refund is counted.
- Order totals and refunds are read from MongoDB and cached for 5 minutes. `generatedAt` shows how old a report is.
- MongoDB groups months with the `Asia/Kolkata` time zone. Grouping in UTC would put sales from the first 5.5 hours of a month in the month before.

## Activity logs

| Logged | Not logged |
|---|---|
| Logins, failed logins, reused refresh tokens, password resets | Passwords, tokens, and the email typed at a failed login |
| Accounts created, changed or deleted | The new name or phone number: only that it changed |
| Product, stock, order and payment changes | Categories, viewing data, and stock moved by orders (see inventory movements) |

- Changes are logged in their own transaction. Logins change nothing, so a failure to log one is only reported as an error.
- Records cannot be edited through the API, and are deleted after 180 days.
- IP addresses are kept only for logins and password resets, and are removed when a customer is deleted.

## Redis

Redis holds only copies, counters and jobs. Orders, payments, stock and carts always use MongoDB.

| Key | Content | Expires |
|---|---|---|
| `products:version` | Random ID of the current catalog version | 1 day |
| `products:<version>:id:<id>`, `slug:<slug>` | One active product | 5 minutes |
| `products:<version>:list:<category>:<sort>:<page>:<limit>` | Pages 1 to 5 of a list | 1 minute |
| `analytics:<report>:<from>:<to>` | One report | 5 minutes |
| `bull:jobs:*` | Background jobs | When finished |
| `rate-limit:<name>:<hash>` | Attempts in this 15-minute window | With the window |

- **Reading:** look in Redis, otherwise read MongoDB and save a copy.
- **Changing a product, or moving a category:** after the commit, save a new version. Old entries can no longer be found.
- **Not cached:** staff requests, text searches, price filters, later pages and 404s.
- **Redis is down:** products come from MongoDB, and each server counts rate limits in its own memory. If a change could not be announced, that server announces it before it uses the cache again. Other servers can show old data until it expires, at most 5 minutes.
- **Redis is slow:** each command gives up after 500 ms.

## Payments

1. `POST /orders/:id/payment` creates a Razorpay order for the amount in our database.
2. The customer pays in Razorpay's window. Card details never reach this API.
3. Either the webhook or the `verify` request reports the payment. Both end in `applyCapture`, which confirms the order and sells the stock.

- Webhook signatures are checked against the raw body, before any parsing.
- Each webhook's event ID is saved in the same transaction as its effect, so a repeat does nothing.
- `verify` checks the browser's signature and then asks Razorpay whether the money was captured.

| Situation | Result |
|---|---|
| A payment attempt fails | The order stays pending, and the customer can try again |
| Payment arrives late, order still pending | Confirmed: the stock was still held |
| Payment arrives after the order was cancelled or expired | Refunded automatically |
| A paid order is cancelled | Refunded automatically |
| A refund cannot be sent, or fails | Stays `refund_pending` or `refund_failed`; a manager can retry |

Each refund has an idempotency key that changes only after a refund has really failed, so a retry cannot refund twice.

## Orders

Checkout, in one transaction:

1. Lock the cart. A repeated or simultaneous checkout waits here.
2. If this customer already used the key, return that order.
3. Price the cart from the database. Stop if an item cannot be bought or the total differs from what the customer saw.
4. Reserve stock, save the order with copies of the products and address, and empty the cart.

`order.status.ts` lists every allowed status change and its stock effect:

| Change | Stock |
|---|---|
| Pending → Confirmed | Reserved stock is sold |
| Pending → Cancelled, Payment Failed | Reservation is released |
| Confirmed, Processing → Cancelled | Sold stock is returned |
| Confirmed → Processing → Shipped → Delivered | No change |

- Only a verified payment can confirm an order. There is no route for it.
- Customers can cancel until processing starts. Managers and admins can cancel until shipping.
- A reservation expires after 30 minutes. The scheduler then releases it.

## Cart

- One cart per customer, with the same ID as the customer. It holds product IDs and quantities.
- Prices and stock are read on every request. `seenPricePaise` is used only to report a price change.
- An item that cannot be bought stays in the cart with an `issue`: `unavailable`, `out_of_stock` or `insufficient_stock`.
- The subtotal counts only items without an issue. `canCheckout` is false while any item has one.
- The cart does not hold stock. Checkout reserves it.
- Setting an item's quantity also accepts its new price.

## Inventory

- `available` can be sold now. `reserved` is held for orders that are not paid yet.
- `changeStock` is the only function that changes stock. It checks and updates in one atomic operation, so stock cannot go negative.
- Each change and its movement record are saved in one transaction, so the history always adds up to the current stock.

| Event | Available | Reserved | Movement |
|---|---|---|---|
| Staff adjustment | ±n | | `adjustment` |
| Checkout | −n | +n | `reservation` |
| Cancelled, failed or expired | +n | −n | `release` |
| Paid | | −n | `sale` |
| Paid order cancelled | +n | | `return` |

## Customers and users

- `users` holds the login, name, email and phone. `customers` holds addresses. Registration creates both in one transaction.
- Customers use `/customers/me`, where the ID comes only from the token. Address queries always include the customer's ID.
- Managers and admins can view and edit customers. Only admins can delete them or manage users.
- Disabling an account ends its sessions. An access token already issued works for up to 15 more minutes.
- An admin cannot change their own role or status. Each change also re-checks and locks the acting admin (`lockActiveAdmin`), so two admins cannot disable each other at once.

## Catalog

- New products are inactive. Only active products are public.
- A category with subcategories or active products cannot be deleted. Its inactive products lose their category and need a new one before activation.
- Transactions that depend on a category also write to it (`lockCategory`). Without that write, a delete and an insert could both succeed and leave a product in a missing category (write skew).

## Authentication

1. Login creates a session and returns an access token, plus a refresh token in a cookie.
2. Each refresh replaces the refresh token. Its lifetime is fixed at login.
3. Using an old refresh token deletes the session, which ends that login everywhere.
4. A password reset uses a one-time token and deletes all of the user's sessions in one transaction.

Refresh and reset tokens are stored only as SHA-256 hashes.

Clients must not send two refresh requests at once: the second would look like token theft.

## Phases

| # | Phase | Status |
|---|---|---|
| 1 | Project setup | Done |
| 2 | Authentication and authorization | Done |
| 3 | Products and categories | Done |
| 4 | Customers | Done |
| 5 | Inventory | Done |
| 6 | Cart | Done |
| 7 | Orders | Done |
| 8 | Payments | Done |
| 9 | Redis | Done |
| 10 | Background jobs | Done |
| 11 | Analytics and activity logs | Done |
| 12 | Real-time notifications | Done |
| 13 | API docs and security review | In review |
| 14 | Deployment | |
| 15 | Portfolio and interview preparation | |
