/* Fiber Finder: address type-ahead shared by every page. Exposes FF.typeahead.attach(opts). */
(function (FF) {
  "use strict";
  const esc = (s) => String(s == null ? "" : s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));

  /** opts: { input, list, live, onPick(candidate), hideOnPick: [elements], suggest: { state }, emptyNote }. Returns { close(), cancel() }. */
  function attach(opts) {
    const API = FF.api;
    const qEl = opts.input, sugEl = opts.list, liveEl = opts.live;
    const SUG = { list: [], active: -1, timer: 0, ctl: null, seq: 0 };
    function highlight(label, q) {
      const words = q.toLowerCase().split(/[\s,]+/).filter((w) => w.length > 0);
      return esc(label).replace(/[^\s,]+/g, (tok) => {
        const lo = tok.toLowerCase();
        const w = words.find((w) => lo.startsWith(w));
        return w ? `<mark>${tok.slice(0, w.length)}</mark>${tok.slice(w.length)}` : tok;
      });
    }
    function close() {
      sugEl.hidden = true; sugEl.innerHTML = ""; SUG.list = []; SUG.active = -1;
      qEl.setAttribute("aria-expanded", "false"); qEl.removeAttribute("aria-activedescendant");
    }
    function cancel() { close(); clearTimeout(SUG.timer); if (SUG.ctl) SUG.ctl.abort(); }
    function setActive(i) {
      SUG.active = i;
      sugEl.querySelectorAll("li[role=option]").forEach((li, k) => li.setAttribute("aria-selected", String(k === i)));
      if (i >= 0) { qEl.setAttribute("aria-activedescendant", "sug-" + i); const li = document.getElementById("sug-" + i); if (li) li.scrollIntoView({ block: "nearest" }); }
      else qEl.removeAttribute("aria-activedescendant");
    }
    function show(list, q, note) {
      SUG.list = list; SUG.active = -1;
      if (!list.length && !note) { close(); return; }
      sugEl.innerHTML = list.map((c, i) => {
        const [l1, ...rest] = c.label.split(", ");
        return `<li id="sug-${i}" role="option" aria-selected="false" data-i="${i}">${highlight(l1, q)}<span class="s2">${highlight(rest.join(", "), q)}</span></li>`;
      }).join("") + (note ? `<li class="note" role="presentation">${esc(note)}</li>` : "");
      sugEl.hidden = false; qEl.setAttribute("aria-expanded", "true");
      if (liveEl) liveEl.textContent = list.length ? `${list.length} suggestion${list.length > 1 ? "s" : ""}` : "";
    }
    function pick(i) {
      const c = SUG.list[i];
      if (!c) return;
      qEl.value = c.label;
      cancel();
      (opts.hideOnPick || []).forEach((el) => el && (el.hidden = true));
      if (c.exact) { opts.onPick(c); return; }
      // a street without a house number: put the cursor at the front so they can type it
      qEl.value = " " + c.label; qEl.focus(); qEl.setSelectionRange(0, 0);
      show([], "", "Add your house number at the start, then pick your address.");
    }
    qEl.addEventListener("input", () => {
      const q = qEl.value.trim();
      clearTimeout(SUG.timer);
      if (SUG.ctl) SUG.ctl.abort();
      if (q.length < 4 || !/[a-z]{2}/i.test(q)) { close(); return; }
      SUG.timer = setTimeout(async () => {
        const seq = ++SUG.seq, ctl = new AbortController();
        SUG.ctl = ctl;
        try {
          const list = await API.suggest(q, ctl.signal, 5, opts.suggest);
          if (seq !== SUG.seq || qEl.value.trim() !== q || document.activeElement !== qEl) return;
          show(list, q, list.length ? "" : (opts.emptyNote || "No matches yet; keep typing, or press Enter to search."));
        } catch (e) {
          if (e.name !== "AbortError" && seq === SUG.seq) close(); // suggestions are optional; Enter still works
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
        if (!sugEl.hidden && SUG.active >= 0) { e.preventDefault(); pick(SUG.active); }
        else close(); // falls through to the normal search
      } else if (e.key === "Escape") {
        if (!sugEl.hidden) { e.preventDefault(); close(); }
      } else if (e.key === "Tab") close();
    });
    // pointerdown (not click) so the input doesn't blur first and close the list
    sugEl.addEventListener("pointerdown", (e) => {
      const li = e.target.closest("li[role=option]");
      if (!li) return;
      e.preventDefault();
      pick(+li.dataset.i);
    });
    qEl.addEventListener("blur", () => setTimeout(close, 150));
    document.addEventListener("pointerdown", (e) => { if (!e.target.closest(".qwrap")) close(); });
    return { close, cancel };
  }
  FF.typeahead = { attach };
})(globalThis.FF = globalThis.FF || {});
