import { useState, useEffect } from 'react';
import { useRef } from 'react';
import { collection, getDocs } from 'firebase/firestore';
import { db } from '../firebase/config';
import StrategyLedgerCard from '../features/strategies/StrategyLedgerCard';
import { deleteLegacyStrategy } from '../features/strategies/strategyRepository';
import { Link } from 'react-router-dom';
import AppBottomNav from '../components/AppBottomNav';
import LogoutButton from '../components/LogoutButton';
import { fetchStrategyMarketPrices, previousStrategyMarket, strategyLivePrices } from '../features/strategies/strategyMarketPrices';
import { useHideBottomNavOnScroll } from '../utils/useHideBottomNavOnScroll';
import { parseNum } from '../utils/numberFormat';
import { esDespuesDelCierre, esMercadoAbierto, fechaMercadoKey } from '../utils/marketHours';

const KICKER = "font-mono text-[12px] tracking-[0.22em] uppercase text-teal-400 flex items-center gap-1.5";
const MS_POR_MINUTO = 60 * 1000;
const msHastaProximoMinuto = (date = new Date()) => {
  const transcurrido = date.getSeconds() * 1000 + date.getMilliseconds();
  return transcurrido === 0 ? MS_POR_MINUTO : MS_POR_MINUTO - transcurrido;
};

async function loadStrategyEvents(onStoredEvents, force) {
  const marketRequest = fetchStrategyMarketPrices({ force });
  const querySnapshot = await getDocs(collection(db, 'rotations'));
  const rotations = querySnapshot.docs.map(document => ({ id: document.id, ...document.data() }));
  rotations.sort((a, b) => a.isClosed === b.isClosed
    ? new Date(b.tradeDate) - new Date(a.tradeDate) : a.isClosed ? 1 : -1);
  if (onStoredEvents) {
    const previous = previousStrategyMarket();
    onStoredEvents(previous ? valueStrategies(rotations, previous) : rotations, !previous);
  }
  return valueStrategies(rotations, await marketRequest);
}

function valueStrategies(rotations, market) {

  return rotations.map(rotation => {
    if (rotation.isClosed) return rotation;
    const positions = rotation.ledgerBalances?.positions || rotation.boughtAssetsFromDb || rotation.boughtAssets || [];
    const currentPricesFromByma = {
      ...rotation.currentPricesFromDb,
      ...strategyLivePrices(positions, market),
    };
    const soldCurrentPricesFromByma = { ...(rotation.soldCurrentPricesFromDb || {}) };
    const initialPortfolioPricesFromByma = {
      ...rotation.initialPortfolioPricesFromDb,
      ...strategyLivePrices(rotation.initialPortfolio?.positions || [], market),
    };
    (rotation.soldAssets || []).forEach(asset => {
      const ticker = asset.ticker?.toUpperCase().trim();
      if (ticker && market.arsPrices[ticker] !== undefined) soldCurrentPricesFromByma[ticker] = market.arsPrices[ticker];
    });
    return {
      ...rotation, currentPricesFromByma, soldCurrentPricesFromByma, initialPortfolioPricesFromByma,
      currentUsdRateFromByma: market.mep || rotation.currentUsdRateFromDb || rotation.initialUsdRate || 1,
    };
  });
}

