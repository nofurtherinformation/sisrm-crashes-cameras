# Chicago Speed Camera Placement

This project builds a reproducible, Dockerized analysis for ranking uncovered Chicago street segments where new speed cameras are expected to prevent the most injury-weighted crashes.

## Run

```bash
docker compose run --rm pipeline
docker compose up --build web
```

The React web app is served at `http://localhost:8080`. The web image runs `npm ci` and `npm run build` in a Node build stage, then serves the Vite output with nginx.

For local web-only development:

```bash
cd web
npm install
npm run dev
```

## GitHub Pages

The repository includes a GitHub Actions workflow at `.github/workflows/pages.yml`. It builds the Vite app and uploads `web/dist` to GitHub Pages.

To test the Pages artifact locally:

```bash
cd web
npm ci
npm run build:pages
```

`build:pages` copies only the web-required files from `outputs/` into `web/dist/outputs/`, including `segments_map.geojson` but excluding the larger analytical `segments.geojson`.

## Outputs

- `outputs/recommended_locations.geojson` and `outputs/recommended_locations.csv`: ranked top corridors with expected prevented injury-weighted crashes per year, confidence interval, rationale, coverage gap, severity mix, and legal siting flag.
- `outputs/segments.geojson`: all scored centerline segments for the risk surface.
- `outputs/segments_map.geojson`: simplified, nonzero-risk segment layer used by the scrollytelling map.
- `outputs/cameras.geojson`: camera points snapped to centerline segments.
- `outputs/effect_estimates.json`: quality stats, effect estimate, placebo and pre-trend diagnostics when available.
- `outputs/before_after_series.json`: monthly treated/control time series for the scrollytelling chart.
- `outputs/sensitivity_grid.json`: attribution threshold, multiplier, and candidate-filter sensitivity checks.

## Method

Crashes are cleaned, weighted by severity, and up-weighted when the primary or secondary contributing cause indicates speed-related risk. Records are snapped to the nearest street centerline segment within 50 meters after projection to EPSG:3435. Cameras are snapped the same way, with 2024-2026 go-live cameras used as the local natural experiment cohort.

The causal estimate uses a Poisson difference-in-differences model with month fixed effects over in-window camera corridors and matched uncovered control segments. If the local signal is unstable or non-protective over the short post-period, the ranking uses the plan-approved conservative prior fallback while preserving the observed estimate and diagnostics in `effect_estimates.json`.

Recommended locations are uncovered segments above a minimum injury-weighted crash burden. Expected benefit is baseline annual injury-weighted crashes multiplied by the selected effect size. The final shortlist is de-clustered so the top recommendations span corridors rather than repeating the same hotspot.

## Caveats

Legal Children's Safety Zone eligibility is not evaluated in v1 and is flagged on every recommendation. Crash severity is report-based, minor crashes are underreported, and camera siting at hotspots can create regression-to-the-mean bias. The local experiment is also short for newer 2025-2026 cameras, so uncertainty is surfaced in the exported confidence intervals.
