import { parseCsv } from "./xpts_audit.mjs";

const raw = "https://raw.githubusercontent.com";
const forecast = raw + "/zaki2993/fpl-forecast/master/docs";
const get = async (url, csv = false) => {
  const response = await fetch(url, { signal: AbortSignal.timeout(15000) });
  if (!response.ok) throw new Error("HTTP " + response.status);
  return csv ? parseCsv(await response.text()) : response.json();
};

export function score(value) {
  if (typeof value !== "number" && (typeof value !== "string" || !value.trim())) return null;
  const n = Number(value);
  return Number.isFinite(n) && n >= -10 && n <= 100 ? n : null;
}

export function checkRun(ctx, gw, timestamp, deadline) {
  const time = Date.parse(timestamp);
  if (+gw !== ctx.gw || (deadline && Date.parse(deadline) !== ctx.deadline))
    throw new Error("different round or deadline");
  if (!Number.isFinite(time) || time > ctx.now + 300000 || time >= ctx.deadline || ctx.now - time > 7 * 86400000)
    throw new Error("invalid or stale snapshot");
}

// All four sources publish gameweek totals. In particular a duplicate id is
// not a second fixture. Abhi uses the persistent FPL code, not the season id.
export function indexPlayers(ctx, players, identify, values) {
  const result = new Map();
  for (const p of players) {
    const id = identify(p);
    if (!ctx.ids.has(id)) continue;
    if (result.has(id)) throw new Error("duplicate player " + id);
    result.set(id, values(p).map(score));
  }
  return result;
}

export const extras = [
  { key: "cat", name: "FPL Cat", url: "https://fplcat.com", async read(ctx) {
    const feed = await get("https://fplcat.com/api/v1/projections");
    checkRun(ctx, feed.gameweek, feed.computed_at, feed.deadline);
    return { gws: [ctx.gw], at: feed.computed_at,
      byId: indexPlayers(ctx, feed.players, p => +p.id, p => [p.xp]) };
  }},
  { key: "waseem", name: "FPL Predictor (Waseem)", url: "https://github.com/amanwaseem/fpl-predictor", async read(ctx) {
    const rows = await get(raw + "/amanwaseem/fpl-predictor/main/predictions/gw" + ctx.gw + "_gbm-v1.csv", true);
    for (const p of rows) {
      checkRun(ctx, p.gameweek, p.generated_at_utc, p.deadline_utc);
      if (p.model_version !== "gbm-v1" || p.snapshot_id !== rows[0].snapshot_id) throw new Error("mixed snapshots");
    }
    return { gws: [ctx.gw], at: rows[0].generated_at_utc,
      byId: indexPlayers(ctx, rows, p => +p.player_id, p => [p.predicted_points]) };
  }},
  { key: "zaki", name: "FPL Forecast (Zaki)", url: "https://github.com/zaki2993/fpl-forecast", async read(ctx) {
    const [meta, rows] = await Promise.all([get(forecast + "/team.json"), get(forecast + "/predictions.csv", true)]);
    checkRun(ctx, meta.next_gw, meta.snapshot_time, meta.deadline);
    if (meta.status !== "ok" || meta.season !== ctx.season || !meta.run_id ||
        !meta.gws?.length || meta.gws.some((g, i) => g !== ctx.gw + i || g > 38) ||
        rows.some(p => p.run_id !== meta.run_id || +p.next_gw !== ctx.gw)) throw new Error("inconsistent forecast run");
    return { gws: meta.gws, at: meta.snapshot_time,
      byId: indexPlayers(ctx, rows, p => +p.element, p => meta.gws.map((_, i) => p["pred_" + i])) };
  }},
  { key: "abhi", name: "FPL Predictor (Abhi)", url: "https://github.com/Abhi-red/FPL--Predictor", async read(ctx) {
    const { meta, players } = await get(raw + "/Abhi-red/FPL--Predictor/main/site/data/players.json");
    checkRun(ctx, meta.gameweek, meta.generated_at);
    if (meta.season !== ctx.season) throw new Error("wrong season");
    return { gws: [ctx.gw], at: meta.generated_at,
      byId: indexPlayers(ctx, players, p => ctx.byCode.get(+p.player_id), p => [p.manager_points]) };
  }},
];

export async function getContext(copilot) {
  const data = await get("https://fantasy.premierleague.com/api/bootstrap-static/");
  const next = data.events.find(e => e.is_next);
  const now = Date.now(), deadline = Date.parse(next?.deadline_time);
  if (!next || !(deadline > now)) throw new Error("no upcoming deadline");
  return { events: data.events, gw: next.id, now, deadline, season: copilot.season.replace("/", "-"),
    ids: new Set(copilot.rows.map(p => +p.fpl_id)),
    byCode: new Map(data.elements.map(p => [p.code, p.id])) };
}

// Compare whole player columns, never individual ties. Ignore non-playing
// zeros. Rounding to tenths also catches a mirror with reduced precision.
export function isCopy(left, right) {
  let shared = 0, equal = 0;
  for (const [id, a] of left) {
    const b = right.get(id);
    if (!Number.isFinite(a) || !Number.isFinite(b) || Math.max(a, b) < 1) continue;
    shared++;
    if (Math.round(a * 10) === Math.round(b * 10)) equal++;
  }
  return shared >= 30 && equal / shared >= 0.98;
}

export function selectColumns(columns, playerCount, rejected = {}) {
  const accepted = [];
  for (const column of columns) {
    if (accepted.some(c => c.key === column.key)) continue;
    {
      const values = [...column.scores.values()];
      if (values.length < playerCount * 0.8) rejected[column.key] = "Incomplete player list";
      else if (new Set(values).size < 10 || values.filter(x => x >= 1).length < playerCount * .05 ||
               values.filter(x => x > 20).length > playerCount * .02) rejected[column.key] = "Unusual score distribution";
      else if (accepted.some(c => isCopy(c.scores, column.scores))) rejected[column.key] = "Duplicate predictions";
      if (rejected[column.key]) continue;
    }
    accepted.push(column);
  }
  return accepted;
}

export function average(values) {
  const present = values.filter(Number.isFinite);
  if (!present.length) return null;
  return Math.round((present.reduce((a, b) => a + b, 0) / present.length + 1e-10) * 100) / 100;
}

// Use only a recent same-round FPL GO import. Preserve the original time
// across repeated outages so re-importing never extends the 24-hour limit.
export function cachedGo(previous, ctx) {
  const info = previous?.coverage?.fplgo;
  const legacy = !previous?.parts_order && Array.isArray(info?.gameweeks);
  const at = legacy ? previous?.imported_at : info?.generated_at;
  const age = ctx.now - Date.parse(at);
  const gws = legacy ? info.gameweeks : Object.keys(info?.players || {}).map(Number);
  const slot = legacy ? 1 : previous?.parts_order?.indexOf("fplgo");
  if (!(age >= 0 && age < 86400000) || gws[0] !== ctx.gw || !(slot >= 0) ||
      previous.season?.replace("/", "-") !== ctx.season) return null;
  return { gws, at, cached: true, byId: new Map(previous.rows.map(row =>
    [+row.fpl_id, gws.map(gw => score(row.parts?.[gw]?.[slot]))])) };
}
