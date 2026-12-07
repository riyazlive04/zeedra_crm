import { describe, expect, it, vi } from "vitest";
import {
  annualAnalysis,
  autoRowGap,
  buildScene,
  convexHull,
  defaultZone,
  emptyDesign,
  HORIZON_STEP,
  instantShading,
  LIVE_SHADE_LEGEND,
  liveShadeColor,
  liveSummary,
  makeProjection,
  pointInPolygon,
  shadowPolygons,
  siteDate,
  sunPosition,
  type DesignData,
} from "@/lib/solar/shading";
import { horizonPath, lossBin } from "@/components/design/common";
import { runAnalysisJob } from "@/lib/solar/analysis-job";
import { createAnalysisClient } from "@/lib/solar/analysis-client";

const CHENNAI = { lat: 13.0827, lng: 80.2707 };

/** A square roof of `side` metres centred on the origin. */
function squareRoof(design: DesignData, side: number) {
  const proj = makeProjection(design.center);
  const h = side / 2;
  return [
    { x: -h, y: -h }, { x: h, y: -h }, { x: h, y: h }, { x: -h, y: h },
  ].map(proj.toLatLng);
}

describe("sun position (NOAA)", () => {
  it("matches reference values for Chennai", () => {
    // Equinox solar noon: elevation ≈ 90 − lat (+ tiny declination offset), sun due south.
    const noon = sunPosition(new Date(Date.UTC(2025, 2, 20, 6, 50)), CHENNAI.lat, CHENNAI.lng);
    expect(noon.elevation).toBeGreaterThan(76);
    expect(noon.elevation).toBeLessThan(78);
    // June solstice noon at 13°N: sun is NORTH of zenith (az ≈ 0/360).
    const june = sunPosition(new Date(Date.UTC(2025, 5, 21, 6, 40)), CHENNAI.lat, CHENNAI.lng);
    expect(june.azimuth < 30 || june.azimuth > 330).toBe(true);
    expect(june.elevation).toBeGreaterThan(78);
    // Morning sun is in the east.
    const morning = sunPosition(siteDate(2025, 11, 21, 8, CHENNAI.lng), CHENNAI.lat, CHENNAI.lng);
    expect(morning.azimuth).toBeGreaterThan(100);
    expect(morning.azimuth).toBeLessThan(140);
  });
});

describe("layout", () => {
  it("fills a 10 m square roof and respects setback", () => {
    const d = emptyDesign(CHENNAI);
    d.zones.push({ ...defaultZone("z1", "Roof", squareRoof(d, 10), CHENNAI.lat), parapetHeight: 0 });
    const scene = buildScene(d);
    const n = scene.panels.length;
    expect(n).toBeGreaterThan(10);
    expect(n).toBeLessThan(30);
    for (const p of scene.panels) for (const c of p.corners) expect(Math.max(Math.abs(c.x), Math.abs(c.y))).toBeLessThanOrEqual(5 - 0.6 + 1e-6);
  });

  it("auto row gap grows with tilt", () => {
    expect(autoRowGap(13, 25, 1.134, 180)).toBeGreaterThan(autoRowGap(13, 10, 1.134, 180));
  });

  it("skips modules under a blocker", () => {
    const d = emptyDesign(CHENNAI);
    d.zones.push({ ...defaultZone("z1", "Roof", squareRoof(d, 10), CHENNAI.lat), parapetHeight: 0 });
    const before = buildScene(d).panels.length;
    d.blockers.push({ id: "b", name: "Tank", kind: "circle", points: [], center: CHENNAI, radius: 1.5, height: 2, base: 6 });
    expect(buildScene(d).panels.length).toBeLessThan(before);
  });
});

