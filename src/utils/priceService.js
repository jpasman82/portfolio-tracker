// src/utils/priceService.js

import { confirmedCloseBook, marketBook, mergeBooks, selectClosedBook, sessionTrades, validPrice } from '../../shared/marketBook.js';
import { bymaGet } from './bymaService';
import { esMercadoAbierto, esDiaHabil, esDespuesDelCierre, fechaMercadoKey } from './marketHours';

// ─── Cache de módulo ──────────────────────────────────────────────────────────
let _precios = {};
let _priceMeta = {};
let _priceRows = [];
let _mep     = null;
let _cable   = null;
let _usdBondSymbols = new Set();
let pricesInFlight = null;
let requestSession = null;
let lastBatch = null;
let savedBook;
let latestBook;
let sessionId = 0;
let backupPending;
const storageKey = 'byma-market-v1';
const argentinaClock = new Intl.DateTimeFormat('en-GB', {
  timeZone: 'America/Argentina/Buenos_Aires', hourCycle: 'h23', hour: '2-digit', minute: '2-digit',
});
export function bymaAvailable(date) {
  const clock = argentinaClock.format(date);
  return esDiaHabil(date) && clock >= '09:40' && clock < '21:00';
}

export function clearQuoteSession() {
  sessionId++;
  savedBook = latestBook = lastBatch = pricesInFlight = backupPending = requestSession = null;
  lastFailure = false;
  _precios = {};
  _priceMeta = {};
  _priceRows = [];
  _mep = _cable = null;
  _usdBondSymbols = new Set();
  notifyQuotes();
}

export function prepareQuotes() {
  if (backupPending) return backupPending;
  if (typeof window === 'undefined' || (lastBatch && (Date.now() - lastBatch.checked < MINUTE || (!lastBatch.backup && bymaAvailable(new Date()))))) return Promise.resolve();
  const id = sessionId;
  try {
    const local = mergeBooks([JSON.parse(localStorage.getItem(storageKey))]);
    if ((local.at || local.closes?.at || local.trades?.at) && !lastBatch) publish(local, { backup: true });
  } catch { /* Storage can be unavailable. */ }
  backupPending = import('./quoteBackup').then(module => module.readQuoteBackup()).then(book => {
    if (id !== sessionId || (lastBatch && !lastBatch.backup && bymaAvailable(new Date()))) return;
    const merged = mergeBooks([book, latestBook]);
    if (merged.at || merged.closes?.at || merged.trades?.at) publish(merged, { backup: true });
  }).catch(() => {}).finally(() => {
    if (id === sessionId) backupPending = null;
  });
  return backupPending;
}

let lastFailure = false;
let retryAfterFailure = 0;
const MINUTE = 60_000;
const listeners = new Set();

export function subscribeToQuotes(listener) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

function notifyQuotes() {
  for (const listener of listeners) listener();
}

function marketSession(date) {
  const phase = esMercadoAbierto(date) ? 'open' : esDespuesDelCierre(date) ? 'close' : 'before';
  return [fechaMercadoKey(date), phase].join('/');
}

export function needsClosingRefresh(date = new Date()) {
  if (!esDespuesDelCierre(date) || !bymaAvailable(date)) return false;
  if (pricesInFlight) return false;
  if (lastBatch?.session !== marketSession(date)) return true;
  return Boolean((lastBatch.awaitingClose || lastBatch.partial || lastFailure) && date.getTime() - lastBatch.checked >= 5 * MINUTE);
}

export function getQuoteStatus() {
  return {
    updatedAt: lastBatch?.updatedAt ?? null,
    failed: lastFailure,
    backup: Boolean(lastBatch && (lastBatch.backup || lastBatch.closed || lastFailure || !esMercadoAbierto(new Date()))),
    closed: !esMercadoAbierto(new Date()),
    mepClose: savedBook?.mep?.source === 'close',
    mepAt: savedBook?.mep?.at,
    partial: lastBatch?.partial ?? false,
  };
}

export function getPreviousQuotes() {
  if (!lastBatch) return null;
  return { backup: lastBatch.backup || lastBatch.closed || lastFailure || !esMercadoAbierto(new Date()), prices: _precios, rows: _priceRows, mep: _mep, cable: _cable, updatedAt: lastBatch.updatedAt };
}

