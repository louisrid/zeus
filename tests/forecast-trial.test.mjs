import test from "node:test";
import assert from "node:assert/strict";
import { currentTrial, captureTrial, settleTrial, coefficients, trialReport } from "../lib/forecast-trial.mjs";
import { advance } from "../lib/forecast-audit.mjs";
import { average } from "../jobs/projection_feeds.mjs";
import first from "../config/forecast-first-2026-27.mjs";
import blend from "../config/blend-xpts-2026-27.mjs";

const keys=["copilot","sideline","fplgo","cat","waseem","zaki","abhi"];
const snapshot={next_gw:17,gw_from:17,imported_at:"2026-12-25T16:00:00Z",parts_order:keys,
  coverage:Object.fromEntries(keys.map(k=>[k,{players:{17:220}}])),
  rows:Array.from({length:220},(_,i)=>({fpl_id:i+1,position:["GKP","DEF","MID","FWD"][i%4],
    parts:{17:[0,1,2,3,4,5,6]},minutes:[70],xpts:[3]}))};
const sheet={gameweek:17,captured_at:"2026-12-25T15:00:00Z",deadline_utc:"2026-12-26T11:00:00Z",
  clubs:Array.from({length:20},(_,i)=>{
    const names=Array.from({length:11},(_,j)=>String(i*11+j+1));
    return {rows:[names],ids:Object.fromEntries(names.map(x=>[x,Number(x)]))};
  })};
const now=Date.parse("2026-12-25T18:00:00Z");
const trial=captureTrial(snapshot,sheet,now);
test("equal share is exact per player, including zero and redistributing missing votes",()=>{
  assert.equal(average([0,1,2,3,4,5,6]),3);
  assert.equal(average([0,1,2,3,4,5,null]),2.5);
  assert.equal(average([null,null]),null);
  for (const row of blend.rows) for (const [g,parts] of Object.entries(row.parts??{}))
    assert.equal(row.xpts[+g-blend.gw_from],average(parts)??0);
  const partial=structuredClone(snapshot);
  partial.rows[0].parts[17][6]=null;
  const saved=captureTrial(partial,sheet,now);
  assert.equal(saved.rows[0][2],2.5);
  assert.equal(saved.rows[0][6],6);
  assert.equal(settleTrial(saved,new Map(snapshot.rows.map(r=>[r.fpl_id,0]))).seven,false);
});
test("pre-deadline regression matches the independent historical fit, no live points changed",()=>{
  assert.deepEqual(coefficients(17).map(n=>n.toFixed(6)),["0.194158","-0.064297","-0.169667","0.045470"]);
  assert.equal(first.rows.length,220);
  assert.equal(trial.rows[0][2],3);
  assert.equal(trial.rows[0][4],2);
  assert.equal(snapshot.rows[0].xpts[0],3);
  assert.ok(Math.abs(trial.rows[0][5]-(3+.194158+1.5*.045469795))<1e-7);
  assert.equal(currentTrial(snapshot),null);
  assert.equal(currentTrial({...snapshot,audit:{current:trial}}),trial);
  assert.equal(currentTrial({...snapshot,imported_at:trial.frozen,audit:{current:trial}}),null);
});
test("incomplete line-ups, wrong rounds and late captures are skipped",()=>{
  assert.equal(captureTrial(snapshot,sheet,Date.parse(sheet.deadline_utc)),null);
  assert.equal(captureTrial(snapshot,{...sheet,gameweek:18},now),null);
  const duplicate=structuredClone(sheet);
  duplicate.clubs[0].ids["1"]=2;
  assert.equal(captureTrial(snapshot,duplicate,now),null);
});
test("lock forecasts, wait for checked results, count one week once, train only later rounds",()=>{
  const event={id:17,finished:true,deadline_time:sheet.deadline_utc,data_checked:false};
  const results=snapshot.rows.map(r=>({fpl_id:r.fpl_id,weeks:{17:{points:r.fpl_id===1?-1:0}}}));
  const prev={...snapshot,audit:{current:trial}};
  const after=Date.parse("2026-12-28");
  const audit=advance(prev,[event],results,after);
  assert.equal(audit.history.length,0);
  assert.equal(audit.pending[17].trial.rows[0][2],3);
  event.data_checked=true;
  assert.equal(advance({audit},[event],results.slice(1),after).history.length,0);
  const scored=advance({audit},[event],results,after);
  assert.equal(scored.history.length,1);
  assert.equal(advance({audit:scored},[event],results,after).history.length,1);
  const report=trialReport({audit:scored});
  assert.deepEqual(report.sharedWeeks,[17]);
  assert.equal(report.scores[0].equalMAE,661/220);
  assert.equal(report.scores[1].n,55);
  assert.equal(report.reviewDue,false);
  assert.deepEqual(coefficients(17,scored.history),coefficients(17));
  assert.notDeepEqual(coefficients(18,scored.history),coefficients(17));
  const history=Array.from({length:10},(_,i)=>({...scored.history[0],g:i+17}));
  assert.equal(trialReport({audit:{history}},true).reviewDue,true);
  assert.equal(average([1,2,3]),2);
});
