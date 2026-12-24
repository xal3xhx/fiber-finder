// Unit tests for js/foil.js (records-request builder). Fake places and people only. Run: node --test
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import vm from "node:vm";

const ctx = { globalThis: {} };
ctx.globalThis = ctx;
vm.createContext(ctx);
vm.runInContext(readFileSync(new URL("../js/foil.js", import.meta.url), "utf8"), ctx);
const F = ctx.FF.foil;

// --- road ownership --------------------------------------------------------------
test("road owner from NYSDOT jurisdiction codes", () => {
  assert.equal(F.roadOwner({ Owning_Jurisdiction: "01-NYSDOT", DOT_Region_Number: "3" }).kind, "state");
  assert.equal(F.roadOwner({ Owning_Jurisdiction: "01-NYSDOT", DOT_Region_Number: "3" }).name, "New York State DOT (Region 3)");
  assert.equal(F.roadOwner({ Owning_Jurisdiction: "02-County", County_Name: "Example" }).name, "Example County");
  assert.equal(F.roadOwner({ Owning_Jurisdiction: "03-Town", Owning_Muni_Name: "Greenfield" }).name, "Town of Greenfield");
  assert.equal(F.roadOwner({ Owning_Jurisdiction: "04-City or village", Owning_Muni_Name: "Springfield" }).kind, "city");
  assert.equal(F.roadOwner({ Owning_Jurisdiction: "31-NYS Thruway" }).kind, "thruway");
  assert.equal(F.roadOwner({ Owning_Jurisdiction: "26-Private or Restricted Access" }).kind, "other");
  assert.equal(F.roadOwner(null).kind, "other");
});

test("route labels read like road signs", () => {
  assert.equal(F.routeLabel({ Route_Display_Value: "US4 " }), "US Route 4");
  assert.equal(F.routeLabel({ Route_Display_Value: "NY5" }), "NY Route 5");
  assert.equal(F.routeLabel({ Route_Display_Value: "I87" }), "I-87");
  assert.equal(F.routeLabel({ County_Road_Number: "12" }), "County Route 12");
  assert.equal(F.routeLabel({}), "");
});

test("route numbers repeated in the inventory road name are dropped", () => {
  const r = F.rankRoads({ lat: 43, lon: -76 }, [{ attributes: { Roadway_Name: "CHURCH AVE NY 50/NY 67", Route_Display_Value: "NY50 ", Owning_Jurisdiction: "01-NYSDOT" }, geometry: { paths: [[[-76, 43], [-76.001, 43]]] } }]);
  assert.equal(r[0].label, "Church Ave (NY Route 50)");
});

test("closest road wins, duplicates merge, route and name combine", () => {
  const p = { lat: 43.0, lon: -76.0 };
  const near = [[-76.0005, 42.9990], [-76.0005, 43.0010]];   // ~40 m west
  const far = [[-75.9970, 42.9990], [-75.9970, 43.0010]];    // ~245 m east
  const roads = F.rankRoads(p, [
    { attributes: { Roadway_Name: "ELM ST", Owning_Jurisdiction: "03-Town", Owning_Muni_Name: "Greenfield" }, geometry: { paths: [far] } },
    { attributes: { Roadway_Name: "MAIN ST", Route_Display_Value: "NY5 ", Owning_Jurisdiction: "01-NYSDOT" }, geometry: { paths: [near] } },
    { attributes: { Roadway_Name: "MAIN ST", Route_Display_Value: "NY5 ", Owning_Jurisdiction: "01-NYSDOT" }, geometry: { paths: [far] } },
  ]);
  assert.equal(roads.length, 2);
  assert.equal(roads[0].label, "Main St (NY Route 5)");
  assert.equal(roads[0].owner.kind, "state");
  assert.ok(roads[0].distM > 30 && roads[0].distM < 50, `dist ${roads[0].distM}`);
  assert.equal(roads[1].label, "Elm St");
});