export function quoteNotice() {
  if (!esMercadoAbierto(new Date()) && _priceRows.some(row => row.source === 'trade')) {
    return 'Mercado cerrado · Últimas operaciones donde falta el cierre';
  }
  if (!esMercadoAbierto(new Date()) && savedBook?.closes?.at) {
    const closeDate = new Date(savedBook.closes.at).toLocaleDateString('es-AR', {
      timeZone: 'America/Argentina/Buenos_Aires', day: '2-digit', month: '2-digit',
    });
    const references = Object.values(savedBook.groups).some(group => Object.values(group).some(row => row.source !== 'close' || row.at < savedBook.closes.at));
    return `Mercado cerrado · Último cierre disponible (${closeDate})${references ? ' · Algunas especies conservan referencias anteriores' : ''}`;
  }
  if (!lastFailure && !lastBatch?.partial && !pricesInFlight && !lastBatch?.backup && esMercadoAbierto(new Date())) return '';
  const time = lastBatch && new Date(lastBatch.updatedAt).toLocaleString('es-AR', {
    timeZone: 'America/Argentina/Buenos_Aires', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit',
  });
  if (!esMercadoAbierto(new Date()) && (time || lastFailure)) return time
    ? `BYMA fuera de horario · Referencias guardadas hasta el ${time} (AR)`
    : 'BYMA fuera de horario · Sin cotizaciones guardadas.';
  if (lastBatch?.backup && time && !lastFailure) return `Referencias guardadas hasta el ${time} (AR)`;
  if (lastFailure) return time ? `Falló la actualización de BYMA. Cotizaciones del ${time}.` : 'Cotizaciones de BYMA no disponibles.';
  if (pricesInFlight) return time ? `Actualizando BYMA. Cotizaciones del ${time}.` : '';
  return lastBatch?.partial ? 'Cotizaciones parciales · Se conservan referencias anteriores.' : '';
}

const pause = (milliseconds) => new Promise((resolve) => setTimeout(resolve, milliseconds));

// ─── Endpoints ────────────────────────────────────────────────────────────────
const BASE = '/snapshot/v1';

const EP = {
  acciones:  `${BASE}/equity?group=ACCIONES&operativeForm=CONTADO&currency=ARS&settlPeriod=0002`,
  cedears:   `${BASE}/equity?group=CEDEARS&operativeForm=CONTADO&currency=ARS&settlPeriod=0002`,
  bonosARS:  `${BASE}/fixed_income?group=TITULOSPUBLICOS&market=PPT&operativeForm=CONTADO&currency=ARS&settlPeriod=0002`,
  bonosUSD:  `${BASE}/fixed_income?group=TITULOSPUBLICOS&market=PPT&operativeForm=CONTADO&currency=USD&settlPeriod=0002`,
  bonosEXT:  `${BASE}/fixed_income?group=TITULOSPUBLICOS&market=PPT&operativeForm=CONTADO&currency=EXT&settlPeriod=0002`,
  bonosARS0001: `${BASE}/fixed_income?group=TITULOSPUBLICOS&market=PPT&operativeForm=CONTADO&currency=ARS&settlPeriod=0001`,
  bonosUSD0001: `${BASE}/fixed_income?group=TITULOSPUBLICOS&market=PPT&operativeForm=CONTADO&currency=USD&settlPeriod=0001`,
  bonosEXT0001: `${BASE}/fixed_income?group=TITULOSPUBLICOS&market=PPT&operativeForm=CONTADO&currency=EXT&settlPeriod=0001`,
};

const USD_TICKER_ALIASES = {
  CO26: 'CO26D',
  TFU27: 'TU27D',
};

// ─── Helpers ──────────────────────────────────────────────────────────────────

function positivePrice(value) {
  const price = Number(value);
  return Number.isFinite(price) && price > 0 ? price : 0;
}

function referencePrice(item, marketOpen) {
  const trade = positivePrice(item.trade);
  const closing = positivePrice(item.closing_price);
  const previousClose = positivePrice(item.previous_close);
  const bestPurchase = positivePrice(item.best_purchase_price);

  // BYMA's `trade` can differ from the official close after the session ends.
  if (marketOpen && trade) return trade;
  // Dated executions are selected separately after checking the session and count.
  if (!marketOpen && item.Date) return closing || previousClose;
  return closing || previousClose || trade || bestPurchase;
}

