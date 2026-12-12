import { calendarTrace, CALENDAR_STATES, classifyBymaDate, previousTradingSession } from './calendar.js';
import { valueMorningPositions } from './morning-valuation.js';
import { GROUPS, hash, number } from './model.js';

export const MORNING_POLICY_VERSION = 'morning-previous-close-v6';
export const MORNING_PRICE_POLICY = 'BYMA_SNAPSHOT_PREVIOUS_CLOSE';
export const MORNING_SOURCE = 'vercel-cron-morning-previous-close';
export const VALUATION_SCOPE = Object.freeze({ name: 'BROKERS_ONLY', collection: 'brokerPositions' });

const EXPECTED_CATEGORY = Object.freeze({ acciones: 1, cedears: 23, bonosARS: 3, bonosUSD: 3, bonosEXT: 3 });
const JPM_USD_BOND_ALIASES = Object.freeze({
  AE38: 'AE38D', AL30: 'AL30D', AL35: 'AL35D', AL41: 'AL41D',
  CO26: 'CO26D', GD35: 'GD35D', TFU27: 'TU27D',
});
const APPROVED_LAST_KNOWN_FALLBACKS = Object.freeze({
  'bonosARS:CO26': Object.freeze({
    group: 'bonosARS',
    providerSymbol: 'CO26',
    observedInformationDate: '2026-10-26',
    securityId: 'CO26-0001-C-CT-ARS',
    currency: 'ARS',
    market: 'CT',
    settlement: '0001',
    operativeForm: 'C',
    category: 3,
    quoteUnit: 'PER_100_NOMINAL',
  }),
});
const fail = (code, details = null) => Object.assign(new Error(code), { code, details });
const bond = (ticker) => /^[A-Z]{2,3}\d{2}[A-Z]?$/i.test(ticker);

export function freezeMorningInputs(positions) {
  if (!Array.isArray(positions) || positions.length === 0) throw fail('EMPTY_POSITIONS');
  const requirements = new Map();
  const add = (key, groups, symbols) => {
    requirements.set(key, { key, groups, symbols });
    return key;
  };
  add('fx:MEP:ARS', ['bonosARS'], ['AL30']);
  add('fx:MEP:USD', ['bonosUSD'], ['AL30D']);
  const bindings = [];
  const frozenPositions = positions.map(({ id, data, updateTime = null }) => {
    if (!id || !data || typeof data !== 'object') throw fail('INVALID_INPUT');
    return {
      id: String(id),
      updateTime,
      data: {
        debt: data.debt == null || data.debt === '' ? 0 : number(data.debt, `${id}:debt`),
        assets: (data.assets || []).map((asset) => {
          const quantity = number(asset?.quantity, `${id}:quantity`);
          const ticker = String(asset?.ticker || '').trim().toUpperCase();
          if (quantity !== 0 && !ticker) throw fail('INVALID_INPUT');
          // BPA11 is the BTG Pactual CEDEAR. Override the stale persisted
          // isBond=true value left by the former ticker-shape heuristic.
          const isBond = ticker === 'BPA11' ? false : Boolean(asset?.isBond || bond(ticker));
          // Keep every non-zero holding, including positions awaiting a quote.
          if (quantity !== 0) {
            if (ticker === 'PESOS') {
              bindings.push({ brokerId: String(id), ticker, quantity, isBond, key: null,
                providerSymbol: null, valuationKind: 'ARS_CASH', convertToUSD: id === 'jpm' });
            } else if (ticker === 'CABLE') {
              const key = add('fx:CABLE:EXT', ['bonosEXT'], ['AL30C']);
              bindings.push({ brokerId: String(id), ticker, quantity, isBond, key,
                providerSymbol: 'AL30C', valuationKind: 'CABLE_CASH', convertToUSD: id === 'jpm' });
            } else {
              const usdBondAlias = id === 'jpm' && isBond ? JPM_USD_BOND_ALIASES[ticker] : null;
              const providerSymbol = usdBondAlias || ticker;
              const groups = usdBondAlias ? ['bonosUSD'] : isBond ? ['bonosARS'] : ['acciones', 'cedears'];
              const key = add(`${groups.join('+')}:${providerSymbol}`, groups, [providerSymbol]);
              const cachedPrice = Number(asset?.price);
              bindings.push({ brokerId: String(id), ticker, quantity, isBond, key,
                providerSymbol, valuationKind: 'MARKET', convertToUSD: id === 'jpm' && !usdBondAlias,
                lastKnownPrice: APPROVED_LAST_KNOWN_FALLBACKS[key] && cachedPrice > 0
                  && Number.isFinite(cachedPrice) ? cachedPrice : null });
            }
          }
          // Cached client price/rate is deliberately excluded from historical inputs.
          return { ticker, quantity, isBond };
        }),
      },
    };
  }).sort((a, b) => a.id.localeCompare(b.id));
  bindings.sort((a, b) => `${a.brokerId}:${a.ticker}`.localeCompare(`${b.brokerId}:${b.ticker}`));
  const core = {
    sourceCollection: VALUATION_SCOPE.collection,
    valuationScope: VALUATION_SCOPE.name,
    policyVersion: MORNING_POLICY_VERSION,
    positions: frozenPositions,
    bindings,
    requirements: [...requirements.values()].sort((a, b) => a.key.localeCompare(b.key)),
  };
  return { ...core, inputHash: hash(core) };
}

