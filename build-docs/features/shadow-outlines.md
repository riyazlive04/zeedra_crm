# F1: Correct shadow outlines

## Purpose
`shadowPolygons` draws each prism blocker's shadow as the convex hull of its base + projected top. For an L-shaped or U-shaped building that fills the notch, so the 2D map shows shade where there is none. Each shadow is a separate 0.38-opacity polygon, so overlaps look like "double shade".

## Architecture
- `shadowPolygons` (shading.ts): for a prism, return the exact swept shape as pieces: base polygon, projected top polygon, and one quad per edge `[a_base, b_base, b_top, a_top]`. Their union is the exact shadow of an extruded polygon. Panels (convex rectangles) keep the hull.
- `map2d.tsx`: render shadow pieces in a dedicated Leaflet pane with CSS `opacity: 0.38` and polygons at `fillOpacity: 1`, so the union draws at one uniform darkness however many pieces overlap.
- Analysis is unaffected (it ray-traces; only drawing used the hull).

## Impact map
- `shadowPolygons`: only caller is `editor.tsx` (live shadows). Return type unchanged (`Vec2[][]`), more entries.
- `map2d.tsx` shadow layer: new pane; must stay non-interactive (clicks pass through to modules).
- Perf: n edges → n+2 polygons per blocker; fine for rooftop counts.

## Edge cases
- Sun ≤ 1° → `[]` (unchanged). Blocker base above plane → base projected at its own base height. Degenerate edges (zero length) → skip quad. Blockers lower than plane → skipped.

## Acceptance criteria
- AC1: L-shaped blocker, high sun: a point inside the notch is **not** inside any returned piece; a point just behind the tall arm on the shadow side **is**.
- AC2: Convex rectangle blocker: union of pieces covers the same points as the old hull (sampled grid check).
- AC3: Shadow pane renders overlapping shadows at uniform opacity (manual check in browser).