test("the address's own street beats a nearer side street, and takes the address's spelling", () => {
  const p = { lat: 43.0, lon: -76.0 };
  const near = [[-76.0002, 42.9990], [-76.0002, 43.0010]];   // ~16 m: a spur
  const mid = [[-76.0005, 42.9990], [-76.0005, 43.0010]];    // ~40 m: the real street
  const roads = F.rankRoads(p, [
    { attributes: { Roadway_Name: "CENTRE ST spur", Owning_Jurisdiction: "90-Public - Unclaimed" }, geometry: { paths: [near] } },
    { attributes: { Roadway_Name: "S STATE ST", Route_Display_Value: "US11 ", Owning_Jurisdiction: "04-City or village", Owning_Muni_Name: "Springfield" }, geometry: { paths: [mid] } },
  ], "South State Street");
  assert.equal(roads[0].label, "South State Street (US Route 11)");
  assert.equal(roads[0].matched, true);
  assert.equal(roads[0].owner.kind, "city");
  assert.equal(roads[1].label, "Centre St Spur");
});

test("a numbered route with no street name on record takes the address's street name", () => {
  const p = { lat: 43.0, lon: -76.0 };
  const line = [[-76.0003, 42.9990], [-76.0003, 43.0010]];
  const roads = F.rankRoads(p, [{ attributes: { Route_Display_Value: "NY30 ", Owning_Jurisdiction: "01-NYSDOT", DOT_Region_Number: "2" }, geometry: { paths: [line] } }], "Main Street");
  assert.equal(roads[0].label, "Main Street (NY Route 30)");
  assert.equal(roads[0].owner.region, "2");
  // ...but not when that route is far from the address
  const farLine = [[-76.0030, 42.9990], [-76.0030, 43.0010]];
  const r2 = F.rankRoads(p, [{ attributes: { Route_Display_Value: "NY30 ", Owning_Jurisdiction: "01-NYSDOT" }, geometry: { paths: [farLine] } }], "Main Street");
  assert.equal(r2[0].label, "NY Route 30");
  assert.ok(!r2[0].matched);
});

test("ramps and slip lanes are not offered; a route listed twice keeps its named entry; LA reads Ln", () => {
  const p = { lat: 43.0, lon: -76.0 };
  const line = [[-76.0003, 42.9990], [-76.0003, 43.0010]];
  const roads = F.rankRoads(p, [
    { attributes: { Roadway_Name: "SLIP RAMP TO BRIDGE", Roadway_Type: "Non-Mainline", Owning_Jurisdiction: "04-City or village" }, geometry: { paths: [line] } },
    { attributes: { Roadway_Name: "I87 EXIT 9", Roadway_Type: "Ramp", Owning_Jurisdiction: "01-NYSDOT" }, geometry: { paths: [line] } },
    { attributes: { Route_Display_Value: "NY50 ", Roadway_Type: "Route", Owning_Jurisdiction: "01-NYSDOT" }, geometry: { paths: [line] } },
    { attributes: { Roadway_Name: "CHURCH AVE NY 50/NY 67", Route_Display_Value: "NY50 ", Roadway_Type: "Route", Owning_Jurisdiction: "01-NYSDOT" }, geometry: { paths: [line] } },
    { attributes: { Roadway_Name: "SCHOOL LA", Roadway_Type: "Road", Owning_Jurisdiction: "03-Town" }, geometry: { paths: [[[-76.001, 42.999], [-76.001, 43.001]]] } },
  ]);
  assert.deepEqual([...roads.map((r) => r.label)], ["Church Ave (NY Route 50)", "School Ln"]);
});

test("street names compare the same whether abbreviated or spelled out", () => {
  assert.equal(F.streetKey("South State Street"), F.streetKey("S STATE ST"));
  assert.equal(F.streetKey("School Lane"), F.streetKey("SCHOOL LA"));
  assert.notEqual(F.streetKey("East High Street"), F.streetKey("West High Street"));
});

