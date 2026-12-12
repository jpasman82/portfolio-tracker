import { collection, getDocs, snapshotEqual } from 'firebase/firestore';
import { db } from '../../firebase/config';
import { createSessionRead } from '../../utils/sessionRead';
import { fetchStrategyMarketPrices, previousStrategyMarket, strategyLivePrices } from './strategyMarketPrices';

const valuations = new WeakMap();
const list = createSessionRead(async () => {
  const snapshot = await getDocs(collection(db, 'rotations'));
  const previous = list.peek();
  if (previous && snapshotEqual(previous.snapshot, snapshot)) return previous;
  const rotations = snapshot.docs.map(document => ({ id: document.id, ...document.data() }));
  rotations.sort((a, b) => a.isClosed === b.isClosed
    ? new Date(b.tradeDate) - new Date(a.tradeDate) : a.isClosed ? 1 : -1);
  return { snapshot, rotations };
}, 30_000);

export const invalidateStrategyList = list.invalidate;

export function recentStrategyEvents() {
  const recent = list.peek();
  if (!recent) return;
  const market = previousStrategyMarket();
  // The list remains usable even before BYMA returns its first batch.
  return market ? valueStrategies(recent.rotations, market) : recent.rotations;
}

export async function loadStrategyEvents(onStoredEvents, force) {
  const marketRequest = fetchStrategyMarketPrices({ force });
  // Always check for edits from another device, even on a warm visit.
  const { rotations } = await list.read({ force: true });
  if (onStoredEvents) {
    const previous = previousStrategyMarket();
    onStoredEvents(previous ? valueStrategies(rotations, previous) : rotations);
  }
  return valueStrategies(rotations, await marketRequest);
}

function valueStrategies(rotations, market) {

  const cached = valuations.get(rotations);
  if (cached && cached.prices === market.arsPrices && cached.mep === market.mep && cached.backup === market.backup) return cached.events;
  const events = rotations.map(rotation => {
    if (rotation.isClosed) return rotation;
    const positions = rotation.ledgerBalances?.positions || rotation.boughtAssetsFromDb || rotation.boughtAssets || [];
    const currentPricesFromByma = {
      ...rotation.currentPricesFromDb,
      ...strategyLivePrices(positions, market),
    };
    const soldCurrentPricesFromByma = { ...(rotation.soldCurrentPricesFromDb || {}) };
    const initialPortfolioPricesFromByma = {
      ...rotation.initialPortfolioPricesFromDb,
      ...strategyLivePrices(rotation.initialPortfolio?.positions || [], market),
    };
    (rotation.soldAssets || []).forEach(asset => {
      const ticker = asset.ticker?.toUpperCase().trim();
      if (ticker && market.arsPrices[ticker] !== undefined) soldCurrentPricesFromByma[ticker] = market.arsPrices[ticker];
    });
    const times = [...positions, ...(rotation.initialPortfolio?.positions ?? []), ...(rotation.soldAssets ?? [])]
      .map(asset => market.times?.get(asset.ticker?.trim().toUpperCase())).filter(Number.isFinite);
    const quoteTime = times.length ? Math.min(...times) : undefined;
    return {
      ...rotation, quoteTime, backupQuote: market.backup || quoteTime < market.updatedAt, currentPricesFromByma, soldCurrentPricesFromByma, initialPortfolioPricesFromByma,
      currentUsdRateFromByma: market.mep || rotation.currentUsdRateFromDb || rotation.initialUsdRate || 1,
    };
  });
  valuations.set(rotations, { prices: market.arsPrices, mep: market.mep, backup: market.backup, events });
  return events;
}
