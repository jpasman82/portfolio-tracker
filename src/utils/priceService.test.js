import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({ bymaGet: vi.fn() }));

vi.mock('./bymaService', () => ({ bymaGet: mocks.bymaGet }));
vi.mock('./marketHours', () => ({ esMercadoAbierto: () => true }));

import { fetchAllPrices, getBrokerLivePrice, getPriceMeta, getPriceRows } from './priceService.js';

const quote = (symbol, trade, previous_close = trade) => ({ symbol, trade, previous_close });
const settlePrices = async () => {
  const result = fetchAllPrices();
  await vi.runAllTimersAsync();
  return result;
};

beforeEach(() => {
  vi.useFakeTimers();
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
