#!/usr/bin/env node
// Monthly price-label watch. Fetches each provider's official price label page, hashes the
// visible text, and compares with .github/label-hashes.json. Prints a Markdown report of
// changes and writes the new hashes. Never edits prices: a human reviews and updates providers.json.
//   node scripts/label-watch.mjs [--write]
import { readFileSync, writeFileSync, existsSync } from "node:fs";
import { createHash } from "node:crypto";

const root = new URL("..", import.meta.url);
const providers = JSON.parse(readFileSync(new URL("providers.json", root), "utf8")).providers;
const hashFile = new URL(".github/label-hashes.json", root);
const old = existsSync(hashFile) ? JSON.parse(readFileSync(hashFile, "utf8")) : {};

const textOf = (html) => html
  .replace(/<script[\s\S]*?<\/script>|<style[\s\S]*?<\/style>|<noscript[\s\S]*?<\/noscript>/gi, " ")
  .replace(/<[^>]+>/g, " ")
  .replace(/&[a-z#0-9]+;/gi, " ")
  .replace(/\s+/g, " ")
  .trim();
// Keep only lines that look like prices or speeds, so rotating banners don't trigger alerts.
const priceLines = (t) => (t.match(/[^.]{0,80}(\$\s?\d[\d,.]*|\d+\s?(Mbps|Gbps|Gig))[^.]{0,80}/gi) || []).map((s) => s.trim()).sort();

const urls = [...new Set(providers.map((p) => p.label_url).filter(Boolean))];
const now = {}, changed = [], failed = [];
for (const url of urls) {
  try {
    const res = await fetch(url, { headers: { "User-Agent": "Mozilla/5.0 (compatible; fiber-finder-label-watch; +https://github.com/xal3xhx/fiber-finder)" }, redirect: "follow" });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const type = res.headers.get("content-type") || "";
    if (!/text\/html|text\/plain/.test(type)) {
      // spreadsheet/PDF labels: fingerprint the raw file instead of scanning text
      const h = createHash("sha256").update(Buffer.from(await res.arrayBuffer())).digest("hex").slice(0, 16);
      now[url] = { hash: h, sample: [`(${type.split(";")[0] || "file"})`] };
      if (old[url] && old[url].hash !== h) changed.push(url);
      continue;
    }
    const lines = priceLines(textOf(await res.text()));
    if (!lines.length) throw new Error("no prices found on page (layout change or bot wall?)");
    const h = createHash("sha256").update(lines.join("\n")).digest("hex").slice(0, 16);
    now[url] = { hash: h, sample: lines.slice(0, 6) };
    if (old[url] && old[url].hash !== h) changed.push(url);
  } catch (e) {
    failed.push(`${url}: ${e.message}`);
    if (old[url]) now[url] = old[url];
  }
}
const who = (url) => providers.filter((p) => p.label_url === url).map((p) => p.name).join(", ");
const report = [];
if (changed.length) {
  report.push("The price pages below changed since the last check. Review them and update `providers.json` (then run `node scripts/build-providers.mjs`).", "");
  for (const u of changed) report.push(`- **${who(u)}**: ${u}`);
}
if (failed.length) report.push("", "Couldn't check:", ...failed.map((f) => `- ${f}`));
console.log(report.join("\n") || "No changes.");
if (process.argv.includes("--write")) writeFileSync(hashFile, JSON.stringify(now, null, 1) + "\n");
if (process.env.GITHUB_OUTPUT) {
  writeFileSync(process.env.GITHUB_OUTPUT, `changed=${changed.length ? "true" : "false"}\nfailed=${failed.length ? "true" : "false"}\n`, { flag: "a" });
  writeFileSync("label-report.md", report.join("\n") + "\n");
}
