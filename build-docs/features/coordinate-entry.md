# Fix: coordinate entry

## Purpose
Typed coordinates are only recognised as plain `lat, lng` decimals. Other common formats go to OpenStreetMap address search (India-only, needs internet, returns a road name). Swapped values land in the Arctic without a warning; impossible values (`200, 300`) reach the map and only fail on create; `0, 0` is accepted; Google Maps links aren't read.

## Architecture
- `src/lib/coords.ts`: pure `parseCoordinates(text)` → `null` (not coordinates: use address search) | `{ ok: true, lat, lng, swapHint? }` | `{ ok: false, error, swapHint? }`.
  - Formats: decimal (`13.0827, 80.2707`, space or `;` separated, `+` signs, brackets), hemisphere letters before/after (`13.08° N, 80.27° E`, `N13.08 E80.27`, either order), DMS (`13°04'57.7"N 80°16'14.5"E`, typographic primes), decimal comma with `;` separator, links (Google `!3d!4d`, `q=`/`query=`/`ll=`, `@lat,lng`; OSM `#map=z/lat/lng`, `mlat/mlon`). Short links (`maps.app.goo.gl`) → error explaining how to copy coordinates.
  - Validation: lat −90…90, lng −180…180, minutes/seconds < 60, not `0, 0`, not both a minus sign and S/W.
  - `swapHint`: latitude > 90 that would be valid swapped (error), or a valid point outside India whose swap is inside India (warning). Not offered when N/S/E/W letters or a link fixed the order.
- `new-design-form.tsx` search and `new-lead-form.tsx` address lookup call the parser first; a swap hint shows an inline "Use … instead" button.

## Impact map
- New design form: search box behaviour, pin label/precision (shown to 6 decimals).
- New lead form: "Find address on map" with coordinates in the Address field.
- Address search (`/api/geocode`) unchanged; still used when the parser returns `null`.
- Server validation (`/api/designs`, lead validators) unchanged: stays the backstop.

## Edge cases
- Addresses with numbers (`12, 4th Cross`, `45 W 34`) must stay addresses: plain form needs a decimal point; letters must be on both values or neither.
- Exact values kept (no rounding); DMS converted exactly.

## Acceptance criteria
- AC1: all listed formats give the same point as `13.0827, 80.2707` (DMS within 1e-5°).
- AC2: `80.2707, 13.0827` → ok with swapHint `13.0827, 80.2707`.
- AC3: `200, 300`, `91, 80`, `0, 0`, `13°75'N 80°E`, `-13 S, 80 E` → error; `95.5, 13.1` → error with swapHint.
- AC4: addresses (`12, 4th Cross Street`, `No 5, Anna Nagar`, `45 W 34`, `12, 45`) → `null`.
- AC5: Google Maps place/search/@ links and OSM links parse; a short link returns a helpful error.
- AC6 (browser): typing coordinates pins exactly with no network request; swapped input shows the hint and one click fixes it.
