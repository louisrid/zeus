"use client";
import React from "react";
import DATA from "../config/blend-xpts-2026-27.mjs";
import { names } from "../lib/forecast-audit.mjs";
import { T, S, lang, val } from "../lib/ui";

export default function ForecastBreakdown({ player, model, gw, expanded = false }) {
  const [offset, setOffset] = React.useState(0);
  const week = Number(gw) + offset;
  const row = DATA.rows.find(r=>r.fpl_id===Number(player.fpl_id));
  if (!row || !model || !DATA.parts_order || week < DATA.next_gw || week > DATA.gw_served_to) return null;
  const inputs = row.parts?.[week];
  const forecasts = DATA.parts_order.flatMap((key,i)=>{
    if (!DATA.coverage[key]?.players[week]) return [];
    const xp = inputs ? inputs[i] : key==="copilot" && !row.missing_gws?.includes(week) ? row.xpts[week-DATA.gw_from] : null;
    return Number.isFinite(xp) ? [{key,xp}] : [];
  }).sort((a,b)=>b.xp-a.xp);
  const count = forecasts.length;
  if (!count) return null;
  const high = forecasts[0].xp;
  const low = forecasts[count-1].xp;
  const spread = high-low;
  const displayed = model.scoreForGw(player, week);
  const single = model.xptsSource==="copilot";
  const raw = row.xpts[week-DATA.gw_from];
  const gated = model.predictedStartOf?.(player)===false;
  const weeks = Math.min(6,DATA.gw_served_to-Number(gw)+1);
  return <details open={expanded || undefined} style={{ background:T.plate,borderRadius:S.radiusSm,padding:12, ...lang(14,600) }}>
    <summary style={{cursor:"pointer",...lang(15,700)}}>
      GW{week} · <span style={val(16,T.xp)}>{displayed?.toFixed(2)} xPTS</span>
      {" · "}{count} {count===1?"model":"models"}
      {spread>=2 && <span style={lang(13,700,T.pink)}> · Wide range</span>}
    </summary>
    {expanded && <div style={{display:"flex",flexWrap:"wrap",gap:4,marginTop:12}}>
      {Array.from({length:weeks},(_,i)=><button key={i} type="button" aria-pressed={i===offset} onClick={()=>setOffset(i)}
        style={{...lang(13,700,i===offset?T.onTag:T.text),borderRadius:S.radiusXs,padding:"0 9px",minHeight:S.ctrl,background:i===offset?T.tag:T.row}}>GW{Number(gw)+i}</button>)}
    </div>}
    <div style={{...lang(14,600),margin:"12px 0",lineHeight:1.45}}>
      Model average <strong style={{color:T.xp}}>{raw?.toFixed(2)}</strong>
      {count>1 && <> · {low.toFixed(2)} to {high.toFixed(2)} ({spread.toFixed(2)} apart)</>}
      {single && <div>Copilot only is selected in Settings.</div>}
      {gated && <div>Outside the predicted XI. Zeus applies zero across the planning period.</div>}
      {!gated && model.rawScoreForGw?.(player,week)===0 && displayed>0 && <div>Zeus filled a zero for a predicted starter using later weeks.</div>}
      <div>Before captaincy and chips.</div>
    </div>
    {forecasts.map(({key,xp})=><div key={key} style={{display:"grid",gridTemplateColumns:"minmax(94px, 1.4fr) 1fr 46px",gap:8,alignItems:"center",minHeight:30}}>
      <span>{names[key]}{DATA.coverage[key].cached?" (saved)":""}</span>
      <div style={{background:T.track,height:6,borderRadius:4}}>
        <div style={{background:T.xp,width:Math.max(0,xp)/Math.max(1,high)*100+"%",height:"100%",borderRadius:4}}/>
      </div>
      <span style={{...val(15,T.xp),textAlign:"right"}}>{xp.toFixed(2)}</span>
    </div>)}
    <a style={{display:"inline-block",marginTop:10,...lang(13,700,T.green)}} href="/settings#accuracy">Compare prediction accuracy</a>
  </details>;
}
