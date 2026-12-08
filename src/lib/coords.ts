import type { LatLng } from "./geo";

export type CoordResult =
  | { ok: true; lat: number; lng: number; /** The swapped reading, when it looks like what was meant. */ swapHint?: LatLng }
  | { ok: false; error: string; swapHint?: LatLng };

// India's bounding box: the app's market (address search is India-only too).
const inIndia = (lat: number, lng: number) => lat >= 6 && lat <= 37.6 && lng >= 68 && lng <= 97.5;

const NUM = String.raw`\d+(?:\.\d+)?`;
const SNUM = String.raw`[+-]?\d+(?:\.\d+)?`;
// One coordinate: optional hemisphere letter, degrees, optional minutes' and seconds", optional trailing letter.
const PART = String.raw`([NSEW])?\s*(${SNUM})\s*°?\s*(?:(${NUM})\s*'\s*(?:(${NUM})\s*"\s*)?)?([NSEW])?`;
const SEP = String.raw`\s*[,;/|]?\s*`;
const PAIR = new RegExp(String.raw`^${PART}${SEP}${PART}$`);
// Letters-first form ("N13.08 E80.27"), tried first so the first value can't take the second value's letter.
const PART_PRE = String.raw`([NSEW])\s*(${SNUM})\s*°?\s*(?:(${NUM})\s*'\s*(?:(${NUM})\s*"\s*)?)?()`;
const PAIR_PRE = new RegExp(String.raw`^${PART_PRE}${SEP}${PART_PRE}$`);
// "Lat: 13.08, Long: 80.27" in either order.
const LAT_LABEL = new RegExp(String.raw`\bLAT(?:ITUDE)?\b\s*[:=]?\s*(${SNUM})`);
const LNG_LABEL = new RegExp(String.raw`\b(?:LONG(?:ITUDE)?|LNG|LON)\b\s*[:=]?\s*(${SNUM})`);
const LABELS = /\b(?:LATITUDE|LONGITUDE|LAT|LONG|LNG|LON)\b\s*[:=]?/g;

const LINKS: RegExp[] = [
  new RegExp(String.raw`!3d(${SNUM})!4d(${SNUM})`), // Google place pin (more exact than the @ viewport)
  new RegExp(String.raw`[?&](?:q|query|ll|destination|daddr|center)=(${SNUM})(?:,|%2C)\s*(${SNUM})`, "i"),
  new RegExp(String.raw`[?&]mlat=(${SNUM})&mlon=(${SNUM})`, "i"), // OpenStreetMap marker
  new RegExp(String.raw`#map=\d+(?:\.\d+)?/(${SNUM})/(${SNUM})`), // OpenStreetMap view
  new RegExp(String.raw`@(${SNUM}),(${SNUM})`), // Google viewport centre
  new RegExp(String.raw`/(${SNUM}),\s*(${SNUM})(?=[/?&,]|$)`), // Google directions or place path: /dir//13.08,80.27
];

/**
 * Reads typed or pasted coordinates: decimal, N/S/E/W, degrees-minutes-seconds, and map links.
 * Returns null when the text isn't coordinates (treat it as an address).
 */
