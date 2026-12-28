export const ORDER_STATUSES = [
  'pending',
  'confirmed',
  'processing',
  'shipped',
  'delivered',
  'cancelled',
  'payment_failed',
] as const;
export type OrderStatus = (typeof ORDER_STATUSES)[number];

/** Orders that still need work. */
export const OPEN_STATUSES = ['pending', 'confirmed', 'processing', 'shipped'] as const;

type StockEffect = 'none' | 'commit' | 'release' | 'return';

/**
 * Every allowed status change and what it does to stock. A change not listed is invalid.
 * Stock is reserved at checkout, so a pending order holds a reservation. From "confirmed"
 * onwards the stock has been sold.
 */
const TRANSITIONS: Record<OrderStatus, Partial<Record<OrderStatus, StockEffect>>> = {
  pending: { confirmed: 'commit', cancelled: 'release', payment_failed: 'release' },
  confirmed: { processing: 'none', cancelled: 'return' },
  processing: { shipped: 'none', cancelled: 'return' },
  shipped: { delivered: 'none' },
  delivered: {},
  cancelled: {},
  payment_failed: {},
};

/** Returns undefined when the change is not allowed. */
export function getStockEffect(from: OrderStatus, to: OrderStatus): StockEffect | undefined {
  return TRANSITIONS[from][to];
}
