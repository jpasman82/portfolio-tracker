import { useCallback, useEffect, useMemo, useState } from 'react';
import { collection, documentId, onSnapshot, query, where } from 'firebase/firestore';
import { db } from '../firebase/config';
import { fetchPortfolioSnapshots } from './portfolioSnapshots';
import { closingAlerts, closingWindow } from './closingAlerts';

export function usePortfolioHistory() {
  const [rows, setRows] = useState([]);
  const [loading, setLoading] = useState(true);
  const [historyError, setHistoryError] = useState(false);
  const [windowState, setWindowState] = useState(closingWindow);
  const [live, setLive] = useState(null);
  const key = windowState.dates.map(entry => entry.date).join(',');
  const reload = useCallback(async () => {
    try {
      setRows(await fetchPortfolioSnapshots());
      setHistoryError(false);
    } catch {
      setHistoryError(true);
    } finally {
      setLoading(false);
    }
  }, []);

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
    if (!verified) return rows;
    const watched = new Set(key.split(','));
    const updated = new Map(rows.filter(row => row.historyType !== 'official' || !watched.has(row.date)).map(row => [row.date, row]));
    for (const row of live.rows) updated.set(row.date, row);
    return [...updated.values()].sort((a, b) => a.date.localeCompare(b.date));
  }, [rows, verified, live, key]);
  const alerts = verified ? closingAlerts(windowState.dates, live.rows) : [];
  const unavailable = !key || (live?.key === key && live.unavailable);
  return { snapshots, loading, reload, historyError, alerts, unavailable, today: windowState.today };
}
