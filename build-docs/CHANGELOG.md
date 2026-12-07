# Changelog

_(one entry per feature commit)_

## F1 shadow-outlines (2026-12-07)
- `shadowPolygons` returns exact swept pieces per prism (base, top, side quads) instead of a convex hull: L/U-shaped blockers no longer shade their own notch.
- Map draws shadows in a `shadows` pane (opaque pieces, pane opacity 0.38): overlaps no longer darken.
