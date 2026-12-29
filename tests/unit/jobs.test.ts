import { processJob } from '../../src/jobs/processor';
import { closeQueue, connectQueue, enqueue } from '../../src/queues/queue';
import {
  formatIndiaDate,
  getIndiaDate,
  getIndiaDayRange,
  getIndiaHour,
  getPreviousIndiaDate,
} from '../../src/utils/india-time';
import { formatRupees } from '../../src/utils/money';

describe('Indian dates', () => {
  it('changes day at 18:30 UTC', () => {
    expect(getIndiaDate(new Date('2026-01-31T18:29:59.999Z'))).toBe('2026-01-31');
    expect(getIndiaDate(new Date('2026-01-31T18:30:00Z'))).toBe('2026-02-01');
  });

  it('knows the hour in India', () => {
    expect(getIndiaHour(new Date('2026-01-31T00:29:59Z'))).toBe(5);
    expect(getIndiaHour(new Date('2026-01-31T00:30:00Z'))).toBe(6);
  });

  it('finds yesterday across a year', () => {
    // 6:00 on 1 January in India is still 31 December in UTC.
    expect(getPreviousIndiaDate(new Date('2026-12-31T00:30:00Z'))).toBe('2026-12-30');
    expect(getPreviousIndiaDate(new Date('2027-01-01T00:30:00Z'))).toBe('2026-12-31');
  });

  it('gives the exact start and end of a day', () => {
    expect(getIndiaDayRange('2026-03-01')).toEqual({
      start: new Date('2026-02-28T18:30:00Z'),
      end: new Date('2026-03-01T18:30:00Z'),
    });
    expect(formatIndiaDate('2026-03-01')).toBe('1 March 2026');
  });
});

it('formats paise as rupees with Indian grouping', () => {
  expect(formatRupees(12_345_678)).toBe('₹1,23,456.78');
  expect(formatRupees(5)).toBe('₹0.05');
});

it('rejects unknown jobs', async () => {
  await expect(processJob('toString', {})).rejects.toThrow('Unknown job');
});

describe('enqueue', () => {
  it('returns false without a queue', async () => {
    expect(await enqueue('send-refund', { orderId: 'x' })).toBe(false);
  });

  it('returns false quickly when Redis cannot be reached', async () => {
    connectQueue({ url: 'redis://127.0.0.1:1' }); // nothing listens on port 1
    const start = Date.now();
    expect(await enqueue('send-refund', { orderId: 'x' })).toBe(false);
    expect(Date.now() - start).toBeLessThan(2_500);
    await closeQueue();
  });
});
