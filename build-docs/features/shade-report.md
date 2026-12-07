# F4: Results view and printable shade report

## Purpose
Present F3 so a customer understands it at a glance, and give staff a printable report (Save as PDF from the browser) instead of CSV only.

## Architecture
- `ResultsView` (editor.tsx) redesigned:
  - KPI tiles: Shading loss · TSRF · Annual energy · Specific yield · Shade-free 9am–3pm.
  - Per-zone table (modules, access, TOF, TSRF, kWh).
  - Monthly chart with axes using existing `recharts` (bars = kWh, line = loss %).
  - Month×hour shade table: coloured cells, `–` when sun down; text values for accessibility.
  - Sun-path diagram with obstruction horizon shaded (extend `SunPathDiagram` with optional `horizon` prop).
  - Most-shaded modules table (adds TSRF).
- **Print / Save PDF** button: report header (company, design name, customer, location, module, date, weather source) + results; `@media print` CSS shows only `.print-area`. Native `window.print()`, no PDF library.
- CSV export gains TOF/TSRF columns, zone summary, month×hour table.

## Impact map
- `editor.tsx` ResultsView, downloadReport, modal; `sun-controls.tsx` SunPathDiagram (prop optional so the live panel is unchanged); `src/app/globals.css` (print rules). Org name: check what the editor already receives; if absent, omit.

## Edge cases
- Results stale/analysing → existing spinner. No shaded modules → "No significant shading" instead of empty table. Very long design names wrap. Print in dark-mode browsers → force white background.

## Acceptance criteria
- AC1: Results modal shows the 5 KPIs, zone table, monthly chart, hour table, sun-path with horizon.
- AC2: Print preview contains only the report (no map/toolbar), fits A4 portrait.
- AC3: CSV contains TOF/TSRF columns and the 12×24 table.
- AC4: `horizonPath()` helper (pure) returns a closed path; covered by unit test.
