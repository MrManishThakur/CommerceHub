import type { Server as HttpServer } from 'node:http';
import { Server, type DefaultEventsMap, type Socket } from 'socket.io';
import { env } from '../config/env';
import { logger } from '../config/logger';
import { createConnectionLimiter } from '../middleware/rate-limit';
import { findUserById } from '../modules/users/user.repository';
import { isStaff, readAccessToken, type AuthUser } from '../utils/tokens';

/** Everything the server can send. Clients cannot send anything: no handler listens. */
interface ServerEvents {
  'order:created': (order: { orderId: string; orderNumber: string; totalPaise: number }) => void;
  'order:status': (change: { orderId: string; orderNumber: string; status: string }) => void;
  'stock:low': (stock: { productId: string; available: number; lowStockThreshold: number }) => void;
}
interface SocketData {
  user: AuthUser;
  expiresAt: Date;
}
type Realtime = Server<DefaultEventsMap, ServerEvents, DefaultEventsMap, SocketData>;
type ClientSocket = Socket<DefaultEventsMap, ServerEvents, DefaultEventsMap, SocketData>;

/** Several tabs and devices are fine. More looks like a broken or hostile client. */
const MAX_CONNECTIONS_PER_USER = 10;
const STAFF_ROOM = 'staff';
const userRoom = (userId: string) => `user:${userId}`;

let io: Realtime | null = null;

/** Runs once per connection. The message of the error is shown to the client. */
async function authenticate(socket: ClientSocket): Promise<void> {
  // Not from the URL, because URLs end up in logs.
  const token: unknown = socket.handshake.auth.token;
  const claims = typeof token === 'string' ? readAccessToken(token) : null;
  // Unlike a request, a connection lives long, so also check the database: the account may
  // have been disabled or given another role since the token was created.
  const user = claims && (await findUserById(claims.user.id));
  if (!user?.isActive) throw new Error('Invalid or expired access token');
  socket.data = { user: { id: user.id, role: user.role }, expiresAt: claims!.expiresAt };
}

function onConnection(socket: ClientSocket): void {
  const { user, expiresAt } = socket.data;
  const connections = socket.nsp.adapter.rooms.get(userRoom(user.id))?.size ?? 0;
  if (connections >= MAX_CONNECTIONS_PER_USER) {
    logger.warn({ userId: user.id }, 'Too many live connections');
    socket.disconnect(true);
    return;
  }
  // The server alone chooses the rooms. There is no way for a client to ask for one.
  void socket.join(userRoom(user.id));
  if (isStaff(user)) void socket.join(STAFF_ROOM);

  const timer = setTimeout(() => socket.disconnect(true), expiresAt.getTime() - Date.now());
  socket.on('disconnect', () => clearTimeout(timer));
}

export function startRealtime(server: HttpServer): void {
  const isAllowed = createConnectionLimiter();
  io = new Server(server, {
    // Runs before anything else, so refused attempts cost no database query.
    allowRequest: (req, callback) => {
      isAllowed(req.socket.remoteAddress ?? '').then(
        (allowed) => callback(null, allowed),
        () => callback('Unavailable', false),
      );
    },
    cors: { origin: env.CORS_ORIGINS },
    serveClient: false,
    connectTimeout: 10_000, // time to log in
    maxHttpBufferSize: 10_000, // clients have nothing large to send
  });
  io.use((socket, next) => {
    authenticate(socket).then(
      () => next(),
      (err: unknown) => {
        logger.debug({ err }, 'Live connection refused');
        next(new Error('Invalid or expired access token'));
      },
    );
  });
  io.on('connection', onConnection);
}

/**
 * Closes every connection. An open one would keep the HTTP server from closing. Clients
 * see a lost connection, so they reconnect by themselves to the next server.
 */
export function stopRealtime(): void {
  io?.engine.close();
  io = null;
}

// Call these with afterCommit(), so nobody hears about a change that was rolled back. In a
// process without connections, such as the separate worker, they do nothing.

export function announceNewOrder(order: Parameters<ServerEvents['order:created']>[0]): void {
  io?.to(STAFF_ROOM).emit('order:created', order);
}

export function announceOrderStatus(
  customerId: string,
  change: Parameters<ServerEvents['order:status']>[0],
): void {
  io?.to([STAFF_ROOM, userRoom(customerId)]).emit('order:status', change);
}

export function announceLowStock(stock: Parameters<ServerEvents['stock:low']>[0]): void {
  io?.to(STAFF_ROOM).emit('stock:low', stock);
}

/** For accounts that were disabled, deleted, or changed role or password. */
export function disconnectUser(userId: string): void {
  io?.in(userRoom(userId)).disconnectSockets(true);
}
