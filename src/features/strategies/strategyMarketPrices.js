import { fetchPreciosYDolares, getPriceRows, getPreviousQuotes } from '../../utils/priceService.js';
import { StrategyDecimal, positionKey } from './strategyModel.js';

function strategyMarket(arsPrices, mep, rows, updatedAt, backup) {
  const cedearPrices = Object.fromEntries(rows
    .filter(row => row.type === 'CEDEAR')
    .map(row => [row.ticker, row.priceArs]));
  const rate = Number(mep);
  return { arsPrices, cedearPrices, updatedAt, backup, times: new Map(rows.map(row => [row.ticker, row.updatedAt])), mep: Number.isFinite(rate) && rate > 0 ? rate : null };
}

export const emptyStrategyMarket = { arsPrices: {}, cedearPrices: {}, mep: null };

export function previousStrategyMarket() {
  const previous = getPreviousQuotes();
  return previous && strategyMarket(previous.prices, previous.mep, previous.rows, previous.updatedAt, previous.backup);
}

export async function fetchStrategyMarketPrices(options) {
  try {
    const { precios, mep } = await fetchPreciosYDolares(options);
    const latest = getPreviousQuotes();
    return strategyMarket(precios, mep, getPriceRows(), latest?.updatedAt, latest?.backup);
  } catch {
    return previousStrategyMarket() ?? emptyStrategyMarket;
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
