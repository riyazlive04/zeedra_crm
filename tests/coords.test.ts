import { describe, expect, it } from "vitest";
import { parseCoordinates, type CoordResult } from "@/lib/coords";

const CHENNAI = { lat: 13.0827, lng: 80.2707 };
const ok = (r: CoordResult | null) => {
  expect(r).not.toBeNull();
  expect(r!.ok).toBe(true);
  return r as Extract<CoordResult, { ok: true }>;
};
const err = (r: CoordResult | null) => {
  expect(r).not.toBeNull();
  expect(r!.ok).toBe(false);
  return r as Extract<CoordResult, { ok: false }>;
};

describe("coordinate entry", () => {
  it("AC1: decimal formats give the exact point, unrounded", () => {
    for (const q of [
      "13.0827, 80.2707", "13.0827,80.2707", "  13.0827 ,  80.2707 ", "13.0827 80.2707", "+13.0827, +80.2707",
      "(13.0827, 80.2707)", "[13.0827, 80.2707]", "13,0827; 80,2707", "13.0827; 80.2707",
      "13.0827° N, 80.2707° E", "13.0827N 80.2707E", "N13.0827 E80.2707", "n 13.0827, e 80.2707", "80.2707 E, 13.0827 N", "13.0827 º N, 80.2707 º E",
    ]) {
      const r = ok(parseCoordinates(q));
      expect([q, r.lat, r.lng]).toEqual([q, CHENNAI.lat, CHENNAI.lng]);
      expect(r.swapHint).toBeUndefined();
    }
    const precise = ok(parseCoordinates("13.082712345678, 80.270712345678"));
    expect(precise.lat).toBe(13.082712345678);
    expect(precise.lng).toBe(80.270712345678);
  });

  it("AC1: degrees-minutes-seconds, with plain or typographic marks", () => {
    for (const q of [`13°04'57.7"N 80°16'14.5"E`, `13° 4' 57.7" N, 80° 16' 14.5" E`, "13°04′57.7″N 80°16′14.5″E", "13°04’57.7’’N 80°16’14.5’’E", `N 13°04'57.7" E 80°16'14.5"`]) {
      const r = ok(parseCoordinates(q));
      expect(r.lat).toBeCloseTo(13 + 4 / 60 + 57.7 / 3600, 7);
      expect(r.lng).toBeCloseTo(80 + 16 / 60 + 14.5 / 3600, 7);
      expect(Math.abs(r.lat - CHENNAI.lat)).toBeLessThan(1e-5);
    }
    const dm = ok(parseCoordinates(`13°04.962'N 80°16.242'E`));
    expect(dm.lat).toBeCloseTo(13 + 4.962 / 60, 7);
  });

  it("AC1: southern and western hemispheres by sign or letter", () => {
    for (const q of ["-33.8688, 151.2093", "33.8688 S, 151.2093 E", `33°52'7.7"S 151°12'33.5"E`]) {
      const r = ok(parseCoordinates(q));
      expect(r.lat).toBeCloseTo(-33.8688, 4);
      expect(r.lng).toBeCloseTo(151.2093, 4);
    }
    expect(ok(parseCoordinates("40.7128 N, 74.0060 W")).lng).toBe(-74.006);
  });

  it("AC2: swapped Indian coordinates are flagged with a one-click fix", () => {
    const r = ok(parseCoordinates("80.2707, 13.0827"));
    expect([r.lat, r.lng]).toEqual([80.2707, 13.0827]);
    expect(r.swapHint).toEqual(CHENNAI);
    // Letters fix the order: no hint.
    expect(ok(parseCoordinates("80.2707 E, 13.0827 N")).swapHint).toBeUndefined();
    // Genuinely foreign points that don't land in India when swapped: no hint.
    expect(ok(parseCoordinates("51.5074, -0.1278")).swapHint).toBeUndefined();
  });

  it("AC3: impossible values are rejected with a reason", () => {
    expect(err(parseCoordinates("200.5, 300.1")).error).toMatch(/out of range/); // ("200, 300" without decimals reads as an address, like "12, 45")
    expect(err(parseCoordinates("91.5, 80.2")).swapHint).toEqual({ lat: 80.2, lng: 91.5 }); // only the swapped reading is possible
    expect(err(parseCoordinates("95.5, 200.1")).swapHint).toBeUndefined(); // swapped would also be invalid
    expect(err(parseCoordinates("0, 0.0")).error).toMatch(/ocean/);
    expect(err(parseCoordinates(`13°75'N 80°E`)).error).toMatch(/less than 60/);
    expect(err(parseCoordinates(`13°04'75"N 80°16'14"E`)).error).toMatch(/less than 60/);
    expect(err(parseCoordinates("-13.08 S, 80.27 E")).error).toMatch(/minus sign or S\/W/);
    expect(err(parseCoordinates("13.08 N, 80.27 S")).error).toMatch(/N\/S/);
    expect(err(parseCoordinates(`13.5°30'N 80°E`)).error).toMatch(/whole number/);
    const swapped = err(parseCoordinates("95.5, 13.1"));
    expect(swapped.error).toMatch(/longitude first/);
    expect(swapped.swapHint).toEqual({ lat: 13.1, lng: 95.5 });
  });

  it("AC4: addresses with numbers stay addresses", () => {
    for (const q of ["12, 4th Cross Street", "No 5, Anna Nagar", "45 W 34", "12, 45", "600040", "Plot 12, 3rd Main Road, Velachery", "", "   ", "Chennai"]) {
      expect([q, parseCoordinates(q)]).toEqual([q, null]);
    }
  });

  it("AC5: map links", () => {
    const place = ok(parseCoordinates("https://www.google.com/maps/place/Chennai+Central/@13.0830,80.2750,17z/data=!3m1!4b1!4m6!3m5!1s0x0:0x0!8m2!3d13.0827!4d80.2707!16s"));
    expect([place.lat, place.lng]).toEqual([CHENNAI.lat, CHENNAI.lng]); // pin, not the viewport centre
    for (const url of [
      "https://www.google.com/maps/@13.0827,80.2707,19z",
      "https://maps.google.com/?q=13.0827,80.2707",
      "https://www.google.com/maps/search/?api=1&query=13.0827%2C80.2707",
      "https://maps.apple.com/?ll=13.0827,80.2707",
      "https://www.openstreetmap.org/?mlat=13.0827&mlon=80.2707#map=18/13.0900/80.2800",
      "https://www.openstreetmap.org/#map=18/13.0827/80.2707",
    ]) {
      const r = ok(parseCoordinates(url));
      expect([url, r.lat, r.lng]).toEqual([url, CHENNAI.lat, CHENNAI.lng]);
    }
    expect(err(parseCoordinates("https://maps.app.goo.gl/AbCdEf123")).error).toMatch(/Short map links/);
    expect(err(parseCoordinates("https://www.google.com/maps/place/Chennai")).error).toMatch(/doesn't contain coordinates/);
    expect(err(parseCoordinates("https://www.google.com/maps/@95.5,13.1,10z")).swapHint).toBeUndefined(); // links fix the order
  });
});

describe("coordinate entry: real-world inputs", () => {
  const exact = (q: string) => {
    const r = parseCoordinates(q);
    expect([q, r && r.ok && r.lat, r && r.ok && r.lng]).toEqual([q, 13.0827, 80.2707]);
  };
  const dms = (q: string) => {
    const r = parseCoordinates(q);
    expect([q, r?.ok]).toEqual([q, true]);
    if (!r?.ok) return;
    expect(Math.abs(r.lat - 13.0827)).toBeLessThan(1e-4);
    expect(Math.abs(r.lng - 80.2707)).toBeLessThan(1e-4);
  };

  it("labelled values, in either order", () => {
    ["Lat: 13.0827, Long: 80.2707", "lat 13.0827 lng 80.2707", "Latitude: 13.0827 Longitude: 80.2707", "Longitude: 80.2707, Latitude: 13.0827", "LAT=13.0827 LON=80.2707"].forEach(exact);
    dms(`Lat: 13°04'57.7"N, Long: 80°16'14.5"E`);
    expect(parseCoordinates("Longitude: 80.2707, Latitude: 13.0827")).toEqual({ ok: true, lat: 13.0827, lng: 80.2707 }); // no swap hint: labels fix the order
  });

  it("Android geo: links and Google directions/place paths", () => {
    ["geo:13.0827,80.2707", "geo:13.0827,80.2707?z=19", "https://www.google.com/maps/dir//13.0827,80.2707", "https://www.google.com/maps/search/13.0827,+80.2707", "https://www.google.com/maps/place/13.0827,80.2707"].forEach(exact);
  });

  it("GPS-style DMS with spaces or unit letters", () => {
    ["13 04 57.7 N 80 16 14.5 E", "N 13 04 57.7 E 80 16 14.5", "13d 04m 57.7s N, 80d 16m 14.5s E", "13d04m57.7sN 80d16m14.5sE", "N13 04.962 E080 16.242", "13 04.962 N, 80 16.242 E"].forEach(dms);
    // An upper-case S after a number is still South.
    const south = parseCoordinates("33.8688 S, 151.2093 E");
    expect(south?.ok && south.lat).toBeCloseTo(-33.8688, 6);
  });

  it("trailing punctuation and slash/pipe separators", () => {
    ["13.0827, 80.2707,", "13.0827, 80.2707.", "13.0827 / 80.2707", "13.0827|80.2707", "13.0827,\n80.2707"].forEach(exact);
  });

  it("addresses with unit-like letters or label-like words stay addresses", () => {
    for (const q of ["12m Road, Anna Nagar", "Plot 4d, 2nd Street", "Long Street, Chennai", "Lattice Bridge Road 12"]) expect([q, parseCoordinates(q)]).toEqual([q, null]);
  });
});

describe("coordinate entry: saved precision", () => {
  it("DMS results are rounded to 8 decimals so they survive storage unchanged", () => {
    const r = parseCoordinates(`13°04'57.7"N 80°16'14.5"E`);
    expect(r?.ok && [r.lat, r.lng]).toEqual([13.08269444, 80.27069444]);
    // Plain decimals are never rounded.
    const d = parseCoordinates("13.082712345678, 80.270712345678");
    expect(d?.ok && [d.lat, d.lng]).toEqual([13.082712345678, 80.270712345678]);
  });
});
