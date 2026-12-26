// Evaluation only. None of these values feed the live scorer or the optimiser.
import seed from "../config/forecast-fit-2026-27.mjs";
import first from "../config/forecast-first-2026-27.mjs";

const positions = ["GKP","DEF","MID","FWD"];
const sum = a => a.reduce((s,v)=>s+v,0);
const features = (mean,minutes,sd) => [1,mean-3,(minutes-70)/30,sd-.5];
const dot = (x,y) => sum(x.map((v,i)=>v*y[i]));

// Expanding-window ridge fit. The penalty makes X'X positive definite.
// Only add earlier weeks whose results were checked before this forecast.
export function coefficients(g, history = []) {
  if (g <= seed.through) return null;
  const penalty = [160,600,160,160];
  const a = seed.xtx.map((row,i)=>[...row,seed.xty[i]]);
  const seen = new Set();
  for (const w of history) {
    if (!w.calibration || w.g <= seed.through || w.g >= g || seen.has(w.g)) continue;
    seen.add(w.g);
    const {xtx,xty} = w.calibration;
    for (let i=0;i<4;i++) {
      for (let j=0;j<4;j++) a[i][j] += xtx[i][j];
      a[i][4] += xty[i];
    }
  }
  for (let i=0;i<4;i++) a[i][i]+=penalty[i];
  for (let i=0;i<4;i++) {
    const scale = a[i][i];
    for (let k=i;k<5;k++) a[i][k]/=scale;
    for (let j=0;j<4;j++) if (j!==i) {
      const factor = a[j][i];
      for (let k=i;k<5;k++) a[j][k]-=factor*a[i][k];
    }
  }
  return a.map(row=>row[4]);
}

// Called during an import, before the deadline. Freeze both predictions and
// the sample from that import. Avoid guessing a missing or stale team sheet.
export function captureTrial(data, sheet, now=Date.now()) {
  const g=data.next_gw, deadline=Date.parse(sheet?.deadline_utc);
  const saved=Date.parse(data.imported_at), captured=Date.parse(sheet?.captured_at);
  if (!(now<deadline && saved<=now && captured<=now && sheet.gameweek===g &&
    sheet.clubs?.length===20 && data.parts_order && g>seed.through)) return null;
  const ids=new Set();
  for (const club of sheet.clubs) {
    const slots=club.rows.flat();
    if (slots.length!==11) return null;
    for (const name of slots) {
      const id=Number(club.ids?.[name]);
      if (!Number.isInteger(id) || id<=0 || ids.has(id)) return null;
      ids.add(id);
    }
  }
  const beta=coefficients(g,data.audit?.history);
  const rows=[];
  for (const r of data.rows) {
    if (!ids.delete(r.fpl_id)) continue;
    const index=g-data.gw_from;
    const values=(r.parts?.[g] ?? (data.coverage.copilot?.players?.[g] && !r.missing_gws?.includes(g) ? [r.xpts[index]] : [])).filter(Number.isFinite);
    const minutes=r.minutes[index];
    if (!values.length || !Number.isFinite(minutes) || !positions.includes(r.position)) return null;
    const mean=sum(values)/values.length;
    const sd=Math.sqrt(sum(values.map(v=>(v-mean)**2))/values.length);
    const delta=dot(features(mean,minutes,sd),beta);
    const adjusted=Math.max(0,mean+Math.max(-1.5,Math.min(1.5,delta)));
    rows.push([r.fpl_id,r.position,mean,minutes,sd,adjusted,values.length]);
  }
  if (ids.size || rows.length!==220) return null;
  return {g,imported:data.imported_at,deadline:sheet.deadline_utc,lineups:sheet.captured_at,
    frozen:new Date(now).toISOString(),beta,rows};
}

// The first automated import predates this feature. Its separate, pre-deadline
// freeze is valid only for the exact import it was made from.
export function currentTrial(data) {
  const t=data?.audit?.current ?? first;
  return t && data?.next_gw===t.g && data.imported_at===t.imported &&
    Date.parse(t.frozen)<Date.parse(t.deadline) ? t : null;
}

export function settleTrial(t, points) {
  if (!t || t.rows.some(([id])=>!Number.isFinite(points.get(id)))) return null;
  const xtx=Array.from({length:4},()=>[0,0,0,0]), xty=[0,0,0,0], stats={};
  for (const [id,pos,mean,mins,sd,adjusted] of t.rows) {
    const actual=points.get(id);
    const x=features(mean,mins,sd);
    for (let i=0;i<4;i++) {
      for (let j=0;j<4;j++) xtx[i][j]+=x[i]*x[j];
      xty[i]+=x[i]*(actual-mean);
    }
    for (const key of ["all",pos]) {
      const s=stats[key]??={n:0,equalSq:0,testSq:0,equalAbs:0,testAbs:0};
      s.n++; s.equalSq+=(mean-actual)**2; s.testSq+=(adjusted-actual)**2;
      s.equalAbs+=Math.abs(mean-actual); s.testAbs+=Math.abs(adjusted-actual);
    }
  }
  const {rows,...provenance}=t;
  return {xtx,xty,stats,provenance,seven:rows.every(r=>r[6]===7)};
}

export function trialReport(data, sevenOnly=false) {
  const current=currentTrial(data);
  const settled=(data.audit?.history??[]).filter(w=>w.calibration).sort((a,b)=>a.g-b.g);
  const shared=settled.filter(w=>w.calibration.seven);
  const weeks=(sevenOnly?shared:settled).slice(-10);
  const scores=[];
  for (const position of ["all",...positions]) {
    const stats=weeks.map(w=>w.calibration.stats[position]).filter(Boolean);
    const n=sum(stats.map(s=>s.n));
    if (!n) continue;
    const avg=k=>sum(stats.map(s=>s[k]))/n;
    scores.push({position,n,equalRMSE:Math.sqrt(avg("equalSq")),adjustedRMSE:Math.sqrt(avg("testSq")),
      equalMAE:avg("equalAbs"),adjustedMAE:avg("testAbs")});
  }
  return {sharedWeeks:shared.map(w=>w.g),reviewDue:shared.length>=10,
    weeks:weeks.map(w=>w.g),scores,currentGW:current?.g??null,starters:current?.rows.length??0,
    sevenStarters:current?.rows.filter(r=>r[6]===7).length??0,
    awaiting:Object.values(data.audit?.pending??{}).filter(p=>p.trial).map(p=>p.g)};
}
