# F2: Clear shading modes and legends

## Purpose
Today: three icon-only buttons; Live sun and Heatmap can both be on (heatmap silently wins the module colours); live-sun colours have no legend; at night the panel reports every module shaded and 100% loss.

## Architecture
- `editor.tsx`: replace `sunOpen` + `heatmap` booleans with one `shadeMode: "off" | "live" | "annual"`. Top bar becomes a labeled segmented control **Off · Live sun · Annual**, plus labeled **Results** and **Report** buttons.
- Live legend (in the sun panel): No shade / 1 of 3 cell groups / 2 of 3 / Fully shaded, using the existing colours. Add a "sun behind module" case explained as fully shaded.
- Night state: when sun elevation ≤ 0.5°, show "Sun is below the horizon" and hide the loss line. Loss line becomes "Instant output loss X% (Y of N modules shaded)".
- Module tooltips (`map2d.tsx`, new optional prop `panelTips: (string|null)[]`): Annual mode shows `R:C · access % · kWh/yr`; Live mode shows `% area shaded`.
- Annual mode while recalculating: legend shows "Recalculating…"; keep the previous colours dimmed rather than blanking.

## Impact map
- `editor.tsx`: all uses of `sunOpen`/`heatmap` (instant memo, shadows memo, panelColors, View3D `showSunPath`, results button, legend). `View3D` gets `showSunPath={shadeMode === "live"}`.
- `map2d.tsx`: panel polygon rendering gets optional `<Tooltip>`; no behaviour change when prop absent.
- `docs/user-guides/roof-design.md` "Check shading" section: update wording/screens.

## Edge cases
- No panels: modes still selectable; legend shows "Add a roof zone to see shading".
- Switching to 3D keeps mode. Analysis failure: legend shows error text, mode stays.
- Accessibility: segmented control is a `role="radiogroup"` with `aria-checked`; legend colours carry text labels (not colour-only).

## Acceptance criteria
- AC1: Only one mode active at a time; selecting Live turns Annual off and vice-versa.
- AC2: Live mode shows a 4-item legend with text labels.
- AC3: At a night time (e.g. 19:00) the panel says the sun is below the horizon, no "100% loss".
- AC4: Hovering a module in Annual mode shows its access % and kWh/yr.
- Logic covered by a unit test of the extracted `liveSummary(instant)` helper (night, partial, none).
