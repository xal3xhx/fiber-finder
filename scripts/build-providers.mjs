#!/usr/bin/env node
// Builds js/providers-data.js (what the page loads; works from file://) from providers.json
// (the human-edited source of truth). Run after editing providers.json:  node scripts/build-providers.mjs
import { readFileSync, writeFileSync } from "node:fs";

const root = new URL("..", import.meta.url);
const data = JSON.parse(readFileSync(new URL("providers.json", root), "utf8"));

const errors = [];
const ids = new Set();
const techs = new Set(["fiber", "cable", "dsl", "wireless", "satellite", "other"]);
const planTechs = new Set(["fiber", "cable", "dsl", "fixed_wireless", "cellular", "satellite"]);
if (!/^\d{4}-\d{2}-\d{2}$/.test(data.checked || "")) errors.push("top-level 'checked' must be YYYY-MM-DD");
for (const p of data.providers || []) {
  const where = `provider ${p.id || "?"}`;
  if (!p.id || ids.has(p.id)) errors.push(`${where}: missing or duplicate id`);
  ids.add(p.id);
  if (!p.name) errors.push(`${where}: missing name`);
  if (!p.company) errors.push(`${where}: missing company`);
  if ("notes" in p) errors.push(`${where}: remove 'notes': providers.json is published, keep research notes elsewhere`);
  for (const t of p.techs || []) if (!techs.has(t)) errors.push(`${where}: unknown tech '${t}'`);
  for (const u of [p.website, p.label_url].filter(Boolean)) if (!/^https:\/\//.test(u)) errors.push(`${where}: URL must be https: ${u}`);
  for (const pl of p.plans || []) {
    if (pl.technology && !planTechs.has(pl.technology)) errors.push(`${where} plan ${pl.name}: unknown technology '${pl.technology}'`);
    for (const k of ["regular_monthly", "promo_monthly", "down_mbps", "up_mbps"]) {
      if (pl[k] != null && (typeof pl[k] !== "number" || pl[k] < 0)) errors.push(`${where} plan ${pl.name}: ${k} must be a number or null`);
    }
    if (pl.regular_monthly == null && pl.promo_monthly == null) errors.push(`${where} plan ${pl.name}: needs a regular or promo price (or drop the plan)`);
  }
}
if (errors.length) { console.error(errors.join("\n")); process.exit(1); }

// Only what the page needs ships to visitors.
const KEEP = ["id", "company", "company_name", "name", "aliases", "techs", "phone", "website", "label_url", "plans"];
const pub = { checked: data.checked, providers: data.providers.map((p) => Object.fromEntries(KEEP.filter((k) => k in p).map((k) => [k, p[k]]))) };
const out = `/* Generated from providers.json by scripts/build-providers.mjs. Do not edit by hand. */\n` +
  `globalThis.FF = globalThis.FF || {};\nglobalThis.FF.providersData = ${JSON.stringify(pub, null, 1)};\n`;
writeFileSync(new URL("js/providers-data.js", root), out);
console.log(`ok: ${data.providers.length} providers, checked ${data.checked}`);
