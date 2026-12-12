import { describe, expect, it } from 'vitest';
import { BYMA_CALENDAR, CALENDAR_STATES, classifyBymaDate, previousTradingSession } from './calendar.js';
import { MORNING_POLICY_VERSION, MORNING_PRICE_POLICY,
  freezeMorningInputs, runMorning, VALUATION_SCOPE } from './morning.js';
import { MemoryStore } from './testSupport.js';

const INFORMATION_DATE = '2026-11-27';
const CAPTURED_AT = '2026-11-27T13:20:00.000Z';
const spec = {
  acciones: { currency: 'ARS', category: 1 },
  cedears: { currency: 'ARS', category: 23 },
  bonosARS: { currency: 'ARS', category: 3 },
  bonosUSD: { currency: 'USD', category: 3 },
  bonosEXT: { currency: 'EXT', category: 3 },
};
const quote = (group, symbol, previousClose, extra = {}) => {
  const { currency, category } = spec[group];
  return {
    symbol,
    security_id: `${symbol}-0002-C-CT-${currency}`,
    currency,
    market: 'CT',
    settlPeriod: '0002',
    operativeForm: 'C',
    category,
    previous_close: previousClose,
    closing_price: 999999,
    trade: 888888,
    trades: 777,
    Date: INFORMATION_DATE,
    broadcast_time: 94500,
    ...extra,
  };
};
const responses = () => ({
  acciones: { result: [quote('acciones', 'GGAL', 100), quote('acciones', 'YPFD', 200)] },
  cedears: { result: [quote('cedears', 'AAPL', 300)] },
  bonosARS: { result: [quote('bonosARS', 'AL30', 1200)] },
  bonosUSD: { result: [quote('bonosUSD', 'AL30D', 1.2)] },
  bonosEXT: { result: [quote('bonosEXT', 'AL30C', 1.1)] },
});
const positions = (ticker = 'GGAL', quantity = 1, extra = {}) => [{
  id: 'one',
  updateTime: 'position-v1',
  data: { debt: 0, assets: [{ ticker, quantity, ...extra }] },
}];
const byma = (source) => ({ fetchGroup: async (group) => structuredClone(source[group]) });
const execute = async ({ source = responses(), held = positions(), store = new MemoryStore(), now = CAPTURED_AT } = {}) => {
  const result = await runMorning({ informationDate: INFORMATION_DATE, store, byma: byma(source),
    loadPositions: async () => structuredClone(held), now: () => now, log: () => {} });
  return { result, store, snapshot: (await store.get('portfolioDailySnapshots/2026-11-26'))?.data };
};

describe('versioned BYMA 2026 calendar', () => {
  it('resolves a normal day to the immediately previous trading session', () => {
    expect(previousTradingSession('2026-09-17')).toBe('2026-09-16');
  });

  it('resolves Monday to Friday', () => {
    expect(previousTradingSession('2026-09-21')).toBe('2026-09-18');
  });

  it('skips a CLOSED holiday but retains the prior limited trading session', () => {
    expect(previousTradingSession('2026-03-25')).toBe('2026-03-23');
    expect(classifyBymaDate('2026-03-24').state).toBe(CALENDAR_STATES.CLOSED);
  });

  it('classifies a BYMA no-settlement trading day as LIMITED_WITH_TRADING', () => {
    expect(classifyBymaDate('2026-11-06').state).toBe(CALENDAR_STATES.LIMITED_WITH_TRADING);
  });

  it.each([
    ['2027-01-04', '2026-12-30'], ['2027-02-10', '2027-02-05'],
    ['2027-03-29', '2027-03-25'], ['2027-06-22', '2027-06-18'],
    ['2027-08-17', '2027-08-13'], ['2027-10-12', '2027-10-08'],
  ])('resolves %s under the provisional 2027 calendar', (date, previous) => {
    expect(previousTradingSession(date)).toBe(previous);
  });

  it('fails closed outside the versioned year', () => {
    expect(() => previousTradingSession('2028-01-04')).toThrow('CALENDAR_UNKNOWN');
    expect(BYMA_CALENDAR).toMatchObject({ years: [2026, 2027], provisionalYears: [2027] });
  });
});

