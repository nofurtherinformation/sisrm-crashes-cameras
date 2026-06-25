# Speed Camera Placement — Plan

## Context & question
**Real question:** Where should Chicago add speed cameras to maximize reduction in injury crashes (via slower driving)?
**Headline deliverable:** A **Recommended Locations analysis** — a ranked, defensible shortlist of candidate street segments where a *new* camera would prevent the most injury crashes, with a per-site rationale and expected benefit.
**Decision it informs:** Which uncovered corridors to prioritize for the next round of camera installs.
**Audience:** Transportation/safety analysts + an interested public reader (scrollytelling explainer).
**Data reality (load-bearing):** Crash window is 2024-06-25 → 2026-06-24 (220,278 geocoded crashes). Of 212 cameras, ~52 went live *inside* that window (49 in 2025) → these are our natural experiment; the 126 cameras from 2013–15 are "always-on" and serve as controls.

## Decisions log
1. Target metric = **injury+KSI-weighted** crashes (severity weights; speed-related causes up-weighted).
2. Effect size = **measured locally** via interrupted time series / DiD on the ~52 in-window go-lives.
3. Legal Children's-Safety-Zone constraint = **ignored in v1**, flagged in output (no park/school data sourced).
4. Spatial unit = **street segment / short corridor** (Chicago centerline file).
5. Frontend = **MapLibre GL + Scrollama + D3, token-free** (Protomaps/free basemap); Python pipeline emits static GeoJSON/JSON.
6. Reach bar = **counterfactual ranking with uncertainty**: per-site expected injury-crashes prevented/yr + CIs, interactive top-N selector.
7. Delivery = **Docker**: one image runs the pipeline, one serves the web app (docker-compose).
8. Crash→segment attribution = snap to nearest centerline within **threshold (default 50 m)**; corridor = segment + immediate neighbors.
9. **Recommended Locations is the headline output** — a standalone ranked table + map layer + scrollytelling section, with per-site rationale, not just a hidden score.

## Data sources
| source | grain | license | freshness | join key | risk |
|--------|-------|---------|-----------|----------|------|
| Speed Camera Locations (`speed-camera-locations.csv`) | 212 cameras | Chicago Open Data (public domain) | static snapshot | lat/lon → nearest segment; GO-LIVE DATE | go-live skew (most pre-2024); approach dir (WB/EB) coarse |
| Traffic Crashes (`crashes-06-2024-to-06-2026.parquet`) | 220,278 crash records, geocoded + WKB geometry | Chicago Open Data (public domain) | 2024-06 → 2026-06 | LAT/LON + geometry → segment | ~missing geocodes; self-reported severity; underreporting of minor crashes |
| Street Center Lines (`street-centerlines.parquet`) | 56,338 segments, WKB geometry | Chicago Open Data (public domain) | current | objectid/trans_id; spatial | direction/oneway fields messy; segment length varies |
| *(deferred)* Parks + Schools | point/polygon | Chicago Open Data | — | spatial | only needed if Decision 3 reversed |

## Method & validation
**Pipeline (Python: geopandas, shapely, pandas, statsmodels, pyarrow, h3 optional).**
1. **Clean & project** all layers to a metric CRS (EPSG:3435, IL State Plane ft, or 26971 m). Drop ungeocoded crashes; log drop rate.
2. **Attribute crashes → segments**: nearest-segment join within 50 m; carry severity weights. Severity weight vector: fatal=10, incapacitating=5, non-incapacitating=2, reported-not-evident=1, none=0.2 (tunable). Speed-related cause multiplier ×1.5.
3. **Camera coverage**: map each camera to its segment(s) + approach corridor; tag go-live date.
4. **Effect estimation (causal core)** — for the ~52 in-window go-lives: interrupted time series with comparison group (matched always-on/never-camera segments). Monthly weighted-crash counts per treated corridor; estimate level/slope change post-go-live via Poisson/negative-binomial GLM with segment + month fixed effects. Pool to a single effect (and per-context effects: arterial vs. residential). Output: % reduction in injury-weighted crashes + CI.
5. **Recommended Locations (headline analysis)**: candidate set = uncovered segments (no current camera, ≥ min crash volume to avoid noise). For each, compute baseline injury-weighted crash rate, apply pooled effect → **expected injury-crashes prevented/yr** with CI propagated. Rank. Each recommendation carries a **rationale record**: crash count + severity mix, dominant contributory causes, time-of-day/peak pattern, distance to nearest existing camera (coverage gap), and a flag for likely regression-to-mean (single-period spike vs. persistent burden). Optional de-clustering so the top-N spans corridors rather than stacking one hotspot. Output ranked top-N + full scored table.
6. **Artifacts**: `recommended_locations.{geojson,csv}` (ranked sites + rationale + expected benefit/CI — primary deliverable), `segments.geojson` (all scores), `cameras.geojson`, `effect_estimates.json`, `before_after_series.json`.