function toMetaMap(items = [], marketOpen) {
  const map = {};
  for (const item of items) {
    const price = referencePrice(item, marketOpen);
    const previousClose = positivePrice(item.previous_close);
    if (!item.symbol || price <= 0) continue;

    map[item.symbol] = {
      price,
      previousClose,
      change: previousClose > 0 ? price - previousClose : null,
      changePercent: previousClose > 0 ? ((price - previousClose) / previousClose) * 100 : null,
    };
  }
  return map;
}

function toDollarMetaMap(meta = {}, currentFx, previousFx) {
  const map = {};
  for (const [symbol, item] of Object.entries(meta)) {
    const priceUsd = currentFx ? item.price / currentFx : null;
    const sameSession = item.at === savedBook.mep?.at || (item.source && savedBook.mep?.source
      && fechaMercadoKey(new Date(item.at)) === fechaMercadoKey(new Date(savedBook.mep.at)));
    const previousCloseUsd = previousFx && sameSession && item.previousClose ? item.previousClose / previousFx : null;
    const hasUsdComparison = priceUsd !== null && previousCloseUsd !== null;

    map[symbol] = {
      ...item,
      priceUsd,
      previousCloseUsd,
      changeUsd: hasUsdComparison ? priceUsd - previousCloseUsd : null,
      changePercent: hasUsdComparison ? ((priceUsd - previousCloseUsd) / previousCloseUsd) * 100 : item.changePercent,
      variationCurrency: hasUsdComparison ? 'USD' : 'ARS',
    };
  }
  return map;
}

function toPriceRows(meta = {}, type, market = 'USD') {
  return Object.entries(meta)
    .map(([ticker, item]) => ({
      ticker,
      updatedAt: item.at,
      source: item.source,
      type,
      market,
      priceUsd: item.priceUsd === undefined ? item.price : item.priceUsd,
      previousCloseUsd: item.previousCloseUsd === undefined ? item.previousClose : item.previousCloseUsd,
      changeUsd: item.changeUsd === undefined ? item.change : item.changeUsd,
      priceArs: item.priceUsd === undefined ? null : item.price,
      changePercent: item.changePercent,
      variationCurrency: item.variationCurrency ?? 'USD',
    }))
    .filter((row) => row.ticker && (row.priceUsd > 0 || row.priceArs > 0));
}

async function fetchMap(endpoint, marketOpen, requestQuote) {
  try {
    const request = () => requestQuote(endpoint);
    const data = await request().catch(async (error) => {
      if (error.status !== 429) throw error;
      const header = error.retryAfter;
      const milliseconds = header == null ? 5000
        : /^\d+$/.test(header) ? Number(header) * 1000 : Date.parse(header) - Date.now();
      const wait = Number.isFinite(milliseconds) ? Math.max(1000, milliseconds) : 5000;
      if (wait > 8000) throw error;
      await pause(wait);
      return request();
    });
    const items = data?.result ?? [];
    return { meta: toMetaMap(items, marketOpen), items };
  } catch (err) {
    console.error(`[priceService] Error en ${endpoint}:`, err.message);
    return { meta: {}, failed: true };
  }
}

function mergeQuoteData(primary, fallback) {
  return {
    meta: { ...fallback.meta, ...primary.meta },
    items: [...(fallback.items ?? []), ...(primary.items ?? [])],
  };
}

// ─── API pública ──────────────────────────────────────────────────────────────