export function validateInformationDates(responses, informationDate, groups = Object.keys(GROUPS)) {
  const groupDates = {};
  for (const group of groups) {
    const rows = responses[group]?.result;
    if (!Array.isArray(rows) || rows.length === 0) throw fail('BYMA_GROUP_DATE_MISSING', { group });
    const dates = [...new Set(rows.map((row) => row && typeof row === 'object' ? String(row.Date ?? '') : ''))].sort();
    if (dates.length !== 1 || !/^\d{4}-\d{2}-\d{2}$/.test(dates[0])) {
      throw fail('BYMA_GROUP_DATE_INCONSISTENT', { group, dates });
    }
    if (dates[0] !== informationDate) {
      throw fail('BYMA_INFORMATION_DATE_MISMATCH', { group, expected: informationDate, actual: dates[0] });
    }
    groupDates[group] = dates[0];
  }
  return groupDates;
}

export function normalizePreviousClose(row, group, informationDate) {
  if (!row || typeof row !== 'object' || Array.isArray(row) || !GROUPS[group]) {
    return { status: 'REJECTED', reason: 'INVALID_ROW', group, providerSymbol: null };
  }
  const spec = GROUPS[group];
  const providerSymbol = String(row.symbol || '').trim().toUpperCase();
  const currency = String(row.currency ?? 'UNKNOWN');
  const market = String(row.market ?? 'UNKNOWN');
  const settlement = String(row.settlPeriod ?? 'UNKNOWN');
  const operativeForm = String(row.operativeForm ?? 'UNKNOWN');
  const securityId = row.security_id == null ? null : String(row.security_id);
  const category = typeof row.category === 'number' ? row.category : null;
  const providerDate = row.Date == null ? null : String(row.Date);
  const price = typeof row.previous_close === 'number' && Number.isFinite(row.previous_close)
    ? row.previous_close : null;
  const identity = {
    providerSymbol,
    securityId,
    segment: spec.group,
    currency,
    market,
    settlement,
    operativeForm,
    requestedMarket: spec.market || null,
    requestedOperativeForm: 'CONTADO',
    category,
    quoteUnit: spec.type === 'fixed_income' ? 'PER_100_NOMINAL' : 'PER_UNIT',
  };
  const validSettlements = spec.type === 'fixed_income' ? ['0002', '0001'] : ['0002'];
  const identityMismatch = !providerSymbol || !securityId || currency !== spec.currency
    || !validSettlements.includes(settlement) || market !== 'CT' || operativeForm !== 'C'
    || category !== EXPECTED_CATEGORY[group]
    || securityId !== `${providerSymbol}-${settlement}-C-CT-${currency}`;
  const reason = identityMismatch ? 'INVALID_IDENTITY'
    : providerDate !== informationDate ? 'WRONG_INFORMATION_DATE'
      : !(price > 0) ? 'MISSING_PREVIOUS_CLOSE' : null;
  return {
    ...identity,
    group,
    providerDate,
    informationDate,
    price,
    priceType: 'PREVIOUS_CLOSE',
    source: 'BYMA_SNAPSHOT',
    pricePolicy: MORNING_PRICE_POLICY,
    policyVersion: MORNING_POLICY_VERSION,
    quoteKey: hash(identity),
    status: reason ? 'REJECTED' : 'VALID',
    reason,
    broadcastTime: row.broadcast_time == null ? null : String(row.broadcast_time),
  };
}

