import { readBrokerPositions, invalidateBrokerPositions } from './brokerPositions';
import { beforeEach, describe, expect, it, vi } from 'vitest';
const mocks = vi.hoisted(() => ({ getDocs:vi.fn(), runTransaction:vi.fn(), fetchPrices:vi.fn(), livePrice:vi.fn(), data:[], updates:[], mep:2000 }));
vi.mock('firebase/firestore',()=>({collection:vi.fn(()=> 'brokerPositions'),getDocs:mocks.getDocs,runTransaction:mocks.runTransaction}));
vi.mock('../firebase/config',()=>({db:{},auth:{get currentUser() { return mocks.user; }}}));
vi.mock('./priceService',()=>({fetchAllPrices:mocks.fetchPrices,getQuoteStatus:()=>({failed:mocks.failed,updatedAt:mocks.updatedAt,...mocks.status}),getBrokerLivePrice:mocks.livePrice,getCclRate:()=>2100,getMepRate:()=>mocks.mep,getPriceMeta:()=>mocks.meta,getBrokerPriceMeta:ticker=>mocks.meta[ticker],isBondTicker:()=>false}));
import { fetchPortfolioValuation, refreshBrokerPrices } from './portfolioValuation.js';
const document = row => ({id:row.id,ref:{id:row.id},data:()=>row.data,exists:()=>true});
beforeEach(()=>{
 vi.clearAllMocks();
 mocks.user = {};
 mocks.meta = {};
 mocks.status = {};
 mocks.data=[{id:'balanz',data:{usdRate:1000,debt:4,assets:[{ticker:'NU',quantity:10,price:5000,note:'manual'}],lastUpdated:'old'}},{id:'jpm',data:{usdRate:1,debt:3,assets:[{ticker:'BIOX',quantity:20,price:0.48}]}}];
 mocks.mep=2000;
 mocks.failed=false;
 mocks.updatedAt=null;
 mocks.updates=[];
 mocks.getDocs.mockImplementation(async()=>({docs:mocks.data.map(document)}));
 mocks.fetchPrices.mockResolvedValue({NU:6000});
 mocks.livePrice.mockImplementation(ticker=>ticker==='NU'?6000:undefined);
 mocks.runTransaction.mockImplementation(async(db,callback)=>callback({get:async ref=>document(mocks.data.find(row=>row.id===ref.id)),update:(ref,payload)=>{mocks.updates.push({id:ref.id,payload});Object.assign(mocks.data.find(row=>row.id===ref.id).data,payload);}}));
});
describe('common portfolio data flow',()=>{
 it('read-only valuation does not reprice or use cached FX over saved FX',async()=>{
  const valuation=await fetchPortfolioValuation({refreshPrices:false});
  expect(valuation.totals.netUsd).toBeCloseTo(52.6,8);
  expect(mocks.fetchPrices).not.toHaveBeenCalled();
  expect(mocks.runTransaction).not.toHaveBeenCalled();
 });
 it('refresh saves prices and FX together before reading the consolidated value',async()=>{
  const valuation=await fetchPortfolioValuation({refreshPrices:true});
  expect(valuation.totals.netUsd).toBeCloseTo(32.6,8);
  expect(mocks.updates.find(row=>row.id==='balanz').payload).toMatchObject({usdRate:2000,assets:[{ticker:'NU',quantity:10,price:6000,note:'manual'}]});
  expect(mocks.updates.every(row=>!('debt' in row.payload))).toBe(true);
  expect(mocks.data.find(row=>row.id==='jpm').data.assets[0]).toMatchObject({price:0.48,quantity:20});
  expect(mocks.updates.find(row=>row.id==='balanz').payload).toMatchObject({missingPrices:[],priceRefreshStatus:'COMPLETE'});
  expect(mocks.updates.find(row=>row.id==='jpm').payload).toMatchObject({missingPrices:['BIOX'],priceRefreshStatus:'PARTIAL'});
  expect(valuation.missingPrices).toEqual(['BIOX']);
 });
 it('publishes the saved valuation before quotes without adding a Firestore read', async () => {
  const quotes = Promise.withResolvers();
  const stored = Promise.withResolvers();
  mocks.fetchPrices.mockReturnValueOnce(quotes.promise);

  const refreshed = fetchPortfolioValuation({ refreshPrices: true, onStoredValuation: stored.resolve });
  expect((await stored.promise).totals.netUsd).toBeCloseTo(52.6, 8);
  expect(mocks.getDocs).toHaveBeenCalledTimes(1);
  expect(mocks.runTransaction).not.toHaveBeenCalled();

  quotes.resolve({ NU: 6000 });
  expect((await refreshed).totals.netUsd).toBeCloseTo(32.6, 8);
  expect(mocks.getDocs).toHaveBeenCalledTimes(2);
 });
 it('saves available quotes while preserving and reporting every missing ticker',async()=>{
  mocks.data[0].data.assets.push({ticker:'CO26',quantity:100,price:5089});
  await refreshBrokerPrices();
  const balanz=mocks.updates.find(row=>row.id==='balanz').payload;
  expect(balanz.assets).toEqual([
   expect.objectContaining({ticker:'NU',price:6000}),
   expect.objectContaining({ticker:'CO26',price:5089}),
  ]);
  expect(balanz).toMatchObject({missingPrices:['CO26'],priceRefreshStatus:'PARTIAL'});
 });
 it('clears the stale BPA11 bond flag when its CEDEAR quote is available',async()=>{
  mocks.data[0].data.assets=[{ticker:'BPA11',quantity:10,price:18460,isBond:true}];
  mocks.fetchPrices.mockResolvedValue({BPA11:18500});
  mocks.livePrice.mockImplementation(ticker=>ticker==='BPA11'?18500:undefined);
  await refreshBrokerPrices();
  expect(mocks.updates.find(row=>row.id==='balanz').payload.assets[0])
   .toMatchObject({ticker:'BPA11',price:18500,isBond:false});
 });
 it('deduplicates overlapping refreshes into one quote request and one transaction',async()=>{
  await Promise.all([refreshBrokerPrices(),refreshBrokerPrices()]);
  expect(mocks.fetchPrices).toHaveBeenCalledTimes(1);
  expect(mocks.runTransaction).toHaveBeenCalledTimes(1);
 });
 it('navigation within the same minute retains the published broker quotes',async()=>{
  await refreshBrokerPrices();
  const first=await fetchPortfolioValuation({refreshPrices:false});
  const second=await fetchPortfolioValuation({refreshPrices:true});
  expect(second.totals.netUsd).toBe(first.totals.netUsd);
  expect(mocks.fetchPrices).toHaveBeenCalledTimes(1);
  expect(mocks.runTransaction).toHaveBeenCalledTimes(1);
 });
 it('manual refresh can explicitly replace quotes within the same minute',async()=>{
  await refreshBrokerPrices();
  await refreshBrokerPrices({force:true});
  expect(mocks.fetchPrices).toHaveBeenCalledTimes(2);
  expect(mocks.runTransaction).toHaveBeenCalledTimes(2);
 });
 it('reads quantities again inside the transaction so concurrent manual edits survive',async()=>{
  mocks.runTransaction.mockImplementation(async(db,callback)=>{
   mocks.data[0].data.assets[0].quantity=15;
   await callback({get:async ref=>document(mocks.data.find(row=>row.id===ref.id)),update:(ref,payload)=>mocks.updates.push({id:ref.id,payload})});
  });
  await refreshBrokerPrices();
  expect(mocks.updates[0].payload.assets[0].quantity).toBe(15);
 });
 it('keeps saved valuation if no market data is available',async()=>{
  mocks.mep=null;
  mocks.fetchPrices.mockResolvedValue({});
  const valuation=await fetchPortfolioValuation({refreshPrices:true});
  expect(valuation.totals.netUsd).toBeCloseTo(52.6,8);
  expect(mocks.runTransaction).not.toHaveBeenCalled();
 });
 it('never stamps an older batch as fresh when BYMA fails', async () => {
  mocks.failed = true;
  expect(await refreshBrokerPrices({ force: true })).toBe(false);
  expect(mocks.fetchPrices).toHaveBeenCalledWith({ force: true });
  expect(mocks.runTransaction).not.toHaveBeenCalled();
 });
 it('clears a failed refresh so the next refresh can retry',async()=>{
  mocks.fetchPrices.mockRejectedValueOnce(new Error('network'));
  await expect(refreshBrokerPrices()).rejects.toThrow('network');
  await expect(refreshBrokerPrices()).resolves.toBe(true);
  expect(mocks.fetchPrices).toHaveBeenCalledTimes(2);
 });
});

