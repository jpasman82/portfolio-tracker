import { fetchPreciosYDolares, getPriceRows } from '../../utils/priceService.js';
import { StrategyDecimal, positionKey } from './strategyModel.js';

export async function fetchStrategyMarketPrices() {
  try {
    const { precios: arsPrices, mep } = await fetchPreciosYDolares();
    const cedearPrices = Object.fromEntries(getPriceRows()
      .filter(row => row.type === 'CEDEAR')
      .map(row => [row.ticker, row.priceArs]));
    const rate = Number(mep);
    return { arsPrices, cedearPrices, mep: Number.isFinite(rate) && rate > 0 ? rate : null };
  } catch {
    return { arsPrices: {}, cedearPrices: {}, mep: null };
  }
}

export function strategyLivePrices(positions, market) {
  const prices = {};
  for (const position of positions) {
    const ticker = position.ticker?.trim().toUpperCase();
    if (!ticker) continue;
    const key = position.currency ? positionKey({ ticker, currency: position.currency }) : ticker;
    if (position.currency === 'USD') {
      const arsPrice = market.cedearPrices[ticker];
      if (Number.isFinite(arsPrice) && arsPrice > 0 && market.mep > 0) {
        prices[key] = new StrategyDecimal(arsPrice).times(position.priceDivisor ?? 1).div(market.mep).toFixed();
      }
    } else if ((!position.currency || position.currency === 'ARS') && Object.hasOwn(market.arsPrices, ticker)) {
      prices[key] = market.arsPrices[ticker];
    }
  }
  return prices;
}
