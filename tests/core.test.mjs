// Unit tests for js/core.js. Fake data only. Run: node --test
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import vm from "node:vm";

const ctx = { globalThis: {} };
ctx.globalThis = ctx;
vm.createContext(ctx);
vm.runInContext(readFileSync(new URL("../js/core.js", import.meta.url), "utf8"), ctx);
const C = ctx.FF.core;

// A made-up town: origin at Example Rd, all coordinates fabricated.
const HOME = { lat: 40.0, lon: -75.0 };
const off = (dLatMi, dLonMi) => ({ lat: HOME.lat + dLatMi / 69.0, lon: HOME.lon + dLonMi / (69.0 * Math.cos((HOME.lat * Math.PI) / 180)) });

const DIR = C.makeDirectory({
  providers: [
    { id: "acme-fiber", company: "acme", name: "Acme Fiber", aliases: ["ACME-Telco", "Acme Communications Inc"], techs: ["fiber"], phone: "555-0100",
      plans: [{ name: "1 Gig", technology: "fiber", down_mbps: 1000, up_mbps: 1000, regular_monthly: 80 }, { name: "300", technology: "fiber", down_mbps: 300, up_mbps: 300, regular_monthly: 50, promo_monthly: 30, promo_note: "1st year" }] },
    { id: "acme-5g", company: "acme", name: "Acme 5G Home", aliases: ["ACME-Telco"], techs: ["wireless"], plans: [{ name: "5G", technology: "cellular", down_mbps: 300, up_mbps: 20, regular_monthly: 60 }] },
    { id: "cablecorp", company: "cablecorp", name: "CableCorp", aliases: ["CableCorp-Charter"], plans: [{ name: "300", down_mbps: 300, up_mbps: 20, regular_monthly: 50 }, { name: "500", technology: "cable", down_mbps: 500, up_mbps: 20, regular_monthly: 85, promo_monthly: 40 }, { name: "7 Gig", technology: "fiber", down_mbps: 7000, up_mbps: 7000, regular_monthly: 185 }] },
    { id: "nopricewisp", company: "nopricewisp", name: "No Price WISP", plans: [] },
  ],
});

test("haversine and miles", () => {
  const p = off(2, 0);
  assert.ok(Math.abs(C.toMi(C.haversineM(HOME, p)) - 2) < 0.01);
  assert.equal(C.fmtMi(2.06), "2.1 mi");
  assert.equal(C.fmtMi(0.04), "under 0.1 mi");
  assert.equal(C.fmtMi(12.4), "12 mi");
});

test("technology codes from both sources", () => {
  assert.equal(C.techFromState("FIBER"), "fiber");
  assert.equal(C.techFromState("COAX"), "cable");
  assert.equal(C.techFromState("WIRELESS"), "wireless");
  assert.equal(C.techFromFcc(50), "fiber");
  assert.equal(C.techFromFcc(40), "cable");
  assert.equal(C.techFromFcc(10), "dsl");
  assert.equal(C.techFromFcc(61), "satellite");
  assert.equal(C.techFromFcc(71), "wireless");
  assert.equal(C.techFromFcc(72), "wireless");
  assert.equal(C.techFromFcc(0), "other");
});

test("provider aliases: same company, split by technology", () => {
  assert.equal(C.normName("Acme Communications, Inc."), "acme");
  assert.equal(DIR.match("ACME-Telco", "fiber").id, "acme-fiber");
  assert.equal(DIR.match("ACME-Telco", "wireless").id, "acme-5g");
  assert.equal(DIR.companyKey("ACME-Telco"), "acme");
  assert.equal(DIR.companyKey("Acme Communications Inc"), "acme");
  assert.equal(DIR.companyKey("CableCorp-Charter"), "cablecorp");
  assert.equal(DIR.displayName("CableCorp-Charter", "cable"), "CableCorp");
  // unknown provider: keeps its own name, gets its own key
  assert.equal(DIR.displayName("Tiny Local ISP", "fiber"), "Tiny Local ISP");
  assert.equal(DIR.companyKey("Tiny Local ISP LLC"), "tinylocalisp");
  assert.equal(DIR.match("", "fiber"), null);
});

