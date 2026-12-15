import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const fakeFirestore = vi.hoisted(() => ({
  documents: new Map(),
  writes: [],
  failManualReads: false,
}));

vi.mock('../firebase/config', () => ({ db: Object.freeze({ path: '' }), auth: { get currentUser() { return fakeFirestore.user; } } }));
vi.mock('firebase/firestore', () => {
  const reference = (path) => ({ path, id: path.split('/').at(-1) });
  const childPath = (parent, segments) => [parent?.path, ...segments].filter(Boolean).join('/');
  return {
    collection: (parent, ...segments) => reference(childPath(parent, segments)),
    doc: (parent, ...segments) => reference(childPath(parent, segments)),
    getDocs: async (ref) => {
      if (fakeFirestore.failManualReads && ref.path === 'portfolioManualBaselines') {
        throw new Error('permission denied');
      }
      const prefix = `${ref.path}/`;
      const docs = [...fakeFirestore.documents.entries()]
        .filter(([path]) => path.startsWith(prefix) && !path.slice(prefix.length).includes('/'))
        .map(([path, data]) => ({ id: path.slice(prefix.length), data: () => data }));
      if (ref.last) docs.sort((a, b) => a.id.localeCompare(b.id));
      return { docs: ref.last ? docs.slice(-ref.last) : docs };
    },
    orderBy: () => ({}),
    limitToLast: last => ({ last }),
    query: (ref, order, limit) => ({ ...ref, ...limit }),
    serverTimestamp: () => 'SERVER_TIMESTAMP',
    setDoc: async (ref, data) => {
      fakeFirestore.writes.push({ path: ref.path, data });
      fakeFirestore.documents.set(ref.path, data);
    },
  };
});

import { fetchPortfolioHistoryRecords, fetchRecentPortfolioHistory, fetchPortfolioSnapshots, saveManualPortfolioSnapshot } from './portfolioSnapshots';

beforeEach(() => {
  fakeFirestore.user = {};
  fakeFirestore.documents.clear();
  fakeFirestore.writes = [];
  fakeFirestore.failManualReads = false;
});

