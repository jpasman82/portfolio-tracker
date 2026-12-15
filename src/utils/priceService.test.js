import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({ bymaGet: vi.fn() }));

vi.mock('./bymaService', () => ({ bymaGet: mocks.bymaGet }));


let fetchAllPrices, getBrokerLivePrice, getPriceMeta, getPriceRows, getQuoteStatus;
let fetchStrategyMarketPrices, strategyLivePrices;

const quote = (symbol, trade, previous_close = trade) => ({ symbol, trade, previous_close });
const settlePrices = async () => {
  const result = fetchAllPrices();
  await vi.runAllTimersAsync();
  return result;
};

beforeEach(async () => {
  vi.resetModules();
  ({ fetchAllPrices, getBrokerLivePrice, getPriceMeta, getPriceRows, getQuoteStatus } = await import('./priceService.js'));
  ({ fetchStrategyMarketPrices, strategyLivePrices } = await import('../features/strategies/strategyMarketPrices.js'));
  vi.useFakeTimers();
  vi.setSystemTime(new Date(2026, 11, 11, 12, 0));
  vi.clearAllMocks();
  vi.stubGlobal('fetch', vi.fn());
  mocks.bymaGet.mockImplementation(async (endpoint) => {
    if (endpoint.includes('currency=ARS&settlPeriod=0002')) {
      return { result: [quote('AL30', 90000), quote('GD30', 88000)] };
    }
    if (endpoint.includes('currency=USD&settlPeriod=0002')) {
      return { result: [quote('AL30D', 60), quote('GD30', 58)] };
    }
    if (endpoint.includes('currency=EXT&settlPeriod=0002')) {
      return { result: [quote('AL30C', 55)] };
    }
    if (endpoint.includes('currency=ARS&settlPeriod=0001')) {
      return { result: [quote('CO26', 0, 5089), quote('GD30', 87000)] };
    }
    if (endpoint.includes('currency=USD&settlPeriod=0001')) {
      return { result: [quote('CO26D', 0, 3.8537), quote('GD30', 57)] };
    }
    return { result: [] };
  });
});

afterEach(() => vi.useRealTimers());

describe('variaciones con referencias MEP incompletas', () => {
  it.each([
    { previousUsd: 60, expectedCurrency: 'USD', expectedPercent: 10, closingUsd: 100 },
    { previousUsd: 0, expectedCurrency: 'ARS', expectedPercent: 10, closingUsd: null },
  ])('muestra la variación de GGAL en $expectedCurrency', async ({ previousUsd, expectedCurrency, expectedPercent, closingUsd }) => {
    mocks.bymaGet.mockImplementation(async (endpoint) => {
      if (endpoint.includes('group=ACCIONES')) return { result: [quote('GGAL', 165000, 150000)] };
      if (endpoint.includes('fixed_income') && endpoint.includes('settlPeriod=0002')) {
        if (endpoint.includes('currency=ARS')) return { result: [quote('AL30', 90000)] };
        if (endpoint.includes('currency=USD')) return { result: [quote('AL30D', 60, previousUsd)] };
        if (endpoint.includes('currency=EXT')) return { result: [quote('AL30C', 55)] };
      }
      return { result: [] };
    });

    await settlePrices();
    expect(getPriceMeta().GGAL).toMatchObject({ variationCurrency: expectedCurrency, changePercent: expectedPercent });
    expect(getPriceRows().find(({ ticker }) => ticker === 'GGAL')).toMatchObject({
      priceUsd: 110, previousCloseUsd: closingUsd, changeUsd: closingUsd === null ? null : 10,
      variationCurrency: expectedCurrency, changePercent: expectedPercent,
    });
  });

  it('preserva el precio y la variación ARS cuando el proveedor rechaza las patas del MEP', async () => {
    mocks.bymaGet.mockImplementation(async (endpoint) => {
      if (endpoint.includes('group=ACCIONES')) return { result: [quote('GGAL', 165000, 150000)] };
      if (endpoint.includes('fixed_income')) throw new Error('[BYMA] 429');
      return { result: [] };
    });
    await settlePrices();
    expect(getPriceRows().find(({ ticker }) => ticker === 'GGAL')).toMatchObject({
      priceUsd: null, priceArs: 165000, changeUsd: null, changePercent: 10, variationCurrency: 'ARS',
    });
  });
});