describe("shading", () => {
  it("an open roof with auto row gap has little loss", () => {
    const d = emptyDesign(CHENNAI);
    d.zones.push({ ...defaultZone("z1", "Roof", squareRoof(d, 12), CHENNAI.lat), parapetHeight: 0 });
    const r = annualAnalysis(d);
    expect(r.shadingLossPct).toBeLessThan(4);
    // Clear-sky × 0.75 × PR 0.8 → a realistic Indian specific yield.
    expect(r.specificYield).toBeGreaterThan(1200);
    expect(r.specificYield).toBeLessThan(1900);
  });

  it("a tall tower south-east of the array causes real loss, worst on the nearest modules", () => {
    const d = emptyDesign(CHENNAI);
    d.zones.push({ ...defaultZone("z1", "Roof", squareRoof(d, 12), CHENNAI.lat), parapetHeight: 0 });
    const proj = makeProjection(d.center);
    const tower = [{ x: 7, y: -9 }, { x: 10, y: -9 }, { x: 10, y: -6 }, { x: 7, y: -6 }].map(proj.toLatLng);
    d.blockers.push({ id: "t", name: "Tower", kind: "rect", points: tower, height: 12, base: 6 });
    const r = annualAnalysis(d);
    expect(r.shadingLossPct).toBeGreaterThan(2);
    const worst = r.panels.reduce((a, b) => (a.solarAccess < b.solarAccess ? a : b));
    expect(worst.solarAccess).toBeLessThan(0.9);
    // Electrical (bypass-diode) loss is never smaller than area-only loss.
    expect(r.shadingLossPct).toBeGreaterThanOrEqual(r.geometricLossPct - 1e-9);
  });

  it("a tight row gap creates inter-row shading in winter mornings", () => {
    const d = emptyDesign(CHENNAI);
    d.zones.push({ ...defaultZone("z1", "Roof", squareRoof(d, 12), CHENNAI.lat), parapetHeight: 0, rowGap: 0.05, tilt: 25, orientation: "portrait" });
    const scene = buildScene(d);
    const res = instantShading(scene, siteDate(2025, 11, 21, 8.5, CHENNAI.lng), CHENNAI.lat, CHENNAI.lng);
    expect(res.panels.some((p) => p && p.shadedArea > 0)).toBe(true);
  });

  it("a parapet shades edge modules when the structure is low", () => {
    const d = emptyDesign(CHENNAI);
    const z = { ...defaultZone("z1", "Roof", squareRoof(d, 10), CHENNAI.lat), parapetHeight: 1.2, mountHeight: 0.1, setback: 0.3 };
    d.zones.push(z);
    const low = annualAnalysis(d).shadingLossPct;
    d.zones[0] = { ...z, mountHeight: 1.5 };
    const high = annualAnalysis(d).shadingLossPct;
    expect(low).toBeGreaterThan(high);
  });
});

describe("roof types", () => {
  it("tilted roof mounts modules flush at the roof slope", () => {
    const d = emptyDesign(CHENNAI);
    d.zones.push({ ...defaultZone("z1", "Roof", squareRoof(d, 10), CHENNAI.lat), type: "tilted", roofTilt: 22, roofAzimuth: 180, height: 4 });
    const scene = buildScene(d);
    expect(scene.panels.length).toBeGreaterThan(8);
    const p = scene.panels[0];
    expect(Math.round(Math.asin(p.N.z === 1 ? 0 : Math.hypot(p.N.x, p.N.y)) * 180 / Math.PI)).toBe(22);
    // Higher rows sit higher up the slope.
    const zs = scene.panels.map((q) => q.O.z);
    expect(Math.max(...zs) - Math.min(...zs)).toBeGreaterThan(1);
  });
});

describe("weather calibration", () => {
  it("anchors yield to measured GHI and lowers shading loss in cloudy months", () => {
    const d = emptyDesign(CHENNAI);
    d.zones.push({ ...defaultZone("z1", "Roof", squareRoof(d, 12), CHENNAI.lat), parapetHeight: 0 });
    const proj = makeProjection(d.center);
    d.blockers.push({ id: "t", name: "Tower", kind: "rect", points: [{ x: 7, y: -9 }, { x: 10, y: -9 }, { x: 10, y: -6 }, { x: 7, y: -6 }].map(proj.toLatLng), height: 12, base: 6 });
    // Chennai NASA POWER climatology, kWh/m²/day (approx.)
    const ghi = [4.9, 5.8, 6.4, 6.6, 6.3, 5.6, 5.1, 5.2, 5.3, 4.6, 4.1, 4.3];
    const r = annualAnalysis(d, undefined, { monthlyGhi: ghi });
    // Annual GHI ≈ 1,960 kWh/m²; low tilt adds little → specific yield ≈ GHI × PR 0.8 ≈ 1,450–1,650.
    expect(r.specificYield).toBeGreaterThan(1400);
    expect(r.specificYield).toBeLessThan(1700);
    const clear = annualAnalysis(d, undefined, { monthlyClearness: Array(12).fill(1) });
    expect(r.shadingLossPct).toBeLessThan(clear.shadingLossPct);
  });
});

