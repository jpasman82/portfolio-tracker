import { useNavigationState } from '../utils/navigationState';
import EvolutionChart from '../components/EvolutionChart';
import { fmtUSD, fmtARS, fmtPct, percentChange } from '../utils/historyValues';
import { useMemo, useState } from 'react';
import LogoutButton from '../components/LogoutButton';
import { usePortfolioHistory } from '../utils/usePortfolioHistory';
import ClosingNotice from '../components/ClosingNotice';
import { saveManualPortfolioSnapshot } from '../utils/portfolioSnapshots';
import { hasCompleteOfficialValuation } from '../utils/portfolioHistoryRows';
import { parseNum } from '../utils/numberFormat';

const KICKER = "font-mono text-[12px] tracking-[0.22em] uppercase text-teal-400 flex items-center gap-1.5";

const RANGE_OPTIONS = [
  { id: '1D', label: '1D' },
  { id: '5D', label: '5D' },
  { id: '30D', label: '30D' },
  { id: '1Y', label: '1A' },
  { id: 'YTM', label: 'YTM' },
];

const dateKey = (date = new Date()) => {
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, '0');
  const day = String(date.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
};

const yesterdayKey = () => {
  const date = new Date();
  date.setDate(date.getDate() - 1);
  return dateKey(date);
};

const parseInputNumber = parseNum;

const parseSnapshotDate = (value) => {
  const [year, month, day] = value.split('-').map(Number);
  return new Date(year, month - 1, day);
};

const addDays = (date, days) => {
  const next = new Date(date);
  next.setDate(next.getDate() + days);
  return next;
};

const filterSnapshotsByRange = (rows, range) => {
  if (rows.length <= 1) return rows;
  if (range === '1D') return rows.slice(-2);

  const last = rows[rows.length - 1];
  const lastDate = parseSnapshotDate(last.date);
  let startDate;

  if (range === 'YTM') {
    startDate = new Date(lastDate.getFullYear(), 0, 1);
  } else {
    const days = range === '5D' ? 5 : range === '30D' ? 30 : 365;
    startDate = addDays(lastDate, -days);
  }

  const filtered = rows.filter((row) => parseSnapshotDate(row.date) >= startDate);
  if (filtered.length > 1) return filtered;

  const previous = [...rows].reverse().find((row) => parseSnapshotDate(row.date) < startDate);
  return previous ? [previous, ...filtered] : filtered;
};