test("prices: cheapest plan for the technology, regular first", () => {
  const f = DIR.priceFrom("Acme Fiber", "fiber");
  assert.equal(f.regular, 50);
  assert.equal(f.promo, 30);
  assert.equal(f.gig.name, "1 Gig");
  assert.equal(DIR.priceFrom("ACME-Telco", "wireless").regular, 60);
  assert.equal(DIR.priceFrom("No Price WISP", "wireless"), null);
  assert.equal(DIR.priceFrom("Tiny Local ISP", "fiber"), null);
  assert.equal(C.priceText(DIR.priceFrom("CableCorp", "cable")), "$85/mo");
  // fiber price comes from the fiber-tagged plan, not a cheaper untagged one
  assert.equal(DIR.priceFrom("CableCorp", "fiber").regular, 185);
  // a technology with no tagged plan falls back to untagged plans
  assert.equal(DIR.priceFrom("CableCorp", "dsl").regular, 50);
  assert.equal(C.priceText({ regular: null, promo: 30 }), "$30/mo (promo)");
  assert.equal(C.priceText(null), "Price not on file");
  assert.equal(C.priceText({ regular: null, promo: 55, promo_note: "with AutoPay" }), "$55/mo (with AutoPay)");
  assert.equal(C.priceText({ regular: 39.9 }), "$39.90/mo");
  assert.equal(C.money(69.99), "$69.99");
});

// --- nearest by road ---------------------------------------------------------
// The lesson from real data: the point nearest as the crow flies can be far by road
// (across a river), while one a bit farther in a straight line is straight down your road.
function mkPoints() {
  return [
    { providerKey: "acme", providerName: "Acme Fiber", ...off(0, 1.4), down: 1000, up: 1000, _road: 3.7 }, // across the river
    { providerKey: "acme", providerName: "Acme Fiber", ...off(-2.0, 0), down: 1000, up: 1000, _road: 2.1 }, // down the same road
    { providerKey: "acme", providerName: "Acme Fiber", ...off(-2.5, 0), down: 1000, up: 1000, _road: 2.6 },
    { providerKey: "cablecorp", providerName: "CableCorp", ...off(3.5, -2), down: 1000, up: 1000, _road: 4.5 },
  ];
}
const fakeRouter = (calls) => async (origin, pts) => { calls.push(pts.length); return pts.map((p) => p._road * C.M_PER_MI); };

test("nearest is chosen by road distance, not straight line", async () => {
  const calls = [];
  const { results, mode } = await C.computeNearest(HOME, mkPoints(), new Map(), fakeRouter(calls));
  assert.equal(mode, "road");
  assert.equal(results[0].providerKey, "acme");
  assert.ok(Math.abs(results[0].roadMi - 2.1) < 1e-9);
  assert.ok(Math.abs(results[0].straightMi - 2.0) < 0.02);
  assert.equal(results[1].providerKey, "cablecorp");
});

test("road distances are memoized across rings", async () => {
  const calls = [];
  const routed = new Map();
  const pts = mkPoints();
  await C.computeNearest(HOME, pts.slice(0, 2), routed, fakeRouter(calls));
  await C.computeNearest(HOME, pts, routed, fakeRouter(calls));
  // first ring routes acme's 2 points; second ring routes only acme's new point + cablecorp's
  assert.deepEqual(calls, [2, 1, 1]);
});

test("regression: road-nearest point lies beyond the first 300 straight-line candidates", async () => {
  // 400 points across a river: close as the crow flies (0.5-1.4 mi), 3+ mi by road.
  const across = Array.from({ length: 400 }, (_, i) => ({ providerKey: "acme", providerName: "Acme Fiber", ...off(0.3 + (i % 20) * 0.02, 0.5 + Math.floor(i / 20) * 0.045), _road: 3.3 + i * 0.001 }));
  // one point straight down the same road: 2.0 mi straight, 2.1 mi by road
  const down = { providerKey: "acme", providerName: "Acme Fiber", ...off(-2.0, 0), _road: 2.1 };
  const calls = [];
  const { results } = await C.computeNearest(HOME, [...across, down], new Map(), fakeRouter(calls), { cellM: 1 });
  assert.ok(Math.abs(results[0].roadMi - 2.1) < 1e-9, `got ${results[0].roadMi}`);
  assert.equal(results[0].capped, false);
});

test("search stops once no remaining point can beat the best road distance", async () => {
  const pts = Array.from({ length: 300 }, (_, i) => ({ providerKey: "acme", providerName: "Acme Fiber", ...off(1 + i * 0.05, 0), _road: 1.2 + i * 0.05 }));
  const calls = [];
  const { results } = await C.computeNearest(HOME, pts, new Map(), fakeRouter(calls), { cellM: 1 });
  assert.ok(Math.abs(results[0].roadMi - 1.2) < 1e-9);
  assert.deepEqual(calls, [99]); // one batch was enough: the 100th point is already farther than 1.2 mi
});

test("batch cap marks the result as not provably exact", async () => {
  const pts = Array.from({ length: 500 }, (_, i) => ({ providerKey: "acme", providerName: "Acme Fiber", ...off(0.5 + i * 0.002, 0), _road: 9 - i * 0.001 }));
  const calls = [];
  const { results } = await C.computeNearest(HOME, pts, new Map(), fakeRouter(calls), { cellM: 1, maxBatches: 2 });
  assert.deepEqual(calls, [99, 99]);
  assert.equal(results[0].capped, true);
});

