import { classifyBymaDate } from '../../server/closing/calendar.js';

const art = new Intl.DateTimeFormat('en-CA', {
  timeZone: 'America/Argentina/Buenos_Aires', year: 'numeric', month: '2-digit', day: '2-digit',
  hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
});
const parts = date => Object.fromEntries(art.formatToParts(date).map(part => [part.type, part.value]));
const marketMinutes = date => { const p = parts(date); return Number(p.hour) * 60 + Number(p.minute); };

const APERTURA_MINUTOS = 10 * 60 + 30;
const CIERRE_MINUTOS = 17 * 60;
const MINUTOS_CERCA_DEL_CIERRE = 15;

export function esMercadoAbierto(date = new Date()) {
  const minutos = marketMinutes(date);
  return esDiaHabil(date) && minutos >= APERTURA_MINUTOS && minutos < CIERRE_MINUTOS;
}

export function esDiaHabil(date = new Date()) {
  const key = fechaMercadoKey(date);
  const state = classifyBymaDate(key).state;
  if (state !== 'UNKNOWN') return state !== 'CLOSED';
  // Outside the maintained holiday calendar, preserve weekday behavior.
  const weekday = new Date(key + 'T12:00:00Z').getUTCDay();
  return weekday >= 1 && weekday <= 5;
}

export function esDespuesDelCierre(date = new Date()) {
  const minutos = marketMinutes(date);
  return esDiaHabil(date) && minutos >= CIERRE_MINUTOS;
}

export function cierreDelDia(date = new Date()) {
  return new Date(fechaMercadoKey(date) + 'T17:00:00-03:00');
}

export function actualizacionPosteriorAlCierre(lastUpdated, date = new Date()) {
  if (!lastUpdated) return false;
  const updatedAt = lastUpdated instanceof Date ? lastUpdated : new Date(lastUpdated);
  const timestamp = updatedAt.getTime();
  if (!Number.isFinite(timestamp)) return false;

  return fechaMercadoKey(updatedAt) === fechaMercadoKey(date) && timestamp >= cierreDelDia(date).getTime();
}

export function fechaMercadoKey(date = new Date()) {
  const { year, month, day } = parts(date);
  return `${year}-${month}-${day}`;
}

export function actualizacionCercaDelCierre(lastUpdated, date = new Date()) {
  if (!lastUpdated) return false;
  const timestamp = lastUpdated instanceof Date ? lastUpdated.getTime() : new Date(lastUpdated).getTime();
  if (!Number.isFinite(timestamp)) return false;

  const inicioVentanaCierre = cierreDelDia(date).getTime() - MINUTOS_CERCA_DEL_CIERRE * 60 * 1000;
  return timestamp >= inicioVentanaCierre;
}
