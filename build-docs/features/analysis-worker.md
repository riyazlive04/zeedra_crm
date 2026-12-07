# F5: Background simulation (Web Worker)

## Purpose
`annualAnalysis` takes ~0.4–0.7 s for small test roofs and grows with modules × obstructions; on commercial roofs it freezes the editor (scrolling, typing).

## Architecture
- `src/lib/solar/shading.worker.ts`: `onmessage({ id, design, opts })` → `annualAnalysis(design, buildScene(design), opts)` → `postMessage({ id, result } | { id, error })`.
- Pure handler `runAnalysisJob(msg)` exported from shading.ts-adjacent module so it's unit-testable without a Worker.
- `editor.tsx` `runAnalysis`: one lazily created worker (`new Worker(new URL(..., import.meta.url))`); each request carries `geomKey` as id; responses whose id ≠ current key are ignored (geometry changed mid-run). Fallback to main-thread call if `Worker` is undefined or construction throws. Error → toast + stop spinner. Terminate worker on unmount.
- `downloadReport` awaits the same path instead of calling `annualAnalysis` synchronously.

## Impact map
- `editor.tsx` runAnalysis/downloadReport/heatmap effect; Next 15 bundling of the worker (verify with `next build`). Design data is plain JSON → structured-clone safe.

## Edge cases
- Rapid edits: stale responses discarded. Worker crash (`onerror`) → fall back to main thread once and toast. Unmount mid-run → terminate. SSR: worker only created in browser.

## Acceptance criteria
- AC1: `runAnalysisJob` returns the same result as calling `annualAnalysis` directly.
- AC2: `runAnalysisJob` with malformed design returns `{ error }`, never throws.
- AC3: `next build` succeeds with the worker bundled.
- AC4: In the browser, the map stays pannable while "Recalculating…" shows (manual check).