export default function PortfolioHistory() {
  const history = usePortfolioHistory();
  const { snapshots, loading, reload: loadSnapshots } = history;
  const [savingBaseline, setSavingBaseline] = useState(false);
  const [currency, setCurrency] = useNavigationState('currency', 'USD');
  const [range, setRange] = useNavigationState('range', '30D');
  const [error, setError] = useState('');
  const [success, setSuccess] = useState('');
  const [baselineDate, setBaselineDate] = useState(() => yesterdayKey());
  const [baselineUsd, setBaselineUsd] = useState('');
  const [baselineMep, setBaselineMep] = useState('');

  const filteredSnapshots = useMemo(() => filterSnapshotsByRange(snapshots, range), [range, snapshots]);

  const summary = useMemo(() => {
    if (filteredSnapshots.length === 0) return null;
    const first = filteredSnapshots[0];
    const last = filteredSnapshots[filteredSnapshots.length - 1];
    return {
      first,
      last,
      usdChange: percentChange(first, last, 'netUsd'),
      arsChange: percentChange(first, last, 'netArs'),
      count: filteredSnapshots.length,
    };
  }, [filteredSnapshots]);

  const saveBaseline = async () => {
    setSavingBaseline(true);
    setError('');
    setSuccess('');
    try {
      const saved = await saveManualPortfolioSnapshot({
        date: baselineDate,
        netUsd: parseInputNumber(baselineUsd),
        mepRate: baselineMep.trim() ? parseInputNumber(baselineMep) : null,
      });
      setBaselineUsd('');
      setBaselineMep('');
      const result = await loadSnapshots();
      const official = result?.official.find(row => row.date === baselineDate);
      const verifiedManual = result?.manual.find(row => row.date === saved.date
        && row.totals?.netUsd === saved.totals.netUsd && row.rates?.mep === saved.rates.mep);
      if (!verifiedManual || result.manualUnavailable) {
        setSuccess('Referencia guardada. No se pudo verificar el historial actualizado.');
      } else if (hasCompleteOfficialValuation(official)) {
        setSuccess('Referencia guardada. El cierre automático completo de esa fecha sigue siendo prioritario.');
      } else {
        setSuccess(`Valuación manual del ${baselineDate.split('-').reverse().join('/')} guardada.`);
      }
    } catch (err) {
      setError(`No se pudo guardar la referencia: ${err.message}`);
    } finally {
      setSavingBaseline(false);
    }
  };

  return (
    <div className="px-5 pt-8 pb-28 max-w-[920px] mx-auto font-[Space_Grotesk,system-ui,sans-serif] bg-[#080F12] min-h-screen relative overflow-hidden">
      <div className="pointer-events-none absolute top-[-150px] right-[-200px] w-[600px] h-[500px] rounded-full bg-teal-400/[0.04] blur-[100px]" />

      <div className="bg-[#122329] border border-teal-400/15 p-5 rounded-2xl mb-5 shadow-[0_20px_40px_rgba(0,0,0,0.3)] relative z-10">
        <p className={KICKER}>
          <span className="w-1.5 h-1.5 rounded-full bg-teal-400 shadow-[0_0_8px_#2DD4BF]" />
          Historial de Valuación
        </p>
        <div className="flex flex-wrap items-end justify-between gap-3 mt-1">
          <div>
            <h2 className="text-2xl sm:text-4xl font-black tracking-tight text-[#F0FAFA]">Evolución</h2>
            <p className="font-mono text-[12px] tracking-[0.12em] uppercase text-[#5B8A8A] mt-1">
              {snapshots.length} registros diarios · {summary?.count || 0} en vista
            </p>
          </div>
          <LogoutButton />
        </div>
      </div>

      <div className="relative z-10">
        <ClosingNotice history={history} onCompleteManually={savingBaseline ? undefined : date => {
          setBaselineDate(date);
          setError('');
          setSuccess('');
        }} />
        {success && <div role="status" className="bg-teal-400/10 border border-teal-400/25 text-teal-200 rounded-xl px-4 py-3 text-sm mb-4">{success}</div>}
        {history.manualUnavailable && <div role="alert" className="text-amber-200 text-sm mb-4">No se pudieron consultar las referencias manuales.</div>}
        {(error || history.historyError) && (
          <div className="bg-red-400/10 border border-red-400/25 text-red-300 rounded-xl px-4 py-3 font-mono text-[12px] tracking-[0.08em] uppercase mb-4">
            {error || 'No se pudo cargar el historial completo.'}
          </div>
        )}

        <div className="bg-[#122329] border border-teal-400/15 rounded-2xl p-4 mb-4">
          <div className="flex flex-wrap items-end gap-3">
            <div className="flex-1 min-w-[130px]">
              <label className="block font-mono text-[10px] tracking-[0.18em] uppercase text-[#5B8A8A] mb-1">Fecha</label>
              <input
                type="date"
                disabled={savingBaseline}
                value={baselineDate}
                onChange={(event) => setBaselineDate(event.target.value)}
                className="w-full px-3 py-2.5 bg-[#0C1518] border border-teal-400/15 text-[#F0FAFA] rounded-lg text-sm outline-none"
              />
            </div>
            <div className="flex-1 min-w-[150px]">
              <label className="block font-mono text-[10px] tracking-[0.18em] uppercase text-[#5B8A8A] mb-1">Valor USD</label>
              <input
                type="text"
                inputMode="decimal"
                disabled={savingBaseline}
                placeholder="110000"
                value={baselineUsd}
                onChange={(event) => setBaselineUsd(event.target.value)}
                className="w-full px-3 py-2.5 bg-[#0C1518] border border-teal-400/15 text-[#F0FAFA] rounded-lg text-sm outline-none"
              />
            </div>
            <div className="flex-1 min-w-[130px]">
              <label className="block font-mono text-[10px] tracking-[0.18em] uppercase text-[#5B8A8A] mb-1">MEP opcional</label>
              <input
                type="text"
                inputMode="decimal"
                disabled={savingBaseline}
                placeholder="1430"
                value={baselineMep}
                onChange={(event) => setBaselineMep(event.target.value)}
                className="w-full px-3 py-2.5 bg-[#0C1518] border border-teal-400/15 text-[#F0FAFA] rounded-lg text-sm outline-none"
              />
            </div>
            <button
              onClick={saveBaseline}
              disabled={savingBaseline}
              className="font-mono text-[11px] uppercase tracking-[0.12em] px-4 py-2.5 bg-teal-400/10 border border-teal-400/20 hover:border-teal-400/50 text-teal-400 rounded-lg transition-colors disabled:opacity-60"
            >
              {savingBaseline ? 'Guardando...' : 'Guardar valuación'}
            </button>
          </div>
        </div>

        {loading ? (
          <div className="flex justify-center items-center py-24">
            <div className="w-10 h-10 border-2 border-[#1e3040] border-t-teal-400 rounded-full animate-spin" />
          </div>
        ) : snapshots.length === 0 ? (
          <div className="bg-[#122329] border border-teal-400/15 rounded-2xl p-8 text-center">
            <p className="font-bold text-[#F0FAFA] mb-2">Todavía no hay registros.</p>
            <p className="font-mono text-[12px] tracking-[0.12em] uppercase text-[#5B8A8A]">El cierre oficial se genera automáticamente; también podés guardar una referencia manual.</p>
          </div>
        ) : (
          <>
            <div className="grid sm:grid-cols-3 gap-3 mb-4">
              <div className="bg-[#122329] border border-teal-400/15 rounded-xl p-4">
                <div className="font-mono text-[11px] tracking-[0.18em] uppercase text-[#5B8A8A] mb-1">{summary.last.historyType === 'manual-baseline' ? 'Referencia manual' : summary.last.isComplete === false ? (Number.isFinite(summary.last.totals?.netUsd) ? 'Valor estimado' : 'Valor parcial') : 'Valor actual'}</div>
                <div className="text-2xl font-black text-teal-400">{fmtUSD(summary.last.totals?.netUsd)}</div>
                <div className="font-mono text-[12px] text-[#A8C8C8] mt-1">{fmtARS(summary.last.totals?.netArs)}</div>
              </div>
              <div className="bg-[#122329] border border-teal-400/15 rounded-xl p-4">
                <div className="font-mono text-[11px] tracking-[0.18em] uppercase text-[#5B8A8A] mb-1">Variación USD</div>
                <div className={`text-2xl font-black ${summary.usdChange >= 0 ? 'text-teal-300' : 'text-red-300'}`}>{fmtPct(summary.usdChange)}</div>
                <div className="font-mono text-[12px] text-[#5B8A8A] mt-1">desde {summary.first.date}</div>
              </div>
              <div className="bg-[#122329] border border-teal-400/15 rounded-xl p-4">
                <div className="font-mono text-[11px] tracking-[0.18em] uppercase text-[#5B8A8A] mb-1">Variación ARS</div>
                <div className={`text-2xl font-black ${summary.arsChange >= 0 ? 'text-teal-300' : 'text-red-300'}`}>{fmtPct(summary.arsChange)}</div>
                <div className="font-mono text-[12px] text-[#5B8A8A] mt-1">MEP {fmtARS(summary.last.rates?.mep)}</div>
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-3 mb-4">
              <div className="flex bg-[#0C1518] border border-teal-400/10 rounded-lg p-0.5 w-fit">
                {['USD', 'ARS'].map((mode) => (
                  <button
                    key={mode}
                    onClick={() => setCurrency(mode)}
                    className={`px-4 py-1.5 rounded-md font-mono text-[11px] uppercase tracking-[0.1em] transition-colors ${currency === mode ? 'bg-teal-400/10 text-teal-300 border border-teal-400/30' : 'text-[#5B8A8A]'}`}
                  >
                    {mode}
                  </button>
                ))}
              </div>
              <div className="flex bg-[#0C1518] border border-teal-400/10 rounded-lg p-0.5 w-fit">
                {RANGE_OPTIONS.map((option) => (
                  <button
                    key={option.id}
                    onClick={() => setRange(option.id)}
                    className={`px-3 py-1.5 rounded-md font-mono text-[11px] uppercase tracking-[0.1em] transition-colors ${range === option.id ? 'bg-teal-400/10 text-teal-300 border border-teal-400/30' : 'text-[#5B8A8A]'}`}
                  >
                    {option.label}
                  </button>
                ))}
              </div>
            </div>

            <EvolutionChart rows={filteredSnapshots} currency={currency} />

            <div className="bg-[#122329] border border-teal-400/15 rounded-2xl overflow-hidden mt-4">
              {filteredSnapshots.slice().reverse().map((row) => (
                <div key={row.id || row.date} className="grid grid-cols-[1fr_auto] sm:grid-cols-[140px_1fr_1fr_100px] gap-3 items-center px-4 py-3 border-b border-teal-400/5 last:border-b-0">
                  <div className="font-mono text-[13px] font-bold text-[#F0FAFA]">{row.date}
                    {row.historyType === 'manual-baseline' && <div className="text-xs text-teal-300">Referencia manual{!Number.isFinite(row.rates?.mep) ? ' · MEP pendiente' : ''}</div>}
                    {row.isComplete === false && <div className="text-xs text-amber-300">
                      {row.phase === 'AWAITING_QUOTES' ? 'Posiciones guardadas · Esperando precios' : 'Cierre parcial'}
                      {row.phase !== 'AWAITING_QUOTES' && row.missing?.length ? ' · falta ' + [...new Set(row.missing.map((item) => item.ticker))].join(', ') : ''}
                      {row.fallbackPrices?.length > 0 && <div>Precios de referencia: {row.fallbackPrices.map((q) => q.providerSymbol + (q.referenceDate ? ' (cierre del ' + q.referenceDate : ' (observado el ' + q.providerDate) + ')').join(', ')}</div>}
                      {Object.entries(row.estimatedRates ?? {}).map(([name, rate]) => (
                        <div key={name}>{name.toUpperCase()} estimado con el cierre del {rate.referenceDate}</div>
                      ))}
                    </div>}
                    {row.calendar?.provisional && <div className="text-xs text-amber-300">Calendario provisorio</div>}
                  </div>
                  <div className="text-right sm:text-left font-bold text-teal-300">{fmtUSD(row.totals?.netUsd)}</div>
                  <div className="hidden sm:block font-mono text-[13px] text-[#A8C8C8]">{fmtARS(row.totals?.netArs)}</div>
                  <div className="hidden sm:block text-right font-mono text-[12px] text-[#5B8A8A]">{fmtARS(row.rates?.mep)}</div>
                </div>
              ))}
            </div>
          </>
        )}
      </div>

    </div>
  );
}
