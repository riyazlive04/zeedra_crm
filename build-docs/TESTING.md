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

### F2 Clear shading modes and legends (2026-12-07)
- New: `F2 AC3` night summary, open roof at noon, summary averaging/removed modules, `F2 AC2` legend colour per cell-group count.
- Regression: shading 21/21, engine 13/13. `tsc --noEmit` clean.
- Manual (temporary "Shading QA" design, L-shaped block east of a 72-module roof): AC1 one mode at a time; AC2 legend shows; AC3 19:00 → "sun is below the horizon"; AC4 hover → "6:7 · 98.6% solar access · 822 kWh/yr". Even shadow opacity also confirmed for F1 AC3.
