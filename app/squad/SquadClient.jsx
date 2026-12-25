"use client";
import React from "react";
import ForecastBreakdown from "../../components/ForecastBreakdown";
import { usePersistentState, GAMEWEEK_TTL_MS } from "../../lib/use-persistent-state.jsx";
import { Wand2 } from "lucide-react";
import { loadCore, nextFixtures } from "../../lib/data";
import { loadModel } from "../../lib/projections";
import { buildOpponentScale } from "../../lib/opponent";
import { metricName } from "../../lib/solver/score.mjs";
import { XR_ENABLED } from "../../lib/xr.mjs";
import { T, S, Skeleton, ErrorCard, Label, lang, val, code, Toast, ConfirmDialog } from "../../lib/ui";
import { emptySquad } from "../../lib/solver/squad";
import BuilderPitch from "../../components/BuilderPitch";
import { STRUCTURES } from "../../lib/solver/squad";
import Candidates from "../../components/Candidates";
import { squadAt, transferLedger, saleValue, squadMoney, chipUsage, PLAN_RULES } from "../../lib/plan.mjs";
import { sanitizePlanWeeks } from "../../lib/plan-sanitize.mjs";
import ChipControls from "../../components/ChipControls";
import GameweekStepper from "../../components/GameweekStepper";
import { gwOptionLabel, gwOptionStyle, gwSelectClass } from "../../lib/gameweek-range.mjs";
import { Panel, PanelRow, Field, Button, Select, Menu, Disclosure } from "../../components/Panel";
import { useIsMobile } from "../../lib/use-viewport.mjs";
import Notice, { NoticeButton } from "../../components/Notice";
import { projectSquad, SQUAD_CHIPS } from "../../lib/squad-projection.mjs";
import GameweekRange from "../../components/GameweekRange";
import { applyOptimisedRangeToPlan, optimiseSavedPlanRange } from "../../lib/plan-range.mjs";
import { optimiseSquad } from "../../lib/solver/optimise.mjs";
import { EXTERNAL_XPTS_GW_TO } from "../../lib/external_xpts.mjs";
import { fmtPts } from "../../lib/format.mjs";
import { DEFAULT_MINIMUM_BENCH_SPEND } from "../../lib/minimum-bench-spend.mjs";

/* THE SQUAD SCREEN.
 *
 * Same pitch and same player list as the Builder, so swapping a player works identically wherever you
 * are. One difference of substance: a plan here is a SETTLED team, not a blank slate. You get one free
 * transfer a gameweek (banking to five) and anything beyond that costs four points, deducted from the
 * xP figure rather than mentioned in a footnote.
 *
 * The old hard-coded Team 4812 source remains available behind SHOW_HARDCODED_SQUAD_4812, but the flag
 * is false so only real saved drafts appear. Changing that single flag restores the read-only slot.
 */
export const SHOW_HARDCODED_SQUAD_4812 = false;

