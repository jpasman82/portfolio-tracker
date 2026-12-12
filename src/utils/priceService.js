// src/utils/priceService.js

import { bymaGet } from './bymaService';
import { esMercadoAbierto, esDespuesDelCierre, fechaMercadoKey } from './marketHours';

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

export function getQuoteStatus() {
  return {
    updatedAt: lastBatch?.updatedAt ?? null,
    failed: lastFailure,
    partial: lastBatch?.partial ?? false,
  };
}

export function getPreviousQuotes() {
  if (!lastBatch) return null;
  return { prices: _precios, rows: _priceRows, mep: _mep, cable: _cable, updatedAt: lastBatch.updatedAt };
}

export function quoteNotice() {
  if (!lastFailure && !lastBatch?.partial && !pricesInFlight) return '';
  const time = lastBatch && new Date(lastBatch.updatedAt).toLocaleString('es-AR', {
    day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit',
  });
  if (lastFailure) return time ? `Falló la actualización de BYMA. Cotizaciones del ${time}.` : 'Cotizaciones de BYMA no disponibles.';
  if (pricesInFlight) return time ? `Actualizando BYMA. Cotizaciones del ${time}.` : '';
  return 'BYMA devolvió cotizaciones parciales.';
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
  return closing || previousClose || trade || bestPurchase;
}