export default function Dashboard() {
  const [events, setEvents] = useState([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState('');
  const [refreshing, setRefreshing] = useState(false);
  const [waitingForFirstQuotes, setWaitingForFirstQuotes] = useState(false);
  const [mercadoAbierto, setMercadoAbierto] = useState(() => esMercadoAbierto());
  const refreshingRef = useRef(false);
  const mountedRef = useRef(true);
  const postCloseRefreshDateRef = useRef('');
  const bottomNavHidden = useHideBottomNavOnScroll();

  const refreshStrategies = async ({ initial = false, force = false } = {}) => {
    if (refreshingRef.current) return;
    refreshingRef.current = true;
    setRefreshing(true);
    setLoadError('');
    try {
      const data = await loadStrategyEvents(initial ? (storedEvents, waiting) => {
        if (!mountedRef.current) return;
        setEvents(storedEvents);
        setWaitingForFirstQuotes(waiting);
        setLoading(false);
      } : undefined, force);
      if (mountedRef.current) {
        if (initial) {
          const byId = new Map(data.map(event => [event.id, event]));
          setEvents(current => current.map(event => byId.get(event.id) ?? event));
        } else {
          setEvents(data);
        }
        setLoadError('');
      }
    } catch (cause) {
      if (mountedRef.current) setLoadError(cause.message || 'No se pudieron actualizar las estrategias.');
    } finally {
      refreshingRef.current = false;
      if (mountedRef.current) {
        if (initial) {
          setWaitingForFirstQuotes(false);
          setLoading(false);
        }
        setRefreshing(false);
      }
    }
  };

  useEffect(() => {
    let active = true;
    let refreshTimer = null;
    const updateMarketState = () => setMercadoAbierto(esMercadoAbierto());
    const refreshOnSchedule = async () => {
      if (!active) return;
      const now = new Date();
      const marketOpen = esMercadoAbierto(now);
      setMercadoAbierto(marketOpen);

      if (marketOpen) {
        await refreshStrategies();
      } else if (esDespuesDelCierre(now) && postCloseRefreshDateRef.current !== fechaMercadoKey(now)) {
        postCloseRefreshDateRef.current = fechaMercadoKey(now);
        await refreshStrategies();
      }

      if (active) refreshTimer = window.setTimeout(refreshOnSchedule, msHastaProximoMinuto());
    };

    mountedRef.current = true;
    if (esDespuesDelCierre()) postCloseRefreshDateRef.current = fechaMercadoKey();
    void refreshStrategies({ initial: true });
    const statusTimer = window.setInterval(updateMarketState, 30 * 1000);
    refreshTimer = window.setTimeout(refreshOnSchedule, msHastaProximoMinuto());

    return () => {
      active = false;
      mountedRef.current = false;
      window.clearInterval(statusTimer);
      window.clearTimeout(refreshTimer);
    };
    // The scheduler starts once; refreshStrategies only uses setters and refs.
  }, []);

  const handleDelete = async (e, id) => {
    e.preventDefault(); e.stopPropagation();
    if (window.confirm("¿Estás seguro de eliminar esta operación?")) {
      try {
        await deleteLegacyStrategy(db, id);
        setEvents(events.filter(ev => ev.id !== id));
      } catch (err) { alert(err.message || "Error al borrar."); }
    }
  };

  const getBadgeClasses = (val) => {
    if (val > 0) return 'bg-green-400/10 text-green-300 border border-green-400/30';
    if (val < 0) return 'bg-red-400/10 text-red-300 border border-red-400/30';
    return 'bg-[#1a2428] text-[#A8C8C8] border border-[#2a3a40]';
  };

  if (loading) return (
    <div className="flex justify-center items-center min-h-screen bg-[#080F12]">
      <div className="flex flex-col items-center gap-4">
        <div className="w-10 h-10 border-2 border-[#1e3040] border-t-teal-400 rounded-full animate-spin" />
        <p className="font-mono text-[13px] tracking-[0.22em] uppercase text-[#5B8A8A] animate-pulse">Cargando...</p>
      </div>
    </div>
  );

  return (
    <div className="px-5 pt-8 pb-28 max-w-[600px] mx-auto font-[Space_Grotesk,system-ui,sans-serif] bg-[#080F12] min-h-screen relative overflow-hidden">
      <div className="pointer-events-none absolute top-[-150px] right-[-200px] w-[600px] h-[500px] rounded-full bg-teal-400/[0.04] blur-[100px]" />

      {/* Header */}
      <div className="bg-[#122329] border border-teal-400/15 p-5 rounded-2xl mb-6 shadow-[0_20px_40px_rgba(0,0,0,0.3)] relative z-10">
        <p className={KICKER}>
          <span className="w-1.5 h-1.5 rounded-full bg-teal-400 shadow-[0_0_8px_#2DD4BF]" />
          Gestión de Cartera
        </p>
        <div className="flex justify-between items-center mt-1">
          <h2 className="text-2xl font-bold tracking-tight text-[#F0FAFA]">Estrategias</h2>
          <div className="flex gap-2">
            <button
              type="button"
              onClick={() => refreshStrategies({ force: true })}
              disabled={refreshing}
              aria-label={refreshing ? 'Actualizando estrategias' : 'Actualizar precios de estrategias'}
              title={refreshing ? 'Actualizando estrategias' : `Actualizar precios${mercadoAbierto ? ' · automático cada minuto' : ' · mercado cerrado'}`}
              className="w-10 h-10 rounded-xl bg-[#122329] border border-teal-400/15 hover:border-teal-400/30 flex items-center justify-center text-teal-400 transition-colors disabled:opacity-50"
            >
              <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round" className={refreshing ? 'animate-spin' : ''} aria-hidden="true">
                <path d="M21 2v6h-6M3 12a9 9 0 0 1 15-6.7L21 8M3 22v-6h6M21 12a9 9 0 0 1-15 6.7L3 16"/>
              </svg>
            </button>
            <Link
              to="/rotaciones/nueva"
              className="font-mono text-[11px] uppercase tracking-[0.12em] px-3 py-1.5 bg-teal-400 hover:bg-teal-300 text-[#080F12] rounded-lg transition-colors font-bold"
            >
              Nueva
            </Link>
            <LogoutButton />
          </div>
        </div>
      </div>

      {loadError && <p role="alert" className="text-red-300 text-sm mb-4">No se pudieron cargar las estrategias: {loadError}</p>}
      {waitingForFirstQuotes && events.some(event => !event.isClosed) && (
        <p role="status" className="text-teal-300 text-sm mb-4">Actualizando cotizaciones de las estrategias abiertas…</p>
      )}

      {/* Events list */}
      <div className="flex flex-col gap-4 relative z-10">
        {events.map(event => {
          if (waitingForFirstQuotes && !event.isClosed) {
            return (
              <Link key={event.id} to={`/evento/${event.id}`} className="block bg-[#122329] border border-teal-400/10 rounded-2xl p-5">
                <h3 className="text-lg font-bold text-[#F0FAFA]">{event.eventName}</h3>
                <span className="text-sm text-[#A8C8C8]">{event.tradeDate}</span>
              </Link>
            );
          }
          if (event.ledgerOpening) return <StrategyLedgerCard key={event.id} strategy={event} />;
          const soldAssets = event.soldAssets || [];
          const boughtAssets = event.boughtAssetsFromDb || event.boughtAssets || [];
          const currentPrices = event.currentPricesFromByma || event.currentPricesFromDb || {};
          const soldCurrentPrices = event.soldCurrentPricesFromByma || event.soldCurrentPricesFromDb || {};
          const initialUsdRate = event.initialUsdRate || 1;
          const currentUsdRate = event.currentUsdRateFromByma || event.currentUsdRateFromDb || initialUsdRate;

          const totalARS_Init = soldAssets.reduce((sum, a) => sum + (parseNum(a.quantity) * parseNum(a.priceAtTrade)), 0);
          const totalUSD_Init = totalARS_Init / initialUsdRate;
          const totalARS_Now = boughtAssets.reduce((sum, a) => sum + (parseNum(a.quantity) * (currentPrices[a.ticker] || parseNum(a.priceAtTrade) || 0)), 0);
          const totalUSD_Now = totalARS_Now / currentUsdRate;
          const totalARS_Now_Prev = soldAssets.reduce((sum, a) => sum + (parseNum(a.quantity) * (soldCurrentPrices[a.ticker] || parseNum(a.priceAtTrade) || 0)), 0);
          const totalUSD_Now_Prev = totalARS_Now_Prev / currentUsdRate;

          const pUSD = totalUSD_Init > 0 ? ((totalUSD_Now / totalUSD_Init) - 1) * 100 : 0;
          const pARS = totalARS_Init > 0 ? ((totalARS_Now / totalARS_Init) - 1) * 100 : 0;
          const pALFA = totalUSD_Now_Prev > 0 ? ((totalUSD_Now / totalUSD_Now_Prev) - 1) * 100 : 0;
          const resultUSD = totalUSD_Now - totalUSD_Init;
          const resultARS = totalARS_Now - totalARS_Init;
          const resultSymbol = (value) => value > 0 ? '↑' : value < 0 ? '↓' : '→';
          const resultTone = (value) => value > 0 ? 'text-green-300' : value < 0 ? 'text-red-300' : 'text-[#A8C8C8]';
          const resultPanelTone = resultUSD > 0 ? 'border-green-400/25 bg-green-400/[0.06]'
            : resultUSD < 0 ? 'border-red-400/25 bg-red-400/[0.06]'
              : 'border-teal-400/10 bg-[#0C1518]';
          const signedAmount = (value, locale, digits = 0) => `${value > 0 ? '+' : value < 0 ? '−' : ''}${Math.abs(value).toLocaleString(locale, { minimumFractionDigits: digits, maximumFractionDigits: digits })}`;

          return (
            <Link key={event.id} to={`/evento/${event.id}`} style={{ textDecoration: 'none', color: 'inherit' }}>
              <div className={`bg-[#122329] border border-teal-400/10 hover:border-teal-400/25 rounded-2xl p-5 relative transition-colors ${event.isClosed ? 'opacity-60' : ''}`}>

                <button
                  onClick={(e) => handleDelete(e, event.id)}
                  className="absolute top-4 right-4 font-mono text-[11px] uppercase tracking-[0.12em] px-3 py-1.5 bg-red-400/10 border border-red-400/20 hover:border-red-400/50 text-red-400 rounded-lg transition-colors z-10"
                >
                  Borrar
                </button>

                <div className="mb-4">
                  <h3 className="text-lg font-bold text-[#F0FAFA] mb-2 pr-20 leading-tight">{event.eventName}</h3>
                  <div className="flex gap-2 items-center mb-4">
                    <span className="font-mono text-[11px] tracking-[0.12em] uppercase text-[#5B8A8A] bg-[#0C1518] border border-teal-400/10 px-2 py-1 rounded-lg">
                      {event.tradeDate}
                    </span>
                    {event.isClosed && (
                      <span className="font-mono text-[11px] tracking-[0.12em] uppercase text-[#A8C8C8] bg-[#1a2428] border border-[#2a3a40] px-2 py-1 rounded-lg">
                        Cerrada
                      </span>
                    )}
                  </div>

                  <div className="grid grid-cols-2 gap-3 bg-[#0C1518] border border-teal-400/10 p-3 rounded-xl">
                    <div>
                      <div className="font-mono text-[11px] tracking-[0.22em] uppercase text-teal-400/70 mb-1">Valor Actual</div>
                      <div className="text-lg font-black text-[#F0FAFA]">US$ {totalUSD_Now.toLocaleString('en-US', { maximumFractionDigits: 0 })}</div>
                      <div className="font-mono text-[12px] text-teal-400/60 mt-0.5">$ {totalARS_Now.toLocaleString('es-AR', { maximumFractionDigits: 0 })}</div>
                    </div>
                    <div className="text-right">
                      <div className="font-mono text-[11px] tracking-[0.22em] uppercase text-[#5B8A8A] mb-1">Invertido</div>
                      <div className="text-lg font-black text-[#A8C8C8]">US$ {totalUSD_Init.toLocaleString('en-US', { maximumFractionDigits: 0 })}</div>
                      <div className="font-mono text-[12px] text-[#5B8A8A] mt-0.5">$ {totalARS_Init.toLocaleString('es-AR', { maximumFractionDigits: 0 })}</div>
                    </div>
                  </div>
                </div>

                <div className={`mt-4 rounded-xl border p-3 ${resultPanelTone}`}>
                  <p className={`font-mono text-[10px] tracking-[0.18em] uppercase opacity-75 ${resultTone(resultUSD)}`}>Resultado vs. invertido</p>
                  <div className="flex flex-wrap items-baseline gap-x-4 gap-y-1 mt-1">
                    <strong className={`text-lg font-black ${resultTone(resultUSD)}`}>{resultSymbol(resultUSD)} USD {signedAmount(resultUSD, 'es-AR', 0)}</strong>
                    <span className={`text-sm font-bold ${resultTone(resultARS)}`}>{resultSymbol(resultARS)} $ {signedAmount(resultARS, 'es-AR', 0)}</span>
                    <span className={`font-mono text-sm font-bold ${resultTone(pUSD)}`}>{resultSymbol(pUSD)} {pUSD >= 0 ? '+' : ''}{pUSD.toFixed(1)}% USD</span>
                  </div>
                </div>

                <div className="grid grid-cols-3 gap-2">
                  {[
                    { label: 'REND. USD', val: pUSD },
                    { label: 'REND. ARS', val: pARS },
                    { label: 'ALFA', val: pALFA },
                  ].map(({ label, val }) => (
                    <div key={label} className={`text-center py-3 rounded-xl ${getBadgeClasses(val)}`}>
                      <div className="font-mono text-[8px] tracking-[0.15em] uppercase mb-1 opacity-80">{label}</div>
                      <div className="text-base font-black">{resultSymbol(val)} {val >= 0 ? '+' : ''}{val.toFixed(1)}{label === 'ALFA' ? ' p.p.' : '%'}</div>
                    </div>
                  ))}
                </div>
              </div>
            </Link>
          );
        })}

        {events.length === 0 && (
          <div className="text-center py-16 bg-[#0C1518] border border-teal-400/10 rounded-2xl">
            <p className="text-3xl mb-3 text-[#5B8A8A]">—</p>
            <p className="font-semibold text-[#A8C8C8]">Sin estrategias</p>
            <p className="font-mono text-[12px] text-[#5B8A8A] mt-1 tracking-[0.1em]">Creá una nueva para comenzar</p>
          </div>
        )}
      </div>

      <AppBottomNav hidden={bottomNavHidden} />
    </div>
  );
}