export function parseCoordinates(input: string): CoordResult | null {
  const raw = input.trim();
  if (!raw) return null;

  const geo = raw.match(new RegExp(String.raw`^geo:(${SNUM}),(${SNUM})`, "i")); // Android "share location"
  if (geo) return check(Number(geo[1]), Number(geo[2]), false);

  if (/^(https?:\/\/|www\.|maps\.|goo\.gl)/i.test(raw)) {
    for (const re of LINKS) {
      const m = raw.match(re);
      if (m) return check(Number(m[1]), Number(m[2]), false);
    }
    return {
      ok: false,
      error: /goo\.gl|maps\.app/i.test(raw)
        ? "Short map links can't be read. Open the link, then copy the coordinates (right-click the pin in Google Maps) and paste them here."
        : "This link doesn't contain coordinates. Right-click the place in Google Maps, copy the numbers shown first in the menu, and paste them here.",
    };
  }

  let s = raw
    // GPS-style unit letters: 13d 04m 57.7s. Lower-case s only, so "13.08 S" stays South.
    .replace(/(\d)\s*[dD](?=\s*\d)/g, "$1°")
    .replace(/(\d)\s*[mM](?=\s*\d|\s*[,;NSEWnsew]|\s*$)/g, "$1'")
    .replace(/'\s*(\d+(?:\.\d+)?)\s*(?:s|S(?=\s*[NSEWnsew]))/g, `'$1"`)
    .toUpperCase()
    .replace(/ /g, " ")
    .replace(/[′’‘`´]/g, "'")
    .replace(/[″“”]|''/g, '"')
    .replace(/º/g, "°")
    .replace(/^[([{]\s*|\s*[)\]}]$/g, "")
    .replace(/[,.;]+$/, "")
    // Space-separated DMS next to a hemisphere letter: "13 04 57.7 N", "N 13 04.962".
    .replace(/(?<![\d.°'"])(\d{1,3})\s+(\d{1,2}(?:\.\d+)?)(?:\s+(\d{1,2}(?:\.\d+)?))?(?=\s*[NSEW])/g, dmsMarks)
    .replace(/(?<=[NSEW]\s*)(\d{1,3})\s+(\d{1,2}(?:\.\d+)?)(?:\s+(\d{1,2}(?:\.\d+)?))?(?![\d.])/g, dmsMarks);
  const lat = s.match(LAT_LABEL), lng = s.match(LNG_LABEL);
  if (lat && lng && !/[°'"]/.test(s)) return check(Number(lat[1]), Number(lng[1]), false);
  if (lat || lng) s = s.replace(LABELS, " ").trim();
  if (s.includes(";")) s = s.replace(/,/g, "."); // "13,08; 80,27": decimal commas
  const m = s.match(PAIR_PRE) ?? s.match(PAIR);
  if (!m) return null;

  const parts = [m.slice(1, 6), m.slice(6, 11)].map(([pre, deg, min, sec, post]) => ({ letter: pre || post, both: !!pre && !!post, deg, min, sec }));
  if (parts.some((p) => p.both)) return null;
  const lettered = parts.filter((p) => p.letter).length;
  if (lettered === 1) return null; // "45 W 34" reads like an address
  const dms = parts.some((p) => p.min != null);
  if (!lettered && !dms && !parts.some((p) => p.deg.includes("."))) return null; // "12, 45": too likely an address

  const values: number[] = [];
  for (const p of parts) {
    const min = Number(p.min ?? 0), sec = Number(p.sec ?? 0);
    if (min >= 60 || sec >= 60) return { ok: false, error: "Minutes and seconds must be less than 60." };
    if (p.min != null && p.deg.includes(".")) return { ok: false, error: "When you give minutes, the degrees must be a whole number." };
    const neg = p.deg.startsWith("-");
    if (neg && (p.letter === "S" || p.letter === "W")) return { ok: false, error: "Use either a minus sign or S/W, not both." };
    // Minutes/seconds give repeating decimals: keep 8 places (~1 mm) so the saved value equals the parsed one.
    const v = p.min != null ? Math.round((Math.abs(Number(p.deg)) + min / 60 + sec / 3600) * 1e8) / 1e8 : Math.abs(Number(p.deg));
    values.push(neg || p.letter === "S" || p.letter === "W" ? -v : v);
  }

  if (!lettered) return check(values[0], values[1], true);
  const isLat = parts.map((p) => p.letter === "N" || p.letter === "S");
  if (isLat[0] === isLat[1]) return { ok: false, error: "One value must be N/S (latitude) and the other E/W (longitude)." };
  return isLat[0] ? check(values[0], values[1], false) : check(values[1], values[0], false);
}

function dmsMarks(_: string, d: string, m: string, sec?: string) {
  return `${d}°${m}'${sec ? `${sec}"` : ""}`;
}

/** Range checks; `orderUnknown` = plain numbers, where latitude and longitude may have been swapped. */
function check(lat: number, lng: number, orderUnknown: boolean): CoordResult {
  if (Math.abs(lat) > 90 || Math.abs(lng) > 180) {
    const canSwap = orderUnknown && Math.abs(lng) <= 90 && Math.abs(lat) <= 180;
    return canSwap
      ? { ok: false, error: `Latitude can't be more than 90°. Did you put longitude first?`, swapHint: { lat: lng, lng: lat } }
      : { ok: false, error: "Those numbers are out of range. Latitude goes from -90 to 90 and longitude from -180 to 180." };
  }
  if (lat === 0 && lng === 0) return { ok: false, error: "0, 0 is in the ocean. Enter the site's real coordinates." };
  if (orderUnknown && !inIndia(lat, lng) && inIndia(lng, lat)) return { ok: true, lat, lng, swapHint: { lat: lng, lng: lat } };
  return { ok: true, lat, lng };
}