export function selectPreviousClose(requirement, observations) {
  const relevant = observations.filter((observation) => requirement.groups.includes(observation.group)
    && requirement.symbols.includes(observation.providerSymbol));
  const valid = relevant.filter((observation) => observation.status === 'VALID');
  if (!valid.length) throw fail('MISSING_REQUIRED_PREVIOUS_CLOSE', {
    key: requirement.key,
    reasons: [...new Set(relevant.map((observation) => observation.reason).filter(Boolean))].sort(),
  });
  const quoteKeys = new Set(valid.map((observation) => observation.quoteKey));
  const prices = new Set(valid.map((observation) => observation.price));
  if (quoteKeys.size !== 1 || prices.size !== 1) throw fail('AMBIGUOUS_PREVIOUS_CLOSE', { key: requirement.key });
  return valid[0];
}

function selectApprovedLastKnownPrice(requirement, bindings) {
  const approved = APPROVED_LAST_KNOWN_FALLBACKS[requirement.key];
  if (!approved) return null;
  const prices = [...new Set(bindings.filter((binding) => binding.key === requirement.key)
    .map((binding) => binding.lastKnownPrice).filter((price) => price > 0 && Number.isFinite(price)))];
  if (prices.length !== 1) return null;
  const identity = {
    providerSymbol: approved.providerSymbol,
    securityId: approved.securityId,
    segment: GROUPS[approved.group].group,
    currency: approved.currency,
    market: approved.market,
    settlement: approved.settlement,
    operativeForm: approved.operativeForm,
    requestedMarket: GROUPS[approved.group].market || null,
    requestedOperativeForm: 'CONTADO',
    category: approved.category,
    quoteUnit: approved.quoteUnit,
  };
  return {
    ...identity,
    group: approved.group,
    providerDate: approved.observedInformationDate,
    informationDate: approved.observedInformationDate,
    price: prices[0],
    priceType: 'LAST_KNOWN_PREVIOUS_CLOSE',
    source: 'BROKER_POSITION_LAST_KNOWN_BYMA',
    pricePolicy: MORNING_PRICE_POLICY,
    policyVersion: MORNING_POLICY_VERSION,
    quoteKey: hash({ ...identity, price: prices[0], source: 'BROKER_POSITION_LAST_KNOWN_BYMA' }),
    status: 'VALID_FALLBACK',
    reason: 'CURRENT_BYMA_ROW_NOT_FOUND',
    broadcastTime: null,
    stale: true,
  };
}

function missingRequirementDetail(requirement, observations, bindings, error) {
  const relevant = observations.filter((observation) => requirement.groups.includes(observation.group)
    && requirement.symbols.includes(observation.providerSymbol));
  const rejectionReasons = relevant.map((observation) => observation.reason).filter(Boolean);
  const reasons = [...new Set([
    ...(relevant.length ? rejectionReasons : ['BYMA_ROW_NOT_FOUND']),
    ...(error.code === 'AMBIGUOUS_PREVIOUS_CLOSE' ? ['AMBIGUOUS_PREVIOUS_CLOSE'] : []),
  ])].sort();
  return {
    requirementKey: requirement.key,
    ticker: requirement.symbols[0] || null,
    providerSymbols: requirement.symbols,
    groups: requirement.groups,
    positions: bindings.filter((binding) => binding.key === requirement.key).map((binding) => ({
      broker: binding.brokerId,
      quantity: binding.quantity,
      localTicker: binding.ticker,
      providerSymbol: binding.providerSymbol,
    })),
    reasons,
    candidates: relevant.map((observation) => ({
      providerSymbol: observation.providerSymbol,
      group: observation.group,
      previousClose: observation.price,
      providerDate: observation.providerDate,
      status: observation.status,
      reason: observation.reason,
      currency: observation.currency,
      settlement: observation.settlement,
      market: observation.market,
      operativeForm: observation.operativeForm,
      category: observation.category,
      securityId: observation.securityId,
    })),
  };
}

const safeGroupError = (error) => /^BYMA_[A-Z_]+$/.test(error?.code)
  ? error.code : 'BYMA_GROUP_UNAVAILABLE';

function collectMarketData(responses, informationDate) {
  const observations = [];
  const groupDates = {};
  const groupErrors = {};
  for (const group of Object.keys(GROUPS)) {
    try {
      if (responses[group]?.error) throw responses[group].error;
      Object.assign(groupDates, validateInformationDates(responses, informationDate, [group]));
      for (const row of responses[group].result) observations.push(normalizePreviousClose(row, group, informationDate));
      if (responses[group].supplementalError) groupErrors[group] = 'BYMA_SUPPLEMENT_UNAVAILABLE';
    } catch (error) {
      groupErrors[group] = safeGroupError(error);
    }
  }
  return { observations, groupDates, groupErrors };
}