**Validation / failure modes:**
- **Placebo test**: fake go-live dates → effect should vanish.
- **Pre-trend check**: treated vs. control parallel pre-trends before go-live.
- **Sensitivity**: vary attribution threshold (25/50/100 m), severity weights, comparison-group definition.
- **Spatial spillover/displacement**: check crash changes in adjacent segments (cameras may displace speeding).
- **Regression-to-mean caveat**: cameras sited at hotspots → naive before/after overstates; the comparison group + pre-trend guard against this. State explicitly.
- **Small-n / short post-period**: 2026 installs have months of post data; report n and exclude <X months from pooled estimate, blend cautiously.
- **MAUP**: segment definition affects results; report under ≥2 corridor definitions.

## Execution steps
1. **Repo scaffold**: `pipeline/`, `web/`, `data/`, `outputs/`, `docker/`, `docker-compose.yml`, `README.md`.
2. **Ingest + clean** all three layers; reproject; persist cleaned parquet; log quality stats.
3. **Crash→segment attribution** module + severity weighting; unit-test on known points.
4. **Camera coverage + go-live tagging** module.
5. **ITS/DiD effect estimation** module; produce `effect_estimates.json` + diagnostics (pre-trend, placebo).
6. **Recommended Locations** module (headline): candidate filter, scoring, CI propagation, rationale records, de-clustering; produce `recommended_locations.{geojson,csv}` + `segments.geojson`.
7. **Before/after time series** export for treated cohort → `before_after_series.json`.
8. **Web app**: MapLibre map (ranked segments choropleth + camera pins + highlighted **recommended sites** layer), Scrollama narrative ending in a "Where to put them next" section, D3 before/after charts, interactive top-N selector + per-site rationale/CI card.
9. **Dockerize**: pipeline image (runs end-to-end → outputs), web image (serves static + artifacts); compose.
10. **README**: methodology, caveats (regression-to-mean, legal safety zones), run/deploy instructions.
11. **Verification pass**: re-run sensitivity grid; sanity-check top sites against known dangerous corridors; review charts for misleading scales.

## Aesthetic spec (skin) — "Civic Grid"
- **Palette:** ink `#111111` on paper `#F4F2ED`; single accent **signal red `#E2231A`** (camera/risk), neutral grey scale `#D8D5CD / #9A958A / #555049`; sequential risk ramp warm-to-red `#F4F2ED → #F2C14E → #E2231A`; comparison/"after" cool `#2B6CB0`.
- **Type:** Roboto — **Bold** for headers/labels/numbers, Regular for body, Mono (Roboto Mono) for figures/tooltips. Tight tracking on headers, generous leading on body.
- **Chart conventions:** no chartjunk; thin 1px rules, no gridlines except baseline; direct labeling over legends; axes in grey, data in ink/accent; before/after = grey (before) → red or blue (after) with a vertical go-live rule; consistent y-scales across small multiples.
- **Layout grid:** 12-col, wide margins, left-aligned ragged-right text, strong horizontal rules; map full-bleed with text in a fixed side rail (scrollytelling). Lots of intentional negative space.
- **Do:** asymmetric balance, one accent color, numbers as hero. **Don't:** gradients-for-decoration, drop shadows, rounded cartoonish UI, more than one accent hue, pie charts.

## Definition of done
- **MVP:** Reproducible Dockerized pipeline + web app; **Recommended Locations** ranked map + exported table (injury-weighted, with per-site rationale); before/after scrollytelling for the in-window cohort; README with deploy steps.
- **Reach:** Each recommended site shows **expected injury-crashes prevented/yr with CIs** from the measured ITS effect; interactive top-N selector with rationale cards; de-clustered to span corridors; validated via placebo + pre-trend + sensitivity grid; honest caveats on regression-to-mean and legal siting.

## Open risks & assumptions
- Assumes in-window go-live crash signal is detectable at n≈52 with short post-periods for 2025–26 installs — biggest threat to the causal core; literature-prior fallback available if estimates are too noisy.
- Assumes nearest-segment-within-50 m attribution is adequate; intersections/multi-approach roads may mis-assign.
- Ignoring legal Children's-Safety-Zone constraint means top sites may be non-sitable in reality (flagged, not enforced).
- Severity weights and speed-cause multiplier are judgment calls; surfaced as tunable params + sensitivity.
- Camera approach direction (WB/EB) is coarse; corridor-level (not directional) effect assumed.
- Public-domain data, no PII concerns; crash severity self-reported and minor crashes underreported.
