# PLAN: Professional shading design

Status: **done** (2026-12-07): F1–F5 built, tested and committed

## Goal and scope
Make the roof-design shading tools clear to a sales engineer and credible to a customer and financier: readable live shadows, correct shadow outlines, industry-standard metrics (TSRF/TOF), and a printable shade report. Users: installer sales/design staff, plus customers who see the shared report.

**In scope:** `src/lib/solar/shading.ts`, `src/components/design/{editor,map2d,sun-controls}.tsx`, new worker file, tests, user guide update.

**Out of scope:**
- Changing the irradiance/bypass-diode physics model (already tested; only adding outputs).
- String-level mismatch simulation (string inverter dragged by one shaded module).
- DB schema changes (TSRF is not persisted; designs list keeps `shadingLossPct`/`annualKwh`).
- Map/satellite snapshot inside the printed report (tile CORS); clipping shadows to roof outlines.
- 3D view changes (Three.js shadows already follow the sun).

## Project memory
No prior `build-docs/`; created now. Respected constraints from code: IST handled in `tzOffsetFor`; auto row gap targets 9am–3pm shade-free, so the new shade-free check uses the same window; existing 14 shading tests must keep passing.

## Features (priority order)
| # | Feature | Why | Doc |
|---|---------|-----|-----|
| F1 | Correct shadow outlines | Concave blockers over-shade; overlapping shadows stack darker | [shadow-outlines](features/shadow-outlines.md) |
| F2 | Clear shading modes and legends | Live colours unexplained; night shows 100% loss; icon-only, overlapping modes | [shading-modes](features/shading-modes.md) |
| F3 | Professional shade metrics (engine) | TSRF/TOF, per-zone, month×hour table, horizon profile, 9–3 shade-free | [shade-metrics](features/shade-metrics.md) |
| F4 | Results view and printable report | Show F3 clearly; Print/Save-as-PDF report | [shade-report](features/shade-report.md) |
| F5 | Background simulation (Web Worker) | UI freezes on large roofs | [analysis-worker](features/analysis-worker.md) |

## Build order
F1 → F2 → F3 → F4 (needs F3) → F5 (wraps F3's `annualAnalysis`; done last so the worker carries the final result shape).
Each: design doc → implement → tests → regression (`tests/shading.test.ts` + `engine.test.ts`) → docs → commit + push.