describe('BYMA settlement coverage', () => {
  it('uses 0001 as a fallback without replacing quotes available in 0002', async () => {
    const prices = await settlePrices();
    expect(prices.CO26).toBe(5089);
    expect(prices.CO26D).toBe(3.8537);
    expect(prices.GD30).toBe(58);
    expect(mocks.bymaGet).toHaveBeenCalledWith(expect.stringContaining('settlPeriod=0001'), expect.any(Object));
  });

  it('maps the USD broker CO26 holding to the CO26D quote', async () => {
    const prices = await settlePrices();
    expect(getBrokerLivePrice('CO26', prices, { isUSD: true, mepRate: 1500 })).toBe(3.8537);
  });
});

it.each([
  { usdLeg: 60, fallbackMep: null, quoteUSD: '3.2' },
  { usdLeg: 0, fallbackMep: 1600, quoteUSD: '3' },
  { usdLeg: 0, fallbackMep: null, quoteUSD: undefined },
])('uses the ARS CEDEAR quote for USD strategy positions with MEP $usdLeg / $fallbackMep', async ({ usdLeg, fallbackMep, quoteUSD }) => {
  mocks.bymaGet.mockImplementation(async (endpoint) => {
    if (endpoint.includes('group=CEDEARS')) return { result: [quote('IBIT', 4800)] };
    if (endpoint.includes('group=ACCIONES')) return { result: [quote('OTHER', 6000)] };
    if (endpoint.includes('fixed_income') && endpoint.includes('settlPeriod=0002')) {
      if (endpoint.includes('currency=ARS')) return { result: [quote('AL30', 90000)] };
      if (endpoint.includes('currency=USD')) return { result: [quote('AL30D', usdLeg)] };
      if (endpoint.includes('currency=EXT')) return { result: [quote('AL30C', 55)] };
    }
    return { result: [] };
  });
  fetch.mockResolvedValue({ json: async () => ({ venta: fallbackMep }) });

  const pending = fetchStrategyMarketPrices();
  await vi.runAllTimersAsync();
  const market = await pending;
  const prices = strategyLivePrices([
    { ticker: 'IBIT', currency: 'USD', priceDivisor: '1' },
    { ticker: 'IBIT', currency: 'ARS' },
    { ticker: 'OTHER', currency: 'USD' },
    { ticker: 'AL30D', currency: 'USD', priceDivisor: '100' },
  ], market);

  expect(prices).toEqual({ 'IBIT:ARS': 4800, ...(quoteUSD === undefined ? {} : { 'IBIT:USD': quoteUSD }) });
});

it('comparte una consulta entre pantallas y reintenta el grupo que recibió 429', async () => {
  let attempts = 0;
  mocks.bymaGet.mockImplementation(async (endpoint) => {
    if (endpoint.includes('group=ACCIONES')) {
      if (++attempts === 1) throw Object.assign(new Error('Rate limit'), { status: 429, retryAfter: '2' });
      return { result: [quote('GGAL', 110, 100)] };
    }
    return { result: [] };
  });
  const pending = fetchAllPrices();
  expect(fetchAllPrices()).toBe(pending);
  await vi.advanceTimersByTimeAsync(1999);
  expect(attempts).toBe(1);
  await vi.runAllTimersAsync();
  await expect(pending).resolves.toMatchObject({ GGAL: 110 });
  expect(mocks.bymaGet).toHaveBeenCalledTimes(9);
  expect(mocks.bymaGet.mock.calls.slice(0, 6).every(([endpoint]) => endpoint.includes('settlPeriod=0002'))).toBe(true);
});

