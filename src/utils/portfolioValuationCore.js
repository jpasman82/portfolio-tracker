import { assetDictionary } from './dictionary.js';
import { parseNum as parsePortfolioNumber } from './numberFormat.js';
import { isUsdBroker } from './brokers.js';

export const PORTFOLIO_VALUATION_VERSION = 'all-broker-positions-v2';

const isBondTicker = ticker => {
  const normalized = ticker.trim().toUpperCase();
  // BPA11 is a CEDEAR (BTG Pactual), despite matching the bond ticker shape.
  if (normalized === 'BPA11') return false;
  return /^[A-Z]{2,3}\d{2}[A-Z]?$/i.test(normalized);
};

// Both screens and the daily close value every position from the same saved broker data.
export function buildPortfolioValuation(positions, {
  mepRate = 0, cableRate = 0, priceMeta = {}, capturedAt = new Date().toISOString(),
} = {}) {
  const effectiveMep = mepRate || positions
    .filter(position => !isUsdBroker(position.id))
    .map(position => parsePortfolioNumber(position.data.usdRate))
    .find(rate => rate > 0) || 0;
  const assetsByTicker = {};
  const marketPriceByTicker = {};
  const brokers = [];
  const debtPositions = [];
  let totalAssetsUsd = 0;
  let totalDebtUsd = 0;

  positions.forEach(({ id: brokerId, data }) => {
    const isUSD = isUsdBroker(brokerId);
    const rate = isUSD ? 1 : (parsePortfolioNumber(data.usdRate) || mepRate || 1);
    const brokerAssets = [];
    let brokerAssetsUsd = 0;

    (data.assets || []).forEach((asset) => {
      if (!asset) return;
      const rawTicker = asset?.ticker?.toUpperCase().trim() || '';
      const ticker = rawTicker || 'SIN TICKER';

      const quantity = parsePortfolioNumber(asset.quantity);
      const isBond = ticker === 'BPA11' ? false : Boolean(asset.isBond || isBondTicker(ticker));
      const divisor = isBond ? 100 : 1;
      const unitPrice = parsePortfolioNumber(asset.price);
      const unitPriceUsd = unitPrice / rate / divisor;
      const valueUsd = quantity * unitPriceUsd;
      const valueArs = valueUsd * effectiveMep;
      const changePercent = priceMeta[ticker]?.changePercent ?? null;
      const variationCurrency = priceMeta[ticker]?.variationCurrency ?? null;

      // Keep a held, identified species visible even when its saved quote is
      // temporarily zero (for example, a CEDEAR missing from the live feed).
      // Empty rows and zero-quantity placeholders remain hidden.
      if (valueUsd === 0 && (!rawTicker || quantity === 0)) return;

      const row = {
        brokerId,
        ticker,
        quantity,
        isBond,
        unitPrice,
        unitPriceUsd,
        valueUsd,
        valueArs,
        changePercent,
        variationCurrency,
      };
      brokerAssets.push(row);
      brokerAssetsUsd += valueUsd;
      totalAssetsUsd += valueUsd;

      if (!assetsByTicker[ticker]) {
        assetsByTicker[ticker] = {
          ticker,
          isBond,
          quantity: 0,
          valueUsd: 0,
          valueArs: 0,
          changePercent,
          variationCurrency,
          brokerPositions: [],
        };
      }
      assetsByTicker[ticker].quantity += quantity;
      assetsByTicker[ticker].valueUsd += valueUsd;
      assetsByTicker[ticker].valueArs += valueArs;
      if (changePercent !== null) assetsByTicker[ticker].changePercent = changePercent;

      const brokerPosition = assetsByTicker[ticker].brokerPositions.find((item) => item.brokerId === brokerId);
      if (brokerPosition) {
        brokerPosition.quantity += quantity;
        brokerPosition.valueUsd += valueUsd;
      } else {
        assetsByTicker[ticker].brokerPositions.push({ brokerId, quantity, valueUsd });
      }

      // A zero-valued holding belongs in the consolidated asset list, but it
      // does not belong in the market-price list because it has no quote.
      if (valueUsd === 0) return;

      if (!marketPriceByTicker[ticker]) {
        marketPriceByTicker[ticker] = {
          ticker,
          isBond,
          currency: isUSD ? 'USD' : 'ARS',
          unitPrice,
          unitPriceUsd,
          mepRate: effectiveMep,
          cableRate: cableRate || 0,
          quantity: 0,
          valueUsd: 0,
          valueArs: 0,
          brokers: [],
          changePercent,
        };
      }
      marketPriceByTicker[ticker].quantity += quantity;
      marketPriceByTicker[ticker].valueUsd += valueUsd;
      marketPriceByTicker[ticker].valueArs += valueArs;
      marketPriceByTicker[ticker].brokers.push(brokerId);
      if (changePercent !== null) marketPriceByTicker[ticker].changePercent = changePercent;
    });

    const debtUsd = parsePortfolioNumber(data.debt);
    totalDebtUsd += debtUsd;
    if (debtUsd > 0) debtPositions.push({ brokerId, valueUsd: -debtUsd });

    brokers.push({
      brokerId,
      rate,
      assetsUsd: brokerAssetsUsd,
      debtUsd,
      netUsd: brokerAssetsUsd - debtUsd,
      netArs: (brokerAssetsUsd - debtUsd) * effectiveMep,
      lastUpdated: data.lastUpdated || null,
      missingPrices: Array.isArray(data.missingPrices) ? data.missingPrices : [],
      priceRefreshStatus: data.priceRefreshStatus || null,
      assets: brokerAssets,
    });
  });

  const netUsd = totalAssetsUsd - totalDebtUsd;
  const assets = Object.values(assetsByTicker)
    .map((item) => {
      const unitPriceUsd = item.quantity > 0 ? item.valueUsd / item.quantity : 0;
      return {
        ...item,
        brokerPositions: [...item.brokerPositions].sort((a, b) => a.brokerId.localeCompare(b.brokerId)),
        unitPriceUsd,
        // Precio como lo cotiza el mercado: los bonos, por lámina de 100 nominales.
        quotedPriceUsd: item.isBond ? unitPriceUsd * 100 : unitPriceUsd,
      };
    })
    .sort((a, b) => b.valueUsd - a.valueUsd);
  const marketPrices = Object.values(marketPriceByTicker)
    .map((item) => ({ ...item, brokers: [...new Set(item.brokers)] }))
    .sort((a, b) => a.ticker.localeCompare(b.ticker));
  const grouped = groupPortfolioAssets(assets, totalDebtUsd, debtPositions);

  return {
    valuationVersion: PORTFOLIO_VALUATION_VERSION,
    capturedAt,
    rates: {
      mep: effectiveMep,
      cable: cableRate || 0,
    },
    totals: {
      assetsUsd: totalAssetsUsd,
      debtUsd: totalDebtUsd,
      netUsd,
      assetsArs: totalAssetsUsd * effectiveMep,
      debtArs: totalDebtUsd * effectiveMep,
      netArs: netUsd * effectiveMep,
    },
    brokers,
    missingPrices: [...new Set(brokers.flatMap(broker => broker.missingPrices))].sort(),
    assets,
    marketPrices,
    grouped,
  };
}

