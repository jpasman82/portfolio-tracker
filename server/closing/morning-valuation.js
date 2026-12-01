// A missing value propagates to the relevant total, independently in each currency.
// Keep known subtotals available without mistaking them for the whole portfolio.
function sum(rows, field) {
  return rows.every((row) => row[field] !== null)
    ? rows.reduce((total, row) => total + row[field], 0) : null;
}

function aggregate(rows, keyFor) {
  const groups = new Map();
  for (const row of rows) {
    const key = keyFor(row);
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(row);
  }
  return [...groups.values()].map((items) => ({
    first: items[0], items, quantity: sum(items, 'quantity'),
    valueArs: sum(items, 'valueArs'), valueUsd: sum(items, 'valueUsd'),
  }));
}

function lessDebt(value, debt) {
  return value === null || debt === null ? null : value - debt;
}

export function valueMorningPositions(input, selected, mep, cable, capturedAt) {
  const brokers = input.positions.map(({ id, data }) => {
    const usdBroker = id === 'jpm';
    const assets = input.bindings.filter((binding) => binding.brokerId === id).map((binding) => {
      const { ticker, quantity, key, valuationKind } = binding;
      const { isBond } = binding;
      const quote = selected.get(key);
      const price = valuationKind === 'ARS_CASH' ? 1 : valuationKind === 'CABLE_CASH' ? cable : quote?.previousClose ?? null;
      const nativeUsd = valuationKind === 'MARKET' && quote?.currency === 'USD';
      const arsPrice = nativeUsd ? (mep && price !== null ? price * mep : null) : price;
      const usdPrice = nativeUsd ? price : (mep && price !== null ? price / mep : null);
      const divisor = isBond ? 100 : 1;
      const unitPriceUsd = usdPrice === null ? null : usdPrice / divisor;
      return {
        brokerId: id, ticker, quantity, isBond, unitPrice: usdBroker ? usdPrice : arsPrice, unitPriceUsd,
        valueUsd: unitPriceUsd === null ? null : quantity * unitPriceUsd,
        valueArs: arsPrice === null ? null : quantity * (arsPrice / divisor),
      };
    });
    const assetsUsd = sum(assets, 'valueUsd');
    const assetsArs = sum(assets, 'valueArs');
    const debtUsd = data.debt;
    const debtArs = debtUsd === 0 ? 0 : mep && debtUsd * mep;
    return { brokerId: id, rate: usdBroker ? 1 : mep, assetsUsd, assetsArs, debtUsd, debtArs,
      netUsd: lessDebt(assetsUsd, debtUsd), netArs: lessDebt(assetsArs, debtArs), lastUpdated: capturedAt, assets };
  });
  const rows = brokers.flatMap((broker) => broker.assets);
  const totals = Object.fromEntries(['assetsUsd', 'assetsArs', 'debtUsd', 'debtArs', 'netUsd', 'netArs']
    .map((key) => [key, sum(brokers, key)]));
  const knownAssets = Object.fromEntries(['valueUsd', 'valueArs'].map((key) =>
    [key, sum(rows.filter((row) => row[key] !== null), key)]));
  const assets = aggregate(rows, (row) => row.ticker).map(({ first, quantity, valueUsd, valueArs }) =>
    ({ ticker: first.ticker, quantity, valueUsd, valueArs })).sort((a, b) => (b.valueUsd ?? -Infinity) - (a.valueUsd ?? -Infinity));
  const marketPrices = aggregate(rows, (r) => JSON.stringify([r.ticker, r.brokerId === 'jpm'])).map(
    ({ first, items, quantity, valueUsd, valueArs }) => ({
      ticker: first.ticker, isBond: first.isBond, currency: first.brokerId === 'jpm' ? 'USD' : 'ARS',
      unitPrice: first.unitPrice, unitPriceUsd: first.unitPriceUsd, mepRate: mep, cableRate: cable,
      quantity, valueUsd, valueArs, brokers: [...new Set(items.map((item) => item.brokerId))],
    })).sort((a, b) => a.ticker.localeCompare(b.ticker));
  if (Object.values(totals).concat(Object.values(knownAssets)).some((n) => n !== null && !Number.isFinite(n))) {
    throw Object.assign(new Error('INVALID_VALUATION'), { code: 'INVALID_VALUATION' });
  }
  return { totals, knownAssets, brokers, assets, marketPrices };
}
