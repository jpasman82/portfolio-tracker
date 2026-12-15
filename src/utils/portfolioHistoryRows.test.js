import { it, expect } from 'vitest';
import { applyLiveOfficialRows, selectHistoryRows } from './portfolioHistoryRows';

const date = '2026-12-04';
const manual = { date, historyType: 'manual-baseline', rates: { mep: 1500 }, totals: { netUsd: 100, netArs: 150000 } };
const partial = { date, historyType: 'official', isComplete: false, totals: { netUsd: 80, netArs: 120000 } };
const complete = { ...partial, isComplete: true };

it('uses the manual reference for a missing or estimated official close', () => {
  expect(selectHistoryRows([], [manual])).toEqual([manual]);
  expect(selectHistoryRows([partial], [manual])).toEqual([manual]);
  expect(selectHistoryRows([complete], [manual])).toEqual([complete]);
});

it('keeps a saved manual reference through live partial updates and promotes the complete close', () => {
  const live = applyLiveOfficialRows([complete], [date], [partial]);
  expect(selectHistoryRows(live, [manual])).toEqual([manual]);
  expect(selectHistoryRows(applyLiveOfficialRows(live, [date], [complete]), [manual])).toEqual([complete]);
  expect(selectHistoryRows(applyLiveOfficialRows(live, [date], []), [manual])).toEqual([manual]);
});

it('keeps a gap for ARS when an older manual reference had MEP zero', () => {
  const old = { ...manual, rates: { mep: 0 }, totals: { netUsd: 100, netArs: 0 } };
  expect(selectHistoryRows([], [old])).toMatchObject([{ rates: { mep: null }, totals: { netUsd: 100, netArs: null } }]);
  expect(old.totals.netArs).toBe(0);
});