it('does not overwrite an edit with an older cached batch', async () => {
  mocks.updatedAt = Date.now() - 30_000;
  mocks.data[0].data.lastUpdated = new Date().toISOString();
  await refreshBrokerPrices();
  expect(mocks.updates.map(row => row.id)).toEqual(['jpm']);
  expect(mocks.updates[0].payload.lastUpdated).toBe(new Date(mocks.updatedAt).toISOString());
});

it('shares one positions read across the four views and revalues when quotes change', async () => {
  const [brokers, portfolio] = await Promise.all([
    fetchPortfolioValuation({ refreshPrices: false }),
    fetchPortfolioValuation({ refreshPrices: false }),
    readBrokerPositions(),
    readBrokerPositions(),
  ]);
  expect(portfolio).toBe(brokers);
  mocks.meta = { NU: { changePercent: 3 } };
  const next = await fetchPortfolioValuation({ refreshPrices: false });
  expect(next.brokers[0].assets[0].changePercent).toBe(3);
  expect(mocks.getDocs).toHaveBeenCalledTimes(1);
});

it('discards a late read from before an edit and shares the new read', async () => {
  const slow = Promise.withResolvers();
  mocks.getDocs.mockReturnValueOnce(slow.promise);
  const pending = readBrokerPositions();
  invalidateBrokerPositions();
  const saved = await readBrokerPositions();
  slow.resolve({ docs: [] });
  expect(await pending).toBe(saved);
  expect(mocks.getDocs).toHaveBeenCalledTimes(2);
});

