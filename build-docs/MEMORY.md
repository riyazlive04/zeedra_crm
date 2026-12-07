# Project memory

## Decisions
- 2026-12-07: `build-docs/` created for the build workflow; existing `docs/` (architecture, user guides) stays and is not duplicated.
- 2026-12-07: Shading work keeps the existing physics (NOAA sun, ray-traced beam shading, 3 bypass-diode substrings, sky-view diffuse, NASA POWER GHI). Only outputs, drawing and UX change.
- No DB schema changes for shading metrics; only `shadingLossPct` and `annualKwh` are persisted on Design. (Plan approved as-is 2026-12-07: TSRF not persisted, report via browser print without map image.)

## Constraints and conventions
- Typed coordinates go through `src/lib/coords.ts` only. Plain numbers need a decimal point (else they're an address, e.g. "12, 45"); letters must be on both values or neither. Swap hints only for plain numbers (letters/links fix the order) and use India's bounding box.
- TOF reference plane = tilt |latitude|, facing the equator (not a searched optimum); TSRF = TOF × solar access. Shade-free 9–3 is checked on the 12 simulated mid-month days. Horizon profile = worst module per 15° azimuth bin.
- India time: `tzOffsetFor` returns +5.5 for lng 68–98; all clock-hour features use `siteDate`/`tzOffsetFor`.
- "Shade-free window" = 09:00–15:00 local, matching the auto row-gap rule.
- Tests: vitest, `tests/*.test.ts`. Shading tests in `tests/shading.test.ts`.
- Never commit `env 9`, `env 2.example` or any `.env*` file (untracked in repo root, may hold secrets).

- Charts follow the dataviz rule "one axis": monthly loss % lives in the hour table, not a second y-axis.

- Never run `next build` while `next dev` is running (shared `.next`).

## Open questions
- Should TSRF be persisted on Design for the designs list / proposals? (Needs a migration; deferred.)

## Known issues
- 2026-12-07: `git push` to riyazlive04/zeedra_crm fails with 403 for user Jesheeba; feature commits stay local until access is granted.
- Shadows on the 2D map are projected onto every zone-height plane and are not clipped to roof outlines.
