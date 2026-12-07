# Architecture (build-docs)

App-wide architecture: see [`docs/ARCHITECTURE.md`](../docs/ARCHITECTURE.md). This file covers the shading subsystem.

## Shading subsystem
- `src/lib/solar/shading.ts`: pure TS, no DOM. Projection (lat/lng → local metres), layout (`buildScene`), sun position, ray casting, `instantShading`, `shadowPolygons`, `annualAnalysis`.
- `src/components/design/editor.tsx`: state, modes, results modal, CSV/print report.
- `src/components/design/map2d.tsx`: Leaflet 2D map (zones, blockers, modules, shadows).
- `src/components/design/view3d.tsx`: Three.js 3D view with real-time shadow maps.
- `src/components/design/sun-controls.tsx`: date/time sliders, sun-path diagram.
- `src/lib/solar/analysis-client.ts`, `analysis-job.ts`, `shading.worker.ts`: off-main-thread annual analysis with main-thread fallback.
- `/api/designs/climate`: NASA POWER monthly GHI per site.

## Data flow
DesignData (JSON, saved on Design row) → `buildScene` → Scene (panels + obstructions)
→ live: `instantShading` + `shadowPolygons` → map colours/shadows
→ annual: `createAnalysisClient().analyse` → `shading.worker.ts` → `runAnalysisJob` → `annualAnalysis` → heatmap, results, report; loss % + kWh saved on Design.
