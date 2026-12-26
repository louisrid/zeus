/* Rebuild per-player xPTS from independent forecasts. Copilot supplies
   the full-season base and identity list, other columns can be missing. */
import { extras, cachedGo, getContext, score, selectColumns, average, checkRun } from "./projection_feeds.mjs";
import { advance } from "../lib/forecast-audit.mjs";
import { captureTrial } from "../lib/forecast-trial.mjs";
import { readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { pathToFileURL } from "node:url";

const OUT_PATH = path.join(process.cwd(), "config", "blend-xpts-2026-27.mjs");
const COPILOT_URL = pathToFileURL(path.join(process.cwd(), "config", "external-xpts-2026-27.mjs")).href;
const SIDELINE_URL = "https://sidelinequant.com/data/latest.json";
const FPLGO_URL = (page) => `https://www.fpl-go.com/forecasts?horizon=5&sort=points&page=${page}`;
const HEADERS = { "User-Agent": "Mozilla/5.0 (FPLBot projections reader)", Accept: "*/*" };

const num = score;

/* latest.json is a redirect that can lag a round behind (on 2 Nov it still pointed at GW9, which then
   answered 404 "only gameweek 10 is currently published"). When it fails, the error names the published
   round, and that round's own file is read instead. */
async function fetchSidelineJson(url) {
  const res = await fetch(url, { signal: AbortSignal.timeout(15000), headers: { ...HEADERS, Accept: "application/json" } });
  let body = null; try { body = await res.json(); } catch { /* not JSON */ }
  return { ok: res.ok, status: res.status, body };
}
async function readSideline() {
  let { ok, status, body } = await fetchSidelineJson(SIDELINE_URL);
  if ((!ok || !Array.isArray(body?.rows) || !body.rows.length) && Number.isInteger(Number(body?.available))) {
    ({ ok, status, body } = await fetchSidelineJson(`https://sidelinequant.com/data/gw/${Number(body.available)}/projections.json`));
  }
  if (!ok || !Array.isArray(body?.rows) || !body.rows.length) throw new Error(`HTTP ${status}${body?.detail ? `: ${body.detail}` : ""}`);
  const data = body;
  const gw = Number(data.gameweek);
  const byId = new Map();
  /* Rows are per fixture: a double gameweek has two rows, summed into the gameweek total. */
  for (const row of data.rows || []) {
    const id = Number(row.player_id);
    const xp = num(row.xP), mins = Number(row.e_mins);
    if (!Number.isFinite(id) || xp === null) continue;
    const cur = byId.get(id) || { xp: 0, mins: 0 };
    cur.xp += xp; cur.mins += Number.isFinite(mins) ? mins : 0;
    byId.set(id, cur);
  }
  return { gw, byId, generated_at: data.generated_at || null };
}

async function readFplGo() {
  const byId = new Map();
  let gws = null;
  let pages = 1;
  for (let page = 1; page <= pages; page += 1) {
    const res = await fetch(FPLGO_URL(page), { signal: AbortSignal.timeout(15000), headers: HEADERS });
    if (!res.ok) throw new Error(`page ${page}: HTTP ${res.status}`);
    const html = await res.text();
    if (page === 1) {
      const m = html.match(/(\d+) of (\d+)/);
      pages = m ? Math.min(60, Number(m[2])) : 1;
    }
    const table = html.slice(html.indexOf("<table"), html.indexOf("</table>"));
    if (!gws) {
      gws = [...table.matchAll(/<th[^>]*>\s*GW(\d+)\s*<\/th>/g)].map((m) => Number(m[1]));
      if (!gws.length) throw new Error("no gameweek columns found");
    }
    for (const tr of table.split("<tr").slice(1)) {
      const idMatch = tr.match(/name="compare" value="(\d+)"/);
      if (!idMatch) continue;
      const cells = [...tr.matchAll(/<td[^>]*>([\s\S]*?)<\/td>/g)].map((m) => m[1].replace(/<[^>]+>/g, "").trim());
      /* cells[0] is the compare box; the next gws.length cells are the gameweek figures. */
      const values = cells.slice(1, 1 + gws.length).map(num);
      byId.set(Number(idMatch[1]), values);
    }
  }
  return { gws, byId, pages };
}

export async function main() {
  const copilot = (await import(`${COPILOT_URL}?t=${Date.now()}`)).default;
  const length = copilot.rows[0]?.xpts?.length || 38;

  const start = Number(copilot.gw_from) || 1;
  const gws = Array.from({ length }, (_, i) => start + i);
  const sources = [
    { key: "copilot", name: "FPL Copilot", url: copilot.source_url,
      read: () => ({ gws, at: copilot.imported_at, byId: new Map(copilot.rows.map(r =>
        [+r.fpl_id, r.xpts.map((v, i) => r.missing_gws?.includes(start + i) ? null : score(v))])) }) },
    { key: "sideline", name: "Sideline Quant", url: "https://sidelinequant.com/data", async read(ctx) {
      const sq = await readSideline();
      checkRun(ctx, sq.gw, sq.generated_at);
      return { gws: [sq.gw], at: sq.generated_at, minutes: sq.byId,
        byId: new Map([...sq.byId].map(([id, r]) => [id, [r.xp]])) };
    }},
    { key: "fplgo", name: "FPL GO", url: "https://www.fpl-go.com/forecasts", async read(ctx) {
      try {
        const go = await readFplGo();
        if (go.gws[0] !== ctx.gw || go.byId.size < ctx.ids.size * 0.8) throw new Error("stale or incomplete round");
        return { ...go, at: new Date().toISOString() };
      } catch (err) {
        const previous = await import(pathToFileURL(OUT_PATH).href + "?t=" + Date.now()).catch(() => null);
        const saved = cachedGo(previous?.default, ctx);
        if (!saved) throw err;
        console.warn("FPL GO: " + err.message + ". Using snapshot from " + saved.at);
        return saved;
      }
    }},
    ...extras,
  ];
  const ctx = await getContext(copilot);
  const excluded = {};
  const feeds = await Promise.all(sources.map(async source => {
    try { return { ...source, ...await source.read(ctx) }; }
    catch (e) {
      if (source.key === "copilot") throw e;
      excluded[source.key] = /stale|different round/.test(e.message) ? "Out of date" : "Unavailable";
      console.warn(source.name + " skipped: " + e.message);
      return null;
    }
  }));
  const coverage = {};
  const weeks = {};
  for (const gw of gws) {
    const candidates = [];
    for (const feed of feeds) {
      const index = feed?.gws.indexOf(gw) ?? -1;
      if (index < 0) continue;
      const scores = new Map();
      for (const [id, points] of feed.byId) {
        if (ctx.ids.has(id) && Number.isFinite(points[index])) scores.set(id, points[index]);
      }
      if (scores.size) candidates.push({ key: feed.key, feed, scores });
    }
    const selected = selectColumns(candidates, ctx.ids.size, gw === ctx.gw ? excluded : {});
    weeks[gw] = new Map(selected.map(c => [c.key, c]));
    for (const { key, feed, scores } of selected) {
      coverage[key] ??= { name: feed.name, url: feed.url, generated_at: feed.at || null, cached: !!feed.cached, players: {} };
      coverage[key].players[gw] = scores.size;
    }
    if (gw >= ctx.gw && selected.length !== candidates.length)
      console.warn("GW" + gw + " incomplete or duplicate columns skipped:", candidates.filter(c => !weeks[gw].has(c.key)).map(c => c.key));
  }
  if (!weeks[ctx.gw]?.size) throw new Error("No usable projections for the upcoming round");
  // Keep the original three slots stable for older readers.
  const order = ["sideline", "fplgo", "copilot", ...extras.map(s => s.key)];
  const rows = copilot.rows.map(row => {
    const id = +row.fpl_id, xpts = [], minutes = [], parts = {};
    for (const gw of gws) {
      const selected = weeks[gw];
      const values = order.map(key => selected.get(key)?.scores.get(id) ?? null);
      xpts.push(average(values) ?? 0);
      if (selected.size > 1 || !selected.has("copilot")) parts[gw] = values;
      const sq = selected.get("sideline")?.feed.minutes.get(id)?.mins;
      minutes.push(average([row.minutes?.[gw - start], sq]) ?? 0);
    }
    return { ...row, xpts, minutes, parts, total: Math.round(xpts.reduce((a, b) => a + b, 0) * 10) / 10,
      display_minutes: minutes[0] };
  });
  const active = Object.values(coverage);
  const used = active.map(s => s.name);
  const previous = (await import(pathToFileURL(OUT_PATH).href + "?history=" + Date.now()).catch(e => {
    if (e.code !== "ERR_MODULE_NOT_FOUND") throw e;
    return {};
  })).default;
  const results = (await import("../config/season-actuals-2026-27.mjs")).default;
  // Both pulls must agree that scores are final. The events feed can roll
  // over in between the earlier live scores pull and this import.
  const events = ctx.events.map(e => ({...e, data_checked:e.data_checked &&
    (results.checked_gameweeks ?? results.gameweeks_played).includes(e.id)}));
  const audit = advance(previous, events, results.rows, Date.now());
  if (Date.now() >= ctx.deadline) throw new Error("Deadline passed during import");
  for (const source of sources) {
    if (!coverage[source.key]?.players[ctx.gw]) excluded[source.key] ??= "No current forecast";
  }
  const payload = { ...copilot, audit, excluded, source: "Mean of " + used.join(", "), source_url: active.map(s => s.url).join(", "),
    imported_at: new Date().toISOString(), sources_used: used, coverage, next_gw: ctx.gw, parts_order: order,
    attribution: [coverage.sideline && "Sideline Quant (CC BY 4.0) https://sidelinequant.com",
      coverage.cat && "Projections: FPL Cat model https://fplcat.com", ...extras.slice(1).filter(e => coverage[e.key]).map(e => e.name + " " + e.url)].filter(Boolean).join(". "),
    blend_policy: "Equal mean of available forecasts per player and gameweek. Nulls excluded. See parts_order for inputs.",
    rows };
  try {
    const sheet=JSON.parse(await readFile(path.join(process.cwd(),"config","lineups.json"),"utf8"));
    audit.current=captureTrial(payload,sheet);
    if (!audit.current) console.warn("No matching predicted XI for the xPTS trial.");
  } catch (error) {
    console.warn("xPTS trial skipped",error.message);
  }
  if (Date.now() >= ctx.deadline) throw new Error("Deadline passed during import");
  const header = "/* Generated by jobs/blend_xpts_pull.mjs. */\nconst DATA = ";
  await writeFile(OUT_PATH, header + JSON.stringify(payload) + ";\nexport default DATA;\n", "utf8");
  console.log("GW" + ctx.gw, [...weeks[ctx.gw]].map(([k, v]) => [k, v.scores.size]));
}

if (import.meta.url === pathToFileURL(process.argv[1] || "").href) {
  main().catch(error => { console.error(error); process.exit(1); });
}
