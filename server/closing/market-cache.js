import { groups, bookPath, confirmedCloseBook, marketBook, mergeBooks, sessionTrades, validPrice, validTicker } from '../../shared/marketBook.js';
import { GROUPS } from './model.js';

// Independent of the official valuation. Reuse requests already made by the close.
export function withMarketCache(client) {
  const requests = new Map();
  const fetchGroup = (name, options) => {
    if (!requests.has(name)) requests.set(name, client.fetchGroup(name, options));
    return requests.get(name);
  };
  async function save(store, date, at, open) {
    const data = {};
    const raw = {};
    await Promise.all(groups.map(async group => {
      const spec = GROUPS[group];
      const response = await fetchGroup(group, spec.type === 'fixed_income' ? { fallbackSettlement: '0001' } : undefined)
        .catch(() => null);
      const rows = data[group] = {};
      raw[group] = [];
      for (const row of response?.result ?? []) {
        if (row?.Date !== date || row.currency !== spec.currency || !validTicker(row.symbol)
          || row.operativeForm !== 'C' || row.market !== 'CT' || !['0001','0002'].includes(row.settlPeriod)) continue;
        raw[group].push(row);
        const price = (open ? [row.trade, row.closing_price] : [row.closing_price, row.trade]).find(validPrice);
        if (price) rows[row.symbol] = { price, previousClose: row.previous_close };
      }
    }));
    const next = marketBook(data, at);
    next.trades = sessionTrades(raw, at);
    next.closes = confirmedCloseBook(raw, at);
    if (!Object.keys(next.groups).length) throw new Error('NO_MARKET_QUOTES');
    const current = await store.get(bookPath);
    const book = mergeBooks([JSON.parse(current?.data.payload ?? 'null'), next], at);
    await store.commit([{ path: bookPath, version: current?.version, data: { payload: JSON.stringify(book) } }]);
  }
  return { fetchGroup, save };
}