describe("panel placement controls", () => {
  /** A 12 m × 8 m roof turned 15° clockwise from north. */
  function rotatedRoof(d: DesignData) {
    const proj = makeProjection(d.center);
    const a = (15 * Math.PI) / 180;
    const rot = (x: number, y: number) => ({ x: x * Math.cos(a) + y * Math.sin(a), y: -x * Math.sin(a) + y * Math.cos(a) });
    return [rot(-6, -4), rot(6, -4), rot(6, 4), rot(-6, 4)].map(proj.toLatLng);
  }

  it("lines panels up with a turned roof", () => {
    const d = emptyDesign(CHENNAI);
    d.zones.push({ ...defaultZone("z1", "Roof", rotatedRoof(d), CHENNAI.lat), parapetHeight: 0 });
    const scene = buildScene(d);
    expect(scene.panels.length).toBeGreaterThan(6);
    // Row direction (U) parallel to the roof's long edge, which runs at 105° (bearing) after the turn.
    const p = scene.panels[0];
    const bearing = ((Math.atan2(p.U.x, p.U.y) * 180) / Math.PI + 360) % 180;
    expect(Math.abs(bearing - 105)).toBeLessThan(0.5);
    // A zone with alignment off keeps due south and fits fewer panels on the turned roof.
    const off = emptyDesign(CHENNAI);
    off.zones.push({ ...defaultZone("z1", "Roof", rotatedRoof(off), CHENNAI.lat), parapetHeight: 0, alignToRoof: false });
    expect(buildScene(off).panels.length).toBeLessThanOrEqual(scene.panels.length);
  });

  it("moves the array by the user's shift", () => {
    const d = emptyDesign(CHENNAI);
    d.zones.push({ ...defaultZone("z1", "Roof", squareRoof(d, 12), CHENNAI.lat), parapetHeight: 0, shift: { u: 0, w: 0 } });
    const a = buildScene(d).panels[0].center;
    d.zones[0] = { ...d.zones[0], shift: { u: 0.3, w: 0 } };
    const b = buildScene(d).panels[0].center;
    expect(Math.hypot(b.x - a.x, b.y - a.y)).toBeCloseTo(0.3, 1);
  });

  it("places hand-placed panels and flags clashes", () => {
    const d = emptyDesign(CHENNAI);
    d.zones.push({ ...defaultZone("z1", "Roof", squareRoof(d, 12), CHENNAI.lat), parapetHeight: 0 });
    const proj = makeProjection(d.center);
    d.freePanels = [
      { id: "a", zoneId: "z1", center: proj.toLatLng({ x: 0, y: 0 }), rotation: 0, orientation: "portrait" },
      { id: "b", zoneId: "z1", center: proj.toLatLng({ x: 20, y: 0 }), rotation: 30, orientation: "landscape" },
    ];
    const free = buildScene(d).panels.filter((p) => p.free);
    expect(free).toHaveLength(2);
    expect(free[1].clash).toBe("Outside the roof");
    // "a" sits in the middle of the auto grid, so it overlaps a grid module.
    expect(free[0].clash).toBe("Overlaps another module");
  });

  it("uses each zone's own module for kW", () => {
    const d = emptyDesign(CHENNAI);
    d.zones.push({ ...defaultZone("z1", "Roof", squareRoof(d, 12), CHENNAI.lat), parapetHeight: 0, module: { name: "335 W", watt: 335, length: 1.956, width: 0.992 } });
    const scene = buildScene(d);
    const st = scene.zoneStats[0];
    expect(st.kw).toBeCloseTo((st.panelCount * 335) / 1000, 5);
    expect(scene.panels.every((p) => p.watt === 335)).toBe(true);
  });
});

