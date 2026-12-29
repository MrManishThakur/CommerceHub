import request from 'supertest';
import { createApp } from '../../src/app';
import { describeChanges } from '../../src/modules/activity-logs/activity.service';
import {
  monthlySalesSchema,
  summarySchema,
  topProductsSchema,
} from '../../src/modules/analytics/analytics.schema';
import { addDays, addMonths } from '../../src/utils/india-time';
import { signAccessToken } from '../../src/utils/tokens';

const app = createApp();
type Role = 'admin' | 'manager' | 'staff' | 'customer';
const get = (path: string, role?: Role) => {
  const req = request(app).get(`/api/v1${path}`);
  return role
    ? req.set('Authorization', `Bearer ${signAccessToken({ id: 'a'.repeat(24), role })}`)
    : req;
};

describe('permissions', () => {
  it.each(['summary', 'monthly-sales', 'top-products'])('%s is for staff only', async (report) => {
    await get(`/analytics/${report}`).expect(401);
    await get(`/analytics/${report}`, 'customer').expect(403);
  });

  it('shows activity logs to admins only', async () => {
    await get('/activity-logs').expect(401);
    for (const role of ['customer', 'staff', 'manager'] as const) {
      await get('/activity-logs', role).expect(403);
    }
  });
});

describe('invalid input', () => {
  it.each([
    '/analytics/summary?from=2026-02-30',
    '/analytics/summary?from=01-02-2026',
    '/analytics/summary?from=1999-01-01&to=1999-01-02',
    '/analytics/summary?from=2026-02-02&to=2026-02-01',
    '/analytics/summary?from=2025-01-01&to=2026-01-02',
    '/analytics/monthly-sales?from=2026-13',
    '/analytics/monthly-sales?from=2026-02&to=2026-01',
    '/analytics/monthly-sales?from=2023-01&to=2026-01',
    '/analytics/top-products?limit=51',
    '/analytics/top-products?from=2026-01-01&from=2026-01-02',
    '/activity-logs?action=everything',
    '/activity-logs?actorId=1',
    '/activity-logs?from=2026-02-02&to=2026-02-01',
  ])('rejects %s', async (path) => {
    await get(path, 'admin').expect(400);
  });
});

describe('default dates', () => {
  // 1 March 2026, 00:30 in India, but still February in UTC.
  beforeEach(() => jest.useFakeTimers({ now: new Date('2026-02-28T19:00:00Z') }));
  afterEach(() => jest.useRealTimers());

  it('uses the last 30 days or 12 months in India', () => {
    expect(summarySchema.parse({})).toEqual({ from: '2026-01-31', to: '2026-03-01' });
    expect(topProductsSchema.parse({ to: '2026-01-30' })).toEqual({
      from: '2026-01-01',
      to: '2026-01-30',
      limit: 10,
    });
    expect(monthlySalesSchema.parse({})).toEqual({ from: '2025-04', to: '2026-03' });
  });

  it('accepts exactly 366 days and 36 months', () => {
    summarySchema.parse({ from: '2024-01-01', to: '2024-12-31' }); // a leap year
    monthlySalesSchema.parse({ from: '2024-01', to: '2026-12' });
  });
});

it('calculates with calendar dates', () => {
  expect(addDays('2026-01-31', 1)).toBe('2026-02-01');
  expect(addDays('2026-03-01', -1)).toBe('2026-02-28');
  expect(addMonths('2026-12', 1)).toBe('2027-01');
  expect(addMonths('2026-01', -11)).toBe('2025-02');
});

it('describes changes without personal values', () => {
  const before = { price: 1, name: 'Asha', phone: null as string | null, stock: 5 };
  const after = { price: 2, name: 'Asha', phone: '+919876543210', stock: 6 };
  const fields = { show: ['price'], hide: ['name', 'phone'] } as const;
  const options = { show: [...fields.show], hide: [...fields.hide] };
  expect(describeChanges(before, after, options)).toEqual({
    price: { from: 1, to: 2 },
    phone: 'changed',
  });
  expect(describeChanges(before, { ...before }, options)).toBeNull();
});