function toMap(items = [], marketOpen) {
  const map = {};
  for (const item of items) {
    const price = referencePrice(item, marketOpen);
    if (item.symbol && price > 0) map[item.symbol] = price;
  }
  return map;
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
    const previousCloseUsd = previousFx && item.previousClose ? item.previousClose / previousFx : null;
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

async function fetchMap(endpoint, marketOpen) {
  try {
    const request = () => bymaGet(endpoint, { signal: AbortSignal.timeout(6500) });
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
    return { prices: toMap(items, marketOpen), meta: toMetaMap(items, marketOpen) };
  } catch (err) {
    console.error(`[priceService] Error en ${endpoint}:`, err.message);
    return { prices: {}, meta: {}, failed: true };
  }
}

function mergeQuoteData(primary, fallback) {
  return {
    prices: { ...fallback.prices, ...primary.prices },
    meta: { ...fallback.meta, ...primary.meta },
  };
}

// ─── API pública ──────────────────────────────────────────────────────────────

export function fetchAllPrices({ force = false } = {}) {
  const now = new Date();
  const session = marketSession(now);
  if (pricesInFlight) {
    if (requestSession === session) return pricesInFlight;
    return pricesInFlight.then(() => fetchAllPrices({ force }));
  }
  // Avoid restarting all eight requests on every tab change during an outage.
  if (!force && !lastBatch && lastFailure && requestSession === session
      && now.getTime() < retryAfterFailure) return Promise.resolve(_precios);
  if (!force && !lastFailure && lastBatch?.session === session) {
    const age = now.getTime() - lastBatch.updatedAt;
    const closed = !esMercadoAbierto(now) && !lastBatch.partial;
    if (age >= 0 && (closed || age < MINUTE)) return Promise.resolve(_precios);
  }

  requestSession = session;
  pricesInFlight = loadPrices(now, session).finally(() => {
    pricesInFlight = null;
    notifyQuotes();
  });
  notifyQuotes();
  return pricesInFlight;
}

async function loadPrices(started, session) {
  const marketOpen = esMercadoAbierto(started);
  const quotes = {};
  // Fetch the main settlement for all groups before spending requests on fallbacks.
  for (const [group, endpoint] of Object.entries(EP)) {
    if (group !== 'acciones') await pause(1000);
    quotes[group] = await fetchMap(endpoint, marketOpen);
  }
  const { acciones: accionesData, cedears: cedearsData } = quotes;
  const bonosARSData = mergeQuoteData(quotes.bonosARS, quotes.bonosARS0001);
  const bonosUSDData = mergeQuoteData(quotes.bonosUSD, quotes.bonosUSD0001);
  const bonosEXTData = mergeQuoteData(quotes.bonosEXT, quotes.bonosEXT0001);

  const arsMap = bonosARSData.prices;
  const usdMap = bonosUSDData.prices;
  const extMap = bonosEXTData.prices;
  const usdBondSymbols = new Set([
    ...Object.keys(usdMap),
    ...Object.keys(extMap),
  ]);

  const prices = {
    ...accionesData.prices,
    ...cedearsData.prices,
    ...arsMap,
    ...usdMap,
    ...extMap,
  };

  if (!Object.keys(prices).length) {
    lastFailure = true;
    retryAfterFailure = Date.now() + 30_000;
    return _precios;
  }

  // MEP   = AL30(ARS) / AL30D(USD)  →  pesos por dólar MEP
  // Cable = AL30(ARS) / AL30C(EXT)  →  pesos por dólar cable
  const al30    = arsMap['AL30'];
  const al30d   = usdMap['AL30D'] ?? usdMap['AL30'];
  const al30c   = extMap['AL30C'] ?? extMap['AL30'];

  console.log('[priceService] AL30:', al30, '| AL30D:', al30d, '| AL30C:', al30c);

  let mep   = (al30 && al30d) ? al30 / al30d : null;
  let cable = (al30 && al30c) ? al30 / al30c : null;

  const al30Prev = bonosARSData.meta['AL30']?.previousClose;
  const al30dPrev = bonosUSDData.meta['AL30D']?.previousClose ?? bonosUSDData.meta['AL30']?.previousClose;
  const previousMep = (al30Prev && al30dPrev) ? al30Prev / al30dPrev : null;

  const accionesUsdMeta = toDollarMetaMap(accionesData.meta, mep, previousMep);
  const cedearsUsdMeta = toDollarMetaMap(cedearsData.meta, mep, previousMep);
  const bonosARSUsdMeta = toDollarMetaMap(bonosARSData.meta, mep, previousMep);

  const priceMeta = {
    ...accionesUsdMeta,
    ...cedearsUsdMeta,
    ...bonosARSUsdMeta,
    ...bonosUSDData.meta,
    ...bonosEXTData.meta,
  };

  const priceRows = [
    ...toPriceRows(accionesUsdMeta, 'Acción'),
    ...toPriceRows(cedearsUsdMeta, 'CEDEAR'),
    ...toPriceRows(bonosARSUsdMeta, 'Bono', 'MEP'),
    ...toPriceRows(bonosUSDData.meta, 'Bono', 'USD'),
    ...toPriceRows(bonosEXTData.meta, 'Bono', 'Cable'),
  ];

  if (mep)   console.log('[priceService] MEP (BYMA):', mep.toFixed(2));
  if (previousMep) console.log('[priceService] MEP cierre (BYMA):', previousMep.toFixed(2));
  if (cable) console.log('[priceService] Cable (BYMA):', cable.toFixed(2));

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

  // Publish prices, FX and metadata together after asynchronous fallbacks finish.
  _precios = prices;
  _usdBondSymbols = usdBondSymbols;
  _mep = mep;
  _cable = cable;
  _priceMeta = priceMeta;
  _priceRows = priceRows;
  lastFailure = false;
  lastBatch = {
    session,
    updatedAt: Date.now(),
    partial: Object.values(quotes).some(group => group.failed) || !mep || !cable,
  };
  return _precios;
}

export function getMepRate()  { return _mep;   }
export function getCclRate()  { return _cable;  }
export function getPriceMeta() { return _priceMeta; }
export function getPriceRows() { return _priceRows; }

export function getBrokerLivePrice(ticker, priceMap, { isUSD = false, mepRate = null } = {}) {
  const t = ticker?.toUpperCase().trim();
  if (!t) return undefined;

  if (!isUSD) return priceMap[t];

  const usdAlias = USD_TICKER_ALIASES[t];
  if (usdAlias && priceMap[usdAlias] !== undefined) return priceMap[usdAlias];

  const livePrice = priceMap[t];
  if (livePrice === undefined) return undefined;

  if (_usdBondSymbols.has(t)) return livePrice;
  return mepRate > 0 ? livePrice / mepRate : livePrice;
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
