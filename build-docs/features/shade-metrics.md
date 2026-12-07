# F3: Professional shade metrics (engine)

## Purpose
Shade reports used by financiers, utilities and incentive programmes quote **Solar Access**, **TOF** (Tilt & Orientation Factor) and **TSRF** (Total Solar Resource Fraction = TOF × Solar Access), per module and per roof face, plus when shade happens. The engine already computes the inputs; it doesn't output these.

## Architecture
All additions inside the existing `annualAnalysis` loop (no extra ray casts except none; horizon reuses the sky-view scan):
- **TOF**: also accumulate unshaded plane irradiance on a reference plane (tilt = |lat|, equator-facing) once per timestep. `tof = unshadedModule / reference`.
- **TSRF** per module = `tof × solarAccess`.
- **Per zone** `zones: { zoneId, panelCount, solarAccess, tof, tsrf, annualKwh }` (energy-weighted).
- **Month×hour loss table** `hourlyLossPct: number[12][24]` keyed by local clock hour (via `tzOffsetFor`); `null` where the sun is down.
- **Horizon profile** `horizon: number[24]` (every 15° azimuth): `skyViewFactor` returns its per-azimuth horizon; take element-wise max over modules.
- **Shade-free window**: `shadeFree9to3Pct` = % of modules with zero beam shading between 09:00 and 15:00 local on every simulated day; per-module `shadeFree9to3: boolean`.
- `PanelResult` gains `tof`, `tsrf`, `shadeFree9to3`. `AnalysisResult` gains `tof`, `tsrf`, `zones`, `hourlyLossPct`, `horizon`, `shadeFree9to3Pct`. Existing fields unchanged.

## Impact map
- `shading.ts`: `annualAnalysis`, `skyViewFactor` (return shape), types. Callers: `editor.tsx` (results, CSV, save), `/d/[token]` preview (reads saved numbers only, unaffected), tests.
- Runtime: +1 reference-plane computation per timestep (negligible).

## Edge cases
- No active modules → zeros/empty arrays, no NaN. Reference irradiance 0 (polar night) → tof 1. Equator (lat 0) → reference tilt 0. Southern hemisphere → reference faces north. Hours with sun below 2° → `null` in table. Module facing away from sun → counted unshaded-beam 0 (no false shading).

## Acceptance criteria
- AC1: Open roof at Chennai, module at tilt≈lat facing south: TOF within 0.97–1.01, TSRF ≈ solar access.
- AC2: Same module facing north at tilt 30°: TOF < 0.85.
- AC3: TSRF = TOF × access for every module (1e-9).
- AC4: Tower south-east of array: horizon profile max lies in the SE quadrant (90–180°); hourly loss larger in morning hours than afternoon.
- AC5: Open roof with auto gap: `shadeFree9to3Pct` = 100; tower case < 100.
- AC6: Zone energies sum to `annualKwh` (±0.1%); empty design returns no NaN.
