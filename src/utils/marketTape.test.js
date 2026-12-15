import { expect, it } from 'vitest';
import { marketTape } from './marketTape.js';
import { confirmedCloseBook, mergeBooks, selectClosedBook } from '../../shared/marketBook.js';

const held = new Set(['AMD', 'GGAL', 'AL30']);
const close = { ticker: 'AMD', type: 'CEDEAR', source: 'close', priceArs: 2200,
  updatedAt: Date.parse('2026-12-14T17:00:00-03:00'), changePercent: null };
const official = (date, price, mep) => ({
  historyType: 'official', date, rates: { mep },
  priceObservations: [{ group: 'cedears', providerSymbol: 'AMD', previousClose: price, status: 'VALID', stale: false }],
});

it('keeps a whole portfolio scrolling when only previous_close is available', () => {
  const at = Date.parse('2026-12-15T17:15:00-03:00');
  const quotes = Array.from({ length: 37 }, (_, i) => ({
    symbol: 'T' + i, Date: '2026-12-15', closing_price: 0, previous_close: 2200,
  }));
  const closes = confirmedCloseBook({ cedears: quotes.slice(0, 20), acciones: quotes.slice(20) }, at);
  const { groups } = selectClosedBook(mergeBooks([{ closes }], at));
  const rows = Object.entries(groups).flatMap(([group, data]) => Object.entries(data).map(([ticker, item]) => ({
    ...item, ticker, type: group === 'cedears' ? 'CEDEAR' : 'Acción', updatedAt: item.at, priceArs: item.price,
  })));
  const items = marketTape(new Set(quotes.map(q => q.symbol)), rows, []);
  expect(items).toHaveLength(37);
  expect(items.every(i => i.change === null && i.dateLabel === '14/12' && i.label.startsWith('$ '))).toBe(true);
});

it('uses consecutive sessions across a weekend with each closing MEP', () => {
  const snapshots = [official('2026-12-11', 2000, 1500), official('2026-12-14', 2200, 1600)];
  expect(marketTape(held, [close], snapshots)[0].change).toBeCloseTo(3.125);
  snapshots[0].estimatedRates = { mep: true };
  expect(marketTape(held, [close], snapshots)[0].label).toBe('+10,00% ARS');
});

it('never substitutes stale, skipped or manual comparisons for a previous session', () => {
  const stale = official('2026-12-11', 2000, 1500);
  stale.priceObservations[0].stale = true;
  for (const previous of [stale, official('2026-12-10', 2000, 1500), { ...official('2026-12-11', 2000, 1500), historyType: 'manual-baseline' }]) {
    expect(marketTape(held, [close], [previous])[0].change).toBeNull();
  }
});

it('preserves live percentages including zero, filters unheld species and bonds, and sorts losers first', () => {
  const live = { ...close, source: undefined, changePercent: 0, variationCurrency: 'USD' };
  const rows = [live, { ...live, ticker: 'AL30', type: 'Bono' }, { ...live, ticker: 'OTHER' },
    { ...live, ticker: 'GGAL', type: 'Acción', changePercent: -2 }];
  expect(marketTape(held, rows, [])).toEqual([
    { ticker: 'GGAL', change: -2, label: '-2,00%', dateLabel: '' },
    { ticker: 'AMD', change: 0, label: '0,00%', dateLabel: '' },
  ]);
});

it('identifies a provisional execution separately from a dated close', () => {
  const trade = { ...close, source:'trade', changePercent:5, variationCurrency:'USD' };
  expect(marketTape(held, [trade], [])[0]).toMatchObject({ label:'+5,00%', dateLabel:'Últ. op. 14/12' });
});
