/* Fiber Finder: New York public-records (FOIL) request builder. Pure functions, no DOM.
 * Exposes FF.foil. Works in the browser (classic script) and in Node tests (vm). */
(function (FF) {
  "use strict";

  const PORTALS = {
    nysdot: { label: "NYSDOT FOIL portal (free account)", url: "https://dotny.govqa.us/WEBAPP/_rs/" },
    dps: { label: "Dept. of Public Service FOIL portal (free account)", url: "https://dpsny.govqa.us/WEBAPP/_rs/" },
    stateList: { label: "FOIL links for every NY state agency", url: "https://www.ny.gov/foil-ny" },
    nyc: { label: "NYC OpenRecords portal", url: "https://a856-openrecords.nyc.gov/" },
    dpsDocs: { label: "DPS document search (many franchise filings are already public)", url: "https://documents.dps.ny.gov/public/Common/SearchMain.aspx" },
    coog: { label: "NY Committee on Open Government (free FOIL help)", url: "https://opengovernment.ny.gov/freedom-information-law" },
  };

  const NYC_COUNTIES = ["New York", "Kings", "Queens", "Bronx", "Richmond"];
  const isNYC = (county, town) => NYC_COUNTIES.includes(String(county || "").trim()) || /^new york( city)?$/i.test(String(town || "").trim());

  // ---------- facts from state data ----------

  /** NYSDOT roadway inventory attributes -> who owns the road. */
  function roadOwner(a) {
    a = a || {};
    const code = String(a.Owning_Jurisdiction || "").slice(0, 2);
    const muni = String(a.Owning_Muni_Name || "").trim();
    const region = String(a.DOT_Region_Number || "").trim();
    switch (code) {
      case "01": return { kind: "state", name: `New York State DOT${region ? ` (Region ${region})` : ""}`, region };
      case "02": return { kind: "county", name: `${String(a.County_Name || "").trim()} County`.trim() };
      case "03": return { kind: "town", name: muni ? `Town of ${muni}` : "your town", muni };
      case "04": return { kind: "city", name: muni ? `${muni} (city or village)` : "your city or village", muni };
      case "31": return { kind: "thruway", name: "New York State Thruway Authority" };
      default: return { kind: "other", name: "the road's owner (ask your town highway department)" };
    }
  }

  /** "US 4", "NY 5", "County Route 12", or "". */
  function routeLabel(a) {
    a = a || {};
    const v = String(a.Route_Display_Value || "").trim();
    const m = v.match(/^(US|NY|I)\s*(\d+\w*)$/i);
    if (m) return `${m[1].toUpperCase() === "I" ? "I-" : m[1].toUpperCase() + " Route "}${m[2]}`;
    if (a.County_Road_Number) return `County Route ${String(a.County_Road_Number).trim()}`;
    return v;
  }

  const titleCase = (s) => String(s || "").toLowerCase().replace(/\b([a-z])/g, (c) => c.toUpperCase())
    .replace(/\b(Us|Ny)\b/g, (x) => x.toUpperCase());

  /** Shortest distance (m) from point p {lat,lon} to esri polyline paths [[[x,y],...],...] in WGS84. */
  function distToPathsM(p, paths) {
    const kx = 111320 * Math.cos((p.lat * Math.PI) / 180), ky = 110540;
    let best = Infinity;
    for (const path of paths || []) {
      for (let i = 0; i + 1 < path.length; i++) {
        const ax = (path[i][0] - p.lon) * kx, ay = (path[i][1] - p.lat) * ky;
        const bx = (path[i + 1][0] - p.lon) * kx, by = (path[i + 1][1] - p.lat) * ky;
        const dx = bx - ax, dy = by - ay, len2 = dx * dx + dy * dy;
        const t = len2 ? Math.max(0, Math.min(1, -(ax * dx + ay * dy) / len2)) : 0;
        const d = Math.hypot(ax + t * dx, ay + t * dy);
        if (d < best) best = d;
      }
      if (path.length === 1) best = Math.min(best, Math.hypot((path[0][0] - p.lon) * kx, (path[0][1] - p.lat) * ky));
    }
    return best;
  }

  const WORDS = { street: "st", avenue: "ave", av: "ave", road: "rd", lane: "ln", la: "ln", drive: "dr", court: "ct", place: "pl", boulevard: "blvd", highway: "hwy", turnpike: "tpke", tpk: "tpke", terrace: "ter", circle: "cir", parkway: "pkwy", extension: "ext", square: "sq", trail: "trl", north: "n", south: "s", east: "e", west: "w", mount: "mt" };
  /** "South State Street" and "S STATE ST" give the same key. */
  function streetKey(s) {
    return String(s || "").toLowerCase().replace(/[^a-z0-9 ]/g, " ").split(/\s+/).filter(Boolean).map((w) => WORDS[w] || w).join(" ");
  }
  const TYPES = ["st", "ave", "rd", "ln", "dr", "ct", "pl", "blvd", "hwy", "tpke", "ter", "cir", "pkwy", "ext", "sq", "trl", "way", "row", "path", "loop", "run", "xing"];
  /** Same street? Exact once normalised, or equal when one record simply left the street type off
   *  ("EAST WASHINGTON" for East Washington Street). "Washington St" and "Washington Ave" stay different. */
  function sameStreet(a, b) {
    const ka = streetKey(a), kb = streetKey(b);
    if (!ka || !kb) return false;
    if (ka === kb) return true;
    const split = (k) => { const w = k.split(" "); return w.length > 1 && TYPES.includes(w[w.length - 1]) ? [w.slice(0, -1).join(" "), w[w.length - 1]] : [k, ""]; };
    const [ca, ta] = split(ka), [cb, tb] = split(kb);
    return ca === cb && (!ta || !tb);
  }
  const NOT_ROADS = ["Ramp", "Non-Mainline"]; // slip lanes, rest areas, paths

  /** Nearby road segments -> unique roads: [{ key, label, name, route, owner, distM, attrs, matched }].
   *  Sorted by distance, except that the road matching `street` (the address's own street, from the
   *  state address record) goes first: the nearest line on the map is often a side street or a spur. */
  function rankRoads(p, features, street) {
    const byKey = new Map();
    for (const f of features || []) {
      const a = f.attributes || {};
      if (NOT_ROADS.includes(a.Roadway_Type)) continue;
      const route = routeLabel(a);
      // Inventory names sometimes repeat the route numbers ("CHURCH AVE NY 50/NY 67"): drop that tail. "LA" is Lane.
      const name = titleCase(String(a.Roadway_Name || "").replace(/\s+((US|NY|I|CR|SR)[ -]?\d+\w*)(\s*\/\s*(US|NY|I|CR|SR)[ -]?\d+\w*)*\s*$/i, "").replace(/\sLA$/i, " LN"));
      if (!name && !route) continue;
      const key = `${name}|${route}`;
      const d = distToPathsM(p, (f.geometry && f.geometry.paths) || []);
      const cur = byKey.get(key);
      if (!cur || d < cur.distM) {
        byKey.set(key, { key, name, route, label: route && name ? `${name} (${route})` : route || name, owner: roadOwner(a), distM: d, attrs: a });
      }
    }
    let list = [...byKey.values()];
    // The same route recorded twice along one line, once with its street name: keep the named one.
    list = list.filter((r) => r.name || !list.some((o) => o.name && o.route === r.route && o.distM <= r.distM + 15));
    list.sort((x, y) => x.distM - y.distM);
    const want = streetKey(street);
    if (want) {
      const proper = String(street).trim();
      let i = list.findIndex((r) => r.name && streetKey(r.name) === want);
      if (i < 0) i = list.findIndex((r) => r.name && sameStreet(r.name, street));
      let m = null;
      if (i >= 0) m = list.splice(i, 1)[0];
      else if (list.length && !list[0].name && list[0].distM <= 60) m = list.shift(); // a numbered route with no street name on record
      if (m) {
        m.name = proper; m.label = m.route ? `${proper} (${m.route})` : proper; m.matched = true;
        list.unshift(m);
      }
    }
    return list;
  }

  /** Fallback when no address record is near: the road inventory also knows the municipality and county. */
  function placeFromRoad(a) {
    a = a || {};
    const county = String(a.County_Name || "").trim();
    const muni = String(a.Located_Muni_Name || "").trim();
    const type = String(a.Located_Muni_Type || "").trim().toLowerCase();
    const nyc = isNYC(county, "");
    return {
      county, nyc,
      municipality: nyc ? "New York City" : type === "village" ? "" : muni, // a village record doesn't say which town it's in
      municipalityType: nyc || type === "city" ? "City" : "Town",
      village: !nyc && type === "village" ? muni : "",
      street: "",
    };
  }

  /** NY address point attributes -> municipality facts. MunicipalityType: 1 city, 2 town, 3 village. */
  function placeFacts(a) {
    a = a || {};
    const county = String(a.CountyName || "").trim();
    const cityTown = String(a.CityTownName || "").trim();
    const inc = String(a.IncorporatedMunicipality || "").trim();
    const type = String(a.MunicipalityType || "");
    const nyc = isNYC(county, cityTown);
    return {
      county,
      nyc,
      municipality: nyc ? "New York City" : cityTown,
      municipalityType: nyc ? "City" : type === "1" ? "City" : "Town",
      village: !nyc && type === "3" && inc ? inc : "",
      street: String(a.AddressLabel || "").trim(),
    };
  }

  /** Common provider display names -> the legal names franchise documents use. */
  const LEGAL = [
    [/^spectrum|charter/i, "Charter Communications (Spectrum)"],
    [/^verizon/i, "Verizon New York Inc."],
    [/^slic/i, "SLIC Network Solutions Inc."],
    [/^optimum|altice|cablevision/i, "Altice USA (Optimum)"],
    [/^frontier/i, "Frontier Communications"],
    [/^greenlight/i, "Greenlight Networks"],
    [/^astound|^rcn/i, "Astound Broadband (RCN)"],
  ];
  function legalName(display) {
    const s = String(display || "").trim();
    for (const [re, name] of LEGAL) if (re.test(s)) return name;
    return s;
  }
  /** Wired companies at/near an address (no satellite/wireless: those don't hold cable franchises). */
  function franchiseCompanies(rows) {
    const out = [];
    for (const r of rows || []) {
      if (!["fiber", "cable", "dsl"].includes(r.tech)) continue;
      const n = legalName(r.providerName || r.name);
      if (n && !out.includes(n)) out.push(n);
    }
    // Verizon is the phone company (and shares the poles) in most of the state, but not where another one is.
    const otherPhone = /frontier|windstream|kinetic|consolidated comm|\btds\b/i;
    if (!out.some((n) => /^Verizon/.test(n)) && !out.some((n) => otherPhone.test(n))) out.push("Verizon New York Inc.");
    return out;
  }

  // ---------- letters ----------

  const blank = (v, label) => (String(v || "").trim() ? String(v).trim() : `[${label}]`);
  const listText = (arr) => {
    const a = (arr || []).map((s) => String(s).trim()).filter(Boolean);
    if (!a.length) return "[COMPANY NAMES]";
    if (a.length === 1) return a[0];
    return `${a.slice(0, -1).join(", ")}, and ${a[a.length - 1]}`;
  };
  function defaultSince(now) {
    const y = (now || new Date()).getFullYear() - 2;
    return `January 1, ${y}`;
  }

  function signature(f) {
    return [
      "Thank you,",
      blank(f.name, "YOUR NAME"),
      blank(f.mail, "YOUR MAILING ADDRESS"),
      `${blank(f.email, "YOUR EMAIL")} · ${blank(f.phone, "YOUR PHONE")}`,
    ].join("\n");
  }
  const FOIL = "Under the New York Freedom of Information Law (Public Officers Law, Article 6), I request copies of";
  const CLOSE = "I prefer electronic copies by email. If any part of this request is denied, please cite the specific exemption and release the remaining records. If fees will exceed $25, please contact me before processing.";

  /** Build the set of requests for these facts. Each: { id, title, to, why, how: [{label,url}], subject, body }. */
  function buildRequests(f) {
    f = Object.assign({ companies: [], owner: { kind: "other" } }, f || {});
    const road = blank(f.road, "ROAD NAME / ROUTE");
    const muniName = blank(f.municipality, "YOUR TOWN OR CITY");
    const muniType = f.municipalityType === "City" ? "City" : "Town";
    const county = blank(f.county, "COUNTY");
    const since = blank(f.since, "START DATE");
    const between = String(f.between || "").trim();
    const where = `${road} in the ${muniType} of ${muniName}${f.village ? ` (including the Village of ${f.village})` : ""}, ${county} County${between ? `, between ${between}` : ""}`;
    const companies = listText(f.companies);
    const reqs = [];
    const owner = f.owner || { kind: "other" };

    // 1. Road owner (state / county / thruway). Town/city/village roads fold into the clerk request.
    if (!f.nyc && ["state", "county", "thruway", "other"].includes(owner.kind)) {
      const agency = owner.kind === "state" ? `New York State Department of Transportation${owner.region ? `, Region ${owner.region}` : ""}`
        : owner.kind === "county" ? `${county} County (Department of Public Works / Highway Department)`
        : owner.kind === "thruway" ? "New York State Thruway Authority" : "[AGENCY THAT OWNS THE ROAD]";
      const how = owner.kind === "state" ? [PORTALS.nysdot] : owner.kind === "thruway" ? [PORTALS.stateList] : owner.kind === "county" ? [{ label: `Search "${county} County NY FOIL" for the county's request portal or Records Access Officer`, url: "" }] : [];
      reqs.push({
        id: "road", title: "Who owns your road", to: agency, how,
        why: "Anyone putting cable or fiber along a road needs a permit from whoever owns it. Permits show who built, where, and when.",
        subject: `FOIL request: telecommunications permits, ${road}, ${muniName}, ${county} County`,
        body: [
          `To the Records Access Officer, ${agency}:`,
          "",
          `${FOIL} the following records for ${where}:`,
          "",
          `1. All highway work permits, use-and-occupancy permits, or road-opening permits issued, or applications received, since ${since} for the installation, attachment, or relocation of telecommunications facilities (fiber optic cable, coaxial cable, conduit, or related equipment) along this road. Please include the applicant name, dates, permit numbers, and any scope of work, plans, or drawings attached.`,
          `2. Any records identifying fiber optic cable or conduit owned or operated by your agency along this road (for example traffic-signal, camera, or communications fiber), including maps or as-built drawings.`,
          "3. Any agreements allowing private parties to use or lease that agency-owned fiber or conduit.",
          "",
          CLOSE,
          "",
          signature(f),
        ].join("\n"),
      });
    }

    if (f.nyc) {
      reqs.push({
        id: "nyc", title: "New York City", to: "NYC Office of Technology and Innovation (franchises) and NYC Department of Transportation (street permits)",
        how: [PORTALS.nyc],
        why: "In New York City, the city grants cable franchises and NYC DOT issues street-opening permits. Submit one request to each agency through OpenRecords.",
        subject: `FOIL request: cable franchises and telecom street permits, ${road}`,
        body: [
          "To the Records Access Officer:",
          "",
          `${FOIL} the following records for ${road}, ${county} County (New York City):`,
          "",
          `1. [Office of Technology and Innovation] The current cable television franchise agreements with ${companies}, including any service-area maps, build-out schedules, and line-extension provisions.`,
          `2. [Department of Transportation] Street-opening and other permits issued since ${since} for telecommunications or fiber optic work on ${road}, including applicant names and any plans or drawings.`,
          "3. Any maps or records showing fiber optic cable or conduit, city-owned or private, along that street.",
          "",
          CLOSE,
          "",
          signature(f),
        ].join("\n"),
      });
    } else {
      const villageRoad = owner.kind === "city" && !!f.village; // "city or village" street inside a village: the village's
      const roadIsLocal = ["town", "city"].includes(owner.kind) && !villageRoad;
      reqs.push({
        id: "clerk", title: `${muniType} clerk`, to: `${muniType} Clerk (Records Access Officer), ${muniType} of ${muniName}`,
        how: [{ label: `Look for "FOIL" on the ${muniType.toLowerCase()} website, or email the clerk`, url: "" }],
        why: "Your town or city grants cable franchises. Franchise agreements often include build-out maps and a rule that the company must extend service once there are enough homes per mile.",
        subject: `FOIL request: cable franchise agreements and telecom permits, ${road}`,
        body: [
          "To the Records Access Officer:",
          "",
          `${FOIL} the following records held by the ${muniType} of ${muniName}:`,
          "",
          `1. The current cable television franchise agreements between the ${muniType} and ${companies}, including any service-area maps, build-out schedules, and line-extension (homes-per-mile) provisions, plus any amendments or renewals.`,
          `2. Any road-opening, right-of-way, or building permits issued since ${since} for telecommunications or fiber optic work on or along ${road}${roadIsLocal ? ", which I understand is maintained by the " + muniType : ""}, including the applicant and any plans or drawings.`,
          `3. ${muniType === "City" ? "City Council" : "Town Board"} minutes, resolutions, or correspondence since ${since} concerning broadband or fiber expansion, the companies listed above, or the ConnectALL program.`,
          `4. Any maps or records showing fiber optic cable or conduit, municipal or private, along ${road}.`,
          "",
          CLOSE,
          "",
          `I'm a resident trying to get fiber internet service extended to my area. If it's easier to talk it through, feel free to call me.`,
          "",
          signature(f),
        ].join("\n"),
      });

      if (f.village) {
        reqs.push({
          id: "village", title: "Village clerk", to: `Village Clerk (Records Access Officer), Village of ${f.village}`,
          how: [{ label: "Look for \"FOIL\" on the village website, or email the village clerk", url: "" }],
          why: "Villages grant their own cable franchises and road permits, separate from the town around them.",
          subject: `FOIL request: cable franchise agreements and telecom permits, ${road}`,
          body: [
            "To the Records Access Officer:",
            "",
            `${FOIL} the following records held by the Village of ${f.village}:`,
            "",
            `1. The current cable television franchise agreements with ${companies}, including service-area maps, build-out schedules, and line-extension provisions.`,
            `2. Road-opening, right-of-way, or permit records since ${since} for telecommunications or fiber optic work on ${road} within the Village${villageRoad ? ", which I understand is maintained by the Village" : ""}, including applicant names and any plans or drawings.`,
            "3. Any maps or records showing fiber optic cable or conduit, municipal or private, along that road.",
            "",
            `${CLOSE} If any of these records are held by the ${muniType} of ${muniName} rather than the Village, I'd appreciate a pointer to the right office.`,
            "",
            signature(f),
          ].join("\n"),
        });
      }

      reqs.push({
        id: "county", title: "County", to: `${county} County Records Access Officer`,
        how: [{ label: `Search "${county} County NY FOIL"; most counties have an online request portal`, url: "" }],
        why: "Counties often run their own fiber (911, sheriff, highway sites) and commission broadband studies with coverage maps.",
        subject: `FOIL request: county-owned fiber and broadband study records, ${muniName} area`,
        body: [
          "To the Records Access Officer:",
          "",
          `${FOIL}:`,
          "",
          `1. Maps or records showing fiber optic cable or conduit owned or leased by ${county} County (for example public safety, 911, sheriff, highway, or IT network links) in the ${muniType} of ${muniName}, particularly along ${road}.`,
          `2. Any broadband studies, feasibility reports, or coverage maps commissioned or received by the County since ${since}, including any showing provider fiber locations or unserved areas in ${muniName}.`,
          "3. Any agreements, policies, or applications concerning leasing or sharing County-owned fiber or conduit with private parties.",
          "",
          CLOSE,
          "",
          signature(f),
        ].join("\n"),
      });
    }

    reqs.push({
      id: "dps", title: "NY Department of Public Service", to: "New York State Department of Public Service, Records Access Officer",
      how: [PORTALS.dps, PORTALS.dpsDocs],
      why: "The state keeps copies of cable franchise filings (often with service-area maps) and records of pole-attachment disputes. Search the public document system first; request what isn't posted.",
      subject: `FOIL request: ${f.nyc ? "New York City" : muniName} cable franchise filings and pole attachment records`,
      body: [
        "To the Records Access Officer:",
        "",
        `${FOIL} the following records for ${f.nyc ? "New York City" : `the ${muniType} of ${muniName}${f.village ? ` and the Village of ${f.village}` : ""}`}, ${county} County:`,
        "",
        `1. Petitions, orders, and exhibits (including service-area maps and build-out schedules) for cable television franchises or certificates of confirmation held by ${companies}, to the extent they are not already posted on the DPS document system.`,
        `2. Any pole attachment complaints, disputes, or make-ready records involving telecommunications attachments to utility poles along ${road} since ${since}.`,
        "3. The line-extension requirements (homes-per-mile density threshold) that apply to cable franchisees in this municipality, if documented in the franchise orders.",
        "",
        "If records are already public online, a link is fine. " + CLOSE,
        "",
        signature(f),
      ].join("\n"),
    });

    return reqs;
  }

  function appealLetter(f) {
    return [
      "To the FOIL Appeals Officer:",
      "",
      "I appeal the denial of my Freedom of Information Law request dated [DATE] (reference [NUMBER]), which sought [SHORT DESCRIPTION]. [If an exemption was cited: The exemption cited, [EXEMPTION], does not apply to these records (for example permit applications and franchise agreements) because ___.] [If there was no response: My request was not acknowledged within five business days, which is treated as a denial.]",
      "",
      "Please release the records, or the non-exempt portions of them.",
      "",
      signature(f),
    ].join("\n");
  }

  /** Every [BRACKET] still left in the text (for "fill these in" hints). */
  function blanksIn(text) {
    return [...new Set((String(text).match(/\[[A-Z][A-Z0-9 /'.,-]+\]/g) || []))];
  }

  /** Plain-text bundle of all letters, for download. */
  function toText(reqs, f) {
    const parts = ["New York public-records requests: where fiber and cable run", `Prepared ${new Date().toISOString().slice(0, 10)} with Fiber Finder`, ""];
    reqs.forEach((r, i) => {
      parts.push("=".repeat(70), `${i + 1}. ${r.title.toUpperCase()}`, `To: ${r.to}`);
      for (const h of r.how) parts.push(`How: ${h.label}${h.url ? ` ${h.url}` : ""}`);
      parts.push(`Subject: ${r.subject}`, "", r.body, "");
    });
    parts.push("=".repeat(70), "IF YOU'RE DENIED (appeal within 30 days)", "", appealLetter(f), "");
    return parts.join("\n");
  }

  FF.foil = { PORTALS, isNYC, roadOwner, routeLabel, distToPathsM, streetKey, sameStreet, rankRoads, placeFacts, placeFromRoad, legalName, franchiseCompanies, defaultSince, buildRequests, appealLetter, blanksIn, toText };
})(globalThis.FF = globalThis.FF || {});
