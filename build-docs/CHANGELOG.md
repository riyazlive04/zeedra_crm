# Changelog

_(one entry per feature commit)_

## F1 shadow-outlines (2026-12-07)
- `shadowPolygons` returns exact swept pieces per prism (base, top, side quads) instead of a convex hull: L/U-shaped blockers no longer shade their own notch.
- Map draws shadows in a `shadows` pane (opaque pieces, pane opacity 0.38): overlaps no longer darken.

## F2 shading-modes (2026-12-07)
- One `shadeMode` (Off / Live sun / Annual) replaces two overlapping toggles; labeled radio group and a labeled Results button.
- Live legend (blue / amber / red / grey by shaded cell groups); night shows "sun below the horizon" instead of 100% loss.
- Module hover tooltips in both modes; annual colours stay (matched by module id) while recalculating; analysis errors stop the retry loop and show a toast.

## F3 shade-metrics (2026-12-07)
- `annualAnalysis` now also returns TOF, TSRF (per module, per zone, system), month×hour loss table, obstruction horizon profile (worst module, 15° bins) and 9am–3pm shade-free %.
- TOF reference = tilt |lat|, equator-facing (documented simplification of "optimal orientation").

## F4 shade-report (2026-12-07)
- Results: 5 KPI tiles (loss, TSRF, energy, yield, shade-free 9–3), per-roof table, single-axis monthly kWh chart, month×hour loss table (sequential red bins + legend), sun path with obstruction horizon, glossary.
- Print / Save PDF: report rendered into a body portal with company name, customer, site, system, module, weather, date; `@page shade` A4 with 12 mm margins, scoped via `body:has(> .shade-print)` so quote printing is unchanged.
- CSV gains TOF/TSRF/shade-free, zone summary and the 12×24 hour table.
- Editor modals now sit above map overlays.

## F5 analysis-worker (2026-12-07)
- Annual analysis runs in `src/lib/solar/shading.worker.ts` via `createAnalysisClient()`; falls back to the main thread if workers are unavailable or crash.
- `runAnalysisJob` (pure, never throws) shared by worker and fallback; CSV export awaits the same path.

## fix coordinate-entry (2026-12-07)
- `parseCoordinates` reads decimal, N/S/E/W, DMS and Google/Apple/OSM links locally (exact, offline, worldwide); rejects out-of-range, `0, 0`, bad minutes/seconds.
- Swapped latitude/longitude → inline "Use this" fix (shared `SwapHint`), in the new-design and new-lead forms.
- Pins shown to 6 decimals.

## fix coordinate-entry follow-up (2026-12-08)
- Parser also reads labelled values, Android `geo:` links, Google directions/place paths, GPS-style DMS (spaces or d/m/s), trailing punctuation, `/` and `|` separators.
- DMS results rounded to 8 decimals so saved == parsed; `/api/designs` rejects `0, 0`.
