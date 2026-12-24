/* Fiber Finder: page logic (DOM + orchestration). */
(function (FF) {
  "use strict";
  const C = FF.core, API = FF.api;
  const VERSION = "1.2.0";
  const PALETTE = ["#A78BFA", "#F472B6", "#4DD0E1", "#FFA726", "#34D399", "#F87171", "#FACC15", "#60A5FA", "#C084FC", "#FB923C"];
  const $ = (id) => document.getElementById(id);
  const esc = (s) => String(s == null ? "" : s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const DIR = C.makeDirectory(FF.providersData);
  /** Write HTML only when it changed (keeps screen readers quiet and avoids layout churn). */
  const setHTML = (el, html) => { if (typeof el === "string") el = $(el); if (el._h !== html) { el.innerHTML = html; el._h = html; } };
  const num = (v) => esc(v == null ? "?" : v);
  const plural = (n, word) => `${num(n)} ${word}${Number(n) === 1 ? "" : "s"}`;
  /** 10000 → "10 Gbps", 1024 → "1,024 Mbps" */
  const speedTxt = (down, up) => {
    const f = (v) => (v >= 2000 && v % 1000 === 0 ? `${v / 1000} G` : Number(v).toLocaleString("en-US"));
    const unit = down >= 2000 && down % 1000 === 0 && up >= 2000 && up % 1000 === 0 ? "bps" : " Mbps";
    return unit === "bps" ? `${f(down)} / ${f(up)}bps` : `${f(down)} / ${f(up)} Mbps`;
  };

  let run = null;       // current search state
  let runId = 0;        // guards against a stale search writing into a new one
  let map = null, layer = null;

  // ---------------- type-ahead ----------------
  const SUG = { list: [], active: -1, timer: 0, ctl: null, seq: 0, lastQ: "" };
  const qEl = $("q"), sugEl = $("sugg");
  /** Bold the parts of a suggestion that match what was typed. */
  function highlight(label, q) {
    const words = q.toLowerCase().split(/[\s,]+/).filter((w) => w.length > 0);
    return esc(label).replace(/[^\s,]+/g, (tok) => {
      const lo = tok.toLowerCase();
      const w = words.find((w) => lo.startsWith(w));
      return w ? `<mark>${tok.slice(0, w.length)}</mark>${tok.slice(w.length)}` : tok;
    });
  }
  function closeSug() {
    sugEl.hidden = true; sugEl.innerHTML = ""; SUG.list = []; SUG.active = -1;
    qEl.setAttribute("aria-expanded", "false"); qEl.removeAttribute("aria-activedescendant");
  }
  function setActive(i) {
    SUG.active = i;
    sugEl.querySelectorAll("li[role=option]").forEach((li, k) => li.setAttribute("aria-selected", String(k === i)));
    if (i >= 0) { qEl.setAttribute("aria-activedescendant", "sug-" + i); const li = $("sug-" + i); if (li) li.scrollIntoView({ block: "nearest" }); }
    else qEl.removeAttribute("aria-activedescendant");
  }
  function showSug(list, q, note) {
    SUG.list = list; SUG.active = -1;
    if (!list.length && !note) { closeSug(); return; }
    sugEl.innerHTML = list.map((c, i) => {
      const [l1, ...rest] = c.label.split(", ");
      return `<li id="sug-${i}" role="option" aria-selected="false" data-i="${i}">${highlight(l1, q)}<span class="s2">${highlight(rest.join(", "), q)}</span></li>`;
    }).join("") + (note ? `<li class="note" role="presentation">${esc(note)}</li>` : "");
    sugEl.hidden = false; qEl.setAttribute("aria-expanded", "true");
    $("suggLive").textContent = list.length ? `${list.length} suggestion${list.length > 1 ? "s" : ""}` : "";
  }
  function pickSug(i) {
    const c = SUG.list[i];
    if (!c) return;
    qEl.value = c.label; SUG.lastQ = c.label;
    closeSug();
    if (SUG.ctl) SUG.ctl.abort();
    clearTimeout(SUG.timer);
    $("choices").hidden = true;
    if (c.exact) { start(c, [c]); return; }
    // a street without a house number: put the cursor at the front so they can type it
    qEl.value = " " + c.label; qEl.focus(); qEl.setSelectionRange(0, 0);
    showSug([], "", "Add your house number at the start, then pick your address.");
  }
  qEl.addEventListener("input", () => {
    const q = qEl.value.trim();
    clearTimeout(SUG.timer);
    if (SUG.ctl) SUG.ctl.abort();
    if (q.length < 4 || !/[a-z]{2}/i.test(q)) { closeSug(); return; }
    SUG.timer = setTimeout(async () => {
      const seq = ++SUG.seq, ctl = new AbortController();
      SUG.ctl = ctl;
      try {
        const list = await API.suggest(q, ctl.signal, 5);
        if (seq !== SUG.seq || qEl.value.trim() !== q || document.activeElement !== qEl) return;
        SUG.lastQ = q;
        showSug(list, q, list.length ? "" : "No matches yet; keep typing, or press Enter to search.");
      } catch (e) {
        if (e.name !== "AbortError" && seq === SUG.seq) closeSug(); // suggestions are optional; Enter still works
      }
    }, 250);
  });
  qEl.addEventListener("keydown", (e) => {
    const n = SUG.list.length;
    if (e.key === "ArrowDown") {
      if (sugEl.hidden && n) { sugEl.hidden = false; qEl.setAttribute("aria-expanded", "true"); }
      if (n) { e.preventDefault(); setActive((SUG.active + 1) % n); }
    } else if (e.key === "ArrowUp") {
      if (n) { e.preventDefault(); setActive(SUG.active <= 0 ? n - 1 : SUG.active - 1); }
    } else if (e.key === "Enter") {
      if (!sugEl.hidden && SUG.active >= 0) { e.preventDefault(); pickSug(SUG.active); }
      else closeSug(); // falls through to the normal search
    } else if (e.key === "Escape") {
      if (!sugEl.hidden) { e.preventDefault(); closeSug(); }
    } else if (e.key === "Tab") closeSug();
  });
  // pointerdown (not click) so the input doesn't blur first and close the list
  sugEl.addEventListener("pointerdown", (e) => {
    const li = e.target.closest("li[role=option]");
    if (!li) return;
    e.preventDefault();
    pickSug(+li.dataset.i);
  });
  qEl.addEventListener("blur", () => setTimeout(closeSug, 150));
  document.addEventListener("pointerdown", (e) => { if (!e.target.closest(".qwrap")) closeSug(); });

  // ---------------- search ----------------
  $("search").addEventListener("submit", async (ev) => {
    ev.preventDefault();
    const q = $("q").value.trim();
    if (!q) return;
    closeSug(); clearTimeout(SUG.timer); if (SUG.ctl) SUG.ctl.abort();
    const btn = ev.submitter || $("search").querySelector("button");
    btn.disabled = true; btn.textContent = "Looking up…";
    $("choices").hidden = true;
    try {
      const list = await API.geocode(q);
      if (!list.length) { showChoicesMsg("We couldn't find that address. Try adding the town and state, e.g. “12 Main St, Springfield, IL”."); return; }
      const exact = list.filter((c) => c.exact);
      if (exact.length === 1 || (exact.length && list[0].exact)) start(exact[0] || list[0], list);
      else showChoices(list);
    } catch (e) {
      showChoicesMsg("The address lookup service didn't answer. Please try again in a minute.");
    } finally {
      btn.disabled = false; btn.textContent = "Check my address";
    }
  });

  function showChoicesMsg(msg) { const el = $("choices"); el.innerHTML = `<p>${esc(msg)}</p>`; el.hidden = false; }
  function showChoices(list) {
    const el = $("choices");
    el.innerHTML = `<p>Which one did you mean?</p>` + list.map((c, i) =>
      `<button type="button" class="choice" data-i="${i}">${esc(c.label)}${c.exact ? "" : "<small>(street or area, not an exact house)</small>"}</button>`).join("");
    el.hidden = false;
    el.querySelectorAll(".choice").forEach((b) => b.addEventListener("click", () => { el.hidden = true; start(list[+b.dataset.i], list); }));
    const first = el.querySelector(".choice"); if (first) first.focus();
  }

  // ---------------- run a search ----------------
  function start(loc, alternatives, opts) {
    opts = opts || {};
    const id = ++runId;
    const isNY = loc.state === "NY";
    run = {
      id, loc, isNY, alternatives: alternatives || [],
      sources: isNY ? ["state", "fcc"] : ["fcc"],
      tab: isNY ? "state" : "fcc",
      routed: new Map(), bypass: !!opts.bypass,
      S: {}, ringStatus: {}, searchedMi: 0,
    };
    run.routerDown = false; run.enriching = false; run.fitted = -1;
    run.biz = isNY ? { points: [], nearest: [], coveredMi: 0, err: null, enriched: new Map(), mode: "road" } : null;
    run.speed = { status: "loading", data: null };
    for (const s of run.sources) run.S[s] = { at: null, atErr: null, points: [], nearest: [], mode: "road", ringErr: {}, coveredMi: 0, enriched: new Map() };
    location.hash = "a=" + encodeURIComponent(loc.label) + "&ll=" + loc.lat.toFixed(6) + "," + loc.lon.toFixed(6) + (loc.state ? "&st=" + loc.state : "");
    $("intro").hidden = true;
    $("results").hidden = false;
    $("picked").hidden = false;
    $("picked").innerHTML = `Showing results for <b>${esc(loc.label)}</b>` + (run.alternatives.length > 1 ? ` · <a href="#" id="notRight">not right?</a>` : "");
    const nr = $("notRight"); if (nr) nr.addEventListener("click", (e) => { e.preventDefault(); showChoices(run.alternatives); });
    $("tabsWrap").hidden = !isNY;
    document.querySelectorAll(".ny-only").forEach((el) => (el.hidden = !isNY));
    $("farther").hidden = true;
    initMap();
    const plan = C.ringPlan(0, false);
    run.ringStatus[plan[0]] = "run";
    render();
    loadAtAddress(id);
    loadSpeeds(id);
    scanRings(id, plan);
  }
  const alive = (id) => run && run.id === id;

  async function loadAtAddress(id) {
    const tasks = run.sources.map(async (src) => {
      const S = run.S[src];
      try {
        S.at = src === "state" ? await API.stateAtAddress(run.loc, DIR, run.bypass) : await API.fccAtAddress(run.loc, DIR, run.bypass);
      } catch (e) { S.atErr = e; }
      if (alive(id)) render();
    });
    if (run.isNY) API.stateMetaLoad().then((m) => {
      if (m.date) stateDate = m.date.toLocaleDateString("en-US", { month: "short", year: "numeric" });
      if (alive(id)) render();
    });
    await Promise.all(tasks);
  }

  const pointId = (p) => `${p.id}|${p.name}`;
  async function scanRings(id, rings) {
    for (const mi of rings) {
      if (!alive(id)) return;
      run.ringStatus[mi] = "run"; renderRings();
      let okCount = 0;
      const bizTask = run.biz ? scanBusiness(id, mi) : null; // runs alongside; never affects ring status
      await Promise.all(run.sources.map(async (src) => {
        const S = run.S[src];
        try {
          // State scans a band; start where this source's coverage actually ends, so a band
          // that failed earlier is picked up again instead of being skipped for good.
          const r = src === "state"
            ? await API.stateFiberRing(run.loc, S.coveredMi * C.M_PER_MI, mi * C.M_PER_MI, run.bypass)
            : await API.fccFiberRing(run.loc, mi * C.M_PER_MI, run.bypass);
          if (!alive(id)) return;
          C.mergePoints(S.points, r.points.map((p) => ({ ...p, providerKey: DIR.companyKey(p.name), providerName: DIR.displayName(p.name, "fiber") })), pointId);
          const res = await C.computeNearest(run.loc, S.points, run.routed, API.routeTable, { routerDown: run.routerDown });
          if (!alive(id)) return;
          if (res.mode === "straight") run.routerDown = true;
          S.nearest = res.results; S.mode = res.mode;
          S.ringErr[mi] = null; S.coveredMi = mi; okCount++;
        } catch (e) { if (alive(id)) S.ringErr[mi] = e; }
      }));
      if (!alive(id)) return;
      if (bizTask) await bizTask;
      if (!alive(id)) return;
      run.ringStatus[mi] = okCount === run.sources.length ? "done" : "fail";
      run.searchedMi = Math.max(run.searchedMi, mi);
      render();
      enrich(id); // street names and routes fill in while the next ring runs
    }
    if (alive(id)) {
      $("farther").hidden = C.ringPlan(run.searchedMi, true).length === 0;
      renderRings();
    }
  }

  /** Business-only fiber (NY state map, enterprise layer). Shown separately: usually sold only as business service. */
  async function scanBusiness(id, mi) {
    const B = run.biz;
    try {
      const r = await API.stateFiberRing(run.loc, B.coveredMi * C.M_PER_MI, mi * C.M_PER_MI, run.bypass, "business");
      if (!alive(id)) return;
      C.mergePoints(B.points, r.points.map((p) => ({ ...p, providerKey: "biz:" + DIR.companyKey(p.name), providerName: DIR.displayName(p.name, "fiber") })), pointId);
      const res = await C.computeNearest(run.loc, B.points, run.routed, API.routeTable, { routerDown: run.routerDown });
      if (!alive(id)) return;
      if (res.mode === "straight") run.routerDown = true;
      B.nearest = res.results; B.mode = res.mode; B.coveredMi = mi; B.err = null;
    } catch (e) { if (alive(id)) B.err = e; }
  }

  async function loadSpeeds(id) {
    try {
      const d = await API.speedTiles(run.loc, 2 * C.M_PER_MI, run.bypass);
      if (!alive(id)) return;
      run.speed = { status: "ok", data: d, sum: C.summarizeSpeeds(run.loc, d.tiles) };
    } catch (e) { if (alive(id)) run.speed = { status: "err", data: null }; }
    if (alive(id)) render();
  }

  /** Street name for a point: the state's own address records in NY (exact), OpenStreetMap elsewhere. */
  async function labelFor(p, bypass) {
    if (run.isNY) {
      try { const s = await API.stateAddressLabel(p, bypass); if (s) return s; } catch (e) { /* fall back to OSM */ }
    }
    return API.reverseLabel(p, bypass);
  }

  /** Street labels and route summaries for the nearest points. One enrich loop per run. */
  async function enrich(id) {
    if (!alive(id) || run.enriching) { if (alive(id)) run.enrichAgain = true; return; }
    const r0 = run, loc = run.loc;
    r0.enriching = true;
    try {
      do {
        r0.enrichAgain = false;
        const groups = r0.sources.map((src) => r0.S[src]).concat(r0.biz ? [r0.biz] : []);
        for (const S of groups) {
          for (const n of S.nearest.slice(0, 20)) {
            const k = C.pointKey(n.point);
            if (S.enriched.has(k)) continue;
            let label = null, route = null;
            // FCC points are area centres: an exact-looking state address would overstate them
            const fccArea = S === r0.S.fcc;
            try { label = fccArea ? await API.reverseLabel(n.point, r0.bypass) : await labelFor(n.point, r0.bypass); } catch (e) { label = ""; }
            if (!alive(id)) return;
            if (S.mode === "road" && !r0.routerDown) {
              try { route = await API.routeSummary(loc, n.point, r0.bypass); } catch (e) { route = ""; }
              if (!alive(id)) return;
            }
            S.enriched.set(k, { label, route });
            render();
          }
        }
      } while (r0.enrichAgain && alive(id));
    } finally { r0.enriching = false; }
  }

  $("farther").addEventListener("click", () => {
    if (!run) return;
    $("farther").hidden = true;
    scanRings(run.id, C.ringPlan(run.searchedMi, true));
  });
  $("tabnote").addEventListener("click", (e) => {
    if (!e.target.closest(".howlink")) return;
    e.preventDefault(); const f = document.querySelector(".faq"); f.open = true; f.scrollIntoView({ behavior: "smooth" });
  });
  $("tabs").addEventListener("click", (e) => {
    const b = e.target.closest(".tab"); if (!b || !run) return;
    run.tab = b.dataset.src; render();
  });
  $("tabs").addEventListener("keydown", (e) => {
    if (!run) return;
    const order = ["state", "fcc"];
    let next = null;
    if (e.key === "ArrowLeft" || e.key === "ArrowRight") next = order[(order.indexOf(run.tab) + 1) % 2];
    else if (e.key === "Home") next = order[0];
    else if (e.key === "End") next = order[1];
    if (!next) return;
    e.preventDefault();
    run.tab = next; render(); $("tab-" + run.tab).focus();
  });

  // ---------------- view model ----------------
  function atRows(src) {
    const S = run.S[src];
    if (!S.at) return [];
    const rows = S.at.rows.map((r) => {
      const e = DIR.match(r.name, r.tech);
      return { ...r, entry: e, phone: e && e.phone, website: e && e.website, price: DIR.priceFrom(r.name, r.tech) };
    });
    if (src === "fcc") rows.forEach((r) => (r.listedOnly = !r.offered));
    rows.sort((a, b) => (a.listedOnly - b.listedOnly) || (C.TECH_RANK[a.tech] - C.TECH_RANK[b.tech]) || ((b.down || b.offered || 0) - (a.down || a.offered || 0)));
    return rows;
  }
  function fiberAtAddress(src) {
    const S = run.S[src];
    if (!S.at) return new Set();
    return new Set(S.at.rows.filter((r) => r.tech === "fiber" && (src === "state" || r.offered > 0)).map((r) => r.providerKey));
  }
  function nearestRows(src) {
    const S = run.S[src];
    const atFiber = fiberAtAddress(src);
    return S.nearest.map((n) => {
      const en = S.enriched.get(C.pointKey(n.point)) || {};
      const e = DIR.match(n.providerName, "fiber") || DIR.match(n.point.name, "fiber");
      return { ...n, atAddress: src === "state" && atFiber.has(n.providerKey), placeLabel: en.label, route: en.route,
        entry: e, phone: e && e.phone, price: DIR.priceFrom(n.point.name, "fiber") || DIR.priceFrom(n.providerName, "fiber") };
    });
  }
  function bearingWord(a, b) {
    const y = Math.sin((b.lon - a.lon) * Math.PI / 180) * Math.cos(b.lat * Math.PI / 180);
    const x = Math.cos(a.lat * Math.PI / 180) * Math.sin(b.lat * Math.PI / 180) - Math.sin(a.lat * Math.PI / 180) * Math.cos(b.lat * Math.PI / 180) * Math.cos((b.lon - a.lon) * Math.PI / 180);
    const deg = (Math.atan2(y, x) * 180 / Math.PI + 360) % 360;
    return ["north", "northeast", "east", "southeast", "south", "southwest", "west", "northwest"][Math.round(deg / 45) % 8];
  }
  const money = C.money;
  function priceCell(p, e) {
    const site = e && (e.website || e.label_url);
    if (!p) return `<span class="small">Price not on file${site ? ` – <a href="${esc(site)}" target="_blank" rel="noopener">see provider site</a>` : ""}</span>`;
    const main = p.regular != null ? `<b>${money(p.regular)}</b>/mo` : `<b>${money(p.promo)}</b>/mo`;
    const sub = p.regular != null && p.promo != null && p.promo !== p.regular ? `<div class="small">${money(p.promo)} ${esc(p.promo_note || "intro")}</div>`
      : p.regular == null ? `<div class="small">discounted price: ${esc(p.promo_note || "intro deal")}</div>`
      : p.promo_note ? `<div class="small">${esc(p.promo_note)}</div>` : "";
    const gig = p.gig && p.gig.regular_monthly != null ? `<div class="small">1 Gig ${money(p.gig.regular_monthly)}</div>` : "";
    const label = e && e.label_url ? `<div class="small"><a href="${esc(e.label_url)}" target="_blank" rel="noopener">price source</a></div>` : "";
    return `<div>${main}${sub}${gig}${label}</div>`;
  }
  const techBadge = (t) => `<span class="tech t-${t}">${C.TECH_LABEL[t]}</span>`;
  const phoneLine = (r) => [r.phone ? esc(r.phone) : "", r.website ? `<a href="${esc(r.website)}" target="_blank" rel="noopener">website</a>` : ""].filter(Boolean).join(" · ");
  let stateDate = "";
  function sourceInfo(src) {
    return src === "state"
      ? { label: "New York State broadband map", date: stateDate, area: false }
      : { label: "FCC national broadband data", date: API.fccVintage(), area: true };
  }

  // ---------------- render ----------------
  function render() {
    if (!run) return;
    const src = run.tab, S = run.S[src];
    // tabs
    document.querySelectorAll(".tab").forEach((t) => { const on = t.dataset.src === src; t.setAttribute("aria-selected", String(on)); t.tabIndex = on ? 0 : -1; });
    $("panel").setAttribute("aria-labelledby", "tab-" + src);
    setHTML("tabnote", src === "state"
      ? `The state map checks your exact address. The FCC map only covers your general area. <a href="#" class="howlink">What's the difference?</a>`
      : `The FCC map covers small areas, not single homes. A company serving even one home nearby shows up for the whole area. <a href="#" class="howlink">More</a>`);
    renderRings();
    renderAnswer(src);
    renderNearest(src);
    renderAt(src);
    renderBusiness();
    renderSpeeds();
    renderDisagree();
    renderMap(src);
  }

  function renderRings() {
    if (!run) return;
    const rings = run.searchedMi >= C.FAR_RING || run.ringStatus[C.FAR_RING] ? [...C.RINGS, C.FAR_RING] : C.RINGS;
    setHTML("rings", rings.map((mi) => {
      const st = run.ringStatus[mi] || "";
      return `<span class="ring ${st}">${mi} mi${st === "done" ? " ✓" : st === "fail" ? " ✕" : ""}</span>`;
    }).join(""));
    const busy = rings.some((mi) => run.ringStatus[mi] === "run");
    $("progressText").textContent = busy ? "Searching for fiber nearby:" : "Searched for fiber within:";
  }

  function renderAnswer(src) {
    const S = run.S[src], el = $("answer");
    el.classList.remove("err");
    const rows = nearestRows(src);
    const atFiber = rows.filter((r) => r.atAddress);
    const done = !Object.values(run.ringStatus).includes("run");
    const covered = S.coveredMi;
    const incomplete = done && covered < run.searchedMi;
    if (incomplete && !rows.length) {
      el.classList.add("err");
      setHTML(el, `<div class="big">The ${src === "state" ? "state map" : "FCC data"} service didn't answer.</div><p>Please try again in a minute with “Refresh data”. ${run.isNY && src === "state" ? "The FCC tab may still have results." : ""}</p>`);
      return;
    }
    if (atFiber.length) {
      setHTML(el, `<div class="big">Good news: <em>fiber is available at your address</em> from ${esc(atFiber.map((r) => r.providerName).join(", "))}.</div><p>Below are the speeds, prices and phone numbers. Other fiber companies nearby are listed too.</p>`);
      return;
    }
    const fccFiberHere = src === "fcc" && S.at ? S.at.rows.filter((r) => r.tech === "fiber" && r.offered > 0) : [];
    const first = rows.find((r) => !r.atAddress);
    let lead;
    if (fccFiberHere.length) {
      const fs = fccFiberHere.slice().sort((a, b) => b.offered - a.offered);
      const f = fs[0];
      const others = fs.slice(1).map((x) => `${esc(x.providerName)} (${num(x.offered)})`).join(", ");
      lead = `<div class="big">The FCC lists fiber in your area from ${esc(f.providerName)}, ${f.offered === f.total ? "for <em>every home</em> in it" : `but only for <em>${num(f.offered)} of ${num(f.total)}</em> homes`}.</div>` +
        (others ? `<p>Also reporting fiber in this area: ${others}.</p>` : "");
    } else if (first) {
      lead = `<div class="big">No fiber at your address yet. The closest is <em>${C.fmtMi(first.roadMi ?? first.straightMi)}</em> away${first.roadMi != null ? " by road" : " in a straight line"}.</div>`;
    } else if (done) {
      lead = `<div class="big">No fiber found within ${covered} miles of your address.</div>`;
    } else {
      lead = `<div class="big">Checking the maps…</div><p>This usually takes under a minute. Results appear as each distance finishes.</p>`;
      setHTML(el, lead); return;
    }
    let sub = "";
    if (first && src === "fcc") {
      sub = `<p>The FCC data groups homes into areas, so it can't say which homes really have fiber. ${run.isNY ? "Switch to the <b>New York State map</b> tab for an address-by-address answer." : "Call the company to check your exact address."}</p>`;
    } else if (first) {
      const sameRoad = first.route && first.route.startsWith("Straight along");
      const where = first.placeLabel ? `near ${esc(first.placeLabel.replace(/^~/, ""))}` : "nearby";
      sub = `<p>${esc(first.providerName)} already serves ${where}, about ${C.fmtMi(first.roadMi ?? first.straightMi)} ${bearingWord(run.loc, first.point)} of you${sameRoad ? `, straight down ${esc(first.route.replace("Straight along ", ""))}` : ""}. That's a good point to bring up when you call them and ask about extending service.</p>`;
    } else if (done) {
      sub = `<p>Try “Search farther”, or check the providers below for other options.</p>`;
    }
    if (incomplete) sub += `<p class="small"><b>Heads up:</b> the ${src === "state" ? "state map" : "FCC data"} service didn't answer for part of the search, so we've only fully checked within ${covered} mi. Try “Refresh data” in a minute.</p>`;
    setHTML(el, lead + sub);
  }

  function placeCell(src, r) {
    const coords = `${r.point.lat.toFixed(4)}, ${r.point.lon.toFixed(4)}`;
    if (r.placeLabel == null) return "Looking up street…";
    const name = r.placeLabel.replace(/^~/, "") || coords;
    return src === "fcc" ? `Area near ${esc(name)}` : esc(r.placeLabel || coords);
  }
  function renderNearest(src) {
    const S = run.S[src], rows = nearestRows(src);
    const modeTxt = S.mode === "road" ? "Driving distance along public roads" : "<b>Straight-line distance</b> (the road-distance service isn't answering right now)";
    setHTML("nearestHint", src === "fcc"
      ? `${modeTxt} to the center of the nearest area where each company reports fiber. These areas are about half a mile across, and often only a few homes in them actually have fiber, so treat these as rough.`
      : `${modeTxt} to the closest home each company says it serves with fiber.`);
    if (!rows.length) {
      const busy = Object.values(run.ringStatus).includes("run");
      const failed = Object.values(S.ringErr).some(Boolean);
      setHTML("nearest", `<p class="empty">${busy ? "Searching…" : failed && S.coveredMi < run.searchedMi ? `Couldn't finish searching (checked within ${S.coveredMi} mi). Try again in a minute with “Refresh data”.` : `No fiber found within ${S.coveredMi} miles.`}</p>`);
      return;
    }
    const colors = colorMap(src);
    setHTML("nearest", `<table class="stack"><thead><tr><th>Company</th><th>${S.mode === "road" ? "By road" : "Straight line"}</th><th>${src === "fcc" ? "Nearest area with fiber" : "Nearest fiber home"}</th><th>Route</th><th class="r">Fiber from</th></tr></thead><tbody>` +
      rows.map((r, i) => {
        const d = r.atAddress ? "At your address" : C.fmtMi(r.roadMi ?? r.straightMi);
        const beyond = C.mayHaveCloser(r, S.coveredMi) ? `<span class="small">beyond the ${S.coveredMi} mi we fully searched; “Search farther” may find a closer one</span>` : r.capped ? `<span class="small">approximate</span>` : "";
        const speed = r.down ? `<div class="small">${num(r.down)} / ${num(r.up)} Mbps</div>` : "";
        const area = r.point.areaTotal ? `<div class="small">fiber at ${num(r.point.areaOffered)} of ${num(r.point.areaTotal)} homes in that area</div>` : "";
        return `<tr><td><div class="prov"><span class="swatch" style="background:${colors.get(r.providerKey)}"></span>${esc(r.providerName)}</div>${r.phone ? `<div class="small">${esc(r.phone)}</div>` : ""}</td>` +
          `<td data-l="${S.mode === "road" ? "By road" : "Distance"}" class="miles${i === 0 ? " best" : ""}"><div>${d}${beyond}</div></td>` +
          `<td data-l="Nearest"><div>${placeCell(src, r)}${speed}${area}</div></td>` +
          `<td data-l="Route" class="small"><div>${esc(S.mode !== "road" ? "not available (straight-line mode)" : r.placeLabel == null ? "Working it out…" : r.route || "Route not available")}</div></td>` +
          `<td data-l="Price" class="r price">${priceCell(r.price, r.entry)}</td></tr>`;
      }).join("") + `</tbody></table>` + (rows.some((r) => (r.placeLabel || "").startsWith("~")) ? `<p class="small">Street addresses marked ~ are approximate (within a house or two).</p>` : ""));
  }

  function renderBusiness() {
    const card = $("bizCard");
    if (!run.biz) { card.hidden = true; return; }
    card.hidden = false;
    const B = run.biz;
    const busy = Object.values(run.ringStatus).includes("run");
    if (!B.nearest.length) {
      setHTML("biz", `<p class="empty">${busy ? "Searching…" : B.err ? "Couldn't load business fiber data. Try “Refresh data”." : `No business-only fiber within ${B.coveredMi} miles.`}</p>`);
      return;
    }
    setHTML("biz", `<table class="stack"><thead><tr><th>Company</th><th>${B.mode === "road" ? "By road" : "Straight line"}</th><th>Nearest business fiber</th><th class="r">Speed</th></tr></thead><tbody>` +
      B.nearest.slice(0, 8).map((r) => {
        const en = B.enriched.get(C.pointKey(r.point)) || {};
        const e = DIR.match(r.providerName, "fiber") || DIR.match(r.point.name, "fiber");
        const place = en.label == null ? "Looking up street…" : esc(en.label || `${r.point.lat.toFixed(4)}, ${r.point.lon.toFixed(4)}`);
        return `<tr><td><div class="prov">${esc(r.providerName)}</div>${e && e.phone ? `<div class="small">${esc(e.phone)}</div>` : ""}</td>` +
          `<td data-l="Distance" class="miles"><div>${C.fmtMi(r.roadMi ?? r.straightMi)}</div></td>` +
          `<td data-l="Nearest"><div>${place}</div></td>` +
          `<td data-l="Speed" class="r"><div>${r.down ? esc(speedTxt(r.down, r.up)) : ""}</div></td></tr>`;
      }).join("") + `</tbody></table>`);
  }

  function renderSpeeds() {
    const sp = run.speed;
    if (sp.status === "loading") { setHTML("speeds", `<p class="empty">Loading speed tests…</p>`); return; }
    if (sp.status === "err" || !sp.sum) { setHTML("speeds", `<p class="empty">Couldn't load speed-test data right now.</p>`); return; }
    const { sum, data } = sp;
    const q = data.latest ? `Q${data.latest.quarter} ${data.latest.year}` : "";
    setHTML("speedHint", `Real speed tests people ran nearby (Ookla Speedtest open data${q ? `, newest data ${esc(q)}` : ""}). Each area is about a third of a mile across. Uploads close to the download speed almost always mean fiber.`);
    if (!sum.tiles.length) { setHTML("speeds", `<p class="empty">No speed tests within 2 miles in the past year.</p>`); return; }
    const near = sum.fiber.slice(0, 6);
    const lead = near.length
      ? `<p><b>Fiber-like speeds measured <em class="hl">${C.fmtMi(near[0].straightMi)}</em> away</b> in a straight line (upload ${Math.round(near[0].up)} Mbps). ${near.length > 1 ? `${sum.fiber.length} nearby areas show fiber-like uploads.` : ""}</p>`
      : `<p><b>No fiber-like speeds measured within 2 miles</b> in the past year. Uploads here top out around ${Math.round(sum.tiles.reduce((m, t) => Math.max(m, t.up), 0))} Mbps.</p>`;
    const rows = (near.length ? near : sum.tiles.slice(0, 4)).map((t) =>
      `<tr><td data-l="Distance" class="miles"><div>${C.fmtMi(t.straightMi)}</div></td><td data-l="Down / up" class="r"><div>${Math.round(t.down)} / ${Math.round(t.up)} Mbps</div></td><td data-l="Tests" class="r"><div>${plural(t.tests, "test")}, ${plural(t.devices, "device")}${t.tests < 3 ? ` <span class="small">(small sample)</span>` : ""}</div></td><td data-l="When"><div>Q${num(t.quarter)} ${num(t.year)}</div></td></tr>`).join("");
    setHTML("speeds", lead + `<table class="stack"><thead><tr><th>Straight line</th><th class="r">Avg down / up</th><th class="r">Tests</th><th>When</th></tr></thead><tbody>${rows}</tbody></table>` +
      `<p class="small">Speed tests don't name the company. They show where fiber customers really are, which can be newer than either map.</p>`);
  }

  function renderAt(src) {
    const S = run.S[src], info = sourceInfo(src);
    $("atTitle").textContent = info.area ? "Who serves your area" : "Who serves your address";
    setHTML("atHint", info.area
      ? `From the ${esc(info.label)}${info.date ? ` (${esc(info.date)})` : ""}. <b>This covers your area, not your exact home:</b> the numbers show how many homes in your ${S.at && S.at.kind === "hexagon" ? "neighborhood" : "block (a small group of nearby homes)"} each company reports serving.`
      : `From the ${esc(info.label)}${info.date ? ` · data updated ${esc(info.date)}` : ""}. Checked for your exact address.`);
    if (S.atErr) { setHTML("at", `<p class="empty">Couldn't load this data. Try again in a minute with “Refresh data”.</p>`); setHTML("priceNote", ""); return; }
    if (!S.at) { setHTML("at", `<p class="empty">Loading…</p>`); setHTML("priceNote", ""); return; }
    const rows = atRows(src);
    if (!rows.length) { setHTML("at", `<p class="empty">No providers are listed for this ${info.area ? "area" : "address"}.</p>`); setHTML("priceNote", ""); return; }
    setHTML("at", `<table class="stack"><thead><tr><th>Company</th><th>Type</th><th class="r">${info.area ? "Homes served" : "Speed down / up (Mbps)"}</th><th class="r">Price from</th></tr></thead><tbody>` +
      rows.map((r) => {
        const speed = info.area ? (r.offered ? `${num(r.offered)} of ${num(r.total)}` : `<span class="small">listed, but serves no homes here</span>`) : `${num(r.down)} / ${num(r.up)}`;
        const pl = phoneLine(r);
        return `<tr><td><div class="prov">${esc(r.providerName)}</div>${pl ? `<div class="small">${pl}</div>` : ""}</td>` +
          `<td data-l="Type"><div>${techBadge(r.tech)}</div></td><td data-l="${info.area ? "Served" : "Speed"}" class="r"><div>${speed}</div></td><td data-l="Price" class="r price">${priceCell(r.price, r.entry)}</td></tr>`;
      }).join("") + `</tbody></table>`);
    const d = FF.providersData && FF.providersData.checked;
    setHTML("priceNote", `Prices come from each company's website${d ? `, checked ${esc(new Date(d + "T12:00:00").toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" }))}` : ""}. The big number is the regular monthly rate, unless it's marked “discounted price” (some companies only publish an Auto Pay or intro price). Prices change, so always confirm with the company.`);
  }

  function renderDisagree() {
    const el = $("disagree");
    if (!run.isNY || run.tab !== "fcc" || !run.S.state.at || !run.S.fcc.at) { el.hidden = true; return; }
    const d = C.findDisagreements(run.S.state.at.rows, run.S.fcc.at.rows);
    if (!d.length) { el.hidden = true; return; }
    el.hidden = false;
    setHTML(el, `<h3>⚠ The maps disagree about your address</h3>
      <p class="small" style="margin:0 0 8px">The FCC map covers an area, so one home nearby with a service can make the whole area look like it has it. The state map checks your exact address.</p>
      <table class="stack"><thead><tr><th>Company</th><th>FCC map says</th><th>State map says</th></tr></thead><tbody>` +
      d.map((x) => `<tr><td class="prov">${esc(x.providerName)}</td><td data-l="FCC map"><div>${techBadge(x.fccTech)} <span class="small">(${num(x.fccOffered)} of ${num(x.fccTotal)} homes in the area)</span></div></td>` +
        `<td data-l="State map"><div>${x.stateTechs.length ? x.stateTechs.map(techBadge).join(" ") + ` <span class="small">at your address</span>` : `<span class="small">not offered at your address</span>`}</div></td></tr>`).join("") +
      `</tbody></table><p class="small" style="margin:10px 0 0">Think the FCC map is wrong for your home? You can <a href="https://broadbandmap.fcc.gov/" target="_blank" rel="noopener">file a free correction (an “availability challenge”) with the FCC →</a></p>`);
  }

  // ---------------- map ----------------
  function colorMap(src) {
    const m = new Map();
    run.S[src].nearest.forEach((n, i) => m.set(n.providerKey, PALETTE[i % PALETTE.length]));
    return m;
  }
  function initMap() {
    if (typeof L === "undefined") { $("map").innerHTML = `<p class="empty" style="padding:12px">Map unavailable.</p>`; return; }
    if (!map) {
      map = L.map("map", { scrollWheelZoom: false });
      L.tileLayer("https://tile.openstreetmap.org/{z}/{x}/{y}.png", { maxZoom: 19, attribution: '© <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a>' }).addTo(map);
      layer = L.layerGroup().addTo(map);
    }
    map.setView([run.loc.lat, run.loc.lon], 13);
    setTimeout(() => map.invalidateSize(), 50);
  }
  function renderMap(src) {
    if (!map) return;
    layer.clearLayers();
    const home = L.marker([run.loc.lat, run.loc.lon], { icon: L.divIcon({ className: "ff-home", iconSize: [18, 18] }), title: "Your address", zIndexOffset: 1000 })
      .bindPopup(`<b>Your address</b><br>${esc(run.loc.label)}`);
    layer.addLayer(home);
    const pts = [[run.loc.lat, run.loc.lon]];
    const colors = colorMap(src);
    const legend = [`<span><span class="swatch" style="background:#FFF8DC;box-shadow:0 0 0 2px #7C3AED"></span>You</span>`];
    for (const r of nearestRows(src)) {
      const c = colors.get(r.providerKey);
      const m = L.marker([r.point.lat, r.point.lon], { icon: L.divIcon({ className: "ff-pin", iconSize: [14, 14], html: `<div style="width:100%;height:100%;border-radius:50%;background:${c}"></div>` }), title: r.providerName })
        .bindPopup(`<b>${esc(r.providerName)}</b><br>${esc(r.placeLabel || "")}<br>${C.fmtMi(r.roadMi ?? r.straightMi)} ${r.roadMi != null ? "by road" : "straight-line"}`);
      layer.addLayer(m);
      pts.push([r.point.lat, r.point.lon]);
      legend.push(`<span><span class="swatch" style="background:${c}"></span>${esc(r.providerName)}</span>`);
    }
    const fitKey = `${src}:${run.searchedMi}:${pts.length}`;
    if (pts.length > 1 && run.fitted !== fitKey) { map.fitBounds(pts, { padding: [28, 28], maxZoom: 15 }); run.fitted = fitKey; }
    setHTML("legend", legend.join(""));
  }

  // ---------------- actions ----------------
  function toast(msg) { const t = $("toast"); t.textContent = msg; t.hidden = false; clearTimeout(toast._t); toast._t = setTimeout(() => (t.hidden = true), 3500); }
  async function copyText(text) {
    try { await navigator.clipboard.writeText(text); return true; }
    catch (e) {
      const ta = document.createElement("textarea"); ta.value = text; ta.style.position = "fixed"; ta.style.opacity = "0";
      document.body.appendChild(ta); ta.select(); let ok = false; try { ok = document.execCommand("copy"); } catch (e2) { /* ignore */ }
      ta.remove(); return ok;
    }
  }
  $("copy").addEventListener("click", async () => {
    if (!run) return;
    const src = run.tab, info = sourceInfo(src), S = run.S[src];
    const md = C.toMarkdown({
      address: run.loc.label, sourceLabel: info.label, dataDate: info.date, areaLevel: info.area,
      searchedMi: S.coveredMi, incomplete: S.coveredMi < run.searchedMi, mode: S.mode, generated: new Date().toISOString().slice(0, 10),
      atAddress: atRows(src), nearest: nearestRows(src),
      disagreements: run.isNY && run.S.state.at && run.S.fcc.at ? C.findDisagreements(run.S.state.at.rows, run.S.fcc.at.rows) : [],
    });
    toast((await copyText(md)) ? "Copied. Paste it into your notes." : "Couldn't copy automatically. Your browser blocked it.");
  });
  $("share").addEventListener("click", async () => {
    const url = location.href;
    if (navigator.share) { try { await navigator.share({ title: "Fiber Finder", url }); return; } catch (e) { /* fall through */ } }
    toast((await copyText(url)) ? "Link copied." : url);
  });
  $("again").addEventListener("click", () => { $("q").value = ""; $("q").focus(); window.scrollTo({ top: 0, behavior: "smooth" }); });
  $("refresh").addEventListener("click", () => { if (run) start(run.loc, run.alternatives, { bypass: true }); });

  // ---------------- startup ----------------
  $("version").textContent = ` · v${VERSION}`;
  function fromHash() {
    const h = new URLSearchParams(location.hash.slice(1));
    const a = h.get("a"), ll = (h.get("ll") || "").split(",").map(Number);
    if (a && ll.length === 2 && ll.every(Number.isFinite)) {
      $("q").value = a;
      start({ label: a, lat: ll[0], lon: ll[1], state: (h.get("st") || "").toUpperCase(), exact: true }, []);
      return true;
    }
    return false;
  }
  fromHash();
  FF.app = { VERSION, start, get run() { return run; } };
})(globalThis.FF = globalThis.FF || {});