it('discards data when the account changes during a read', async () => {
  const pending = readBrokerPositions();
  mocks.user = {};
  await expect(pending).rejects.toThrow('Cambió la sesión');
  await readBrokerPositions();
  expect(mocks.getDocs).toHaveBeenCalledTimes(2);
});

it('retries after failure and expires positions after 30 seconds', async () => {
  vi.useFakeTimers();
  try {
    mocks.getDocs.mockRejectedValueOnce(new Error('offline'));
    await expect(readBrokerPositions()).rejects.toThrow('offline');
    await readBrokerPositions();
    vi.advanceTimersByTime(29_999);
    await readBrokerPositions();
    expect(mocks.getDocs).toHaveBeenCalledTimes(2);
    vi.advanceTimersByTime(1);
    await readBrokerPositions();
    expect(mocks.getDocs).toHaveBeenCalledTimes(3);
  } finally {
    vi.useRealTimers();
  }
});

it('shows confirmed close instead of a newer intraday saved price or zero, without writing positions', async () => {
  const closeAt = Date.parse('2026-12-14T17:00:00-03:00');
  mocks.status = { backup: true, closed: true, mepAt: closeAt, mepClose: true };
  mocks.data[0].data.lastUpdated = '2026-12-15T13:00:00-03:00';
  mocks.data[0].data.assets[0].price = 0;
  mocks.meta = { NU: { at: closeAt, source: 'close', price: 6000 } };
  const result = await fetchPortfolioValuation({ refreshPrices: false, onStoredValuation: () => {} });
  expect(result.brokers[0].assets[0].unitPrice).toBe(6000);
  expect(result.brokers[0].rate).toBe(2000);
  expect(result.totals.netUsd).toBeCloseTo(32.6, 8);
  expect(mocks.runTransaction).not.toHaveBeenCalled();
  expect(mocks.data[0].data.assets[0].price).toBe(0);
});
