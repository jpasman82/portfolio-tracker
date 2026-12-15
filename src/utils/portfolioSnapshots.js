import { collection, doc, getDocs, limitToLast, orderBy, query, serverTimestamp, setDoc } from 'firebase/firestore';
import { selectHistoryRows } from './portfolioHistoryRows';
import { createSessionRead } from './sessionRead';
import { db } from '../firebase/config';

const SNAPSHOT_COLLECTION = 'portfolioDailySnapshots';
const MANUAL_BASELINE_COLLECTION = 'portfolioManualBaselines';

export async function saveManualPortfolioSnapshot({
  date,
  netUsd,
  mepRate = null,
} = {}) {
  const parsedUsd = Number(netUsd);
  const parsedMep = mepRate == null || mepRate === '' ? null : Number(mepRate);
  if (typeof date !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(date)
    || !Number.isFinite(Date.parse(date)) || new Date(date).toISOString().slice(0, 10) !== date) {
    throw new Error('Ingresá una fecha válida.');
  }
  if (!Number.isFinite(parsedUsd) || parsedUsd <= 0) throw new Error('El valor USD tiene que ser mayor a cero.');
  if (parsedMep !== null && (!Number.isFinite(parsedMep) || parsedMep <= 0
    || !Number.isFinite(parsedUsd * parsedMep))) throw new Error('Ingresá un MEP válido o dejalo vacío.');

  const payload = {
    date,
    source: 'manual-baseline',
    capturedAt: new Date().toISOString(),
    updatedAt: serverTimestamp(),
    rates: {
      mep: parsedMep,
      cable: 0,
    },
    totals: {
      assetsUsd: parsedUsd,
      debtUsd: 0,
      netUsd: parsedUsd,
      assetsArs: parsedMep !== null ? parsedUsd * parsedMep : null,
      debtArs: 0,
      netArs: parsedMep !== null ? parsedUsd * parsedMep : null,
    },
    brokers: [],
    assets: [],
    marketPrices: [],
  };

  await setDoc(doc(db, MANUAL_BASELINE_COLLECTION, date), payload, { merge: true });
  historyRead.invalidate();
  recentRead.invalidate();
  return payload;
}

const historyRead = createSessionRead(loadHistory, 60_000);
// The home sparkline needs nine dates, plus room for the current session.
// Keep the two sources separate so a partial close still has its manual fallback.
const recentRead = createSessionRead(() => loadHistory(true), 60_000);
export const fetchPortfolioHistoryRecords = historyRead.read;
export function fetchRecentPortfolioHistory() {
  const full = historyRead.peek();
  return full ? Promise.resolve(full) : recentRead.read();
}
export const fetchPortfolioSnapshots = async options => (await fetchPortfolioHistoryRecords(options)).snapshots;

async function loadHistory(recent = false) {
  const ordered = (name) => query(collection(db, name), orderBy('date', 'asc'),
    ...(recent ? [limitToLast(10)] : []));
  const [officialResult, manualResult] = await Promise.allSettled([
    getDocs(ordered(SNAPSHOT_COLLECTION)),
    getDocs(ordered(MANUAL_BASELINE_COLLECTION)),
  ]);
  if (officialResult.status === 'rejected') throw officialResult.reason;
  const official = officialResult.value;
  const manual = manualResult.status === 'fulfilled' ? manualResult.value : { docs: [] };
  if (manualResult.status === 'rejected') {
    console.warn('[portfolioSnapshots] Manual baselines unavailable:', manualResult.reason?.message || 'unknown error');
  }
  const manualRows = manual.docs.map(document =>
    ({ ...document.data(), date: document.id, id: `manual:${document.id}`, historyType: 'manual-baseline' }));
  const officialRows = official.docs.map(document =>
    ({ ...document.data(), date: document.id, id: `official:${document.id}`, historyType: 'official' }));
  return { official: officialRows, manual: manualRows,
    manualUnavailable: manualResult.status === 'rejected',
    snapshots: selectHistoryRows(officialRows, manualRows) };
}