it('reuses a completed batch across screens, expires after one minute and honors force', async () => {
  await settlePrices();
  vi.advanceTimersByTime(59_999);
  await fetchStrategyMarketPrices();
  expect(mocks.bymaGet).toHaveBeenCalledTimes(8);
  vi.advanceTimersByTime(1);
  await settlePrices();
  expect(mocks.bymaGet).toHaveBeenCalledTimes(16);
  const manual = fetchAllPrices({ force: true });
  await vi.runAllTimersAsync();
  await manual;
  expect(mocks.bymaGet).toHaveBeenCalledTimes(24);
});

it('refreshes at the close and reuses that batch later in the evening', async () => {
  vi.setSystemTime(new Date(2026, 11, 11, 16, 59, 45));
  await settlePrices();
  vi.setSystemTime(new Date(2026, 11, 11, 17, 0));
  await settlePrices();
  vi.advanceTimersByTime(3_600_000);
  await settlePrices();
  expect(mocks.bymaGet).toHaveBeenCalledTimes(16);
});

it('keeps the original prices and timestamp after a total failure and allows retry', async () => {
  const original = await settlePrices();
  const updatedAt = getQuoteStatus().updatedAt;
  vi.advanceTimersByTime(60_000);
  const provider = mocks.bymaGet.getMockImplementation();
  mocks.bymaGet.mockRejectedValue(new Error('offline'));
  expect(await settlePrices()).toBe(original);
  expect(getQuoteStatus()).toMatchObject({ failed: true, updatedAt });
  mocks.bymaGet.mockImplementation(provider);
  await settlePrices();
  expect(getQuoteStatus().failed).toBe(false);
  expect(getQuoteStatus().updatedAt).toBeGreaterThan(updatedAt);
});

it('marks incomplete responses and retries them after a minute even after close', async () => {
  vi.setSystemTime(new Date(2026, 11, 11, 18, 0));
  mocks.bymaGet.mockRejectedValueOnce(new Error('offline'));
  await settlePrices();
  expect(getQuoteStatus()).toMatchObject({ failed: false, partial: true });
  vi.advanceTimersByTime(60_000);
  await settlePrices();
  expect(mocks.bymaGet).toHaveBeenCalledTimes(16);
  expect(getQuoteStatus().partial).toBe(false);
});

it('backs off on an empty first batch without blocking manual refresh or later recovery', async () => {
  const provider = mocks.bymaGet.getMockImplementation();
  mocks.bymaGet.mockRejectedValue(new Error('502'));
  await settlePrices();
  const count = mocks.bymaGet.mock.calls.length;
  expect(count).toBeGreaterThan(0);
  await settlePrices();
  expect(mocks.bymaGet).toHaveBeenCalledTimes(count);
  const manual = fetchAllPrices({ force: true });
  await vi.runAllTimersAsync();
  await manual;
  expect(mocks.bymaGet).toHaveBeenCalledTimes(count * 2);
  mocks.bymaGet.mockImplementation(provider);
  vi.advanceTimersByTime(30_000);
  await settlePrices();
  expect(getQuoteStatus().failed).toBe(false);
});

it('restores saved CEDEAR and MEP after reopening outside BYMA hours and refreshes next session', async () => {
  const store = new Map();
  vi.stubGlobal('localStorage', { getItem: key => store.get(key) ?? null, setItem: (key, value) => store.set(key, value) });
  const provider = mocks.bymaGet.getMockImplementation();
  mocks.bymaGet.mockImplementation(async endpoint =>
    endpoint.includes('group=CEDEARS') ? { result: [quote('AMD', 4500)] } : provider(endpoint));
  await settlePrices();
  const stamp = getQuoteStatus().updatedAt;
  const { clearQuoteSession, quoteNotice } = await import('./priceService');
  clearQuoteSession();
  vi.setSystemTime(new Date('2026-12-11T23:12:00-03:00'));
  vi.stubGlobal('window', {});
  try {
    const market = await fetchStrategyMarketPrices();
    expect(strategyLivePrices([{ ticker: 'AMD', currency: 'USD' }], market)).toEqual({ 'AMD:USD': '3' });
    expect(quoteNotice()).toContain('fuera de horario');
    expect(mocks.bymaGet).toHaveBeenCalledTimes(8);
    expect(getQuoteStatus()).toMatchObject({ backup: true, updatedAt: stamp });
    vi.setSystemTime(new Date('2026-12-14T12:00:00-03:00'));
    await settlePrices();
    expect(getQuoteStatus().backup).toBe(false);
    expect(mocks.bymaGet).toHaveBeenCalledTimes(16);
  } finally {
    vi.unstubAllGlobals();
  }
});