describe("F1 shadow outlines", () => {
  /** Scene with one ground-standing blocker drawn in local metres. */
  function sceneWith(local: { x: number; y: number }[], height: number) {
    const d = emptyDesign(CHENNAI);
    const proj = makeProjection(d.center);
    d.blockers.push({ id: "b", name: "B", kind: "polygon", points: local.map(proj.toLatLng), height, base: 0 });
    return buildScene(d);
  }
  const inShadow = (pieces: { x: number; y: number }[][], p: { x: number; y: number }) => pieces.some((poly) => pointInPolygon(p, poly));

  it("F1 AC1: an L-shaped building leaves its inner corner lit", () => {
    const L = [{ x: 0, y: 0 }, { x: 10, y: 0 }, { x: 10, y: 2 }, { x: 2, y: 2 }, { x: 2, y: 10 }, { x: 0, y: 10 }];
    const sun = { azimuth: 90, elevation: 45 }; // sun in the east → 10 m shadows to the west
    const pieces = shadowPolygons(sceneWith(L, 10), sun);
    expect(inShadow(pieces, { x: 5, y: 5 })).toBe(false); // the notch: lit in reality, inside the old convex hull
    expect(pointInPolygon({ x: 5, y: 5 }, convexHull(L))).toBe(true);
    expect(inShadow(pieces, { x: -3, y: 5 })).toBe(true); // behind the tall arm
    expect(inShadow(pieces, { x: 5, y: 1 })).toBe(true); // under the building itself
    expect(inShadow(pieces, { x: -12, y: 5 })).toBe(false); // beyond the shadow's reach
  });

  it("F1 AC2: a rectangular building's shadow matches the swept hull exactly", () => {
    const R = [{ x: 0, y: 0 }, { x: 4, y: 0 }, { x: 4, y: 3 }, { x: 0, y: 3 }];
    const sun = { azimuth: 200, elevation: 35 };
    const pieces = shadowPolygons(sceneWith(R, 6), sun);
    const k = 6 / Math.tan((35 * Math.PI) / 180);
    const dir = { x: -Math.sin((200 * Math.PI) / 180) * k, y: -Math.cos((200 * Math.PI) / 180) * k };
    const hull = convexHull([...R, ...R.map((p) => ({ x: p.x + dir.x, y: p.y + dir.y }))]);
    for (let x = -6; x <= 10; x += 0.37)
      for (let y = -4; y <= 16; y += 0.37) expect(inShadow(pieces, { x, y })).toBe(pointInPolygon({ x, y }, hull));
  });

  it("F1: no shadows with the sun at the horizon", () => {
    expect(shadowPolygons(sceneWith([{ x: 0, y: 0 }, { x: 1, y: 0 }, { x: 1, y: 1 }], 5), { azimuth: 90, elevation: 0.5 })).toEqual([]);
  });
});

describe("F2 shading modes", () => {
  const roofDesign = () => {
    const d = emptyDesign(CHENNAI);
    d.zones.push({ ...defaultZone("z1", "Roof", squareRoof(d, 12), CHENNAI.lat), parapetHeight: 0 });
    return d;
  };

  it("F2 AC3: at night the summary says the sun is down, not 100% loss", () => {
    const scene = buildScene(roofDesign());
    const s = liveSummary(instantShading(scene, siteDate(2025, 5, 21, 21, CHENNAI.lng), CHENNAI.lat, CHENNAI.lng));
    expect(s.night).toBe(true);
    expect(s.lossPct).toBe(0);
    expect(s.shaded).toBe(0);
    expect(s.total).toBeGreaterThan(0);
  });

  it("F2: an open roof at noon has no shaded modules", () => {
    const scene = buildScene(roofDesign());
    const s = liveSummary(instantShading(scene, siteDate(2025, 2, 21, 12, CHENNAI.lng), CHENNAI.lat, CHENNAI.lng));
    expect(s).toEqual({ night: false, shaded: 0, total: s.total, lossPct: 0 });
  });

  it("F2: summary averages loss over active modules and ignores removed ones", () => {
    const sun = { azimuth: 180, elevation: 50 };
    const s = liveSummary({ sun, panels: [{ shadedArea: 0.2, electricalLoss: 1 / 3 }, { shadedArea: 0, electricalLoss: 0 }, null] });
    expect(s.total).toBe(2);
    expect(s.shaded).toBe(1);
    expect(s.lossPct).toBeCloseTo(100 / 6, 6);
  });

  it("F2 AC2: each count of shaded cell groups has its own legend colour", () => {
    expect(LIVE_SHADE_LEGEND).toHaveLength(4);
    expect(new Set(LIVE_SHADE_LEGEND.map((l) => l.color)).size).toBe(4);
    [0, 1, 2, 3].forEach((k) => expect(liveShadeColor({ shadedArea: k / 3, electricalLoss: k / 3 })).toBe(LIVE_SHADE_LEGEND[k].color));
  });
});

