import { remember } from '../../utils/cache';
import { addMonths, getIndiaDayRange } from '../../utils/india-time';
import type { AuthUser } from '../../utils/tokens';
import * as analyticsRepository from './analytics.repository';
import type { DayRange, MonthRange, TopProductsInput } from './analytics.schema';

const TTL_SECONDS = 5 * 60;

/** Staff see how much was sold, but not for how much money. */
const canSeeMoney = ({ role }: AuthUser) => role === 'admin' || role === 'manager';

const toPeriod = ({ from, to }: DayRange) => ({
  start: getIndiaDayRange(from).start,
  end: getIndiaDayRange(to).end,
});

export async function getSummary({ from, to }: DayRange, viewer: AuthUser) {
  const { orders, generatedAt, ...money } = await remember(
    `analytics:summary:${from}:${to}`,
    TTL_SECONDS,
    async () => {
      const period = toPeriod({ from, to });
      const [paid, refunded] = await Promise.all([
        analyticsRepository.sumPaidOrders(period),
        analyticsRepository.sumRefunds(period),
      ]);
      return {
        orders: paid.count,
        revenuePaise: paid.amountPaise,
        averageOrderValuePaise: paid.count ? Math.round(paid.amountPaise / paid.count) : 0,
        refunds: refunded.count,
        refundedPaise: refunded.amountPaise,
        netRevenuePaise: paid.amountPaise - refunded.amountPaise,
        generatedAt: new Date().toISOString(),
      };
    },
  );
  return { from, to, orders, ...(canSeeMoney(viewer) && money), generatedAt };
}

/** Every month in the range is listed, also those without sales. */
export async function getMonthlySales({ from, to }: MonthRange, viewer: AuthUser) {
  const report = await remember(`analytics:monthly:${from}:${to}`, TTL_SECONDS, async () => {
    const { sales, refunds } = await analyticsRepository.sumByMonth({
      start: getIndiaDayRange(`${from}-01`).start,
      end: getIndiaDayRange(`${addMonths(to, 1)}-01`).start,
    });
    const months = [];
    for (let month = from; month <= to; month = addMonths(month, 1)) {
      const revenuePaise = sales.get(month)?.amountPaise ?? 0;
      const refundedPaise = refunds.get(month)?.amountPaise ?? 0;
      months.push({
        month,
        orders: sales.get(month)?.count ?? 0,
        revenuePaise,
        refundedPaise,
        netRevenuePaise: revenuePaise - refundedPaise,
      });
    }
    return { months, generatedAt: new Date().toISOString() };
  });
  if (canSeeMoney(viewer)) return report;
  return { ...report, months: report.months.map(({ month, orders }) => ({ month, orders })) };
}

export async function getTopProducts({ from, to, limit }: TopProductsInput, viewer: AuthUser) {
  const report = await remember(`analytics:top:${from}:${to}:${limit}`, TTL_SECONDS, async () => ({
    products: await analyticsRepository.findTopProducts(toPeriod({ from, to }), limit),
    generatedAt: new Date().toISOString(),
  }));
  const products = canSeeMoney(viewer)
    ? report.products
    : report.products.map(({ revenuePaise: _hidden, ...product }) => product);
  return { from, to, products, generatedAt: report.generatedAt };
}
