import { useCallback, useEffect, useMemo, useState } from 'react';
import { collection, documentId, onSnapshot, query, where } from 'firebase/firestore';
import { db } from '../firebase/config';
import { fetchPortfolioHistoryRecords, fetchRecentPortfolioHistory } from './portfolioSnapshots';
import { applyLiveOfficialRows, selectHistoryRows } from './portfolioHistoryRows';
import { closingAlerts, closingWindow } from './closingAlerts';

export function usePortfolioHistory({ recent = false } = {}) {
  const [records, setRecords] = useState({ official: [], manual: [], snapshots: [], manualUnavailable: false });
  const [loading, setLoading] = useState(true);
  const [historyError, setHistoryError] = useState(false);
  const [windowState, setWindowState] = useState(closingWindow);
  const [live, setLive] = useState(null);
  const key = windowState.dates.map(entry => entry.date).join(',');
  const reload = useCallback(async () => {
    try {
      const result = await (recent ? fetchRecentPortfolioHistory() : fetchPortfolioHistoryRecords());
      setRecords(result);
      setHistoryError(false);
      return result;
    } catch {
      setHistoryError(true);
      return null;
    } finally {
      setLoading(false);
    }
  }, [recent]);

  useEffect(() => {
    const initial = window.setTimeout(reload, 0);
    const tick = () => setWindowState(closingWindow());
    const timer = window.setInterval(tick, 60_000);
    window.addEventListener('focus', tick);
    return () => {
      window.clearTimeout(initial);
      window.clearInterval(timer);
      window.removeEventListener('focus', tick);
    };
  }, [reload]);

  useEffect(() => {
    if (!key) return;
    const target = query(collection(db, 'portfolioDailySnapshots'), where(documentId(), 'in', key.split(',')));
    return onSnapshot(target, { includeMetadataChanges: true }, snapshot => {
      setLive({ key, unavailable: snapshot.metadata.fromCache,
        rows: snapshot.docs.map(doc => ({ ...doc.data(), date: doc.id, id: 'official:' + doc.id, historyType: 'official' })) });
    }, () => setLive({ key, unavailable: true }));
  }, [key]);

  const verified = live?.key === key && !live.unavailable;
  const snapshots = useMemo(() => {
    if (!verified) return records.snapshots;
    const official = applyLiveOfficialRows(records.official, key.split(','), live.rows);
    return selectHistoryRows(official, records.manual);
  }, [records, verified, live, key]);
  const alerts = verified ? closingAlerts(windowState.dates, live.rows, records.manual) : [];
  const unavailable = !key || (live?.key === key && live.unavailable);
  return { snapshots, loading, reload, historyError, manualUnavailable: records.manualUnavailable, alerts, unavailable, today: windowState.today };
}
