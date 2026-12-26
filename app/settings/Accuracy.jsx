"use client";
import React from "react";
import MinutesTrial from "./MinutesTrial";
import { Panel } from "../../components/Panel";
import { T, S, lang, val } from "../../lib/ui";
import seed from "../../config/forecast-history-2026-27.mjs";
import blend from "../../config/blend-xpts-2026-27.mjs";
import { names, summarise } from "../../lib/forecast-audit.mjs";

const records = [...seed,...(blend.audit?.history || []).filter(w=>w.g>16)];
const groups = [...new Set(records.flatMap(w=>Object.keys(w.groups)))];
const comparable = groups.map(id=>({id, length:id.split("+").length, n:Math.min(10,records.filter(w=>w.groups[id]).length)}));
const preferred = comparable.filter(c=>c.n>=5).sort((a,b)=>b.length-a.length)[0]?.id || groups[0];
const style = { ...lang(14,600),lineHeight:1.5 };
const control = { ...lang(14,700),borderRadius:S.radiusSm,background:T.plate,border:0,padding:"0 10px",minHeight:40,maxWidth:"100%" };
const columns = {display:"grid", gridTemplateColumns:"minmax(82px,1fr) repeat(3,minmax(49px,.5fr))",gap:4,textAlign:"right",alignItems:"center",padding:"10px 6px",borderRadius:S.radiusSm};
export default function Accuracy() {
  const [group,setGroup]=React.useState(preferred);
  const [pool,setPool]=React.useState("top");
  const [metric,setMetric]=React.useState("mae");
  const {weeks,table,trial}=summarise(records,group,pool,metric);
  const best = table[0];
  if (!best) return null;
  const range = weeks.length===weeks.at(-1)-weeks[0]+1 ? "GW"+weeks[0]+(weeks.length>1?"–"+weeks.at(-1):"") : "GWs "+weeks.join(", ");
  return <div id="accuracy" style={{scrollMarginTop:95}}>
    <Panel label="Prediction accuracy">
      <div style={{display:"flex",alignItems:"center",justifyContent:"space-between",flexWrap:"wrap",gap:8}}>
        <h2 style={{...lang(23,700),margin:0}}>Prediction accuracy</h2>
      </div>
      <MinutesTrial />
      <div style={{display:"flex",alignItems:"center",justifyContent:"space-between",flexWrap:"wrap",gap:8}}>
        <h3 style={{...lang(18,700),margin:0}}>Model history</h3>
        <span style={lang(14,700,T.green)}>{range} · {best.n.toLocaleString("en-GB")} player scores</span>
      </div>
      <div style={{display:"flex",flexWrap:"wrap",gap:8}}>
        <select aria-label="Matched models" value={group} onChange={e=>setGroup(e.target.value)} style={control}>
          {comparable.map(c=><option value={c.id} key={c.id}>
            {c.length===1?"Copilot":c.length+" models"} · {c.n} {c.n===1?"week":"weeks"}
            {comparable.filter(i=>i.length===c.length).length>1?" · "+c.id.split("+").map(k=>names[k]).join(", "):""}
          </option>)}
        </select>
        <select aria-label="Player sample" value={pool} onChange={e=>setPool(e.target.value)} style={control}>
          <option value="top">Top 220 each week</option><option value="all">All matched players</option>
        </select>
        <select aria-label="Rank by error" value={metric} onChange={e=>setMetric(e.target.value)} style={control}>
          <option value="mae">Rank by average miss</option><option value="rmse">Rank by RMSE</option>
        </select>
      </div>
      {weeks.length<5 && <div style={lang(14,700,T.pink)}>Early results · fewer than five shared gameweeks</div>}
      <div style={{...style,overflowX:"auto"}}>
        <div style={{...columns,...lang(13,700)}}><span style={{textAlign:"left"}}>Forecast</span><span>MAE</span><span>RMSE</span><span>Bias</span></div>
        {table.map((r,i)=><div key={r.key} style={{...columns,background:i%2===0?T.plate:T.row}}>
          <span style={{textAlign:"left",...lang(14,700)}}>{names[r.key]}</span>
          {["mae","rmse","bias"].map(k=><span key={k} style={val(14,k===metric && i===0?T.green:T.text)}>{k==="bias" && r[k]>0?"+":""}{r[k].toFixed(3)}</span>)}
        </div>)}
      </div>
      <div style={style}>Lower is better for both errors. MAE is the average miss in points. RMSE gives more weight to large misses. Positive bias means the model overpredicts on average.</div>
      <details style={style}>
        <summary style={{cursor:"pointer",...lang(15,700,T.green)}}>Method and weighting test</summary>
        <p>Each comparison uses the latest ten available shared gameweeks at most. Forecasts were saved before the deadline. The top 220 are selected by the group’s average forecast each week. Everyone in that sample counts, including players who scored zero or didn’t play.</p>
        <p>Official FPL scores are compared with raw forecasts before captaincy, chips and Zeus’s predicted XI rule. The average is calculated from the models in the selected group only. Different groups can cover different players and weeks.</p>
        {trial ? <p>Weighted trial over {trial.n} later {trial.n===1?"week":"weeks"} · RMSE {trial.weighted.rmse.toFixed(4)} versus {trial.equal.rmse.toFixed(4)} for equal weights. The trial splits weight equally between an even allocation and inverse mean squared error from earlier rounds. Live weights remain equal.</p>
          : <p>Zeus tests alternative weights after five shared rounds for each group of at least two models.</p>}
        <p>Historical coverage starts in gameweek seven. New rounds are added when FPL marks the results as finished and checked. Models without a verified pre-deadline record are omitted.</p>
        {weeks.map(g=>{
          const w=records.find(r=>r.g===g);
          const stats=w.groups[group][pool];
          const winner=Object.entries(stats).filter(([k])=>k!=="trial").sort(([,a],[,b])=>a[metric==="mae"?"mae":"mse"]-b[metric==="mae"?"mae":"mse"])[0];
          return <div key={g} style={{display:"flex",justifyContent:"space-between",gap:8,paddingBlock:4}}>
            <span>GW{g} · {names[winner[0]]}</span><span>{metric.toUpperCase()} {(metric==="mae"?winner[1].mae:Math.sqrt(winner[1].mse)).toFixed(3)}</span>
          </div>;
        })}
      </details>
    </Panel>
  </div>;
}
