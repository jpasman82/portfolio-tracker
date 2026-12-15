import { classifyBymaDate, previousTradingSession } from '../server/closing/calendar.js';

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

function mergeRows(books, now, keepCloses = false) {
  const result = { groups: {}, at: 0 };
  function add(target, key, row) {
    if (!validPrice(row?.price) || !Number.isFinite(row.at) || row.at > now + 60000
      || (!keepCloses && row.at < now - 7 * 86400000) || row.at < (target[key]?.at ?? 0)) return;
    const previousClose = validPrice(row.previousClose) ? row.previousClose : 0;
    const change = previousClose ? row.price - previousClose : null;
    target[key] = { price: row.price, at: row.at, previousClose, change,
      changePercent: previousClose ? change / previousClose * 100 : null, ...(keepCloses ? { source: 'close' } : {}) };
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

// Store confirmed closes independently of the reception time of live quotes.
// Only provider-dated closing_price / previous_close observations qualify.
export function confirmedCloseBook(data, now = Date.now()) {
  const byDate = new Map();
  function add(date, group, ticker, price, previousClose = 0) {
    const at = Date.parse(date + 'T17:00:00-03:00');
    if (!validPrice(price) || !Number.isFinite(at) || at > now) return;
    const batch = byDate.get(at) ?? {};
    (batch[group] ??= {})[ticker] = { price, previousClose };
    byDate.set(at, batch);
  }
  for (const group of groups) {
    for (const row of data[group] ?? []) {
      if (!validTicker(row.symbol) || !Number.isFinite(Date.parse(row.Date + 'T12:00:00Z')) || !['TRADING', 'LIMITED_WITH_TRADING'].includes(classifyBymaDate(row.Date).state)) continue;
      // A same-day closing price must never be accepted before 17:00 ART.
      add(row.Date, group, row.symbol, Number(row.closing_price), Number(row.previous_close));
      try {
        add(previousTradingSession(row.Date), group, row.symbol, Number(row.previous_close));
      } catch { /* Outside the verified calendar: do not invent a date. */ }
    }
  }
  return mergeRows([...byDate].map(([at, data]) => marketBook(data, at)), now, true);
}

export function mergeBooks(books, now = Date.now()) {
  const latest = mergeRows(books, now);
  const closes = mergeRows(books.map(book => book?.closes), now, true);
  if (closes.at) latest.closes = closes;
  return latest;
}

// For a closed session, prefer the most recent confirmed close per instrument,
// not the most recent request (which may have been intraday).
export function selectClosedBook(book) {
  const closes = book?.closes;
  if (!closes?.at) return book;
  const result = { ...book, groups: {}, at: 0 };
  for (const group of groups) {
    result.groups[group] = { ...book.groups[group], ...closes.groups[group] };
    for (const row of Object.values(result.groups[group])) result.at = Math.max(result.at, row.at);
  }
  for (const key of ['mep', 'cable']) {
    if (closes[key]) result[key] = closes[key];
    if (result[key]) result.at = Math.max(result.at, result[key].at);
  }
  return result;
}
