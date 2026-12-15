import { provisionalCalendar } from '../../server/closing/calendar.js';

export default function ClosingNotice({ history, compact = false, onCompleteManually }) {
  const { alerts, unavailable, today } = history;
  const provisional = !compact && provisionalCalendar(today);
  if (!unavailable && !alerts.length && !provisional) return null;
  const overdue = alerts.some(alert => !alert.finalAttempt);
  const color = overdue ? 'border-red-400/30 bg-red-400/10 text-red-200' : 'border-amber-300/30 bg-amber-300/10 text-amber-200';
  return (
    <div role="status" className={`col-span-full rounded-xl border px-3 py-2 text-sm ${color} ${compact ? 'mt-2' : 'mb-4'}`}>
      {unavailable && <p>No se pudo verificar el cierre automático.</p>}
      {(compact ? alerts.filter(alert => !overdue || !alert.finalAttempt).slice(0, 1) : alerts).map(({ date, finalAttempt, reason, symbols }) => (
        <div key={date}>
          <strong>{date.split('-').reverse().join('/')} · {reason}</strong>
          {finalAttempt && <span> · Última ventana hasta las 20 h</span>}
          {!compact && symbols.length > 0 && <p>Faltan precios de cierre de {symbols.join(', ')}.</p>}
          {!compact && onCompleteManually && (
            <button type="button" onClick={() => onCompleteManually(date)}
              className="mt-1 underline font-semibold">Completar manualmente</button>
          )}
        </div>
      ))}
      {compact && alerts.length > 0 && <span>{alerts.length > 1 ? alerts.length + ' cierres pendientes · ' : ''}Ver detalle →</span>}
      {provisional && <p>Calendario 2027 provisorio · Pendiente de confirmación por BYMA.</p>}
    </div>
  );
}
