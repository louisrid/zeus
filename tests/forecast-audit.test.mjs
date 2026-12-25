import test from "node:test";
import assert from "node:assert/strict";
import { advance,grade,summarise,trialWeights } from "../lib/forecast-audit.mjs";
import seed from "../config/forecast-history-2026-27.mjs";
const group="copilot+sideline+fplgo+waseem";
test("matched history uses seven common gameweeks and pre-deadline commits",()=>{
  for(const w of seed) assert.ok(w.provenance.zeus.time*1000<Date.parse(w.provenance.deadline));
  const stats=summarise(seed,group);
  assert.deepEqual(stats.weeks,[10,11,12,13,14,15,16]);
  assert.equal(stats.table[0].n,1540);
  assert.equal(stats.table[0].key,"waseem");
  assert.equal(stats.table[0].mae.toFixed(3),"2.313");
  assert.equal(summarise(seed,group,"all").table[0].n,4730);
  assert.equal(summarise(seed,group,"top","rmse").table[0].key,"mean");
  assert.equal(stats.trial.n,2);
});
test("score a common cohort, including zeroes, without using realised minutes",()=>{
  const rows=Array.from({length:221},(_,i)=>[i,i===220?99:0,i===220?1:2,4]);
  const r=grade({g:9,keys:["copilot","cat"],rows});
  assert.equal(r.groups["copilot+cat"].top.mean.mae,3);
  assert.equal(r.groups["copilot+cat"].all.mean.n,221);
  assert.equal(r.groups["copilot+cat"].top.copilot.bias,2);
});
test("pre-deadline snapshots lock, survive rollover and only settle once",()=>{
  const base={next_gw:17,gw_from:1,imported_at:"2026-12-25T18:00:00Z",parts_order:["copilot","cat"],
    coverage:{copilot:{players:{17:220}},cat:{players:{17:220}}},
    rows:Array.from({length:220},(_,i)=>({fpl_id:i,parts:{17:[1,3]}}))};
  const event={id:17,deadline_time:"2026-12-26T11:00:00Z",finished:true,data_checked:false};
  const now=Date.parse("2026-12-27");
  const results=base.rows.map(r=>({...r,weeks:{17:{points:0}}}));
  const audit=advance(base,[event],results,now);
  assert.equal(audit.history.length,0);
  assert.equal(audit.pending[17].rows.length,220);
  const done=advance({audit},[{...event,data_checked:true}],results,now);
  assert.equal(done.history[0].groups["copilot+cat"].top.mean.mae,2);
  assert.equal(advance({audit:done},[event],results,now).history.length,1);
  assert.equal(advance({...base,imported_at:event.deadline_time},[event],results,now).pending[17],undefined);
});
test("trial weights require five earlier rounds and cannot leak outcomes",()=>{
  assert.equal(trialWeights(["a","b"],[]),null);
  const weights=trialWeights(["a","b"],Array(5).fill({a:{mse:1},b:{mse:4}}));
  assert.ok(weights[0]>weights[1]);
  assert.equal(weights[0]+weights[1],1);
});

test("an implausibly scaled forecast is excluded and labelled", async ()=>{
  const {selectColumns}=await import("../jobs/projection_feeds.mjs");
  const rejected={};
  const result=selectColumns([{key:"abhi",scores:new Map(Array.from({length:100},(_,i)=>[i,i]))}],100,rejected);
  assert.equal(result.length,0);
  assert.equal(rejected.abhi,"Unusual score distribution");
});