export function fetchAllPrices({ force = false } = {}) {
  const now = new Date();
  const session = marketSession(now);
  if (!esMercadoAbierto(now) && latestBook && !lastBatch?.closed) publish(latestBook, { backup: true });
  const backup = prepareQuotes();
  if (!bymaAvailable(now)) {
    return backup.then(() => {
      lastFailure = !lastBatch;
      notifyQuotes();
      return _precios;
    });
  }
  if (pricesInFlight) {
    if (requestSession === session) return pricesInFlight;
    return pricesInFlight.then(() => fetchAllPrices({ force }));
  }
  // Avoid restarting all eight requests on every tab change during an outage.
  if (!force && (!lastBatch || lastBatch.backup) && lastFailure && requestSession === session
      && now.getTime() < retryAfterFailure) return Promise.resolve(_precios);
  if (!force && !lastFailure && lastBatch?.session === session) {
    const age = now.getTime() - lastBatch.checked;
    const closed = !esMercadoAbierto(now) && !lastBatch.partial;
    if (age >= 0 && (closed && !lastBatch.awaitingClose || age < (closed ? 5 * MINUTE : MINUTE))) return Promise.resolve(_precios);
  }

  requestSession = session;
  const id = sessionId;
  pricesInFlight = loadPrices(now, session, backup, id).finally(() => {
    if (sessionId !== id) return;
    pricesInFlight = null;
    notifyQuotes();
  });
  notifyQuotes();
  return pricesInFlight;
}

async function loadPrices(started, session, backup, id) {
  const marketOpen = esMercadoAbierto(started);
  const quotes = {};
  // Keep requests serial and at least one second apart, including retries.
  // Count time spent waiting on the network towards that interval.
  let nextStart = 0;
  const requestQuote = async endpoint => {
    const wait = nextStart - Date.now();
    if (wait > 0) await pause(wait);
    if (id !== sessionId) throw new Error('Sesión finalizada');
    nextStart = Date.now() + 1000;
    return bymaGet(endpoint, { signal: AbortSignal.timeout(6500) });
  };
  for (const [group, endpoint] of Object.entries(EP)) {
    if (id !== sessionId) return {};
    quotes[group] = await fetchMap(endpoint, marketOpen, requestQuote);
  }
  const { acciones: accionesData, cedears: cedearsData } = quotes;
  const bonosARSData = mergeQuoteData(quotes.bonosARS, quotes.bonosARS0001);
  const bonosUSDData = mergeQuoteData(quotes.bonosUSD, quotes.bonosUSD0001);
  const bonosEXTData = mergeQuoteData(quotes.bonosEXT, quotes.bonosEXT0001);

  const at = Date.now();
  const batch = marketBook({ acciones: accionesData.meta, cedears: cedearsData.meta,
    bonosARS: bonosARSData.meta, bonosUSD: bonosUSDData.meta, bonosEXT: bonosEXTData.meta }, at);
  const raw = { acciones: accionesData.items, cedears: cedearsData.items,
    bonosARS: bonosARSData.items, bonosUSD: bonosUSDData.items, bonosEXT: bonosEXTData.items };
  batch.closes = confirmedCloseBook(raw, started.getTime());
  batch.trades = sessionTrades(raw, at);
  if (!Object.keys(batch.groups).length && !Object.keys(batch.trades.groups).length) {
    await backup;
    if (sessionId !== id) return {};
    if (!marketOpen && latestBook && !lastBatch?.closed) publish(latestBook, { backup: true });
    lastFailure = true;
    retryAfterFailure = Date.now() + 30_000;
    return _precios;
  }
  let mep = batch.mep?.price;
  let cable = batch.cable?.price;
  if (!mep || !cable) {
    console.warn('[priceService] MEP/Cable incompletos desde BYMA — consultando dolarapi.com...');
    try {
      const [resMep, resCable] = await Promise.all([
        mep   ? Promise.resolve(null) : fetch('https://dolarapi.com/v1/dolares/bolsa', { signal: AbortSignal.timeout(6500) }),
        cable ? Promise.resolve(null) : fetch('https://dolarapi.com/v1/dolares/contadoconliqui', { signal: AbortSignal.timeout(6500) }),
      ]);
      if (resMep) {
        const d = await resMep.json();
        mep = d.venta ?? d.compra ?? null;
        if (mep) console.log('[priceService] MEP (dolarapi):', mep.toFixed(2));
      }
      if (resCable) {
        const d = await resCable.json();
        cable = d.venta ?? d.compra ?? null;
        if (cable) console.log('[priceService] Cable (dolarapi):', cable.toFixed(2));
      }
    } catch (e) {
      console.warn('[priceService] Fallback dolarapi falló:', e.message);
    }
  }

  if (!marketOpen) await backup;
  if (sessionId !== id) return {};
  if (!batch.mep && validPrice(Number(mep))) batch.mep = { price: Number(mep), at };
  if (!batch.cable && validPrice(Number(cable))) batch.cable = { price: Number(cable), at };
  // Persist only market data locally, never user holdings or daily valuations.
  try {
    const publicBook = mergeBooks([JSON.parse(localStorage.getItem(storageKey)), batch]);
    localStorage.setItem(storageKey, JSON.stringify(publicBook));
  } catch { /* Optional browser storage. */ }
  const merged = mergeBooks([latestBook, batch]);
  const retained = Object.values(merged.groups).some(group => Object.values(group).some(row => row.at < at));
  const datedRows = Object.values(quotes).flatMap(group => group.items ?? []).filter(row => row.Date);
  const currentDate = fechaMercadoKey(started);
  const awaitingClose = esDespuesDelCierre(started) && datedRows.length > 0 &&
    (batch.closes.at < Date.parse(currentDate + 'T17:00:00-03:00') ||
      datedRows.some(row => row.Date === currentDate && positivePrice(row.trade) && !positivePrice(row.closing_price)));
  publish(merged, { session, awaitingClose, partial: retained || Object.values(quotes).some(group => group.failed) || !batch.mep || !batch.cable });
  return _precios;
}

