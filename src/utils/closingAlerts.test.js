import { describe, it, expect } from 'vitest';
import { closingAlerts, closingWindow } from './closingAlerts';

describe('Buenos Aires close notifications', () => {
  const windows = iso => closingWindow(new Date(iso)).dates;
  const complete = { historyType: 'official', isComplete: true, totals: { netUsd: 0, netArs: 0 } };

  it('allows the last cron hour and checks the prior trading date across weekends', () => {
    expect(windows('2026-12-14T21:59:59Z')[0].date).toBe('2026-12-10');
    expect(windows('2026-12-14T22:00:00Z')[0]).toEqual({ date: '2026-12-11', finalAttempt: true });
    expect(windows('2026-12-14T23:00:00Z')[0]).toEqual({ date: '2026-12-11', finalAttempt: false });
    expect(windows('2026-12-13T23:00:00Z')[0].date).toBe('2026-12-10');
    expect(windows('2026-12-08T23:00:00Z')[0].date).toBe('2026-12-04');
    expect(windows('2027-01-04T23:00:00Z')[0].date).toBe('2026-12-30');
    expect(windows('2028-01-04T23:00:00Z')).toEqual([]);
  });

  it('reports missing or estimated records even when another day succeeded or a manual row exists', () => {
    const dates = windows('2026-12-14T23:30:00Z');
    const rows = dates.map(({ date }) => ({ date, ...complete }));
    expect(closingAlerts(dates, rows)).toEqual([]);
    rows[1].historyType = 'manual-baseline';
    rows[2].isComplete = false;
    rows[2].missing = [{ ticker: 'ABC' }, { ticker: 'ABC' }];
    rows[3].totals = { netUsd: null, netArs: 100 };
    expect(closingAlerts(dates, rows).map(a => [a.reason, a.symbols])).toEqual([
      ['Sin registro', []], ['Valuación estimada', ['ABC']], ['Cierre incompleto', []],
    ]);
  });
});

it('clears the missing-valuation alert only for dates covered by a valid manual reference', () => {
  const dates = [{ date: '2026-12-04', finalAttempt: false }, { date: '2026-12-07', finalAttempt: false }];
  const partial = [{ date: dates[0].date, historyType: 'official', isComplete: false, totals: { netUsd: null } }];
  const manual = [{ date: dates[0].date, historyType: 'manual-baseline', totals: { netUsd: 100, netArs: null } },
    { date: dates[1].date, historyType: 'manual-baseline', totals: { netUsd: 0 } }];
  expect(closingAlerts(dates, partial, manual)).toEqual([{ date: dates[1].date, finalAttempt: false, reason: 'Sin registro', symbols: [] }]);
});
