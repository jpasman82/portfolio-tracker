import { hasManualValuation } from './portfolioHistoryRows';
import { classifyBymaDate, previousTradingSession } from '../../server/closing/calendar.js';

const clock = new Intl.DateTimeFormat('en-CA', {
  timeZone: 'America/Argentina/Buenos_Aires', year: 'numeric', month: '2-digit',
  day: '2-digit', hour: '2-digit', hourCycle: 'h23',
});

export function closingWindow(now = new Date()) {
  const { year, month, day, hour } = Object.fromEntries(clock.formatToParts(now).map(p => [p.type, p.value]));
  const today = [year, month, day].join('-');
  const classification = classifyBymaDate(today);
  const dates = [];
  try {
    let session = classification.state === 'CLOSED' || Number(hour) < 19 ? previousTradingSession(today) : today;
    for (let i = 0; i < 5; i++) {
      const date = previousTradingSession(session);
      dates.push({ date, finalAttempt: session === today && hour === '19' });
      session = date;
    }
  } catch {
    // Do not invent expected sessions outside the supported calendar.
  }
  return { today, dates };
}

export function closingAlerts(dates, official, manual = []) {
  const manualDates = new Set(manual.filter(hasManualValuation).map(row => row.date));
  const byDate = new Map(official.filter(row => row.historyType === 'official').map(row => [row.date, row]));
  return dates.flatMap(({ date, finalAttempt }) => {
    const row = byDate.get(date);
    if (manualDates.has(date)) return [];
    if (row?.isComplete === true && Number.isFinite(row.totals?.netUsd) && Number.isFinite(row.totals?.netArs)) return [];
    const reason = !row ? 'Sin registro' : row.phase === 'AWAITING_QUOTES' ? 'Esperando precios'
      : Number.isFinite(row.totals?.netUsd) && Number.isFinite(row.totals?.netArs) ? 'Valuación estimada' : 'Cierre incompleto';
    return [{ date, finalAttempt, reason, symbols: [...new Set((row?.missing ?? []).map(x => x.ticker).filter(Boolean))] }];
  });
}
