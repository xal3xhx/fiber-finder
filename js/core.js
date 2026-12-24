/* Fiber Finder: pure helpers (no DOM, no network). Loaded as a classic script so the
   page also works when opened straight from disk (file://), where ES modules are blocked. */
(function (FF) {
  "use strict";

  // ---------- distance ----------
  const M_PER_MI = 1609.344;
  function haversineM(a, b) {
    const R = 6371008.8, rad = Math.PI / 180;
    const dLat = (b.lat - a.lat) * rad, dLon = (b.lon - a.lon) * rad;
    const h = Math.sin(dLat / 2) ** 2 + Math.cos(a.lat * rad) * Math.cos(b.lat * rad) * Math.sin(dLon / 2) ** 2;
    return 2 * R * Math.asin(Math.min(1, Math.sqrt(h)));
  }
  const toMi = (m) => m / M_PER_MI;
  const fmtMi = (mi) => (mi == null ? "?" : mi < 0.1 ? "under 0.1 mi" : `${mi < 10 ? mi.toFixed(1) : Math.round(mi)} mi`);
  const pointKey = (p) => `${(+p.lat).toFixed(5)},${(+p.lon).toFixed(5)}`;

  // ---------- technology ----------
  const TECH_LABEL = { fiber: "Fiber", cable: "Cable", dsl: "DSL", wireless: "Wireless", satellite: "Satellite", other: "Other" };
  const TECH_RANK = { fiber: 0, cable: 1, dsl: 2, wireless: 3, satellite: 4, other: 5 };
  function techFromState(code) {
    switch (String(code || "").toUpperCase()) {
      case "FIBER": return "fiber";
      case "COAX": return "cable";
      case "DSL": return "dsl";
      case "WIRELESS": return "wireless";
      case "SATELLITE": return "satellite";
      default: return "other";
    }
  }
  function techFromFcc(code) {
    const c = Number(code);
    if (c === 50) return "fiber";
    if (c === 40) return "cable";
    if (c >= 10 && c < 40) return "dsl";
    if (c === 60 || c === 61) return "satellite";
    if (c >= 70 && c < 80) return "wireless";
    return "other";
  }

  // ---------- provider names ----------
  const SUFFIX = /\b(inc|llc|l\.l\.c|corp|corporation|co|company|networks?|communications?|telecom(munications)?|holdings?|services?|of new york|ny)\b/g;
  function normName(s) {
    return String(s || "").toLowerCase().replace(/&/g, " and ").replace(SUFFIX, " ").replace(/[^a-z0-9]+/g, "");
  }
  /** Matcher over the provider directory. An entry belongs to a company and may be
   *  limited to some technologies (Verizon Fios = fiber, Verizon 5G Home = wireless). */
  function makeDirectory(data) {
    const entries = (data && data.providers) || [];
    const byAlias = new Map();
    for (const e of entries) {
      for (const a of [e.name, ...(e.aliases || [])]) {
        const k = normName(a);
        if (!k) continue;
        if (!byAlias.has(k)) byAlias.set(k, []);
        byAlias.get(k).push(e);
      }
    }
    function candidates(name) {
      const k = normName(name);
      if (!k) return [];
      if (byAlias.has(k)) return byAlias.get(k);
      for (const [alias, list] of byAlias) {
        if (k.length >= 4 && alias.length >= 4 && (alias.startsWith(k) || k.startsWith(alias))) return list;
      }
      return [];
    }
    function match(name, tech) {
      const list = candidates(name);
      return list.find((e) => !e.techs || e.techs.includes(tech)) || null;
    }
    function companyKey(name) {
      const list = candidates(name);
      return list.length ? list[0].company || list[0].id : normName(name);
    }
    function displayName(name, tech) {
      const e = match(name, tech);
      if (e) return e.name;
      const list = candidates(name);
      return list.length ? list[0].company_name || list[0].name : String(name || "Unknown provider");
    }
    function priceFrom(name, tech) {
      const e = match(name, tech);
      if (!e || !e.plans || !e.plans.length) return null;
      const priced = (p) => p.regular_monthly != null || p.promo_monthly != null;
      const exact = (p) => p.technology === tech || (tech === "wireless" && /wireless|cellular/.test(p.technology || ""));
      // Prefer plans tagged with this technology; untagged plans only when none are tagged.
      let usable = e.plans.filter((p) => exact(p) && priced(p));
      if (!usable.length) usable = e.plans.filter((p) => !p.technology && priced(p));
      if (!usable.length) return null;
      const cost = (p) => p.regular_monthly ?? p.promo_monthly;
      usable.sort((a, b) => cost(a) - cost(b));
      const p = usable[0];
      const gig = usable.find((x) => x.down_mbps >= 900 && x.down_mbps < 2000);
      return { regular: p.regular_monthly ?? null, promo: p.promo_monthly ?? null, promo_note: p.promo_note || "", plan: p, gig: gig && gig !== p ? gig : null };
    }
    return { entries, match, companyKey, displayName, priceFrom, get: (id) => entries.find((e) => e.id === id) || null };
  }

  // ---------- speed tests ----------
  /** A tile "looks like fiber" when people there measure a big, near-symmetric upload:
   *  cable and wireless uploads are usually 5-20% of download. */
  function fiberLike(t) {
    return t.up != null && t.down != null && t.up >= 100 && t.up >= 0.5 * t.down;
  }
  /** Summarize speed tiles around origin: nearest fiber-like tiles + overall upload picture. */
  function summarizeSpeeds(origin, tiles) {
    const withD = tiles.map((t) => ({ ...t, straightMi: toMi(haversineM(origin, t)) })).sort((a, b) => a.straightMi - b.straightMi);
    const fiber = withD.filter(fiberLike);
    const near = withD.filter((t) => t.straightMi <= 1);
    const maxUpNear = near.reduce((m, t) => Math.max(m, t.up), 0);
    return { tiles: withD, fiber, nearCount: near.length, maxUpNear };
  }

  // ---------- search rings ----------
  const RINGS = [1, 2, 5], FAR_RING = 10;
  /** Rings still to scan. Default search stops at 5 mi; "Search farther" adds 10 mi. */
  function ringPlan(searchedMi, farther) {
    const plan = farther ? [...RINGS, FAR_RING] : RINGS;
    return plan.filter((mi) => mi > (searchedMi || 0));
  }
  /** Inner edge of a ring = the previous ring's radius (0 for the first). */
  function ringInner(mi) {
    const all = [...RINGS, FAR_RING];
    const i = all.indexOf(mi);
    return i > 0 ? all[i - 1] : 0;
  }
  /** Add only points not already collected (same polygon/area and same provider). */
  function mergePoints(existing, incoming, keyOf) {
    const have = new Set(existing.map(keyOf));
    let added = 0;
    for (const p of incoming) { const k = keyOf(p); if (!have.has(k)) { have.add(k); existing.push(p); added++; } }
    return added;
  }

  // ---------- nearest by road ----------
  /** One representative per ~cellM grid cell (the one closest to origin). Road distances inside
   *  a cell differ by at most ~cellM, and it cuts routing requests by 5-10x in dense towns. */
  function thin(origin, list, cellM) {
    const dLat = cellM / 111320, dLon = cellM / (111320 * Math.cos((origin.lat * Math.PI) / 180));
    const cells = new Map();
    for (const p of list) {
      const k = `${Math.floor(p.lat / dLat)}:${Math.floor(p.lon / dLon)}`;
      const cur = cells.get(k);
      if (!cur || p.straightM < cur.straightM) cells.set(k, p);
    }
    return [...cells.values()].sort((a, b) => a.straightM - b.straightM);
  }

  /** Per provider, find the point closest BY ROAD. Exact, not a fixed shortlist: points are
   *  routed in batches in straight-line order, and we stop once the next point's straight-line
   *  distance already exceeds the best road distance (road distance is never shorter).
   *  routeTable(origin, points) -> Promise<Array<metres|null>>; throws if the router is down.
   *  Returns { results, mode: "road" | "straight" }. A result has capped=true when the batch
   *  limit stopped the search before it was provably exact. */
  async function computeNearest(origin, points, routed, routeTable, opts) {
    const o = Object.assign({ cellM: 150, batch: 99, maxBatches: 12 }, opts || {});
    const groups = new Map();
    for (const p of points) {
      if (p.straightM == null) p.straightM = haversineM(origin, p);
      if (!groups.has(p.providerKey)) groups.set(p.providerKey, []);
      groups.get(p.providerKey).push(p);
    }
    let mode = o.routerDown ? "straight" : "road";
    const results = [];
    for (const [key, list] of groups) {
      const cand = thin(origin, list, o.cellM);
      let best = null, batches = 0, i = 0, capped = false;
      while (mode === "road" && i < cand.length) {
        if (best && cand[i].straightM > best.roadM) break; // provably done
        if (batches >= o.maxBatches) { capped = true; break; }
        const chunk = cand.slice(i, i + o.batch);
        const todo = chunk.filter((p) => !routed.has(pointKey(p)));
        if (todo.length) {
          try {
            const d = await routeTable(origin, todo);
            todo.forEach((p, j) => routed.set(pointKey(p), d[j] == null ? null : d[j]));
            batches++;
          } catch (e) {
            mode = "straight";
            break;
          }
        }
        for (const p of chunk) {
          const r = routed.get(pointKey(p));
          if (r != null && (!best || r < best.roadM)) best = { point: p, roadM: r };
        }
        i += o.batch;
      }
      const pt = best ? best.point : cand[0];
      results.push({
        providerKey: key, providerName: pt.providerName, point: pt,
        roadMi: best ? toMi(best.roadM) : null, straightMi: toMi(pt.straightM),
        down: pt.down, up: pt.up, checked: Math.min(i, cand.length), capped,
      });
    }
    if (mode === "straight") {
      // Every provider on the same basis once the router fails.
      for (const r of results) {
        const s = groups.get(r.providerKey).reduce((a, b) => (b.straightM < a.straightM ? b : a));
        Object.assign(r, { point: s, roadMi: null, straightMi: toMi(s.straightM), providerName: s.providerName, down: s.down, up: s.up, capped: false });
      }
    }
    results.sort((a, b) => (a.roadMi ?? a.straightMi) - (b.roadMi ?? b.straightMi));
    return { results, mode };
  }

  /** Road distance >= straight-line distance, so a road result inside the searched radius
   *  is the true nearest. Beyond it, a closer one may sit outside what we scanned. */
  function mayHaveCloser(result, searchedMi) {
    return (result.roadMi ?? result.straightMi) > searchedMi;
  }

  // ---------- disagreement (State vs FCC) ----------
  /** stateRows/fccRows: [{providerKey, providerName, tech, offered?, total?}] */
  function findDisagreements(stateRows, fccRows) {
    const stateTechs = new Map();
    for (const r of stateRows) {
      if (!stateTechs.has(r.providerKey)) stateTechs.set(r.providerKey, new Set());
      stateTechs.get(r.providerKey).add(r.tech);
    }
    const out = [];
    for (const r of fccRows) {
      if (!r.offered) continue;
      if (r.tech === "satellite") continue;
      const st = stateTechs.get(r.providerKey);
      if (st && st.has(r.tech)) continue;
      out.push({
        providerKey: r.providerKey, providerName: r.providerName, fccTech: r.tech,
        fccOffered: r.offered, fccTotal: r.total,
        stateTechs: st ? [...st].sort((a, b) => TECH_RANK[a] - TECH_RANK[b]) : [],
      });
    }
    out.sort((a, b) => TECH_RANK[a.fccTech] - TECH_RANK[b.fccTech]);
    return out;
  }

  // ---------- route summary ----------
  const ABBR = [[/\bRoad\b/g, "Rd"], [/\bStreet\b/g, "St"], [/\bAvenue\b/g, "Ave"], [/\bDrive\b/g, "Dr"], [/\bLane\b/g, "Ln"], [/\bCourt\b/g, "Ct"], [/\bBoulevard\b/g, "Blvd"], [/\bHighway\b/g, "Hwy"], [/\bPlace\b/g, "Pl"]];
  const abbrev = (s) => ABBR.reduce((t, [re, r]) => t.replace(re, r), s || "");
  function summarizeRoute(steps) {
    const merged = [];
    for (const s of steps || []) {
      const name = abbrev(s.name || "").trim();
      if (!name) { if (merged.length) merged[merged.length - 1].m += s.distance; continue; }
      const last = merged[merged.length - 1];
      if (last && last.name === name) last.m += s.distance;
      else merged.push({ name, m: s.distance });
    }
    const legs = merged.filter((x) => x.m >= 80);
    if (!legs.length) return "";
    if (legs.length === 1) return `Straight along ${legs[0].name}`;
    return legs.map((x) => `${x.name} ${toMi(x.m).toFixed(1)} mi`).join(" → ");
  }

  // ---------- markdown ----------
  const money = (n) => (Number.isInteger(n) ? `$${n}` : `$${n.toFixed(2)}`);
  function priceText(price) {
    if (!price) return "Price not on file";
    if (price.regular != null) return `${money(price.regular)}/mo`;
    if (price.promo != null) return `${money(price.promo)}/mo (${price.promo_note || "promo"})`;
    return "Price not on file";
  }
  const md = (s) => String(s == null ? "" : s).replace(/\|/g, "\\|").replace(/\r?\n/g, " ");
  function toMarkdown(model) {
    const L = [];
    L.push(`## Fiber Finder results: ${md(model.address)}`, "");
    L.push(`Source: ${md(model.sourceLabel)} (${md(model.dataDate) || "date unknown"}). ${model.areaLevel ? "This data covers the surrounding area, not this exact address." : "Checked for this exact address."}`, "");
    L.push(`### Who serves this ${model.areaLevel ? "area" : "address"}`, "", `| Company | Type | ${model.areaLevel ? "Homes served" : "Speed (Mbps down / up)"} | Phone | Price from |`, "|---|---|---|---|---|");
    for (const r of model.atAddress) {
      const speed = r.down != null ? `${r.down} / ${r.up ?? "?"}` : r.offered != null ? `${r.offered} of ${r.total} homes in the area` : "";
      L.push(`| ${md(r.providerName)} | ${TECH_LABEL[r.tech]} | ${speed} | ${md(r.phone)} | ${md(priceText(r.price))} |`);
    }
    L.push("", `### Nearest fiber (searched ${model.searchedMi} mi, ${model.mode === "road" ? "driving distance" : "straight-line distance"})`, "");
    if (model.incomplete) L.push(`> Part of the search didn't finish (the map service didn't answer), so this is only complete within ${model.searchedMi} mi.`, "");
    L.push("| Company | Distance | Nearest fiber location | Route |", "|---|---|---|---|");
    if (!model.nearest.length) L.push(`| None found | | within ${model.searchedMi} mi | |`);
    for (const n of model.nearest) {
      const d = n.atAddress ? "At this address" : n.roadMi != null ? `${n.roadMi.toFixed(1)} mi by road` : `${n.straightMi.toFixed(1)} mi straight-line`;
      L.push(`| ${md(n.providerName)} | ${d} | ${md(n.placeLabel || `${n.point.lat.toFixed(4)}, ${n.point.lon.toFixed(4)}`)} | ${md(n.route)} |`);
    }
    if (model.disagreements && model.disagreements.length) {
      L.push("", "### Where the FCC and state maps disagree", "");
      for (const d of model.disagreements) {
        L.push(`- ${md(d.providerName)}: FCC map says ${TECH_LABEL[d.fccTech]} (${d.fccOffered} of ${d.fccTotal} homes in the area); state map says ${d.stateTechs.length ? d.stateTechs.map((t) => TECH_LABEL[t]).join(", ") : "not offered"} at this address.`);
      }
    }
    L.push("", `_Generated ${model.generated} with Fiber Finder._`);
    return L.join("\n");
  }

  FF.core = { fiberLike, summarizeSpeeds, RINGS, FAR_RING, ringPlan, ringInner, mergePoints, M_PER_MI, haversineM, toMi, fmtMi, pointKey, TECH_LABEL, TECH_RANK, techFromState, techFromFcc, normName, makeDirectory, money, computeNearest, mayHaveCloser, findDisagreements, summarizeRoute, abbrev, priceText, toMarkdown };
})(globalThis.FF = globalThis.FF || {});
