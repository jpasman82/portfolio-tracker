// Each observation keeps its own timestamp. FX legs are paired BEFORE merging batches.
export const groups = ['acciones', 'cedears', 'bonosARS', 'bonosUSD', 'bonosEXT'];
export const bookPath = 'portfolioDailySnapshots/market/quotes/latest';
export const validPrice = n => Number.isFinite(n) && n > 0;
export const validTicker = t => typeof t === 'string' && /^[A-Z0-9][A-Z0-9.-]{0,24}$/.test(t);

export function marketBook(data, at) {
  const book = { groups: {} };
  for (const group of groups) {
    const entries = Object.entries(data[group] ?? {}).filter(([ticker, row]) => validTicker(ticker) && validPrice(row.price));
    if (entries.length) book.groups[group] = Object.fromEntries(entries.map(([ticker, row]) =>
      [ticker, { price: row.price, previousClose: row.previousClose || 0, at }]));
  }
  const ars = data.bonosARS?.AL30;
  for (const [key, usd] of [['mep', data.bonosUSD?.AL30D ?? data.bonosUSD?.AL30],
    ['cable', data.bonosEXT?.AL30C ?? data.bonosEXT?.AL30]]) {
    if (validPrice(ars?.price) && validPrice(usd?.price)) {
      book[key] = { at, price: ars.price / usd.price,
        previousClose: validPrice(ars.previousClose) && validPrice(usd.previousClose) ? ars.previousClose / usd.previousClose : 0 };
    }
  }
  return book;
}

export function mergeBooks(books, now = Date.now()) {
  const result = { groups: {}, at: 0 };
  function add(target, key, row) {
    if (!validPrice(row?.price) || !Number.isFinite(row.at) || row.at > now + 60000
      || row.at < now - 7 * 86400000 || row.at < (target[key]?.at ?? 0)) return;
    const previousClose = validPrice(row.previousClose) ? row.previousClose : 0;
    const change = previousClose ? row.price - previousClose : null;
    target[key] = { price: row.price, at: row.at, previousClose, change,
      changePercent: previousClose ? change / previousClose * 100 : null };
    result.at = Math.max(result.at, row.at);
  }
  for (const book of books) {
    for (const group of groups) {
      const target = result.groups[group] ??= {};
      for (const [ticker, row] of Object.entries(book?.groups?.[group] ?? {})) {
        if (validTicker(ticker)) add(target, ticker, row);
      }
    }
    for (const key of ['mep','cable']) add(result, key, book?.[key]);
  }
  return result;
}
