/* Fiber Finder: "Request the records (NY)" page logic. Uses FF.api, FF.foil, FF.typeahead.
 * Contact details the visitor types are never stored or sent anywhere: they only go into the letters on screen. */
(function (FF) {
  "use strict";
  const C = FF.core, API = FF.api, F = FF.foil;
  const $ = (id) => document.getElementById(id);
  const esc = (s) => String(s == null ? "" : s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const DIR = C.makeDirectory(FF.providersData);
  const VERSION = "1.3.0";
  $("version").textContent = ` · v${VERSION}`;

  let roads = [];          // ranked nearby roads from NYSDOT
  let lookupId = 0;

  const fields = ["road", "owner", "muni", "munitype", "village", "county", "between", "companies", "since", "name", "email", "phone", "mail"];
  const val = (k) => { const el = $("f_" + k); return el ? el.value : ""; };
  const set = (k, v) => { const el = $("f_" + k); if (el) el.value = v == null ? "" : v; };

  function facts() {
    const ownerKind = val("owner");
    const roadPick = roads.find((r) => r.label === val("road"));
    const owner = roadPick && roadPick.owner.kind === ownerKind ? roadPick.owner : { kind: ownerKind, region: roadPick && roadPick.owner.region };
    return {
      road: val("road"), owner, municipality: val("muni"), municipalityType: val("munitype"), village: val("village"),
      county: val("county"), between: val("between"),
      companies: val("companies").split(/\n|;/).map((s) => s.trim()).filter(Boolean),
      since: val("since"), nyc: $("f_nyc").checked,
      name: val("name"), email: val("email"), phone: val("phone"), mail: val("mail"),
    };
  }

  // ---------------- letters ----------------
  let current = [];
  function renderLetters() {
    const f = facts();
    current = F.buildRequests(f);
    $("letters").innerHTML = current.map((r, i) => {
      const how = r.how.map((h) => h.url ? `<a href="${esc(h.url)}" target="_blank" rel="noopener">${esc(h.label)}</a>` : esc(h.label)).join("<br>");
      return `<article class="letter" id="L-${esc(r.id)}">
        <h3><span class="tag">${"ABCDEFG"[i]}</span>${esc(r.title)}</h3>
        <p class="small"><b>To:</b> ${esc(r.to)}<br><b>How to send:</b> ${how}</p>
        <p class="small">${esc(r.why)}</p>
        <div class="subj"><span class="small">Subject</span> <span id="S-${esc(r.id)}">${esc(r.subject)}</span>
          <button class="linkbtn copybtn" data-copy="S-${esc(r.id)}" type="button">Copy subject</button></div>
        <pre id="B-${esc(r.id)}">${esc(r.body)}</pre>
        ${F.blanksIn(r.body).length ? `<p class="small warn">This letter still has blanks: ${esc(F.blanksIn(r.body).join(" "))}. Fill them in above before sending.</p>` : ""}
        <button class="btn ghost copybtn" data-copy="B-${esc(r.id)}" type="button">Copy letter</button>
      </article>`;
    }).join("");
    $("appeal").textContent = F.appealLetter(f);
    const blanks = F.blanksIn(current.map((r) => r.body + r.subject).join("\n"));
    $("blanks").textContent = blanks.length ? `Still to fill in: ${blanks.join(" ")}` : "Everything's filled in.";
    const o = f.owner.kind;
    $("ownerNote").textContent = o === "state" ? "State highway: the permits are with NYSDOT, so its request matters most."
      : o === "county" ? "County road: the county highway department holds the permits."
      : o === "town" || o === "city" ? "Local road: the permit questions go in the clerk's request." : "";
  }

  // ---------------- facts lookup ----------------
  function fillRoadPicker(list) {
    const sel = $("f_road_pick");
    const short = { state: "state", county: "county", town: "town", city: "city/village", thruway: "Thruway", other: "owner unknown" };
    sel.innerHTML = list.slice(0, 6).map((r, i) => `<option value="${i}">${esc(r.label)} (${short[r.owner.kind] || "?"} road)</option>`).join("")
      + `<option value="other">Another road (type it below)</option>`;
    sel.hidden = !list.length;
  }
  function applyRoad(r) {
    if (!r) return;
    set("road", r.label);
    set("owner", r.owner.kind);
  }

  async function lookup(loc) {
    const id = ++lookupId;
    const st = $("status");
    st.hidden = false;
    if (loc.state && loc.state !== "NY") {
      st.innerHTML = `<b>${esc(loc.label)}</b> isn't in New York. This page covers New York's records law only, but the same idea works in every state: ask whoever owns your road for telecom permits, and your town for cable franchise agreements. <a href="#" id="manual2">Fill it in by hand anyway</a>`;
      const m2 = $("manual2"); if (m2) m2.addEventListener("click", (e) => { e.preventDefault(); showBuilder(); });
      return;
    }
    st.innerHTML = `Looking up <b>${esc(loc.label)}</b> in New York's address, road and broadband data…`;
    const p = { lat: loc.lat, lon: loc.lon };
    const [ap, rd, at] = await Promise.allSettled([API.stateAddressPoint(p), API.roadsNear(p), API.stateAtAddress(p, DIR)]);
    if (id !== lookupId) return;
    const problems = [];
    if (ap.status === "fulfilled" && ap.value) {
      const pf = F.placeFacts(ap.value);
      set("muni", pf.municipality); set("munitype", pf.municipalityType); set("village", pf.village); set("county", pf.county);
      $("f_nyc").checked = pf.nyc;
    } else problems.push("town and county");
    if (rd.status === "fulfilled" && rd.value.length) {
      roads = F.rankRoads(p, rd.value);
      fillRoadPicker(roads);
      applyRoad(roads[0]);
    } else { roads = []; fillRoadPicker([]); problems.push("road"); }
    if (at.status === "fulfilled" && at.value) {
      set("companies", F.franchiseCompanies(at.value.rows).join("\n"));
    } else { set("companies", "Verizon New York Inc."); problems.push("internet companies"); }
    if (!val("since")) set("since", F.defaultSince());
    const muniTxt = /city$/i.test(val("muni")) ? val("muni") : val("muni") && `${val("munitype")} of ${val("muni")}`;
    const place = [val("village") && `Village of ${val("village")}`, muniTxt, val("county") && `${val("county")} County`].filter(Boolean).join(", ");
    st.innerHTML = `Found it${place ? `: <b>${esc(place)}</b>` : ""}. The facts are filled in below. Check them, then add your contact details.` +
      (problems.length ? ` <span class="small">Couldn't look up: ${esc(problems.join(", "))}. Please fill ${problems.length > 1 ? "those" : "that"} in by hand.</span>` : "");
    showBuilder();
    renderLetters();
  }

  function showBuilder() {
    $("builder").hidden = false;
    if (!val("since")) set("since", F.defaultSince());
    renderLetters();
    $("builder").scrollIntoView({ behavior: "smooth", block: "start" });
  }

  // ---------------- wiring ----------------
  const TA = FF.typeahead.attach({ input: $("q"), list: $("sugg"), live: $("suggLive"), hideOnPick: [$("choices")], onPick: (c) => lookup(c) });

  $("search").addEventListener("submit", async (ev) => {
    ev.preventDefault();
    const q = $("q").value.trim();
    if (!q) return;
    TA.cancel();
    const btn = ev.submitter || $("search").querySelector("button");
    btn.disabled = true; btn.textContent = "Looking up…";
    $("choices").hidden = true;
    try {
      const list = await API.geocode(q);
      const exact = list.filter((c) => c.exact);
      if (!list.length) { showChoicesMsg("We couldn't find that address. Try adding the town, e.g. “12 Main St, Springfield, NY”, or fill the form in by hand."); return; }
      if (exact.length === 1 || (exact.length && list[0].exact)) lookup(exact[0] || list[0]);
      else showChoices(list);
    } catch (e) {
      showChoicesMsg("The address lookup service didn't answer. Please try again in a minute, or fill the form in by hand.");
    } finally {
      btn.disabled = false; btn.textContent = "Look up my address";
    }
  });
  function showChoicesMsg(msg) { const el = $("choices"); el.innerHTML = `<p>${esc(msg)}</p>`; el.hidden = false; }
  function showChoices(list) {
    const el = $("choices");
    el.innerHTML = `<p>Which one did you mean?</p>` + list.slice(0, 6).map((c, i) => `<button class="choice" type="button" data-i="${i}">${esc(c.label)}</button>`).join("");
    el.hidden = false;
    el.querySelectorAll(".choice").forEach((b) => b.addEventListener("click", () => { el.hidden = true; lookup(list[+b.dataset.i]); }));
    const first = el.querySelector(".choice"); if (first) first.focus();
  }

  $("manual").addEventListener("click", (e) => { e.preventDefault(); $("status").hidden = true; showBuilder(); });
  $("f_road_pick").addEventListener("change", () => {
    const v = $("f_road_pick").value;
    if (v === "other") { set("road", ""); set("owner", "other"); $("f_road").focus(); }
    else applyRoad(roads[+v]);
    renderLetters();
  });
  for (const k of fields) { const el = $("f_" + k); if (el) el.addEventListener("input", renderLetters); }
  $("f_owner").addEventListener("change", renderLetters);
  $("f_munitype").addEventListener("change", renderLetters);
  $("f_nyc").addEventListener("change", renderLetters);

  function toast(msg) { const t = $("toast"); t.textContent = msg; t.hidden = false; clearTimeout(toast._t); toast._t = setTimeout(() => (t.hidden = true), 3000); }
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
    toast((await copyText(el.textContent)) ? "Copied" : "Couldn't copy. Select the text and copy it by hand.");
  });
  $("dlAll").addEventListener("click", () => {
    const blob = new Blob([F.toText(current, facts())], { type: "text/plain;charset=utf-8" });
    const a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    a.download = "ny-fiber-records-requests.txt";
    document.body.appendChild(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 2000);
  });
  $("showAppeal").addEventListener("click", (e) => { e.preventDefault(); $("appealBox").hidden = !$("appealBox").hidden; });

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
  FF.records = { facts, lookup, get letters() { return current; } };
})(globalThis.FF = globalThis.FF || {});