describe('morning previous-close valuation', () => {
  it('publishes a complete brokers-only snapshot when every previous_close exists', async () => {
    const { result, snapshot } = await execute();
    expect(result).toMatchObject({ status: 'COMPLETE', publicationStatus: 'PUBLISHED',
      informationDate: INFORMATION_DATE, valuationDate: '2026-11-26' });
    expect(snapshot).toMatchObject({ pricePolicy: MORNING_PRICE_POLICY, policyVersion: MORNING_POLICY_VERSION,
      valuationScope: 'BROKERS_ONLY', inputSource: 'brokerPositions', informationDate: INFORMATION_DATE,
      valuationDate: '2026-11-26', isComplete: true });
  });

  it('persists the position and marks its value pending when it has no positive previous_close', async () => {
    const source = responses();
    source.acciones.result[0].previous_close = 0;
    const { snapshot } = await execute({ source });
    expect(snapshot).toMatchObject({ isComplete: false, totals: { netUsd: null } });
    expect(snapshot.brokers[0].assets[0]).toMatchObject({ ticker: 'GGAL', quantity: 1, valueUsd: null });
  });

  it('reports every missing requirement with safe broker, mapping and identity diagnostics', async () => {
    const source = responses();
    source.acciones.result[0].previous_close = 0;
    source.bonosUSD.result[0].previous_close = null;
    const { snapshot } = await execute({ source, held: positions('GGAL', -2) });
    expect(snapshot.missing).toHaveLength(2);
    expect(snapshot.missing).toEqual(expect.arrayContaining([
      expect.objectContaining({ requirementKey: 'acciones+cedears:GGAL', ticker: 'GGAL',
        groups: ['acciones', 'cedears'], positions: [{ broker: 'one', quantity: -2,
          localTicker: 'GGAL', providerSymbol: 'GGAL' }], reasons: ['MISSING_PREVIOUS_CLOSE'],
        candidates: [expect.objectContaining({ providerSymbol: 'GGAL', previousClose: 0,
          currency: 'ARS', settlement: '0002', market: 'CT', operativeForm: 'C', category: 1 })] }),
      expect.objectContaining({ requirementKey: 'fx:MEP:USD', ticker: 'AL30D', groups: ['bonosUSD'],
        positions: [], reasons: ['MISSING_PREVIOUS_CLOSE'] }),
    ]));
  });

  it('reports BYMA_ROW_NOT_FOUND when the expected provider symbol is absent', async () => {
    const source = responses();
    source.acciones.result = source.acciones.result.filter((item) => item.symbol !== 'GGAL');
    const { snapshot } = await execute({ source });
    expect(snapshot.missing).toContainEqual(expect.objectContaining({
      ticker: 'GGAL', reasons: ['BYMA_ROW_NOT_FOUND'], candidates: [],
    }));
  });

  it('does not require a price for an exactly zero quantity', async () => {
    const source = responses();
    source.acciones.result[0].previous_close = 0;
    await expect(execute({ source, held: positions('GGAL', 0) })).resolves.toMatchObject({
      result: { publicationStatus: 'PUBLISHED' },
    });
  });

  it('requires a price for a negative quantity', async () => {
    const source = responses();
    source.acciones.result[0].previous_close = 0;
    const { snapshot } = await execute({ source, held: positions('GGAL', -1) });
    expect(snapshot.brokers[0].assets[0]).toMatchObject({ quantity: -1, valueUsd: null });
  });

  it('discards stale groups while valuing holdings covered by valid groups', async () => {
    const source = responses();
    source.bonosEXT.result[0].Date = '2026-11-26';
    const { snapshot } = await execute({ source });
    expect(snapshot).toMatchObject({ isComplete: true, groupErrors: { bonosEXT: 'BYMA_INFORMATION_DATE_MISMATCH' } });
  });

  it('computes MEP only from AL30 and AL30D previous_close of the same information date', async () => {
    const { snapshot } = await execute();
    expect(snapshot.rates.mep).toBe(1000);
    expect(snapshot.rates.mepSource).toEqual({ ars: 'AL30', usd: 'AL30D', priceType: 'PREVIOUS_CLOSE' });
    expect(snapshot.priceObservations.filter((item) => item.key.startsWith('fx:')).map((item) => [item.providerSymbol, item.previousClose]))
      .toEqual([['AL30', 1200], ['AL30D', 1.2]]);
  });

  it('uses a 0001 public-bond row only when the symbol is absent from 0002', async () => {
    const source = responses();
    source.bonosARS.result.push(quote('bonosARS', 'CO26', 5089, {
      security_id: 'CO26-0001-C-CT-ARS', settlPeriod: '0001',
    }));
    const { snapshot } = await execute({ held: [{ id: 'balanz', data: { debt: 0,
      assets: [{ ticker: 'CO26', quantity: 100000, isBond: true }] } }], source });
    expect(snapshot.priceObservations).toContainEqual(expect.objectContaining({
      key: 'bonosARS:CO26', providerSymbol: 'CO26', previousClose: 5089, settlement: '0001',
    }));
  });

  it('uses the approved last-known CO26 price when the exact BYMA row is absent and marks the snapshot partial', async () => {
    const { result, snapshot } = await execute({ held: [{ id: 'balanz', data: { debt: 0,
      assets: [{ ticker: 'CO26', quantity: 100000, price: 5089, isBond: true }] } }] });
    expect(result.status).toBe('PARTIAL');
    expect(snapshot).toMatchObject({
      isComplete: false,
      economicStatus: 'PARTIAL',
      priceSource: 'BYMA_SNAPSHOT_WITH_APPROVED_LAST_KNOWN_FALLBACK',
    });
    expect(snapshot.fallbackPrices).toEqual([expect.objectContaining({
      key: 'bonosARS:CO26',
      providerSymbol: 'CO26',
      previousClose: 5089,
      providerDate: '2026-10-26',
      priceType: 'LAST_KNOWN_PREVIOUS_CLOSE',
      source: 'BROKER_POSITION_LAST_KNOWN_BYMA',
      status: 'VALID_FALLBACK',
      stale: true,
    })]);
  });

  it('does not generalize the CO26 last-known fallback to another missing ticker', async () => {
    const { snapshot } = await execute({ held: positions('MISS', 1, { price: 5089 }) });
    expect(snapshot).toMatchObject({ fallbackPrices: [], totals: { netUsd: null } });
  });

  it('treats BPA11 as a CEDEAR even when the persisted legacy flag says bond', async () => {
    const source = responses();
    source.cedears.result.push(quote('cedears', 'BPA11', 18460));
    const { snapshot } = await execute({ held: [{ id: 'balanz', data: { debt: 0,
      assets: [{ ticker: 'BPA11', quantity: 50000, isBond: true }] } }], source });
    expect(snapshot.priceObservations).toContainEqual(expect.objectContaining({
      key: 'acciones+cedears:BPA11', providerSymbol: 'BPA11', group: 'cedears',
    }));
    expect(snapshot.brokers[0].assets[0]).toMatchObject({ ticker: 'BPA11', isBond: false });
  });

  it.each(['XP', 'NU', 'PAX', 'VALE', 'ITUB', 'EWZ'])(
    'includes held CEDEAR %s instead of applying a ticker exclusion list',
    async (ticker) => {
      const source = responses();
      source.cedears.result.push(quote('cedears', ticker, 5000));
      const { snapshot } = await execute({ held: positions(ticker, 10), source });
      expect(snapshot.priceObservations).toContainEqual(expect.objectContaining({
        key: `acciones+cedears:${ticker}`, providerSymbol: ticker, group: 'cedears',
      }));
      expect(snapshot.brokers[0].assets).toContainEqual(expect.objectContaining({
        ticker, quantity: 10, unitPrice: 5000,
      }));
    },
  );

  it('requires a quote for any future non-zero ticker and never silently drops it', async () => {
    const input = freezeMorningInputs(positions('FUTURE', 3));
    expect(input.bindings).toContainEqual(expect.objectContaining({
      ticker: 'FUTURE', quantity: 3, key: 'acciones+cedears:FUTURE',
    }));
    expect(input.requirements).toContainEqual({
      key: 'acciones+cedears:FUTURE', groups: ['acciones', 'cedears'], symbols: ['FUTURE'],
    });
    const { snapshot } = await execute({ held: positions('FUTURE', 3) });
    expect(snapshot.assets).toContainEqual({ ticker: 'FUTURE', quantity: 3, valueArs: null, valueUsd: null });
  });

  it('values PESOS and CABLE as explicit broker cash balances without cached prices', async () => {
    const held = [{ id: 'balanz', data: { debt: 0, assets: [
      { ticker: 'PESOS', quantity: 1000, price: 999999 },
      { ticker: 'CABLE', quantity: 2, price: 999999 },
    ] } }];
    const { snapshot } = await execute({ held });
    expect(snapshot.rates).toMatchObject({ mep: 1000, cable: 1200 / 1.1 });
    expect(snapshot.brokers[0].assets).toEqual(expect.arrayContaining([
      expect.objectContaining({ ticker: 'PESOS', unitPrice: 1, unitPriceUsd: 0.001 }),
      expect.objectContaining({ ticker: 'CABLE', unitPrice: 1200 / 1.1, unitPriceUsd: (1200 / 1.1) / 1000 }),
    ]));
    expect(snapshot.priceObservations).toContainEqual(expect.objectContaining({
      key: 'fx:CABLE:EXT', providerSymbol: 'AL30C', previousClose: 1.1,
    }));
  });

  it('maps JPM USD bonds explicitly and converts ARS-only bond symbols with same-session MEP', async () => {
    const source = responses();
    for (const symbol of ['AE38D', 'AL35D', 'AL41D', 'CO26D', 'GD35D', 'TU27D']) {
      source.bonosUSD.result.push(quote('bonosUSD', symbol, 2));
    }
    for (const symbol of ['BA37D', 'BB37D', 'BC37D']) {
      source.bonosARS.result.push(quote('bonosARS', symbol, 2000));
    }
    const held = [{ id: 'jpm', data: { debt: 0, assets:
      ['AE38', 'AL30', 'AL35', 'AL41', 'CO26', 'GD35', 'TFU27', 'BA37D', 'BB37D', 'BC37D']
        .map((ticker) => ({ ticker, quantity: 100, isBond: true })) } }];
    const { snapshot } = await execute({ source, held });
    const observations = new Map(snapshot.priceObservations.map((item) => [item.key, item]));
    expect(observations.get('bonosUSD:AE38D')).toMatchObject({ providerSymbol: 'AE38D', group: 'bonosUSD' });
    expect(observations.get('bonosUSD:AL30D')).toMatchObject({ providerSymbol: 'AL30D', group: 'bonosUSD' });
    expect(observations.get('bonosUSD:TU27D')).toMatchObject({ providerSymbol: 'TU27D', group: 'bonosUSD' });
    expect(observations.get('bonosARS:BA37D')).toMatchObject({ providerSymbol: 'BA37D', group: 'bonosARS' });
    expect(snapshot.brokers[0].assets.find((asset) => asset.ticker === 'AE38').unitPriceUsd).toBe(0.02);
    expect(snapshot.brokers[0].assets.find((asset) => asset.ticker === 'BA37D').unitPriceUsd).toBe(0.02);
  });

  it('keeps ARS valuation while USD conversion awaits its MEP leg', async () => {
    const source = responses();
    source.bonosUSD.result[0].previous_close = null;
    const { snapshot } = await execute({ source });
    expect(snapshot).toMatchObject({ rates: { mep: null }, totals: { netArs: 100, netUsd: null } });
  });

  it('repeating the same policy, positions and prices is an idempotent no-op', async () => {
    const store = new MemoryStore();
    expect((await execute({ store })).result.publicationStatus).toBe('PUBLISHED');
    const before = await store.get('portfolioDailySnapshots/2026-11-26');
    const repeated = await execute({ store, now: '2026-11-27T14:00:00.000Z' });
    expect(repeated.result.publicationStatus).toBe('NOOP');
    expect(await store.get('portfolioDailySnapshots/2026-11-26')).toEqual(before);
  });

  it('preserves an existing manual or incompatible snapshot and reports conflict', async () => {
    const store = new MemoryStore();
    await store.commit([{ path: 'portfolioDailySnapshots/2026-11-26', data: { source: 'manual', totals: { netUsd: 9 } } }]);
    await expect(execute({ store })).rejects.toMatchObject({ code: 'EXISTING_SNAPSHOT_CONFLICT' });
    expect((await store.get('portfolioDailySnapshots/2026-11-26')).data.source).toBe('manual');
  });

  it('has no Loans, Activos, Reclus or nonBrokerAssets input path', async () => {
    const input = freezeMorningInputs(positions());
    const { snapshot } = await execute();
    expect(VALUATION_SCOPE).toEqual({ name: 'BROKERS_ONLY', collection: 'brokerPositions' });
    expect(JSON.stringify({ input, snapshot })).not.toMatch(/nonBrokerAssets|reclus|loan/i);
  });

  it('never falls back to trade, closing_price or a cached local price', async () => {
    const source = responses();
    source.acciones.result[0] = quote('acciones', 'GGAL', 0, { trade: 500, closing_price: 600 });
    const { snapshot } = await execute({ source, held: positions('GGAL', 1, { price: 700 }) });
    expect(snapshot).toMatchObject({ isComplete: false, totals: { netUsd: null }, fallbackPrices: [] });
  });

  it('keeps Acciones and CEDEAR identity distinct', async () => {
    const source = responses();
    source.cedears.result.push(quote('cedears', 'GGAL', 90));
    const { snapshot } = await execute({ source });
    expect(snapshot.missing).toContainEqual(expect.objectContaining({ reasons: ['AMBIGUOUS_PREVIOUS_CLOSE'] }));
    expect(snapshot.totals.netArs).toBeNull();
  });

  it('does not write brokerPositions as a valuation side effect', async () => {
    const { store } = await execute();
    expect(await store.list('brokerPositions')).toEqual([]);
    expect(await store.list('portfolioDailySnapshots')).toHaveLength(1);
  });
});

