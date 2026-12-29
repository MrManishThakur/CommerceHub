import { z } from 'zod';
import { ACTIVITY_ACTIONS } from '../modules/activity-logs/activity.model';
import { MOVEMENT_TYPES } from '../modules/inventory/inventory.model';
import { ORDER_STATUSES } from '../modules/orders/order.status';
import { PAYMENT_STATUSES } from '../modules/payments/payment.model';
import { ROLES } from '../modules/users/user.model';
import { objectIdSchema as id } from '../utils/validation';

/** What the API returns. Strict, and the integration tests check every response against it. */
const count = z.number().int().min(0);
const paise = z.number().int().meta({ description: 'Whole paise: 49900 is ₹499.00' });
const time = z.iso.datetime();

export const user = z
  .strictObject({ id, name: z.string(), email: z.string(), role: z.enum(ROLES) })
  .meta({ id: 'User' });

export const userDetails = z
  .strictObject({
    ...user.shape,
    phone: z.string().nullable(),
    isActive: z.boolean(),
    createdAt: time,
  })
  .meta({ id: 'UserDetails' });

const postalAddress = {
  fullName: z.string(),
  phone: z.string(),
  line1: z.string(),
  line2: z.string(),
  city: z.string(),
  state: z.string(),
  postalCode: z.string(),
  country: z.string(),
};
export const address = z
  .strictObject({ id, ...postalAddress, isDefault: z.boolean() })
  .meta({ id: 'Address' });

export const customerSummary = userDetails.omit({ role: true }).meta({ id: 'CustomerSummary' });
export const customer = customerSummary
  .extend({ addresses: z.array(address) })
  .meta({ id: 'Customer' });

const categoryFields = { id, name: z.string(), slug: z.string(), parentId: id.nullable() };
export const category = z.strictObject(categoryFields).meta({ id: 'Category' });
export const categoryNode: z.ZodType = z
  .strictObject({
    ...categoryFields,
    get children() {
      return z.array(categoryNode);
    },
  })
  .meta({ id: 'CategoryNode' });

export const product = z
  .strictObject({
    id,
    name: z.string(),
    slug: z.string(),
    sku: z.string(),
    description: z.string(),
    pricePaise: paise,
    categoryId: id.nullable(),
    isActive: z.boolean(),
    createdAt: time,
    updatedAt: time,
  })
  .meta({ id: 'Product' });

export const inventory = z
  .strictObject({
    productId: id,
    available: count,
    reserved: count,
    lowStockThreshold: count,
    isLowStock: z.boolean(),
    updatedAt: time,
  })
  .meta({ id: 'Inventory' });

export const movement = z
  .strictObject({
    id,
    type: z.enum(MOVEMENT_TYPES),
    availableChange: z.number().int(),
    reservedChange: z.number().int(),
    availableAfter: count,
    reservedAfter: count,
    reason: z.string().nullable(),
    note: z.string().nullable(),
    actorId: id.nullable(),
    orderId: id.nullable(),
    createdAt: time,
  })
  .meta({ id: 'StockMovement' });

export const lowStockItem = z
  .strictObject({
    productId: id,
    name: z.string(),
    sku: z.string(),
    available: count,
    reserved: count,
    lowStockThreshold: count,
  })
  .meta({ id: 'LowStockItem' });

const cartLine = z.strictObject({
  productId: id,
  name: z.string().nullable(),
  slug: z.string().nullable(),
  sku: z.string().nullable(),
  quantity: count,
  unitPricePaise: paise.nullable(),
  lineTotalPaise: paise.nullable(),
  previousPricePaise: paise.nullable(),
  issue: z.enum(['unavailable', 'out_of_stock', 'insufficient_stock']).nullable(),
  availableQuantity: count.nullable(),
});
export const cart = z
  .strictObject({
    items: z.array(cartLine),
    itemCount: count,
    subtotalPaise: paise,
    canCheckout: z.boolean(),
  })
  .meta({ id: 'Cart' });

export const order = z
  .strictObject({
    id,
    orderNumber: z.string(),
    customerId: id,
    status: z.enum(ORDER_STATUSES),
    items: z.array(
      z.strictObject({
        productId: id,
        name: z.string(),
        sku: z.string(),
        unitPricePaise: paise,
        quantity: count,
        lineTotalPaise: paise,
      }),
    ),
    totalPaise: paise,
    currency: z.string(),
    shippingAddress: z.strictObject(postalAddress),
    statusHistory: z.array(
      z.strictObject({
        status: z.enum(ORDER_STATUSES),
        at: time,
        note: z.string().nullable(),
        actorId: id.nullable().optional().meta({ description: 'Shown to staff only' }),
      }),
    ),
    reservationExpiresAt: time.nullable(),
    createdAt: time,
  })
  .meta({ id: 'Order' });

export const payment = z
  .strictObject({
    orderId: id,
    status: z.enum(PAYMENT_STATUSES),
    amountPaise: paise,
    currency: z.string(),
    razorpayOrderId: z.string(),
    razorpayPaymentId: z.string().nullable(),
    razorpayRefundId: z.string().nullable(),
    lastFailure: z.string().nullable(),
  })
  .meta({ id: 'Payment' });

export const activity = z
  .strictObject({
    id,
    action: z.enum(ACTIVITY_ACTIONS),
    actorId: id.nullable(),
    targetId: id.nullable(),
    details: z.record(z.string(), z.unknown()).nullable(),
    ip: z.string().nullable(),
    createdAt: time,
  })
  .meta({ id: 'Activity' });

// Amounts of money are left out for staff.
export const salesSummary = z
  .strictObject({
    from: z.string(),
    to: z.string(),
    orders: count,
    revenuePaise: paise.optional(),
    averageOrderValuePaise: paise.optional(),
    refunds: count.optional(),
    refundedPaise: paise.optional(),
    netRevenuePaise: paise.optional(),
    generatedAt: time,
  })
  .meta({ id: 'SalesSummary' });

export const monthlySales = z.strictObject({
  months: z.array(
    z.strictObject({
      month: z.string(),
      orders: count,
      revenuePaise: paise.optional(),
      refundedPaise: paise.optional(),
      netRevenuePaise: paise.optional(),
    }),
  ),
  generatedAt: time,
});

export const topProducts = z.strictObject({
  from: z.string(),
  to: z.string(),
  products: z.array(
    z.strictObject({
      productId: id,
      name: z.string(),
      sku: z.string(),
      quantity: count,
      revenuePaise: paise.optional(),
    }),
  ),
  generatedAt: time,
});
