import { readBrokerPositions, invalidateBrokerPositions } from './brokerPositions';
import { runTransaction } from 'firebase/firestore';
import { auth, db } from '../firebase/config';
import { parseNum } from './numberFormat';
import { fetchAllPrices, getBrokerLivePrice, getCclRate, getQuoteStatus, getMepRate, getPriceMeta, isBondTicker } from './priceService';
import { isUsdBroker } from './brokers';
import { esMercadoAbierto } from './marketHours';
import { buildPortfolioValuation } from './portfolioValuationCore';

export { groupPortfolioAssets } from './portfolioValuationCore';
export const parsePortfolioNumber = parseNum;

export function getPortfolioSnapshotDate(date = new Date()) {
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, '0');
  const day = String(date.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

const refreshes = new WeakMap();

// Read fresh quantities in a transaction; quote refreshes only change prices and FX.
export async function refreshBrokerPrices({ force = false, positionsSnapshot } = {}) {
  const user = auth.currentUser;
  if (!user) throw new Error('La sesión finalizó.');
  if (refreshes.has(user)) return refreshes.get(user);
  const refreshInFlight = (async () => {
    const snapshot = positionsSnapshot ?? await readBrokerPositions({ force });
    const now = Date.now();
    const minuteStart = Math.floor(now / 60000) * 60000;
    const alreadyFresh = snapshot.docs.length > 0 && snapshot.docs.every(document => {
      const updated = Date.parse(document.data().lastUpdated);
      return updated >= minuteStart && updated <= now;
    });
    // Navigation in the same minute keeps the quotes already shown in Brokers.
    if (!force && alreadyFresh) {
      if (!getMepRate()) await fetchAllPrices();
      return true;
    }
    const priceMap = await fetchAllPrices({ force });
    const status = getQuoteStatus();
    if (status.failed || status.backup || (status.mepAt && status.mepAt < status.updatedAt)) return false;
    const meta = getPriceMeta();
    const mepRate = getMepRate();
    const hasMarketData = Object.keys(priceMap).length > 0 || mepRate !== null;
    if (!hasMarketData) return false;
    const nowIso = new Date(status.updatedAt ?? Date.now()).toISOString();
    await runTransaction(db, async transaction => {
      if (auth.currentUser !== user) throw new Error('Cambió la sesión.');
      const current = await Promise.all(snapshot.docs.map(document => transaction.get(document.ref)));
      for (const document of current) {
        if (!document.exists()) continue;
        const data = document.data();
        // A manual edit may be newer than a batch reused during navigation.
        if (status.updatedAt && Date.parse(data.lastUpdated) >= status.updatedAt) continue;
        const isUSD = isUsdBroker(document.id);
        let changed = false;
        const missingPrices = [];
        const updatedAssets = (data.assets || []).map(asset => {
          if (!asset?.ticker) return asset;
          const ticker = asset.ticker.toUpperCase().trim();
          const price = meta[ticker]?.at < status.updatedAt ? undefined : getBrokerLivePrice(ticker, priceMap, { isUSD, mepRate });
          const isBond = ticker === 'BPA11' ? false : Boolean(asset.isBond || isBondTicker(ticker));
          if (price === undefined) missingPrices.push(ticker);
          if (price !== undefined && (Math.abs(parseNum(asset.price) - price) > 0.001 || asset.isBond !== isBond)) {
            changed = true;
            return { ...asset, price, isBond };
          }
          if (isBond !== asset.isBond) {
            changed = true;
            return { ...asset, isBond };
          }
          return asset;
        });
        const uniqueMissingPrices = [...new Set(missingPrices)].sort();
        const payload = {
          lastUpdated: nowIso,
          missingPrices: uniqueMissingPrices,
          priceRefreshStatus: uniqueMissingPrices.length > 0 ? 'PARTIAL' : 'COMPLETE',
        };
        if (changed) payload.assets = updatedAssets;
        if (!isUSD && mepRate > 0) payload.usdRate = mepRate;
        transaction.update(document.ref, payload);
      }
    });
    invalidateBrokerPositions();
    return true;
  })();
  refreshes.set(user, refreshInFlight);
  try {
    return await refreshInFlight;
  } finally {
    refreshes.delete(user);
  }
}

const valuations = new WeakMap();

function valuePositions(snapshot) {
  const mepRate = getMepRate();
  const cableRate = getCclRate();
  const priceMeta = getPriceMeta();
  const previous = valuations.get(snapshot);
  if (previous && previous.priceMeta === priceMeta && previous.mepRate === mepRate && previous.cableRate === cableRate) {
    return previous.valuation;
  }
  const status = getQuoteStatus();
  const positions = snapshot.docs.map(document => {
    const data = document.data();
    const savedAt = Date.parse(data.lastUpdated) || 0;
    if (!status.backup || isUsdBroker(document.id) || !mepRate || !(status.mepAt >= savedAt)) return { id: document.id, data };
    // Display only. Newer edits, quantities and debts always belong to the broker.
    const assets = (data.assets ?? []).map(asset => {
      const row = priceMeta[asset.ticker?.trim().toUpperCase()];
      return row?.at >= savedAt && row.priceUsd !== undefined ? { ...asset, price: row.price } : asset;
    });
    return { id: document.id, data: { ...data, assets, usdRate: mepRate } };
  });
  const valuation = buildPortfolioValuation(positions, {
    mepRate, cableRate, priceMeta,
  });
  valuations.set(snapshot, { valuation, mepRate, cableRate, priceMeta });
  return valuation;
}

export async function fetchPortfolioValuation({ refreshPrices = esMercadoAbierto(), onStoredValuation } = {}) {
  const user = auth.currentUser;
  if (!refreshPrices && onStoredValuation) {
    const quotes = fetchAllPrices();
    onStoredValuation(valuePositions(await readBrokerPositions()));
    await quotes;
  } else if (refreshPrices && onStoredValuation) {
    const positionsSnapshot = await readBrokerPositions();
    onStoredValuation(valuePositions(positionsSnapshot));
    await refreshBrokerPrices({ positionsSnapshot });
  } else if (refreshPrices) {
    await refreshBrokerPrices();
  }
  if (auth.currentUser !== user) throw new Error('Cambió la sesión.');
  return valuePositions(await readBrokerPositions());
}
