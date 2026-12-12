const argentinaTime = new Intl.DateTimeFormat('es-AR', {
  timeZone: 'America/Argentina/Buenos_Aires', hourCycle: 'h23',
  day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit',
});

export default function StrategyPriceSource({ strategy, quoteTime = strategy.quoteTime, edited = false, livePrices, backup = strategy.backupQuote }) {
  if (strategy.isClosed) return null;
  if (edited) return <p className="text-xs text-amber-200 my-2">Edición en curso · Se conservan tus cambios.</p>;
  const saved = Date.parse(strategy.priceHistory?.at(-1)?.timestampIso);
  const date = Number.isFinite(saved) ? argentinaTime.format(saved) : strategy.lastUpdated;
  const assets = strategy.boughtAssetsFromDb ?? strategy.boughtAssets ?? [];
  const prices = strategy.currentPricesFromByma ?? strategy.currentPricesFromDb ?? {};
  const atCost = !strategy.ledgerOpening && assets.some(asset =>
    !prices[asset.ticker] && !livePrices?.[asset.ticker?.trim().toUpperCase()]);
  return (
    <p className={`text-xs my-2 ${quoteTime && !backup && !atCost ? 'text-[#8EB1B1]' : 'text-amber-200'}`}>
      {quoteTime ? `${backup ? 'Referencias guardadas desde' : 'Consulta BYMA ·'} ${argentinaTime.format(quoteTime)}`
        : date ? `Datos guardados · ${date}` : 'Valores de referencia · Sin cotización actual'}
      {atCost && ' · Activos sin precio valuados al costo'}
    </p>
  );
}