describe('durable partial close and recovery', () => {
  const path = 'portfolioDailySnapshots/2026-11-26';
  it('freezes once, survives a full outage and finishes from the original holdings later that day', async () => {
    const store = new MemoryStore();
    let reads = 0;
    let requests = 0;
    const attempt = (hour, prepareOnly, online) => runMorning({
      informationDate: INFORMATION_DATE, store, prepareOnly,
      now: () => INFORMATION_DATE + 'T' + hour + ':20:00Z',
      loadPositions: async () => positions('GGAL', ++reads),
      byma: { fetchGroup: async group => {
        requests++;
        if (!online) throw Object.assign(new Error(), { code: 'BYMA_BAD_GATEWAY' });
        return responses()[group];
      } }, log: () => {},
    });
    expect(await attempt(11, true)).toMatchObject({ stage: 'AWAITING_QUOTES', publicationStatus: 'PREPARED' });
    const frozen = await store.get(path);
    expect(await attempt(12, true)).toMatchObject({ publicationStatus: 'NOOP' });
    expect(await store.get(path)).toEqual(frozen);
    expect(requests).toBe(0);
    expect((await attempt(13, false, false)).status).toBe('PARTIAL');
    const partial = await store.get(path);
    expect(partial.data.groupErrors.acciones).toBe('BYMA_BAD_GATEWAY');
    expect((await attempt(15, false, false)).publicationStatus).toBe('NOOP');
    expect((await attempt(19, false, true)).status).toBe('COMPLETE');
    const completed = await store.get(path);
    expect(completed.data).toMatchObject({ totals: { netArs: 100 }, capturedAt: frozen.data.capturedAt });
    const calls = requests;
    expect((await attempt(22, false, false)).publicationStatus).toBe('NOOP');
    expect(requests).toBe(calls);
    expect(reads).toBe(1);
    expect(await store.get(path)).toEqual(completed);
    expect(await store.list('portfolioDailySnapshots')).toHaveLength(1);
  });

  it('saves frozen positions before BYMA, handles a full outage and resumes after positions change', async () => {
    const store = new MemoryStore();
    const result = await runMorning({ informationDate: INFORMATION_DATE, store, loadPositions: async () => positions(),
      byma: { async fetchGroup() {
        expect((await store.get(path)).data.phase).toBe('AWAITING_QUOTES');
        throw new Error('outage');
      } }, now: () => CAPTURED_AT, log: () => {} });
    expect(result.status).toBe('PARTIAL');
    const first = (await store.get(path)).data;
    expect(first).toMatchObject({ rates: { mep: null }, totals: { netUsd: null }, groupErrors: { acciones: 'BYMA_GROUP_UNAVAILABLE' } });
    expect(first.frozenInput.positions[0].data.assets[0].quantity).toBe(1);
    const { snapshot } = await execute({ store, held: positions('GGAL', 400) });
    expect(snapshot.brokers[0].assets[0].quantity).toBe(1);
    expect(snapshot.isComplete).toBe(true);
    expect(await store.list('portfolioDailySnapshots')).toHaveLength(1);
  });

  it('retains known prices across retries with complementary coverage', async () => {
    const one = responses();
    one.acciones.result[0].previous_close = null;
    const store = new MemoryStore();
    const held = [{ id: 'one', data: { debt: 1, assets: [
      { ticker: 'GGAL', quantity: 2 }, { ticker: 'AAPL', quantity: 10 },
    ] } }];
    const { snapshot: partial } = await execute({ source: one, store, held });
    expect(partial).toMatchObject({ totals: { netUsd: null, debtUsd: 1 }, knownAssets: { valueUsd: 3 } });
    const two = responses();
    two.cedears.result[0].previous_close = null;
    const { snapshot } = await execute({ source: two, store, held });
    expect(snapshot).toMatchObject({ isComplete: true, totals: { netUsd: 2.2, netArs: 2200 } });
  });

  it('uses only a dated matching official reference, labels estimates and upgrades them', async () => {
    const store = new MemoryStore();
    const priorDate = previousTradingSession('2026-11-26');
    const prior = responses();
    for (const group of Object.values(prior)) for (const q of group.result) q.Date = '2026-11-26';
    await runMorning({ informationDate: '2026-11-26', store, byma: byma(prior), loadPositions: async () => positions(),
      now: () => '2026-11-26T12:00:00Z', log: () => {} });
    expect((await store.get('portfolioDailySnapshots/' + priorDate)).data.isComplete).toBe(true);
    const current = responses();
    current.acciones.result[0].previous_close = 0;
    const { snapshot: partial } = await execute({ store, source: current });
    expect(partial).toMatchObject({ isComplete: false, totals: { netArs: 100 }, fallbackPrices: [
      { providerSymbol: 'GGAL', source: 'PRIOR_OFFICIAL_SNAPSHOT', providerDate: '2026-11-26', stale: true }] });
    current.acciones.result[0].previous_close = 110;
    const { snapshot: fixed } = await execute({ store, source: current });
    expect(fixed).toMatchObject({ isComplete: true, totals: { netArs: 110 }, fallbackPrices: [] });
  });

  it('preserves the better close across a race, lost acknowledgement and a later outage', async () => {
    const store = new MemoryStore();
    const partial = responses();
    partial.acciones.result[0].previous_close = 0;
    store.afterCommit = async () => { throw new Error('lost acknowledgement'); };
    await Promise.all([execute({ store }), execute({ store, source: partial })]);
    const saved = await store.get(path);
    expect(saved.data.isComplete).toBe(true);
    expect((await execute({ store, source: partial })).result.publicationStatus).toBe('NOOP');
    expect(await store.get(path)).toEqual(saved);
  });

  it('reports failed storage and never claims a persisted close', async () => {
    const store = new MemoryStore();
    store.beforeCommit = async () => { throw new Error('write failed'); };
    await expect(execute({ store })).rejects.toThrow('write failed');
    expect(await store.get(path)).toBeNull();
  });
});

