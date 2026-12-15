import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import EvolutionChart from './EvolutionChart.jsx';
import { fmtUSD, fmtARS, fmtPct, percentChange } from '../utils/historyValues.js';

const row = (date, netUsd, complete) => ({ date, totals: { netUsd }, isComplete: complete });
const render = (rows) => renderToStaticMarkup(createElement(EvolutionChart, { rows, currency: 'USD' }));

describe('historical valuation display', () => {
  it('keeps an unvalued day as a gap, with no zero-price point or misleading performance', () => {
    const rows = [row('2026-11-26', 100), row('2026-11-27', null, false), row('2026-11-30', 120, true)];
    const html = render(rows);
    expect(html.match(/<circle /g)).toHaveLength(2);
    expect(html).not.toMatch(/NaN|Infinity/);
    expect(html).toMatch(/d="M [^"]+ M [^"]+"/);
    expect(percentChange(rows[0], rows[1], 'netUsd')).toBeNull();
    expect(percentChange(rows[0], rows[2], 'netUsd')).toBeCloseTo(20);
    expect(fmtUSD(null)).toBe('Pendiente');
    expect(fmtARS(undefined)).toBe('Pendiente');
    expect(fmtPct(null)).toBe('Pendiente');
    expect(fmtUSD(0)).toBe('US$ 0');
  });

  it('labels dated estimates and handles a series without a numeric value', () => {
    const estimate = row('2026-11-30', 90, false);
    expect(render([estimate])).toContain('2026-11-30 (parcial)');
    expect(percentChange(row('2026-11-27', 100), estimate, 'netUsd')).toBeNull();
    expect(render([row('2026-11-30', null, false)])).toContain('Valuación pendiente');
  });
});

it('identifies manual values on the chart and leaves a missing ARS value as a gap', () => {
  const reference = { date: '2026-12-04', historyType: 'manual-baseline', totals: { netUsd: 100, netArs: null } };
  expect(render([reference])).toContain('2026-12-04 (manual)');
  expect(renderToStaticMarkup(createElement(EvolutionChart, { rows: [reference], currency: 'ARS' }))).toContain('Valuación pendiente');
});