test("a road record that leaves off the street type still matches; different types don't", () => {
  assert.equal(F.sameStreet("East Washington Street", "EAST WASHINGTON"), true);
  assert.equal(F.sameStreet("Washington Street", "WASHINGTON AVE"), false);
  assert.equal(F.sameStreet("East Washington Street", "WEST WASHINGTON"), false);
  assert.equal(F.sameStreet("Broadway", "BROADWAY"), true);
  assert.equal(F.sameStreet("", "MAIN ST"), false);
  const p = { lat: 43.0, lon: -76.0 };
  const roads = F.rankRoads(p, [
    { attributes: { Roadway_Name: "MONTGOMERY ST", Owning_Jurisdiction: "04-City or village" }, geometry: { paths: [[[-76.0002, 42.999], [-76.0002, 43.001]]] } },
    { attributes: { Roadway_Name: "EAST WASHINGTON", Owning_Jurisdiction: "04-City or village" }, geometry: { paths: [[[-76.0007, 42.999], [-76.0007, 43.001]]] } },
  ], "East Washington Street");
  assert.equal(roads[0].label, "East Washington Street");
  assert.equal(roads[1].label, "Montgomery St");
});

// --- place facts -----------------------------------------------------------------
test("with no address record, town and county come from the road record", () => {
  const t = F.placeFromRoad({ Located_Muni_Name: "Greenfield", Located_Muni_Type: "Town", County_Name: "Example" });
  assert.equal(t.municipality, "Greenfield"); assert.equal(t.municipalityType, "Town"); assert.equal(t.county, "Example");
  const v = F.placeFromRoad({ Located_Muni_Name: "Maple Falls", Located_Muni_Type: "Village", County_Name: "Example" });
  assert.equal(v.village, "Maple Falls"); assert.equal(v.municipality, ""); // the town isn't in the road record: left blank, not guessed
  const c = F.placeFromRoad({ Located_Muni_Name: "Manhattan", Located_Muni_Type: "City", County_Name: "New York" });
  assert.equal(c.nyc, true); assert.equal(c.municipality, "New York City");
});

test("place facts: town, village, city, and New York City", () => {
  const town = F.placeFacts({ CityTownName: "Greenfield", CountyName: "Example", IncorporatedMunicipality: "Greenfield", MunicipalityType: "2" });
  assert.equal(town.municipality, "Greenfield"); assert.equal(town.municipalityType, "Town"); assert.equal(town.village, "");
  const vil = F.placeFacts({ CityTownName: "Greenfield", CountyName: "Example", IncorporatedMunicipality: "Maple Falls", MunicipalityType: "3" });
  assert.equal(vil.municipality, "Greenfield"); assert.equal(vil.village, "Maple Falls");
  const city = F.placeFacts({ CityTownName: "Springfield", CountyName: "Example", IncorporatedMunicipality: "Springfield", MunicipalityType: "1" });
  assert.equal(city.municipalityType, "City");
  const nyc = F.placeFacts({ CityTownName: "New York", CountyName: "Kings" });
  assert.equal(nyc.nyc, true); assert.equal(nyc.municipality, "New York City");
});

test("franchise companies: wired only, legal names, Verizon always included, no duplicates", () => {
  const list = F.franchiseCompanies([
    { providerName: "Spectrum", tech: "cable" },
    { providerName: "Spectrum", tech: "fiber" },
    { providerName: "Starlink", tech: "satellite" },
    { providerName: "Verizon 5G Home", tech: "wireless" },
    { providerName: "Acme Fiber", tech: "fiber" },
  ]);
  assert.deepEqual([...list], ["Charter Communications (Spectrum)", "Acme Fiber", "Verizon New York Inc."]);
});

test("Verizon isn't added where another phone company serves the address", () => {
  const list = F.franchiseCompanies([{ providerName: "Frontier", tech: "dsl" }, { providerName: "Spectrum", tech: "cable" }]);
  assert.deepEqual([...list], ["Frontier Communications", "Charter Communications (Spectrum)"]);
});

// --- letters ---------------------------------------------------------------------
const base = {
  road: "Main St (NY Route 5)", owner: { kind: "state", region: "3" }, municipality: "Greenfield", municipalityType: "Town",
  county: "Example", companies: ["Charter Communications (Spectrum)", "Verizon New York Inc."], since: "January 1, 2024",
  name: "Pat Example", email: "pat@example.com", phone: "555-0100", mail: "1 Example Ln, Greenfield, NY 00000",
};

