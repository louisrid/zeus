import test from "node:test";
import assert from "node:assert/strict";
import { score, checkRun, average, selectColumns, indexPlayers, cachedGo } from "../jobs/projection_feeds.mjs";
const when = "2026-12-25T07:00:00Z";
const ctx = { season: "2026-27", gw: 17, now: Date.parse(when) + 3600000,
  deadline: Date.parse("2026-12-26T11:00:00Z"), ids: new Set([12]) };

test("one vote per valid model, with genuine zeroes and no missing-value penalty", () => {
  assert.equal(average([1,2,3,4,5,6,7]), 4);
  assert.equal(average([0,2,3,null,undefined,NaN]), 1.67);
  assert.equal(average([null]), null);
  assert.equal(score("  "), null);
  assert.equal(score(false), null);
  assert.equal(score("0"), 0);
  assert.equal(score("1.5"), 1.5);
});

test("only current snapshots with matching deadlines are eligible", () => {
  checkRun(ctx, 17, when, "2026-12-26T11:00:00Z");
  assert.throws(() => checkRun(ctx, 16, when));
  assert.throws(() => checkRun(ctx, 17, when, "2026-12-27T11:00:00Z"));
  assert.throws(() => checkRun(ctx, 17, "2026-12-01"));
  assert.throws(() => checkRun(ctx, 17, null));
});

test("drop a mirror or incomplete feed, retain genuinely different models", () => {
  const series = (key, delta, count = 70) => ({ key, scores: new Map(Array.from({length:count}, (_, i) => [i, i/10 + delta])) });
  const cols = [series("copilot",1), series("mirror",1.001), series("second",2), series("partial",5,9), series("second",7)];
  assert.deepEqual(selectColumns(cols,70).map(c=>c.key), ["copilot","second"]);
});

test("one player per feed and no accidental joins to unrelated IDs", () => {
  const index = ids => indexPlayers(ctx, ids, id=>id, ()=>[4.5]);
  assert.deepEqual([...index([12,33])], [[12,[4.5]]]);
  assert.throws(()=>index([12,12]));
});

test("cached FPL GO data expires after 24 hours and cannot roll into the next GW", () => {
  const old = {season:"2026/27", imported_at:when, coverage:{fplgo:{gameweeks:[17,18]}}, rows:[{fpl_id:12,parts:{17:[4,5,6]}}]};
  assert.deepEqual(cachedGo(old,ctx).byId.get(12),[5,null]);
  assert.equal(cachedGo(old,{...ctx,gw:18}),null);
  const newer = {...old, parts_order:["sideline","fplgo","copilot"], imported_at:new Date(ctx.now).toISOString(),
    coverage:{fplgo:{generated_at:when,players:{17:1}}}};
  assert.equal(cachedGo(newer,{...ctx,now:Date.parse(when)+86400000}),null);
});
