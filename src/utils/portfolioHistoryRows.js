// The server owns official closes. A manual reference only covers a date
// without a usable complete official valuation; neither source is overwritten.
export const hasCompleteOfficialValuation = row => row?.historyType === 'official'
  && row.isComplete !== false
  && Number.isFinite(row.totals?.netUsd) && Number.isFinite(row.totals?.netArs);

export const hasManualValuation = row => row?.historyType === 'manual-baseline'
  && Number.isFinite(row.totals?.netUsd) && row.totals.netUsd > 0;

export function normalizeManualValuation(row) {
  // Previously a missing MEP was persisted as zero, which is not an ARS valuation.
  if (Number.isFinite(row.rates?.mep) && row.rates.mep > 0) return row;
  return { ...row, rates: { ...row.rates, mep: null },
    totals: { ...row.totals, assetsArs: null, netArs: null } };
}

export function selectHistoryRows(official, manual) {
  const byDate = new Map(official.map(row => [row.date, row]));
  for (const row of manual) {
    if (hasManualValuation(row) && !hasCompleteOfficialValuation(byDate.get(row.date))) {
      byDate.set(row.date, normalizeManualValuation(row));
    }
  }
  return [...byDate.values()].sort((a, b) => a.date.localeCompare(b.date));
}

// The listener is authoritative for the watched official dates only. Keep the
// manual source separate, so a live partial update never hides a saved reference.
export function applyLiveOfficialRows(official, watchedDates, liveRows) {
  const watched = new Set(watchedDates);
  return [...official.filter(row => !watched.has(row.date)), ...liveRows];
}