it('uses a dated confirmed close outside market hours, even if newer intraday prices exist', async () => {
  const provider = mocks.bymaGet.getMockImplementation();
  const store = new Map();
  vi.stubGlobal('localStorage', { getItem: key => store.get(key) ?? null, setItem: (key, value) => store.set(key, value) });
  let after = false;
  let date = '2026-12-11';
  mocks.bymaGet.mockImplementation(async endpoint => {
    if (endpoint.includes('group=CEDEARS')) return { result: [
      { symbol: 'AMD', Date: date, trade: after ? 0 : 6000, closing_price: after ? 5100 : 0, previous_close: 4500 },
      { symbol: 'NVDA', Date: date, trade: after ? 0 : 8000, closing_price: 0, previous_close: 7000 },
    ] };
    const response = await provider(endpoint);
    return { result: response.result.map(row => ({ ...row, Date: date, closing_price: after ? row.trade : 0 })) };
  });
  try {
    await settlePrices();
    expect(getPriceMeta().AMD.price).toBe(6000);
    after = true;
    vi.setSystemTime(new Date('2026-12-11T17:05:00-03:00'));
    await settlePrices();
    expect(getPriceMeta().AMD).toMatchObject({price: 5100, source: 'close', at: Date.parse('2026-12-11T17:00:00-03:00')});
    expect(getPriceMeta().NVDA).toMatchObject({price: 7000, source: 'close', at: Date.parse('2026-12-10T17:00:00-03:00')});
    expect(getQuoteStatus()).toMatchObject({closed:true, backup:true, mepClose:true});
    expect(strategyLivePrices([{ ticker: 'AMD', currency: 'USD' }], await fetchStrategyMarketPrices())).toEqual({'AMD:USD':'3.4'});
    const { clearQuoteSession, quoteNotice } = await import('./priceService');
    clearQuoteSession();
    vi.setSystemTime(new Date('2026-12-12T12:00:00-03:00'));
    vi.stubGlobal('window', {});
    await settlePrices();
    expect(getPriceMeta().AMD.price).toBe(5100);
    expect(quoteNotice()).toContain('Último cierre disponible (11/12)');
    expect(mocks.bymaGet).toHaveBeenCalledTimes(16);
    date = '2026-12-14';
    after = false;
    vi.setSystemTime(new Date('2026-12-14T12:00:00-03:00'));
    await settlePrices();
    expect(getPriceMeta().AMD.price).toBe(6000);
    expect(getQuoteStatus()).toMatchObject({closed:false, backup:false});
  } finally { vi.unstubAllGlobals(); }
});

it('uses previous session close after a holiday even if BYMA is technically available', async () => {
  vi.setSystemTime(new Date('2026-12-07T12:00:00-03:00'));
  const provider = mocks.bymaGet.getMockImplementation();
  mocks.bymaGet.mockImplementation(async endpoint => {
    if (endpoint.includes('group=CEDEARS')) return { result: [{symbol:'AMD', Date:'2026-12-07', trade:6000, previous_close:4500}] };
    return provider(endpoint);
  });
  await settlePrices();
  vi.setSystemTime(new Date('2026-12-08T12:00:00-03:00'));
  expect(await fetchAllPrices()).toMatchObject({AMD:4500});
  expect(getPriceMeta().AMD.at).toBe(Date.parse('2026-12-04T17:00:00-03:00'));
  expect(mocks.bymaGet).toHaveBeenCalledTimes(8);
});

