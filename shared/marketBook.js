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

// Keep actual executions apart from book bids, carried prices and confirmed
// closes. "at" is the capture time, never an inferred execution timestamp.
const art = new Intl.DateTimeFormat('sv-SE', { timeZone: 'America/Argentina/Buenos_Aires' });
const trading = day => ['TRADING', 'LIMITED_WITH_TRADING'].includes(classifyBymaDate(day).state);
export function sessionTrades(data, at) {
  const day = art.format(at);
  const batch = {};
  if (!trading(day) || at < Date.parse(day + 'T10:30:00-03:00')) return marketBook(batch, at);
  for (const group of groups) {
    const currency = group === 'bonosUSD' ? 'USD' : group === 'bonosEXT' ? 'EXT' : 'ARS';
    for (const row of data[group] ?? []) {
      if (row.Date !== day || !validTicker(row.symbol) || !validPrice(row.trade)
        || !Number.isSafeInteger(row.trades) || row.trades <= 0 || row.currency !== currency
        || row.operativeForm !== 'C' || row.market !== 'CT' || row.settlPeriod !== '0002') continue;
      (batch[group] ??= {})[row.symbol] = { price: row.trade, previousClose: Number(row.previous_close) };
    }
  }
  // As with closes, pair both FX legs within a single provider batch.
  return marketBook(batch, at);
}

export function mergeBooks(books, now = Date.now()) {
  const latest = mergeRows(books, now);
  const closes = mergeRows(books.map(book => book?.closes), now, true);
  if (closes.at) latest.closes = closes;
  const trades = mergeRows(books.map(book => book?.trades), now);
  if (trades.at) latest.trades = trades;
  return latest;
}

// Only a verified execution from the latest completed session may take
// precedence over a prior close. A same-session close always wins.
export function selectClosedBook(book, now = Date.now()) {
  const { closes, trades } = book;
  if (!closes?.at && !trades?.at) return book;
  const today = art.format(now);
  let session;
  try {
    session = trading(today) && now >= Date.parse(today + 'T17:00:00-03:00')
      ? today : previousTradingSession(today);
  } catch { /* Unknown calendar. Keep confirmed references. */ }
  const cutoff = Date.parse(session + 'T17:00:00-03:00');
  function select(reference, close, trade) {
    if (trade && art.format(trade.at) === session && (!close || close.at < cutoff)) {
      return { ...trade, source: 'trade' };
    }
    return close ?? reference;
  }
  const result = { ...book, groups: {}, at: 0 };
  for (const group of groups) {
    const rows = result.groups[group] = { ...book.groups[group], ...closes?.groups[group] };
    for (const [ticker, trade] of Object.entries(trades?.groups[group] ?? {})) {
      const row = select(rows[ticker], closes?.groups[group]?.[ticker], trade);
      if (row) rows[ticker] = row;
    }
    for (const row of Object.values(rows)) result.at = Math.max(result.at, row.at);
  }
  for (const key of ['mep', 'cable']) {
    const row = select(book[key], closes?.[key], trades?.[key]);
    if (row) {
      result[key] = row;
      result.at = Math.max(result.at, row.at);
    }
  }
  return result;
}
