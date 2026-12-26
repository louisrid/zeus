"use client";
import React from "react";
import Accuracy from "./Accuracy";
import { names } from "../../lib/forecast-audit.mjs";
import seed from "../../config/forecast-history-2026-27.mjs";
import { T, S, lang } from "../../lib/ui";
import { Panel } from "../../components/Panel";
import BLEND from "../../config/blend-xpts-2026-27.mjs";

export default function SettingsClient() {
  /* Coverage read from the last import, so the wording is true even when a source was missing. */
  const cov = BLEND?.coverage || {};
  const providers = Object.entries(cov).filter(([, feed]) => feed?.name);
  const history = [...seed,...(BLEND.audit?.history || [])];
  const ranges = [];
  for (let gw = BLEND.next_gw; gw <= BLEND.gw_served_to; gw++) {
    const names = providers.filter(([, feed]) => feed.players[gw]).map(([, feed]) => feed.name);
    const label = names.join(", ");
    if (ranges.at(-1)?.label === label) ranges.at(-1).end = gw;
    else ranges.push({ start: gw, end: gw, label, count: names.length });
  }
  return (
    <div style={{ display: "flex", flexDirection: "column", gap: S.gap }}>
      <Panel label="Projections">
        <h2 style={{ ...lang(23,700), margin:0 }}>Expected points</h2>
        <div style={{ ...lang(14, 600), display: "flex", flexDirection: "column", gap: S.gapSm, padding: "4px 2px 2px" }}>
          <span><strong>One xPTS forecast</strong> is used across your squad, player pages, transfers, builder and optimiser. Each available model has an equal share. Missing forecasts are skipped. Players outside the current predicted line-ups score zero.</span>
          {ranges.map(({ start, end, label, count }) => (
            <div key={start} style={{ margin: "4px 0" }}>
              <strong style={{ color: T.green }}>GW{start}{start !== end && "–" + end} · {count} {count === 1 ? "model" : "models"}</strong>
              <div style={{ marginTop: 3 }}>{label || "No coverage"}</div>
            </div>
          ))}
          <div style={{ display: "flex", flexDirection: "column", gap: 6, marginTop: 8 }}>
            <strong>GW{BLEND.next_gw} source checks · updated {BLEND.imported_at.slice(0,16).replace("T"," ")} UTC</strong>
            {providers.map(([key, feed]) => feed.players[BLEND.next_gw] && (
              <div key={key}>
                <a href={feed.url} target="_blank" rel="noreferrer" style={{ color: T.green }}>
                  {key === "cat" ? "Projections: FPL Cat model" : feed.name}
                </a>
                {key === "sideline" && <> (<a style={{ color: T.green }} href="https://creativecommons.org/licenses/by/4.0/">CC BY 4.0</a>, averaged)</>}
                {" · "}{feed.players[BLEND.next_gw]} players
                {" · "}{history.filter(w=>w.keys.includes(key)).length} scored GWs
                {feed.generated_at && <span style={{ color:feed.cached ? T.pink : T.text }}> · {feed.cached ? "saved" : "snapshot"} {feed.generated_at.slice(0, 16).replace("T", " ")} UTC</span>}
              </div>
            ))}
            {Object.entries(BLEND.excluded || {}).map(([key,reason])=><span key={key} style={{color:T.pink}}>{names[key]} · {reason} · excluded</span>)}
          </div>
        </div>
      </Panel>
      <Accuracy />
    </div>
  );
}