it('retries when the closing quote is not yet published and replaces the prior close once it arrives', async () => {
  const provider = mocks.bymaGet.getMockImplementation();
  let ready = false;
  mocks.bymaGet.mockImplementation(async endpoint => {
    if (endpoint.includes('group=CEDEARS')) return { result: [
      {symbol:'AMD', Date:'2026-12-11', trade:0, closing_price:ready ? 5100 : 0, previous_close:4500}
    ] };
    return provider(endpoint);
  });
  vi.setSystemTime(new Date('2026-12-11T17:00:00-03:00'));
  await settlePrices();
  expect(getPriceMeta().AMD.price).toBe(4500);
  const { needsClosingRefresh } = await import('./priceService');
  expect(needsClosingRefresh()).toBe(false);
  vi.advanceTimersByTime(5*60_000);
  expect(needsClosingRefresh()).toBe(true);
  ready = true;
  await settlePrices();
  expect(getPriceMeta().AMD).toMatchObject({ price:5100, source:'close', at:Date.parse('2026-12-11T17:00:00-03:00') });
});

it('counts network latency towards the interval without concurrent BYMA requests', async () => {
  const provider = mocks.bymaGet.getMockImplementation();
  const starts = [];
  let active = 0;
  let peak = 0;
  mocks.bymaGet.mockImplementation(async endpoint => {
    starts.push(Date.now());
    peak = Math.max(peak, ++active);
    await new Promise(resolve => setTimeout(resolve, 600));
    active--;
    return provider(endpoint);
  });
  const start = Date.now();
  await settlePrices();
  expect(starts).toHaveLength(8);
  expect(peak).toBe(1);
  expect(starts.slice(1).every((t,i) => t - starts[i] >= 1000)).toBe(true);
  expect(Date.now() - start).toBe(7600);
});

it('keeps today’s last execution after 17, compares using same-day MEP and yields to the published close', async () => {
  const date = '2026-12-15';
  const provider = mocks.bymaGet.getMockImplementation();
  const { needsClosingRefresh } = await import('./priceService');
  const session = { Date:date, trades:4, currency:'ARS', operativeForm:'C', market:'CT', settlPeriod:'0002' };
  let trade = 5900;
  let closing = 0;
  mocks.bymaGet.mockImplementation(async endpoint => {
    if (endpoint.includes('group=CEDEARS')) return { result: [
      { ...session, symbol:'AMD', trade, previous_close:4500, closing_price:closing },
      { ...session, symbol:'NVDA', trade:8100, trades:0, previous_close:7300, best_purchase_price:8300 },
      { ...session, symbol:'IBIT', trade:1234, previous_close:0 },
    ] };
    if (endpoint.includes('group=ACCIONES')) return { result: [] };
    const response = await provider(endpoint);
    return { result:response.result.map(r => ({ ...r, Date:date, closing_price:r.trade })) };
  });
  vi.setSystemTime(new Date(date + 'T16:59:00-03:00'));
  await settlePrices();
  expect(getPriceMeta().AMD.price).toBe(5900);
  trade = 6000;
  vi.setSystemTime(new Date(date + 'T17:00:00-03:00'));
  await settlePrices();
  expect(getPriceMeta().AMD).toMatchObject({ price:6000, source:'trade', priceUsd:4, previousCloseUsd:3, variationCurrency:'USD' });
  expect(getPriceMeta().NVDA).toMatchObject({ price:7300, source:'close' });
  expect(getPriceMeta().IBIT).toMatchObject({ price:1234, source:'trade' });
  expect(getQuoteStatus()).toMatchObject({ backup:true, closed:true, mepClose:true });
  expect(needsClosingRefresh()).toBe(false);
  vi.advanceTimersByTime(5 * 60_000);
  expect(needsClosingRefresh()).toBe(true);
  trade = 0;
  await settlePrices();
  expect(getPriceMeta().AMD).toMatchObject({ price:6000, source:'trade' });
  vi.advanceTimersByTime(5 * 60_000);
  closing = 5850;
  await settlePrices();
  expect(getPriceMeta().AMD).toMatchObject({ price:5850, source:'close', priceUsd:3.9 });
});
