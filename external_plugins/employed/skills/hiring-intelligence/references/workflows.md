# Workflows per audience

Call `intel_vocabularies` (`lm_meta`) first: it shows the presets and limits. Filters from [the endpoint reference](endpoints.md) narrow every step; keep them identical across steps so numbers reconcile.

## Universities

1. `lm_programmes` (`q`, `plevel`, `discipline`) to find the catalogue id; `id=` for taught skills.
2. `lm_programme programme=<id>`: entry roles, cities, employers, skill gap, stated entry pay. If `widening` is present, say which step was used.
3. `lm_programme_compare programmes=a,b,...` for 2 to 6 programmes under the same filters.
4. `lm_unit unit=Label~city+city~prog+prog` for a campus, school or department; `lm_unit_compare units=...|...` against peers.
5. Skill work: `lm_curriculum taught=...` for coverage; `lm_match terms=...` to see how a custom skill is matched before relying on its count; `lm_skill_groups` for the taxonomy view. The syllabus-upload parser is web-only.
6. Outreach list: the employers in the `lm_programme` / `lm_unit` result. State they are market-side demand, not placement outcomes.

## Private-markets investors

1. Resolve names: `lm_search kind=company q=...` for one, `lm_resolve companies_nl=...` for a pasted list; read each `status` (matched, suggested, ambiguous, no_open_roles, not_covered) and do not silently drop non-matches.
2. `lm_portfolio companies=...` (page with `offset`/`page_size`); quote null growth with its flag.
3. `lm_portfolio_skills companies=... kw=...` for what the portfolio asks for.
4. Context: `lm_peers company=...`; `lm_screener listed=private`; `lm_market_map kw=...`; `lm_radar kw=... companies=...`.

## Government and regional bodies

1. `lm_regions regions=country:india,city:bengaluru` to compare places; `lm_region country=... city=...` for one scorecard.
2. `lm_fdi country=... peers=country:us,country:uk` for foreign employers, entrants and prospects hiring in peer regions but not here.
3. `lm_clusters candidates=city within=<country>` plus the persona filters, with explicit weights; state the weights used.
4. Before quoting a share or a change, read `base.grade` on the response (or `lm_coverage`). `thin`: quote counts and names only. `too_few`: point to the postings. Give `change.before` and `change.after` with the percentage.
4. Supporting: `lm_flow city=...` (labelled forecast), `geography`, `lm_skills`, `visa`.

## Public-markets analysts

1. `tickers` to see mapped tickers, then `series entity=T:NVDA dim=total` (or `dim=country|function|skill`).
2. `compare entity=T:NVDA,T:AMD` (up to 8) and `movers group=ticker|sector|cap_band` for who is surging; keep `min_base` so thin bases are not ranked.
3. `earnings entity=...` for hiring before reports next to the share move (descriptive only). `lifecycle entity=...` for days open and repost rate.
4. `visa_breaks country=*` or `at=YYYY-MM-DD`: report shift, p-value and the `coverage` field; a break coinciding with our own board or re-tag events is not policy.
5. Same-store caveat every time: indices exclude boards we added or repaired. Point in time: figures are as of the call (`as_of`) over the `days` window you asked for; do not extend them beyond that window or back-fill a period the series does not cover.
