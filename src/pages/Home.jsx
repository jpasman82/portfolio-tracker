import { useState, useEffect, useMemo, useSyncExternalStore } from 'react';
import { Link } from 'react-router-dom';
import LogoutButton from '../components/LogoutButton';
import { fetchAllPrices, needsClosingRefresh, getQuoteStatus, getMepRate, getCclRate, getPriceRows, subscribeToQuotes } from '../utils/priceService';
import { fetchRiskCountry } from '../utils/riskCountryService';
import { BROKERS, createEmptyBrokerData } from '../utils/brokers';
import { usePortfolioHistory } from '../utils/usePortfolioHistory';
import ClosingNotice from '../components/ClosingNotice';
import { fetchPortfolioValuation, refreshBrokerPrices } from '../utils/portfolioValuation';
import {
  actualizacionCercaDelCierre,
  actualizacionPosteriorAlCierre,
  esDespuesDelCierre,
  esMercadoAbierto,
  fechaMercadoKey,
} from '../utils/marketHours';
import { marketTape } from '../utils/marketTape';
import './Home.css';

const MS_POR_MINUTO = 60 * 1000;

const msHastaProximoMinuto = (date = new Date()) => {
  const transcurrido = date.getSeconds() * 1000 + date.getMilliseconds();
  return transcurrido === 0 ? MS_POR_MINUTO : MS_POR_MINUTO - transcurrido;
};

const KICKER = "font-mono text-[12px] tracking-[0.22em] uppercase text-teal-400 flex items-center gap-1.5";

function PortfolioSparkline({ rows }) {
  if (rows.length === 0) return null;

  const width = 420;
  const height = 96;
  const pad = 10;
  const values = rows.map((row) => row.value).filter(Number.isFinite);
  if (!values.length) return <p>Valuación pendiente.</p>;
  const min = Math.min(...values);
  const max = Math.max(...values);
  const range = max - min || 1;
  const points = rows.map((row, index) => {
    if (!Number.isFinite(row.value)) return null;
    const x = rows.length === 1 ? width / 2 : pad + (index * (width - pad * 2)) / (rows.length - 1);
    const y = height - pad - ((row.value - min) / range) * (height - pad * 2);
    return { ...row, x, y };
  });
  const line = points.map((point, index) => point ? `${points[index - 1] ? 'L' : 'M'} ${point.x} ${point.y}` : '').join(' ');

  return (
    <svg viewBox={`0 0 ${width} ${height}`} className="h-sparkline" role="img" aria-label="Evolucion de la cartera">
      {[0, 1, 2].map((tick) => {
        const y = pad + tick * ((height - pad * 2) / 2);
        return <line key={tick} x1={pad} x2={width - pad} y1={y} y2={y} stroke="rgba(45,212,191,0.08)" strokeWidth="1" />;
      })}
      <path d={line} fill="none" stroke="#2DD4BF" strokeWidth="4" strokeLinecap="round" strokeLinejoin="round" />
      {points.filter(Boolean).map((point) => (
        <circle key={point.date} cx={point.x} cy={point.y} r="4" fill="#080F12" stroke="#FBBF24" strokeWidth="2">
          <title>{`${point.date}: US$ ${point.value.toLocaleString('en-US', { maximumFractionDigits: 0 })}`}</title>
        </circle>
      ))}
    </svg>
  );
}

