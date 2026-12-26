import { currentTrial, settleTrial } from "./forecast-trial.mjs";
// Each comparison uses exactly the same players for every model. Pick the
// top 220 before observing outcomes. Include no-shows and negative points.
export const names = { copilot:"FPL Copilot", sideline:"Sideline Quant", fplgo:"FPL GO",
  waseem:"Waseem", zaki:"Zaki", abhi:"Abhi", cat:"FPL Cat", mean:"Equal average", trial:"Weighted trial" };
const order = Object.keys(names).slice(0,7);
const fixed = [1,3,4,6,7].map(n => order.slice(0,n));
const sum = values => values.reduce((a,b) => a+b, 0);
const mean = values => sum(values) / values.length;
const round = x => Math.round(x*1e6)/1e6;
const err = errors => ({ n:errors.length, mae:round(mean(errors.map(Math.abs))),
  mse:round(mean(errors.map(x=>x*x))), bias:round(mean(errors)) });

// Compare a conservative alternative in shadow only. Use previous matching
// rounds, never the week being tested. A single win cannot set live weights.
export function trialWeights(keys, previous) {
  if (previous.length < 5 || keys.length < 2) return null;
  const prior = previous.slice(-10);
  const inv = keys.map(k => 1 / Math.max(.01, mean(prior.map(s=>s[k].mse))));
  return inv.map(x => .5 / keys.length + .5 * x / sum(inv));
}

export function grade({g,keys,rows,provenance}, past = []) {
  const groups = {};
  const present = order.filter(k=>keys.includes(k));
  const cohorts = [...fixed, present];
  for (const subset of cohorts) {
    const id = subset.join("+");
    if (!id || groups[id] || !subset.every(k=>keys.includes(k))) continue;
    const indices = subset.map(k=>keys.indexOf(k)+2);
    const weights = trialWeights(subset,past.filter(w=>w.g<g && w.groups[id]).sort((a,b)=>a.g-b.g).map(w=>w.groups[id].top));
    const ranked = [];
    for (const row of rows) {
      const predictions = indices.map(i=>row[i]);
      if (!predictions.every(Number.isFinite)) continue;
      ranked.push({ id:row[0], actual:row[1], predictions, xp:mean(predictions) });
    }
    ranked.sort((a,b)=>b.xp-a.xp || a.id-b.id);
    if (ranked.length<220 || ranked.some(r=>!Number.isFinite(r.actual))) continue;
    const metrics = pool => {
      const stats = Object.fromEntries(subset.map((k,i)=>[k,err(pool.map(r=>r.predictions[i]-r.actual))]));
      if (subset.length>1) stats.mean=err(pool.map(r=>r.xp-r.actual));
      if (weights) stats.trial=err(pool.map(r=>sum(r.predictions.map((p,i)=>p*weights[i]))-r.actual));
      return stats;
    };
    groups[id]={top:metrics(ranked.slice(0,220)),all:metrics(ranked)};
  }
  return {g,keys:present,groups,provenance};
}

export function summarise(records, group, pool="top", metric="mae") {
  const weeks=records.filter(w=>w.groups[group]).sort((a,b)=>a.g-b.g).slice(-10);
  const stats=weeks.map(w=>w.groups[group][pool]);
  function values(key,rows) {
    const n=sum(rows.map(s=>s[key].n));
    const avg = field=>sum(rows.map(s=>s[key][field]*s[key].n))/n;
    return {key,n,mae:avg("mae"),rmse:Math.sqrt(avg("mse")),bias:avg("bias")};
  }
  const table=Object.keys(stats[0] || {}).filter(k=>k!=="trial").map(k=>values(k,stats)).sort((a,b)=>a[metric]-b[metric]);
  const trials=stats.filter(s=>s.trial);
  return {weeks:weeks.map(w=>w.g),table,trial:trials.length ? {n:trials.length,weighted:values("trial",trials),equal:values("mean",trials)} : null};
}

// The current file already contains this round. At rollover, keep its final
// pre-deadline values until the official API marks scores final and checked.
export function advance(previous, events, actuals, now) {
  const history = [...(previous?.audit?.history || [])];
  const pending = {...previous?.audit?.pending};
  const g=previous?.next_gw;
  const event=events.find(e=>e.id===g);
  const saved=Date.parse(previous?.imported_at);
  const deadline=Date.parse(event?.deadline_time);
  if (event && saved<deadline && now>=deadline && previous.parts_order && !history.some(w=>w.g===g)) {
    const keys=previous.parts_order.filter(k=>previous.coverage[k]?.players?.[g]);
    const rows=previous.rows.map(r=>[r.fpl_id,...keys.map(k=>
      r.parts?.[g]?.[previous.parts_order.indexOf(k)] ?? (keys.length===1 && k==="copilot" && !r.missing_gws?.includes(g) ? r.xpts[g-previous.gw_from] : null))]);
    const trial=currentTrial(previous);
    pending[g]={g,keys,rows,...(trial && Date.parse(trial.deadline)===deadline ? {trial} : {}),provenance:{saved:previous.imported_at,deadline:event.deadline_time}};
  }
  for (const snapshot of Object.values(pending)) {
    const gw=snapshot.g, e=events.find(w=>w.id===gw);
    if (!e?.finished || !e.data_checked || history.some(w=>w.g===gw)) continue;
    const points=new Map(actuals.map(r=>[r.fpl_id,r.weeks?.[gw]?.points]));
    const rows=snapshot.rows.map(([id,...values])=>[id,points.get(id),...values]);
    const result=grade({...snapshot,rows},history);
    if (snapshot.trial) {
      const calibration=settleTrial(snapshot.trial,points);
      if (!calibration) continue;
      result.calibration=calibration;
    }
    if (!Object.keys(result.groups).length && !result.calibration) continue;
    history.push(result);
    delete pending[gw];
  }
  return {history,pending};
}
