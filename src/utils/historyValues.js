export const fmtUSD = (v) => Number.isFinite(v) ? 'US$ ' + v.toLocaleString('en-US', { maximumFractionDigits: 0 }) : 'Pendiente';
export const fmtARS = (v) => Number.isFinite(v) ? '$ ' + v.toLocaleString('es-AR', { maximumFractionDigits: 0 }) : 'Pendiente';
export const fmtPct = (v) => Number.isFinite(v) ? `${v > 0 ? '+' : ''}${v.toLocaleString('es-AR', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}%` : 'Pendiente';

export function percentChange(first, last, field) {
  const initial = first.totals?.[field];
  const final = last.totals?.[field];
  if (first.isComplete === false || last.isComplete === false || !Number.isFinite(initial)
    || initial <= 0 || !Number.isFinite(final)) return null;
  return (final / initial - 1) * 100;
}