test("nearby duplicates are thinned to one per grid cell", async () => {
  const pts = Array.from({ length: 40 }, (_, i) => ({ providerKey: "acme", providerName: "Acme Fiber", lat: 40.02 + i * 1e-6, lon: -75.0, _road: 2 }));
  const calls = [];
  await C.computeNearest(HOME, pts, new Map(), fakeRouter(calls));
  assert.deepEqual(calls, [1]);
});

test("router down: falls back to straight line for every provider", async () => {
  let n = 0;
  const flaky = async (o, pts) => { if (n++ > 0) throw new Error("down"); return pts.map((p) => p._road * C.M_PER_MI); };
  const { results, mode } = await C.computeNearest(HOME, mkPoints(), new Map(), flaky);
  assert.equal(mode, "straight");
  for (const r of results) assert.equal(r.roadMi, null);
  // acme's straight-line nearest is the across-the-river point
  const acme = results.find((r) => r.providerKey === "acme");
  assert.ok(Math.abs(acme.straightMi - 1.4) < 0.02);
});

test("unroutable points are skipped", async () => {
  const pts = mkPoints();
  const router = async (o, list) => list.map((p) => (p._road === 2.1 ? null : p._road * C.M_PER_MI));
  const { results } = await C.computeNearest(HOME, pts, new Map(), router);
  assert.ok(Math.abs(results.find((r) => r.providerKey === "acme").roadMi - 2.6) < 1e-9);
});

test("mayHaveCloser: only when result is beyond the searched radius", () => {
  assert.equal(C.mayHaveCloser({ roadMi: 2.1, straightMi: 2.0 }, 5), false);
  assert.equal(C.mayHaveCloser({ roadMi: 6.2, straightMi: 4.8 }, 5), true);
  assert.equal(C.mayHaveCloser({ roadMi: null, straightMi: 4.8 }, 5), false);
});

// --- disagreement --------------------------------------------------------------
test("disagreement: FCC area claims fiber, state says cable at the address", () => {
  const state = [
    { providerKey: "cablecorp", providerName: "CableCorp", tech: "cable" },
    { providerKey: "starsat", providerName: "StarSat", tech: "satellite" },
  ];
  const fcc = [
    { providerKey: "cablecorp", providerName: "CableCorp", tech: "cable", offered: 42, total: 42 },
    { providerKey: "cablecorp", providerName: "CableCorp", tech: "fiber", offered: 1, total: 42 },
    { providerKey: "starsat", providerName: "StarSat", tech: "satellite", offered: 42, total: 42 },
    { providerKey: "acme", providerName: "Acme 5G Home", tech: "wireless", offered: 0, total: 7 },
    { providerKey: "newco", providerName: "NewCo", tech: "wireless", offered: 3, total: 42 },
  ];
  const d = C.findDisagreements(state, fcc);
  assert.equal(d.length, 2);
  assert.equal(d[0].providerKey, "cablecorp");
  assert.equal(d[0].fccTech, "fiber");
  assert.deepEqual([...d[0].stateTechs], ["cable"]);
  assert.equal(d[1].providerKey, "newco");
  assert.deepEqual([...d[1].stateTechs], []);
});

// --- route summary -------------------------------------------------------------
test("route summary merges, abbreviates and drops tiny legs", () => {
  assert.equal(C.summarizeRoute([{ name: "", distance: 30 }, { name: "Example Road", distance: 3380 }, { name: "", distance: 10 }]), "Straight along Example Rd");
  const s = C.summarizeRoute([
    { name: "Example Road", distance: 1600 }, { name: "Example Road", distance: 10 },
    { name: "Maple Street", distance: 40 }, { name: "Brook Avenue", distance: 3300 },
  ]);
  assert.equal(s, "Example Rd 1.0 mi → Brook Ave 2.1 mi");
  assert.equal(C.summarizeRoute([]), "");
});