function storedQuote(key, quote) {
  const { group, providerSymbol, providerDate, currency, market, settlement, operativeForm,
    category, securityId, quoteUnit, priceType, source, status } = quote;
  return { key, group, providerSymbol, previousClose: quote.price, providerDate, currency, market,
    settlement, operativeForm, category, securityId, quoteUnit, priceType, source, status, stale: quote.stale === true };
}

// Only reuse an official, identifiable instrument with the expected unit and date.
// A reference is never carried through a second session. FX is handled in pairs.
function priorReference(requirement, previous, informationDate) {
  if (previous?.source !== MORNING_SOURCE
    || previous.pricePolicy !== MORNING_PRICE_POLICY || !(previous.informationDate < informationDate)) return null;
  const prior = previous.priceObservations?.find((row) => row.key === requirement.key);
  if (!prior || !requirement.groups.includes(prior.group) || !requirement.symbols.includes(prior.providerSymbol)
    || !/^\d{4}-\d{2}-\d{2}$/.test(prior.providerDate) || prior.providerDate > previous.informationDate
    || prior.status !== 'VALID' || prior.stale || prior.source !== 'BYMA_SNAPSHOT'
    || prior.priceType !== 'PREVIOUS_CLOSE' || prior.providerDate !== previous.informationDate) return null;
  const checked = normalizePreviousClose({ symbol: prior.providerSymbol, security_id: prior.securityId,
    settlPeriod: prior.settlement, market: prior.market, operativeForm: prior.operativeForm, currency: prior.currency,
    category: prior.category, previous_close: prior.previousClose, Date: prior.providerDate }, prior.group, prior.providerDate);
  if (checked.status !== 'VALID' || checked.quoteUnit !== prior.quoteUnit) return null;
  return { ...storedQuote(requirement.key, checked), status: 'VALID_FALLBACK', priceType: 'LAST_KNOWN_PREVIOUS_CLOSE',
    source: 'PRIOR_OFFICIAL_SNAPSHOT', referenceDate: previous.valuationDate, stale: true };
}

