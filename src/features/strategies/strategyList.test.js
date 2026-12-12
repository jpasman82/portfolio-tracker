import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { invalidateStrategyList, loadStrategyEvents, recentStrategyEvents } from './strategyList';
import { deleteLegacyStrategy, saveLegacyStrategySnapshot } from './strategyRepository';

const mock = vi.hoisted(() => ({
  auth: {}, getDocs: vi.fn(), quotes: vi.fn(), transaction: vi.fn(),
}));
vi.mock('../../firebase/config', () => ({ auth: mock.auth, db: {} }));
vi.mock('firebase/firestore', () => ({
  collection: vi.fn(), doc: vi.fn(), getDocs: mock.getDocs, runTransaction: mock.transaction,
  snapshotEqual: (a, b) => a === b,
}));
vi.mock('../../utils/priceService.js', () => ({
  getPreviousQuotes: () => mock.market,
  fetchPreciosYDolares: mock.quotes,
  getPriceRows: () => [],
}));

function snapshot(id) {
  return { docs: [{ id, data: () => ({ soldAssets: [{ ticker: 'ABC' }] }) }] };
}

describe('strategy navigation', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.clearAllMocks();
    invalidateStrategyList();
    mock.auth.currentUser = { uid: 'one' };
    mock.market = { prices: { ABC: 10 }, rows: [], mep: 1000 };
    mock.quotes.mockImplementation(async () => ({ precios: mock.market.prices, mep: mock.market.mep }));
    mock.getDocs.mockResolvedValue(snapshot('a'));
  });
  afterEach(() => vi.useRealTimers());

  it('renders a warm list while rechecking the server and replaces deleted entries', async () => {
    const first = await loadStrategyEvents();
    let resolve;
    mock.getDocs.mockReturnValueOnce(new Promise(done => { resolve = done; }));
    const next = loadStrategyEvents();
    const concurrent = loadStrategyEvents();
    expect(mock.getDocs).toHaveBeenCalledTimes(2);
    expect(recentStrategyEvents()).toBe(first);
    resolve(snapshot('b'));
    expect((await next).map(row => row.id)).toEqual(['b']);
    expect(await concurrent).toBe(recentStrategyEvents());
  });

  it('restores the list while the first quotes are pending and revalues when they arrive', async () => {
    const market = mock.market;
    mock.market = null;
    let resolve;
    mock.quotes.mockReturnValueOnce(new Promise(done => { resolve = done; }));
    const stored = vi.fn();
    const pending = loadStrategyEvents(stored);
    await vi.waitFor(() => expect(stored).toHaveBeenCalled());
    const recent = recentStrategyEvents();
    expect(stored).toHaveBeenCalledWith(recent, true);
    expect(recent[0].id).toBe('a');
    expect(recent[0].soldCurrentPricesFromByma).toBeUndefined();
    mock.market = market;
    resolve({ precios: market.prices, mep: market.mep });
    expect(await pending).toBe(recentStrategyEvents());
    expect(recentStrategyEvents()[0].soldCurrentPricesFromByma.ABC).toBe(10);
  });

  it('reuses valuations until the market changes and forwards forced updates', async () => {
    const first = await loadStrategyEvents();
    expect(await loadStrategyEvents()).toBe(first);
    mock.market.prices = { ABC: 20 };
    expect(recentStrategyEvents()[0].soldCurrentPricesFromByma.ABC).toBe(20);
    await loadStrategyEvents(undefined, true);
    expect(mock.quotes).toHaveBeenLastCalledWith({ force: true });
  });

  it('expires after 30 seconds and isolates sessions even for the same uid', async () => {
    await loadStrategyEvents();
    vi.advanceTimersByTime(30_000);
    expect(recentStrategyEvents()).toBeUndefined();
    await loadStrategyEvents();
    mock.auth.currentUser = { uid: 'one' };
    expect(recentStrategyEvents()).toBeUndefined();
    mock.auth.currentUser = null;
    await expect(loadStrategyEvents()).rejects.toThrow('sesión');
  });

  it('discards reads overtaken by a local write', async () => {
    let resolve;
    mock.getDocs.mockReturnValueOnce(new Promise(done => { resolve = done; }));
    const read = loadStrategyEvents();
    await deleteLegacyStrategy({}, 'b');
    resolve(snapshot('b'));
    expect((await read).map(row => row.id)).toEqual(['a']);
  });

  it('invalidates after a successful edit and never caches a failed read', async () => {
    await loadStrategyEvents();
    await saveLegacyStrategySnapshot({}, 'a', {});
    expect(recentStrategyEvents()).toBeUndefined();
    mock.getDocs.mockRejectedValueOnce(new Error('offline'));
    await expect(loadStrategyEvents()).rejects.toThrow('offline');
    expect(recentStrategyEvents()).toBeUndefined();
    expect(await loadStrategyEvents()).toHaveLength(1);
  });
});