export default function SquadClient() {
  const [core, setCore] = React.useState(null);
  const [model, setModel] = React.useState(null);
  const [err, setErr] = React.useState(false);

  const [plans, setPlans] = React.useState(null);
  const [livePlan, setLivePlan] = React.useState(null);
  const [planError, setPlanError] = React.useState(null);
  const [planNotice, setPlanNotice] = React.useState(null);
  /* A notice lives five seconds, then goes, unless it is replaced first. As a fixed toast it would
     otherwise sit at the bottom of the screen until tapped. */
  React.useEffect(() => {
    if (!planNotice) return undefined;
    const timer = setTimeout(() => setPlanNotice(null), 3200);
    return () => clearTimeout(timer);
  }, [planNotice]);
  /* THE SAME TEAM ON EVERY PAGE, AND STILL THERE TOMORROW.
   *
   * Each page kept its own idea of which squad was selected and forgot it on every visit, so opening
   * Transfers after working on a plan in Squad silently put you on a different team, and a tab-out and
   * back did the same. Deciding which squad you are working on is not a per-page detail. One shared key,
   * so the choice follows you between pages and survives a reload. */
  const [selectedId, setSelectedId] = usePersistentState("zeus.selected-squad", "");
  /* The gameweek being viewed on the pitch is remembered, so stepping to GW9 and refreshing comes back to
     GW9 rather than the start of the range. The clamp below keeps it inside whatever range is current. */
  const [gw, setGw] = usePersistentState("squad.viewGw", 1);
  /* Which gameweek a chip belongs to, chosen directly. It used to be whichever week the pitch happened to
     be showing, so setting a chip for GW3 meant cycling the pitch to GW3 first and the two ideas were
     tangled together. They are separate now: the pitch shows a week, this picks the chip's week. */
  const [chipGw, setChipGw] = usePersistentState("squad.chipGw", 1);
  const [gwFrom, setGwFrom] = React.useState(1);
  const [gwTo, setGwTo] = React.useState(1);
  const [menuFor, setMenuFor] = React.useState(null);
  /* On a phone the settings row sits behind one toggle; this is whether it is open. */
  const [settingsOpen, setSettingsOpen] = React.useState(false);
  const isMobile = useIsMobile();
  const [controlsOpen, setControlsOpen] = usePersistentState("squad.controlsOpen", false);
  const [confirmDelete, setConfirmDelete] = React.useState(false);
  const [deleteTarget, setDeleteTarget] = React.useState(null);
  const [managing, setManaging] = React.useState(false);  // the player whose actions are open
  // The player being replaced. His replacement may be an outlined squad member or anyone from the list.
  const [replacing, setReplacing] = React.useState(null);
  /* A MODAL SHOULD BEHAVE LIKE ONE.
   *
   * With the drafts list open, the page behind it still scrolled: a thumb drag meant to move the list
   * moved the pitch underneath instead, and closing left you somewhere else entirely. Escape did nothing
   * either, so on a desktop the only way out was to find the button. Both are what anyone expects of a
   * full screen surface, and neither was there. */
  React.useEffect(() => {
    if (!managing || typeof document === "undefined") return undefined;
    const previous = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    const onKey = (event) => { if (event.key === "Escape") setManaging(false); };
    window.addEventListener("keydown", onKey);
    return () => {
      document.body.style.overflow = previous;
      window.removeEventListener("keydown", onKey);
    };
  }, [managing]);

  /* Escape cancels a swap. Selecting a player then changing your mind had no keyboard way out, and on a
   * long page the only cancel control could be scrolled well off screen. */
  React.useEffect(() => {
    if (!replacing || typeof window === "undefined") return undefined;
    const onKey = (event) => { if (event.key === "Escape") setReplacing(null); };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [replacing]);

  const load = React.useCallback(() => {
    setErr(false);
    loadCore().then((c) => { setCore(c); return loadModel(c).then(setModel); }).catch(() => setErr(true));
  }, []);
  React.useEffect(() => { load(); }, [load]);

  const loadPlans = React.useCallback(() => {
    fetch("/api/plans").then((r) => r.json()).then((j) => {
      if (!j.ok) { setPlanError(j.error); setPlans([]); return; }
      const nextPlans = j.plans || [];
      setPlanError(null); setPlans(nextPlans); setLivePlan(j.live || null);
      setSelectedId((current) => {
        if (current === "live") return current;
        if (nextPlans.some((plan) => String(plan.id) === String(current))) return current;
        /* The most recently saved plan opens by default; the list arrives newest first. */
        if (nextPlans[0]) return String(nextPlans[0].id);
        if (j.live && Array.isArray(j.live.base) && j.live.base.length > 0) return "live";
        return "";
      });
    }).catch(() => { setPlanError("Plans could not be loaded."); setPlans([]); });
  }, []);
  React.useEffect(() => { loadPlans(); }, [loadPlans]);

  /* Connecting the real team used to live here behind its own button. It is part of UPDATE DATA on the
     dashboard now: one action for "make the numbers current", rather than one here and another there. */


  const scale = React.useMemo(() => (core ? buildOpponentScale(core.teamById) : null), [core]);
  const gwBounds = React.useMemo(() => {
    const gws = core ? (core.fixtures || []).map((f) => Number(f.gw)).filter(Number.isFinite) : [];
    return gws.length ? { first: Math.min(...gws), last: Math.max(...gws) } : { first: 1, last: 1 };
  }, [core]);
  /* The live gameweek: the next deadline, the one you can still change. Marked blue in every picker. */
  const liveGw = core && Number.isFinite(Number(core.currentGw)) ? Number(core.currentGw) : null;
  const firstGw = gwBounds.first, lastGw = Math.min(EXTERNAL_XPTS_GW_TO, gwBounds.last);

  /* THE RANGE YOU LAST CHOSE.
   *
   * This used to overwrite the range with firstGw..firstGw+4 every time the fixture bounds resolved,
   * which is every load. Setting GW3-5 and coming back to GW2-6 was not a default being applied once,
   * it was the choice being thrown away. The last range is remembered and reapplied; the five-week
   * default only fills in when there is nothing stored yet. Anything outside the served horizon is
   * clamped rather than restored, so a remembered range cannot outlive the data behind it. */
  const RANGE_KEY = "zeus.squad.range";
  const readStoredRange = () => {
    if (typeof window === "undefined") return null;
    try {
      const raw = window.localStorage.getItem(RANGE_KEY);
      if (!raw) return null;
      const parsed = JSON.parse(raw);
      const from = Number(parsed?.from);
      const to = Number(parsed?.to);
      if (!Number.isFinite(from) || !Number.isFinite(to) || to < from) return null;
      /* Three hours away and the range goes back to the live gameweek alone (a stored range with no time
         is from before this rule and counts as expired). */
      if (!Number.isFinite(Number(parsed?.t)) || Date.now() - Number(parsed.t) > GAMEWEEK_TTL_MS) return null;
      return { from, to };
    } catch { return null; }
  };
  const [rangeRestored, setRangeRestored] = React.useState(false);
  /* Nothing may be restored or saved until the fixtures are in. Before they load, gwBounds falls back to
   * 1..1, so an early run clamped the remembered range down to a single gameweek, marked itself done, and
   * then wrote that back over the stored value. The choice was destroyed on load rather than restored. */
  const boundsReady = Boolean(core) && Number.isFinite(firstGw) && Number.isFinite(lastGw) && lastGw > firstGw;
  React.useEffect(() => {
    if (rangeRestored || !boundsReady) return;
    const stored = readStoredRange();
    const from = stored ? Math.min(Math.max(stored.from, 1), lastGw) : firstGw;
    const to = stored ? Math.min(Math.max(stored.to, from), lastGw) : firstGw;
    setGw(from);
    setChipGw(from);
    setGwFrom(from);
    setGwTo(to);
    setRangeRestored(true);
  }, [firstGw, lastGw, rangeRestored, boundsReady]);
  React.useEffect(() => {
    if (!rangeRestored || !boundsReady || typeof window === "undefined") return;
    try { window.localStorage.setItem(RANGE_KEY, JSON.stringify({ from: gwFrom, to: gwTo, t: Date.now() })); }
    catch { /* a full or blocked store must never break the page */ }
  }, [gwFrom, gwTo, rangeRestored]);

  const selected = selectedId === "live"
    ? livePlan
    : (plans || []).find((p) => String(p.id) === String(selectedId));

  /* The working copy. Selecting a plan takes a copy; every edit changes the copy. The original draft is
     never touched, which is both what Louis asked for and what stops a bad write damaging it. */
  const [working, setWorking] = React.useState(null);
  const [dirty, setDirty] = React.useState(false);
  /* UNSAVED EDITS SURVIVE A REFRESH, BUT ONLY AGAINST THE PLAN THEY WERE MADE ON.
   *
   * Opening a plan replaced whatever was on screen with the stored copy, so edits made and not yet saved
   * were gone on reload. Keeping them is right; keeping them carelessly is worse than losing them, since
   * an edit restored onto a plan that has since changed elsewhere would silently undo that change.
   *
   * So the draft is stamped with the plan it belongs to and the version it was made against. If either
   * has moved, it is discarded and the stored plan wins. */
  const EDIT_KEY = "zeus.squad-edit";
  const editReady = React.useRef(false);

  React.useEffect(() => {
    const fresh = selected
      ? JSON.parse(JSON.stringify({ ...selected, base: selected.base || [], weeks: selected.weeks || {} }))
      : null;
    let restored = null;
    if (fresh) {
      try {
        const raw = window.localStorage.getItem(EDIT_KEY);
        const saved = raw ? JSON.parse(raw) : null;
        if (saved
          && String(saved.planId) === String(selected.id ?? selectedId)
          && String(saved.version || "") === String(selected.updated_at || "")
          && saved.working) {
          restored = saved.working;
        }
      } catch { /* an unreadable draft is discarded, which is the safe direction */ }
    }
    setWorking(restored || fresh);
    setDirty(Boolean(restored));
    setMenuFor(null); setReplacing(null);
    editReady.current = true;
  }, [selectedId, selected && selected.id, selected && selected.updated_at]);

  /* Written only while there is something unsaved. Saving clears it, because at that point the stored
     plan is the truth and a leftover copy could only contradict it. */
  React.useEffect(() => {
    if (!editReady.current) return;
    try {
      if (!dirty || !working || !selected) { window.localStorage.removeItem(EDIT_KEY); return; }
      window.localStorage.setItem(EDIT_KEY, JSON.stringify({
        planId: selected.id ?? selectedId,
        version: selected.updated_at || "",
        working,
      }));
    } catch { /* a blocked store only costs the restore */ }
  }, [dirty, working, selected, selectedId]);
  const shaped = working;
  /* The live team mirrors what is actually entered on the official site, so it is read here rather
     than edited. Editing it here would put the two out of step with no way to tell which is right. */
  const readOnly = !working || selectedId === "live";

  /* GOING BACK. My team in a gameweek already played shows what was actually fielded that week, from the
     official picks (Free Hit included), not today's fifteen. Plans in a past week show the plan as it
     stood. Fetched once per week and kept for the visit. */
  const [pastPicks, setPastPicks] = React.useState({});
  const isPastWeek = Boolean(core) && Number.isFinite(Number(core.currentGw)) && gw < Number(core.currentGw);
  React.useEffect(() => {
    if (selectedId !== "live" || !isPastWeek || pastPicks[gw]) return;
    let alive = true;
    fetch(`/api/entry-picks?gw=${gw}`).then((r) => r.json()).then((body) => {
      if (alive) setPastPicks((cur) => ({ ...cur, [gw]: body && body.ok ? body : { ok: false, error: body?.error || "Not available" } }));
    }).catch(() => { if (alive) setPastPicks((cur) => ({ ...cur, [gw]: { ok: false, error: "Not available" } })); });
    return () => { alive = false; };
  }, [selectedId, isPastWeek, gw, pastPicks]);
  const pastWeek = selectedId === "live" && isPastWeek && pastPicks[gw] && pastPicks[gw].ok ? pastPicks[gw] : null;

  /* Hydrate from the live player list: a stored plan row carries an id and little else. */
  const state = React.useMemo(() => {
    if (!shaped || !core) return null;
    if (pastWeek) {
      const byIdPast = new Map(core.players.map((p) => [Number(p.fpl_id), p]));
      const picks = [...pastWeek.picks].sort((a, b) => a.order - b.order);
      const playersPast = picks.map((pick) => { const live = byIdPast.get(pick.fpl_id); return live ? { ...live, starting: pick.order <= 11 } : null; }).filter(Boolean);
      const count = (pos) => playersPast.filter((pl) => pl.starting && pl.position === pos).length;
      return {
        structure: `${count("DEF")}-${count("MID")}-${count("FWD")}`,
        captain: (picks.find((pk) => pk.captain) || {}).fpl_id ?? null,
        vice: (picks.find((pk) => pk.vice) || {}).fpl_id ?? null,
        players: playersPast,
        pastWeek: true,
      };
    }
    const raw = squadAt(shaped, gw);
    const byId = new Map(core.players.map((p) => [p.fpl_id, p]));
    const players = raw.players
      /* purchasePrice comes across from the plan. Without it every money calculation on this page has
         to assume the squad still costs what it did on the day it was built, which stops being true
         the first night prices move. */
      .map((r) => { const live = byId.get(r.fpl_id); return live ? { ...live, starting: Boolean(r.starting),
        purchasePrice: Number(r.purchasePrice ?? r.price ?? live.price) } : null; })
      .filter(Boolean);
    /* A week that names no eleven carries the most recent week that did, as long as every one of those
       eleven is still owned: the line-up you set last week is the line-up until you change it. */
    let startingIds = (shaped.weeks[gw] || {}).startingIds;
    if (!(Array.isArray(startingIds) && startingIds.length)) {
      const owned = new Set(players.map((pl) => Number(pl.fpl_id)));
      const earlier = Object.keys(shaped.weeks || {}).map(Number).filter((n) => n < gw).sort((a, b) => b - a);
      for (const n of earlier) {
        const ids = (shaped.weeks[n] || {}).startingIds;
        if (Array.isArray(ids) && ids.length === 11) { if (ids.every((id) => owned.has(Number(id)))) startingIds = ids.map(Number); break; }
      }
    }
    /* Starters are rendered in the order the week names them, so rewriting that list is what moves a
       player along his row. Without this the pitch always fell back to squad order and ORDER FIX would
       have changed the stored plan while the pitch stayed exactly as it was. */
    const withStarting = startingIds
      ? [...players]
        .map((p) => ({ ...p, starting: startingIds.includes(p.fpl_id) }))
        .sort((a, b) => {
          const rank = (player) => {
            const at = startingIds.indexOf(player.fpl_id);
            return at < 0 ? 999 : at;
          };
          return rank(a) - rank(b);
        })
      : players;

    /* SEAT AN ELEVEN IF THE PLAN DOES NOT NAME ONE.
     *
     * A plan written by the agent arrives as fifteen names with no starting flags and no shape, so every
     * player rendered on the bench, the formation showed as "?" and the projection read 0.0. A squad of
     * fifteen always has a best legal eleven, so rather than showing an empty pitch it is worked out
     * here from the same xPTS the rest of the screen uses. Anything the plan does state is respected;
     * this only fills in what is missing. */
    const namedStarters = withStarting.filter((player) => player.starting).length;
    /* Only a plan that names nobody is seated for you. A plan that names ten (a starter was just removed)
       keeps its gap and its formation: nobody is promoted off the bench uninvited. */
    /* THE ELEVEN DECIDES THE SHAPE. A full eleven is drawn in its own formation; a formation stored on a
       week that does not match the players named (a stale 4-3-3 over a 3-5-2 eleven) left gaps on the pitch
       and stranded a player off it. */
    if (namedStarters === 11) {
      const count = (pos) => withStarting.filter((pl) => pl.starting && pl.position === pos).length;
      const shape = `${count("DEF")}-${count("MID")}-${count("FWD")}`;
      if (count("GKP") === 1 && STRUCTURES.some((st) => st.key === shape)) return { ...raw, structure: shape, players: withStarting };
    }
    if (namedStarters > 0 || withStarting.length < 11 || !model) {
      return { ...raw, players: withStarting };
    }
    const seated = optimiseSquad({ ...raw, players: withStarting },
      (player) => model.scoreForGw(player, gw) ?? 0);
    if (!seated) return { ...raw, players: withStarting };
    return {
      ...raw,
      structure: seated.structure || raw.structure,
      captain: raw.captain ?? seated.captain,
      vice: raw.vice ?? seated.vice,
      players: seated.players,
      seatedAutomatically: true,
    };
  }, [shaped, core, gw, model, pastWeek]);

  const [entryMoney, setEntryMoney] = React.useState(null);
  React.useEffect(() => {
    fetch("/api/entry-money")
      .then((response) => response.json())
      .then((body) => { if (body?.ok) setEntryMoney(body); })
      /* The page still works without it: the bank falls back to the derivation and the transfer count to
         whatever the plan declares. */
      .catch(() => {});
  }, []);

  const week = React.useMemo(() => {
    if (!shaped) return null;
    /* THE REAL COUNT, WHERE THERE IS ONE.
     *
     * The ledger simulates from gameweek one when nothing tells it otherwise: one free transfer a week,
     * none used, everything banked. That is a guess, and on a real team four transfers in it said four
     * when the answer was one, which made two moves look free when they cost four points.
     *
     * Only the live team has a real answer. A saved draft is hypothetical, so it keeps whatever it
     * declares and the simulation behind that. */
    /* FREE TRANSFERS BELONG TO THE ACCOUNT, NOT TO A PLAN.
     *
     * This was applied to the live team only, so every saved draft carried on simulating from gameweek
     * one and PLAN 1 reported two when the answer was one. You do not hold a different number of free
     * transfers depending on which draft is open: there is one count, it is yours, and every plan spends
     * from it. A plan that declares its own still wins, because that is someone stating a fact about a
     * hypothetical rather than the app guessing. */
    const declaresOwn = Number.isFinite(Number(shaped?.free_transfers));
    const withReal = !declaresOwn && entryMoney && Number.isFinite(Number(entryMoney.free_transfers))
      ? { ...shaped, free_transfers: Number(entryMoney.free_transfers), free_transfers_gw: Number(entryMoney.free_transfers_gw) }
      : shaped;
    const rows = transferLedger(withReal, gw);
    return rows[rows.length - 1] || null;
  }, [shaped, gw, selectedId, entryMoney]);

  /* SEAT ONCE, THEN LEAVE IT ALONE.
   *
   * The seating above is a display fallback: it works out an eleven when the week does not name one. On
   * its own that recomputes on every render, so a manual substitution was replaced by the solver's pick
   * the moment anything re-rendered, and the eleven appeared to keep re-optimising itself.
   *
   * This writes that eleven into the week the first time it is needed. From then on the week names an
   * eleven, the fallback stops running, and every later change is the user's own and is kept. */
  const seededWeeks = React.useRef(new Set());
  React.useEffect(() => {
    if (readOnly || !state?.seatedAutomatically || !shaped) return;
    const key = `${shaped.id || selectedId}:${gw}`;
    if (seededWeeks.current.has(key)) return;
    seededWeeks.current.add(key);
    const startingIds = state.players.filter((player) => player.starting).map((player) => player.fpl_id);
    if (startingIds.length !== 11) return;
    const benchOrder = state.players.filter((player) => !player.starting).map((player) => player.fpl_id);
    patchWeek({ startingIds, benchOrder, structure: state.structure, captain: state.captain, vice: state.vice });
  }, [state, shaped, gw, readOnly, selectedId]);

  const oppOf = React.useCallback((p) => {
    if (!core) return null;
    return nextFixtures(core.allFixtures || core.fixtures, core.teamById, p.team_id, 3, gw).find((f) => f.gw === gw) || null;
  }, [core, gw]);
  /* xPTS ONLY, ON EVERY PLANNING SCREEN.
   *
   * Actual points were briefly resolved here so a played gameweek showed what was really scored. Mixing
   * the two on a planning surface made the same column mean two different things depending on the week,
   * and reading a pitch then required knowing which. These screens are for deciding what to do next, and
   * that decision is made on expected points. Real scores live on /api/actual-points for anything that
   * wants them; nothing on the squad, builder or transfer screens does. */
  const xpOf = React.useCallback((p) => (model ? model.scoreForGw(p, gw) : null), [model, gw]);

  /* THE RANGE THE PICKER JUDGES BY.
   *
   * The candidate list scored everyone on the single gameweek being viewed, so a transfer had to be
   * judged on one fixture even when the plan spans several. It carries its own range, seeded from the
   * plan's, so widening it here does not move the pitch you are looking at. xPTS in the list is then
   * the sum across that range, which is the number a transfer decision actually turns on. */
  /* Remembered, and it follows the plan's range only when that range actually changes, not on first
     render. Following it on mount overwrote a remembered candidate range with the plan's every time the
     page opened, which is the same restore-then-reset bug that hit the transfers page. */
  const [candRange, setCandRange] = usePersistentState("squad.candRange", null, {
    revive: (stored) => (Array.isArray(stored) && stored.length === 2 ? stored : undefined),
  });
  const candFrom = candRange ? candRange[0] : gwFrom;
  const candTo = candRange ? candRange[1] : gwTo;
  const setCandFrom = (value) => setCandRange([Number(value), Math.max(Number(value), candTo)]);
  const setCandTo = (value) => setCandRange([candFrom, Math.max(Number(value), candFrom)]);
  const lastPlanRange = React.useRef(null);
  React.useEffect(() => {
    const key = `${gwFrom}-${gwTo}`;
    if (lastPlanRange.current === null) { lastPlanRange.current = key; return; }
    if (lastPlanRange.current === key) return;
    lastPlanRange.current = key;
    setCandRange([gwFrom, gwTo]);
  }, [gwFrom, gwTo, setCandRange]);
  const xpOverCandRange = React.useCallback((p) => {
    if (!model) return null;
    let total = null;
    for (let g = Math.min(candFrom, candTo); g <= Math.max(candFrom, candTo); g += 1) {
      const value = model.scoreForGw(p, g);
      if (value === null || value === undefined) continue;
      total = (total ?? 0) + Number(value);
    }
    return total;
  }, [model, candFrom, candTo]);
  const run5Of = React.useCallback((p) => {
    if (!model || !core) return null;
    const vals = nextFixtures(core.fixtures, core.teamById, p.team_id, 5)
      .map((f) => model.scoreForGw(p, f.gw)).filter((v) => v !== null && v !== undefined);
    return vals.length ? vals.reduce((a, b) => a + Number(b), 0) : null;
  }, [model, core]);

  const activeChip = state?.chip || null;
  /* The chip shown on the buttons is the one on the chosen chip gameweek, not the one on the pitch week. */
  const chipWeekRow = shaped ? (shaped.weeks?.[chipGw] || shaped.weeks?.[String(chipGw)] || {}) : {};
  const chipOnChosenWeek = chipWeekRow.chip || null;
  const requestedTransferHit = week
    ? Math.max(0, Number(week.made || 0) - Number(week.free || 0)) * PLAN_RULES.hitCost
    : 0;
  const projection = React.useMemo(() => projectSquad({
    players: state?.players || [],
    captain: state?.captain ?? null,
    chip: activeChip,
    transferHit: requestedTransferHit,
    scoreOf: xpOf,
  }), [state, activeChip, requestedTransferHit, xpOf]);
  const rangeProjection = React.useMemo(() => {
    if (!shaped || !core || !model) return null;
    return optimiseSavedPlanRange({
      plan: shaped,
      players: core.players,
      scorer: model,
      gwFrom,
      gwTo,
    });
  }, [shaped, core, model, gwFrom, gwTo]);
  const toggleChip = (chip) => {
    if (readOnly || !shaped) return;
    const target = Number(chipGw);
    if (!Number.isInteger(target) || target < 1 || target > 38) return;
    const weeks = { ...shaped.weeks };
    /* A chip is played once, so selecting it on one week clears it from any other. */
    for (const [key, row] of Object.entries(weeks)) {
      if (chip && Number(key) !== target && row?.chip === chip) weeks[key] = { ...row, chip: null };
    }
    weeks[String(target)] = { ...(weeks[String(target)] || weeks[target] || {}), chip };
    writePlan({ ...shaped, weeks });
  };

  const planAction = async (action, plan) => {
    const r = await fetch("/api/plans", {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ action, id: plan.id }),
    }).then((x) => x.json()).catch(() => ({ ok: false, error: "The request failed." }));
    if (!r.ok) { setPlanError(r.error); return; }
    setPlanError(null);
    if (action === "delete" && String(plan.id) === String(selectedId)) setSelectedId("");
    loadPlans();
  };

  // Local only. The original draft is never modified from this screen.
  /* UNDO. Every change to the squad goes through writePlan, so keeping a stack here catches all of them:
     transfers, captaincy, swaps, formation, OPTIMISE. Ten deep, which is more than enough to walk back a
     mistake without holding a whole session in memory. */
  const [undoStack, setUndoStack] = React.useState([]);
  const writePlan = (next) => {
    setUndoStack((prev) => [...prev.slice(-9), working ? JSON.parse(JSON.stringify(working)) : null]
      .filter((x) => x !== null));
    setWorking(next);
    setDirty(true);
  };
  const undo = () => {
    setUndoStack((prev) => {
      if (!prev.length) return prev;
      setWorking(prev[prev.length - 1]);
      setDirty(true);
      return prev.slice(0, -1);
    });
  };

  /* WHAT MAKES A WEEK SAVEABLE.
   *
   * The API refuses a plan outright if any single week is malformed, and it reports every fault at once,
   * which is how one bad draft produced a wall of red covering GW6 to GW14. Two things go wrong in
   * practice. A key outside "1".."38" is never valid. And a week written against an older fifteen still
   * names players who have since been transferred out, so its eleven no longer matches the squad.
   *
   * Neither is recoverable from the interface, and neither is worth keeping: a lineup for a squad you no
   * longer own says nothing. They are dropped on save so the draft can be written, and the count is
   * reported rather than silently discarded. */
  const saveableWeeks = (weeks, base, plan = null) => {
    const kept = {};
    let dropped = 0;
    const allWeeks = weeks || {};
    for (const [key, row] of Object.entries(allWeeks)) {
      const gameweek = Number(key);
      if (!Number.isInteger(gameweek) || gameweek < 1 || gameweek > 38) { dropped += 1; continue; }

      /* THE SQUAD THIS WEEK, NOT THE SQUAD IN GAMEWEEK ONE.
       *
       * Every lineup used to be checked against `base`, which is the fifteen the plan starts with. Make a
       * transfer at GW3 and every later week still names the player you sold, so the API refused the whole
       * payload: "GW4 starters outside current squad". The squad has to be taken as at that gameweek.
       *
       * The seat also belongs to the slot, not the man, so a sold player's place passes to whoever
       * replaced him rather than being treated as an error. */
      const asAt = plan
        ? squadAt({ ...plan, weeks: allWeeks }, gameweek)
        : { players: base || [] };
      const squadIds = new Set((asAt.players || []).map((player) => Number(player.fpl_id)));

      const replacedBy = new Map();
      for (const [otherKey, otherRow] of Object.entries(allWeeks)) {
        if (Number(otherKey) > gameweek) continue;
        for (const move of (otherRow?.transfers || [])) {
          const out = Number(move?.out);
          const into = Number(move?.in);
          if (Number.isFinite(out) && Number.isFinite(into)) replacedBy.set(out, into);
        }
      }
      const carry = (id) => {
        let current = Number(id);
        for (let hop = 0; hop < 15 && !squadIds.has(current) && replacedBy.has(current); hop += 1) {
          current = replacedBy.get(current);
        }
        return current;
      };

      const namesAnEleven = Array.isArray(row?.startingIds) && row.startingIds.length > 0;
      if (!namesAnEleven) { kept[String(gameweek)] = row; continue; }

      const starting = [...new Set((row?.startingIds || []).map(carry).filter((id) => Number.isInteger(id) && id > 0))];
      const bench = [...new Set((row?.benchOrder || []).map(carry).filter((id) => Number.isInteger(id) && id > 0))];
      /* The armband is repaired before the eleven is judged, not after. A captain who has been benched or
       * sold is a fixable detail, and failing the whole week over it threw away the swap that caused it.
       *
       * The fallback order matters. Taking the first id in the list made the reserve keeper captain, since
       * he leads the stored order: Lammens took the armband off Haaland on an unrelated swap. The plan's
       * own captain is tried first, then the most expensive starter, which is a far better proxy for the
       * best player than list position. */
      const priceOf = new Map((asAt.players || []).map((player) => [Number(player.fpl_id), Number(player.price) || 0]));
      const bestStarter = [...starting].sort((x, y) => (priceOf.get(Number(y)) || 0) - (priceOf.get(Number(x)) || 0))[0];
      let captain = carry(row.captain);
      let vice = carry(row.vice);
      if (!starting.includes(Number(captain))) {
        const planCaptain = carry(plan?.captain);
        captain = starting.includes(Number(planCaptain)) ? planCaptain : (bestStarter ?? null);
      }
      if (!starting.includes(Number(vice)) || Number(vice) === Number(captain)) {
        const planVice = carry(plan?.vice);
        vice = starting.includes(Number(planVice)) && Number(planVice) !== Number(captain)
          ? planVice
          : (starting.filter((id) => Number(id) !== Number(captain))
            .sort((x, y) => (priceOf.get(Number(y)) || 0) - (priceOf.get(Number(x)) || 0))[0] ?? null);
      }

      /* An eleven only stands for a full fifteen: with a slot empty there is no legal bench to go with it,
         and the server refuses the week. The lineup is dropped (transfers and chip kept) until it is full. */
      const elevenIsValid = squadIds.size === 15
        && starting.length === 11
        && starting.every((id) => squadIds.has(id))
        && starting.includes(Number(captain))
        && starting.includes(Number(vice));
      /* A week that still cannot describe a legal eleven loses its LINEUP, never its transfers, chip or
       * formation. Deleting the whole week threw away the very transfer that invalidated the lineup, so a
       * save could silently undo the change being saved. The lineup is derivable; the transfer is not. */
      if (!elevenIsValid) {
        const { startingIds: _ids, benchOrder: _bench, ...rest } = row || {};
        kept[String(gameweek)] = rest;
        dropped += 1;
        continue;
      }

      const withSeats = { ...row, startingIds: starting, captain, vice };
      /* THE FORMATION AND THE ARMBAND MUST MATCH THE ELEVEN THEY SIT WITH.
       *
       * A week only ever stored a structure. Swap a midfielder for a forward and the eleven changed while
       * the structure did not, so the API answered "GW3 structure is 3-5-2, expected 3-4-3" and rejected
       * the save. Captain and vice were never written into the week either, so it also complained they
       * were not starting. All three are derivable from the eleven, so they are derived here rather than
       * left for the manager to reconcile by hand. */
      const positionOf = new Map((asAt.players || []).map((player) => [Number(player.fpl_id), player.position]));
      const counts = { GKP: 0, DEF: 0, MID: 0, FWD: 0 };
      for (const id of starting) {
        const spot = positionOf.get(Number(id));
        if (counts[spot] !== undefined) counts[spot] += 1;
      }
      const legal = counts.GKP === 1
        && counts.DEF >= 3 && counts.DEF <= 5
        && counts.MID >= 2 && counts.MID <= 5
        && counts.FWD >= 1 && counts.FWD <= 3;
      if (legal) withSeats.structure = `${counts.DEF}-${counts.MID}-${counts.FWD}`;
      const benchIsValid = bench.length === 4
        && bench.every((id) => squadIds.has(id))
        && new Set([...starting, ...bench]).size === squadIds.size;
      if (benchIsValid) { kept[String(gameweek)] = { ...withSeats, benchOrder: bench }; continue; }

      const rebuilt = [...squadIds].filter((id) => !starting.includes(id));
      if (rebuilt.length !== 4) {
        const { startingIds: _ids2, benchOrder: _bench2, ...rest } = row || {};
        kept[String(gameweek)] = rest;
        dropped += 1;
        continue;
      }
      /* Whatever order the week did state is honoured; anyone it left out is appended. */
      const ordered = [...bench.filter((id) => rebuilt.includes(id)), ...rebuilt.filter((id) => !bench.includes(id))];
      kept[String(gameweek)] = { ...withSeats, benchOrder: ordered };
    }
    /* FINAL SAFETY NET. Whatever the reconciler above produced, the server's own validator runs here
       (lib/plan-sanitize.mjs) and strips the line-up from any week it would still reject, so a save is
       accepted after any run of edits. A week healed this way counts towards the "cleared" notice. */
    const before = Object.keys(kept).filter((k) => Array.isArray(kept[k]?.startingIds)).length;
    const safe = sanitizePlanWeeks({ base, weeks: kept, structure: plan?.structure, captain: plan?.captain, vice: plan?.vice });
    const after = Object.keys(safe).filter((k) => Array.isArray(safe[k]?.startingIds)).length;
    return { weeks: safe, dropped: dropped + Math.max(0, before - after) };
  };

  /* SAVE, overwriting the draft you are looking at. The API updates in place when it is handed an id and
     creates a new row when it is not; only the second path was ever used, so every edit made another copy. */
  const saveDraft = async () => {
    if (!working || selectedId === "live") return;
    const cleaned = saveableWeeks(working.weeks, working.base, working);
    const r = await fetch("/api/plans", {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        action: "save", id: working.id,
        name: working.name, structure: working.structure, captain: working.captain, vice: working.vice,
        base: working.base, weeks: cleaned.weeks,
        ignores: working.ignores || [], maybeIds: working.maybe_ids || [],
      }),
    }).then((x) => x.json()).catch(() => ({ ok: false, error: "The draft could not be saved." }));
    if (!r.ok) { setPlanError(r.error); return; }
    setPlanError(null);
    setDirty(false);
    if (cleaned.dropped > 0) {
      setWorking((current) => (current ? { ...current, weeks: cleaned.weeks } : current));
      setPlanNotice(`Saved. ${cleaned.dropped} gameweek${cleaned.dropped === 1 ? "" : "s"} described a squad you no longer own and ${cleaned.dropped === 1 ? "was" : "were"} cleared.`);
    } else {
      setPlanNotice(null);
    }
    loadPlans();
  };

  /* BRANCHING A TEAM.
   *
   * Trying a different route through the next few gameweeks meant editing the one plan and losing the
   * version you had, or rebuilding fifteen players by hand. This copies whatever is on screen, live team
   * included, into a fresh plan and opens it. The live team is read-only precisely because it mirrors the
   * official site; a copy of it is not, so this is also the way to start planning from the team you
   * actually own. The original is untouched either way. */
  /* THE NEXT FREE PLAN NUMBER.
   *
   * New drafts were named after whatever they were copied from: "My team copy", "My team plan", then
   * "My team plan plan" once one was copied twice. A list of those is unreadable and tells you nothing
   * about which is which. They are numbered instead, and the first gap is taken rather than the count
   * plus one, so deleting PLAN 2 of three does not produce a second PLAN 3. */
  /* CHIPS ALREADY SPENT ON THE REAL TEAM.
   *
   * A draft only records the chips it plans. Anything actually played this season lives in the FPL entry
   * history, which nothing here read, so a plan built from the live team started out believing every chip
   * was still in hand. The real usage is fetched once and merged with the draft's own, so a chip that has
   * genuinely gone reads as gone wherever you are planning from. */
  const [realChips, setRealChips] = React.useState([]);
  React.useEffect(() => {
    const entry = livePlan?.entry_id;
    if (!entry) return;
    /* Prefer what the sync already stored: it came from the same call as the transfer counts, so the two
       agree by construction. The separate endpoint stays as a fallback for a team synced before this
       existed, rather than being the only source and drifting on its own. */
    if (Array.isArray(livePlan?.chips_played) && livePlan.chips_played.length) {
      setRealChips(livePlan.chips_played);
      return;
    }
    fetch(`/api/entry-chips?entry=${entry}`)
      .then((response) => response.json())
      .then((body) => { if (body?.ok) setRealChips(body.played || []); })
      /* No history is not an error worth surfacing: the draft's own chips still show. */
      .catch(() => {});
  }, [livePlan]);

  const chipsForGw = React.useCallback((gameweek) => {
    const fromPlan = shaped ? chipUsage(shaped, gameweek, firstGw).usage : null;
    const half = Number(gameweek) <= PLAN_RULES.firstHalfEndsAfterGw ? "first" : "second";
    const merged = { ...(fromPlan || {}) };
    for (const entry of realChips) {
      const playedHalf = Number(entry.gw) <= PLAN_RULES.firstHalfEndsAfterGw ? "first" : "second";
      if (playedHalf !== half) continue;
      /* The earlier of the two wins, so a chip shows the gameweek that actually consumed it. */
      if (merged[entry.chip] === null || merged[entry.chip] === undefined || entry.gw < merged[entry.chip]) {
        merged[entry.chip] = Number(entry.gw);
      }
    }
    return merged;
  }, [shaped, realChips, firstGw]);

  const nextPlanName = React.useCallback(() => {
    const taken = new Set((plans || []).map((plan) => String(plan.name || "").trim().toUpperCase()));
    for (let index = 1; index <= 200; index += 1) {
      const candidate = `TEAM ${index}`;
      if (!taken.has(candidate)) return candidate;
    }
    return `TEAM ${Date.now()}`;
  }, [plans]);

  const duplicatePlanRef = React.useRef(null);
  const duplicatePlan = async () => {
    if (!working) return;
    const suggested = nextPlanName();
    const name = typeof window !== "undefined" ? window.prompt("Name for the new plan", suggested) : suggested;
    if (name === null) return;
    const trimmed = String(name).trim() || suggested;
    const cleaned = saveableWeeks(working.weeks || {}, working.base, working);
    const r = await fetch("/api/plans", {
      method: "POST", headers: { "Content-Type": "application/json" },
      /* No id, so the API inserts rather than updating: that is what makes it a branch and not a save. */
      body: JSON.stringify({
        action: "save",
        name: trimmed, structure: working.structure, captain: working.captain, vice: working.vice,
        base: working.base, weeks: cleaned.weeks,
        ignores: working.ignores || [], maybeIds: working.maybe_ids || [],
      }),
    }).then((x) => x.json()).catch(() => ({ ok: false, error: "The copy could not be created." }));
    if (!r.ok) { setPlanError(r.error); return; }
    setPlanError(null);
    setPlanNotice(`Created ${trimmed}. You are now editing the copy; the original is unchanged.`);
    await loadPlans();
    if (r.id) setSelectedId(String(r.id));
  };
  duplicatePlanRef.current = duplicatePlan;

  /* NEW TEAM. A fresh plan copied from the live team, named TEAM n, opened at once. No prompt: the
     name can be changed with RENAME, and the point of the button is to get planning in one press. */
  const newTeam = async () => {
    if (!livePlan || !Array.isArray(livePlan.base) || !livePlan.base.length) { setPlanError("The live team has no players yet."); return; }
    const name = nextPlanName();
    const r = await fetch("/api/plans", {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        action: "save", name, structure: livePlan.structure || "3-5-2", captain: livePlan.captain ?? null, vice: livePlan.vice ?? null,
        base: livePlan.base, weeks: {}, ignores: [], maybeIds: [],
      }),
    }).then((x) => x.json()).catch(() => ({ ok: false, error: "The team could not be created." }));
    if (!r.ok) { setPlanError(r.error); return; }
    setPlanError(null); setPlanNotice(`${name} created from your live team.`);
    await loadPlans();
    if (r.id) setSelectedId(String(r.id));
  };

  /* Rename the draft on screen, without opening the manage list. */
  const renameDraft = async () => {
    if (!working || selectedId === "live") return;
    const name = window.prompt("Rename this draft", working.name);
    if (name === null) return;
    const trimmed = name.trim();
    if (!trimmed || trimmed === working.name) return;
    const r = await fetch("/api/plans", {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ action: "rename", id: working.id, name: trimmed }),
    }).then((x) => x.json()).catch(() => ({ ok: false, error: "The rename failed." }));
    if (!r.ok) { setPlanError(r.error); return; }
    setPlanError(null); loadPlans();
  };

  const saveAsNewDraft = async () => {
    if (!working) return;
    const cleaned = saveableWeeks(working.weeks, working.base, working);
    const name = nextPlanName();
    const r = await fetch("/api/plans", {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        action: "save",                       // sending no identifier creates a new row
        name, structure: working.structure, captain: working.captain, vice: working.vice,
        base: working.base, weeks: cleaned.weeks,
        ignores: working.ignores || [], maybeIds: working.maybe_ids || [],
      }),
    }).then((x) => x.json()).catch(() => ({ ok: false, error: "The draft could not be saved." }));
    if (!r.ok) { setPlanError(r.error); return; }
    setPlanError(null); setDirty(false);
    loadPlans();
    if (r.id) setSelectedId(String(r.id));
  };

  /* THE WEEK-BY-WEEK TABLE.
   *
   * The same shape the agent produces in chat: every player, their price, their projected points for
   * each gameweek in the range, and their total, with the captain, vice and bench positions marked
   * against the week they apply to. Built from the optimised range, so it says what the plan actually
   * does rather than what the pitch happens to be showing.
   *
   * Markers: C captain, V vice, Bn bench position n, BGK a benched goalkeeper. */
  const buildRangeTable = () => {
    if (!state || !model || !rangeProjection?.ok) return null;
    const weeks = (rangeProjection.weekly || []).map((week) => Number(week.gw));
    if (!weeks.length) return null;

    /* WHAT THE TABLE DESCRIBES.
     *
     * The plan as it stands, not the optimiser's suggestion. It used to read straight from the range
     * projection, so a manual substitution never appeared: you saved a change, exported, and got the
     * optimiser's eleven back. Where the week names its own line-up that is what is used, and the
     * projection is only the fallback for a week that names nothing. */
    const asPlanned = (week) => {
      const stored = shaped?.weeks?.[String(week.gw)] || shaped?.weeks?.[week.gw];
      if (!stored?.startingIds?.length) return week;
      return {
        ...week,
        starting_ids: stored.startingIds,
        bench_order: stored.benchOrder || week.bench_order || week.benchOrder || [],
        captain: stored.captain ?? week.captain,
        vice_captain: stored.vice ?? week.vice_captain ?? week.vice,
        structure: stored.structure || week.structure,
        chip: stored.chip ?? week.chip,
      };
    };
    const plannedWeeks = (rangeProjection.weekly || []).map(asPlanned);
    const players = [...(state.players || [])].sort((a, b) => {
      const order = { GKP: 0, DEF: 1, MID: 2, FWD: 3 };
      return (order[a.position] ?? 9) - (order[b.position] ?? 9) || Number(b.price) - Number(a.price);
    });

    const markerFor = (player, week) => {
      const id = Number(player.fpl_id);
      if (Number(week.captain) === id) return " C";
      if (Number(week.vice_captain ?? week.vice) === id) return " V";
      const order = (week.bench_order || week.benchOrder || []).map(Number);
      if (!order.includes(id)) return "";
      /* A benched keeper is BGK whatever his index, and the three outfield reserves are numbered among
         themselves from one. Reading the raw index produced "B0", which is not a slot, and called a
         benched keeper "B3" whenever the stored order did not happen to list him first. */
      if (player.position === "GKP") return " BGK";
      const outfieldOrder = order.filter((benchId) => {
        const benched = (state.players || []).find((entry) => Number(entry.fpl_id) === benchId);
        return benched && benched.position !== "GKP";
      });
      const at = outfieldOrder.indexOf(id);
      return at >= 0 ? ` B${at + 1}` : "";
    };

    /* Each cell carries the opponent as well as the number, because a projection without the fixture
       behind it cannot be judged. Read once per player across the whole range rather than per cell. */
    const fixturesFor = (player) => {
      const list = core ? nextFixtures(core.allFixtures || core.fixtures, core.teamById, player.team_id, 38, weeks[0]) : [];
      const byGw = new Map();
      for (const fixture of list) byGw.set(Number(fixture.gw), fixture);
      return byGw;
    };

    const header = ["Player", "Tm", "Pos", "Price", ...weeks.map((gw) => `GW${gw}`), "Tot"];
    const rows = players.map((player) => {
      let total = 0;
      const fixtures = fixturesFor(player);
      const cells = plannedWeeks.map((week) => {
        const gameweek = Number(week.gw);
        const score = Number(model.scoreForGw(player, gameweek) ?? 0);
        const starting = (week.starting_ids || week.startingIds || []).map(Number).includes(Number(player.fpl_id));
        const captain = Number(week.captain) === Number(player.fpl_id);
        /* Bench Boost pays the reserves too, so on that week everyone counts. */
        const counts = starting || week.chip === "benchboost";
        if (counts) total += score * (captain ? 2 : 1);
        const fixture = fixtures.get(gameweek);
        const opponent = fixture ? ` ${fixture.opp}${fixture.home ? "(H)" : "(A)"}` : " BLANK";
        return `${score.toFixed(2)}${opponent}${markerFor(player, week)}`;
      });
      return [player.web_name, player.team, player.position, Number(player.price).toFixed(1), ...cells, total.toFixed(2)];
    });

    const shapes = plannedWeeks.map((week) => {
      const chip = week.chip ? ` ${String(week.chip).toUpperCase()}` : "";
      return `GW${week.gw} ${week.structure || week.formation || "?"}${chip}`;
    }).join(", ");

    /* A markdown table, not space padding. Padded columns looked like a wall of text and fell apart the
       moment a name or an opponent ran long; pipes render as a real table wherever it is pasted. */
    const line = (cells) => `| ${cells.join(" | ")} |`;
    /* The headline is the sum of the column beside it. It used to be the optimiser's own figure, which
       stopped matching the moment the table began describing the plan as saved rather than the
       optimiser's suggestion, so the header read high against its own rows. */
    const hits = plannedWeeks.reduce((sum, week) => sum + Number(week.hit || week.transfer_hit || 0), 0);
    const total = (rows.reduce((sum, row) => sum + Number(row[row.length - 1]), 0) - hits).toFixed(2);
    const cost = (state.players || []).reduce((sum, player) => sum + Number(player.price || 0), 0).toFixed(1);
    /* The bank is 100.0 less what was PAID, never 100.0 less what the fifteen are worth today. The old
       form here went negative the moment a squad appreciated past 100.0, which is the same bug the money
       block below was fixed for; this copy of the sum was missed. squadMoney is the one accounting the
       validator, the transfers page and the pitch all share, so this cannot drift from them again. */
    const summaryMoney = squadMoney(state.players);

    return [
      `**GW${gwFrom}-${gwTo} · ${total} xPTS · squad £${cost}m · bank £${summaryMoney.bank.toFixed(1)}m**`,
      "",
      line(header),
      line(header.map(() => "---")),
      ...rows.map(line),
      "",
      shapes + ".",
      "C captain · V vice · B1-B3 bench order · BGK benched keeper",
    ].join("\n");
  };

  const copyRangeTable = async () => {
    const text = buildRangeTable();
    if (!text) { setPlanError("Nothing to copy yet: pick a squad and a gameweek range first."); return; }
    try {
      await navigator.clipboard.writeText(text);
      setPlanNotice("Week-by-week table copied to the clipboard.");
    } catch {
      setPlanError("Could not reach the clipboard. Check the browser permission.");
    }
  };

  const exportRangeTable = () => {
    const text = buildRangeTable();
    if (!text) { setPlanError("Nothing to export yet: pick a squad and a gameweek range first."); return; }
    const blob = new Blob([text], { type: "text/plain;charset=utf-8" });
    const url = window.URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = `${(working?.name || "squad").replace(/[^a-z0-9]+/gi, "-")}-GW${gwFrom}-${gwTo}.txt`;
    document.body.appendChild(link);
    link.click();
    link.remove();
    window.URL.revokeObjectURL(url);
    setPlanNotice("Week-by-week table downloaded.");
  };

  const patchWeek = (patch) => {
    if (!shaped) return;
    const weeks = { ...shaped.weeks };
    /* Canonical key. A stray one makes the whole draft unsaveable and cannot be cleared from here. */
    const gameweek = Number(gw);
    if (!Number.isInteger(gameweek) || gameweek < 1 || gameweek > 38) return;
    weeks[String(gameweek)] = { ...(weeks[String(gameweek)] || weeks[gameweek] || {}), ...patch };
    writePlan({ ...shaped, weeks });
  };

  /* OPTIMISE THE EXACT RANGE. Each gameweek uses the plan state after that week's transfers, then writes
     formation, XI, bench order, captain and vice in one atomic local update. The base fifteen is unchanged. */
  /* FILL & OPTIMISE, THE BUILDER'S OWN. With a slot empty (a player removed), the plan's players are kept
     and the same solver request the Builder sends fills the gap: the same money (bank plus what the kept
     players sell for), the same bench minimum and keeper cap (the Builder's Limits, shared), exclusions,
     XI locks, the plan's chips and the relaxed start filter a fill needs. The new player joins the plan,
     then OPTIMISE lays out every week of the range as it always does. */
  const [benchSpendOn] = usePersistentState("builder.benchSpendOn", true);
  const [benchBudgetSetting] = usePersistentState("builder.benchBudget", DEFAULT_MINIMUM_BENCH_SPEND);
  const [gkBudgetSetting] = usePersistentState("builder.goalkeeperBudget", "");
  const [filling, setFilling] = React.useState(false);
  const [optimiseAfterFill, setOptimiseAfterFill] = React.useState(false);
  const fillAbort = React.useRef(null);
  const squadShort = Boolean(working) && Array.isArray(working.base) && working.base.length < PLAN_RULES.squadSize;

  const doFillAndOptimise = async () => {
    if (!shaped || !core) { setPlanNotice("The plan is still loading. Try again in a moment."); return; }
    if (readOnly) { setPlanNotice("Your live team mirrors the official site, so it is not edited here. Press PLAN FROM MY TEAM to copy it into a plan, then optimise that."); return; }
    const byId = new Map(core.players.map((p) => [Number(p.fpl_id), p]));
    const kept = (working.base || []).map((b) => ({ ...b, live: byId.get(Number(b.fpl_id)) })).filter((b) => b.live);
    const keepIds = kept.map((b) => Number(b.fpl_id));
    const ignores = (working.ignores || []).map(Number).filter((id) => !keepIds.includes(id));
    /* Money: bank plus what the kept players sell for, the figure the pitch shows. */
    const sellOf = (b) => saleValue(Number(b.purchasePrice ?? b.live.price), Number(b.live.price)) ?? Number(b.live.price);
    const priceOverrides = Object.fromEntries(kept.map((b) => [String(b.fpl_id), sellOf(b)]));
    const keptValue = kept.reduce((sum, b) => sum + sellOf(b), 0);
    const budget = Math.round((Number(bankNow) + keptValue) * 10) / 10;
    /* Same affordability check as the Builder, before asking the solver. */
    const need = { GKP: 2, DEF: 5, MID: 5, FWD: 3 };
    const clubCounts = new Map(); for (const b of kept) clubCounts.set(b.live.team_id, (clubCounts.get(b.live.team_id) || 0) + 1);
    let cheapest = 0; const lines = [];
    for (const [pos, quota] of Object.entries(need)) {
      const n = quota - kept.filter((b) => b.live.position === pos).length;
      if (n <= 0) continue;
      const options = core.players.filter((p) => p.position === pos && !ignores.includes(Number(p.fpl_id)) && !keepIds.includes(Number(p.fpl_id))
        && (clubCounts.get(p.team_id) || 0) < 3).map((p) => Number(p.price)).filter(Number.isFinite).sort((a, b) => a - b);
      if (options.length < n) { setPlanNotice(`No ${pos} left to pick after your exclusions.`); return; }
      cheapest += options.slice(0, n).reduce((a, b) => a + b, 0);
      lines.push(`${n} ${pos} from ${options[0].toFixed(1)}`);
    }
    const left = Math.round((budget - keptValue) * 10) / 10;
    if (cheapest > left + 1e-9) { setPlanNotice(`${left.toFixed(1)} left, but filling the gaps (${lines.join(", ")}) costs at least ${cheapest.toFixed(1)}. Sell or swap someone first.`); return; }
    const chipSchedule = {};
    for (let g = gwFrom; g <= gwTo; g += 1) { const chip = (shaped.weeks?.[g] || shaped.weeks?.[String(g)] || {}).chip; if (chip) chipSchedule[g] = chip; }
    const benchMin = benchSpendOn ? (Number.isFinite(Number(benchBudgetSetting)) ? Number(benchBudgetSetting) : 0) : 0;
    const gkCap = String(gkBudgetSetting ?? "").trim() !== "" && Number(gkBudgetSetting) > 0 ? Number(gkBudgetSetting) : null;
    const missing = PLAN_RULES.squadSize - kept.length;
    const label = gwTo === gwFrom ? `GW${gwFrom}` : `GW${gwFrom}-GW${gwTo}`;
    setPlanNotice(`Keeping all ${kept.length}, filling ${missing} and optimising ${label}…`);
    setFilling(true);
    if (fillAbort.current) fillAbort.current.abort();
    const controller = new AbortController(); fillAbort.current = controller;
    const result = await fetch("/api/exact-squad", {
      method: "POST", signal: controller.signal, headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        gw_from: gwFrom, gw_to: gwTo, budget, price_overrides: priceOverrides,
        minimum_bench_spend: benchMin, maximum_goalkeeper_spend: gkCap, xr: false, chip_schedule: chipSchedule,
        locks: kept.filter((b) => b.mustStart).map((b) => Number(b.fpl_id)), keep: keepIds, ignores,
        only_formation: null, minimum_start_probability: 0,
      }),
    }).then((r) => r.json()).catch((error) => (error && error.name === "AbortError" ? { ok: false, cancelled: true, error: "Cancelled. Nothing changed." } : { ok: false, error: "The exact optimiser request failed." }));
    setFilling(false);
    if (fillAbort.current === controller) fillAbort.current = null;
    if (!result || !result.ok) {
      setPlanNotice(result?.infeasible ? `${result.error || "No legal fill was found."} Loosen the bench minimum, the keeper cap or a lock and try again.` : (result?.error || "The fill failed."));
      return;
    }
    const added = [...(result.xi || []), ...(result.bench || [])].filter((p) => !keepIds.includes(Number(p.fpl_id)));
    const base = [...(working.base || []), ...added.map((p) => {
      const live = byId.get(Number(p.fpl_id)) || p;
      return { fpl_id: Number(p.fpl_id), position: live.position, team_id: live.team_id, price: Number(live.price), purchasePrice: Number(live.price), starting: true };
    })];
    writePlan({ ...working, base });
    setPlanNotice(`Filled ${added.length} slot${added.length === 1 ? "" : "s"} around your ${kept.length} with ${added.map((p) => p.web_name || p.name).join(", ")}. Laying out ${label}…`);
    setOptimiseAfterFill(true);
  };
  /* Once the filled plan is on the page, lay out every week of the range exactly as OPTIMISE does. */
  React.useEffect(() => {
    if (!optimiseAfterFill || squadShort || !rangeProjection?.ok) return;
    setOptimiseAfterFill(false);
    doOptimiseRange();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [optimiseAfterFill, squadShort, rangeProjection]);

  const doOptimiseRange = () => {
    /* IT ALWAYS RUNS.
     *
     * This used to compare the stored eleven against the one the optimiser would pick and refuse when
     * they matched. The comparison looked at the starting ids and the captain and nothing else, so a
     * plan whose bench order or vice was wrong counted as optimised and the button did nothing. Worse,
     * it compared against a projection that may have been computed before the last price or line-up
     * change, so "already optimised" could mean "optimised against numbers that have since moved".
     *
     * The workaround was to optimise over a different range, save, then come back. That is a bug with
     * extra steps. Pressing it now rewrites every week in the range from the current projection, which
     * includes the bench order, so the order fix applies with it and no second press is needed. */
    /* A BUTTON THAT DOES NOTHING MUST SAY WHY.
     *
     * Three conditions used to return in silence: the live team is read-only, the plan has not loaded,
     * or the optimiser found no legal answer. Pressing OPTIMISE with your real team selected produced
     * nothing at all, not even a message, which reads as the button being broken. Each case now says
     * what is going on and what to do instead. */
    if (!shaped) { setPlanNotice("The plan is still loading. Try again in a moment."); return; }
    if (readOnly) {
      setPlanNotice("Your live team mirrors the official site, so it is not edited here. Press PLAN FROM MY TEAM to copy it into a plan, then optimise that.");
      return;
    }
    if (!rangeProjection?.ok) {
      setPlanNotice(rangeProjection?.error || `No legal eleven was found for GW${gwFrom}-GW${gwTo}. Check the range covers published fixtures.`);
      return;
    }
    /* Hold the week being viewed across the rewrite and put it back afterwards. The handler no longer
       moves it, but rewriting the plan re-runs everything downstream, so this asserts it rather than
       trusting that nothing else does. */
    const viewing = gw;
    writePlan(applyOptimisedRangeToPlan(shaped, rangeProjection));
    setGw(viewing);
    if (typeof window !== "undefined") window.requestAnimationFrame(() => setGw(viewing));
    /* Stay on the gameweek you were looking at. It used to jump back to the first week of the range, so
       the one screen that would show you what changed was the one it took you away from. */
    const weeksDone = (rangeProjection.weekly || []).length;
    const chipWeeks = (rangeProjection.weekly || [])
      .filter((week) => week.chip)
      .map((week) => `${String(week.chip).toUpperCase()} on GW${week.gw}`);
    setPlanNotice(`Optimised GW${gwFrom}-GW${gwTo}: ${weeksDone} gameweek${weeksDone === 1 ? "" : "s"} rewritten, `
      + `${fmtPts(Number(rangeProjection.total?.net_xpts ?? 0))} xPTS total`
      + `${chipWeeks.length ? `, ${chipWeeks.join(" and ")} included` : ""}.`);
  };

  const changeRange = (from, to) => {
    const movedEarlier = from < gwFrom;
    setGwFrom(from);
    setGwTo(to);
    /* Picking an earlier start week is going back in time: show that week straight away. */
    if (movedEarlier) { setGw(from); setChipGw(from); return; }
    /* Only move the viewed week if it has fallen outside the new range. Snapping to the first week every
       time is what kept throwing you back to GW1: widening the range, optimising, or anything else that
       re-ran this all did it. */
    setGw((current) => (current < from || current > to ? from : current));
    setChipGw((current) => (current < from || current > to ? from : current));
  };


  /* The gameweek control, at pill size, sitting on the pitch under the formation dropdown. It used to be a
     56px-tall row above the pitch, which pushed the squad down the page for something you touch rarely. */
  /* The same control the Builder draws, from the same component. Both pages had written their own, and
     they had drifted to different heights and different type for an identical action: one of them also
     never said which range the week belonged to, which on a plan spanning half a season is the first
     thing a reader wants. It keeps its place on the pitch and its class, so the mobile sizing rules that
     already exist for it still apply. */
  /* The chip row follows the week on the pitch: step to GW8 and a chip played in GW7 shows as used. */
  React.useEffect(() => { if (Number.isFinite(Number(gw))) setChipGw(Number(gw)); }, [gw]);

  const gwControl = (
    <GameweekStepper gw={gw} from={gwFrom} to={gwTo} live={liveGw} onChange={setGw} className="zeus-gw-stepper" />
  );

  /* The headline figures, as pills under the budget rather than tall boxes above the pitch. */
  const pill = (label, value, tone) => (
    <span style={{ display: "flex", alignItems: "center", gap: 6, background: T.pill,
      border: `1px solid ${T.line}`, borderRadius: S.radiusSm, padding: "0 10px", height: S.ctrlSm }}>
      <span style={{ ...lang(13, 700) }}>{label}</span>
      <span style={val(15, tone)}>{value}</span>
    </span>
  );

  const transfers = shaped ? ((shaped.weeks[gw] || {}).transfers || []) : [];

  /* Bench and start, stored as a starting-eleven list for this gameweek. Same-position exchange only,
     so the eleven always stays legal and nobody can be lost the way a dropped drag could lose them. */
  /* A swap is an exchange between two named players, chosen by clicking. Identical to the Builder. */
  /* SWAPPING ACROSS POSITIONS.
   *
   * A swap used to be refused unless both players played the same position, so a midfield could never be
   * traded for a defender even when the eleven that came out was perfectly legal. FPL does not work that
   * way: any eleven is allowed as long as it has one keeper, at least three defenders, at least one
   * forward and eleven players. So the rule here is the real rule. The week's formation is rewritten to
   * match whatever the new eleven actually is, rather than the swap being blocked to protect a shape. */
  const shapeOf = (starters) => {
    const count = (position) => starters.filter((player) => player.position === position).length;
    return { gk: count("GKP"), def: count("DEF"), mid: count("MID"), fwd: count("FWD") };
  };
  const isLegalXi = (starters) => {
    if (starters.length !== 11) return false;
    const { gk, def, mid, fwd } = shapeOf(starters);
    return gk === 1 && def >= 3 && def <= 5 && mid >= 2 && mid <= 5 && fwd >= 1 && fwd <= 3;
  };
  const startersAfterSwap = (a, b) => {
    if (!state) return null;
    const flipped = state.players.map((player) => (
      player.fpl_id === a.fpl_id ? { ...player, starting: !a.starting }
        : player.fpl_id === b.fpl_id ? { ...player, starting: !b.starting }
          : player
    ));
    return flipped.filter((player) => player.starting);
  };

  const swapPair = (a, b) => {
    if (!state || readOnly) return;

    /* Two reserves changing places is a reordering of the autosub queue, not a change to the eleven, so
       it writes the bench order rather than going near the starting list. The reserve keeper is left out:
       he can only replace the keeper, so his place in the queue is meaningless and fixed. */
    if (!a.starting && !b.starting) {
      if (a.position === "GKP" || b.position === "GKP") {
        setPlanError("The reserve keeper's place is fixed. He can only ever replace the keeper.");
        return;
      }
      const current = (shaped?.weeks?.[String(gw)]?.benchOrder || [])
        .map(Number)
        .filter((id) => state.players.some((player) => Number(player.fpl_id) === id && !player.starting));
      const queue = current.length
        ? current
        : state.players.filter((player) => !player.starting && player.position !== "GKP")
          .sort((x, y) => Number(model?.scoreForGw(y, gw) ?? 0) - Number(model?.scoreForGw(x, gw) ?? 0))
          .map((player) => Number(player.fpl_id));
      const outfield = queue.filter((id) => {
        const player = state.players.find((entry) => Number(entry.fpl_id) === id);
        return player && player.position !== "GKP";
      });
      const from = outfield.indexOf(Number(a.fpl_id));
      const to = outfield.indexOf(Number(b.fpl_id));
      if (from < 0 || to < 0) return;
      [outfield[from], outfield[to]] = [outfield[to], outfield[from]];
      /* The keeper leads the stored order, so the week still names all four reserves. */
      const keeperIds = state.players
        .filter((player) => !player.starting && player.position === "GKP")
        .map((player) => Number(player.fpl_id));
      setPlanError(null);
      patchWeek({ benchOrder: [...keeperIds, ...outfield] });
      return;
    }

    const starters = startersAfterSwap(a, b);
    if (!starters || !isLegalXi(starters)) {
      setPlanError("That swap would leave an illegal eleven. FPL needs one keeper, three or more defenders and at least one forward.");
      return;
    }
    const outgoing = Number((a.starting ? a : b).fpl_id);
    const incoming = Number((a.starting ? b : a).fpl_id);
    /* THE ELEVEN KEEPS ITS ORDER TOO.
     *
     * startersAfterSwap filters the squad, so the incoming player arrived wherever he happened to sit in
     * the squad list rather than in the place the man he replaced had. On the pitch that read as the row
     * he joined being reordered while the other rows were left alone, which looked like ORDER FIX firing
     * on one line for no reason. He takes the outgoing player's index; nobody else moves. */
    const previousOrder = (shaped?.weeks?.[String(gw)]?.startingIds || [])
      .map(Number)
      .filter((id) => state.players.some((player) => Number(player.fpl_id) === id));
    const seed = previousOrder.length === 11
      ? previousOrder
      : state.players.filter((player) => player.starting).map((player) => Number(player.fpl_id));
    const startingIds = seed.map((id) => (id === outgoing ? incoming : id));
    if (!startingIds.includes(incoming)) startingIds.push(incoming);
    const stored = (shaped?.weeks?.[String(gw)]?.benchOrder || []).map(Number);
    /* THE BENCH KEEPS ITS ORDER.
     *
     * This rebuilt the bench from squad order every time, so swapping one starter for one reserve
     * reshuffled the other three as a side effect and an autosub queue set up by hand was lost on an
     * unrelated move. The reserve coming on vacates a slot; the starter going off takes exactly that
     * slot, and nobody else moves. Anyone the stored order does not mention is appended. */
    const benchNow = state.players.filter((player) => !startingIds.includes(player.fpl_id))
      .map((player) => Number(player.fpl_id));
    const substituted = stored
      .map((id) => (id === incoming ? outgoing : id))
      .filter((id) => benchNow.includes(id));
    const benchOrder = [...substituted, ...benchNow.filter((id) => !substituted.includes(id))];
    const { def, mid, fwd } = shapeOf(starters);
    setPlanError(null);
    patchWeek({ startingIds, benchOrder, structure: `${def}-${mid}-${fwd}` });
  };

  /* Every player who could legally change places with this one, regardless of position. */
  const partnersFor = (p) => (state
    ? state.players.filter((x) => {
      if (x.fpl_id === p.fpl_id) return false;
      /* Reserve to reserve is a queue reorder, allowed between outfield reserves only. */
      if (!p.starting && !x.starting) return p.position !== "GKP" && x.position !== "GKP";
      if (Boolean(x.starting) === Boolean(p.starting)) return false;
      const starters = startersAfterSwap(p, x);
      return Boolean(starters) && isLegalXi(starters);
    })
    : []);

  const addToSquad = (incoming) => {
    if (readOnly || !working) return;
    const base = [...(working.base || []), {
      fpl_id: incoming.fpl_id, position: incoming.position, team_id: incoming.team_id,
      price: Number(incoming.price), purchasePrice: Number(incoming.price), starting: true,
    }];
    writePlan({ ...working, base });
  };

  /* REMOVE. Takes a player out of the fifteen and leaves the slot empty, the way the Builder does. He is
     dropped from the base and from every week's line-up, transfers that brought him in are dropped with
     him, and the armband moves off him. The plan saves again once the slot is filled. */
  const removeFromSquad = (player, extra = {}) => {
    if (readOnly || !working || !player) return;
    const id = Number(player.fpl_id);
    const base = (working.base || []).filter((b) => Number(b.fpl_id) !== id);
    const weeks = {};
    for (const [gw, week] of Object.entries(working.weeks || {})) {
      if (!week) continue;
      const next = { ...week };
      if (Array.isArray(next.startingIds)) next.startingIds = next.startingIds.filter((x) => Number(x) !== id);
      if (Array.isArray(next.benchOrder)) next.benchOrder = next.benchOrder.filter((x) => Number(x) !== id);
      if (Array.isArray(next.transfers)) { const kept = next.transfers.filter((t) => Number(t.in) !== id); next.transfers = kept.length ? kept : null; }
      if (Number(next.captain) === id) next.captain = null;
      if (Number(next.vice) === id) next.vice = null;
      weeks[gw] = next;
    }
    writePlan({ ...working, base, weeks,
      captain: Number(working.captain) === id ? null : working.captain,
      vice: Number(working.vice) === id ? null : working.vice, ...extra });
  };

  const completeTransfer = (incoming) => {
    // No outgoing player means an empty slot is being filled, which is free.
    if (!replacing) return addToSquad(incoming);
    if (readOnly) return;
    patchWeek({ transfers: [...transfers, {
      out: replacing.fpl_id, in: incoming.fpl_id,
      position: incoming.position, team_id: incoming.team_id, price: Number(incoming.price),
    }] });
    setReplacing(null);
  };

  /* THESE HOOKS MUST RUN ON EVERY RENDER, so they sit above the early returns below.
   *
   * They were written further down, next to the money they feed, which reads better and is wrong: React
   * counts hooks by call order, so a render that bailed out at the error card ran three fewer than the
   * render before it and threw. On a phone that is a blank page and "a client-side exception has
   * occurred", with nothing to say which component did it. */
  /* REAL PURCHASE PRICES FOR ANY PLAYER YOU ACTUALLY OWN, IN ANY PLAN.
   *
   * What a player cost you is a fact about your team, not about the draft he happens to appear in. A
   * draft copied from the live squad inherited whatever the old sync had invented, so the same player
   * was valued differently depending on which plan was open. Anyone genuinely owned is priced at what
   * was genuinely paid, everywhere; anyone else keeps the plan's own record, which is correct for a
   * player added in the Builder at the price of the day. */
  const ownedIds = React.useMemo(() => new Set(
    entryMoney && entryMoney.players ? Object.keys(entryMoney.players).map(Number) : [],
  ), [entryMoney]);

  const pricedPlayers = React.useMemo(() => {
    if (!state) return [];
    const real = entryMoney && entryMoney.players ? entryMoney.players : null;
    if (!real) return state.players;
    return state.players.map((player) => {
      const known = real[String(player.fpl_id)] || real[Number(player.fpl_id)];
      return known ? { ...player, purchasePrice: known.purchase } : player;
    });
  }, [state, entryMoney]);

  /* The plan holds the squad you own when every one of its fifteen is one of yours. That is what makes
     the account's bank the right bank for it. */
  const matchesOwnedSquad = React.useMemo(() => {
    if (!state || !ownedIds.size) return false;
    const ids = state.players.map((player) => Number(player.fpl_id));
    return ids.length > 0 && ids.every((id) => ownedIds.has(id));
  }, [state, ownedIds]);

  if (err) return <ErrorCard onRetry={load} />;
  if (!core || !model || plans === null) {
    return <div data-zeus-ui-version="core-restoration-v3" style={{ display: "flex", flexDirection: "column", gap: S.gap }}><Skeleton h={110} /><Skeleton h={560} /></div>;
  }

  const empty = !state || state.players.length === 0;
  /* THE LIVE TEAM IS A REAL SQUAD NOW, SO IT BELONGS IN THE LIST.
   *
   * It used to be a hard-coded read-only slot behind a flag, because before a gameweek had been played
   * there were no picks to show and the slot would have been an empty box. There are picks now: the
   * team ID connect writes them into this plan. Hiding your actual team behind a flag that is off
   * means the one squad that certainly matters is the one squad you cannot open.
   *
   * It is listed first and only when it actually holds players, so it never appears as an empty box. */
  const liveHasPlayers = Boolean(livePlan && Array.isArray(livePlan.base) && livePlan.base.length > 0);
  const options = [
    ...(liveHasPlayers || SHOW_HARDCODED_SQUAD_4812
      ? [{ id: "live", label: livePlan && livePlan.name ? livePlan.name : "My team" }]
      : []),
    ...(plans || []).map((p) => ({ id: String(p.id), label: p.name })),
  ];
  /* THE DRAFT CYCLER.
   *
   * Sitting above the right-hand reserve, so a draft can be flicked through while scrolled down at the
   * pitch rather than scrolling back to the dropdown at the top of the page every time. The gameweek
   * stepper sits directly above it, for the same reason. */
  /* The cycler flicks through every team in the dropdown, My team included and first, so a draft can be
     compared with the team you actually have without going back up to the dropdown. */
  const cycleOptions = options;
  const cycleDraft = (step) => {
    if (!cycleOptions.length) return;
    const at = cycleOptions.findIndex((option) => String(option.id) === String(selectedId));
    const next = at < 0
      ? cycleOptions[step > 0 ? 0 : cycleOptions.length - 1]
      : cycleOptions[(at + step + cycleOptions.length) % cycleOptions.length];
    if (!next) return;
    /* Stay on the gameweek being viewed. Comparing two drafts at GW5 means looking at GW5 in both, and
       being dropped back to the first week on every switch made that impossible. */
    setSelectedId(String(next.id));
    setReplacing(null);
  };

  const currentOption = options.find((option) => String(option.id) === String(selectedId)) || null;

  /* Unsaved work is announced where the work happens. Making a swap at the pitch used to leave the only
     SAVE button at the top of the page, out of sight, so a change could be made and lost without ever
     seeing a prompt. This appears only when something is actually unsaved. */
  const pitchSaveBar = !readOnly && dirty && selectedId !== "live" ? (
    <div className="zeus-pitch-savebar" aria-label="Unsaved changes">
      <span style={lang(12.5, 700, T.green)}>UNSAVED</span>
      <button type="button" onClick={undo} disabled={!undoStack.length} className="fb-press"
        aria-label="Undo the last change"
        style={{ background: T.plate, border: `1px solid ${T.line}`, ...lang(12.5, 700) }}>
        UNDO
      </button>
      <button type="button" onClick={saveDraft} className="fb-press"
        aria-label="Save this draft"
        style={{ background: T.green, border: "none", ...lang(12.5, 800, "var(--on-green)") }}>
        SAVE
      </button>
    </div>
  ) : null;

  /* Puts the bench back to xPTS order for this week. Once two reserves are swapped by hand an explicit
     order is stored and the automatic sort stops applying, so there has to be a way back to it. */
  const reoptimiseBench = () => {
    if (readOnly || !state || !model) return;
    /* The stored bench order must name all four reserves, keeper included. Writing only the three
       outfield reserves left the week with a fifteen that did not add up, and the save check then threw
       the whole week away, taking any substitution made that week with it. The keeper is pinned to the
       front, where he is always displayed. */
    const keepers = state.players.filter((player) => !player.starting && player.position === "GKP");
    const outfield = state.players
      .filter((player) => !player.starting && player.position !== "GKP")
      .sort((a, b) => Number(model.scoreForGw(b, gw) ?? 0) - Number(model.scoreForGw(a, gw) ?? 0));
    if (outfield.length < 2) return;
    const order = [...keepers, ...outfield].map((player) => Number(player.fpl_id));
    patchWeek({ benchOrder: order });
    setPlanNotice(`Bench reordered by xPTS for GW${gw}.`);
  };

  /* ORDER FIX.
   *
   * Only the left-to-right order of the eleven already on the pitch, within each row: best first. It
   * does not choose who plays, does not touch the bench, and does not change the formation, so the
   * projection for the week is identical before and after. It is purely how the row reads. */
  const orderFix = () => {
    if (readOnly || !state || !model) return;
    const starters = state.players.filter((player) => player.starting);
    if (starters.length !== 11) return;
    const rank = { GKP: 0, DEF: 1, MID: 2, FWD: 3 };
    const ordered = [...starters].sort((a, b) => {
      const byRow = (rank[a.position] ?? 9) - (rank[b.position] ?? 9);
      if (byRow !== 0) return byRow;
      return Number(model.scoreForGw(b, gw) ?? 0) - Number(model.scoreForGw(a, gw) ?? 0);
    });
    patchWeek({ startingIds: ordered.map((player) => player.fpl_id) });
    setPlanNotice(`Line-up reordered by xPTS within each position for GW${gw}.`);
  };

  const benchFooter = !readOnly && !empty ? (
    <button type="button" onClick={reoptimiseBench} className="fb-press zeus-bench-reoptimise"
      aria-label="Reorder the bench by projected points"
      style={{ background: T.plate, border: `1px solid ${T.line}`, ...lang(12.5, 700) }}>
      REOPTIMISE BENCH · GW{gw}
    </button>
  ) : null;

  /* WEEK AND TEAM, UP WITH THE PILLS. The stepper and the team changer sit in the pitch's top-right stack
     under ORDER FIX, a touch smaller than the pills, instead of below the pitch. */
  const weekAndTeam = (
    <div className="zeus-pitch-extras-row zeus-week-team">
      {gwControl}
      <div className="zeus-draft-cycler" aria-label="Cycle teams">
        <button type="button" onClick={() => cycleDraft(-1)} disabled={cycleOptions.length < 2}
          aria-label="Previous team" className="fb-press"
          style={{ background: "transparent", border: "none", ...lang(17, 700) }}>‹</button>
        <span className="zeus-draft-cycler-name" title={currentOption?.label || ""} style={lang(13, 700)}>
          {currentOption?.label || "NO SQUADS"}
        </span>
        <button type="button" onClick={() => cycleDraft(1)} disabled={cycleOptions.length < 2}
          aria-label="Next team" className="fb-press"
          style={{ background: "transparent", border: "none", ...lang(17, 700) }}>›</button>
      </div>
    </div>
  );
  const benchExtras = (
    <div className="zeus-pitch-extras">
      {pitchSaveBar}
      {isMobile && weekAndTeam}
    </div>
  );

  const hit = week ? week.hit : 0;

  /* MONEY.
   *
   * This used to work the bank out as 100.0 less what the fifteen are worth today. The moment a squad
   * appreciated past 100.0 that went negative, nothing was affordable, and the page became unusable
   * for exactly the managers whose players had gone up. The bank is 100.0 less what was PAID, which
   * cannot go negative, and it is the same figure the validator and the transfers page use.
   *
   * Selling raises the sale value, not the current price: FPL keeps half of any rise. The old call
   * passed the current price in as both arguments, so the rule could never fire and a risen player
   * appeared to be worth more than he sells for. */
  /* The official bank when this is the real team, the derivation when it is a draft that was never
     actually bought. A draft has no bank of its own, so there is nothing truer to prefer. */
  /* Derived live rather than read off the plan row, because the plans table has no column for any of
     this: the sync computed it correctly and the write dropped it in silence. It also changes without
     anything happening here, so caching it would only ever serve yesterday's answer. */

  /* THE BANK IS THE ACCOUNT'S TOO, FOR ANY PLAN HOLDING THE TEAM YOU OWN.
   *
   * A draft copied from the live team is the same fifteen and the same money until it is changed, so
   * reporting a different bank for it was never right. A draft whose squad has diverged is a different
   * team and keeps the derivation, which is the only honest answer for a squad that was never bought. */
  /* Whether this plan was built with xR on. The Squad page reorders the eleven from the fifteen you own
     and xR decides acquisitions only, so there is no switch here: rebuilding the fifteen is the Builder's
     job. What this page can do is say which kind of plan it is showing. */
  const builtWithXr = XR_ENABLED && Boolean(selected && selected.xr);

  const knownBank = entryMoney && Number.isFinite(Number(entryMoney.bank)) && matchesOwnedSquad
    ? Number(entryMoney.bank)
    : null;
  /* Real purchase prices where the official API can give them. The stored ones came from a sync that
     invented them by scaling the squad to a hundred million, so a squad whose prices have moved reported
     a value nobody would ever receive for it. */


  const money = state
    ? squadMoney(pricedPlayers, undefined, PLAN_RULES.budget, knownBank)
    : { paid: 0, value: 0, bank: 0, spend: 0 };
  const bankNow = money.bank;
  /* THE TEAM'S VALUE IS WHAT IT SELLS FOR. The pill added today's prices (100.6) to the bank (0.2) and
     reported 100.8; FPL reports 99.7 + 0.2 = 99.9, because a player you own sells for what you paid plus
     half of any rise. Players you do not own (in a draft) count at today's price. */
  const sellSpend = Math.round(pricedPlayers.reduce((sum, p) => {
    const now = Number(p.price);
    const sale = saleValue(p.purchasePrice ?? now, now);
    return sum + (Number.isFinite(Number(sale)) ? Number(sale) : now);
  }, 0) * 10) / 10;
  const spendable = replacing
    ? bankNow + (saleValue(replacing.purchasePrice ?? replacing.price, replacing.price) ?? Number(replacing.price))
    : bankNow;

  return (
    <div data-zeus-ui-version="core-restoration-v3" style={{ display: "flex", flexDirection: "column", gap: 12 }}>
      {/* ONE PANEL, THREE ROWS.
          The team first: TEAMS, the team select, and the one primary action, OPTIMISE, taller and green.
          Then the everyday actions: SAVE, UNDO, DUPLICATE and a More menu holding the rest. Then the
          settings: the gameweek range, the chip gameweek and the chips. On a phone the settings sit
          behind one toggle whose label reads the current range and chip. Nothing is removed. */}
      {/* ONE BUTTON FOR THE CONTROLS (desktop). Everything that drives this page sits behind OPEN, so the pitch
          and the player list have the screen; on a phone the controls stay where they are. The choice is
          remembered. */}
      {!isMobile && (
        <div style={{ display: "flex", justifyContent: "center" }}>
          <button type="button" onClick={() => setControlsOpen((v) => !v)} aria-expanded={controlsOpen} className="fb-press zeus-controls-toggle"
            style={{ height: S.ctrl, padding: "0 28px", minWidth: 180, borderRadius: S.radiusSm, background: T.plate, border: `1px solid ${T.line}`, ...lang(15, 700, "#FFFFFF"),
              display: "inline-flex", alignItems: "center", justifyContent: "center", gap: S.gapSm }}>
            {controlsOpen ? "CLOSE" : "OPEN"} <span aria-hidden="true" style={{ display: "inline-block", transform: controlsOpen ? "rotate(180deg)" : "none" }}>⌄</span>
          </button>
        </div>
      )}
      <div style={{ display: (!isMobile && !controlsOpen) ? "none" : undefined }}>
      <Panel label="Squad controls">
        <PanelRow ariaLabel="Team">
          <Button tone="white" onClick={() => setManaging(true)} title="Open, rename, delete or copy any saved team">MANAGE TEAMS</Button>
          <Field label="Team" grow className="zeus-field-plan">
            <Select value={selectedId} aria-label="Select squad"
              onChange={(e) => {
                const v = e.target.value;
                setSelectedId(v); setReplacing(null);
              }}>
              {options.length === 0 && <option value="">NO TEAMS YET</option>}
              {options.map((o) => <option key={o.id} value={o.id}>{o.label}</option>)}
            </Select>
          </Field>
          {/* A new saved plan copied from your official fifteen, whatever team is showing. */}
          <Button tone="white" disabled={!liveHasPlayers}
            title="Create a new saved plan copied from your official team" className="zeus-phone-wide"
            onClick={() => { setSelectedId("live"); setReplacing(null); setTimeout(() => duplicatePlanRef.current && duplicatePlanRef.current(), 50); }}>
            PLAN FROM MY TEAM
          </Button>
          {!readOnly && working && selectedId !== "live" && (
            squadShort ? (
              <Button tone="green" hero wide className="zeus-push" onClick={doFillAndOptimise} disabled={filling}
                icon={<Wand2 size={18} aria-hidden="true" />}
                title="Keeps every player in the plan, fills the empty slots with the best players for the range (same solver and limits as the Builder), then lays out every week.">
                {filling ? "FILLING…" : "FILL & OPTIMISE"} GW{gwFrom}{gwTo === gwFrom ? "" : `-GW${gwTo}`}
              </Button>
            ) : (
            <Button tone="green" hero wide className="zeus-push" onClick={doOptimiseRange} disabled={!rangeProjection?.ok}
              data-zeus-feature="squad-optimise-v3" icon={<Wand2 size={18} aria-hidden="true" />}
              title="Picks the best eleven, bench order, captain and transfers for every week in the range.">
              OPTIMISE GW{gwFrom}{gwTo === gwFrom ? "" : `-GW${gwTo}`}
            </Button>
            )
          )}
        </PanelRow>

        <PanelRow ariaLabel="Squad actions">
          {!readOnly && working && selectedId !== "live" && (
            <>
              <Button tone={dirty ? "green" : "greendark"} onClick={saveDraft} disabled={!dirty}>
                {dirty ? "SAVE" : "SAVED"}
              </Button>
              <Button tone="white" onClick={undo} disabled={!undoStack.length}>UNDO</Button>
            </>
          )}
          {/* Rendered from first paint and disabled until the plan copy exists, so nothing moves between
              your first click and your second. */}
          <Button tone="yellow" onClick={duplicatePlan} disabled={!working} data-zeus-feature="squad-duplicate-v1"
            title="Copy this team into a new plan and open it. The original is untouched.">
            DUPLICATE
          </Button>
          {/* Squad keeps a legal fifteen, so players only leave by transfer. Removing, clearing and rebuilding
              are the Builder's job; this opens the same team there in one tap. */}
          <Button tone="white" disabled={!working}
            title="Open this team in the Builder, where players can be removed and the squad rebuilt"
            onClick={() => {
              const id = selectedId === "live" ? (livePlan && livePlan.id) : selectedId;
              window.location.assign(id ? `/builder?plan=${encodeURIComponent(id)}` : "/builder");
            }}>EDIT IN BUILDER</Button>
        </PanelRow>

        {(() => {
          const chipLabel = SQUAD_CHIPS.find((item) => item.key === chipOnChosenWeek)?.label || null;
          const row = (
            <PanelRow className="zeus-settings-row" ariaLabel="Squad settings"
              style={{ pointerEvents: working ? "auto" : "none" }}>
              <GameweekRange from={gwFrom} to={gwTo} min={1} max={lastGw} live={liveGw} compact
                onChange={changeRange}
                description="Each gameweek uses that week's owned 15, planned transfers, chip and transfer cost." />
              {!readOnly && (
                <>
                  <Field label="Chip gameweek" title="The gameweek the selected chip is played in.">
                    <Select value={chipGw} className={gwSelectClass(chipGw, liveGw).trim() || undefined} onChange={(event) => setChipGw(Number(event.target.value))}
                      aria-label="Chip gameweek">
                      {Array.from({ length: gwTo - gwFrom + 1 }, (_, index) => gwFrom + index).map((gameweek) => (
                        <option key={gameweek} value={gameweek} style={gwOptionStyle(gameweek, liveGw)}>{gwOptionLabel(gameweek, liveGw)}</option>
                      ))}
                    </Select>
                  </Field>
                  {/* Which chips this half has already taken, so a spent one reads as spent instead of
                      looking available until the save is refused. */}
                  <Field label="Chip" wide>
                    <ChipControls compact stack={isMobile} chip={chipOnChosenWeek} onChange={toggleChip} gw={chipGw}
                      usage={chipsForGw(chipGw)} />
                  </Field>
                </>
              )}
            </PanelRow>
          );
          if (!isMobile) return row;
          const summary = `GW${gwFrom}${gwTo === gwFrom ? "" : `-${gwTo}`}${chipLabel ? ` · ${chipLabel} GW${chipGw}` : ""}`;
          return (
            <Disclosure label="Gameweeks and chips" summary={summary} open={settingsOpen}
              onToggle={() => setSettingsOpen((value) => !value)} ariaLabel="Squad settings">
              {row}
            </Disclosure>
          );
        })()}
        {/* The extra actions, folded like "Gameweeks and chips" and directly under it. */}
        <Menu label="More" ariaLabel="More squad actions" items={[
          { key: "new", label: "NEW TEAM", tone: "green", onClick: newTeam,
            title: "Start a new team as a copy of your live team." },
          { key: "rename", label: "RENAME", tone: "blue", onClick: renameDraft,
            hidden: readOnly || !working || selectedId === "live" },
          { key: "copy", label: "COPY PAYLOAD", tone: "white", onClick: copyRangeTable, hidden: readOnly || !working,
            title: "Copies the week-by-week table for the selected range to the clipboard." },
          { key: "export", label: "EXPORT", tone: "white", onClick: exportRangeTable, hidden: readOnly || !working,
            title: "Downloads the same table as a text file." },
          { key: "delete", label: "DELETE TEAM", tone: "red", onClick: () => setConfirmDelete(true),
            hidden: !working || selectedId === "live" },
        ]} />
      </Panel>
      </div>

      <ConfirmDialog open={Boolean(deleteTarget)} title={`Delete ${deleteTarget ? deleteTarget.name : ""}?`}
        body="This removes the team for good. Your live team is not affected."
        onCancel={() => setDeleteTarget(null)}
        onConfirm={async () => { const target = deleteTarget; setDeleteTarget(null); if (target) await planAction("delete", target); }} />
      <ConfirmDialog open={confirmDelete} title={`Delete ${working ? working.name : "this team"}?`}
        body="This removes the team for good. Your live team is not affected."
        onCancel={() => setConfirmDelete(false)}
        onConfirm={async () => { setConfirmDelete(false); if (working && selectedId !== "live") { await planAction("delete", working); } }} />
      {managing && (
        /* DRAFTS, FULL SCREEN, WITH NAMES ON THEM.
         *
         * This was a panel wedged under the toolbar. On a phone the row was too narrow for a name, a
         * count, four buttons and an ACTIVE tag, so the name was the thing that got squeezed out: the
         * only readable controls were OPEN, RENAME and DELETE, sitting next to a draft you could not
         * identify. Deleting was therefore a guess. It is a modal now, one draft per card, name first and
         * in full, on both phone and desktop.
         *
         * ACTIVE is also explained rather than implied. It is the draft the rest of the app treats as
         * yours, and choosing it here selects it too, because having "active" and "the one I am looking
         * at" disagree is what made the idea impossible to follow. */
        <div role="dialog" aria-modal="true" aria-label="Teams"
          onClick={(event) => { if (event.target === event.currentTarget) setManaging(false); }}
          style={{ position: "fixed", inset: 0, zIndex: 70, background: "rgba(4,0,10,0.88)",
            display: "flex", flexDirection: "column",
            /* Both insets, not just the top. A phone with a home indicator eats the bottom of a full
               screen surface, so the last draft in the list would sit under it and its DELETE would be
               the hardest thing on the page to hit. */
            padding: "max(16px, env(safe-area-inset-top)) 12px max(16px, env(safe-area-inset-bottom))" }}>
          <div style={{ width: "100%", maxWidth: 720, margin: "0 auto", display: "flex",
            flexDirection: "column", gap: 12, minHeight: 0, flex: 1 }}>

            <div style={{ display: "flex", alignItems: "center", gap: 12 }}>
              <Label color={T.cyan}>Teams</Label>
              <button onClick={() => setManaging(false)} className="fb-press" aria-label="Close drafts"
                style={{ marginLeft: "auto", height: S.ctrl, padding: "0 14px", borderRadius: S.radiusSm,
                  background: T.card, border: `1px solid ${T.line}`, ...lang(13, 700) }}>
                CLOSE
              </button>
            </div>

            <span style={{ ...lang(12.5, 600) }}>
              The active draft is the one the rest of the app treats as your team. Choosing one here opens
              it as well, so what is active and what you are looking at are always the same draft.
            </span>

            <div style={{ overflowY: "auto", display: "flex", flexDirection: "column", gap: 8, minHeight: 0 }}>
              {(plans || []).length === 0 && <span style={lang(14, 600)}>None saved.</span>}
              {(plans || []).map((pl) => {
                const open = String(pl.id) === String(selectedId);
                return (
                  <div key={pl.id}
                    style={{ display: "flex", flexDirection: "column", gap: 8, padding: 14,
                      borderRadius: S.radius, background: T.row,
                      border: `1px solid ${pl.is_active ? T.tag : T.line}` }}>

                    <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
                      {/* The name wraps rather than being clipped: knowing which draft this is matters
                          more than the row staying one line. */}
                      <span style={{ ...lang(16, 700), lineHeight: 1.25, wordBreak: "break-word", flex: 1 }}>
                        {pl.name}
                      </span>
                      {pl.is_active && (
                        <span style={{ display: "flex", alignItems: "center", height: S.tag, padding: "0 12px",
                          borderRadius: S.radiusSm, background: T.tag, ...lang(12.5, 700, T.onTag) }}>
                          ACTIVE
                        </span>
                      )}
                      {open && !pl.is_active && (
                        <span style={{ ...code(12, T.cyan) }}>OPEN NOW</span>
                      )}
                      <span style={val(13, "#FFFFFF", 500)}>{(pl.base || []).length}/15</span>
                    </div>

                    {/* The full control height, not the small one. These are the buttons a thumb has to
                        hit on a phone, and one of them deletes a draft: 28px is fine for a dense toolbar
                        and too mean for a destructive action on a touchscreen. Still a design-system
                        token, so nothing here invents a size. */}
                    <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
                      {!pl.is_active && (
                        <button onClick={() => { planAction("activate", pl); setSelectedId(String(pl.id)); }}
                          className="fb-press"
                          style={{ height: S.ctrl, padding: "0 12px", borderRadius: S.radiusSm,
                            background: T.card, border: `1px solid ${T.line}`, ...lang(13, 700) }}>
                          MAKE ACTIVE
                        </button>
                      )}
                      {/* OPEN always works: it opens the team and closes this window, including for the team
                          already open (it used to be disabled there, which looked like a broken button). */}
                      <button onClick={() => { setSelectedId(String(pl.id)); setManaging(false); }}
                        className="fb-press"
                        style={{ height: S.ctrl, padding: "0 12px", borderRadius: S.radiusSm,
                          background: T.green, border: "none", ...lang(13, 700, "var(--on-green)") }}>
                        OPEN
                      </button>
                      <button onClick={async () => {
                          const name = window.prompt("Rename this draft", pl.name);
                          if (name === null) return;
                          const trimmed = name.trim();
                          if (!trimmed || trimmed === pl.name) return;
                          const r = await fetch("/api/plans", {
                            method: "POST", headers: { "Content-Type": "application/json" },
                            body: JSON.stringify({ action: "rename", id: pl.id, name: trimmed }),
                          }).then((x) => x.json()).catch(() => ({ ok: false, error: "The rename failed." }));
                          if (!r.ok) { setPlanError(r.error); return; }
                          setPlanError(null); loadPlans();
                        }} className="fb-press"
                        style={{ height: S.ctrl, padding: "0 12px", borderRadius: S.radiusSm, background: T.tag, border: "none", ...lang(13, 700, T.onTag) }}>
                        RENAME
                      </button>
                      {/* The name is in the confirmation, because the whole reason this was rebuilt is
                          that deleting used to be a guess. */}
                      <button onClick={() => setDeleteTarget(pl)} className="fb-press"
                        style={{ height: S.ctrl, padding: "0 12px", borderRadius: S.radiusSm,
                          background: T.danger, border: "none", ...lang(13, 700, T.onDanger) }}>
                        DELETE
                      </button>
                    </div>
                  </div>
                );
              })}
            </div>
          </div>
        </div>
      )}


      {/* An incomplete draft is a normal working state, not a fault, so it no longer gets a red panel. */}
      {!readOnly && state && state.players.length > 0 && state.players.length < PLAN_RULES.squadSize && (
        <Notice label="Draft is incomplete">
          {state.players.length} of {PLAN_RULES.squadSize} picked. Fill the empty slots from the list below, then save as a new draft.
        </Notice>
      )}

      {replacing && (
        <Notice tone="active" label="Swap in progress"
          action={<NoticeButton onClick={() => setReplacing(null)} label="Cancel the swap">CANCEL</NoticeButton>}>
          Swapping {replacing.web_name}. Pick an outlined player, an empty slot, or anyone from the list below.
        </Notice>
      )}

      {state?.seatedAutomatically && !readOnly && (
        <Notice label="Eleven chosen for you">
          This draft arrived without a starting eleven, so the best legal one for GW{gw} is shown. Save to keep it.
        </Notice>
      )}
      {/* Was an inline Notice labelled "Draft saved" whatever it said, and it pushed the pitch and every
          control below it down the instant it appeared. Now the same fixed toast the Builder uses. */}
      <Toast toast={planNotice ? { text: planNotice, bad: false } : null} onDismiss={() => setPlanNotice(null)} />
      {planError && <span style={{ ...lang(14, 600, T.pink), lineHeight: 1.5, textAlign: "center" }}>{planError}</span>}

      <div style={{ maxWidth: 1040, width: "100%", margin: "0 auto" }}>
          <BuilderPitch fill readOnly={readOnly} structures={STRUCTURES}
            bank={bankNow}
            spendOverride={state ? sellSpend : null}
            available={replacing ? spendable : bankNow}
            availableLabel={replacing ? "TO SPEND" : "BANK"}
            captainMultiplier={projection.captainMultiplier}
            underShape={null} benchExtras={benchExtras} benchFooter={benchFooter}
            benchOrder={shaped?.weeks?.[String(gw)]?.benchOrder || null}
            cornerPills={
              <>
                {pill(metricName(model.gateOpen), fmtPts(projection.netXpts), T.xp)}
                {/* A played week of My team: what it actually scored on the official site, chip included. */}
                {pastWeek && Number.isFinite(pastWeek.points) && pill(`GW${gw} SCORED${pastWeek.active_chip ? ` · ${String(pastWeek.active_chip).replace("freehit", "FREE HIT").replace("bboost", "BENCH BOOST").replace("3xc", "TRIPLE CAPTAIN").replace("wildcard", "WILDCARD").toUpperCase()}` : ""}`, String(pastWeek.points - (pastWeek.transfer_cost || 0)), T.green)}
                {/* The total across the selected range, beside this week's figure. The breakdown that
                    carried it was removed; the total comes back on its own. */}
                {rangeProjection?.ok && gwTo > gwFrom && Number.isFinite(Number(rangeProjection.total?.net_xpts))
                  && pill(`GW${gwFrom}-${gwTo} xPTS`, fmtPts(Number(rangeProjection.total.net_xpts)), T.xp)}
                {builtWithXr && pill("BUILT WITH", "xR", T.xr)}
                {!readOnly && projection.transferHit > 0 && pill("TRANSFER COST", `-${projection.transferHit.toFixed(0)}`, T.pink)}
                {/* The count is now settable. It used to be simulated from GW1 assuming no transfers had
                    ever been made, which read three at GW3 when the real answer was two, and every hit
                    calculation downstream inherited that. Clicking it stores the number the manager
                    actually has, against the gameweek being viewed. */}
                {!readOnly && (
                  <button type="button" className="fb-press"
                    onClick={() => {
                      const current = week ? week.free : PLAN_RULES.freePerGw;
                      const answer = typeof window !== "undefined"
                        ? window.prompt(`Free transfers available at GW${gw}?`, String(current))
                        : null;
                      if (answer === null) return;
                      /* An empty box is a cancel, not a zero. Number("") is 0, which passes every check
                         below, so clearing the prompt and pressing OK used to record "no free transfers"
                         without a word about it. */
                      if (!String(answer).trim()) return;
                      const next = Number(answer);
                      if (!Number.isFinite(next) || next < 0 || next > PLAN_RULES.maxBanked) return;
                      writePlan({ ...shaped, free_transfers: next, free_transfers_gw: Number(gw) });
                    }}
                    style={{ background: "none", border: "none", padding: 0, cursor: "pointer" }}
                    aria-label="Set the number of free transfers available">
                    {pill("FREE", `${week ? week.free : PLAN_RULES.freePerGw} · ${transfers.length} MADE`, "#FFFFFF")}
                  </button>
                )}
                {!readOnly && !empty && (
                  <button type="button" onClick={orderFix} className="fb-press zeus-order-fix"
                    aria-label="Order the line-up by projected points"
                    title="Orders each row of the current eleven best first. The bench, the formation and the projection are untouched."
                    style={{ background: T.pill, border: `1px solid ${T.line}`, ...lang(12, 700) }}>
                    ORDER FIX
                  </button>
                )}
                {!isMobile && weekAndTeam}
              </>
            }
            /* Changing the formation used to set a label on the plan while the week kept its own list of
               eleven, so the pitch did not move. It now reseats this week: the best available players are
               picked for the new shape using the same xPTS as everything else. */
            onStructure={readOnly ? null : (key) => {
              const [def, mid, fwd] = String(key).split("-").map(Number);
              if (![def, mid, fwd].every(Number.isFinite)) return;
              const pick = (position, count) => (state?.players || [])
                .filter((player) => player.position === position)
                .sort((a, b) => Number(model.scoreForGw(b, gw) ?? 0) - Number(model.scoreForGw(a, gw) ?? 0))
                .slice(0, count);
              const starters = [...pick("GKP", 1), ...pick("DEF", def), ...pick("MID", mid), ...pick("FWD", fwd)];
              if (starters.length !== 11) {
                setPlanError(`This squad cannot field ${key}: not enough players in one of the positions.`);
                return;
              }
              const startingIds = starters.map((player) => player.fpl_id);
              const benchOrder = (state?.players || [])
                .filter((player) => !startingIds.includes(player.fpl_id))
                .map((player) => player.fpl_id);
              setPlanError(null);
              patchWeek({ startingIds, benchOrder, structure: key });
            }}
            squad={empty
              ? emptySquad((shaped && shaped.structure) || "3-5-2")
              : { structure: state.structure, players: state.players, captain: state.captain, vice: state.vice }}
            scoreOf={xpOf} metricName={metricName(model.gateOpen)} showMetric={!empty}
            oppOf={oppOf} scale={scale}
            activeSlot={replacing ? replacing.position : null}
            onSlotClick={() => {}}
            onOpenPlayer={(p) => {
              if (readOnly) return;
              if (!replacing) return setMenuFor(p);
              if (p.fpl_id === replacing.fpl_id) return setReplacing(null);
              if (p.starting && replacing.starting) return;
              swapPair(replacing, p); setReplacing(null);
            }}
            selectedId={replacing ? replacing.fpl_id : (menuFor ? menuFor.fpl_id : null)}
            swapTargets={replacing ? partnersFor(replacing).map((x) => x.fpl_id) : []}
            />
          {readOnly && (
            <span style={{ ...lang(13.5, 600), display: "block", textAlign: "center", marginTop: 10 }}>
              Read-only. Syncs from the official API at the first deadline.
              {/* Saying only "read-only" left no way to work out why tapping a player did nothing and no
                  hint about where transfers can be planned. The live team mirrors the official site on
                  purpose; a saved plan is the editable copy. */}
              {" "}To plan transfers, pick a saved plan from the team dropdown above.
            </span>
          )}
      </div>

      {/* No score strip under the pitch: the xPTS pills on the pitch already carry the totals. */}

      {/* Player actions, mirroring the Builder's menu */}
      {menuFor && !readOnly && (
        <div onClick={() => setMenuFor(null)}
          style={{ position: "fixed", inset: 0, background: "rgba(6,0,10,0.62)", display: "flex",
            alignItems: "center", justifyContent: "center", padding: 16, zIndex: 50 }}>
          <div onClick={(e) => e.stopPropagation()} className="zeus-player-modal"
            style={{ background: T.row, border: `1px solid ${T.line}`, borderRadius: S.radius, padding: 20,
              width: 420, maxWidth: "100%", maxHeight: "88vh", overflowY: "auto", display: "flex", flexDirection: "column", gap: S.gapSm }}>
            <div style={{ display: "flex", alignItems: "baseline", justifyContent: "space-between", gap: 12 }}>
              <span style={lang(19, 700)}>{menuFor.web_name}</span>
              <button onClick={() => setMenuFor(null)} className="fb-press"
                style={{ height: 32, padding: "0 12px", borderRadius: S.radiusSm, background: T.plate, ...lang(13.5, 700) }}>
                CLOSE
              </button>
            </div>

            <ForecastBreakdown player={menuFor} model={model} gw={gw} />
            <button onClick={() => { patchWeek({ captain: menuFor.fpl_id, vice: state.vice === menuFor.fpl_id ? null : state.vice }); setMenuFor(null); }}
              className="fb-press" disabled={state.captain === menuFor.fpl_id}
              style={{ height: S.btn, borderRadius: S.radiusSm, background: state.captain === menuFor.fpl_id ? T.plate : T.tag,
                ...lang(14.5, 700, state.captain === menuFor.fpl_id ? "#FFFFFF" : T.onTag) }}>
              {state.captain === menuFor.fpl_id ? "IS CAPTAIN" : "MAKE CAPTAIN"}
            </button>

            <button onClick={() => { patchWeek({ vice: menuFor.fpl_id, captain: state.captain === menuFor.fpl_id ? null : state.captain }); setMenuFor(null); }}
              className="fb-press" disabled={state.vice === menuFor.fpl_id}
              style={{ height: S.btn, borderRadius: S.radiusSm, background: T.card, border: `1px solid ${T.line}`,
                ...lang(14.5, 700) }}>
              {state.vice === menuFor.fpl_id ? "IS VICE" : "MAKE VICE"}
            </button>

            {/* SWAP was doing two unrelated jobs: moving a player between the XI and the bench, and
                putting him up for transfer. Reading only "SWAP", there was no way to tell the modal
                offered transfers at all, so the feature looked missing. They are now separate buttons
                with separate names; both still set the outgoing player, which is what the picker
                below needs. */}
            <button onClick={() => { setReplacing(menuFor); setMenuFor(null); }} className="fb-press"
              style={{ height: S.btn, borderRadius: S.radiusSm, background: T.green,
                ...lang(14.5, 700, "var(--on-green)") }}>
              TRANSFER OUT
            </button>
            <button onClick={() => { setReplacing(menuFor); setMenuFor(null); }} className="fb-press"
              style={{ height: S.btn, borderRadius: S.radiusSm, background: T.card,
                border: `1px solid ${T.line}`,
                ...lang(14.5, 700, "#FFFFFF") }}>
              SWAP WITH ANOTHER PLAYER
            </button>
            {/* The same two locks the Builder has, stored on the plan's base so both pages see them. A plain
                lock keeps him in the fifteen; an XI lock starts him every week when you press OPTIMISE. */}
            {(() => {
              const row = (working.base || []).find((b) => Number(b.fpl_id) === Number(menuFor.fpl_id)) || {};
              const setFlag = (patch) => { const base = (working.base || []).map((b) => (Number(b.fpl_id) === Number(menuFor.fpl_id) ? { ...b, ...patch } : b)); writePlan({ ...working, base }); setMenuFor(null); };
              return (
                <>
                  <button onClick={() => setFlag({ locked: !row.locked })} className="fb-press" title="Keep him in the fifteen in every build"
                    style={{ height: S.btn, borderRadius: S.radiusSm, background: row.locked ? "#FFFFFF" : T.plate, border: `1px solid ${T.line}`, ...lang(14.5, 700, row.locked ? "#000000" : "#FFFFFF") }}>
                    {row.locked ? "UNLOCK" : "LOCK INTO SQUAD"}
                  </button>
                  <button onClick={() => setFlag({ mustStart: !row.mustStart, locked: row.mustStart ? row.locked : true })} className="fb-press" title="Starts every week when you press OPTIMISE; also keeps him in the fifteen"
                    style={{ height: S.btn, borderRadius: S.radiusSm, background: row.mustStart ? "#FFFFFF" : T.tag, border: "none", ...lang(14.5, 700, "#000000") }}>
                    {row.mustStart ? "UNLOCK FROM XI" : "LOCK INTO XI"}
                  </button>
                </>
              );
            })()}
            {/* EXCLUDE: out of the squad and kept out of every build of this plan. */}
            <button onClick={() => { removeFromSquad(menuFor, { ignores: [...new Set([...(working.ignores || []), Number(menuFor.fpl_id)])] }); setMenuFor(null); }}
              className="fb-press" title="Take him out and keep him out of every build of this plan"
              style={{ height: S.btn, borderRadius: S.radiusSm, background: T.card, border: `1px solid ${T.pink}`, ...lang(14.5, 700, "#FFFFFF") }}>
              EXCLUDE
            </button>
            <button onClick={() => { removeFromSquad(menuFor); setMenuFor(null); }} className="fb-press"
              title="Take him out and leave the slot empty"
              style={{ height: S.btn, borderRadius: S.radiusSm, background: T.pink, border: "none", ...lang(14, 700, "#000000") }}>
              REMOVE
            </button>
            <a href={`/player/${menuFor.fpl_id}`}
              style={{ display: "flex", alignItems: "center", justifyContent: "center", height: S.ctrl,
                padding: "0 16px", borderRadius: S.radiusSm, background: T.plate, textDecoration: "none",
                ...lang(13.5, 700) }}>
              PLAYER PAGE
            </a>
          </div>
        </div>
      )}

      {/* Transfers planned for this gameweek */}
      {!readOnly && transfers.length > 0 && (
        <section style={{ background: T.card, border: `1px solid ${T.line}`, borderRadius: S.radius,
          padding: 16, display: "flex", flexDirection: "column", gap: 8, maxWidth: 1040, width: "100%", margin: "0 auto" }}>
          <Label color={T.green}>Transfers in GW{gw}</Label>
          {transfers.map((t, i) => {
            const byId = new Map(core.players.map((p) => [p.fpl_id, p]));
            const out = byId.get(t.out), inn = byId.get(t.in);
            const paid = !week?.unlimited && i >= (week ? week.free : 0);
            return (
              <div key={i} style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
                <span style={lang(14, 600)}>{out ? out.web_name : t.out} out</span>
                <span style={val(13, "#FFFFFF", 500)}>to</span>
                <span style={lang(14, 700)}>{inn ? inn.web_name : t.in} in at {Number(t.price).toFixed(1)}</span>
                {paid && <span style={{ display: "inline-flex", alignItems: "center", height: 22, padding: "0 8px",
                  borderRadius: S.radiusSm, background: T.pinkSoft, ...val(13, T.pink, 500) }}>-{PLAN_RULES.hitCost}</span>}
                <button onClick={() => { const list = [...transfers]; list.splice(i, 1); patchWeek({ transfers: list }); }}
                  className="fb-press" style={{ height: 28, padding: "0 11px", borderRadius: S.radiusSm, background: T.plate, ...lang(13, 700) }}>
                  UNDO
                </button>
              </div>
            );
          })}
        </section>
      )}

      {/* The same player list the Builder uses, at the bottom */}
      {!readOnly && working && (
        <div style={{ maxWidth: 1040, width: "100%", margin: "0 auto" }}>
          {replacing
            ? <span style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap", marginBottom: 10 }}>
                <span style={{ ...lang(14, 600) }}>
                  Replacing {replacing.web_name}. He sells for {(saleValue(replacing.purchasePrice ?? replacing.price, replacing.price) ?? Number(replacing.price)).toFixed(1)},
                  so you can spend {spendable.toFixed(1)}.
                </span>
                {/* The only way out of a swap was a notice at the top of the page, nowhere near the list
                    being read, so a mis-tap felt permanent. Cancel sits beside the sentence that says a
                    swap is running, and Escape does the same thing. */}
                <button type="button" onClick={() => setReplacing(null)} className="fb-press"
                  style={{ height: S.ctrl, padding: "0 14px", borderRadius: S.radiusSm, background: T.card,
                    border: `1px solid ${T.line}`, ...lang(13, 700, "#FFFFFF") }}>
                  CANCEL
                </button>
              </span>
            : <span style={{ ...lang(14, 600), display: "block", marginBottom: 10 }}>
                {state && state.players.length < PLAN_RULES.squadSize
                  ? "Add a player to fill an empty slot, or click one on the pitch to replace him."
                  : "Click a player on the pitch to replace him."}
              </span>}
          <Candidates pos={replacing ? replacing.position : "ALL"} pool={core.players}
            squad={{ structure: (state && state.structure) || "3-5-2",
              players: state ? (replacing ? state.players.filter((p) => p.fpl_id !== replacing.fpl_id) : state.players) : [],
              captain: state && state.captain, vice: state && state.vice }}
            scoreOf={xpOf} bandOf={model.bandOf} gateOpen={model.gateOpen}
            onAdd={completeTransfer} max={Math.max(6, projection.grossXpts / 8)}
            oppOf={oppOf} scale={scale} xpOf={xpOf} run5Of={run5Of}
            gwFrom={candFrom} gwTo={candTo} firstGw={firstGw} maxGw={lastGw}
            setRange={(from, to) => { setCandFrom(from); setCandTo(to); }}
            xpRange={xpOverCandRange} showGameweekRange
            extraFunds={replacing ? (saleValue(replacing.purchasePrice ?? replacing.price, replacing.price) ?? Number(replacing.price)) : 0}
                    clubs={core ? Object.values(core.teamById).sort((a,b)=>(a.name||"").localeCompare(b.name||"")) : []} />
        </div>
      )}
    </div>
  );
}