function buildMorningSnapshot({ informationDate, valuationDate, capturedAt, input, market, current, previous }) {
  const { observations, groupErrors } = market;
  const saved = new Map(current?.priceObservations.map((row) => [row.key, row]));
  const selected = new Map();
  const missing = [];
  for (const requirement of input.requirements) {
    const key = requirement.key;
    const earlier = saved.get(key);
    if (earlier?.status === 'VALID') {
      selected.set(key, earlier);
      continue;
    }
    try {
      const quote = selectPreviousClose(requirement, observations);
      // A ticker-only equity holding can match two segments. Preserve that
      // identity check when only one of the two groups is available.
      if (requirement.groups.some((group) => !market.groupDates[group])) {
        throw fail('INCOMPLETE_GROUP_COVERAGE');
      }
      selected.set(key, storedQuote(key, quote));
    } catch (error) {
      if (!['MISSING_REQUIRED_PREVIOUS_CLOSE', 'AMBIGUOUS_PREVIOUS_CLOSE', 'INCOMPLETE_GROUP_COVERAGE'].includes(error.code)) throw error;
      const detail = missingRequirementDetail(requirement, observations, input.bindings, error);
      if (error.code === 'INCOMPLETE_GROUP_COVERAGE') detail.reasons.push(error.code);
      detail.reasons.push(...requirement.groups.filter((group) => groupErrors[group]).map((group) => groupErrors[group]));
      detail.reasons = [...new Set(detail.reasons)].sort();
      missing.push(detail);
      if (key.startsWith('fx:')) continue;
      let reference = priorReference(requirement, previous, informationDate) ?? earlier;
      if (!reference) {
        const approved = selectApprovedLastKnownPrice(requirement, input.bindings);
        if (approved && approved.providerDate < informationDate) reference = storedQuote(key, approved);
      }
      if (reference) selected.set(key, reference);
    }
  }
  // Keep today's available legs for retries. A reference rate uses both
  // legs of one previous session, never one current leg and one stale leg.
  const estimatedRates = {};
  const ratio = (name, denominatorKey) => {
    const denominator = input.requirements.find(row => row.key === denominatorKey);
    if (!denominator) return null;
    const numeratorKey = 'fx:MEP:ARS';
    const rate = selected.get(numeratorKey)?.previousClose / selected.get(denominatorKey)?.previousClose;
    if (rate > 0 && Number.isFinite(rate)) return rate;
    const ars = priorReference(input.requirements.find(row => row.key === numeratorKey), previous, informationDate);
    const usd = priorReference(denominator, previous, informationDate);
    const reference = ars?.previousClose / usd?.previousClose;
    if (reference > 0 && Number.isFinite(reference)) {
      estimatedRates[name] = { referenceDate: ars.referenceDate, legs: [ars, usd] };
      return reference;
    }
    const savedRate = current?.estimatedRates?.[name];
    if (savedRate && current.rates[name] > 0) {
      estimatedRates[name] = savedRate;
      return current.rates[name];
    }
    return null;
  };
  const mep = ratio('mep', 'fx:MEP:USD');
  const cable = ratio('cable', 'fx:CABLE:EXT');
  const calculated = valueMorningPositions(input, selected, mep, cable, capturedAt);
  const priceObservations = [...selected.values()];
  const fallbackPrices = priceObservations.filter((quote) => quote.stale);
  const hasEstimates = fallbackPrices.length > 0 || Object.keys(estimatedRates).length > 0;
  const isComplete = !hasEstimates && !missing.length && mep !== null && (!selected.has('fx:CABLE:EXT') || cable !== null);
  const groupDates = { ...current?.groupDates, ...market.groupDates };
  const buildId = hash({ inputHash: input.inputHash, informationDate, valuationDate, priceObservations, estimatedRates, missing, groupDates, groupErrors });
  return { ...calculated, date: valuationDate, valuationDate, informationDate, source: MORNING_SOURCE,
    capturedAt: current?.capturedAt ?? capturedAt, updatedAt: capturedAt, isComplete,
    economicStatus: isComplete ? 'COMPLETE' : 'PARTIAL', valuationScope: VALUATION_SCOPE.name,
    inputSource: VALUATION_SCOPE.collection, inputHash: input.inputHash,
    frozenInput: isComplete ? null : input, policyVersion: MORNING_POLICY_VERSION, pricePolicy: MORNING_PRICE_POLICY,
    estimatedRates, priceSource: hasEstimates ? 'BYMA_SNAPSHOT_WITH_APPROVED_LAST_KNOWN_FALLBACK' : 'BYMA_SNAPSHOT',
    dailyPriceDefinition: 'BYMA previous_close for the following information date; dated references are flagged as estimates',
    groupDates, groupErrors, missing, calendar: calendarTrace(informationDate, valuationDate),
    rates: { mep, cable, mepSource: { ars: 'AL30', usd: 'AL30D', priceType: estimatedRates.mep ? 'PRIOR_OFFICIAL_SNAPSHOT' : 'PREVIOUS_CLOSE' } },
    priceObservations, fallbackPrices, b1BuildId: buildId, morningBuildId: buildId };
}

function verifyExisting(snapshot, valuationDate, informationDate) {
  const supported = snapshot.policyVersion === MORNING_POLICY_VERSION
    || snapshot.policyVersion === 'morning-previous-close-v5'
    || (snapshot.policyVersion === 'morning-previous-close-v4' && snapshot.isComplete);
  if (snapshot.source !== MORNING_SOURCE || snapshot.pricePolicy !== MORNING_PRICE_POLICY
    || snapshot.valuationDate !== valuationDate || snapshot.informationDate !== informationDate
    || !supported
    || (!snapshot.isComplete && !snapshot.frozenInput)) throw fail('EXISTING_SNAPSHOT_CONFLICT');
}

function result(snapshot, publicationStatus, log) {
  const { economicStatus: status, informationDate, valuationDate, morningBuildId: buildId } = snapshot;
  log({ event: 'morning_valuation_saved', status, informationDate, valuationDate, publicationStatus, buildId,
    missing: (snapshot.missing ?? []).map(({ ticker, reasons }) => ({ ticker, reasons })), groupErrors: snapshot.groupErrors ?? {} });
  return { status, publicationStatus, stage: snapshot.phase ?? publicationStatus,
    missingCount: snapshot.missing?.length ?? 0, informationDate, valuationDate, buildId,
    prices: snapshot.priceObservations.length, brokers: snapshot.brokers.length, mep: snapshot.rates.mep,
    snapshot: { date: snapshot.date, totalUsd: snapshot.totals.netUsd, brokers: snapshot.brokers.map((b) => b.brokerId),
      mep: snapshot.rates.mep, pricesUsed: snapshot.priceObservations.length, source: snapshot.source,
      policyVersion: snapshot.policyVersion, capturedAt: snapshot.capturedAt, valuationScope: snapshot.valuationScope } };
}