describe("F3 shade metrics", () => {
  const openRoof = (over: Partial<ReturnType<typeof defaultZone>> = {}) => {
    const d = emptyDesign(CHENNAI);
    d.zones.push({ ...defaultZone("z1", "Roof", squareRoof(d, 12), CHENNAI.lat), parapetHeight: 0, ...over });
    return d;
  };
  const withTower = () => {
    const d = openRoof();
    const proj = makeProjection(d.center);
    d.blockers.push({ id: "t", name: "Tower", kind: "rect", points: [{ x: 7, y: -9 }, { x: 10, y: -9 }, { x: 10, y: -6 }, { x: 7, y: -6 }].map(proj.toLatLng), height: 12, base: 6 });
    return d;
  };
  const open = annualAnalysis(openRoof({ tilt: 13, azimuth: 180, alignToRoof: false }));
  const tower = annualAnalysis(withTower());

  it("F3 AC1: module at tilt = latitude facing the equator has TOF ≈ 1 and TSRF ≈ access", () => {
    expect(open.tof).toBeGreaterThan(0.97);
    expect(open.tof).toBeLessThan(1.01);
    expect(open.tsrf).toBeCloseTo(open.tof * (1 - open.shadingLossPct / 100), 6);
  });

  it("F3 AC2: a north-facing 30° module has a much lower TOF", () => {
    const r = annualAnalysis(openRoof({ tilt: 30, azimuth: 0, alignToRoof: false }));
    expect(r.tof).toBeLessThan(0.85);
  });

  it("F3 AC3: TSRF = TOF × solar access for every module", () => {
    for (const p of tower.panels) expect(p.tsrf).toBeCloseTo(p.tof * p.solarAccess, 9);
  });

  it("F3 AC4: a south-east tower shows on the horizon in the SE and shades mornings more", () => {
    const peak = tower.horizon.indexOf(Math.max(...tower.horizon)) * HORIZON_STEP;
    expect(peak).toBeGreaterThanOrEqual(90);
    expect(peak).toBeLessThanOrEqual(180);
    const avg = (hrs: number[]) => hrs.reduce((a, h) => a + tower.hourlyLossPct.reduce((b, row) => b + (row[h] ?? 0), 0), 0);
    expect(avg([7, 8, 9, 10])).toBeGreaterThan(avg([14, 15, 16, 17]));
    expect(tower.hourlyLossPct).toHaveLength(12);
    tower.hourlyLossPct.forEach((row) => {
      expect(row).toHaveLength(24);
      expect(row[0]).toBeNull(); // midnight
    });
  });

  it("F3 AC5: open roof is shade-free 9am–3pm; the tower breaks that", () => {
    expect(annualAnalysis(openRoof()).shadeFree9to3Pct).toBe(100);
    expect(tower.shadeFree9to3Pct).toBeLessThan(100);
    expect(tower.panels.some((p) => !p.shadeFree9to3)).toBe(true);
  });

  it("F3 AC6: zone energies add up; an empty design returns no NaN", () => {
    const sum = tower.zones.reduce((a, z) => a + z.annualKwh, 0);
    expect(Math.abs(sum - tower.annualKwh) / tower.annualKwh).toBeLessThan(0.001);
    expect(tower.zones).toHaveLength(1);
    const empty = annualAnalysis(emptyDesign(CHENNAI));
    expect(empty.zones).toEqual([]);
    expect(empty.panels).toEqual([]);
    for (const v of [empty.tof, empty.tsrf, empty.shadeFree9to3Pct, empty.shadingLossPct, ...empty.horizon]) expect(Number.isNaN(v)).toBe(false);
  });

  it("F3: southern-hemisphere reference plane faces north", () => {
    const SYD = { lat: -33.87, lng: 151.21 };
    const d = emptyDesign(SYD);
    const proj = makeProjection(d.center);
    d.zones.push({ ...defaultZone("z1", "Roof", [{ x: -6, y: -6 }, { x: 6, y: -6 }, { x: 6, y: 6 }, { x: -6, y: 6 }].map(proj.toLatLng), SYD.lat), parapetHeight: 0, tilt: 34, azimuth: 0, alignToRoof: false });
    const r = annualAnalysis(d);
    expect(r.tof).toBeGreaterThan(0.97);
  });
});

