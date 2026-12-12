# BYMA Snapshot previous-close policy

## Contract

For a BYMA trading session `D`, the historical price is Snapshot
`previous_close` observed on the following covered information date. The BYMA
Snapshot field contract defines `previous_close` as the previous closing price.
That documented meaning is the semantic basis; live observations separately
establish population, identity and information-date consistency.

The reviewed Snapshot reference is:
<https://jira-tecval.atlassian.net/wiki/external/NTQ0OTRmYzBlMTUzNGFlOTg1MTFkMzI2OWIzYTM1MTc>.

`Date` identifies the date of the returned Snapshot information. It is not
silently re-labelled as the effective close date. The effective
`valuationDate` is derived independently through the versioned BYMA trading
calendar. `broadcast_time` is retained only as provider trace when available;
it is not date evidence.

## Recording a trading session

Each group must match the information date before its observations can be used.
A missing group or quote affects only dependent positions. Competing identities
remain unresolved. The daily document records coverage, missing requirements,
source failures and dated estimates. A partial valuation preserves quantities
and debt. An undetermined total is null in the affected currency.

Official prior-session observations with matching identity, currency and unit
can supply an estimate for an instrument. The existing dated CO26 exception
also applies after its observation date. Both carry their source and date.
For MEP and CABLE estimates, both validated legs must come from the
same preceding trading close. A missing leg never uses a mixed-date ratio.
The prior close date and both inputs are recorded separately in estimatedRates.
Partial rows remain eligible for upgrade. Estimates are never rolled forward again. Trades, closing_price and
undated broker prices are ineligible as general references.

The first writer freezes broker inputs before querying BYMA. Same-day retries
retain accepted prices and use a version precondition to improve the same
document. Complete and incompatible historical closes are protected.