export async function runMorning({ informationDate, store, byma, loadPositions, prepareOnly = false,
  now = () => new Date().toISOString(), log = (entry) => console.info(JSON.stringify(entry)) }) {
  const capturedAt = now();
  const day = classifyBymaDate(informationDate);
  if (day.state === 'UNKNOWN') throw fail('CALENDAR_UNKNOWN');
  if (day.state === CALENDAR_STATES.CLOSED) throw fail('INFORMATION_DATE_NOT_TRADING');
  const valuationDate = previousTradingSession(informationDate);
  const path = 'portfolioDailySnapshots/' + valuationDate;
  let existing = await store.get(path);
  if (existing) {
    verifyExisting(existing.data, valuationDate, informationDate);
    if (existing.data.isComplete) return result(existing.data, 'NOOP', log);
  }
  let created = false;
  if (!existing) {
    const input = freezeMorningInputs(await loadPositions());
    const pending = buildMorningSnapshot({ informationDate, valuationDate, capturedAt, input,
      market: { observations: [], groupDates: {}, groupErrors: {} } });
    pending.phase = 'AWAITING_QUOTES';
    try {
      await store.commit([{ path, data: pending }]);
      created = true;
    } catch (error) {
      existing = await store.get(path);
      if (!existing) throw error;
    }
    existing ??= await store.get(path);
    if (!existing) throw fail('SNAPSHOT_WRITE_UNCONFIRMED');
    verifyExisting(existing.data, valuationDate, informationDate);
    if (existing.data.isComplete) return result(existing.data, 'NOOP', log);
  }
  // Before Snapshot opens, preserve the original holdings without manufacturing
  // a provider failure or replacing a partial valuation from another attempt.
  if (prepareOnly && existing.data.phase !== 'AWAITING_QUOTES') return result(existing.data, 'NOOP', log);
  const entries = prepareOnly ? [] : await Promise.all(Object.keys(GROUPS).map(async (group) => {
    try {
      const options = GROUPS[group].type === 'fixed_income' ? { fallbackSettlement: '0001' } : undefined;
      return [group, await byma.fetchGroup(group, options)];
    } catch (error) {
      return [group, { error }];
    }
  }));
  const market = prepareOnly ? { observations: [], groupDates: {}, groupErrors: {} }
    : collectMarketData(Object.fromEntries(entries), informationDate);
  let previous = null;
  try {
    const previousDate = previousTradingSession(valuationDate);
    const prior = await store.get('portfolioDailySnapshots/' + previousDate);
    if (prior?.data.valuationDate === previousDate && prior.data.informationDate === valuationDate) previous = prior.data;
  } catch (error) {
    log({ event: 'morning_reference_unavailable', valuationDate, code: error?.code === 'CALENDAR_UNKNOWN' ? error.code : 'PRIOR_SNAPSHOT_UNAVAILABLE' });
  }

  for (let attempt = 0; attempt < 5; attempt++) {
    if (existing) {
      verifyExisting(existing.data, valuationDate, informationDate);
      if (existing.data.isComplete) return result(existing.data, 'NOOP', log);
    }
    const snapshot = buildMorningSnapshot({ informationDate, valuationDate, capturedAt, market, previous,
      input: existing.data.frozenInput, current: existing.data });
    if (prepareOnly) {
      if (existing.data.phase !== 'AWAITING_QUOTES') return result(existing.data, 'NOOP', log);
      snapshot.phase = 'AWAITING_QUOTES';
    }
    if (existing.data.phase === snapshot.phase && existing.data.morningBuildId === snapshot.morningBuildId) {
      return result(existing.data, created ? 'PREPARED' : 'NOOP', log);
    }
    try {
      await store.commit([{ path, data: snapshot, version: existing?.version }]);
      return result(snapshot, prepareOnly ? 'PREPARED' : created ? 'PUBLISHED' : 'UPDATED', log);
    } catch (error) {
      const latest = await store.get(path);
      if (latest?.data.morningBuildId === snapshot.morningBuildId) return result(latest.data, 'NOOP', log);
      if (!latest || latest.version === existing.version) throw error;
      existing = latest;
    }
  }
  throw fail('SNAPSHOT_CONCURRENT_UPDATE');
}
