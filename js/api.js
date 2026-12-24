/* Fiber Finder: network layer. Every request goes straight from the visitor's browser to a
   public, CORS-open service. Nothing is sent anywhere else. */
(function (FF) {
  "use strict";
  const C = FF.core;

  const NY_STATE = "https://services6.arcgis.com/3Ir2dzcduzVN7Nwo/arcgis/rest/services/NysDpsBroadbandMapView/FeatureServer";
  const FCC_ITEM = "e1343efcefc344709057260ee57290a0"; // Esri Living Atlas: FCC Broadband Data Collection (Latest)
  const FCC_FALLBACK = "https://services8.arcgis.com/peDZJliSvYims39Q/arcgis/rest/services/FCC_Broadband_Data_Collection_December_2024_View/FeatureServer";
  const PHOTON = "https://photon.komoot.io";
  const CENSUS = "https://geocoding.geo.census.gov/geocoder/locations/onelineaddress";
  const OSRM = "https://router.project-osrm.org";
  // Ookla Speedtest open data (fixed broadband, ~600 m tiles, quarterly) via Esri Living Atlas
  const OOKLA = "https://services.arcgis.com/jIL9msH9OI208GCb/arcgis/rest/services/Speedtest_by_Ookla_Global_Fixed_and_Mobile_Network_Performance_Map_Tiles/FeatureServer/0";

  // ---------- small utilities ----------
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  class NetError extends Error { constructor(service, msg) { super(msg); this.service = service; } }

  async function getJSON(service, url, init, tries) {
    tries = tries || 3;
    let last;
    for (let i = 0; i < tries; i++) {
      try {
        const res = await fetch(url, init);
        if (res.status === 429 || res.status >= 500) {
          const ra = Number(res.headers.get("Retry-After"));
          const e = new Error(`HTTP ${res.status}`); e.waitMs = Number.isFinite(ra) && ra > 0 ? Math.min(ra, 30) * 1000 : 0; throw e;
        }
        if (!res.ok) throw new NetError(service, `HTTP ${res.status}`);
        const j = await res.json();
        if (j && j.error) {
          const code = Number(j.error.code);
          if (code === 400 || code === 498 || code === 499 || code === 403) throw new NetError(service, j.error.message || "service error");
          throw new Error(j.error.message || "service error");
        }
        return j;
      } catch (e) {
        last = e;
        if (e instanceof NetError) break;
        if (i < tries - 1) await sleep(e.waitMs || 800 * (i + 1) * (i + 1));
      }
    }
    throw new NetError(service, last ? last.message : "request failed");
  }
  const arcgisPost = async (service, url, params) => (await paceArcgis(),
    getJSON(service, url, { method: "POST", headers: { "Content-Type": "application/x-www-form-urlencoded" }, body: new URLSearchParams({ f: "json", ...params }).toString() }));

  /** Simple pacing so we stay polite to free services. */
  function pacer(minGapMs) {
    let next = 0;
    return async () => { const now = Date.now(); const wait = Math.max(0, next - now); next = Math.max(now, next) + minGapMs; if (wait) await sleep(wait); };
  }
  const pacePhoton = pacer(350);
  const paceOsrm = pacer(1100);
  const paceArcgis = pacer(120);

  // ---------- cache (localStorage, 7 days) ----------
  const TTL = 7 * 24 * 3600 * 1000, NS = "ff1:";
  const cache = {
    get(key) {
      try { const v = JSON.parse(localStorage.getItem(NS + key)); if (v && Date.now() - v.t < TTL) return v.d; } catch (e) { /* storage off */ }
      return undefined;
    },
    set(key, d) {
      const s = JSON.stringify({ t: Date.now(), d });
      if (s.length > 1_000_000) return; // too big to be worth keeping
      try { localStorage.setItem(NS + key, s); }
      catch (e) {
        cache.sweep();
        try { localStorage.setItem(NS + key, s); } catch (e2) { cache.clear(); try { localStorage.setItem(NS + key, s); } catch (e3) { /* give up */ } }
      }
    },
    sweep() {
      try {
        for (const k of Object.keys(localStorage)) {
          if (!k.startsWith(NS)) continue;
          let v = null; try { v = JSON.parse(localStorage.getItem(k)); } catch (e) { /* corrupt */ }
          if (!v || Date.now() - v.t >= TTL) localStorage.removeItem(k);
        }
      } catch (e) { /* storage off */ }
    },
    clear() {
      try { Object.keys(localStorage).filter((k) => k.startsWith(NS)).forEach((k) => localStorage.removeItem(k)); } catch (e) { /* ignore */ }
    },
  };
  /** fn() result is cached only when it resolves; a thrown error is never cached. */
  async function cached(key, fn, bypass) {
    if (!bypass) { const hit = cache.get(key); if (hit !== undefined) return hit; }
    const v = await fn();
    cache.set(key, v);
    return v;
  }
  cache.sweep();

  // ---------- address lookup ----------
  const STATES = { alabama: "AL", alaska: "AK", arizona: "AZ", arkansas: "AR", california: "CA", colorado: "CO", connecticut: "CT", delaware: "DE", "district of columbia": "DC", florida: "FL", georgia: "GA", hawaii: "HI", idaho: "ID", illinois: "IL", indiana: "IN", iowa: "IA", kansas: "KS", kentucky: "KY", louisiana: "LA", maine: "ME", maryland: "MD", massachusetts: "MA", michigan: "MI", minnesota: "MN", mississippi: "MS", missouri: "MO", montana: "MT", nebraska: "NE", nevada: "NV", "new hampshire": "NH", "new jersey": "NJ", "new mexico": "NM", "new york": "NY", "north carolina": "NC", "north dakota": "ND", ohio: "OH", oklahoma: "OK", oregon: "OR", pennsylvania: "PA", "rhode island": "RI", "south carolina": "SC", "south dakota": "SD", tennessee: "TN", texas: "TX", utah: "UT", vermont: "VT", virginia: "VA", washington: "WA", "west virginia": "WV", wisconsin: "WI", wyoming: "WY", "puerto rico": "PR" };
  const stateCode = (s) => { if (!s) return ""; const t = String(s).trim(); return t.length === 2 ? t.toUpperCase() : STATES[t.toLowerCase()] || ""; };

  function photonLabel(pr) {
    const line1 = [pr.housenumber, pr.street || (pr.housenumber ? "" : pr.name)].filter(Boolean).join(" ");
    const place = pr.city || pr.town || pr.village || pr.district || pr.county || "";
    return [line1 || pr.name, place, [stateCode(pr.state) || pr.state, pr.postcode].filter(Boolean).join(" ")].filter(Boolean).join(", ");
  }

  const STATE_BBOX = { NY: "-79.77,40.49,-71.85,45.02" }; // west,south,east,north
  async function geocodePhoton(q, only) {
    await pacePhoton();
    const u = `${PHOTON}/api/?q=${encodeURIComponent(q)}&limit=${only ? 15 : 8}&lang=en${STATE_BBOX[only] ? "&bbox=" + STATE_BBOX[only] : ""}`;
    const j = await getJSON("address lookup", u);
    return (j.features || [])
      .filter((f) => (f.properties.countrycode || "").toUpperCase() === "US")
      .filter((f) => !only || stateCode(f.properties.state) === only) // the box is a rectangle, so neighbours leak in
      .map((f) => ({
        label: photonLabel(f.properties),
        lat: f.geometry.coordinates[1], lon: f.geometry.coordinates[0],
        state: stateCode(f.properties.state), exact: !!f.properties.housenumber, source: "OpenStreetMap",
      }));
  }

  /** Type-ahead: up to `max` US address guesses for a partly typed address.
   *  One try, no retries (the next keystroke supersedes it), abortable, memo-cached for the session. */
  const suggestMemo = new Map();
  async function suggest(q, signal, max, opts) {
    max = max || 5;
    const only = opts && opts.state ? String(opts.state).toUpperCase() : "";
    const key = only + "|" + q.trim().toLowerCase().replace(/\s+/g, " ");
    if (suggestMemo.has(key)) return suggestMemo.get(key);
    await pacePhoton();
    if (signal && signal.aborted) throw new DOMException("aborted", "AbortError");
    const res = await fetch(`${PHOTON}/api/?q=${encodeURIComponent(q)}&limit=15&lang=en${STATE_BBOX[only] ? "&bbox=" + STATE_BBOX[only] : ""}`, { signal });
    if (!res.ok) throw new NetError("address lookup", `HTTP ${res.status}`);
    const j = await res.json();
    const seen = new Set(), out = [];
    for (const f of j.features || []) {
      const pr = f.properties || {};
      if ((pr.countrycode || "").toUpperCase() !== "US") continue;
      if (!pr.housenumber && !pr.street && pr.type !== "street") continue; // skip cities, parks, shops without an address
      if (only && stateCode(pr.state) !== only) continue; // the box is a rectangle, so neighbours leak in
      const label = photonLabel(pr);
      if (seen.has(label)) continue;
      seen.add(label);
      out.push({
        label, lat: f.geometry.coordinates[1], lon: f.geometry.coordinates[0],
        state: stateCode(pr.state), exact: !!pr.housenumber, source: "OpenStreetMap",
      });
    }
    // full addresses first, then streets; keep Photon's relevance order within each
    const ranked = out.filter((c) => c.exact).concat(out.filter((c) => !c.exact)).slice(0, max);
    if (suggestMemo.size > 200) suggestMemo.clear();
    suggestMemo.set(key, ranked);
    return ranked;
  }

  function geocodeCensus(q) {
    // JSONP: the Census geocoder doesn't send CORS headers.
    return new Promise((resolve, reject) => {
      const cb = "ffCensus" + Math.random().toString(36).slice(2);
      const s = document.createElement("script");
      const done = (fn, v) => { clearTimeout(timer); window[cb] = () => {}; s.remove(); fn(v); };
      const timer = setTimeout(() => done(reject, new NetError("address lookup", "timeout")), 15000);
      window[cb] = (j) => {
        const m = (j && j.result && j.result.addressMatches) || [];
        done(resolve, m.map((a) => ({
          label: a.matchedAddress.replace(/, (\d{5})$/, " $1"),
          lat: a.coordinates.y, lon: a.coordinates.x,
          state: stateCode(a.addressComponents && a.addressComponents.state), exact: true, source: "US Census",
        })));
      };
      s.onerror = () => done(reject, new NetError("address lookup", "Census geocoder failed"));
      s.src = `${CENSUS}?address=${encodeURIComponent(q)}&benchmark=Public_AR_Current&format=jsonp&callback=${cb}`;
      document.head.appendChild(s);
    });
  }

  /** opts.state ("NY"): look in that state first. An address clearly somewhere else still comes
   *  back (from the Census geocoder) so the page can say so instead of "not found". */
  async function geocode(q, opts) {
    const only = opts && opts.state ? String(opts.state).toUpperCase() : "";
    let list = [], failures = 0;
    try { list = await geocodePhoton(q, only); } catch (e) { failures++; }
    if (!list.some((c) => c.exact)) {
      try { list = (await geocodeCensus(q)).concat(list); } catch (e) { failures++; }
    }
    if (!list.length && failures === 2) throw new NetError("address lookup", "both address services failed");
    const seen = new Set();
    return list.filter((c) => { const k = c.label.toLowerCase(); if (seen.has(k)) return false; seen.add(k); return true; }).slice(0, 6);
  }

  /** "~123 Main St, Town", or "" when the point has no address. Throws when the service fails. */
  async function reverseLabel(p, bypass) {
    return cached("rev:" + C.pointKey(p), async () => {
      await pacePhoton();
      const j = await getJSON("address lookup", `${PHOTON}/reverse?lat=${p.lat}&lon=${p.lon}&limit=1&lang=en`, undefined, 2);
      const pr = j.features && j.features[0] && j.features[0].properties;
      if (!pr) return "";
      const street = [pr.housenumber, pr.street].filter(Boolean).join(" ") || pr.name || "";
      const place = pr.city || pr.town || pr.village || pr.district || "";
      return street ? `~${street}${place ? ", " + place : ""}` : place;
    }, bypass);
  }

  // ---------- routing ----------
  async function routeTable(origin, pts) {
    const out = [];
    for (let i = 0; i < pts.length; i += 99) {
      const chunk = pts.slice(i, i + 99);
      const coords = [origin, ...chunk].map((p) => `${(+p.lon).toFixed(6)},${(+p.lat).toFixed(6)}`).join(";");
      await paceOsrm();
      const j = await getJSON("road distance", `${OSRM}/table/v1/driving/${coords}?sources=0&annotations=distance`);
      if (j.code !== "Ok") throw new NetError("road distance", j.code || "router error");
      out.push(...j.distances[0].slice(1));
    }
    return out;
  }
  /** Throws when the router fails, so a failure is never cached. */
  async function routeSummary(origin, p, bypass) {
    return cached("rt:" + C.pointKey(origin) + ">" + C.pointKey(p), async () => {
      await paceOsrm();
      const j = await getJSON("road distance", `${OSRM}/route/v1/driving/${origin.lon},${origin.lat};${p.lon},${p.lat}?overview=false&steps=true`, undefined, 2);
      if (j.code !== "Ok") throw new NetError("road distance", j.code || "router error");
      const steps = (j.routes && j.routes[0] && j.routes[0].legs[0].steps) || [];
      return C.summarizeRoute(steps.map((s) => ({ name: s.name, distance: s.distance })));
    }, bypass);
  }

  const n = (v) => (v == null || v === "" || !Number.isFinite(Number(v)) ? null : Number(v));
  const GEOID_RE = /^[0-9A-Za-z]{1,20}$/;

  // ---------- New York State map ----------
  const stateMeta = { date: null };
  async function stateMetaLoad() {
    if (stateMeta.date) return stateMeta;
    try {
      const j = await getJSON("state map", `${NY_STATE}/1?f=json`);
      const t = j.editingInfo && (j.editingInfo.dataLastEditDate || j.editingInfo.lastEditDate);
      stateMeta.date = t ? new Date(t) : null;
    } catch (e) { /* date is optional */ }
    return stateMeta;
  }
  const geoParams = (p, radiusM) => ({
    geometry: `${p.lon},${p.lat}`, geometryType: "esriGeometryPoint", inSR: "4326", spatialRel: "esriSpatialRelIntersects",
    ...(radiusM ? { distance: String(Math.round(radiusM)), units: "esriSRUnit_Meter" } : {}),
  });

  /** The state's official address nearest a point (NY address points, layer 0).
   *  "163 Third St, Waterford" (exact building) or "~163 Third St, Waterford" (nearest address
   *  within 150 m). "" when there's none. Throws when the service fails. */
  async function stateAddressLabel(p, bypass) {
    return cached("stl:" + C.pointKey(p), async () => {
      const j = await arcgisPost("state map", `${NY_STATE}/0/query`, {
        ...geoParams(p, 150), where: "1=1", outFields: "AddressLabel,CityTownName", returnGeometry: "true", outSR: "4326", resultRecordCount: "60",
      });
      let best = null;
      for (const f of j.features || []) {
        const g = f.geometry || {};
        const lat = n(g.y), lon = n(g.x);
        if (lat == null || lon == null) continue;
        const d = C.haversineM(p, { lat, lon });
        if (!best || d < best.d) best = { d, a: f.attributes };
      }
      if (!best) return "";
      const street = String(best.a.AddressLabel || "").trim().replace(/\s+/g, " ");
      const town = String(best.a.CityTownName || "").trim();
      if (!street) return "";
      return `${best.d > 40 ? "~" : ""}${street}${town ? ", " + town : ""}`;
    }, bypass);
  }

  /** Providers at the exact address (the service polygon the point falls in). */
  async function stateAtAddress(p, dir, bypass) {
    return cached("st:addr:" + C.pointKey(p), async () => {
      const poly = await arcgisPost("state map", `${NY_STATE}/1/query`, { ...geoParams(p), outFields: "OBJECTID,ServiceLevel", returnGeometry: "false" });
      const f = poly.features && poly.features[0];
      if (!f) return { rows: [], serviceLevel: null };
      const rel = await arcgisPost("state map", `${NY_STATE}/1/queryRelatedRecords`, { objectIds: String(f.attributes.OBJECTID), relationshipId: "0", outFields: "Provider,Tech,Download,Upload" });
      const recs = ((rel.relatedRecordGroups || [])[0] || {}).relatedRecords || [];
      return {
        serviceLevel: f.attributes.ServiceLevel,
        rows: recs.map((r) => ({ name: String(r.attributes.Provider || ""), tech: C.techFromState(r.attributes.Tech), down: n(r.attributes.Download), up: n(r.attributes.Upload) })),
      };
    }, bypass).then((res) => ({
      serviceLevel: res.serviceLevel,
      rows: res.rows.map((r) => ({ ...r, providerKey: dir.companyKey(r.name), providerName: dir.displayName(r.name, r.tech) })),
    }));
  }

  /** Fiber points in the ring innerM < d <= outerM around p. The result depends only on
   *  (p, innerM, outerM), so it is safe to cache. Each point carries its polygon id (oid). */
  // Residential = layer 1 (providers via relationship 0); business/enterprise = layer 2 (relationship 1).
  const STATE_LAYERS = { home: { layer: 1, rel: "0", tag: "s" }, business: { layer: 2, rel: "1", tag: "b" } };
  async function stateFiberRing(p, innerM, outerM, bypass, kind) {
    const L = STATE_LAYERS[kind || "home"];
    const key = `st2:${kind === "business" ? "biz" : "ring"}:${C.pointKey(p)}:${Math.round(innerM)}:${Math.round(outerM)}`;
    return cached(key, async () => {
      const idsIn = async (r) => (await arcgisPost("state map", `${NY_STATE}/${L.layer}/query`, { ...geoParams(p, r), where: "1=1", returnIdsOnly: "true" })).objectIds || [];
      const inner = innerM > 0 ? new Set(await idsIn(innerM)) : new Set();
      const all = (await idsIn(outerM)).filter((id) => !inner.has(id));
      const fiberOids = new Map();
      const CH = 500;
      for (let i = 0; i < all.length; i += CH) {
        const rel = await arcgisPost("state map", `${NY_STATE}/${L.layer}/queryRelatedRecords`, {
          objectIds: all.slice(i, i + CH).join(","), relationshipId: L.rel, definitionExpression: "Tech='FIBER'", outFields: "Provider,Download,Upload",
        });
        for (const g of rel.relatedRecordGroups || []) fiberOids.set(g.objectId, g.relatedRecords.map((r) => r.attributes));
      }
      const oids = [...fiberOids.keys()];
      const out = [];
      for (let i = 0; i < oids.length; i += 1000) {
        const cen = await arcgisPost("state map", `${NY_STATE}/${L.layer}/query`, {
          objectIds: oids.slice(i, i + 1000).join(","), outFields: "OBJECTID", returnCentroid: "true", returnGeometry: "false", outSR: "4326",
        });
        for (const f of cen.features || []) {
          const lat = f.centroid && n(f.centroid.y), lon = f.centroid && n(f.centroid.x);
          if (lat == null || lon == null) continue;
          for (const at of fiberOids.get(f.attributes.OBJECTID) || []) {
            out.push({ id: `${L.tag}${f.attributes.OBJECTID}`, name: String(at.Provider || ""), lat, lon, down: n(at.Download), up: n(at.Upload), business: kind === "business" });
          }
        }
      }
      return { points: out };
    }, bypass);
  }

  // ---------- FCC (via Esri Living Atlas) ----------
  let fccBase = null, fccTitle = "";
  async function fccResolve() {
    if (fccBase) return fccBase;
    try {
      const it = await getJSON("FCC data", `https://www.arcgis.com/sharing/rest/content/items/${FCC_ITEM}?f=json`, undefined, 2);
      fccBase = it.url || FCC_FALLBACK;
      fccTitle = it.title || "";
    } catch (e) { fccBase = FCC_FALLBACK; }
    return fccBase;
  }
  function fccVintage() {
    const m = /(January|February|March|April|May|June|July|August|September|October|November|December)\s+(\d{4})/.exec(fccTitle);
    return m ? `${m[1].slice(0, 3)} ${m[2]}` : "";
  }

  /** Area-level providers: the Census block the point is in; if the block lists nothing, its H3 hexagon. */
  async function fccAtAddress(p, dir, bypass) {
    const base = await fccResolve();
    const res = await cached("fcc:addr:" + C.pointKey(p), async () => {
      for (const [layer, table, kind] of [[4, 7, "block"], [5, 6, "hexagon"]]) {
        const poly = await arcgisPost("FCC data", `${base}/${layer}/query`, { ...geoParams(p), outFields: "GEOID,TotalBSLs", returnGeometry: "false" });
        const f = poly.features && poly.features[0];
        if (!f) continue;
        const gid = String(f.attributes.GEOID || "");
        if (!GEOID_RE.test(gid)) continue;
        const rows = await arcgisPost("FCC data", `${base}/${table}/query`, { where: `GEOID='${gid}'`, outFields: "ProviderName,Technology,TotalBSLs,ServedBSLs" });
        if ((rows.features || []).length) {
          return {
            kind, total: n(f.attributes.TotalBSLs) || 0,
            rows: rows.features.map((r) => ({ name: String(r.attributes.ProviderName || ""), techCode: n(r.attributes.Technology), offered: n(r.attributes.TotalBSLs) || 0, served: n(r.attributes.ServedBSLs) || 0 })),
          };
        }
      }
      return { kind: null, total: 0, rows: [] };
    }, bypass);
    return {
      kind: res.kind, total: res.total,
      rows: res.rows.map((r) => {
        const tech = C.techFromFcc(r.techCode);
        return { name: r.name, tech, offered: r.offered, total: res.total, providerKey: dir.companyKey(r.name), providerName: dir.displayName(r.name, tech) };
      }),
    };
  }

  /** Fiber hexagons within radiusM; one point per (hex, fiber provider) at the hex center.
   *  Depends only on (p, radiusM); the app de-duplicates across rings by point id. */
  async function fccFiberRing(p, radiusM, bypass) {
    const base = await fccResolve();
    return cached(`fcc3:ring:${C.pointKey(p)}:${Math.round(radiusM)}`, async () => {
      const hexes = new Map();
      const MAX_PAGES = 25, PAGE = 2000;
      for (let page = 0; page < MAX_PAGES; page++) {
        const j = await arcgisPost("FCC data", `${base}/5/query`, {
          ...geoParams(p, radiusM), where: "ServedBSLsFiber>0", outFields: "GEOID,TotalBSLs", returnCentroid: "true", returnGeometry: "false", outSR: "4326",
          resultOffset: String(page * PAGE), resultRecordCount: String(PAGE), orderByFields: "GEOID",
        });
        const feats = j.features || [];
        for (const f of feats) {
          const gid = String(f.attributes.GEOID || "");
          const lat = f.centroid && n(f.centroid.y), lon = f.centroid && n(f.centroid.x);
          if (GEOID_RE.test(gid) && lat != null && lon != null) hexes.set(gid, { lat, lon, total: n(f.attributes.TotalBSLs) || 0 });
        }
        if (!j.exceededTransferLimit || !feats.length) break;
      }
      const gids = [...hexes.keys()];
      const out = [];
      for (let i = 0; i < gids.length; i += 200) {
        const chunk = gids.slice(i, i + 200);
        const rows = await arcgisPost("FCC data", `${base}/6/query`, {
          where: `Technology=50 AND TotalBSLs>0 AND GEOID IN (${chunk.map((g) => `'${g}'`).join(",")})`, outFields: "GEOID,ProviderName,TotalBSLs",
        });
        for (const r of rows.features || []) {
          const h = hexes.get(String(r.attributes.GEOID));
          if (!h) continue;
          out.push({ id: `h${r.attributes.GEOID}`, name: String(r.attributes.ProviderName || ""), lat: h.lat, lon: h.lon, down: null, up: null, areaOffered: n(r.attributes.TotalBSLs) || 0, areaTotal: h.total });
        }
      }
      return { points: out };
    }, bypass);
  }

  // ---------- records-request facts (NY only) ----------
  const NYSDOT_ROADS = "https://gisportalny.dot.ny.gov/hostingny/rest/services/Roadways/RoadwayData/FeatureServer/0";
  /** The state's address record nearest p (town/city/village, county, street), plus distM.
   *  Searches outward (60 m, 150 m, 600 m): a small first ring keeps dense blocks under the row cap,
   *  the wide last ring covers rural homes set far back. null when nothing is on record. */
  async function stateAddressPoint(p, bypass) {
    return cached("stap2:" + C.pointKey(p), async () => {
      for (const r of [60, 150, 600]) {
        const j = await arcgisPost("state map", `${NY_STATE}/0/query`, {
          ...geoParams(p, r), where: "1=1", returnGeometry: "true", outSR: "4326", resultRecordCount: "200",
          outFields: "AddressLabel,CompleteStreetName,CityTownName,CountyName,IncorporatedMunicipality,MunicipalityType,ZipName",
        });
        let best = null;
        for (const f of j.features || []) {
          const g = f.geometry || {};
          const lat = n(g.y), lon = n(g.x);
          if (lat == null || lon == null) continue;
          const d = C.haversineM(p, { lat, lon });
          if (!best || d < best.d) best = { d, a: f.attributes };
        }
        if (best) return { ...best.a, distM: Math.round(best.d) };
      }
      return null;
    }, bypass);
  }
  /** NYSDOT road segments near p, with geometry for picking the closest road. Real roads only
   *  (no ramps, slip lanes or paths). Searches outward (120 m, 400 m, 1500 m) and stops at the first hit. */
  async function roadsNear(p, bypass) {
    return cached("road2:" + C.pointKey(p), async () => {
      for (const r of [120, 400, 1500]) {
        const j = await arcgisPost("road data", `${NYSDOT_ROADS}/query`, {
          ...geoParams(p, r), where: "Roadway_Type IN ('Route','Road')", returnGeometry: "true", outSR: "4326", resultRecordCount: "200",
          geometryPrecision: "5", returnZ: "false", returnM: "false",
          outFields: "Route_Display_Value,Roadway_Name,Roadway_Type,County_Road_Number,Located_Muni_Name,Located_Muni_Type,County_Name,Owning_Jurisdiction,Owning_Muni_Name,DOT_Region_Number",
        });
        const out = (j.features || []).map((f) => ({ attributes: f.attributes || {}, geometry: { paths: (f.geometry && f.geometry.paths) || [] } }));
        if (out.length) return out;
      }
      return [];
    }, bypass);
  }

  // ---------- Ookla Speedtest tiles ----------
  /** Speed-test tiles within radiusM, newest quarter per tile, from the last ~12 months of data.
   *  { latest: {year, quarter} | null, tiles: [{ lat, lon, down, up, tests, devices, year, quarter }] } */
  async function speedTiles(p, radiusM, bypass) {
    return cached(`ok1:${C.pointKey(p)}:${Math.round(radiusM)}`, async () => {
      const yr = new Date().getFullYear();
      const j = await arcgisPost("speed tests", `${OOKLA}/query`, {
        ...geoParams(p, radiusM), where: `CalYear>=${yr - 1}`, outFields: "QuadKey,CalYear,CalQuarter,AvgDown,AvgUp,Tests,Devices",
        returnCentroid: "true", returnGeometry: "false", outSR: "4326", resultRecordCount: "2000",
      });
      const byTile = new Map();
      let latest = null;
      for (const f of j.features || []) {
        const at = f.attributes || {}, c = f.centroid || {};
        const t = { lat: n(c.y), lon: n(c.x), down: n(at.AvgDown), up: n(at.AvgUp), tests: n(at.Tests) || 0, devices: n(at.Devices) || 0, year: n(at.CalYear), quarter: n(at.CalQuarter) };
        if (t.lat == null || t.lon == null || t.down == null || t.up == null || !t.year) continue;
        const stamp = t.year * 10 + (t.quarter || 0);
        if (!latest || stamp > latest.year * 10 + latest.quarter) latest = { year: t.year, quarter: t.quarter };
        const k = String(at.QuadKey || `${t.lat},${t.lon}`);
        const cur = byTile.get(k);
        if (!cur || stamp > cur.year * 10 + cur.quarter) byTile.set(k, t);
      }
      // keep only the most recent ~12 months relative to the newest quarter published
      const minStamp = latest ? (latest.year - 1) * 10 + latest.quarter : 0;
      const tiles = [...byTile.values()].filter((t) => t.year * 10 + t.quarter > minStamp);
      return { latest, tiles };
    }, bypass);
  }

  FF.api = { cache, stateAddressLabel, stateAddressPoint, roadsNear, speedTiles, geocode, suggest, reverseLabel, routeTable, routeSummary, stateAtAddress, stateFiberRing, stateMetaLoad, fccAtAddress, fccFiberRing, fccResolve, fccVintage, NetError };
})(globalThis.FF = globalThis.FF || {});
