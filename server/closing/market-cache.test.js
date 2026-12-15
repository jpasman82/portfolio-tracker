import { expect, it, vi } from 'vitest';
import { withMarketCache } from './market-cache.js';
import { mergeBooks, marketBook, selectClosedBook, sessionTrades } from '../../shared/marketBook.js';

it('keeps dated quotes across partial batches without creating a cross-date MEP', () => {
  const now = Date.now();
  const old = marketBook({ cedears: { AMD: { price: 300 } }, bonosARS: { AL30: { price: 90000 } },
    bonosUSD: { AL30D: { price: 60 } } }, now - 86400000);
  const next = marketBook({ bonosARS: { AL30: { price: 99000 } }, cedears: { AMD: { price: 0 } } }, now);
  const merged = mergeBooks([next, old], now);
  expect(merged.mep.price).toBe(1500);
  expect(merged.groups.cedears.AMD.at).toBe(now - 86400000);
  expect(merged.groups.bonosARS.AL30.price).toBe(99000);
  expect(mergeBooks([old], now + 7 * 86400000).at).toBe(0);
});

it('shares upstream requests and rejects wrong dates and currencies', async () => {
  const date = '2026-12-11';
  const row = { symbol: 'IBIT', currency: 'ARS', operativeForm: 'C', market: 'CT', settlPeriod: '0002',
    Date: date, closing_price: 3000, trade: 3500 };
  const fetchGroup = vi.fn(async key => ({ result: key === 'cedears' ? [row, { ...row, symbol: 'AMD', currency: 'USD' },
    { ...row, symbol: 'TSLA', Date: '2026-12-10' }] : [] }));
  const cache = withMarketCache({ fetchGroup });
  await cache.fetchGroup('cedears');
  const store = { get: async () => null, commit: vi.fn() };
  await cache.save(store, date, Date.parse(date + 'T19:00:00-03:00'), false);
  expect(fetchGroup).toHaveBeenCalledTimes(5);
  const book = JSON.parse(store.commit.mock.calls[0][0][0].data.payload);
  expect(Object.keys(book.groups.cedears)).toEqual(['IBIT']);
  expect(book.groups.cedears.IBIT.price).toBe(3000);
  expect(book.closes.groups.cedears.IBIT).toMatchObject({price:3000, source:'close', at:Date.parse(date + 'T17:00:00-03:00')});
});

it('keeps closing prices separate from newer trades in the shared cache and pairs FX by session', async () => {
  const date = '2026-12-14';
  const row = { symbol: 'AMD', currency: 'ARS', operativeForm: 'C', market: 'CT', settlPeriod: '0002',
    Date: date, previous_close: 4500, closing_price: 0, trade: 6000 };
  const fetchGroup = vi.fn(async key => ({ result: key === 'cedears' ? [row] : [] }));
  const cache = withMarketCache({ fetchGroup });
  const store = { get: async () => null, commit: vi.fn() };
  await cache.save(store, date, Date.parse(date + 'T12:00:00-03:00'), true);
  const book = JSON.parse(store.commit.mock.calls[0][0][0].data.payload);
  expect(book.groups.cedears.AMD.price).toBe(6000);
  expect(book.closes.groups.cedears.AMD).toMatchObject({price:4500, at:Date.parse('2026-12-11T17:00:00-03:00')});
  expect(book.closes.mep).toBeUndefined();
});

it('retains Friday executions across the weekend and rejects invalid sessions, counters and mismatched instruments', async () => {
  const date = '2026-12-11';
  const base = { symbol:'AMD', Date:date, market:'CT', operativeForm:'C', settlPeriod:'0002', currency:'ARS',
    trade:6000, trades:25, previous_close:4500, closing_price:0 };
  const at = Date.parse(date + 'T16:40:00-03:00');
  const cache = withMarketCache({ fetchGroup: async group => ({ result:group === 'cedears' ? [base] : [] }) });
  const store = { get:async () => null, commit:vi.fn() };
  await cache.save(store, date, at, true);
  const book = JSON.parse(store.commit.mock.calls[0][0][0].data.payload);
  const select = time => selectClosedBook(mergeBooks([book], Date.parse(time)), Date.parse(time)).groups.cedears.AMD;
  for (const time of ['2026-12-11T17:00:00-03:00', '2026-12-12T12:00:00-03:00', '2026-12-14T10:00:00-03:00']) {
    expect(select(time)).toMatchObject({source:'trade', price:6000, at});
  }
  expect(select('2026-12-14T18:00:00-03:00').source).toBe('close');
  const invalid = [{ trades:0 }, { trades:undefined }, { trade:0 }, { Date:'2026-12-10' },
    { market:'OTHER' }, { currency:'USD' }, { settlPeriod:'0001' }, { operativeForm:'X' }];
  expect(sessionTrades({ cedears:invalid.map(item => ({ ...base, ...item })) }, at).groups).toEqual({});
  const ars = { ...base, symbol:'AL30', trade:90000 };
  const usd = { ...base, symbol:'AL30D', currency:'USD', trade:60 };
  expect(sessionTrades({ bonosARS:[ars], bonosUSD:[usd] }, at).mep.price).toBe(1500);
  expect(sessionTrades({ bonosARS:[ars], bonosUSD:[{...usd, Date:'2026-12-10'}] }, at).mep).toBeUndefined();
});