describe('portfolio history writer isolation', () => {
  it('stores a manual reference only in its separate baseline collection', async () => {
    await saveManualPortfolioSnapshot({ date: '2026-09-15', netUsd: 100, mepRate: 2 });
    expect(fakeFirestore.writes).toHaveLength(1);
    expect(fakeFirestore.writes[0]).toMatchObject({
      path: 'portfolioManualBaselines/2026-09-15',
      data: { date: '2026-09-15', source: 'manual-baseline' },
    });
    expect(fakeFirestore.writes[0].path).not.toContain('portfolioDailySnapshots');
  });

  it('reads official and manual history while preferring official data for the same date', async () => {
    fakeFirestore.documents.set('portfolioManualBaselines/2026-09-14', { date: '2026-09-14', totals: { netUsd: 10, netArs: 20 }, rates: { mep: 2 } });
    fakeFirestore.documents.set('portfolioManualBaselines/2026-09-15', { date: '2026-09-15', totals: { netUsd: 20, netArs: 40 }, rates: { mep: 2 } });
    fakeFirestore.documents.set('portfolioDailySnapshots/2026-09-15', { date: '2026-09-15', totals: { netUsd: 30, netArs: 60 }, isComplete: true });

    await expect(fetchPortfolioSnapshots()).resolves.toEqual([
      expect.objectContaining({ id: 'manual:2026-09-14', historyType: 'manual-baseline', date: '2026-09-14' }),
      expect.objectContaining({ id: 'official:2026-09-15', historyType: 'official', date: '2026-09-15', totals: { netUsd: 30, netArs: 60 }, isComplete: true }),
    ]);
  });

  it('keeps official history readable while manual-baseline rules are still pending', async () => {
    fakeFirestore.documents.set('portfolioDailySnapshots/2026-09-15', { date: '2026-09-15', totals: { netUsd: 30, netArs: 60 }, isComplete: true });
    fakeFirestore.failManualReads = true;
    const warning = vi.spyOn(console, 'warn').mockImplementation(() => {});

    await expect(fetchPortfolioSnapshots()).resolves.toEqual([
      expect.objectContaining({ id: 'official:2026-09-15', historyType: 'official' }),
    ]);
    expect(warning).toHaveBeenCalledWith(
      '[portfolioSnapshots] Manual baselines unavailable:', 'permission denied',
    );
    warning.mockRestore();
  });

  it('contains no client API that can write the official daily collection', () => {
    const sources = [
      new URL('./portfolioSnapshots.js', import.meta.url),
      new URL('../pages/Home.jsx', import.meta.url),
      new URL('../pages/PortfolioHistory.jsx', import.meta.url),
    ].map((url) => readFileSync(fileURLToPath(url), 'utf8'));
    expect(sources.join('\n')).not.toContain('saveDailyPortfolioSnapshot');
    expect(sources[0]).not.toMatch(/setDoc\(doc\(db,\s*SNAPSHOT_COLLECTION/);
  });
});

it('shares history between views and refreshes immediately after a manual save', async () => {
  const first = await fetchPortfolioSnapshots();
  expect(await fetchPortfolioSnapshots()).toBe(first);
  await saveManualPortfolioSnapshot({ date: '2026-09-15', netUsd: 100 });
  expect(await fetchPortfolioSnapshots()).toMatchObject([{ date: '2026-09-15', totals: { netUsd: 100 } }]);
});

it('shows a saved manual valuation in place of a partial official row and retains both sources', async () => {
  const date = '2026-12-04';
  fakeFirestore.documents.set('portfolioDailySnapshots/' + date, {
    date, isComplete: false, totals: { netUsd: null, netArs: null },
  });
  await saveManualPortfolioSnapshot({ date, netUsd: 100, mepRate: 1500 });
  const records = await fetchPortfolioHistoryRecords();
  expect(records.snapshots).toMatchObject([{ historyType: 'manual-baseline', totals: { netUsd: 100, netArs: 150000 } }]);
  expect(records.official).toMatchObject([{ isComplete: false, totals: { netUsd: null } }]);
  expect(fakeFirestore.documents.get('portfolioDailySnapshots/' + date).isComplete).toBe(false);
  fakeFirestore.documents.set('portfolioDailySnapshots/' + date, {
    date, isComplete: true, totals: { netUsd: 105, netArs: 157500 },
  });
  expect(await fetchPortfolioSnapshots({ force: true })).toMatchObject([{ historyType: 'official', totals: { netUsd: 105 } }]);
  expect(fakeFirestore.documents.get('portfolioManualBaselines/' + date).totals.netUsd).toBe(100);
});

it('keeps USD-only references without inventing a zero ARS valuation', async () => {
  await saveManualPortfolioSnapshot({ date: '2026-12-04', netUsd: 100 });
  expect(await fetchPortfolioSnapshots()).toMatchObject([{ totals: { netUsd: 100, netArs: null }, rates: { mep: null } }]);
});

it('rejects invalid dates and amounts without writing any document', async () => {
  await expect(saveManualPortfolioSnapshot({ date: '2026-02-30', netUsd: 100 })).rejects.toThrow('fecha');
  await expect(saveManualPortfolioSnapshot({ date: '2026-12-04', netUsd: Infinity })).rejects.toThrow('USD');
  await expect(saveManualPortfolioSnapshot({ date: '2026-12-04', netUsd: 100, mepRate: -2 })).rejects.toThrow('MEP');
  expect(fakeFirestore.writes).toEqual([]);
});

it('bounds home reads without truncating Evolution or retaining a stale manual reference', async () => {
  for (let day = 1; day <= 20; day++) {
    const date = '2026-11-' + String(day).padStart(2, '0');
    fakeFirestore.documents.set('portfolioDailySnapshots/' + date, {
      date, isComplete: day !== 19, totals: { netUsd: day, netArs: day * 1000 },
    });
    fakeFirestore.documents.set('portfolioManualBaselines/' + date, { date, totals: { netUsd: 100 } });
  }
  const compact = await fetchRecentPortfolioHistory();
  expect(compact.official).toHaveLength(10);
  expect(compact.manual).toHaveLength(10);
  expect(compact.snapshots.at(-2).historyType).toBe('manual-baseline');
  await saveManualPortfolioSnapshot({ date: '2026-11-19', netUsd: 125 });
  expect((await fetchRecentPortfolioHistory()).snapshots.at(-2).totals.netUsd).toBe(125);
  const full = await fetchPortfolioHistoryRecords();
  expect(full.snapshots).toHaveLength(20);
  expect(await fetchRecentPortfolioHistory()).toBe(full);
});