it('keeps a prior complete v4 close readable without contacting the provider on a retry', async () => {
  const store = new MemoryStore();
  const { snapshot } = await execute();
  const path = 'portfolioDailySnapshots/2026-11-26';
  await store.commit([{ path, data: { ...snapshot, policyVersion: 'morning-previous-close-v4' } }]);
  const before = await store.get(path);
  const unexpected = () => { throw new Error('must not need external inputs'); };
  const retry = await runMorning({ informationDate: INFORMATION_DATE, store,
    loadPositions: unexpected, byma: { fetchGroup: unexpected }, now: () => CAPTURED_AT, log: () => {} });
  expect(retry).toMatchObject({ status: 'COMPLETE', publicationStatus: 'NOOP' });
  expect(await store.get(path)).toEqual(before);
});

it('preserves nominal units, USD-native value, and debt when MEP cannot be built', async () => {
  const source = responses();
  source.bonosARS.result[0].previous_close = 0;
  const held = [{ id: 'jpm', data: { debt: 1, assets: [{ ticker: 'AL30', quantity: 200, isBond: true }] } }];
  const { snapshot } = await execute({ source, held });
  expect(snapshot).toMatchObject({ isComplete: false, rates: { mep: null },
    totals: { assetsUsd: 2.4, debtUsd: 1, netUsd: 1.4, netArs: null } });
});