describe("F4 shade report helpers", () => {
  it("F4 AC4: horizonPath is two closed rings (rim + horizon), empty when nothing is above the horizon", () => {
    const h = Array(24).fill(0);
    expect(horizonPath(h, 80, 100)).toBe("");
    expect(horizonPath([], 80, 100)).toBe("");
    h[8] = 45;
    const d = horizonPath(h, 80, 100);
    expect(d.match(/M/g)).toHaveLength(2);
    expect(d.match(/Z/g)).toHaveLength(2);
    expect(d.split("L")).toHaveLength(1 + 2 * 23);
    expect(d.startsWith("M100.0,20.0")).toBe(true); // north point on the rim, north up
    // Bin 8 = azimuth 120°, elevation 45° → half the radius from centre.
    const r = 40, a = (120 * Math.PI) / 180;
    expect(d).toContain(`${(100 + r * Math.sin(a)).toFixed(1)},${(100 - r * Math.cos(a)).toFixed(1)}`);
  });

  it("F4: loss bins are ordered light to dark and cover every value", () => {
    expect(lossBin(0).label).toBe("< 1%");
    expect(lossBin(3).label).toBe("1–5%");
    expect(lossBin(19.9).label).toBe("5–20%");
    expect(lossBin(49).label).toBe("20–50%");
    expect(lossBin(100).label).toBe("≥ 50%");
  });
});

describe("F5 analysis worker", () => {
  const design = () => {
    const d = emptyDesign(CHENNAI);
    d.zones.push({ ...defaultZone("z1", "Roof", squareRoof(d, 8), CHENNAI.lat), parapetHeight: 0 });
    return d;
  };

  it("F5 AC1: the worker job returns the same result as a direct run", () => {
    const d = design();
    const res = runAnalysisJob({ id: "7", design: d, opts: {} });
    expect(res.id).toBe("7");
    expect("result" in res && res.result).toEqual(annualAnalysis(d));
  });

  it("F5 AC2: a malformed design returns an error instead of throwing", () => {
    const res = runAnalysisJob({ id: "x", design: { center: CHENNAI } as unknown as DesignData, opts: {} });
    expect(res).toMatchObject({ id: "x" });
    expect("error" in res && typeof res.error).toBe("string");
  });

  it("F5: without Worker support the client runs on the main thread", async () => {
    const d = design();
    const client = createAnalysisClient();
    await expect(client.analyse(d, {})).resolves.toEqual(annualAnalysis(d));
    await expect(client.analyse({ center: CHENNAI } as unknown as DesignData, {})).rejects.toThrow();
  });

  it("F5: a crashed worker's pending jobs are re-run on the main thread", async () => {
    const posted: unknown[] = [];
    class CrashingWorker {
      onmessage: ((e: unknown) => void) | null = null;
      onerror: ((e: { preventDefault: () => void }) => void) | null = null;
      terminated = false;
      postMessage(m: unknown) { posted.push(m); setTimeout(() => this.onerror?.({ preventDefault() {} }), 0); }
      terminate() { this.terminated = true; }
    }
    vi.stubGlobal("Worker", CrashingWorker);
    try {
      const d = design();
      const client = createAnalysisClient();
      await expect(client.analyse(d, {})).resolves.toEqual(annualAnalysis(d));
      expect(posted).toHaveLength(1);
      await client.analyse(d, {}); // broken worker is not retried
      expect(posted).toHaveLength(1);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("F5: worker replies are matched to their own request", async () => {
    const d1 = design(), d2 = { ...design(), zones: [] };
    class EchoWorker {
      onmessage: ((e: { data: unknown }) => void) | null = null;
      onerror = null;
      postMessage(m: { id: string; design: DesignData; opts: object }) {
        // Answer out of order: the later request first.
        const reply = () => this.onmessage?.({ data: runAnalysisJob(m) });
        setTimeout(reply, m.design.zones.length ? 20 : 0);
      }
      terminate() {}
    }
    vi.stubGlobal("Worker", EchoWorker);
    try {
      const client = createAnalysisClient();
      const [a, b] = await Promise.all([client.analyse(d1, {}), client.analyse(d2, {})]);
      expect(a.panels.length).toBeGreaterThan(0);
      expect(b.panels).toHaveLength(0);
    } finally {
      vi.unstubAllGlobals();
    }
  });
});
