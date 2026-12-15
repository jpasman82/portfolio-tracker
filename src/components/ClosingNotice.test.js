import { it, expect } from 'vitest';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import ClosingNotice from './ClosingNotice';

const render = (alerts, compact = false, today = '2026-12-11') =>
  renderToStaticMarkup(createElement(ClosingNotice, { history: { alerts, today }, compact }));

it('prioritizes overdue closes and keeps ticker details in the expanded notice', () => {
  const alerts = [
    { date: '2026-12-10', reason: 'Esperando precios', finalAttempt: true, symbols: [] },
    { date: '2026-12-09', reason: 'Valuación estimada', finalAttempt: false, symbols: ['AL30'] },
  ];
  const compact = render(alerts, true);
  expect(compact).toContain('09/12/2026');
  expect(compact).toContain('2 cierres pendientes');
  expect(compact).not.toContain('AL30');
  expect(render(alerts)).toContain('AL30');
  expect(render(alerts)).toContain('Última ventana');
  expect(render([])).toBe('');
  expect(render([], false, '2027-01-04')).toContain('provisorio');
});

it('offers the precise pending date for manual completion only in the expanded notice', () => {
  const history = { alerts: [{ date: '2026-12-04', reason: 'Cierre incompleto', symbols: [] }], today: '2026-12-15' };
  const onCompleteManually = () => {};
  expect(renderToStaticMarkup(createElement(ClosingNotice, { history, onCompleteManually }))).toContain('Completar manualmente');
  expect(renderToStaticMarkup(createElement(ClosingNotice, { history, onCompleteManually, compact: true }))).not.toContain('Completar manualmente');
});