export default function Home() {
  const [brokerData, setBrokerData] = useState(() => createEmptyBrokerData());
  const [loading, setLoading] = useState(true);
  const [loadFailed, setLoadFailed] = useState(false);
  const [updatingPrices, setUpdatingPrices] = useState(false);
  const [latestGlobalUpdate, setLatestGlobalUpdate] = useState('');
  const [mep, setMep] = useState(null);
  const [cable, setCable] = useState(null);
  const [riskCountry, setRiskCountry] = useState(null);
  const [heldSymbols, setHeldSymbols] = useState(() => new Set());
  const priceRows = useSyncExternalStore(subscribeToQuotes, getPriceRows);
  const history = usePortfolioHistory({ recent: true });
  const portfolioSnapshots = history.snapshots;
  const [mercadoAbierto, setMercadoAbierto] = useState(() => esMercadoAbierto());


  const displayBalances = (valuation) => {
    const newBrokerData = createEmptyBrokerData();
    let latestTimestamp = 0;
    const missingPrices = new Set();
    const heldTickers = new Set();
    valuation.brokers.forEach(broker => {
      newBrokerData[broker.brokerId] = {
        balance: broker.netUsd,
        assetsTotal: broker.assetsUsd,
        debt: broker.debtUsd,
        updated: broker.lastUpdated ? new Date(broker.lastUpdated) : null,
      };
      broker.assets.forEach(asset => {
        if (asset.ticker) heldTickers.add(asset.ticker);
      });
      broker.missingPrices.forEach(ticker => missingPrices.add(ticker));
      if (broker.lastUpdated) latestTimestamp = Math.max(latestTimestamp, new Date(broker.lastUpdated).getTime());
    });

    setLoadFailed(false);
    setBrokerData(newBrokerData);
    setMep(getMepRate());
    setCable(getCclRate());
    setHeldSymbols(heldTickers);

    if (latestTimestamp > 0) {
      const d = new Date(latestTimestamp);
      setLatestGlobalUpdate(
        `Act: ${d.toLocaleDateString('es-AR', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })} hs${missingPrices.size > 0 ? ` · Cotización anterior: ${[...missingPrices].sort().join(', ')}` : ''}`
      );
    } else {
      setLatestGlobalUpdate('Sin registros');
    }
    return latestTimestamp;
  };

  const fetchBalances = async ({ loadFx = true, preview = false } = {}) => {
    try {
      const needsFx = loadFx && (getQuoteStatus().backup || !getMepRate() || !getCclRate());
      const quotes = needsFx ? fetchAllPrices().catch(err => {
        console.warn('[Home] Cotizaciones MEP/Cable:', err.message);
      }) : null;
      const valuation = await fetchPortfolioValuation({ refreshPrices: false });
      const timestamp = displayBalances(valuation);
      setLoading(false);
      if (!preview) {
        fetchRiskCountry()
          .then(setRiskCountry)
          .catch((err) => console.warn('[Home] Riesgo pais:', err.message));
      }
      if (quotes) {
        await quotes;
        return displayBalances(await fetchPortfolioValuation({ refreshPrices: false }));
      }
      return timestamp;
    } catch (e) {
      setLoadFailed(true);
      console.error('[fetchBalances]', e);
      return 0;
    } finally {
      setLoading(false);
    }
  };


  const handleUpdatePrices = async (silencioso = false, options = {}) => {
    const ahora = new Date();
    if (!esMercadoAbierto(ahora)) {
      setMercadoAbierto(false);
      const latestTimestamp = await fetchBalances();
      const yaActualizoPostCierre = actualizacionPosteriorAlCierre(latestTimestamp, ahora);
      const puedeTomarFotoCierre = options.allowClosedRefresh && !yaActualizoPostCierre;

      if (!puedeTomarFotoCierre) {
        if (!silencioso) {
          const mensaje = yaActualizoPostCierre
            ? 'Mercado cerrado: los precios ya fueron actualizados después del cierre. Se volverán a actualizar cuando abra el mercado.'
            : 'Mercado cerrado: no se actualizan precios fuera de 10:30 a 17:00 hs.';
          alert(mensaje);
        }
        return false;
      }
    }

    if (!silencioso) setUpdatingPrices(true);
    try {
      const updated = await refreshBrokerPrices({ force: !silencioso });
      await fetchBalances({ loadFx: false });
      return updated;
    } catch (error) {
      if (!silencioso) alert(`Error al actualizar: ${error.message}`);
      else console.error('[auto-refresh] Error:', error.message);
      return false;
    } finally {
      if (!silencioso) setUpdatingPrices(false);
    }
  };

  useEffect(() => {
    const init = async () => {
      const abierto = esMercadoAbierto();
      setMercadoAbierto(abierto);
      if (abierto) {
        // Share the in-flight request with the regular refresh. The saved
        // valuation can render while the first BYMA response is in transit.
        void fetchAllPrices().catch(err => console.warn('[Home] BYMA:', err.message));
        await fetchBalances({ loadFx: false, preview: true });
        if (refreshActivo) await handleUpdatePrices(true);
      } else {
        const latestTimestamp = await fetchBalances();
        const ahora = new Date();
        const closeRefreshKey = `close-refresh:${fechaMercadoKey(ahora)}`;
        const necesitaFotoCierre =
          esDespuesDelCierre(ahora) &&
          !actualizacionPosteriorAlCierre(latestTimestamp, ahora) &&
          !actualizacionCercaDelCierre(latestTimestamp, ahora) &&
          sessionStorage.getItem(closeRefreshKey) !== 'done';

        if (necesitaFotoCierre) {
          const updated = await handleUpdatePrices(true, {
            allowClosedRefresh: true,
          });
          if (updated) sessionStorage.setItem(closeRefreshKey, 'done');
        } else if (
          esDespuesDelCierre(ahora) &&
          sessionStorage.getItem(closeRefreshKey) !== 'done' &&
          (actualizacionPosteriorAlCierre(latestTimestamp, ahora) || actualizacionCercaDelCierre(latestTimestamp, ahora))
        ) {
          sessionStorage.setItem(closeRefreshKey, 'done');
        }
      }
    };
    let refreshActivo = true;
    init();
    const estadoMercado = setInterval(() => {
      setMercadoAbierto(esMercadoAbierto());
    }, 30 * 1000);

    let refreshTimer = null;
    const programarProximoRefresh = () => {
      refreshTimer = setTimeout(async () => {
        if (!refreshActivo) return;
        const abierto = esMercadoAbierto();
        setMercadoAbierto(abierto);
        if (abierto) await handleUpdatePrices(true);
        else if (needsClosingRefresh()) await fetchBalances();
        if (refreshActivo) programarProximoRefresh();
      }, msHastaProximoMinuto());
    };

    programarProximoRefresh();

    return () => {
      refreshActivo = false;
      clearInterval(estadoMercado);
      clearTimeout(refreshTimer);
    };
  }, []); // eslint-disable-line react-hooks/exhaustive-deps -- market timers start once

  const brokers = BROKERS.map((broker) => ({ ...broker, ...brokerData[broker.id] }));

  const tickerTape = useMemo(() => marketTape(heldSymbols, priceRows, portfolioSnapshots),
    [heldSymbols, priceRows, portfolioSnapshots]);
  const pendingClose = priceRows.some(row => row.source === 'trade' && heldSymbols.has(row.ticker));
  const tickerTapeItems = [...tickerTape, ...tickerTape];

  const totalActivos = brokers.reduce((sum, b) => sum + (b.assetsTotal || 0), 0);
  const totalDeuda   = brokers.reduce((sum, b) => sum + (b.debt || 0), 0);
  const totalNeto    = brokers.reduce((sum, b) => sum + b.balance, 0);
  const netLabel = totalNeto.toLocaleString('en-US', { maximumFractionDigits: 0 });
  const todayKey = fechaMercadoKey(new Date());
  const previousSnapshot = [...portfolioSnapshots]
    .reverse()
    .find((snapshot) => snapshot.date < todayKey) || null;
  const latestSnapshot = portfolioSnapshots[portfolioSnapshots.length - 1] || null;
  const comparisonSnapshot = previousSnapshot || latestSnapshot;
  const baseUsd = comparisonSnapshot?.totals?.netUsd;
  const dailyDeltaUsd = comparisonSnapshot?.isComplete !== false && Number.isFinite(baseUsd) ? totalNeto - baseUsd : null;
  const dailyDeltaPct = dailyDeltaUsd !== null && baseUsd
    ? (dailyDeltaUsd / comparisonSnapshot.totals.netUsd) * 100
    : null;
  const sparkRows = portfolioSnapshots
    .slice(-9)
    .map((snapshot) => ({ date: snapshot.date, value: snapshot.isComplete === false ? null : snapshot.totals?.netUsd }));
  const hasTodayInSpark = sparkRows.some((row) => row.date === todayKey);
  const sparklineRows = totalNeto > 0 && !hasTodayInSpark
    ? [...sparkRows, { date: todayKey, value: totalNeto }]
    : sparkRows;
  const cableVsMep = mep > 0 && cable > 0 ? ((cable / mep) - 1) * 100 : null;
  const formatUsdSigned = (value) => {
    if (value === null || value === undefined) return 'Sin historial';
    const sign = value > 0 ? '+' : value < 0 ? '-' : '';
    return `${sign}US$ ${Math.abs(value).toLocaleString('en-US', { maximumFractionDigits: 0 })}`;
  };
  const formatPctSigned = (value) => (
    value !== null && value !== undefined
      ? `${value > 0 ? '+' : ''}${value.toLocaleString('es-AR', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}%`
      : 'Sin datos'
  );
  const formatFxRate = (value) =>
    value > 0 ? `$ ${value.toLocaleString('es-AR', { maximumFractionDigits: 0 })}` : 'Sin datos';
  const formatCableVsMep = (value) =>
    value !== null
      ? `${value > 0 ? '+' : ''}${value.toLocaleString('es-AR', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}%`
      : 'Sin datos';
  const riskCountryDirection =
    riskCountry?.change > 0 ? 'up' : riskCountry?.change < 0 ? 'down' : 'flat';

  if (loadFailed && !latestGlobalUpdate) return (
    <div className="h-page flex flex-col items-center justify-center gap-3">
      <p>No se pudo cargar la cartera.</p>
      <button className="p-3 text-teal-400" onClick={() => fetchBalances()}>Reintentar</button>
    </div>
  );

  if (loading) return (
    <div className="flex justify-center items-center min-h-screen bg-[#080F12]">
      <div className="flex flex-col items-center gap-4">
        <div className="w-10 h-10 border-2 border-[#1e3040] border-t-teal-400 rounded-full animate-spin" />
        <p className="font-mono text-[13px] tracking-[0.22em] uppercase text-[#5B8A8A] animate-pulse">Cargando Portfolio...</p>
      </div>
    </div>
  );

  return (
    <div className="h-page relative">
      <div className="pointer-events-none absolute top-[-150px] right-[-200px] w-[600px] h-[500px] rounded-full bg-teal-400/[0.04] blur-[100px]" />

      {/* Header */}
      <div className="h-header flex justify-between items-center mb-5 relative z-10">
        <div>
          <p className={KICKER}>
            <span className="w-1.5 h-1.5 rounded-full bg-teal-400 shadow-[0_0_8px_#2DD4BF]" />
            Portfolio Manager
          </p>
          <h2 className="h-page-name text-3xl font-black tracking-tight text-[#F0FAFA] mt-0.5">Marcos</h2>
        </div>
        <div className="h-actions flex flex-wrap justify-end gap-2">
          <div className={`h-market-status ${mercadoAbierto ? 'is-live' : 'is-closed'}`}>
            <span className="h-market-dot" />
            <span>{mercadoAbierto ? 'En vivo' : 'Mercado cerrado'}</span>
          </div>
          <button
            aria-label="Actualizar precios"
            onClick={() => handleUpdatePrices(false)}
            disabled={updatingPrices}
            className="w-10 h-10 rounded-xl bg-[#122329] border border-teal-400/15 hover:border-teal-400/30 flex items-center justify-center text-teal-400 transition-colors disabled:opacity-50"
          >
            <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round" className={updatingPrices ? 'animate-spin' : ''}>
              <path d="M21 2v6h-6M3 12a9 9 0 0 1 15-6.7L21 8M3 22v-6h6M21 12a9 9 0 0 1-15 6.7L3 16"/>
            </svg>
          </button>
          <Link
            to="/evolucion"
            className="w-10 h-10 rounded-xl bg-[#122329] border border-teal-400/15 hover:border-teal-400/30 flex items-center justify-center text-teal-400 transition-colors"
            title="Evolución"
          >
            <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round">
              <path d="M3 17l6-6 4 4 8-8"/>
              <path d="M14 7h7v7"/>
            </svg>
          </Link>
          <LogoutButton />
          <div className="h-avatar w-10 h-10 rounded-xl bg-teal-400 flex items-center justify-center text-[#080F12] font-black text-sm">M</div>
        </div>
      </div>

      {/* Summary card */}
      <div className="h-summary-card bg-[#122329] border border-teal-400/20 rounded-2xl mb-5 relative overflow-hidden shadow-[0_20px_40px_rgba(0,0,0,0.3)]">
        <div className="pointer-events-none absolute top-[-60px] right-[-60px] w-[250px] h-[250px] rounded-full bg-teal-400/[0.06] blur-[60px]" />

        <div className="h-summary-main p-5 relative z-10">
          <p className={`${KICKER} mb-3`}>
            <span className="w-1.5 h-1.5 rounded-full bg-teal-400 shadow-[0_0_8px_#2DD4BF]" />
            Balance Neto Consolidado
          </p>
          <div className="h-net-line flex items-baseline gap-2">
            <span className="h-total-amount-prefix text-lg text-[#A8C8C8] font-mono">US$</span>
            <span className="h-total-amount font-black tracking-tight text-[#F0FAFA]"
              style={{ '--digits': Math.max(10, netLabel.length) }}>
              {netLabel}
            </span>
          </div>
          <div className="h-last-update font-mono text-[12px] tracking-[0.12em] uppercase text-[#A8C8C8] mt-2">
            {latestGlobalUpdate}{pendingClose && ' · Cierre pendiente'}
          </div>
          {comparisonSnapshot && (
            <div className="h-daily-change mt-3">
              <span className="h-daily-label">vs {comparisonSnapshot.date}{comparisonSnapshot.historyType === 'manual-baseline' ? ' · referencia manual' : comparisonSnapshot.isComplete === false ? ' · cierre parcial' : ''}</span>
              <span className={`h-daily-value ${dailyDeltaUsd >= 0 ? 'is-up' : 'is-down'}`}>
                {formatUsdSigned(dailyDeltaUsd)} · {formatPctSigned(dailyDeltaPct)}
              </span>
            </div>
          )}
        </div>

        <div className="h-summary-stats border-t border-teal-400/10 px-5 py-4 grid grid-cols-2 gap-5">
          <div className="h-totals sm:space-y-4">
            <div>
              <div className="font-mono text-[11px] tracking-[0.22em] uppercase text-[#5B8A8A] mb-1">Total Activos</div>
              <div className="h-summary-sub-amount font-bold text-[#F0FAFA]">
                US$ {totalActivos.toLocaleString('en-US', { maximumFractionDigits: 0 })}
              </div>
            </div>
            <div className="h-summary-stats-debt">
              <div className="font-mono text-[11px] tracking-[0.22em] uppercase text-red-400/70 mb-1">Deuda / Caución</div>
              <div className="h-summary-sub-amount font-bold text-red-400">
                - US$ {totalDeuda.toLocaleString('en-US', { maximumFractionDigits: 0 })}
              </div>
              <div className="font-mono text-[11px] text-[#5B8A8A] mt-0.5 leading-tight">
                <div>{totalActivos > 0 ? ((totalDeuda / totalActivos) * 100).toFixed(1) : '0.0'}% s/ Activo</div>
                <div>{totalNeto > 0 ? ((totalDeuda / totalNeto) * 100).toFixed(1) : '—'}% s/ PN</div>
              </div>
            </div>
          </div>

          <div className="h-market-data sm:space-y-2.5">
            <div className="flex items-baseline justify-between gap-2">
              <span className="font-mono text-[11px] tracking-[0.16em] uppercase text-[#5B8A8A]">Dólar MEP</span>
              <span className={`font-bold whitespace-nowrap ${mep > 0 ? 'text-[#F0FAFA]' : 'text-[#5B8A8A]'}`}>{formatFxRate(mep)}</span>
            </div>
            <div className="flex items-baseline justify-between gap-2">
              <span className="font-mono text-[11px] tracking-[0.16em] uppercase text-[#5B8A8A]">Dólar Cable</span>
              <span className={`font-bold whitespace-nowrap ${cable > 0 ? 'text-[#F0FAFA]' : 'text-[#5B8A8A]'}`}>{formatFxRate(cable)}</span>
            </div>
            <div className="flex items-baseline justify-between gap-2">
              <span className="font-mono text-[11px] tracking-[0.16em] uppercase text-[#5B8A8A]">Cable vs MEP</span>
              <span className={`font-bold whitespace-nowrap ${cableVsMep !== null ? 'text-[#F0FAFA]' : 'text-[#5B8A8A]'}`}>
                {formatCableVsMep(cableVsMep)}
              </span>
            </div>
            {riskCountry?.value !== null && riskCountry?.value !== undefined && (
              <div className="h-risk-row flex items-baseline justify-between gap-2">
                <span className="font-mono text-[11px] tracking-[0.16em] uppercase text-[#5B8A8A]">Riesgo País</span>
                <span className="h-risk-country justify-end text-right">
                  <span className="font-bold text-[#F0FAFA] whitespace-nowrap">
                    {riskCountry.value.toLocaleString('es-AR', { maximumFractionDigits: 0 })} pts
                  </span>
                  {riskCountry.change !== null && (
                    <span className={`h-risk-change h-risk-${riskCountryDirection}`}>
                      {riskCountry.change > 0 ? '+' : ''}
                      {riskCountry.change.toLocaleString('es-AR', { maximumFractionDigits: 0 })} pts
                      {riskCountry.changePercent !== null && (
                        <> ({riskCountry.changePercent > 0 ? '+' : ''}{riskCountry.changePercent.toLocaleString('es-AR', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}%)</>
                      )}
                    </span>
                  )}
                </span>
              </div>
            )}
          </div>
        </div>
      </div>

      {(sparklineRows.length > 0 || history.unavailable || history.alerts.length > 0) && (
        <Link to="/evolucion" className="h-evolution-card relative z-10">
          <div className="h-evolution-head">
            <div>
              <div className="font-mono text-[11px] tracking-[0.22em] uppercase text-[#5B8A8A]">Evolución USD</div>
              <div className="h-evolution-title">Cartera diaria</div>
            </div>
            <div className={`h-evolution-change ${dailyDeltaUsd === null || dailyDeltaUsd >= 0 ? 'is-up' : 'is-down'}`}>
              {dailyDeltaUsd === null ? 'Sin base' : formatPctSigned(dailyDeltaPct)}
            </div>
          </div>
          <PortfolioSparkline rows={sparklineRows} />
          <ClosingNotice history={history} compact />
          <div className="h-evolution-foot">
            <span>{sparklineRows[0]?.date}</span>
            <span>{sparklineRows[sparklineRows.length - 1]?.date}</span>
          </div>
        </Link>
      )}

      <div className="h-ticker-tape relative z-10">
        <div className="h-ticker-label">Mercado</div>
        <div className="h-ticker-viewport">
          {tickerTapeItems.length === 0 ? (
            <span className="h-ticker-flat">Sin cotizaciones disponibles</span>
          ) : (
            <div className="h-ticker-track" style={{ animationDuration: Math.max(12, tickerTape.length * (pendingClose ? 2.4 : 1.8)) + 's' }}>
              {tickerTapeItems.map((item, index) => {
                const direction = item.change > 0 ? 'up' : item.change < 0 ? 'down' : 'flat';
                return (
                  <div key={`${item.ticker}-${index}`} className="h-ticker-item" aria-hidden={index >= tickerTape.length}>
                    <span className="h-ticker-symbol">{item.ticker}</span>
                    <span className={`h-ticker-${direction}`}>{item.label}</span>
                    {item.dateLabel && <span className="h-ticker-date">{item.dateLabel}</span>}
                  </div>
                );
              })}
            </div>
          )}
        </div>
      </div>

      {/* Brokers section */}
      <p className={`${KICKER} mb-3`}>
        <span className="w-1.5 h-1.5 rounded-full bg-teal-400 shadow-[0_0_8px_#2DD4BF]" />
        <span className="h-section-title">Composición por Broker</span>
      </p>

      <div className="h-broker-grid">
        {brokers.map(b => {
          const percentage = totalNeto > 0 ? ((b.balance / totalNeto) * 100).toFixed(1) : 0;
          const debtPct = b.assetsTotal > 0 ? (b.debt / b.assetsTotal) * 100 : 0;
          const balanceCCL = b.id === 'jpm' && mep > 0 && cable > 0
            ? b.balance * mep / cable
            : null;

          return (
            <Link key={b.id} to={`/broker/${b.id}`} style={{ textDecoration: 'none', color: 'inherit', display: 'block' }}>
              <div className="h-broker-card bg-[#122329] border border-teal-400/10 hover:border-teal-400/25 rounded-2xl transition-colors">
                <div className="h-card-head">
                  <div className="h-card-logo-wrap rounded-xl flex items-center justify-center shrink-0">
                    <img
                      loading="lazy" decoding="async"
                      src={b.logo}
                      alt={`${b.name} logo`}
                      className="h-broker-logo"
                      onError={(e) => {
                        e.target.style.display = 'none';
                        e.target.parentNode.innerHTML = `<span style="font-weight:900;color:#122329;font-size:11px;">${b.name.substring(0, 3).toUpperCase()}</span>`;
                      }}
                    />
                  </div>
                  <div className="h-broker-name font-bold text-[#F0FAFA]">{b.name}</div>
                  <div className="h-broker-pct font-mono text-teal-400/60">{percentage}%</div>
                </div>

                <div className="h-card-balance">
                  <div className="h-balance font-black text-teal-400">
                    US$ {b.balance.toLocaleString('en-US', { maximumFractionDigits: 0 })}
                  </div>
                  {balanceCCL !== null && (
                    <div className="h-cable-val font-mono text-[#5B8A8A]">
                      Cable US$ {balanceCCL.toLocaleString('en-US', { maximumFractionDigits: 0 })}
                    </div>
                  )}
                </div>

                {b.debt > 0 && (
                  <div className="h-card-stats">
                    <div className="h-stat-row">
                      <span className="h-stat-label font-mono">Total Activos</span>
                      <span className="h-stat-value font-bold text-[#F0FAFA]">
                        US$ {b.assetsTotal.toLocaleString('en-US', { maximumFractionDigits: 0 })}
                      </span>
                    </div>
                    <div className="h-stat-row">
                      <span className="h-stat-label font-mono is-debt">Deuda</span>
                      <span className="h-stat-value font-bold text-red-400">
                        US$ {b.debt.toLocaleString('en-US', { maximumFractionDigits: 0 })}
                        <span className="h-stat-pct">({debtPct.toFixed(1)}%)</span>
                      </span>
                    </div>
                  </div>
                )}

                <div className="h-progress-track bg-[#0C1518] rounded-full overflow-hidden">
                  <div style={{ width: `${percentage}%`, height: '100%', backgroundColor: 'rgba(45,212,191,0.4)', borderRadius: '9999px' }} />
                </div>
              </div>
            </Link>
          );
        })}
      </div>

    </div>
  );
}
