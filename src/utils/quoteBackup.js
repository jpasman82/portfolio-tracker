import { collection, doc, getDoc, getDocs, limit, orderBy, query } from 'firebase/firestore';
import { db } from '../firebase/config';
import { readBrokerPositions } from './brokerPositions';
import { createSessionRead } from './sessionRead';
import { assetDictionary } from './dictionary';
import { isUsdBroker } from './brokers';
import { parseNum } from './numberFormat';
import { bookPath, mergeBooks, validPrice, validTicker, groups } from '../../shared/marketBook.js';

export function closeBook(snapshot) {
  const book = { groups: {} };
  // The provider observation is received the next day. Use the valued session instead.
  const at = Date.parse(snapshot.valuationDate + 'T17:00:00-03:00');
  for (const row of snapshot.priceObservations ?? []) {
    if (row.status !== 'VALID' || row.stale || !groups.includes(row.group) || !validTicker(row.providerSymbol)) continue;
    (book.groups[row.group] ??= {})[row.providerSymbol] = { price: row.previousClose, at };
  }
  for (const key of ['mep','cable']) {
    if (!snapshot.estimatedRates?.[key]) book[key] = { price: snapshot.rates?.[key], at };
  }
  return book;
}

export function brokerBook(id, data, types) {
  const at = Date.parse(data.lastUpdated);
  if (isUsdBroker(id) || !Number.isFinite(at)) return null;
  const book = { groups: {}, mep: { price: parseNum(data.usdRate), at } };
  for (const asset of data.assets ?? []) {
    const ticker = asset.ticker?.trim().toUpperCase();
    if (!validTicker(ticker) || data.missingPrices?.includes(ticker)) continue;
    const cat = assetDictionary[ticker]?.cat;
    const group = types.get(ticker) ?? (cat === 'CEDEARs' ? 'cedears' : cat === 'Acciones' ? 'acciones' : null);
    const price = parseNum(asset.price);
    if (group && validPrice(price)) (book.groups[group] ??= {})[ticker] = { price, at };
  }
  return book;
}

const backup = createSessionRead(async () => {
  const [market, history, brokers] = await Promise.allSettled([
    getDoc(doc(db, bookPath)).then(snapshot => JSON.parse(snapshot.data()?.payload ?? 'null')),
    getDocs(query(collection(db, 'portfolioDailySnapshots'), orderBy('date', 'desc'), limit(3))),
    readBrokerPositions(),
  ]);
  const closes = (history.value?.docs ?? []).map(d => closeBook(d.data()));
  const types = new Map();
  for (const book of [...closes, market.value]) {
    for (const group of ['acciones','cedears','bonosARS']) {
      for (const ticker of Object.keys(book?.groups?.[group] ?? {})) types.set(ticker, group);
    }
  }
  const saved = (brokers.value?.docs ?? []).map(d => brokerBook(d.id, d.data(), types));
  return mergeBooks([...saved, ...closes, market.value, ...closes.map(closes => ({ closes }))]);
}, 60_000);
export const readQuoteBackup = backup.read;
