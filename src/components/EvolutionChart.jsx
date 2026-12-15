import { fmtUSD, fmtARS } from '../utils/historyValues';

export default function EvolutionChart({ rows, currency }) {
  const values = rows.map((row) => currency === 'ARS' ? row.totals?.netArs : row.totals?.netUsd);
  const finite = values.filter(Number.isFinite);
  if (!finite.length) return <p className="p-4 text-[#A8C8C8]">Valuación pendiente en {currency}.</p>;
  const min = Math.min(...finite);
  const max = Math.max(...finite);
  const range = max - min || 1;
  const width = 720;
  const height = 240;
  const pad = 22;
  const points = values.map((value, index) => {
    if (!Number.isFinite(value)) return null;
    const x = rows.length === 1 ? width / 2 : pad + (index * (width - pad * 2)) / (rows.length - 1);
    const y = height - pad - ((value - min) / range) * (height - pad * 2);
    return { x, y, value, row: rows[index] };
  });
  const d = points.map((point, index) => point ? `${points[index - 1] ? 'L' : 'M'} ${point.x} ${point.y}` : '').join(' ');

  return (
    <div className="bg-[#122329] border border-teal-400/15 rounded-2xl p-4 overflow-hidden">
      <svg viewBox={`0 0 ${width} ${height}`} className="w-full h-[220px] sm:h-[260px]" role="img" aria-label="Evolución de cartera">
        <defs>
          <linearGradient id="portfolioLine" x1="0" x2="1" y1="0" y2="0">
            <stop offset="0%" stopColor="#38BDF8" />
            <stop offset="55%" stopColor="#2DD4BF" />
            <stop offset="100%" stopColor="#FBBF24" />
          </linearGradient>
        </defs>
        {[0, 1, 2, 3].map((tick) => {
          const y = pad + tick * ((height - pad * 2) / 3);
          return <line key={tick} x1={pad} x2={width - pad} y1={y} y2={y} stroke="rgba(45,212,191,0.09)" strokeWidth="1" />;
        })}
        <path d={d} fill="none" stroke="url(#portfolioLine)" strokeWidth="4" strokeLinecap="round" strokeLinejoin="round" />
        {points.filter(Boolean).map((point) => (
          <g key={point.row.id || point.row.date}>
            <circle cx={point.x} cy={point.y} r="5" fill="#080F12" stroke={point.row.isComplete === false ? '#FBBF24' : '#2DD4BF'} strokeWidth="3" />
            <title>{`${point.row.date}${point.row.historyType === 'manual-baseline' ? ' (manual)' : point.row.isComplete === false ? ' (parcial)' : ''}: ${currency === 'ARS' ? fmtARS(point.value) : fmtUSD(point.value)}`}</title>
          </g>
        ))}
      </svg>
      <div className="flex justify-between gap-3 font-mono text-[11px] tracking-[0.12em] uppercase text-[#5B8A8A]">
        <span>{rows[0]?.date}</span>
        <span>{rows[rows.length - 1]?.date}</span>
      </div>
    </div>
  );
}
