# Testing

## Strategy
- Engine logic: vitest unit tests named `F<n> AC<m>: ...` to map to feature acceptance criteria.
- UI-only criteria (legend, print preview, worker responsiveness): manual check in the running app, recorded here.
- Regression set for shading features: `tests/shading.test.ts`, `tests/engine.test.ts`.

## Baseline (2026-12-07)
- `tests/shading.test.ts`: 14/14 pass.

## Results per feature
### F1 Correct shadow outlines (2026-12-07)
- New: `F1 AC1` (L-shaped notch lit, behind arm shaded), `F1 AC2` (rectangle == swept hull on a 0.37 m grid), `F1` sun at horizon → none.
- Regression: shading 17/17, engine 13/13. `tsc --noEmit` clean.
- AC3 (manual): shadows pane present, opacity 0.38, z-index 399, below zones/panels. No failures found.
