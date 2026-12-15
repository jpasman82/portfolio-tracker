import { readFileSync } from 'node:fs';
import { initializeTestEnvironment, assertFails } from '@firebase/rules-unit-testing';
import { doc, getDocFromServer, setDoc } from 'firebase/firestore';
import { afterAll, beforeAll, expect, it, vi } from 'vitest';

const fixture = vi.hoisted(() => ({ db: null, user: {} }));
vi.mock('../../src/firebase/config', () => ({
  get db() { return fixture.db; },
  auth: { get currentUser() { return fixture.user; } },
}));
import { fetchPortfolioHistoryRecords, saveManualPortfolioSnapshot } from '../../src/utils/portfolioSnapshots';
import { closingAlerts } from '../../src/utils/closingAlerts';

let environment;
beforeAll(async () => {
  if (!/^127\.0\.0\.1:\d+$/.test(process.env.FIRESTORE_EMULATOR_HOST || '')) throw new Error('Local emulator required');
  environment = await initializeTestEnvironment({ projectId: 'demo-b1-manual',
    firestore: { rules: readFileSync(new URL('../../firestore.rules', import.meta.url), 'utf8') } });
  fixture.db = environment.authenticatedContext('manual-valuation-user').firestore();
});
afterAll(async () => { await environment?.cleanup(); });

it('persists a manual valuation under real rules and covers the partial date without changing official data', async () => {
  const date = '2026-12-04';
  const officialPath = 'portfolioDailySnapshots/' + date;
  const manualPath = 'portfolioManualBaselines/' + date;
  const partial = { date, isComplete: false, totals: { netUsd: null, netArs: null } };
  await environment.withSecurityRulesDisabled(context => setDoc(doc(context.firestore(), officialPath), partial));
  await assertFails(setDoc(doc(fixture.db, officialPath), { isComplete: true }));
  await assertFails(setDoc(doc(environment.unauthenticatedContext().firestore(), manualPath), { date }));
  await saveManualPortfolioSnapshot({ date, netUsd: 100, mepRate: 1500 });
  const saved = await getDocFromServer(doc(fixture.db, manualPath));
  expect(saved.data()).toMatchObject({ source: 'manual-baseline', totals: { netUsd: 100, netArs: 150000 } });
  expect((await getDocFromServer(doc(fixture.db, officialPath))).data()).toEqual(partial);
  const history = await fetchPortfolioHistoryRecords({ force: true });
  expect(history.snapshots.find(row => row.date === date)).toMatchObject({ historyType: 'manual-baseline', totals: { netUsd: 100 } });
  expect(closingAlerts([{ date, finalAttempt: false }], history.official, history.manual)).toEqual([]);
});