export function groupPortfolioAssets(assets, totalDebtUsd = 0, debtPositions = []) {
  const grouped = {};

  assets.forEach((item) => {
    const info = assetDictionary[item.ticker] || { cat: 'Otros', sub: 'Sin Clasificar', icon: '?' };
    if (!grouped[info.cat]) grouped[info.cat] = { total: 0, subs: {} };
    if (!grouped[info.cat].subs[info.sub]) grouped[info.cat].subs[info.sub] = { icon: info.icon, total: 0, assets: [] };

    grouped[info.cat].subs[info.sub].assets.push(item);
    grouped[info.cat].subs[info.sub].total += item.valueUsd;
    grouped[info.cat].total += item.valueUsd;
  });

  if (totalDebtUsd > 0) {
    const debtAsset = {
      ticker: 'DEUDA CAUCIÓN',
      quantity: 1,
      valueUsd: -totalDebtUsd,
      valueArs: 0,
      changePercent: null,
      brokerPositions: [...debtPositions].sort((a, b) => a.brokerId.localeCompare(b.brokerId)),
    };
    if (!grouped.Pasivos) grouped.Pasivos = { total: 0, subs: {} };
    grouped.Pasivos.subs.Deuda = { icon: '-', total: -totalDebtUsd, assets: [debtAsset] };
    grouped.Pasivos.total = -totalDebtUsd;
  }

  Object.keys(grouped).forEach((cat) => {
    Object.keys(grouped[cat].subs).forEach((sub) => {
      grouped[cat].subs[sub].assets.sort((a, b) => b.valueUsd - a.valueUsd);
    });
  });

  return grouped;
}
