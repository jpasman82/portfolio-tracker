import { previousTradingSession } from '../../server/closing/calendar.js';
import { fechaMercadoKey } from './marketHours.js';

const positive = n => Number.isFinite(n) && n > 0;

function officialQuote(snapshot, ticker, group) {
  const quote = snapshot?.priceObservations?.find(q => q.group === group && q.providerSymbol === ticker
    && q.status === 'VALID' && !q.stale && positive(q.previousClose));
  return quote?.previousClose;
}

// The feed can return just previous_close. Compare only consecutive, dated
// sessions and use each session's own MEP, never today's FX for an older close.
function closingComparison(row, date, official) {
  let previous;
  try { previous = official.get(previousTradingSession(date)); }
  catch { return null; }
  const current = official.get(date);
  const group = row.type === 'CEDEAR' ? 'cedears' : 'acciones';
  const before = officialQuote(previous, row.ticker, group);
  if (!before) return null;
  const mep = current?.rates?.mep;
  const previousMep = previous.rates?.mep;
  const usd = positive(mep) && positive(previousMep) && !current.estimatedRates?.mep && !previous.estimatedRates?.mep;
  const ratio = (row.priceArs / before) * (usd ? previousMep / mep : 1);
  return { changePercent: (ratio - 1) * 100, currency: usd ? 'USD' : 'ARS' };
}

export function marketTape(held, rows, snapshots) {
  const official = new Map(snapshots.filter(s => s.historyType === 'official').map(s => [s.valuationDate ?? s.date, s]));
  const items = [];
  for (const row of rows) {
    if (!held.has(row.ticker) || !['Acción', 'CEDEAR'].includes(row.type) || !positive(row.priceArs)) continue;
    const date = fechaMercadoKey(new Date(row.updatedAt));
    const close = row.source === 'close';
    const comparison = Number.isFinite(row.changePercent)
      ? { changePercent: row.changePercent, currency: row.variationCurrency }
      : close ? closingComparison(row, date, official) : null;
    const change = comparison?.changePercent;
    const hasChange = Number.isFinite(change);
    const label = hasChange
      ? (change > 0 ? '+' : '') + change.toLocaleString('es-AR', { minimumFractionDigits: 2, maximumFractionDigits: 2 })
        + '%' + (comparison.currency === 'ARS' ? ' ARS' : '')
      : '$ ' + row.priceArs.toLocaleString('es-AR', { maximumFractionDigits: 4 });
    const day = date.slice(8) + '/' + date.slice(5, 7);
    items.push({
      ticker: row.ticker, label, change: hasChange ? change : null,
      dateLabel: row.source === 'trade' ? 'Últ. op. ' + day : close || !hasChange ? day : '',
    });
  }
  return items.sort((a, b) => (a.change ?? Infinity) - (b.change ?? Infinity) || a.ticker.localeCompare(b.ticker));
}
