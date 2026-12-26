"use client";

import React from "react";
import { T, S, lang, val } from "../../lib/ui";
import { currentTrial, trialReport } from "../../lib/forecast-trial.mjs";
import blend from "../../config/blend-xpts-2026-27.mjs";

const trial = currentTrial(blend);
const byId = new Map(blend.rows.map(r=>[r.fpl_id,r]));
const forecasts=(trial?.rows || []).map(([id,position,mean,minutes,,adjusted,count])=>({
  id,position,mean,minutes,adjusted,count,name:byId.get(id).name,club:byId.get(id).club
})).sort((a,b)=>b.mean-a.mean);
const label={all:"All",GKP:"Keepers",DEF:"Defenders",MID:"Midfielders",FWD:"Forwards"};
const input={...lang(14,700),background:T.row,borderRadius:S.radiusSm,minHeight:40,maxWidth:"100%",padding:"0 10px"};
const row={display:"grid",gridTemplateColumns:"minmax(0,1fr) 68px 76px",alignItems:"center",gap:4,padding:"7px 0",textAlign:"right"};
const norm=s=>s.normalize("NFD").replace(/[\u0300-\u036f]/g,"").toLowerCase().trim();

export default function MinutesTrial() {
  const [seven,setSeven]=React.useState(false);
  const [metric,setMetric]=React.useState("RMSE");
  const [search,setSearch]=React.useState("");
  const report=trialReport(blend,seven);
  const filtered=forecasts.filter(p=>norm(p.name+" "+p.club).includes(norm(search)));
  return <section aria-label="Minutes adjustment test" style={{background:T.plate,borderRadius:S.radiusSm,padding:14,...lang(14,600),lineHeight:1.45}}>
    <div style={{display:"flex",alignItems:"center",justifyContent:"space-between",flexWrap:"wrap",gap:6}}>
      <h3 style={{...lang(18,700),margin:0}}>Minutes adjustment test</h3>
      <span style={lang(14,700,T.green)}>{report.reviewDue?"Weight review due":report.sharedWeeks.length+" of 10 shared weeks"}</span>
    </div>
    <p style={{margin:"8px 0"}}>Each available forecast gets an equal share in Model average. The test adjusts that average using expected minutes and how much the models disagree. It never changes your team’s xPTS.</p>
    {trial && <details>
      <summary style={{cursor:"pointer",...lang(15,700,T.xp),padding:"6px 0"}}>GW{trial.g} · Compare {report.starters} predicted starters</summary>
      <div style={{marginBottom:10}}>{report.sevenStarters} have all seven forecasts. The last saved comparison before the deadline is scored.</div>
      <input type="search" aria-label="Find a predicted starter" placeholder="Search player or club code" value={search}
        onChange={e=>setSearch(e.target.value)} style={{...input,width:"100%",boxSizing:"border-box"}} />
      <div style={{...row,...lang(13,700)}}><span style={{textAlign:"left"}}>Player</span><span>Equal</span><span>Adjusted</span></div>
      <div tabIndex={0} aria-label="Forecast comparison" style={{maxHeight:310,overflowY:"auto"}}>
        {!filtered.length && <p>No predicted starter found.</p>}
        {filtered.map(p=><div key={p.id} style={{...row,borderTop:"1px solid "+T.track}}>
          <span style={{textAlign:"left",overflowWrap:"anywhere"}}>{p.name}<br/><small>{p.club} · {p.position} · {Math.round(p.minutes)} min</small></span>
          <span style={val(16,T.xp)}>{p.mean.toFixed(2)}</span><span style={val(16,T.text)}>{p.adjusted.toFixed(2)}</span>
        </div>)}
      </div>
    </details>}
    {report.awaiting.length>0 && <div>Waiting for final FPL scores for GW{report.awaiting.join(", GW")}.</div>}
    {!!report.sharedWeeks.length && <div>All seven models scored together in GW{report.sharedWeeks.join(", GW")}.</div>}
    {!!blend.audit?.history?.some(w=>w.calibration) && <>
      <div style={{display:"flex",gap:8,flexWrap:"wrap",marginTop:10}}>
        <select aria-label="Test weeks" value={seven?"seven":"all"} onChange={e=>setSeven(e.target.value==="seven")} style={input}>
          <option value="all">All test weeks</option><option value="seven">All seven models</option>
        </select>
        <select aria-label="Test error metric" value={metric} onChange={e=>setMetric(e.target.value)} style={input}>
          <option>RMSE</option><option>MAE</option>
        </select>
      </div>
      {report.weeks.length ? <>
        <div style={{marginTop:10}}>GW{report.weeks.join(", GW")} · Lower {metric} is better</div>
        <div style={row}><span style={{textAlign:"left"}}>Position</span><span>Equal</span><span>Adjusted</span></div>
        {report.scores.map(s=><div key={s.position} style={row}>
          <span style={{textAlign:"left"}}>{label[s.position]} ({s.n})</span>
          <span>{s["equal"+metric].toFixed(3)}</span><span>{s["adjusted"+metric].toFixed(3)}</span>
        </div>)}
      </>:<div>No completed weeks for this selection.</div>}
    </>}
    <div style={{marginTop:8}}>Zeus scores up to ten recent test weeks once FPL confirms results. A shared week requires all seven forecasts for every predicted starter. After ten shared weeks Zeus flags a review and keeps weights equal.</div>
  </section>;
}