it('needs both equity segments to disambiguate a symbol but ignores an unrelated bond outage', async () => {
  const source = responses();
  source.cedears = { error: new Error('outage') };
  const { snapshot } = await execute({ source });
  expect(snapshot.missing).toContainEqual(expect.objectContaining({
    ticker: 'GGAL', reasons: expect.arrayContaining(['INCOMPLETE_GROUP_COVERAGE']),
  }));
  expect(snapshot.totals.netArs).toBeNull();
});

it('keeps concurrent complementary partial observations with optimistic locking', async () => {
  const store = new MemoryStore();
  const held = [{ id: 'one', data: { debt: 0, assets: [
    { ticker: 'GGAL', quantity: 2 }, { ticker: 'AAPL', quantity: 1 },
  ] } }];
  const left = responses();
  left.acciones.result[0].previous_close = 0;
  const right = responses();
  right.cedears.result[0].previous_close = 0;
  await Promise.all([execute({ store, source: left, held }), execute({ store, source: right, held })]);
  const saved = await store.list('portfolioDailySnapshots');
  expect(saved).toHaveLength(1);
  expect(saved[0].data).toMatchObject({ isComplete: true, totals: { netArs: 500 }, fallbackPrices: [] });
});

describe('prior trading close estimates', () => {
  async function seed(store, held = positions()) {
    const source = responses();
    for (const group of Object.values(source)) for (const row of group.result) row.Date = '2026-11-26';
    await runMorning({ informationDate: '2026-11-26', store, byma: byma(source),
      loadPositions: async () => held, now: () => '2026-11-26T14:00:00Z', log: () => {} });
  }

  it('estimates from the immediately preceding close before opening and replaces every estimate on recovery', async () => {
    const store = new MemoryStore();
    await seed(store);
    await runMorning({ informationDate: INFORMATION_DATE, prepareOnly: true, store,
      loadPositions: async () => positions('GGAL', 2), now: () => '2026-11-27T11:10:00Z', log: () => {} });
    const early = (await store.get('portfolioDailySnapshots/2026-11-26')).data;
    expect(early).toMatchObject({ phase: 'AWAITING_QUOTES', isComplete: false,
      totals: { netArs: 200, netUsd: 0.2 }, estimatedRates: { mep: { referenceDate: '2026-11-25' } },
      fallbackPrices: [{ referenceDate: '2026-11-25', providerDate: '2026-11-26' }] });
    const failed = await execute({ store, source: {} });
    expect(failed.snapshot.totals).toEqual(early.totals);
    const current = responses();
    current.acciones.result[0].previous_close = 110;
    const { snapshot } = await execute({ store, source: current });
    expect(snapshot).toMatchObject({ isComplete: true, fallbackPrices: [], totals: { netArs: 220 } });
    expect(snapshot.estimatedRates).toEqual({});
  });

  it('does not mix FX legs from different dates or discard valid legs on retry', async () => {
    const store = new MemoryStore();
    const held = positions('CABLE', 1);
    await seed(store, held);
    const source = responses();
    source.bonosARS.result[0].previous_close = 2400;
    delete source.bonosUSD;
    delete source.bonosEXT;
    const { snapshot } = await execute({ store, held, source });
    expect(snapshot.rates).toMatchObject({ mep: 1000, cable: 1200 / 1.1 });
    expect(snapshot.estimatedRates.cable.legs.map(q => q.providerDate)).toEqual(['2026-11-26', '2026-11-26']);
    const next = responses();
    delete next.bonosARS;
    const fixed = await execute({ store, source: next });
    expect(fixed.snapshot).toMatchObject({ isComplete: true, rates: { mep: 2000, cable: 2400 / 1.1 } });
  });

  it('never chains an estimate across two missing sessions', async () => {
    const store = new MemoryStore();
    await seed(store);
    await execute({ store, source: {} });
    await runMorning({ informationDate: '2026-11-30', store, byma: byma({}), loadPositions: async () => positions(),
      now: () => '2026-11-30T14:00:00Z', log: () => {} });
    const { data } = await store.get('portfolioDailySnapshots/2026-11-27');
    expect(data).toMatchObject({ fallbackPrices: [], rates: { mep: null }, totals: { netUsd: null, netArs: null } });
  });
});
