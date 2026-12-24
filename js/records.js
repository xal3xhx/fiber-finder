/* Fiber Finder: "Request the records (NY)" page logic. Uses FF.api, FF.foil, FF.typeahead.
 * Contact details the visitor types are never stored or sent anywhere: they only go into the letters on screen. */
(function (FF) {
  "use strict";
  const C = FF.core, API = FF.api, F = FF.foil;
  const $ = (id) => document.getElementById(id);
  const esc = (s) => String(s == null ? "" : s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const DIR = C.makeDirectory(FF.providersData);
  const VERSION = "1.3.1";
  $("version").textContent = ` · v${VERSION}`;

  let roads = [];       // ranked nearby roads from the state road inventory
  let dotRegion = "";   // NYSDOT region of the area (any nearby road carries it)
  let lookupId = 0;     // newest lookup wins; older ones drop their results
  let current = [];     // the letters on screen

  const TEXT_FIELDS = ["road", "muni", "village", "county", "between", "companies", "since", "name", "email", "phone", "mail"];
  const val = (k) => { const el = $("f_" + k); return el ? el.value : ""; };
  const set = (k, v) => { const el = $("f_" + k); if (el) el.value = v == null ? "" : v; };
  const calm = () => (window.matchMedia && window.matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth");
  const far = (m) => (m < 160 ? `${Math.max(10, Math.round((m * 3.28084) / 10) * 10)} ft` : `${(m / 1609.344).toFixed(1)} mi`);

  function facts() {
    const kind = val("owner");
    const pick = roads.find((r) => r.label === val("road").trim());
    const region = (pick && pick.owner.region) || dotRegion;
    const owner = pick && pick.owner.kind === kind ? { ...pick.owner, region } : { kind, region };
    return {
      road: val("road"), owner, municipality: val("muni"), municipalityType: val("munitype"), village: val("village"),
      county: val("county"), between: val("between"),
      companies: val("companies").split(/\n|;/).map((s) => s.trim()).filter(Boolean),
      since: val("since"), nyc: $("f_nyc").checked,
      name: val("name"), email: val("email"), phone: val("phone"), mail: val("mail"),
    };
  }

  // ---------------- letters ----------------
  function renderLetters() {
    const f = facts();
    current = F.buildRequests(f);
    $("letters").innerHTML = current.map((r, i) => {
      const how = r.how.map((h) => (h.url ? `<a href="${esc(h.url)}" target="_blank" rel="noopener">${esc(h.label)}</a>` : esc(h.label))).join("<br>");
      const blanks = F.blanksIn(r.body + "\n" + r.subject);
      return `<article class="letter" id="L-${esc(r.id)}">
        <h3><span class="tag">${"ABCDEFG"[i]}</span>${esc(r.title)}</h3>
        <p class="meta"><b>To:</b> ${esc(r.to)}</p>
        <p class="meta"><b>How to send:</b> ${how}</p>
        <p class="meta">${esc(r.why)}</p>
        <div class="subj"><span><span class="small">Subject</span><span id="S-${esc(r.id)}">${esc(r.subject)}</span></span>
          <button class="btn ghost copybtn" data-copy="S-${esc(r.id)}" type="button">Copy subject</button></div>
        <pre id="B-${esc(r.id)}">${esc(r.body)}</pre>
        ${blanks.length ? `<p class="small warn">This letter still has blanks: ${esc(blanks.join(", "))}. Fill them in above before sending.</p>` : ""}
        <button class="btn ghost copybtn" data-copy="B-${esc(r.id)}" type="button">Copy letter</button>
      </article>`;
    }).join("");
    $("appeal").textContent = F.appealLetter(f);
    const all = F.blanksIn(current.map((r) => r.body + r.subject).join("\n"));
    $("blanks").textContent = all.length ? `Still to fill in: ${all.join(", ")}` : "Everything's filled in.";
    const o = f.owner.kind;
    $("ownerNote").textContent = f.nyc ? "Not needed in New York City."
      : o === "state" ? "State highway: NYSDOT holds the permits."
      : o === "county" ? "The county highway department holds the permits."
      : o === "town" || o === "city" ? "Local road: the clerk's request covers the permits."
      : o === "thruway" ? "The Thruway Authority holds the permits."
      : "We'll leave the agency blank for you to fill in.";
    for (const k of ["owner", "muni", "munitype", "village"]) $("f_" + k).disabled = f.nyc;
  }

  // ---------------- road choices ----------------
  const OWNER_SHORT = { state: "State road (NYSDOT)", county: "County road", town: "Town road", city: "City or village street", thruway: "Thruway", other: "Owner not on record" };
  function drawRoads() {
    $("roadPickWrap").hidden = !roads.length;
    const cur = val("road").trim();
    $("f_road_pick").innerHTML = roads.slice(0, 6).map((r, i) =>
      `<button type="button" class="roadchip" data-i="${i}" aria-pressed="${r.label === cur}"><b>${esc(r.label)}</b><span>${esc(OWNER_SHORT[r.owner.kind] || "")} · ${r.matched ? "this address's street" : esc(far(r.distM)) + " away"}</span></button>`).join("");
  }
  function applyRoad(r) {
    if (!r) return;
    set("road", r.label);
    set("owner", r.owner.kind);
  }

  // ---------------- progress ----------------
  const STEP_TEXT = { address: "Finding the address", place: "Town, village and county", road: "Who owns the road", companies: "Internet companies" };
  const STEP_NOTE = { fail: " (no answer)", none: " (nothing on record)" };
  const prog = {
    keys: [], state: {}, hideTimer: 0,
    start(keys) {
      clearTimeout(this.hideTimer);
      this.keys = keys; this.state = {};
      for (const k of keys) this.state[k] = "wait";
      $("lookupProgress").hidden = false;
      $("lookupProgress").classList.add("running");
      this.draw();
    },
    set(key, st) { if (key in this.state) { this.state[key] = st; this.draw(); } },
    draw() {
      const total = this.keys.length || 1;
      const settled = this.keys.filter((k) => ["done", "fail", "none"].includes(this.state[k])).length;
      $("lookupFill").style.width = Math.max(6, Math.round((settled / total) * 100)) + "%";
      $("lookupBar").setAttribute("aria-valuemax", String(total));
      $("lookupBar").setAttribute("aria-valuenow", String(settled));
      $("lookupSteps").innerHTML = this.keys.map((k) => `<li class="${this.state[k]}">${esc(STEP_TEXT[k])}${STEP_NOTE[this.state[k]] || ""}</li>`).join("");
    },
    /** The lookup is over (finished, failed, or abandoned): release the form and the button.
     *  now=false leaves the finished bar up for a moment so it doesn't just vanish. */
    end(now) {
      busy(false);
      $("lookupProgress").classList.remove("running");
      clearTimeout(this.hideTimer);
      if (now) $("lookupProgress").hidden = true;
      else this.hideTimer = setTimeout(() => ($("lookupProgress").hidden = true), 700);
    },
  };
  function busy(on) {
    const btn = $("search").querySelector("button[type=submit]");
    btn.disabled = on; btn.textContent = on ? "Looking up…" : "Look up my address";
    $("builder").classList.toggle("busy", on);
    $("builder").setAttribute("aria-busy", String(on));
  }
  const withTimeout = (promise, ms) => new Promise((resolve, reject) => {
    const t = setTimeout(() => reject(new Error("timeout")), ms);
    promise.then((v) => { clearTimeout(t); resolve(v); }, (e) => { clearTimeout(t); reject(e); });
  });

  // ---------------- facts lookup ----------------
  function clearFacts() {
    roads = []; dotRegion = "";
    for (const k of ["road", "muni", "village", "county", "between", "companies"]) set(k, "");
    set("owner", "other"); set("munitype", "Town");
    $("f_nyc").checked = false;
    drawRoads();
  }

  /** loc: { label, lat, lon, state }. viaSearch: the search form already opened the progress bar. */
  async function lookup(loc, viaSearch) {
    const id = ++lookupId;
    const st = $("status");
    st.hidden = false;
    $("choices").hidden = true;
    if (loc.state && loc.state !== "NY") {
      prog.end(true);
      $("builder").hidden = true; $("how").hidden = false; // don't leave another address's letters on screen
      st.innerHTML = `<b>${esc(loc.label)}</b> isn't in New York. This page covers New York's records law only, but the same idea works in every state: ask whoever owns your road for telecom permits, and your town for cable franchise agreements. <button class="btn ghost" id="manual2" type="button">Fill it in by hand anyway</button>`;
      $("manual2").addEventListener("click", () => { clearFacts(); st.hidden = true; showBuilder(); });
      return;
    }
    clearFacts();
    if (!viaSearch) prog.start(["place", "road", "companies"]);
    busy(true);
    for (const k of ["place", "road", "companies"]) prog.set(k, "run");
    st.innerHTML = `Looking up <b>${esc(loc.label)}</b> in New York's address, road and broadband records…`;
    const p = { lat: loc.lat, lon: loc.lon };
    const track = (key, promise, isEmpty) => withTimeout(promise, 25000).then(
      (v) => { if (id === lookupId) prog.set(key, isEmpty(v) ? "none" : "done"); return v; },
      (e) => { if (id === lookupId) prog.set(key, "fail"); throw e; });
    const [ap, rd, at] = await Promise.allSettled([
      track("place", API.stateAddressPoint(p), (v) => !v),
      track("road", API.roadsNear(p), (v) => !v.length),
      track("companies", API.stateAtAddress(p, DIR), (v) => !v || !v.rows.length),
    ]);
    if (id !== lookupId) return;
    try {
      const missing = [], notes = [];
      const addr = ap.status === "fulfilled" ? ap.value : null;
      const segs = rd.status === "fulfilled" ? rd.value : [];
      // Trust the address record's street name only when that record is the building itself or its neighbour.
      roads = F.rankRoads(p, segs, addr && addr.distM <= 60 ? addr.CompleteStreetName : "");
      dotRegion = String((segs.map((s) => s.attributes.DOT_Region_Number).find(Boolean)) || "").trim();
      drawRoads();
      if (roads.length) {
        applyRoad(roads[0]);
        if (!roads[0].matched && roads[0].distM > 150) notes.push(`The nearest road on record is about ${far(roads[0].distM)} away; check that it's the right one.`);
      } else missing.push(rd.status === "fulfilled" ? "the road (none on record within a mile)" : "the road");
      drawRoads();

      const place = addr ? F.placeFacts(addr) : roads.length ? F.placeFromRoad(roads[0].attrs) : null;
      if (place) {
        set("muni", place.municipality); set("munitype", place.municipalityType); set("village", place.village); set("county", place.county);
        $("f_nyc").checked = place.nyc;
        if (!addr) notes.push(`${ap.status === "fulfilled" ? "There's no address on record close by" : "The state address service didn't answer"}, so the town and county come from road records. Please double-check them.`);
        else if (addr.distM > 150) notes.push(`The nearest address on record is about ${far(addr.distM)} away; double-check the town and village.`);
      } else missing.push("the town and county");

      if (at.status === "fulfilled" && at.value) set("companies", F.franchiseCompanies(at.value.rows).join("\n"));
      else missing.push("the internet companies");

      const muniTxt = /city$/i.test(val("muni")) ? val("muni") : val("muni") && `${val("munitype")} of ${val("muni")}`;
      const where = [val("village") && `Village of ${val("village")}`, muniTxt, val("county") && `${val("county")} County`].filter(Boolean).join(", ");
      const extra = notes.concat(missing.length ? [`We couldn't look up ${missing.join(", ")}. Please fill ${missing.length > 1 ? "those" : "that"} in by hand.`] : []);
      st.innerHTML = (place || roads.length
        ? `Found it${where ? `: <b>${esc(where)}</b>` : ""}. The facts are filled in below. Check them, then add your contact details.`
        : `We couldn't find New York records for <b>${esc(loc.label)}</b>. If it's in New York, fill in the form below by hand.`)
        + extra.map((t) => ` <span class="small">${esc(t)}</span>`).join("");
      try { history.replaceState(null, "", `#a=${encodeURIComponent(loc.label)}&ll=${(+loc.lat).toFixed(6)},${(+loc.lon).toFixed(6)}&st=NY`); } catch (e) { /* not essential */ }
    } finally {
      prog.end();
      showBuilder(true);
    }
  }

  function showBuilder(keepStatus) {
    $("builder").hidden = false;
    $("how").hidden = true; // the numbered cards below say the same thing
    if (!val("since")) set("since", F.defaultSince());
    drawRoads();
    renderLetters();
    (keepStatus ? $("status") : $("builder")).scrollIntoView({ behavior: calm(), block: "start" });
  }

  // ---------------- wiring ----------------
  const TA = FF.typeahead.attach({
    input: $("q"), list: $("sugg"), live: $("suggLive"), hideOnPick: [$("choices")], suggest: { state: "NY" },
    emptyNote: "No New York matches yet; keep typing, or press Enter to search.", onPick: (c) => lookup(c),
  });

  $("search").addEventListener("submit", async (ev) => {
    ev.preventDefault();
    const q = $("q").value.trim();
    if (!q) return;
    TA.cancel();
    const my = ++lookupId;
    $("choices").hidden = true; $("status").hidden = true;
    prog.start(["address", "place", "road", "companies"]);
    prog.set("address", "run");
    busy(true);
    try {
      const list = await withTimeout(API.geocode(q, { state: "NY" }), 40000); // never leave the bar running on a stalled service
      if (my !== lookupId) return; // a newer lookup took over
      const exact = list.filter((c) => c.exact);
      if (!list.length) { prog.end(true); showChoicesMsg("We couldn't find that address. Try adding the town, e.g. “12 Main St, Springfield, NY”, or fill the form in by hand."); return; }
      if (exact.length === 1 || (exact.length && list[0].exact)) {
        prog.set("address", "done");
        await lookup(exact.length === 1 ? exact[0] : list[0], true);
      } else { prog.end(true); showChoices(list); }
    } catch (e) {
      if (my === lookupId) { prog.end(true); showChoicesMsg("The address lookup service didn't answer. Please try again in a minute, or fill the form in by hand."); }
    }
  });
  function showChoicesMsg(msg) { const el = $("choices"); el.innerHTML = `<p>${esc(msg)}</p>`; el.hidden = false; }
  function showChoices(list) {
    const el = $("choices");
    el.innerHTML = `<p>Which one did you mean?</p>` + list.slice(0, 6).map((c, i) => `<button class="choice" type="button" data-i="${i}">${esc(c.label)}</button>`).join("");
    el.hidden = false;
    el.querySelectorAll(".choice").forEach((b) => b.addEventListener("click", () => { el.hidden = true; $("q").value = list[+b.dataset.i].label; lookup(list[+b.dataset.i]); }));
    const first = el.querySelector(".choice"); if (first) first.focus();
  }

  $("manual").addEventListener("click", (e) => { e.preventDefault(); ++lookupId; prog.end(true); $("status").hidden = true; showBuilder(); });
  $("f_road_pick").addEventListener("click", (e) => {
    const b = e.target.closest(".roadchip");
    if (!b) return;
    applyRoad(roads[+b.dataset.i]);
    drawRoads(); renderLetters();
  });
  for (const k of TEXT_FIELDS) $("f_" + k).addEventListener("input", () => { if (k === "road") drawRoads(); renderLetters(); });
  for (const k of ["owner", "munitype", "nyc"]) $("f_" + k).addEventListener("change", renderLetters);

  function toast(msg) { const t = $("toast"); t.textContent = msg; t.hidden = false; clearTimeout(toast._t); toast._t = setTimeout(() => (t.hidden = true), 2600); }
  async function copyText(text) {
    try { await navigator.clipboard.writeText(text); return true; } catch (e) {
      const ta = document.createElement("textarea"); ta.value = text; ta.setAttribute("readonly", ""); ta.style.position = "fixed"; ta.style.opacity = "0";
      document.body.appendChild(ta); ta.select(); let ok = false; try { ok = document.execCommand("copy"); } catch (e2) { /* no clipboard */ } ta.remove(); return ok;
    }
  }
  document.addEventListener("click", async (e) => {
    const b = e.target.closest(".copybtn");
    if (!b) return;
    const el = $(b.dataset.copy);
    if (!el) return;
    const ok = await copyText(el.textContent);
    if (ok) {
      const label = b.dataset.label || b.textContent;
      b.dataset.label = label; b.textContent = "Copied ✓"; b.classList.add("ok");
      clearTimeout(b._t); b._t = setTimeout(() => { b.textContent = label; b.classList.remove("ok"); }, 1800);
    }
    toast(ok ? "Copied to your clipboard" : "Couldn't copy. Select the text and copy it by hand.");
  });
  $("dlAll").addEventListener("click", () => {
    const blob = new Blob([F.toText(current, facts())], { type: "text/plain;charset=utf-8" });
    const a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    a.download = "ny-fiber-records-requests.txt";
    document.body.appendChild(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 2000);
  });
  $("showAppeal").addEventListener("click", (e) => {
    e.preventDefault();
    const box = $("appealBox");
    box.hidden = !box.hidden;
    e.currentTarget.setAttribute("aria-expanded", String(!box.hidden));
    e.currentTarget.textContent = box.hidden ? "Show the appeal letter" : "Hide the appeal letter";
  });

  set("since", F.defaultSince());
  // Arriving from the main page with an address: #a=<label>&ll=<lat>,<lon>&st=<state>
  function fromHash() {
    const h = new URLSearchParams(location.hash.slice(1));
    const ll = (h.get("ll") || "").split(",").map(Number);
    if (ll.length === 2 && ll.every(Number.isFinite)) {
      const label = h.get("a") || `${ll[0]}, ${ll[1]}`;
      $("q").value = label;
      lookup({ label, lat: ll[0], lon: ll[1], state: h.get("st") || "" });
    }
  }
  fromHash();
  window.addEventListener("hashchange", fromHash);
  FF.records = { facts, lookup, get letters() { return current; }, get roads() { return roads; } };
})(globalThis.FF = globalThis.FF || {});