// --- markdown ------------------------------------------------------------------
test("markdown: address-level vs area-level wording and fallback labels", () => {
  const base = {
    address: "1 Example Rd, Exampletown, ZZ", sourceLabel: "State map", dataDate: "Jun 2026", searchedMi: 5, mode: "road", generated: "2026-01-01",
    atAddress: [{ providerName: "CableCorp", tech: "cable", down: 1000, up: 35, phone: "555-0199", price: { regular: 85 } }],
    nearest: [{ providerName: "Acme Fiber", roadMi: 2.1, straightMi: 2.0, point: off(-2, 0), placeLabel: "~10 Example Rd", route: "Straight along Example Rd" }],
    disagreements: [],
  };
  const md = C.toMarkdown(base);
  assert.match(md, /Checked for this exact address\./);
  assert.match(md, /\| Acme Fiber \| 2\.1 mi by road \| ~10 Example Rd \|/);
  assert.match(md, /\| CableCorp \| Cable \| 1000 \/ 35 \| 555-0199 \| \$85\/mo \|/);

  const area = C.toMarkdown({ ...base, areaLevel: true, mode: "straight",
    atAddress: [{ providerName: "CableCorp", tech: "fiber", offered: 1, total: 42 }],
    nearest: [{ providerName: "Acme Fiber", roadMi: null, straightMi: 1.4, point: off(0, 1.4) }],
    disagreements: [{ providerName: "CableCorp", fccTech: "fiber", fccOffered: 1, fccTotal: 42, stateTechs: ["cable"] }] });
  assert.match(area, /covers the surrounding area/);
  assert.match(area, /### Who serves this area/);
  assert.match(area, /1 of 42 homes in the area/);
  assert.match(area, /1\.4 mi straight-line/);
  assert.match(area, /straight-line distance/);
  assert.match(area, /FCC map says Fiber \(1 of 42 homes in the area\); state map says Cable/);

  const none = C.toMarkdown({ ...base, nearest: [] });
  assert.match(none, /None found \| \| within 5 mi/);
  assert.ok(!/didn't finish/.test(none));
  const partial = C.toMarkdown({ ...base, nearest: [], searchedMi: 2, incomplete: true });
  assert.match(partial, /only complete within 2 mi/);
  assert.match(partial, /None found \| \| within 2 mi/);
});

test("markdown escapes pipes and newlines from service data", () => {
  const md = C.toMarkdown({
    address: "1 A|B Rd", sourceLabel: "x", dataDate: "", searchedMi: 5, mode: "road", generated: "2026-01-01",
    atAddress: [{ providerName: "Evil | Corp\nX", tech: "cable", down: 10, up: 1 }],
    nearest: [{ providerName: "P|Q", roadMi: 1, straightMi: 1, point: off(0, 1), placeLabel: "~1 | St", route: "A | B" }],
  });
  assert.match(md, /Evil \\\| Corp X/);
  assert.ok(!/\| Evil \| Corp/.test(md));
  assert.match(md, /~1 \\\| St/);
});

// --- ring schedule -------------------------------------------------------------
test("ring plan: 1, 2, 5 by default; 10 only on request; resumes after what was searched", () => {
  assert.deepEqual([...C.ringPlan(0, false)], [1, 2, 5]);
  assert.deepEqual([...C.ringPlan(2, false)], [5]);
  assert.deepEqual([...C.ringPlan(5, false)], []);
  assert.deepEqual([...C.ringPlan(5, true)], [10]);
  assert.deepEqual([...C.ringPlan(10, true)], []);
  assert.equal(C.ringInner(1), 0);
  assert.equal(C.ringInner(2), 1);
  assert.equal(C.ringInner(5), 2);
  assert.equal(C.ringInner(10), 5);
});

test("merging ring results skips points already collected", () => {
  const key = (p) => `${p.id}|${p.name}`;
  const have = [{ id: "s1", name: "A" }];
  assert.equal(C.mergePoints(have, [{ id: "s1", name: "A" }, { id: "s1", name: "B" }, { id: "s2", name: "A" }], key), 2);
  assert.equal(have.length, 3);
});

test("router already known down: no routing calls at all", async () => {
  const calls = [];
  const { results, mode } = await C.computeNearest(HOME, mkPoints(), new Map(), fakeRouter(calls), { routerDown: true });
  assert.equal(mode, "straight");
  assert.deepEqual(calls, []);
  assert.ok(results.every((r) => r.roadMi === null));
});

// --- speed tests ---------------------------------------------------------------
test("fiber-like speed tiles: big, near-symmetric upload only", () => {
  assert.ok(C.fiberLike({ down: 711, up: 708 }));
  assert.ok(C.fiberLike({ down: 388, up: 296 }));
  assert.ok(!C.fiberLike({ down: 900, up: 38 }));   // cable
  assert.ok(!C.fiberLike({ down: 19, up: 22 }));    // slow but symmetric (DSL/wireless noise)
  assert.ok(!C.fiberLike({ down: 600, up: 200 }));  // under half of download
});

test("speed summary sorts by distance and counts tiles within a mile", () => {
  const s = C.summarizeSpeeds(HOME, [
    { ...off(0, 3), down: 700, up: 700 },
    { ...off(0, 0.5), down: 300, up: 20 },
    { ...off(0, 0.8), down: 900, up: 40 },
  ]);
  assert.equal(s.tiles[0].up, 20);
  assert.equal(s.nearCount, 2);
  assert.equal(s.maxUpNear, 40);
  assert.equal(s.fiber.length, 1);
  assert.ok(Math.abs(s.fiber[0].straightMi - 3) < 0.05);
});
