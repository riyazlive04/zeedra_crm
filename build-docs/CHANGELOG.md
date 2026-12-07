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