function publish(book, status) {
  latestBook = book;
  const closed = !esMercadoAbierto(new Date());
  if (closed) book = selectClosedBook(book);
  savedBook = book;
  const { acciones, cedears, bonosARS, bonosUSD, bonosEXT } = book.groups;
  _mep = book.mep?.price ?? null;
  _cable = book.cable?.price ?? null;
  const convert = meta => toDollarMetaMap(meta, _mep, book.mep?.previousClose);
  const rows = [[convert(acciones), 'Acción'], [convert(cedears), 'CEDEAR'],
    [convert(bonosARS), 'Bono', 'MEP'], [bonosUSD, 'Bono', 'USD'], [bonosEXT, 'Bono', 'Cable']];
  _priceMeta = Object.assign({}, ...rows.map(([meta]) => meta));
  _precios = Object.fromEntries(Object.entries(_priceMeta).map(([ticker, row]) => [ticker, row.price]));
  _priceRows = rows.flatMap(args => toPriceRows(...args));
  _usdBondSymbols = new Set([...Object.keys(bonosUSD), ...Object.keys(bonosEXT)]);
  lastFailure = false;
  const pendingTrade = closed && _priceRows.some(row => row.source === 'trade');
  lastBatch = { ...status, closed, awaitingClose: status.awaitingClose || pendingTrade, updatedAt: book.at, checked: Date.now() };
  notifyQuotes();
}

export function getMepRate()  { return _mep;   }
export function getCclRate()  { return _cable;  }
export function getPriceMeta() { return _priceMeta; }
export function getPriceRows() { return _priceRows; }
export function getBrokerPriceMeta(ticker, isUSD = false) {
  const alias = isUSD && USD_TICKER_ALIASES[ticker];
  return (alias && _priceMeta[alias]) || _priceMeta[ticker];
}

export function getBrokerLivePrice(ticker, priceMap, { isUSD = false, mepRate = null } = {}) {
  const t = ticker?.toUpperCase().trim();
  if (!t) return undefined;

  if (!isUSD) return priceMap[t];

  const usdAlias = USD_TICKER_ALIASES[t];
  if (usdAlias && priceMap[usdAlias] !== undefined) return priceMap[usdAlias];

  const livePrice = priceMap[t];
  if (livePrice === undefined) return undefined;

  if (_usdBondSymbols.has(t)) return livePrice;
  return mepRate > 0 ? livePrice / mepRate : undefined;
}

export function isBondTicker(ticker) {
  if (!ticker) return false;
  const normalized = ticker.trim().toUpperCase();
  // BPA11 is a CEDEAR (BTG Pactual), despite matching the bond ticker shape.
  if (normalized === 'BPA11') return false;
  return /^[A-Z]{2,3}\d{2}[A-Z]?$/i.test(normalized);
}

export async function fetchPreciosYDolares(options) {
  const precios = await fetchAllPrices(options);
  return { precios, mep: _mep, cable: _cable };
}
