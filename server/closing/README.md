# Morning previous-close valuation

Morning policy: `BYMA_SNAPSHOT_PREVIOUS_CLOSE`, version
`morning-previous-close-v6`.

## Business boundary

The historical portfolio is the sum of the portfolios stored in the top-level
`brokerPositions` collection. Loans, Activos, Reclus, loan movements, interest
and `nonBrokerAssets` are not inputs and contribute zero to this series. The
morning job never writes `brokerPositions`.

## Production flow

Vercel schedules `GET /api/portfolio-snapshot-morning` in the 08, 09, 10,
12, 16 and 19 ART hours on weekdays. Each schedule has its own daily entry.
The first two windows protect the holdings before trading. Before 09:40 ART
and from 21:00 ART the handler only prepares or reads the daily document.
Between those times it also requests Snapshot if the close remains incomplete.
The 19 ART attempt logs `morning_close_unresolved` for unresolved days.
Brokers and Evolución independently watch the latest five due trading dates
from 19:00 ART. The final hour remains in progress until 20:00 ART.
Notifications appear inside the app only. The earliest allowed invocation is 08:00 ART.
The versioned calendar determines the preceding session.

The first invocation creates `portfolioDailySnapshots/{valuationDate}` with
frozen quantities and debt before calling BYMA. Responses from the five groups
are checked independently. Missing prices or FX leave the affected values
pending or estimated according to [the price policy](PREVIOUS_CLOSE_POLICY.md).
The recorded state includes group errors, dated references and the missing
requirements. Each subsequent invocation can improve the same partial document
using its frozen inputs and a Firestore update-time precondition. Complete
closes return immediately. The API rejects request-controlled dates.

Authentication retains the prior production contract: exact bearer match when
`CRON_SECRET` exists; otherwise the exact Vercel Cron user agent is accepted
only in Production and only on the exact morning route.

## Calendar

`calendar.js` covers every date in 2026 using the reviewed BYMA calendar at
<https://www.byma.com.ar/mercado/calendario-bursatil>. It distinguishes:

- `TRADING`;
- `LIMITED_WITH_TRADING` for BYMA days without settlement but with trading; and
- `CLOSED` for weekends and no-trading holidays.

The 2027 calendar is provisional pending the exchange bulletin. It uses
national holidays and weekday transfers in Law 27.399, articles 1 and 6.
Confirm any special or rescheduled sessions, including Holy Thursday,
November and year-end, against BYMA before marking 2027 reviewed.
The metadata includes a version, coverage, provisional status, source and review date. A needed
date outside the covered year is `CALENDAR_UNKNOWN` and fails closed. BYMA notes
that its calendar may be updated following official resolutions, so extending
or revising coverage requires a new reviewed version.

## Price and identity contract

Only numeric, finite `previous_close > 0` is eligible. `trade`, `trades`,
`closing_price` and general cached local prices are ineligible. See the dated CO26 exception in the price policy.
Exactly-zero holdings do not create a quote requirement; negative holdings do.

Identity remains strict for symbol/security ID, BYMA category, requested group,
currency, settlement `0002`, response market `CT` and operative form `C`.
Acciones and CEDEARs are not collapsed when the same symbol appears in both.
Fixed-income quotes retain their `PER_100_NOMINAL` unit.

Each official snapshot traces `informationDate`, `valuationDate`, calendar
metadata, policy, source, capture time, input hash, build ID, MEP legs and every
selected price/identity tuple.

## Retired night surface

The public capture and publish API files and both night crons were removed.
`pipeline.js`, the last-trade tests and `LAST_TRADE_POLICY.md` remain as an
unexposed rollback/audit record. `model.js` and `repository.js` also retain the
reviewed shared group/hash/number and Firestore REST primitives. The morning
route never invokes the old `runClose` or `createRepository` reconciliation
path. The morning valuation uses the generic Firestore REST store.

## Verification

```text
npm run test:b1
npm test
npm run test:b1:firestore
npm run test:firestore
npm run build
npx eslint api/portfolio-snapshot-morning.js server/closing scripts/morning-byma-readonly.mjs test/b1/morning.firestore.test.js
git diff --check
```