test("state road: NYSDOT request first, plus clerk, county, DPS; no blanks left", () => {
  const r = F.buildRequests(base);
  assert.deepEqual([...r.map((x) => x.id)], ["road", "clerk", "county", "dps"]);
  assert.match(r[0].to, /New York State Department of Transportation, Region 3/);
  assert.equal(r[0].how[0].url, "https://dotny.govqa.us/WEBAPP/_rs/");
  assert.match(r[0].body, /Main St \(NY Route 5\) in the Town of Greenfield, Example County/);
  assert.match(r[1].body, /Charter Communications \(Spectrum\), and Verizon New York Inc\./);
  assert.match(r[3].how[0].url, /dpsny\.govqa\.us/);
  const all = r.map((x) => x.subject + x.body).join("\n");
  assert.deepEqual([...F.blanksIn(all)], []);
  assert.match(all, /Pat Example/);
  assert.match(all, /fees will exceed \$25/);
});

test("town road: no separate road-owner request; clerk letter says the town maintains it", () => {
  const r = F.buildRequests({ ...base, owner: { kind: "town" } });
  assert.deepEqual([...r.map((x) => x.id)], ["clerk", "county", "dps"]);
  assert.match(r[0].body, /which I understand is maintained by the Town/);
});

test("village adds a village clerk request and points back to the town", () => {
  const r = F.buildRequests({ ...base, village: "Maple Falls" });
  const v = r.find((x) => x.id === "village");
  assert.ok(v);
  assert.match(v.to, /Village of Maple Falls/);
  assert.match(v.body, /held by the Town of Greenfield rather than the Village/);
  assert.match(v.body, /before processing\. If any of these records/); // sentences don't run together
  assert.match(r.find((x) => x.id === "road").body, /including the Village of Maple Falls/);
});

test("a village's own street: the village letter claims it, the town letter doesn't", () => {
  const r = F.buildRequests({ ...base, owner: { kind: "city" }, village: "Maple Falls" });
  assert.deepEqual([...r.map((x) => x.id)], ["clerk", "village", "county", "dps"]);
  assert.match(r.find((x) => x.id === "village").body, /maintained by the Village/);
  assert.doesNotMatch(r.find((x) => x.id === "clerk").body, /maintained by the Town/);
});

test("county road: request goes to the county highway department", () => {
  const r = F.buildRequests({ ...base, owner: { kind: "county" } });
  assert.match(r[0].to, /Example County \(Department of Public Works/);
});

test("New York City: one OpenRecords request plus DPS, no town/county letters", () => {
  const r = F.buildRequests({ ...base, nyc: true, county: "Kings" });
  assert.deepEqual([...r.map((x) => x.id)], ["nyc", "dps"]);
  assert.match(r[0].how[0].url, /openrecords\.nyc\.gov/);
});

test("empty form keeps readable [BLANKS] instead of 'undefined'", () => {
  const r = F.buildRequests({});
  const all = r.map((x) => x.subject + "\n" + x.body).join("\n");
  assert.ok(!/undefined|null/.test(all), "no undefined/null in letters");
  const b = F.blanksIn(all);
  for (const want of ["[ROAD NAME / ROUTE]", "[YOUR TOWN OR CITY]", "[COUNTY]", "[YOUR NAME]", "[YOUR EMAIL]", "[COMPANY NAMES]", "[START DATE]"]) assert.ok(b.includes(want), `missing ${want}`);
});

test("default start date is two years back", () => {
  assert.equal(F.defaultSince(new Date("2026-12-24T12:00:00")), "January 1, 2024");
});

test("text bundle has every letter and the appeal", () => {
  const r = F.buildRequests(base);
  const txt = F.toText(r, base);
  for (const x of r) assert.ok(txt.includes(x.subject));
  assert.match(txt, /IF YOU'RE DENIED/);
  assert.match(txt, /Appeals Officer/);
});
