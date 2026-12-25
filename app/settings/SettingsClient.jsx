"use client";
import React from "react";
import Accuracy from "./Accuracy";
import { names } from "../../lib/forecast-audit.mjs";
import seed from "../../config/forecast-history-2026-27.mjs";
import { T, S, lang } from "../../lib/ui";
import { Panel, PanelRow, Field, Segmented } from "../../components/Panel";
import { XPTS_SOURCES, clientXptsSource, setClientXptsSource } from "../../lib/xpts-source.mjs";
import BLEND from "../../config/blend-xpts-2026-27.mjs";

/* SETTINGS. Choices that change the whole site. For now one: which expected points every page and every
   build uses. Stored per browser; the page reloads so everything already loaded is recalculated. */
export default function SettingsClient() {
  const [source, setSource] = React.useState(null);
  const [error, setError] = React.useState(null);
  React.useEffect(() => { setSource(clientXptsSource()); }, []);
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
        <PanelRow ariaLabel="Projections">
          <Field label="Expected points" wide>
            <Segmented ariaLabel="Which projections to use" value={source || ""} disabled={source === null}
              onChange={async (key) => {
                if (key === source) return;
                setSource(key); setError(null);
                try { await setClientXptsSource(key); window.location.reload(); }
                catch (e) { setError(e.message); setSource(clientXptsSource()); }
              }}
              options={XPTS_SOURCES.map((s) => ({ key: s.key, label: s.label }))} />
          </Field>
        </PanelRow>
        <div style={{ ...lang(14, 600), display: "flex", flexDirection: "column", gap: S.gapSm, padding: "4px 2px 2px" }}>
          <span><strong>Model average</strong> gives each available forecast equal weight. Missing predictions are skipped. A predicted non-starter can still be shown as zero.</span>
          {ranges.map(({ start, end, label, count }) => (
            <div key={start} style={{ margin: "4px 0" }}>
              <strong style={{ color: T.green }}>GW{start}{start !== end && "–" + end} · {count} {count === 1 ? "model" : "models"}</strong>
              <div style={{ marginTop: 3 }}>{label || "No coverage"}</div>
            </div>
          ))}
          <span><strong>FPL Copilot</strong> uses Copilot on its own.</span>
          <span>This applies to every page and every build in this browser.</span>
          {error && <span style={{ color: T.pink }}>{error}</span>}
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
