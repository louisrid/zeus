"use client";
import React from "react";
import ForecastBreakdown from "../../components/ForecastBreakdown";
import { chipUsage, liveTeamForWeek } from "../../lib/plan.mjs";
import { sanitizePlanWeeks } from "../../lib/plan-sanitize.mjs";
import { DEFAULT_MINIMUM_BENCH_SPEND } from "../../lib/minimum-bench-spend.mjs";
import { Wand2, Save, X, Check } from "lucide-react";
import { T, S, Kit, POS_LABEL, Skeleton, ErrorCard, lang, val, code, Toast, Stepper, ConfirmDialog } from "../../lib/ui";
import { loadCore, nextFixtures, sb } from "../../lib/data";
import { loadModel } from "../../lib/projections";
import { metricName } from "../../lib/solver/score.mjs";
import { RULES, STRUCTURES, emptySquad, bank, addPlayer, removePlayer, applyStructure, autoComplete, squadCountPos, clubCount } from "../../lib/solver/squad";
import { evaluateSquad } from "../../lib/solver/evaluate";
import BuilderPitch from "../../components/BuilderPitch";
import ShortlistPanel from "../../components/ShortlistPanel";
import Candidates from "../../components/Candidates";
import { usePersistentState } from "../../lib/use-persistent-state.jsx";
import GameweekStepper from "../../components/GameweekStepper";
import { gwOptionLabel, gwOptionStyle, gwSelectClass } from "../../lib/gameweek-range.mjs";
import { xrOf as xrValue, XR_ENABLED } from "../../lib/xr.mjs";
import GameweekRange from "../../components/GameweekRange";
import Fan from "../../components/Fan";
import Opp from "../../components/Opp";
import { FixtureRun } from "../../components/FixtureXP";
import { buildOpponentScale } from "../../lib/opponent";
import { buildPayload, payloadBrief, alternativesBlock, maybesBlock } from "../../lib/payload.mjs";
import { bestXI } from "../../lib/solver/autobuild.mjs";
import { optimiseOwnedSquadRange } from "../../lib/squad-range.mjs";
import FITTED from "../../config/fitted-params.json";
import SCHEDULE from "../../config/schedule.js";
import { scoreSquad } from "../../lib/scoring";
import { templateSquad } from "../../lib/data";
import ChipControls from "../../components/ChipControls";
import { Panel, PanelRow, Field, Button, Select, TextInput, Menu, Disclosure } from "../../components/Panel";
import { useIsMobile } from "../../lib/use-viewport.mjs";
import Notice, { NoticeButton } from "../../components/Notice";
import { projectSquadRange, SQUAD_CHIPS } from "../../lib/squad-projection.mjs";
import { EXTERNAL_XPTS_GW_TO } from "../../lib/external_xpts.mjs";
import { fmtPts } from "../../lib/format.mjs";
import SEASON_ACTUALS from "../../config/season-actuals-2026-27.mjs";
const SEASON_ACTUALS_BY_ID = new Map((SEASON_ACTUALS.rows || []).map((row) => [Number(row.fpl_id), row]));

const POS_ORDER = ["GKP", "DEF", "MID", "FWD"];



/* Ranked candidates for one position, inside the remaining budget envelope. */
/* One list for the whole pool. You search and filter by position rather than picking a slot first,
   because choosing a slot before you know who is available is the wrong order. */






/* Keep only the weekly transfers the base still supports. */
function reconcileTransfers(weeks, players) {
  const ids = new Set((players || []).map((pl) => Number(pl.fpl_id)));
  const out = {};
  for (const [gw, week] of Object.entries(weeks || {})) {
    if (!week || !Array.isArray(week.transfers)) { out[gw] = week; continue; }
    const transfers = week.transfers.filter((t) => t && ids.has(Number(t.out)) && !ids.has(Number(t.in)));
    out[gw] = { ...week, transfers: transfers.length ? transfers : null };
  }
  return out;
}

export default function BuilderClient() {
  const [core, setCore] = React.useState(null);
  const [draftsError, setDraftsError] = React.useState(null);
  const [eoByPlayerId, setEoByPlayerId] = React.useState(new Map());
  const [model, setModel] = React.useState(null);
  const [err, setErr] = React.useState(false);
  const [squad, setSquadRaw] = React.useState(() => emptySquad("3-5-2"));
  /* NOTHING MOVES UNINVITED. A write is stored as given: an empty starting slot stays empty ("Pick DEF")
     with the bench as it was, until the next signing fills it or OPTIMISE is pressed. (Every write used to
     be "settled", promoting a benched player into any empty starting slot, which reshuffled the pitch
     and changed the formation the moment a starter was removed.) */
  const setSquad = React.useCallback((next) => setSquadRaw((s) => (typeof next === "function" ? next(s) : next)), []);

  // BEST XI controls. Locks are players Louis has pinned into the eleven; horizon is how many
  // gameweeks the build maximises over.
  const [locks, setLocks] = React.useState([]);
  /* XI locks: players who must start every week. Separate from a plain lock, which only keeps a player
     in the fifteen. */
  const [startLocks, setStartLocks] = React.useState([]);
  // Ignored players are excluded from every auto-build for this draft, so the next best option comes
  // through instead. Cleared when a draft is loaded, like locks.
  const [ignores, setIgnores] = React.useState([]);
  // Formation lock: when on, the auto-build may not change the shape.
  /* The Builder's own settings, remembered. Whether the shape is locked and how the bench budget is set
     are working preferences, not facts about a squad, and resetting them on every visit meant setting the
     same two controls again before every build. */
  const [formationLocked, setFormationLocked] = usePersistentState("builder.formationLocked", false);
  // Undo: one step back to the squad exactly as it was before the last action.
  const [undoState, setUndoState] = React.useState(null);
    // The player being replaced. His replacement is an outlined squad member or anyone from the list.
  const [replacing, setReplacing] = React.useState(null);
  // The maybe pile: players under consideration but not bought. Feeds the payload so the AI knows
  // what is already on the shortlist.
  const [maybeIds, setMaybeIds] = React.useState([]);
  /* One gameweek control on this page: the yellow slider in the player list below. It sets how many
     gameweeks xPTS adds up over, in the list and in Best XI, so the two can never disagree. */
  /* The gameweek range the numbers cover. Both ends move, so GW2 to GW4 is reachable. */
  /* THE RANGE AND THE CHIP WEEK ARE REMEMBERED.
   *
   * These were plain state, and an effect below reset them to the default five-week window the moment the
   * model loaded, which is every load. So a range set to GW6-12 came back as GW5-9 every time the page
   * was opened, and the chip week went with it. Restoration waits for the model, because clamping a
   * remembered range against bounds that are not known yet writes the placeholder back, which is how
   * this same fix failed the first time on the Squad page. */
  const [gwRange, setGwRange, rangeRestored] = usePersistentState("builder.range", null, {
    ready: Boolean(model),
    revive: (stored) => (Array.isArray(stored) && stored.length === 2 ? stored : undefined),
  });
  const gwFrom = gwRange ? gwRange[0] : 1;
  const gwTo = gwRange ? gwRange[1] : 1;
  const setGwFrom = React.useCallback((value) => setGwRange((current) => {
    const to = current ? current[1] : Number(value);
    return [Number(value), Math.max(Number(value), to)];
  }), [setGwRange]);
  const setGwTo = React.useCallback((value) => setGwRange((current) => {
    const from = current ? current[0] : Number(value);
    return [from, Math.max(Number(value), from)];
  }), [setGwRange]);
  const [chipGw, setChipGw] = usePersistentState("builder.chipGw", null, { ready: Boolean(model) });
  const [minimumBenchSpendEnabled, setMinimumBenchSpendEnabled] = usePersistentState("builder.benchSpendOn", true);
  const [benchBudget, setBenchBudget] = usePersistentState("builder.benchBudget", DEFAULT_MINIMUM_BENCH_SPEND);
  /* THE MOST THE TWO GOALKEEPERS MAY COST TOGETHER.
   *
   * The bench minimum says how little may go on reserves; nothing said how much may go on the keepers, so
   * a manager wanting two cheap ones to fund the outfield had to ban dear keepers one name at a time.
   * Empty means no cap. Held as text while typing, like MIN £, so clearing it does not snap to zero. */
  const [goalkeeperBudget, setGoalkeeperBudget] = usePersistentState("builder.goalkeeperBudget", "");
  /* xR ON OR OFF.
   *
   * Off, the Builder optimises projected points, as it always has. On, it asks the solver for the squad
   * that moves rank most within a fixed window of the best points total: xPTS is the floor, not the thing
   * being changed. It is a switch and nothing else; the window is a constant in the solver by design.
   * Per tab like the draft, since a draft built with it on is a different kind of draft. */
  const [xrStored, setXrOn] = usePersistentState("builder.xr", false);
  /* With the feature switched off, xR is off regardless of what was remembered. */
  const xrOn = XR_ENABLED && Boolean(xrStored);
  const goalkeeperBudgetValue = String(goalkeeperBudget ?? "").trim() !== "" && Number.isFinite(Number(goalkeeperBudget))
    && Number(goalkeeperBudget) > 0 ? Number(goalkeeperBudget) : null;
  const rangeInitialisedForGw = React.useRef(null);
  const setRange = React.useCallback((a, b) => { setGwFrom(a); setGwTo(b); }, []);
  const [activeSlot, setActiveSlot] = React.useState(null);
  const [toast, setToast] = React.useState(null);
  /* The settings row (phone only) and the limits block each sit behind one toggle. */
  const [settingsOpen, setSettingsOpen] = React.useState(false);
  const [limitsOpen, setLimitsOpen] = React.useState(false);
  const isMobile = useIsMobile();
  const [controlsOpen, setControlsOpen] = usePersistentState("builder.controlsOpen", false);
  const [managingTeams, setManagingTeams] = React.useState(false);
  const [deleteTeam, setDeleteTeam] = React.useState(null);
  /* THE MONEY YOU ACTUALLY HAVE. The Builder priced every plan against a flat 100.0, which is what a
     squad costs on the day it is bought and never again. Your real cap is the bank the official site
     reports plus what your fifteen are worth today, so a team whose players have risen had 0.8 more to
     spend than the Builder allowed. Owned players are counted at today's price here; the exact selling
     price (half the rise) is applied on the Transfers page. */
  const [entryMoney, setEntryMoney] = React.useState(null);
  const [livePlanRow, setLivePlanRow] = React.useState(null);
  /* True while the pitch holds a copy of the official team picked from the dropdown. It is a draft: saving
     it makes a new plan and never changes the official team, exactly as Squad's PLAN FROM MY TEAM does. */
  const [fromLive, setFromLive] = React.useState(false);
  React.useEffect(() => {
    fetch("/api/entry-money").then((r) => r.json()).then((body) => { if (body && body.ok) setEntryMoney(body); }).catch(() => {});
  }, []);
  const [drafts, setDrafts] = React.useState([]);
  const [menuFor, setMenuFor] = React.useState(null);
  const [saving, setSaving] = React.useState(false);
  const [draftName, setDraftName] = React.useState("");
  const [planWeeks, setPlanWeeks] = React.useState({});
  /* Transfers the Squad page planned that have been applied to the fifteen shown here (see openPlan), so
     SAVE can put the plan back exactly as the Squad page keeps it: original base plus those transfers. */
  const [appliedTransfers, setAppliedTransfers] = React.useState([]);
  /* Set by "+ New plan from My team": once the fifteen is on the pitch, save it as a new plan. */
  const [saveFromLivePending, setSaveFromLivePending] = React.useState(false);
  /* The field holds text while it is being typed, so everything downstream takes a number. A half-typed
     "1" is worth one million until the box is left, which is the same thing the old code did on every
     keystroke, except now it does not overwrite what you are typing. */
  const benchBudgetValue = Number.isFinite(Number(benchBudget)) ? Number(benchBudget) : 0;
  const appliedMinimumBenchSpend = minimumBenchSpendEnabled ? benchBudgetValue : 0;

  /* ONE TIMER, CANCELLED ON EVERY NEW MESSAGE.
   *
   * Each message started its own 2.6-second timer and none was ever cancelled. "Optimising…" set one;
   * the result arrived two seconds later and replaced the text; then the first timer fired and cleared
   * the result half a second in. You saw the answer flash, or nothing. A message that ends in an
   * ellipsis is work in progress and stays until it is replaced; a finished message stays five seconds. */
  const toastTimer = React.useRef(null);
  /* CANCEL. A solver run can take a while; the controller for the run in flight lives here so the toast
     can offer a Cancel button, which aborts the request. An aborted run changes nothing on the pitch. */
  const solverAbort = React.useRef(null);
  const cancelSolve = React.useCallback(() => {
    if (solverAbort.current) { solverAbort.current.abort(); solverAbort.current = null; }
  }, []);
  const say = React.useCallback((text, bad = false) => {
    if (toastTimer.current) { clearTimeout(toastTimer.current); toastTimer.current = null; }
    const working = /…$|\.\.\.$/.test(String(text));
    setToast({ text, bad, onCancel: working ? cancelSolve : null });
    if (!working) toastTimer.current = setTimeout(() => setToast(null), 3200);
  }, [cancelSolve]);

  const load = React.useCallback(() => {
    setErr(false);
    loadCore()
      .then(async (c) => { setCore(c); setModel(await loadModel(c)); })
      .catch(() => setErr(true));
  }, []);
  React.useEffect(() => { load(); }, [load]);

  /* The live gameweek: the next deadline, the one you can still change. Marked blue in every picker. */
  const liveGw = core && Number.isFinite(Number(core.currentGw)) ? Number(core.currentGw) : null;
  const firstGw = model && Number.isFinite(Number(model.gw)) ? Number(model.gw) : 1;
  const lastGw = React.useMemo(() => {
    const fixtureGws = core ? (core.fixtures || []).map((f) => Number(f.gw)).filter(Number.isFinite) : [];
    const seasonLast = fixtureGws.length ? Math.max(...fixtureGws) : firstGw;
    /* The extra `firstGw + 7` term capped this page at eight gameweeks whatever the data held. That was
       the whole horizon when it was written; with the season served it silently hid thirty weeks the
       solver could have optimised over. The ceiling is now the served horizon and the fixture list,
       nothing else. */
    return Math.max(firstGw, Math.min(EXTERNAL_XPTS_GW_TO, seasonLast));
  }, [core, firstGw]);
  /* The default window only when there is nothing remembered, and a remembered range clamped to what the
     fixtures actually cover, so a stored range cannot outlive the data behind it. */
  React.useEffect(() => {
    if (!model || rangeInitialisedForGw.current === firstGw) return;
    rangeInitialisedForGw.current = firstGw;
    setGwRange((current) => {
      /* A remembered range may reach back to GW1 (going back to a played week); it is only kept for three
         hours. With nothing remembered the range is the live gameweek alone. */
      if (Array.isArray(current) && current.length === 2) {
        const from = Math.min(Math.max(current[0], 1), lastGw);
        const to = Math.min(Math.max(current[1], from), lastGw);
        return [from, to];
      }
      return [firstGw, firstGw];
    });
    setChipGw((current) => (Number.isFinite(Number(current)) && current !== null ? current : firstGw));
  }, [model, firstGw, lastGw, setGwRange, setChipGw]);
  React.useEffect(() => {
    setChipGw((current) => current < gwFrom || current > gwTo ? gwFrom : current);
  }, [gwFrom, gwTo]);

  const loadDrafts = React.useCallback(() => {
    fetch("/api/drafts")
      .then((r) => r.json())
      .then((j) => { if (j.ok) { setDrafts(j.drafts); setDraftsError(null); } else setDraftsError(j.error || "Draft saving is unavailable."); })
      .catch(() => setDraftsError("Draft saving is unavailable."));
  }, []);
  React.useEffect(() => { loadDrafts(); }, [loadDrafts]);


  // Top-rank effective ownership, newest snapshot. Absent before any gameweek has been played, and
  // the panel then shows nothing rather than a zero.
  React.useEffect(() => {
    if (!core) return;
    sb().from("eo_snapshots").select("player_id, eo, gw").eq("scope", "top10k_proxy")
      .order("gw", { ascending: false }).limit(1000)
      .then(({ data }) => {
        if (!data || !data.length) return;
        const newest = data[0].gw;
        const fplById = new Map(core.players.map((p) => [p.id, p.fpl_id]));
        const m = new Map();
        for (const r of data) {
          if (r.gw !== newest) continue;
          const fpl = fplById.get(r.player_id);
          if (fpl) m.set(fpl, Number(r.eo));
        }
        setEoByPlayerId(m);
      })
      .catch(() => {});
  }, [core]);

  React.useEffect(() => {
    const onKey = (e) => { if (e.key === "Escape") { setActiveSlot(null); setMenuFor(null); } };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  /* OWNED PLAYERS COST THEIR SELLING PRICE. The official site charges you purchase plus half the rise
     for a player you already own, not today's price. Pricing the owned fifteen at today's price made
     every kept player 0.1 or 0.2 dearer than he really is, which across fifteen is the "1m less" the
     Builder kept insisting on. The pool carries selling prices for owned players so every figure here,
     and the solver (which gets the same overrides), matches the real site. */
  /* WHEN THE OFFICIAL API IS DOWN (it refuses Vercel's servers from time to time), the same figures are
     derived from the live team's purchase prices: selling price is purchase plus half the rise, rounded
     down to 0.1, and the bank is 100.0 less what was paid. The official figures win whenever they load. */
  const money = React.useMemo(() => {
    if (entryMoney && entryMoney.ok && entryMoney.players && Number.isFinite(Number(entryMoney.bank))) return entryMoney;
    if (!livePlanRow || !Array.isArray(livePlanRow.base) || !livePlanRow.base.length || !core) return null;
    const r1 = (n) => Math.round(n * 10) / 10;
    const nowById = new Map(core.players.map((p) => [Number(p.fpl_id), Number(p.price)]));
    const players = {};
    let paid = 0;
    for (const b of livePlanRow.base) {
      const id = Number(b.fpl_id);
      const purchase = Number(b.purchasePrice ?? b.price);
      const now = nowById.get(id) ?? Number(b.price);
      if (!Number.isFinite(purchase) || !Number.isFinite(now)) continue;
      const stored = Number(b.selling);
      const selling = Number.isFinite(stored) && stored > 0 ? stored
        : now > purchase ? r1(purchase + Math.floor(((now - purchase) * 10) / 2) / 10) : now;
      players[id] = { purchase, now, selling, source: "derived from purchase prices" };
      paid += purchase;
    }
    const storedBank = Number.isFinite(Number(livePlanRow.bank)) ? Number(livePlanRow.bank) : Number(livePlanRow.base[0]?.bank);
    return { ok: true, derived: true, bank: Number.isFinite(storedBank) ? storedBank : Math.max(0, r1(RULES.budget - paid)), players };
  }, [entryMoney, livePlanRow, core]);
  /* BOUGHT AT. What you actually paid for a player, set by hand from his menu. The official API does not
     publish wildcard or other pending transfers until the deadline, so a player bought days ago before a
     price rise looked as if he cost today's price. Set what you paid and he costs his real selling price
     (paid plus half the rise, rounded down), exactly as on the FPL site. Saved with the plan and the
     draft; once the deadline passes the official figure arrives and agrees with it. */
  const [boughtAt, setBoughtAt] = React.useState({});
  const sellingById = React.useMemo(() => {
    const out = new Map();
    /* WHEN THE PLAN SAYS WHO YOU OWN, THE OFFICIAL LIST DOES NOT. During a wildcard the official API
       still shows last week's fifteen, so a player you have already sold (Rogers, owned at the GW5
       deadline) kept his old selling price of 7.6 when buying him back costs today's 7.8. Once a plan
       carries BOUGHT AT prices for a full squad, that is the squad you own; official selling prices only
       apply to players in it, and everyone else costs today's price. */
    const ownedByPlan = Object.keys(boughtAt).length >= 11 ? new Set(Object.keys(boughtAt).map(Number)) : null;
    if (money && money.players) {
      for (const [id, row] of Object.entries(money.players)) {
        if (ownedByPlan && !ownedByPlan.has(Number(id))) continue;
        const selling = Number(row && row.selling);
        if (Number.isFinite(selling) && selling > 0) out.set(Number(id), Math.round(selling * 10) / 10);
      }
    }
    if (core) {
      const nowById = new Map(core.players.map((p) => [Number(p.fpl_id), Number(p.price)]));
      for (const [id, paidRaw] of Object.entries(boughtAt)) {
        const paid = Number(paidRaw); const now = nowById.get(Number(id));
        if (!Number.isFinite(paid) || paid <= 0 || !Number.isFinite(now)) continue;
        const selling = now > paid ? Math.round((paid + Math.floor(((now - paid) * 10 + 1e-9) / 2) / 10) * 10) / 10 : now;
        out.set(Number(id), selling);
      }
    }
    return out;
  }, [money, boughtAt, core]);
  const pool = React.useMemo(() => {
    if (!core || !model) return [];
    return core.players.map((p) => {
      const env = model.envByTeam.get(p.team_id);
      const selling = sellingById.get(Number(p.fpl_id));
      return { ...p, ...(selling !== undefined ? { price: selling, nowPrice: Number(p.price) } : {}),
        nextLabel: env ? `GW${env.gw}${env.home ? "" : " (A)"}` : null };
    });
  }, [core, model, sellingById]);

  /* The cap: official bank plus today's value of the players you own. Falls back to 100.0 until the
     official figure arrives or when there is no live team. */
  /* Players already on the pitch when the official money arrives get their selling price too. */
  React.useEffect(() => {
    if (!core) return;
    const nowById = new Map(core.players.map((p) => [Number(p.fpl_id), Number(p.price)]));
    setSquad((current) => {
      let changed = false;
      const players = (current.players || []).map((player) => {
        /* Owned players cost their selling price; everyone else (including a player who lost his
           owned status because the plan says he was sold) goes back to today's price. */
        const target = sellingById.get(Number(player.fpl_id)) ?? nowById.get(Number(player.fpl_id));
        if (target === undefined || Number(player.price) === target) return player;
        changed = true;
        return { ...player, price: target, nowPrice: nowById.get(Number(player.fpl_id)) ?? player.nowPrice };
      });
      return changed ? { ...current, players } : current;
    });
  }, [sellingById, core]);
  /* YOUR OWN CAP. Set a total team budget by hand (a planned bank boost, a wildcard with a different
     number in mind) and every figure uses it; clear it to go back to the real money. It is saved with
     the plan and comes back when the plan opens. */
  const [budgetOverride, setBudgetOverride] = React.useState(null);
  const autoBudgetCap = React.useMemo(() => {
    if (!money || !Number.isFinite(Number(money.bank)) || !money.players) return RULES.budget;
    /* Bank plus the selling value of the fifteen you own: exactly the money the official site gives you. */
    /* The cap is the money the official record says you have, so it reads the official selling prices
       only. A BOUGHT AT figure changes what a player costs you, not how much money you have: setting one
       lower frees headroom, which is the point. */
    const value = Object.values(money.players).reduce((sum, row) => {
      const selling = Number(row && row.selling);
      return sum + (Number.isFinite(selling) && selling > 0 ? selling : (Number(row && row.now) || 0));
    }, 0);
    const cap = Math.round((Number(money.bank) + value) * 10) / 10;
    return cap > 0 ? cap : RULES.budget;
  }, [money]);
  const budgetCap = Number.isFinite(Number(budgetOverride)) && Number(budgetOverride) > 0 ? Number(budgetOverride) : autoBudgetCap;
  const bankOf = React.useCallback((sq) => Math.round((budgetCap - (sq.players || []).reduce((sum, p) => sum + (Number(p.price) || 0), 0)) * 10) / 10, [budgetCap]);

  const scale = React.useMemo(() => (core ? buildOpponentScale(core.teamById) : null), [core]);
  // Template fifteen is the most-owned legal fifteen, from live ownership.
  // templateSquad returns a flat fifteen, XI first then bench. Not an object.
  const templateFifteen = React.useMemo(() => (core ? templateSquad(core.players) : []), [core]);
  const xpOf = React.useCallback((p) => {
    if (!model || !core) return null;
    const f = nextFixtures(core.fixtures, core.teamById, p.team_id, 1)[0];
    return f ? model.scoreForGw(p, f.gw) : null;
  }, [model, core]);
  const run5Of = React.useCallback((p) => {
    if (!model || !core) return null;
    const vals = nextFixtures(core.fixtures, core.teamById, p.team_id, 5)
      .map((f) => model.scoreForGw(p, f.gw)).filter((v) => v !== null && v !== undefined);
    return vals.length ? vals.reduce((a, b) => a + Number(b), 0) : null;
  }, [model, core]);

  /* The week being viewed on the pitch is remembered too, clamped to the range by the effect below. */
  const [viewGw, setViewGw] = usePersistentState("builder.viewGw", null);
  /* The chip row follows the week on the pitch: step to GW8 and the chips show GW8's state. */
  React.useEffect(() => { if (viewGw !== null && viewGw !== undefined) setChipGw(Number(viewGw)); }, [viewGw]);
  /* Which gameweek the shirts describe: the week being stepped through, or the start of the range before
     a build has produced weekly lineups. */
  const fixtureWeek = viewGw ?? gwFrom;

  /* THE OPPONENT FOR THE WEEK ON SCREEN.
   *
   * This asked for the next fixture from today and never said which gameweek it wanted, so every badge
   * showed the current round's opponent no matter which week the pitch was showing. Stepping through a
   * GW6-12 build therefore changed the eleven and the points while every fixture underneath stayed on
   * GW4: Saka read CHE (H) in all seven weeks. nextFixtures has always taken a starting gameweek; this
   * simply never passed one. */
  const oppOf = React.useCallback(
    (p) => {
      if (!core) return null;
      const week = fixtureWeek;
      const found = nextFixtures(core.allFixtures || core.fixtures, core.teamById, p.team_id, 1, week)[0] || null;
      /* Only accept a fixture that is actually in the week being viewed. A club with a blank has its next
         match in some later gameweek, and showing that one would claim a fixture it does not have. */
      if (!found) return null;
      if (week !== null && Number(found.gw) !== Number(week)) return null;
      return found;
    },
    [core, fixtureWeek],
  );

  const ctx = React.useMemo(() => {
    if (!model) return null;
    return {
      scoreOf: model.scoreOf, bandOf: model.bandOf, tailOf: model.tailOf, floorOf: model.floorOf,
      minutes: model.minutes, perGw: model.perGw,
    };
  }, [model]);

  const evaluation = React.useMemo(() => (ctx ? evaluateSquad(squad, Math.max(1, gwTo - gwFrom + 1), ctx) : null), [squad, gwFrom, gwTo, ctx]);
  const scores = React.useMemo(() => {
    if (!ctx || !pool.length) return null;
    const bestCap = evaluation && evaluation.captaincy && evaluation.captaincy.best ? evaluation.captaincy.best.ev : null;
    return scoreSquad({ squad, pool, scoreOf: ctx.scoreOf, bestCaptainEv: bestCap, templateFifteen, eoByPlayerId });
  }, [ctx, pool, squad, evaluation, templateFifteen, eoByPlayerId]);


  const structureScores = React.useMemo(() => {
    if (!ctx || !pool.length) return [];
    // A shape is only worth scoring once there are real players to complete. With an empty squad
    // every shape scores the market's ceiling, not this squad, so no number is shown at all.
    const picked = squad.players.length > 0;
    const ranked = {};
    for (const pos of POS_ORDER) {
      ranked[pos] = pool.filter((p) => p.position === pos).sort((a, b) => ctx.scoreOf(b) - ctx.scoreOf(a));
    }
    return STRUCTURES.map((st) => {
      const base = picked ? { ...squad, structure: st.key } : emptySquad(st.key);
      const filled = autoComplete(base, pool, ctx.scoreOf);
      const readout = evaluateSquad(filled, 1, ctx);
      // Per-line evidence, arithmetic over the live pool only: what the shape demands, what those
      // starters return per million, and how far the score falls at the margin. A steep fall means
      // the shape is asking for players the market prices dearly.
      const lines = ["DEF", "MID", "FWD"].map((pos) => {
        const need = st[pos];
        const list = ranked[pos] || [];
        const starters = list.slice(0, need);
        // Guarded divisor: a sub-£3 price is a data fault, not a bargain, so it cannot inflate value.
        const perM = starters.length
          ? starters.reduce((a, p) => a + ctx.scoreOf(p) / Math.max(3, Number(p.price)), 0) / starters.length
          : 0;
        const last = starters.length ? ctx.scoreOf(starters[starters.length - 1]) : 0;
        const next = list[need] ? ctx.scoreOf(list[need]) : 0;
        return { pos, need, perM, drop: Math.max(0, last - next) };
      });
      const slots = lines.reduce((a, l) => a + l.need, 0);
      const rawValue = slots ? lines.reduce((a, l) => a + l.perM * l.need, 0) / slots : 0;
      const thin = lines.slice().sort((a, b) => b.drop - a.drop)[0];
      // Real historical evidence: what an XI in this shape has returned per gameweek across nine
      // seasons, using points-per-start fitted per position on 2016/17-2024/25. Price-blind by
      // design: it answers "what does this shape return", not "what does it cost".
      const PPS = FITTED.position_points_per_start;
      const hist = PPS.GKP + lines.reduce((a, l) => a + l.need * PPS[l.pos], 0);
      return {
        key: st.key,
        score: picked ? readout.points.mean : null,
        rawValue,
        hist,
        thin,
        bank: readout.structure.bank,
        premiums: readout.structure.premiums,
      };
    })
      .map((r, _, all) => {
        // Normalised 0-100 across the eight shapes so one glance ranks them.
        const best = Math.max(...all.map((x) => x.rawValue)) || 1;
        const hiHist = Math.max(...all.map((x) => x.hist));
        const loHist = Math.min(...all.map((x) => x.hist));
        const spread = hiHist - loHist || 1;
        const rel = (r.hist - loHist) / spread;
        return { ...r, value: Math.round((r.rawValue / best) * 100), histTone: rel > 0.66 ? T.green : "#FFFFFF" };
      })
      .sort((a, b) => (b.score ?? b.value) - (a.score ?? a.value));
  }, [ctx, pool, squad]);

  const maxScore = React.useMemo(() => {
    if (!ctx || !pool.length) return 8;
    return Math.max(4, ...pool.slice(0, 60).map((p) => ctx.bandOf(p).p90 || 0));
  }, [ctx, pool]);


  const add = (p) => {
    /* While replacing someone, the list completes the replacement: he leaves, the chosen player takes
       his slot and his starting status. One button, one question, two possible answers. */
    if (replacing) {
      const out = replacing;
      if (p.fpl_id === out.fpl_id) { setReplacing(null); return; }
      if (p.position !== out.position) return say("Replacements are same-position only.", true);
      if (clubCount(squad, p.team_id) >= RULES.maxPerClub && p.team_id !== out.team_id) return say(`Three from ${p.team} is the limit.`, true);
      const budget = bankOf(squad) + Number(out.price);
      if (Number(p.price) > budget + 1e-9) return say(`${p.web_name} costs more than the ${budget.toFixed(1)} you would have.`, true);
      snapshot();
      setSquad((sq) => addPlayer(removePlayer(sq, out), { ...p, starting: Boolean(out.starting) }));
      /* He takes the outgoing player's place in every week's plan too: same starting slot, same bench
         position, same armband, so the pitch for each week shows him where the other man was. */
      const outId = Number(out.fpl_id); const inId = Number(p.fpl_id);
      const sub = (ids) => (ids || []).map(Number).map((x) => (x === outId ? inId : x));
      setPlanWeeks((cur) => Object.fromEntries(Object.entries(cur || {}).map(([k, w]) => [k, w ? {
        ...w, startingIds: sub(w.startingIds), benchOrder: sub(w.benchOrder),
        captain: Number(w.captain) === outId ? inId : w.captain, vice: Number(w.vice) === outId ? inId : w.vice,
      } : w])));
      setReplacing(null);
      say(`${p.web_name} replaces ${out.web_name}.`);
      return;
    }
    if (squad.players.length >= RULES.size) return say("The squad is full at 15 players.", true);
    if (squadCountPos(squad, p.position) >= RULES.composition[p.position]) return say(`You already have ${RULES.composition[p.position]} in that position.`, true);
    if (clubCount(squad, p.team_id) >= RULES.maxPerClub) return say(`Three from ${p.team} is the limit.`, true);
    if (Number(p.price) > bankOf(squad) + 1e-9) return say(`${p.web_name} costs more than the ${bankOf(squad).toFixed(1)} you have left.`, true);
    setSquad((s) => addPlayer(s, p));
    /* INTO THE ELEVEN, NOT THE BENCH. Once a build has laid out each week, the pitch shows that week's
       eleven, which never listed the new player, so he appeared on the bench even when he filled an empty
       pitch slot. He now joins every week's eleven that has room for his position. */
    const id = Number(p.fpl_id);
    setPlanWeeks((cur) => {
      let changed = false;
      const byId = new Map([...squad.players, p].map((x) => [Number(x.fpl_id), x]));
      const next = { ...cur };
      for (const [key, plan] of Object.entries(cur || {})) {
        if (!plan || !Array.isArray(plan.startingIds) || plan.startingIds.map(Number).includes(id)) continue;
        const ids = plan.startingIds.map(Number);
        const bench = (plan.benchOrder || []).map(Number).filter((x) => x !== id);
        const count = ids.filter((x) => byId.get(x)?.position === p.position).length;
        if (ids.length < 11 && count < XI_LIMITS[p.position][1]) {
          next[key] = { ...plan, startingIds: [...ids, id], benchOrder: bench };
          changed = true;
        } else if (bench.length < 4) {
          /* NO ROOM IN THAT WEEK'S ELEVEN: HE GOES ON ITS BENCH. Before, he was left out of the week
             altogether, so the week named fourteen players and the save was refused ("GW12 must contain
             exactly four unique positive benchOrder IDs"). A keeper takes the keeper's bench spot. */
          next[key] = { ...plan, benchOrder: p.position === "GKP" ? [id, ...bench] : [...bench, id] };
          changed = true;
        }
      }
      return changed ? next : cur;
    });
    say(`${p.web_name} added.`);
  };

  /* Removing a player takes him out of every week's plan too, which leaves his slot open for the next
     signing; before, the weeks still listed him as starting, so the eleven looked full and a new player
     went to the bench. */
  const remove = (p) => {
    const id = Number(p.fpl_id);
    setSquad((s) => removePlayer(s, p.fpl_id));
    setLocks((l) => l.filter((x) => Number(x) !== id));
    setStartLocks((l) => l.filter((x) => Number(x) !== id));
    setPlanWeeks((cur) => Object.fromEntries(Object.entries(cur || {}).map(([k, w]) => [k, w ? {
      ...w,
      startingIds: (w.startingIds || []).map(Number).filter((x) => x !== id),
      benchOrder: (w.benchOrder || []).map(Number).filter((x) => x !== id),
      captain: Number(w.captain) === id ? null : w.captain,
      vice: Number(w.vice) === id ? null : w.vice,
    } : w])));
    setMenuFor(null); say(`${p.web_name} removed.`);
  };
  /* SWAP. One starter and one reserve change places, any positions, as long as the eleven stays legal
     (one keeper, three to five defenders, two to five midfielders, one to three forwards). Once a build
     has laid out each week, the pitch shows the week being viewed, so the swap is written to that week;
     before, it changed the base squad underneath and nothing on screen moved. */
  const XI_LIMITS = { GKP: [1, 1], DEF: [3, 5], MID: [2, 5], FWD: [1, 3] };
  const legalXi = (ids) => {
    const byId = new Map(squad.players.map((p) => [Number(p.fpl_id), p]));
    const n = { GKP: 0, DEF: 0, MID: 0, FWD: 0 };
    for (const id of ids) { const p = byId.get(Number(id)); if (!p) return null; n[p.position] += 1; }
    if (ids.length !== 11) return null;
    for (const [pos, [lo, hi]] of Object.entries(XI_LIMITS)) if (n[pos] < lo || n[pos] > hi) return null;
    return `${n.DEF}-${n.MID}-${n.FWD}`;
  };
  const swap = (from, to) => {
    if (Boolean(from.starting) === Boolean(to.starting)) return say("Pick one starter and one reserve to swap.", true);
    const benchId = Number(from.starting ? to.fpl_id : from.fpl_id);
    const starterId = Number(from.starting ? from.fpl_id : to.fpl_id);
    const week = viewGw;
    const plan = week === null ? null : (planWeeks[week] || planWeeks[String(week)] || null);
    const startingNow = plan ? plan.startingIds.map(Number) : squad.players.filter((p) => p.starting).map((p) => Number(p.fpl_id));
    const nextStarting = startingNow.filter((id) => id !== starterId).concat(benchId);
    const structure = legalXi(nextStarting);
    if (!structure) return say("That swap would leave an illegal eleven: one keeper, at least three defenders, two midfielders and one forward.", true);
    if (plan) {
      const order = (plan.benchOrder || []).map(Number);
      const benchOrder = order.includes(benchId) ? order.map((id) => (id === benchId ? starterId : id)) : [...order.filter((id) => id !== starterId), starterId];
      const captain = Number(plan.captain) === starterId ? benchId : plan.captain;
      const vice = Number(plan.vice) === starterId ? benchId : plan.vice;
      setPlanWeeks((cur) => ({ ...cur, [String(week)]: { ...plan, startingIds: nextStarting, benchOrder, structure, captain, vice } }));
    } else {
      setSquad((s) => ({
        ...s,
        structure,
        captain: Number(s.captain) === starterId ? benchId : s.captain,
        vice: Number(s.vice) === starterId ? benchId : s.vice,
        players: s.players.map((p) => (Number(p.fpl_id) === benchId ? { ...p, starting: true } : Number(p.fpl_id) === starterId ? { ...p, starting: false } : p)),
      }));
    }
    return true;
  };
  const setStructure = (key) => setSquad((s) => applyStructure(s, key, ctx ? ctx.scoreOf : () => 0));

  /* xPTS across the chosen gameweeks. A player with a blank in that window contributes nothing for it, and a
     player with two fixtures in one gameweek contributes both, which is what makes the range worth having. */
  const xpOverHorizon = React.useCallback((p) => {
    if (!model || !core) return ctx ? ctx.scoreOf(p) : 0;
    let total = 0, seen = 0;
    for (let gw = gwFrom; gw <= gwTo; gw++) {
      const v = model.scoreForGw(p, gw);
      if (v !== null && v !== undefined) { total += Number(v); seen++; }
    }
    return seen ? total : 0;
  }, [model, core, ctx, gwFrom, gwTo]);

  /* Arriving from the dashboard's "edit this as a draft": seat the most-owned fifteen so Louis can work
     from the template rather than an empty pitch. Runs once, only when the flag is present. */
  const [templateLoaded, setTemplateLoaded] = React.useState(false);
  // The plan being edited. Arriving with ?plan=id loads it; saving writes back to the same row.
  const [planId, setPlanId] = React.useState(null);
  React.useEffect(() => { if (planId) setFromLive(false); }, [planId]);
  const [planName, setPlanName] = React.useState("");

  /* THE SQUAD YOU ARE BUILDING SURVIVES A REFRESH.
   *
   * Filters and ranges were made to persist and this, the actual work, was not. A draft twelve players in
   * was gone on a reload, a deploy, or the phone deciding to reclaim the tab. That is the one piece of
   * state on the page that cannot be recreated by pressing a button again.
   *
   * Stored as ids and starting flags rather than as whole player objects: a player's price and projection
   * change, and freezing today's copy into local storage would quietly resurrect last week's numbers days
   * later. The ids are the decision; everything else is looked up fresh from the pool.
   *
   * Nothing is written until the pool has loaded, and nothing is restored before then either, because a
   * draft rehydrated against an empty pool is an empty draft that then overwrites the saved one. */
  /* EACH TAB OWNS ITS OWN DRAFT.
   *
   * One shared key meant two tabs building two squads were writing over each other, and a refresh in
   * either loaded whichever had saved last. sessionStorage gives a tab an id that survives its own
   * refresh and dies with the tab, so drafts stored under that id are independent between tabs and
   * still come back after a reload. A "latest" pointer keeps the other promise: a brand new tab, after
   * the old one is closed, opens the most recent draft rather than nothing. */
  const tabId = React.useMemo(() => {
    if (typeof window === "undefined") return "server";
    try {
      let id = window.sessionStorage.getItem("zeus.tab-id");
      if (!id) { id = Math.random().toString(36).slice(2, 10); window.sessionStorage.setItem("zeus.tab-id", id); }
      return id;
    } catch { return "default"; }
  }, []);
  const DRAFT_KEY = `zeus.builder-draft:${tabId}`;
  const LATEST_KEY = "zeus.builder-draft:latest";
  const draftReady = React.useRef(false);

  React.useEffect(() => {
    /* Waits for the shared range to have restored first, so the draft's own range, applied below, is the
       one that stands. Two restores landing in the wrong order is exactly how a draft came back with the
       other tab's window. */
    if (draftReady.current || !pool.length || !rangeRestored) return;
    draftReady.current = true;
    try {
      /* This tab's own draft first; failing that, the most recent one any tab left behind. */
      /* A NEW VISIT IS A NEW DRAFT. Only this tab's own work comes back (a refresh or a deploy reload
         mid-build); opening the Builder fresh starts on NEW DRAFT with an empty pitch. Saved plans and
         My team are one pick away in the Plan list. */
      const raw = window.localStorage.getItem(DRAFT_KEY);
      if (!raw) return;
      const saved = JSON.parse(raw);
      if (!Array.isArray(saved?.players) || !saved.players.length) return;
      const byId = new Map(pool.map((player) => [Number(player.fpl_id), player]));
      const players = saved.players
        .map((entry) => {
          const player = byId.get(Number(entry.fpl_id));
          return player ? { ...player, starting: Boolean(entry.starting) } : null;
        })
        .filter(Boolean);
      if (!players.length) return;
      setSquad({
        structure: saved.structure || "3-5-2",
        captain: saved.captain ?? null,
        vice: saved.vice ?? null,
        players,
      });
      if (saved.planName) setPlanName(saved.planName);
      if (saved.planWeeks) setPlanWeeks(saved.planWeeks);
      /* The exclusions, the locks and the maybes are part of the draft, not decoration on it. Rebuilding
         a squad without them gives a different answer, so losing them silently loses the work that went
         into them: six names typed out one at a time is not something to ask for twice. */
      if (Array.isArray(saved.ignores)) setIgnores(saved.ignores);
      if (Array.isArray(saved.locks)) setLocks(saved.locks);
      if (Array.isArray(saved.startLocks)) setStartLocks(saved.startLocks);
      if (Number.isFinite(Number(saved.budgetOverride)) && Number(saved.budgetOverride) > 0) setBudgetOverride(Number(saved.budgetOverride));
      if (saved.boughtAt && typeof saved.boughtAt === "object") setBoughtAt(saved.boughtAt);
      if (Array.isArray(saved.maybeIds)) setMaybeIds(saved.maybeIds);
      /* THE RANGE IS PART OF THE DRAFT.
       *
       * It was remembered once for the whole Builder, so two tabs building two drafts over two ranges
       * shared one memory, and the last to touch it won. A draft built for GW6-11 came back after a
       * refresh as GW6-12 because the other tab had that. A squad is optimised for a window; the window
       * travels with it. */
      if (Array.isArray(saved.range) && saved.range.length === 2) setGwRange(saved.range);
      if (Number.isFinite(Number(saved.chipGw))) setChipGw(Number(saved.chipGw));
      /* WHICH SAVED PLAN THIS DRAFT IS.
         The id lived in plain state, so a reload, and the page now reloads itself on every deploy,
         restored the squad and forgot the plan it belonged to. The next SAVE then created a second plan
         with the same name instead of updating the first. The id travels with the draft. */
      if (saved.planId !== undefined) setPlanId(saved.planId ?? null);
    } catch { /* an unreadable draft is not worth failing the page over */ }
  }, [pool, rangeRestored]);

  React.useEffect(() => {
    if (!draftReady.current) return;
    try {
      /* An empty squad with exclusions set is still work: someone who has just pressed CLEAR and typed
         six names out has a draft, even with nobody in it yet. Only a genuinely empty page clears. */
      if (!squad.players.length && !ignores.length && !locks.length && !maybeIds.length) {
        window.localStorage.removeItem(DRAFT_KEY);
        return;
      }
      window.localStorage.setItem(LATEST_KEY, DRAFT_KEY);
      window.localStorage.setItem(DRAFT_KEY, JSON.stringify({
        structure: squad.structure,
        captain: squad.captain,
        vice: squad.vice,
        players: squad.players.map((player) => ({ fpl_id: player.fpl_id, starting: Boolean(player.starting) })),
        planName,
        planWeeks,
        ignores,
        locks,
        maybeIds,
        range: gwRange,
        chipGw,
        planId,
        budgetOverride,
        boughtAt,
      }));
    } catch { /* a full or blocked store only costs the restore */ }
  }, [squad, planName, planWeeks, ignores, locks, maybeIds, gwRange, chipGw, planId, budgetOverride, boughtAt]);
  const [planLoaded, setPlanLoaded] = React.useState(false);
  const [savedPlans, setSavedPlans] = React.useState([]);

  const loadSavedPlans = React.useCallback(() => {
    fetch("/api/plans").then((r) => r.json())
      .then((j) => { setSavedPlans(j.ok ? (j.plans || []) : []); setLivePlanRow(j.ok && j.live ? j.live : null); })
      .catch(() => setSavedPlans([]));
  }, []);
  React.useEffect(() => { loadSavedPlans(); }, [loadSavedPlans]);
  /* TEAM MANAGER, the same one the Squad page has: open, rename, make active and delete each saved team. */
  const teamAction = async (action, plan, extra = {}) => {
    const r = await fetch("/api/plans", {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ action, id: plan.id, ...extra }),
    }).then((x) => x.json()).catch(() => ({ ok: false, error: "The request failed." }));
    if (!r.ok) { say(r.error || "That did not work.", true); return false; }
    loadSavedPlans();
    return true;
  };
  React.useEffect(() => {
    if (!managingTeams) return undefined;
    const onKey = (event) => { if (event.key === "Escape") setManagingTeams(false); };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [managingTeams]);
  /* A draft in progress opens instead of its saved plan, so prices and the budget written onto the plan
     (BOUGHT AT, BUDGET) are adopted from it when the draft has none of its own. */
  React.useEffect(() => {
    if (!planId || !savedPlans.length) return;
    const row = savedPlans.find((x) => String(x.id) === String(planId));
    if (!row || !Array.isArray(row.base)) return;
    setBoughtAt((cur) => (Object.keys(cur).length ? cur
      : Object.fromEntries(row.base.filter((b) => Number(b.boughtAt) > 0).map((b) => [Number(b.fpl_id), Number(b.boughtAt)]))));
    const cap = row.base.map((b) => Number(b.budgetOverride)).find((n) => Number.isFinite(n) && n > 0);
    if (cap) setBudgetOverride((cur) => (cur === null || cur === undefined ? cap : cur));
  }, [planId, savedPlans]);

  /* Open a saved draft into the Builder. Players are hydrated from the live list, because a stored row
     carries an id and little else, and anyone no longer in the league is reported rather than dropped
     in silence. */
  const openPlan = React.useCallback((row) => {
    if (!row) return;
    const byId = new Map(pool.map((pl) => [pl.fpl_id, pl]));
    let players = (row.base || [])
      .map((b) => { const pl = byId.get(b.fpl_id); return pl ? { ...pl, starting: Boolean(b.starting) } : null; })
      .filter(Boolean);
    /* TRANSFERS THE SQUAD PAGE PLANNED. The plan's base is the fifteen before them; the Squad page shows
       each week with them applied. The Builder shows the fifteen as it stands entering the first week of
       its range: every transfer planned up to and including that week is applied here (Thomas in,
       Schuster out), and later ones stay planned. SAVE reverses them again, so the Squad page's record
       of what was transferred, and when, survives a Builder edit. */
    const applied = [];
    const weeks = row.weeks || {};
    for (const key of Object.keys(weeks).map(Number).filter((n) => Number.isFinite(n) && n <= gwFrom).sort((a, b) => a - b)) {
      for (const t of ((weeks[key] || weeks[String(key)] || {}).transfers || [])) {
        const incoming = byId.get(Number(t.in));
        const outIndex = players.findIndex((pl) => Number(pl.fpl_id) === Number(t.out));
        if (!incoming || outIndex < 0 || players.some((pl) => Number(pl.fpl_id) === Number(t.in))) continue;
        const wasStarting = players[outIndex].starting;
        players = players.map((pl, i) => (i === outIndex ? { ...incoming, starting: wasStarting } : pl));
        applied.push({ gw: key, in: Number(t.in), out: Number(t.out), base: row.base.find((b) => Number(b.fpl_id) === Number(t.out)) || null });
      }
    }
    setAppliedTransfers(applied);
    setStartLocks((row.base || []).filter((b) => b && b.mustStart).map((b) => Number(b.fpl_id)));
    setPlanId(row.id); setPlanName(row.name || ""); setPlanWeeks(canonicalWeeks(row.weeks));
    setSquad({ structure: row.structure || "3-5-2", captain: row.captain ?? null, vice: row.vice ?? null, players });
    setIgnores(row.ignores || []); setMaybeIds(row.maybe_ids || []);
    /* The padlocks come back with the plan: the ones saved on it, plus any this browser set on the same
       plan since its last save, so a refresh never loses a lock whether or not SAVE was pressed. */
    let draftLocks = [];
    try {
      let raw = window.localStorage.getItem(DRAFT_KEY);
      if (!raw) { const latest = window.localStorage.getItem(LATEST_KEY); if (latest) raw = window.localStorage.getItem(latest); }
      const saved = raw ? JSON.parse(raw) : null;
      if (saved && String(saved.planId) === String(row.id) && Array.isArray(saved.locks)) draftLocks = saved.locks.map(Number);
    } catch { /* fine */ }
    const savedLocks = (row.base || []).filter((b) => b.locked && byId.has(b.fpl_id)).map((b) => Number(b.fpl_id));
    const savedCap = (row.base || []).map((b) => Number(b.budgetOverride)).find((n) => Number.isFinite(n) && n > 0);
    setBudgetOverride(savedCap || null);
    setBoughtAt(Object.fromEntries((row.base || []).filter((b) => Number(b.boughtAt) > 0).map((b) => [Number(b.fpl_id), Number(b.boughtAt)])));
    const inPlan = new Set(players.map((pl) => Number(pl.fpl_id)));
    setLocks([...new Set([...savedLocks, ...draftLocks])].filter((id) => inPlan.has(Number(id))));
    setUndoState(null);
    const short = RULES.size - players.length;
    const dropped = (row.base || []).length - players.length;
    say(short > 0
      ? `${row.name} opened. ${short} slot${short === 1 ? "" : "s"} empty${dropped > 0 ? `, ${dropped} no longer in the league` : ""}.`
      : `${row.name} opened.`, short > 0);
  }, [pool, DRAFT_KEY, LATEST_KEY, gwFrom]);

  React.useEffect(() => {
    if (planLoaded || !core || !ctx || typeof window === "undefined") return;
    const id = new URLSearchParams(window.location.search).get("plan");
    /* WHAT OPENS BY DEFAULT. A ?plan= link opens that plan; otherwise nothing is opened for you. */
    /* Oct 2026: with no ?plan= link the Builder opens on NEW DRAFT with an empty pitch (or this tab's own
       work in progress after a refresh). Saved plans and My team are one pick away in the Plan list. */
    if (!id) { setPlanLoaded(true); return; }
    fetch("/api/plans").then((r) => r.json()).then((j) => {
      const all = j.ok ? [...(j.plans || []), ...(j.live ? [j.live] : [])] : [];
      const row = all.find((x) => String(x.id) === String(id)) || null;
      if (id && !row) say("That draft could not be found.", true); else if (row) openPlan(row);
      setPlanLoaded(true);
    }).catch(() => { if (id) say("That draft could not be loaded.", true); setPlanLoaded(true); });
  }, [core, ctx, pool, planLoaded, openPlan, DRAFT_KEY, LATEST_KEY]);

  /* DUPLICATE.
   *
   * Saves everything on screen as a brand new draft rather than overwriting the one that is open, so a
   * plan can be branched: keep the original, try a different transfer on the copy. Sending no id is what
   * makes the API create a new row instead of updating. */
  const duplicatePlan = () => savePlan({ asNew: true });

  const savePlan = async ({ asNew = false } = {}) => {
    if (!squad.players.length) { say("Nothing to save yet.", true); return; }
    const baseName = planName || draftName || `${squad.structure} plan`;
    /* A NEW NAME IS A NEW PLAN. Renaming the open plan and pressing SAVE used to overwrite it under the
       new name, which lost the original. Now a name that differs from the saved plan's name saves a new
       plan and leaves the original untouched. Same name: the plan is updated, as before. */
    const savedRow = planId ? savedPlans.find((x) => String(x.id) === String(planId)) : null;
    const renamed = Boolean(savedRow && String(savedRow.name || "").trim() !== String(baseName).trim());
    const makeNew = asNew || renamed;
    /* Every saved plan keeps its own name. A new plan whose name is already taken by a different plan is
       saved as "Name (2)", "Name (3)" and so on, so two plans can never be confused or overwrite. */
    const taken = new Set(savedPlans.filter((x) => !planId || makeNew || String(x.id) !== String(planId)).map((x) => String(x.name || "").trim().toLowerCase()));
    const uniqueName = (name) => {
      if (!taken.has(name.trim().toLowerCase())) return name;
      for (let n = 2; n < 100; n += 1) { const next = `${name} (${n})`; if (!taken.has(next.toLowerCase())) return next; }
      return `${name} ${Date.now()}`;
    };
    const finalName = (makeNew || !planId) ? uniqueName(asNew ? `${baseName} copy` : baseName) : baseName;
    /* Put the Squad page's applied transfers back: where the incoming player is still here and the outgoing
       one is not, the saved base carries the outgoing player and the week keeps its transfer. */
    let baseForSave = squad.players;
    for (const t of appliedTransfers) {
      const hasIn = baseForSave.some((pl) => Number(pl.fpl_id) === t.in);
      const hasOut = baseForSave.some((pl) => Number(pl.fpl_id) === t.out);
      if (!hasIn || hasOut || !t.base) continue;
      const outPlayer = pool.find((pl) => Number(pl.fpl_id) === t.out);
      if (!outPlayer) continue;
      baseForSave = baseForSave.map((pl) => (Number(pl.fpl_id) === t.in
        ? { ...outPlayer, starting: pl.starting, purchasePrice: t.base.purchasePrice ?? t.base.price } : pl));
    }
    const body = {
      action: "save", id: makeNew ? undefined : (planId || undefined),
      name: finalName,
      structure: squad.structure, captain: squad.captain, vice: squad.vice,
      /* locked travels with each base row, so a saved plan reopens with the same padlocks on. */
      base: baseForSave.map((pl) => ({
        fpl_id: pl.fpl_id, position: pl.position, team_id: pl.team_id,
        price: Number(pl.price), purchasePrice: Number(pl.purchasePrice ?? pl.price), starting: Boolean(pl.starting),
        locked: locks.includes(pl.fpl_id),
        mustStart: startLocks.includes(pl.fpl_id),
        boughtAt: Number.isFinite(Number(boughtAt[Number(pl.fpl_id)])) ? Number(boughtAt[Number(pl.fpl_id)]) : null,
        budgetOverride: Number.isFinite(Number(budgetOverride)) && Number(budgetOverride) > 0 ? Number(budgetOverride) : null,
      })),
      /* The Builder edits the fifteen directly, so a transfer a plan recorded on the Squad page (out A, in B)
         is already reflected once B is on the pitch and A is not. Such a transfer is dropped before saving;
         one whose "out" is still here and "in" is not stays a planned transfer. Without this, saving a plan
         after making its own transfer on the pitch was refused as "transfers out a player who is not in
         the squad". */
      /* A SHORT SQUAD SAVES WITHOUT LINE-UPS. With an empty slot (a player just removed) there is no legal
         eleven and bench to store, and the server refuses a week that names one: "GW10 must resolve to a
         complete 15-player squad". The weeks keep their transfers and chips; the eleven, bench
         and armbands are dropped and laid out again once the fifteen is complete. */
      weeks: (() => {
        let weeks = reconcileTransfers(canonicalWeeks(planWeeks, squad.players), baseForSave);
        if (squad.players.length !== RULES.size) {
          weeks = Object.fromEntries(Object.entries(weeks || {}).map(([k, w]) => {
            if (!w) return [k, w];
            const { startingIds: _s, benchOrder: _b, captain: _c, vice: _v, structure: _f, ...rest } = w;
            return [k, rest];
          }));
        }
        /* FINAL SAFETY NET. The server's own validator runs here (lib/plan-sanitize.mjs): any week it
           would still reject has its line-up stripped (transfers and chip kept), so a save is accepted
           after any sequence of edits rather than refused with a wall of red. */
        return sanitizePlanWeeks({ base: baseForSave, weeks, structure: squad.structure, captain: squad.captain, vice: squad.vice });
      })(), ignores, maybeIds,
      xr: XR_ENABLED && Boolean(xrOn),
    };
    const r = await fetch("/api/plans", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) })
      .then((x) => x.json()).catch(() => ({ ok: false, error: "The request failed." }));
    if (!r.ok) { say(r.error, true); return; }
    if (r.id) setPlanId(r.id);
    if (asNew || body.name !== baseName) { setPlanName(body.name); setDraftName(body.name); }
    loadSavedPlans();
    say(makeNew ? `${body.name} saved as a new plan.${renamed ? ` ${savedRow.name} is unchanged.` : ""}` : (planId ? `${body.name} updated.` : `${body.name} saved.`));
  };
  /* PLAN FROM MY TEAM: a saved plan copied from your official fifteen, opened ready to edit. */
  const planFromMyTeam = () => {
    if (!livePlanRow || !Array.isArray(livePlanRow.base) || !livePlanRow.base.length) return;
    const name = window.prompt("Name for the new plan", "My team plan");
    if (name === null) return;
    setFromLive(false);
    openPlan({ ...liveTeamForWeek(livePlanRow, liveGw), id: "__live__", name: "", weeks: {} });
    setPlanId(null); setAppliedTransfers([]); setPlanName(String(name).trim() || "My team plan"); setDraftName(String(name).trim() || "My team plan");
    setSaveFromLivePending(true);
  };
  React.useEffect(() => {
    if (!saveFromLivePending || !squad.players.length || !planName) return;
    setSaveFromLivePending(false);
    savePlan(); // no plan id yet, so this inserts a new plan under the chosen name
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [saveFromLivePending, squad.players.length, planName]);
  React.useEffect(() => {
    if (templateLoaded || !core || !ctx) return;
    if (typeof window === "undefined") return;
    if (new URLSearchParams(window.location.search).get("from") !== "template") return;
    // templateFifteen is a flat fifteen. Seat it through the solver so the formation is legal and the
    // strongest eleven starts, rather than trusting the order it happens to arrive in.
    const ids = templateFifteen.map((pl) => pl.fpl_id);
    if (ids.length) {
      const r = bestXI({ pool, xpOf: xpOverHorizon, keep: ids, ignores, startProbOf: model.startProbOf });
      if (r) {
        setSquad((sq) => ({ ...sq, structure: r.formation, players: [...r.xi, ...r.bench] }));
        say("Template loaded. Nothing is saved until you save a draft.");
      }
    }
    setTemplateLoaded(true);
  }, [core, ctx, templateLoaded, templateFifteen, pool, xpOverHorizon, ignores, model]);

  const snapshot = () => setUndoState({ squad, locks, ignores, maybeIds, planWeeks });
  const undo = () => {
    if (!undoState) { say("Nothing to undo.", true); return; }
    setSquad(undoState.squad); setLocks(undoState.locks);
    setIgnores(undoState.ignores); setMaybeIds(undoState.maybeIds);
    setPlanWeeks(undoState.planWeeks || {});
    setUndoState(null);
    say("Undone.");
  };

  /* BEST XI: fill what is empty, keep everything already picked. Nothing you chose is ever dropped.
     Whether a kept player STARTS is still the solver's call, so a cheap filler can move to the bench,
     but he stays in your fifteen. */
  /* CHIP-AWARE SCORE. A chip belongs to one gameweek and every visible total comes from the same helper. */
  const activeChip = (planWeeks[chipGw] || planWeeks[String(chipGw)] || {}).chip || null;
  const toggleChip = (chip) => {
    snapshot();
    setPlanWeeks((current) => {
      const next = { ...current };
      if (chip) {
        for (const [rawGw, row] of Object.entries(next)) {
          if (Number(rawGw) !== Number(chipGw) && row?.chip === chip) next[rawGw] = { ...row, chip: null };
        }
      }
      const gw = Number(chipGw);
      if (!Number.isInteger(gw) || gw < 1 || gw > 38) return current;
      next[String(gw)] = { ...(next[String(gw)] || {}), chip };
      return canonicalWeeks(next);
    });
  };
  /* ONE READING OF THE LOCKS, USED EVERYWHERE.
   *
   * A padlock means the player stays in the fifteen. That is all it means: it says nothing about
   * starting. The solver and the weekly layout are still free to start or bench a locked player as each
   * week's fixtures decide. (A lock used to mean must-start when it sat on a starter, which forced locked
   * players into the eleven every week even when the numbers said bench them. mustStart is kept as an
   * always-empty list so the solver request and the layout keep their shape.) */
  const lockSplit = React.useMemo(() => {
    /* Only players actually in the squad. A padlock left on someone who has since left it (removed by
       hand, or from an older version of the same plan saved in this browser) used to be sent too, so 14
       kept plus two stale padlocks broke the 15 limit and FILL & OPTIMISE refused to run. */
    const inSquad = locks
      .map((id) => Number(id))
      .filter((id) => squad.players.some((player) => Number(player.fpl_id) === id));
    const mustStart = startLocks.map((id) => Number(id))
      .filter((id) => squad.players.some((player) => Number(player.fpl_id) === id));
    return { mustStart: [...new Set(mustStart)], inSquad: [...new Set(inSquad)] };
  }, [locks, startLocks, squad.players, pool]);

  const selectedRange = React.useMemo(() => {
    if (!model || squad.players.length !== RULES.size) return null;
    return optimiseOwnedSquadRange({
      players: squad.players,
      structure: squad.structure,
      gwFrom,
      gwTo,
      scoreForGw: (player, gameweek) => model.scoreForGw(player, gameweek) ?? 0,
      chipForGw: (gameweek) => (planWeeks[gameweek] || planWeeks[String(gameweek)] || {}).chip || null,
      requiredStarterIdsForGw: () => lockSplit.mustStart,
      onlyFormationForGw: () => formationLocked ? squad.structure : null,
      xiBudget: budgetCap - appliedMinimumBenchSpend,
      benchBudget: appliedMinimumBenchSpend,
    });
  }, [model, squad, gwFrom, gwTo, planWeeks, locks, formationLocked, appliedMinimumBenchSpend]);
  const staticBreakdown = React.useMemo(() => projectSquadRange({
    players: squad.players,
    captain: squad.captain,
    gwFrom,
    gwTo,
    scoreForGw: (player, gameweek) => model?.scoreForGw(player, gameweek) ?? 0,
    chipForGw: (gameweek) => (planWeeks[gameweek] || planWeeks[String(gameweek)] || {}).chip || null,
  }), [squad, gwFrom, gwTo, model, planWeeks]);
  const selectedBreakdown = selectedRange?.ok ? {
    startingXpts: selectedRange.total.starting_xpts,
    captainBonus: selectedRange.total.captain_bonus,
    captainMultiplier: selectedRange.weekly.find((row) => row.gw === gwFrom)?.captain_multiplier || 2,
    benchBoostBonus: selectedRange.total.bench_boost_bonus,
    requestedTransferHit: selectedRange.total.requested_transfer_hit,
    transferHit: selectedRange.total.transfer_hit,
    wildcardSaving: selectedRange.total.wildcard_saving,
    grossXpts: selectedRange.total.gross_xpts,
    netXpts: selectedRange.total.net_xpts,
  } : staticBreakdown;
  const selectedTotal = selectedBreakdown.netXpts;
  React.useEffect(() => {
    /* Follow the range: a build for GW6-12 opens on GW6, and moving the range moves the view with it
       rather than leaving it pointing at a week no longer being planned. */
    setViewGw((current) => (current !== null && current >= gwFrom && current <= gwTo ? current : gwFrom));
  }, [gwFrom, gwTo]);

  /* The multiplier for the week on screen, not for the first week of the range. A Triple Captain played
     in GW9 must show as three when GW9 is being viewed and two everywhere else, or the shirt and the
     chip disagree. */
  const pitchWeek = viewGw ?? gwFrom;
  /* `selectedRange` is null before the squad is full and `{ ok: false, error }` when the fifteen cannot
     field a legal eleven under the money rules. The optional chain guarded the first and not the second,
     so a squad that fell foul of the goalkeeper cap took the whole page down with the error card. */
  const pitchCaptainMultiplier = (selectedRange?.ok ? selectedRange.weekly : []).find((row) => row.gw === pitchWeek)?.captain_multiplier
    || staticBreakdown.weeks.find((row) => row.gw === pitchWeek)?.captainMultiplier || 2;

  const horizonTotals = React.useMemo(() => {
    if (!model || !core || !squad.players.length) return null;
    const total = (count) => projectSquadRange({
      players: squad.players,
      captain: squad.captain,
      gwFrom: firstGw,
      gwTo: Math.min(lastGw, firstGw + count - 1),
      scoreForGw: (player, gameweek) => model.scoreForGw(player, gameweek) ?? 0,
      chipForGw: (gameweek) => (planWeeks[gameweek] || planWeeks[String(gameweek)] || {}).chip || null,
    }).netXpts;
    return { one: total(1), three: total(3), six: total(6) };
  }, [model, core, squad, firstGw, lastGw, planWeeks]);

  /* CANONICAL GAMEWEEK KEYS.
   *
   * A plan's weeks are keyed "1" to "38" and the API rejects anything else outright, so a single stray
   * key makes the whole draft unsaveable: you build a squad, press Save, and get "invalid gameweek key
   * 0" with no way to clear it from the interface. This normalises on the way in and on the way out, so
   * a draft that already carries a bad key is repaired the next time it is opened and saved rather than
   * staying stuck. */
  const canonicalWeeks = (weeks, base = null) => {
    const squadIds = base ? new Set(base.map((player) => Number(player.fpl_id))) : null;
    const out = {};
    for (const [key, row] of Object.entries(weeks || {})) {
      const gw = Number(key);
      if (!Number.isInteger(gw) || gw < 1 || gw > 38) continue;

      /* A week that names a line-up has to name THIS squad. Transfer a player out and every week that
         still lists him describes a fifteen you no longer own, which the API rejects outright: you make
         one transfer and the whole draft stops saving with a wall of red about players and formations.
         Those weeks are dropped, because a line-up built around a player you have sold says nothing.
         Weeks holding only a chip or a note are untouched. */
      const merged = { ...(out[String(gw)] || {}), ...(row || {}) };
      if (squadIds && Array.isArray(merged.startingIds) && merged.startingIds.length) {
        const named = [...merged.startingIds, ...(merged.benchOrder || [])].map(Number);
        const describesThisSquad = named.length > 0 && named.every((id) => squadIds.has(id));
        if (!describesThisSquad) {
          /* The line-up goes; the week's planned transfer and chip stay, so a plan with a GW9 transfer
             still has that transfer after a Builder save. */
          const { startingIds, benchOrder, captain, vice, ...rest } = merged;
          if (rest.transfers || rest.chip) out[String(gw)] = rest;
          continue;
        }
        /* A WEEK MUST NAME THE WHOLE FIFTEEN. Anyone in the squad the week leaves out (a player added
           since it was laid out) goes on its bench, a keeper first. If it still is not eleven starters
           plus four reserves, the week's line-up is dropped and laid out again, rather than the whole
           plan being refused. */
        const starters = [...new Set(merged.startingIds.map(Number))];
        let bench = [...new Set((merged.benchOrder || []).map(Number))].filter((id) => !starters.includes(id));
        const missing = [...squadIds].filter((id) => !starters.includes(id) && !bench.includes(id));
        const posOf = (id) => (base.find((player) => Number(player.fpl_id) === id) || {}).position;
        for (const id of missing) bench = posOf(id) === "GKP" ? [id, ...bench] : [...bench, id];
        if (squadIds.size === 15 && (starters.length !== 11 || bench.length !== 4)) {
          const { startingIds, benchOrder, captain, vice, structure, ...rest } = merged;
          if (rest.transfers || rest.chip) out[String(gw)] = rest;
          continue;
        }
        merged.startingIds = starters;
        merged.benchOrder = bench;
      }
      out[String(gw)] = merged;
    }
    return out;
  };

  const chipForGameweek = (gameweek) =>
    (planWeeks[gameweek] || planWeeks[String(gameweek)] || {}).chip || null;
  const mergeWeeklyDecisions = (current, weekly) => {
    const next = { ...(current || {}) };
    for (const week of weekly || []) {
      const gw = Number(week.gw);
      if (!Number.isInteger(gw) || gw < 1 || gw > 38) continue;
      next[String(gw)] = {
        ...(next[String(gw)] || {}),
        structure: week.formation,
        startingIds: (week.starters || []).map((player) => Number(player.fpl_id)),
        benchOrder: [...(week.bench_order || [])],
        captain: week.captain,
        vice: week.vice_captain,
      };
    }
    return canonicalWeeks(next);
  };
  /* STEPPING THROUGH THE WEEKS OF A BUILD.
   *
   * The solver already answers this: every gameweek in the range comes back with its own eleven, bench
   * order, formation and armband, and the Builder has been storing all of it in planWeeks and saving it.
   * Only one week was ever shown, so a squad built for GW6-12 looked like a single fixed team and the
   * six other lineups it had already worked out were invisible.
   *
   * The pitch now reads whichever week is selected. Nothing is recomputed: this is the same weekly data
   * that gets saved, so what is on screen for GW9 is exactly what GW9 will look like in the saved plan.
   * With no week selected, or before a build, it falls back to the squad as it stands. */

  const weekPlan = viewGw === null ? null : (planWeeks[viewGw] || planWeeks[String(viewGw)] || null);
  const hasWeeklyPlan = Boolean(weekPlan && Array.isArray(weekPlan.startingIds) && weekPlan.startingIds.length);

  /* The squad as that week lines up. Starting flags come from the week's eleven, the bench keeps the
     order the solver chose, and the armband is that week's rather than the range's. */
  const viewSquad = React.useMemo(() => {
    if (!hasWeeklyPlan) return squad;
    const starting = new Set(weekPlan.startingIds.map(Number));
    const benchOrder = (weekPlan.benchOrder || []).map(Number);
    const players = [...squad.players]
      .map((player) => ({ ...player, starting: starting.has(Number(player.fpl_id)) }))
      .sort((a, b) => {
        if (a.starting !== b.starting) return a.starting ? -1 : 1;
        if (a.starting) return weekPlan.startingIds.map(Number).indexOf(Number(a.fpl_id)) - weekPlan.startingIds.map(Number).indexOf(Number(b.fpl_id));
        const ai = benchOrder.indexOf(Number(a.fpl_id));
        const bi = benchOrder.indexOf(Number(b.fpl_id));
        return (ai === -1 ? 99 : ai) - (bi === -1 ? 99 : bi);
      });
    return {
      ...squad,
      players,
      structure: weekPlan.structure || squad.structure,
      captain: weekPlan.captain ?? squad.captain,
      vice: weekPlan.vice ?? squad.vice,
    };
  }, [squad, weekPlan, hasWeeklyPlan]);

  /* One week's points when a week is being viewed, the range total otherwise, so the numbers on the
     shirts always describe the same thing as the lineup they sit on. */
  const scoreForView = React.useCallback((player) => {
    if (!model) return null;
    if (hasWeeklyPlan && viewGw !== null) return model.scoreForGw(player, viewGw);
    return xpOverHorizon(player);
  }, [model, hasWeeklyPlan, viewGw, xpOverHorizon]);

  /* THE ARMBAND DOUBLES ONE WEEK, NOT A RANGE. When the plate shows a single gameweek's figure the
     captain's is doubled (tripled under the chip). When it shows the total over the range, the captain
     changes week to week and doubling one man's whole run invents points: 90.8 for a 45.4 player. The
     badge still says who wears it this week; the figure is the plain total. */
  const showsOneWeek = hasWeeklyPlan && viewGw !== null;
  /* THE ARMBAND ON A RANGE TOTAL. With no week selected the plates show totals over the whole range, and
     the captain's plate showed his total once, so pressing TRIPLE CAPTAIN changed nothing on it. Now his
     plate carries every week's armband: twice his points in a normal week, three times in the Triple
     Captain week, expressed as one multiplier on his range total so the plate updates the moment the
     chip is pressed. */
  const rangeCaptainMultiplier = React.useMemo(() => {
    if (!model || !squad.captain) return 2;
    const cap = squad.players.find((p) => Number(p.fpl_id) === Number(squad.captain));
    if (!cap) return 2;
    let raw = 0, armed = 0;
    for (let gw = gwFrom; gw <= gwTo; gw += 1) {
      const score = Number(model.scoreForGw(cap, gw)) || 0;
      const week = planWeeks[gw] || planWeeks[String(gw)] || {};
      /* A week whose plan names a different captain gives him no armband that week. */
      const wearsIt = week.captain === undefined || week.captain === null || Number(week.captain) === Number(cap.fpl_id);
      raw += score; armed += score * (wearsIt ? (week.chip === "triplecaptain" ? 3 : 2) : 1);
    }
    return raw > 0 ? armed / raw : 2;
  }, [model, squad.captain, squad.players, gwFrom, gwTo, planWeeks]);
  const plateCaptainMultiplier = showsOneWeek ? pitchCaptainMultiplier : rangeCaptainMultiplier;



  /* xR for a card: the same score the card shows, weighted by the share of the field that does not own
     him. Unknown ownership takes the pool median so a new signing is not made to look maximally
     differential. Formula and fallback identical to /api/xpts, so the pitch and the API agree. */
  const medianOwnership = React.useMemo(() => {
    const values = pool.map((player) => Number(player.own))
      .filter((value, index) => Number.isFinite(value) && pool[index].own !== null && pool[index].own !== undefined)
      .sort((a, b) => a - b);
    return values.length ? values[Math.floor(values.length / 2)] : 0;
  }, [pool]);
  const xrOf = React.useCallback((player) => {
    const score = scoreForView(player);
    if (score === null || score === undefined) return null;
    return xrValue(score, player.own, medianOwnership);
  }, [scoreForView, medianOwnership]);

  /* What the last build reported about xR, for the badge. */
  const [xrReport, setXrReport] = React.useState(null);

  /* ORDER FIX. Each row of the eleven reads best first by that week's xPTS. It never changes who plays,
     the bench or the formation; it is how the row reads. Applied to every week after a build, and on
     demand from the ORDER FIX pill for the week on the pitch. */
  const ROW_RANK = { GKP: 0, DEF: 1, MID: 2, FWD: 3 };
  const orderedStarters = (ids, gw) => {
    const byId = new Map(squad.players.concat(pool).map((pl) => [Number(pl.fpl_id), pl]));
    return [...ids].map(Number).sort((a, b) => {
      const pa = byId.get(a), pb = byId.get(b);
      const row = (ROW_RANK[pa?.position] ?? 9) - (ROW_RANK[pb?.position] ?? 9);
      if (row !== 0) return row;
      const sa = model && pa ? Number(model.scoreForGw(pa, gw) ?? 0) : 0, sb = model && pb ? Number(model.scoreForGw(pb, gw) ?? 0) : 0;
      return sb - sa;
    });
  };
  const orderFixWeeks = (weeks) => {
    const out = {};
    for (const [key, week] of Object.entries(weeks || {})) {
      out[key] = week && Array.isArray(week.startingIds) && week.startingIds.length
        ? { ...week, startingIds: orderedStarters(week.startingIds, Number(key)) } : week;
    }
    return out;
  };
  const orderFix = () => {
    snapshot();
    if (hasWeeklyPlan && viewGw !== null) {
      setPlanWeeks((current) => ({ ...current, [String(viewGw)]: { ...current[String(viewGw)], startingIds: orderedStarters(current[String(viewGw)].startingIds, Number(viewGw)) } }));
    } else {
      /* No week plan: reorder the fifteen itself, starters best first within each row, bench after. */
      const starters = orderedStarters(squad.players.filter((pl) => pl.starting).map((pl) => pl.fpl_id), gwFrom);
      const byId = new Map(squad.players.map((pl) => [Number(pl.fpl_id), pl]));
      setSquad((s) => ({ ...s, players: [...starters.map((id) => byId.get(id)), ...s.players.filter((pl) => !pl.starting)] }));
    }
    say("Each row now reads best first by xPTS. Nothing else changed.");
  };

  const applyBuiltRange = (result) => {
    setXrReport(result && result.xr_applied ? result : null);
    const players = [...result.xi, ...result.bench];
    setSquad((current) => ({
      ...current,
      structure: result.formation,
      players,
      captain: result.captain,
      vice: result.vice,
    }));
    /* A build already picks each week's best eleven (what OPTIMISE XI does) and the solver's bench order;
       the rows are then put in reading order too, so the pitch is final the moment it lands. */
    setPlanWeeks((current) => orderFixWeeks(mergeWeeklyDecisions(current, result.weekly)));
  };
  /* The range in words, used on the button and in every message it produces, so the label always says
     which gameweeks the answer covers. */
  const rangeLabel = gwTo === gwFrom ? `GW${gwFrom}` : `GW${gwFrom}-GW${gwTo}`;

  const runRangeBuild = async (keep = [], { relaxStarts = false } = {}) => {
    /* MONEY RULES DESCRIBE HOW TO BUILD, NOT HOW TO LAY OUT.
     *
     * OPTIMISE XI keeps all fifteen and only arranges them. Sending the bench minimum and the goalkeeper
     * cap along with a fixed fifteen asks the solver to satisfy rules the fifteen may already break: two
     * keepers costing 11.0 against a 10.5 cap made the whole request infeasible, and the answer came
     * back as "HiGHS did not prove a global optimum" for a squad that was perfectly legal. When the
     * fifteen are fixed, the money rules do not apply. */
    const layoutOnly = keep.length === 15;

    /* Locks go to the solver as keep-in-squad only; nobody is forced to start. */
    const sendLocks = lockSplit.mustStart;
    const sendKeep = [...new Set([...keep, ...lockSplit.inSquad])];
    /* A player on the pitch wins over an exclusion. An exclusion set earlier against someone later picked
       by hand used to be sent alongside the keep list, and the solver rightly refused "required and
       excluded". The pitch is the current intent, so those exclusions are dropped here and in the list. */
    const sendIgnores = ignores.filter((id) => !sendKeep.includes(Number(id)) && !sendKeep.includes(id));
    if (sendIgnores.length !== ignores.length) setIgnores(sendIgnores);
    const chipSchedule = {};
    for (let gameweek = gwFrom; gameweek <= gwTo; gameweek += 1) {
      const chip = chipForGameweek(gameweek);
      if (chip) chipSchedule[gameweek] = chip;
    }
    if (solverAbort.current) solverAbort.current.abort();
    const controller = new AbortController();
    solverAbort.current = controller;
    return fetch("/api/exact-squad", {
      method: "POST",
      signal: controller.signal,
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        gw_from: gwFrom,
        gw_to: gwTo,
        budget: budgetCap,
        price_overrides: Object.fromEntries([...sellingById].map(([id, price]) => [String(id), price])),
        minimum_bench_spend: layoutOnly ? 0 : appliedMinimumBenchSpend,
        maximum_goalkeeper_spend: layoutOnly ? null : goalkeeperBudgetValue,
        xr: XR_ENABLED && Boolean(xrOn),
        chip_schedule: chipSchedule,
        locks: sendLocks,
        keep: sendKeep,
        ignores: sendIgnores,
        only_formation: formationLocked ? squad.structure : null,
        /* FILLING AROUND A HAND-PICKED SQUAD NEEDS CHEAP PLAYERS. The solver normally drops anyone unlikely
           to start, which is right for a fresh build and wrong when twelve players are already chosen and
           12.4 is left for three: every 4.0 goalkeeper and 3.9 defender is a non-starter by definition, so
           the pool had nobody affordable and the whole request came back "infeasible" with the kept
           players blamed. Their xPTS is already near zero, so letting them in changes nothing except
           making the fill possible. */
        minimum_start_probability: relaxStarts ? 0 : undefined,
      }),
    }).then((response) => response.json())
      .catch((error) => (error && error.name === "AbortError"
        ? { ok: false, cancelled: true, error: "Cancelled. Nothing changed." }
        : { ok: false, error: "The exact optimiser request failed." }))
      .finally(() => { if (solverAbort.current === controller) solverAbort.current = null; });
  };

  /* Infeasible because of the players kept or locked: try once more with the start filter off before
     giving up, and say what the solver said rather than nothing. */
  const buildWithFallback = async (keep) => {
    const first = await runRangeBuild(keep, { relaxStarts: keep.length > 0 });
    if (first.ok || first.cancelled || !first.infeasible) return first;
    const retry = await runRangeBuild(keep, { relaxStarts: true });
    if (retry.ok) return retry;
    return { ...retry, error: `${retry.error || first.error} Loosen the bench minimum, the keeper cap or a lock and try again.` };
  };

  /* OPTIMISE XI keeps the owned 15, but stores a different legal XI, formation and armbands for every GW. */
  /* ONE ACTION, NOT THREE.
   *
   * There used to be three: Build Squad on an empty squad, Fill Gaps on a partial one and Improve on a
   * full one, plus a separate Optimise XI. They all reached the same solver and the difference between
   * them was never visible in the label, so it was not obvious which one recalculated what. Optimise XI
   * only reshuffled the fifteen you already had, which the full solve does anyway as part of its answer.
   *
   * This is the whole thing now: take the gameweek range, the chips and the bench floor, and solve for
   * the best fifteen over that span. Locked players are carried through, so locking is how you say
   * "keep this one" rather than it being implied by whatever happened to be on the pitch. */
  /* OPTIMISE XI: THE FIFTEEN STAY, THE ELEVEN MOVE.
   *
   * BUILD BEST SQUAD replaces players. This does not: it keeps every one of the fifteen on the pitch and
   * asks the same solver for the best eleven, bench order, formation and armband in each week of the
   * range. The Squad page has had this for saved plans; a draft being shaped here needed it too, so a
   * squad you have hand-picked can be laid out properly without being rebuilt. */
  /* OPTIMISE WORKS ON A PART-FILLED SQUAD TOO. Every player on the pitch is kept; the solver fills the
     empty slots with the best players for the range and then lays out the eleven, bench, formation and
     armband for each week, exactly as it does for a full fifteen. Picking seven and pressing OPTIMISE is
     the same as locking seven and pressing BUILD, without having to lock anyone. */
  /* CAN THE GAPS BE AFFORDED AT ALL? Before asking the solver, price the cheapest legal player for each
     empty slot (right position, not excluded, club not already at three) against the money left. When
     the answer is no, say so in numbers: "2.6 left, the cheapest FWD is 4.5" is something you can act
     on; "infeasible" is not. */
  const cheapestFill = () => {
    const missing = Object.entries(RULES.composition)
      .map(([pos, quota]) => [pos, quota - squadCountPos(squad, pos)])
      .filter(([, n]) => n > 0);
    if (!missing.length) return null;
    const clubsFull = new Set(squad.players.map((p) => p.team_id).filter((t) => clubCount(squad, t) >= 3));
    const lines = [];
    let total = 0;
    for (const [pos, n] of missing) {
      const options = pool
        .filter((p) => p.position === pos && !ignores.includes(p.fpl_id) && !clubsFull.has(p.team_id)
          && !squad.players.some((x) => x.fpl_id === p.fpl_id))
        .map((p) => Number(p.price)).filter(Number.isFinite).sort((a, b) => a - b);
      if (options.length < n) return { ok: false, reason: `No ${POS_LABEL[pos]} left to pick after your exclusions.` };
      const cost = options.slice(0, n).reduce((a, b) => a + b, 0);
      total += cost;
      lines.push(`${n} ${POS_LABEL[pos]} from ${options[0].toFixed(1)}`);
    }
    const left = bankOf(squad);
    if (total > left + 1e-9) {
      return { ok: false, reason: `${left.toFixed(1)} left, but filling the gaps (${lines.join(", ")}) costs at least ${total.toFixed(1)}. Sell or swap someone first.` };
    }
    return { ok: true };
  };

  const doOptimiseXi = async () => {
    if (!ctx || !pool.length) return say("The player list is still loading. Try again in a moment.", true);
    if (!squad.players.length) return say("Pick at least one player, or use BUILD BEST SQUAD to start from nothing.", true);
    const affordable = cheapestFill();
    if (affordable && !affordable.ok) return say(affordable.reason, true);
    /* OPTIMISE NEVER DROPS ANYONE. Every player already on the pitch or bench stays, locked or not: the
       solver only fills empty slots and decides who starts each week. Replacing players is BUILD BEST
       SQUAD's job (where locks are what keep someone). */
    const kept = squad.players.length;
    const filling = 15 - kept;
    say(filling > 0 ? `Keeping all ${kept}, filling ${filling} and optimising ${rangeLabel}…` : `Keeping all fifteen, optimising who starts for ${rangeLabel}…`);
    const result = await buildWithFallback(squad.players.map((player) => Number(player.fpl_id)));
    if (!result.ok) return say(result.error, !result.cancelled);
    snapshot();
    applyBuiltRange(result);
    say(filling > 0
      ? `Filled ${filling} slot${filling === 1 ? "" : "s"} around your ${kept} and optimised ${rangeLabel}: ${fmtPts(Number(result.xp))} xP, ${result.cost.toFixed(1)} spent, ${result.formation} first week.`
      : `Optimised ${rangeLabel}: ${fmtPts(Number(result.xp))} xP with your fifteen, ${result.formation} first week.`);
  };

  const doRebuild = async () => {
    try {
      if (!ctx || !pool.length) return say("The player list is still loading. Try again in a moment.", true);
      say(`Building the best squad for ${rangeLabel}…`);
      const result = await buildWithFallback([]);
      if (!result.ok) return say(result.error, !result.cancelled);
      if (result.solver?.status !== "OPTIMAL" || result.solver?.optimality_proven !== true || result.solver?.mip_gap !== 0) return say("Global optimality was not proven.", true);
      snapshot();
      applyBuiltRange(result);
      const kept = locks.length ? ` ${locks.length} locked kept.` : "";
      say(`Best squad for ${rangeLabel}: ${fmtPts(result.xp)} xP, ${result.cost.toFixed(1)} spent, ${result.formation}.${kept}`);
    } catch (error) { say(`Build failed: ${error.message}`, true); }
  };


    const maybes = React.useMemo(() => pool.filter((p) => maybeIds.includes(p.fpl_id)), [pool, maybeIds]);
  const ignoredPlayers = React.useMemo(() => pool.filter((p) => ignores.includes(p.fpl_id)), [pool, ignores]);
  /* Excluded players leave the pick list; they live in the excluded section until brought back. */
  const candidatePool = React.useMemo(() => (ignores.length ? pool.filter((p) => !ignores.includes(p.fpl_id)) : pool), [pool, ignores]);
  const toggleMaybe = (p) => setMaybeIds((l) => (l.includes(p.fpl_id) ? l.filter((x) => x !== p.fpl_id) : [...l, p.fpl_id]));
  /* Excluding a player also takes him off the pitch there and then. An excluded player still standing in
     the squad was the confusing state: the solver would never pick him, but he kept his place until the
     next build. Un-excluding does not put him back; that is a deliberate pick, made from the list. */
  const toggleIgnore = (p) => {
    const excluding = !ignores.includes(p.fpl_id);
    setIgnores((l) => (l.includes(p.fpl_id) ? l.filter((x) => x !== p.fpl_id) : [...l, p.fpl_id]));
    if (excluding && squad.players.some((x) => x.fpl_id === p.fpl_id)) {
      snapshot();
      setSquad((s) => removePlayer(s, p.fpl_id));
      setLocks((l) => l.filter((x) => x !== p.fpl_id));
      setMenuFor(null);
      say(`${p.web_name} excluded and removed from the squad.`);
    }
  };
  const toggleLock = (p) => setLocks((l) => (l.includes(p.fpl_id) ? l.filter((x) => x !== p.fpl_id) : [...l, p.fpl_id]));
  const toggleStartLock = (p) => setStartLocks((l) => (l.includes(p.fpl_id) ? l.filter((x) => x !== p.fpl_id) : [...l, p.fpl_id]));

  const doAutoComplete = () => {
    if (!ctx) return;
    const before = squad.players.length;
    const next = autoComplete(squad, pool, ctx.scoreOf);
    setSquad(next);
    const added = next.players.length - before;
    say(added > 0 ? `${added} slot${added === 1 ? "" : "s"} filled.` : "Nothing left to fill.", added === 0);
  };

  // B-16: three GW1 variants, saved as drafts so they compare side by side on the same readouts.

  // Copy Analyst Payload: everything a model needs about this squad, as text, at no running cost.
  const copyPayload = async () => {
    if (!ctx || !model) return;
    const text = [
      payloadBrief(),
      buildPayload({
        squad, pool, scoreOf: ctx.scoreOf, metricName: metricName(model.gateOpen),
        evaluation, scores, oppOf, scale, gateOpen: model.gateOpen, fitted: FITTED,
      }),
      maybesBlock({ maybes, scoreOf: ctx.scoreOf }),
      alternativesBlock({ pool, scoreOf: ctx.scoreOf, squad }),
    ].filter(Boolean).join("\n\n");
    try {
      await navigator.clipboard.writeText(text);
      say("Payload copied. Paste it into your Claude project.");
    } catch {
      say("Could not reach the clipboard. Check the browser permission.", true);
    }
  };

  const saveDraft = async () => {
    // DECISIONS 6.15: no completeness requirement, no blocking validation. An empty draft saves.
    setSaving(true);
    const payload = {
      name: draftName || `${squad.structure} draft`,
      mode: "free",
      squad: {
        structure: squad.structure, captain: squad.captain, vice: squad.vice,
        // Saved with the draft so reopening it restores exactly what was excluded and shortlisted.
        ignores, maybeIds, locks, formationLocked,
        picks: squad.players.map((p) => ({ fpl_id: p.fpl_id, starting: p.starting, position: p.position })),
      },
      evalCache: evaluation ? { points: evaluation.points, risks: evaluation.risk.count, bank: evaluation.structure.bank } : null,
    };
    try {
      const r = await fetch("/api/drafts", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(payload) }).then((x) => x.json());
      if (!r.ok) throw new Error(r.error);
      setDraftName("");
      loadDrafts();
      const n = squad.players.length;
      say(n === RULES.size ? "Draft saved, squad complete." : `Draft saved with ${n} of ${RULES.size} picked.`);
    } catch (e) {
      say(e.message || "The draft could not be saved.", true);
    } finally {
      setSaving(false);
    }
  };



  const hydrate = React.useCallback((draft) => {
    const byId = new Map(pool.map((p) => [p.fpl_id, p]));
    const s = draft.squad || {};
    const players = (s.picks || [])
      .map((pick) => { const p = byId.get(pick.fpl_id); return p ? { ...p, starting: Boolean(pick.starting) } : null; })
      .filter(Boolean);
    return { structure: s.structure || "3-5-2", captain: s.captain ?? null, vice: s.vice ?? null, players,
      ignores: s.ignores || [], maybeIds: s.maybeIds || [], locks: s.locks || [], startLocks: s.startLocks || [], formationLocked: Boolean(s.formationLocked) };
  }, [pool]);

  const loadDraft = (draft) => {
    const s = hydrate(draft);
    const saved = ((draft.squad || {}).picks || []).length;
    if (saved > s.players.length) {
      // Silently returning a short squad is worse than saying what happened.
      say(`${saved - s.players.length} of ${saved} picks are no longer in the league and were dropped.`, true);
    }
    if (s.players.length !== ((draft.squad && draft.squad.picks) || []).length) say("Some players in that draft are no longer in the database.", true);
    setSquad({ structure: s.structure, captain: s.captain, vice: s.vice, players: s.players });
    setIgnores(s.ignores); setMaybeIds(s.maybeIds); setLocks(s.locks); setFormationLocked(s.formationLocked);
    setUndoState(null);
    say(`${draft.name} loaded onto the pitch.`);
  };


  if (err) return <ErrorCard onRetry={load} />;
  if (!core || !model || !ctx) {
    return (
      <div data-zeus-ui-version="core-restoration-v3" className="zeus-builder-workspace" style={{ gap: S.gap }}>
        <Skeleton h={560} /><Skeleton h={560} />
      </div>
    );
  }

  const slotPos = activeSlot;


  return (
    <div data-zeus-ui-version="core-restoration-v3" style={{ display: "flex", flexDirection: "column", gap: 12 }}>
      {/* ONE PANEL. The team first: TEAMS, the plan select and the one primary action, BUILD BEST SQUAD,
          taller and green. Then SAVE PLAN, OPTIMISE XI, UNDO and a More menu holding the plan name,
          duplicate, copy, clear and delete. Then the gameweek range, the chip gameweek and the chips,
          and a Limits toggle whose label reads the bench floor, the keeper cap, the budget and xR, so
          the limits can be read without opening them. Every control is unchanged and still mounted. */}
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
      <Panel label="Builder controls">
        <PanelRow ariaLabel="Team">
          <Button tone="white" onClick={() => setManagingTeams(true)} title="Open, rename, delete or copy any saved team">MANAGE TEAMS</Button>
          <Field label="Plan" grow className="zeus-field-plan">
            <Select value={planId ? String(planId) : (fromLive ? "live" : "")} id="builder-team" aria-label="Select saved draft"
              onChange={(e) => {
                const v = e.target.value;
                setFromLive(v === "live");
                if (v === "live") {
                  if (!livePlanRow) return;
                  /* Your official fifteen, as a fresh draft: same players, captain, bank and prices. */
                  /* With any changes already made for the coming week (a transfer, the eleven, the armband). */
                  openPlan({ ...liveTeamForWeek(livePlanRow, liveGw), id: "__live__", name: "", weeks: {} });
                  setPlanId(null); setPlanName(""); setAppliedTransfers([]);
                  say("My team loaded. Changes save as a new plan; your official team is never changed.");
                  return;
                }
                if (!v) { setPlanId(null); setPlanName(""); setAppliedTransfers([]); setPlanWeeks({}); setSquad(emptySquad("3-5-2")); setLocks([]); setStartLocks([]); setIgnores([]); setMaybeIds([]); say("New draft."); return; }
                openPlan(savedPlans.find((x) => String(x.id) === v));
              }}>
              <option value="">NEW DRAFT</option>
              {livePlanRow && Array.isArray(livePlanRow.base) && livePlanRow.base.length > 0 && (
                <option value="live">{livePlanRow.name || "My team"} · {livePlanRow.base.length}/{RULES.size}</option>
              )}
              {savedPlans.map((pl) => (
                <option key={pl.id} value={String(pl.id)}>
                  {pl.name} · {(pl.base || []).length}/{RULES.size}
                </option>
              ))}

            </Select>
          </Field>
          <Field label="Plan name" className="zeus-field-name zeus-field-wide">
            <TextInput value={planName || draftName} className="zeus-input-name"
              onChange={(e) => { setPlanName(e.target.value); setDraftName(e.target.value); }}
              placeholder="Name this plan" aria-label="Plan name"
              /* Enter saves. Typing a name and reaching for the mouse to press SAVE PLAN is two steps for
                 one intention; a text field that ends on Enter is what every hand expects. */
              onKeyDown={(event) => {
                if (event.key === "Enter" && !event.shiftKey && squad.players.length === 15) { event.preventDefault(); savePlan(); }
              }} />
          </Field>
          <Button tone="white" onClick={planFromMyTeam} disabled={!livePlanRow || !Array.isArray(livePlanRow.base) || !livePlanRow.base.length}
            title="Create a new saved plan copied from your official team" className="zeus-phone-wide">PLAN FROM MY TEAM</Button>
          <Button tone="green" hero wide className="zeus-push" onClick={doRebuild} data-zeus-feature="builder-solve-v4"
            icon={<Wand2 size={18} aria-hidden="true" />}
            title="Solves for the best fifteen across the selected gameweeks, using the chips and the bench floor set below. Locked players are kept.">
            BUILD BEST SQUAD · {rangeLabel}
          </Button>
        </PanelRow>

        <PanelRow ariaLabel="Builder actions">
          <Button tone="green" onClick={() => savePlan()} disabled={saving} icon={<Save size={18} aria-hidden="true" />}>
            {saving ? "SAVING" : "SAVE PLAN"}
          </Button>
          <Button tone="green" onClick={doOptimiseXi} data-zeus-feature="builder-optimise-xi-v1" disabled={!squad.players.length}
            title="Keeps everyone on the pitch, fills any empty slots, then picks the best eleven, bench order, formation and captain for every week in the range.">
            {squad.players.length < 15 ? "FILL & OPTIMISE" : "OPTIMISE XI"}
          </Button>
          <Button tone="white" onClick={undo} disabled={!undoState}>UNDO</Button>
          {/* Empties the pitch and bench but keeps the plan, its name, settings and exclusions, so the next
              build starts from nothing. UNDO brings the fifteen back. */}
          <Button tone="red" disabled={!squad.players.length}
            onClick={() => {
              snapshot(); setFromLive(false);
              setSquad(emptySquad(squad.structure || "3-5-2")); setPlanWeeks({}); setLocks([]); setStartLocks([]);
              say("Squad cleared. UNDO brings it back.");
            }}>CLEAR SQUAD</Button>
        </PanelRow>

        {(() => {
          const chipLabel = SQUAD_CHIPS.find((item) => item.key === activeChip)?.label || null;
          const row = (
            <PanelRow className="zeus-settings-row" ariaLabel="Builder settings">
              <GameweekRange from={gwFrom} to={gwTo} min={1} max={lastGw} live={liveGw} compact
                onChange={(a, b) => { const earlier = a < gwFrom; setRange(a, b); if (earlier) setViewGw(a); }}
                description="Player xPTS, Build Squad, Improve and Optimise XI all use this exact total." />
              <Field label="Chip gameweek" title="The gameweek the selected chip is played in.">
                <Select value={chipGw} className={gwSelectClass(chipGw, liveGw).trim() || undefined} onChange={(event) => setChipGw(Number(event.target.value))} aria-label="Chip gameweek">
                  {Array.from({ length: gwTo - gwFrom + 1 }, (_, index) => gwFrom + index).map((gameweek) => (
                    <option key={gameweek} value={gameweek} style={gwOptionStyle(gameweek, liveGw)}>{gwOptionLabel(gameweek, liveGw)}</option>
                  ))}
                </Select>
              </Field>
              {/* The Builder works on a squad that is not yet a saved plan, so there is no history of
                  played chips to read: usage stays null and every chip is offered. */}
              <Field label="Chip" wide>
                {/* A chip this draft plays in one week shows as used (struck through) when another week of the
                    same half is chosen, and active again on its own week. Read from the draft's weeks. */}
                <ChipControls compact stack={isMobile} chip={activeChip} onChange={toggleChip} gw={chipGw}
                  usage={chipUsage({ weeks: planWeeks }, chipGw, firstGw).usage} disabled={!squad.players.length} />
              </Field>
            </PanelRow>
          );
          if (!isMobile) return row;
          const summary = `GW${gwFrom}${gwTo === gwFrom ? "" : `-${gwTo}`}${chipLabel ? ` · ${chipLabel} GW${chipGw}` : ""}`;
          return (
            <Disclosure label="Gameweeks and chips" summary={summary} open={settingsOpen}
              onToggle={() => setSettingsOpen((value) => !value)} ariaLabel="Builder settings">
              {row}
            </Disclosure>
          );
        })()}

        {/* LIMITS. Used by Build Best Squad and the XI optimiser; folded because they are set once and
            read often, and the toggle's label reads them out. AUTO-BUILD &amp; XI OPTIMISER: the bench
            floor, the keeper cap and the budget are what the solver is told; manual picks are not
            changed until Build Best Squad is applied. */}
        <Disclosure label="Limits" open={limitsOpen} onToggle={() => setLimitsOpen((value) => !value)}
          ariaLabel="Auto-build limits"
          summary={[
            `Bench ${minimumBenchSpendEnabled ? `min £${benchBudgetValue.toFixed(1)}m` : "off"}`,
            `GK max ${goalkeeperBudgetValue !== null ? `£${Number(goalkeeperBudgetValue).toFixed(1)}m` : "none"}`,
            `Budget £${budgetCap.toFixed(1)}m`,
            XR_ENABLED ? `xR ${xrOn ? "on" : "off"}` : null,
          ].filter(Boolean).join(" · ")}>
          <PanelRow ariaLabel="Auto-build minimum bench spend"
            title={minimumBenchSpendEnabled
              ? `AUTO-BUILD & XI OPTIMISER is ON · Optional minimum total cost for the four bench players. Auto-build and XI optimisation require at least £${benchBudgetValue.toFixed(1)}m on the bench; spending more is allowed. Used by Build Best Squad, and it controls the optimised xPTS preview. Manual picks are not changed until you apply Build Best Squad.`
              : "AUTO-BUILD & XI OPTIMISER is OFF · Optional minimum total cost for the four bench players. Auto-build and XI optimisation use no custom minimum bench spend. Used by Build Best Squad, and it controls the optimised xPTS preview. Manual picks are not changed until you apply Build Best Squad."}>
            <Field label="Bench minimum" title="Minimum total cost of the four bench players, in millions.">
              <div className="zeus-pair zeus-pair-tight">
                <label className={`fb-press zeus-ctl zeus-btn zeus-btn-${minimumBenchSpendEnabled ? "blue" : "white"} zeus-bench-toggle-v2`}
                  htmlFor="bench-budget-on">
                  <input
                    id="bench-budget-on"
                    type="checkbox"
                    checked={minimumBenchSpendEnabled}
                    onChange={(event) => setMinimumBenchSpendEnabled(event.target.checked)}
                    aria-label="Apply minimum bench spend to auto-build and XI optimiser"
                    className="zeus-check"
                  />
                  <span className="zeus-btn-label">{minimumBenchSpendEnabled ? "ON" : "OFF"}</span>
                </label>
                <Stepper label="minimum bench spend" size="panel" disabled={!minimumBenchSpendEnabled}
                  onStep={(dir) => setBenchBudget(Math.max(0, Math.min(RULES.budget, Math.round(((Number(benchBudget) || 0) + dir * 0.5) * 10) / 10)))}>
                  <input
                    id="bench-budget"
                    type="number"
                    min="0"
                    max={RULES.budget}
                    step="0.5"
                    value={benchBudget}
                    disabled={!minimumBenchSpendEnabled}
                    aria-disabled={!minimumBenchSpendEnabled}
                    aria-label="Minimum bench spend in millions"
                    /* Interpreted when you leave the box, not on every keystroke, so a cleared field can
                       be typed into. */
                    onChange={(event) => setBenchBudget(event.target.value)}
                    onBlur={(event) => {
                      const value = Number(event.target.value);
                      if (!String(event.target.value).trim() || !Number.isFinite(value)) {
                        setBenchBudget(DEFAULT_MINIMUM_BENCH_SPEND);
                        return;
                      }
                      setBenchBudget(Math.max(0, Math.min(RULES.budget, value)));
                    }}
                    className="zeus-ctl zeus-input zeus-input-num zeus-bench-number"
                  />
                </Stepper>
              </div>
            </Field>

            <Field label="Goalkeepers max" title="Most the two goalkeepers may cost between them, in millions. Leave empty for no cap.">
              <Stepper label="goalkeeper cap" size="panel"
                onStep={(dir) => { const next = Math.round(((Number(goalkeeperBudget) || 0) + dir * 0.5) * 10) / 10; setGoalkeeperBudget(next > 0 ? String(next) : ""); }}>
                <input
                  id="goalkeeper-budget"
                  type="text"
                  inputMode="decimal"
                  placeholder="none"
                  value={goalkeeperBudget ?? ""}
                  aria-label="Goalkeeper cap in millions"
                  onChange={(event) => setGoalkeeperBudget(event.target.value)}
                  onBlur={(event) => {
                    const raw = String(event.target.value).trim();
                    if (!raw) { setGoalkeeperBudget(""); return; }
                    const value = Number(raw);
                    setGoalkeeperBudget(Number.isFinite(value) && value > 0 ? String(Math.round(value * 10) / 10) : "");
                  }}
                  className="zeus-ctl zeus-input zeus-input-num zeus-bench-number"
                />
              </Stepper>
            </Field>

            {/* BUDGET: the total cap. Shows the real money; type or nudge to override, clear to go back. */}
            <Field label="Budget" title="Your total team budget. Real money by default (bank plus the selling value of your fifteen); set your own figure to plan with more or less. Clear the box to go back to the real figure.">
              <Stepper label="team budget" size="panel" onStep={(dir) => setBudgetOverride(Math.round((budgetCap + dir * 0.1) * 10) / 10)}>
                <input id="budget-cap" type="text" inputMode="decimal" placeholder={autoBudgetCap.toFixed(1)}
                  value={budgetOverride === null ? "" : String(budgetOverride)}
                  aria-label="Team budget in millions"
                  onChange={(e) => setBudgetOverride(e.target.value)}
                  onBlur={(e) => { const v = Number(e.target.value); setBudgetOverride(Number.isFinite(v) && v > 0 ? Math.round(v * 10) / 10 : null); }}
                  className="zeus-ctl zeus-input zeus-input-num zeus-bench-number" />
              </Stepper>
            </Field>

            {XR_ENABLED && (
              <Field label="Rank movement" title="Optimise for rank movement: within a fixed window of the best points total, prefer players fewer managers own.">
                <label htmlFor="xr-toggle" className={`fb-press zeus-ctl zeus-btn zeus-btn-${xrOn ? "blue" : "white"}`}>
                  <input id="xr-toggle" type="checkbox" checked={Boolean(xrOn)} onChange={(event) => setXrOn(event.target.checked)}
                    aria-label="Optimise for rank movement (xR)" className="zeus-check" />
                  <span className="zeus-btn-label">xR {xrOn ? "ON" : "OFF"}</span>
                </label>
              </Field>
            )}
          </PanelRow>
        </Disclosure>
        {/* The extra actions, folded like "Gameweeks and chips" and directly under it. */}
        <Menu label="More" ariaLabel="More builder actions" items={[
          { key: "duplicate", label: "DUPLICATE", tone: "yellow", onClick: duplicatePlan, disabled: saving || !squad.players.length,
            title: "Saves everything on screen as a new draft, leaving the one you opened untouched." },
          { key: "copy", label: "COPY PAYLOAD", tone: "white", onClick: copyPayload },
          /* CLEAR STARTS A NEW DRAFT. It forgets which plan this was, the exclusions and the shortlist,
             so the next save creates a fresh plan and a new squad starts with every player available. */
          { key: "clear", label: "CLEAR ALL", tone: "red", disabled: !squad.players.length && !ignores.length,
            onClick: () => {
              snapshot(); setFromLive(false);
              setSquad(emptySquad(squad.structure || "3-5-2")); setPlanWeeks({}); setLocks([]); setStartLocks([]);
              setIgnores([]); setMaybeIds([]);
              setPlanId(null); setPlanName(""); setAppliedTransfers([]); setDraftName(""); setXrReport(null);
              say("Cleared. This is a new draft with nobody excluded; name it and save when ready.");
            } },
          { key: "delete", label: "DELETE TEAM", tone: "red", hidden: !planId,
            onClick: () => setDeleteTeam(savedPlans.find((x) => String(x.id) === String(planId)) || null) },
        ]} />
      </Panel>
      </div>

      {/* The week-by-week breakdown the Squad page has always shown. The Builder produced exactly the same
          range result and then printed only its total, so a squad built across seven gameweeks reported one
          number and kept the seven behind it to itself. Same component, same data, so the two pages cannot
          describe the same plan differently. */}

        <div className="zeus-builder-workspace" style={{ gap: S.gap, alignItems: "start" }}>
          <div style={{ display: "flex", flexDirection: "column", gap: S.gap }}>
            {(

              <>
                {replacing && (
                  <Notice tone="active" label="Swap in progress"
                    action={<NoticeButton onClick={() => setReplacing(null)} label="Cancel the swap">CANCEL</NoticeButton>}>
                    Swapping {replacing.web_name}. Pick an outlined player, an empty slot, or anyone from the list below.
                  </Notice>
                )}
                {/* Excluded players belong with the controls: behind OPEN on desktop, always shown on a phone. */}
                <div style={{ display: (!isMobile && !controlsOpen) ? "none" : undefined }}>
                  <ShortlistPanel maybes={maybes} ignored={ignoredPlayers} xpOf={xpOf}
                    onRemoveMaybe={toggleMaybe} onRemoveIgnore={toggleIgnore}
                    onClearIgnored={() => { snapshot(); setIgnores([]); say("Nobody is excluded from the auto-build now."); }} />
                  {/* The same CLOSE at the bottom of the open controls, so the whole block folds from here too
                      without scrolling back up. */}
                  {!isMobile && (
                    <div style={{ display: "flex", justifyContent: "center", margin: "6px 0 12px" }}>
                      <button type="button" onClick={() => setControlsOpen(false)} className="fb-press zeus-controls-toggle"
                        style={{ height: S.ctrl, padding: "0 28px", minWidth: 180, borderRadius: S.radiusSm, background: T.plate, border: `1px solid ${T.line}`, ...lang(15, 700, "#FFFFFF"),
                          display: "inline-flex", alignItems: "center", justifyContent: "center", gap: S.gapSm }}>
                        CLOSE <span aria-hidden="true" style={{ display: "inline-block", transform: "rotate(180deg)" }}>⌄</span>
                      </button>
                    </div>
                  )}
                </div>
                {/* The week being viewed, and how to move through them. Only shown once a build has
                    produced weekly lineups, because before that there is one squad and nothing to step
                    through. */}
                {XR_ENABLED && xrOn && xrReport && xrReport.xr_applied && (
                  <div style={{ display: "flex", justifyContent: "center", marginBottom: 10 }}>
                    <span style={{ display: "inline-flex", flexDirection: "column", alignItems: "center", gap: 2,
                      padding: "8px 14px", borderRadius: S.radiusSm, background: T.plate,
                      border: `1px solid ${T.xr}` }}>
                      <span style={{ ...lang(12.5, 700, T.xr) }}>xR applied · b {xrReport.xr_b} · window {xrReport.xr_window}</span>
                      <span style={{ ...lang(12, 600) }}>
                        {Number(xrReport.xpts_achieved).toFixed(2)} xPTS · −{Number(xrReport.xpts_given_up).toFixed(2)} vs max
                        {xrReport.avg_ownership !== null && xrReport.avg_ownership !== undefined ? ` · ${Number(xrReport.avg_ownership).toFixed(1)}% owned` : ""}
                      </span>
                    </span>
                  </div>
                )}
                {hasWeeklyPlan && isMobile && (
                  <GameweekStepper gw={viewGw} from={gwFrom} to={gwTo} live={liveGw} onChange={setViewGw}
                    note="Eleven, bench order and armband for this week. Saving keeps every week."
                    className="zeus-gw-view" />
                )}

                <BuilderPitch captainMultiplier={plateCaptainMultiplier} locks={locks} startLocks={startLocks} fill
                  /* The pill reads "spend of cap" against the real cap, not a flat 100.0. */
                  bank={bankOf(squad)}
                  /* THE RANGE TOTAL, BACK ON THE PITCH.
                     The week-by-week breakdown that used to sit under the pitch went because it repeated
                     the stepper. Its one figure that did not repeat anything, the total across the whole
                     range, went with it and should not have. It sits in the corner now, beside the budget,
                     so "what does this squad score over GW6-11" is one glance again. */
                  /* THE WEEK ON THE PITCH, NOT THE RANGE. The pitch shows one gameweek at a time, so its
                     figure is that gameweek's xPTS. The range total already has its own box above;
                     repeating it beside a single week's eleven implied that eleven scored 378 points. */
                  cornerPills={(() => {
                    const pill = (label, figure, colour) => (
                      <span key={label} style={{ display: "flex", alignItems: "center", gap: 6, background: T.pill,
                        border: `1px solid ${T.line}`, borderRadius: S.radiusSm, padding: "0 10px", height: S.ctrlSm }}>
                        <span style={{ ...lang(13, 700) }}>{label}</span>
                        <span style={val(15, colour)}>{figure}</span>
                      </span>
                    );
                    const left = bankOf(squad);
                    /* The budget left lives here, under the spend and the week's xPTS, in the same pill as
                       its neighbours. It was a fixed yellow box in the page corner, which was loud and far
                       from the squad it described. */
                    const pills = [pill(left < 0 ? "Over budget" : "Budget left", Math.abs(left).toFixed(1), T.tag)];
                    if (squad.players.length === 15) {
                      const week = selectedRange?.ok
                        ? (selectedRange.weekly || []).find((row) => Number(row.gw) === Number(pitchWeek))
                        : null;
                      const figure = week ? Number(week.net_xpts ?? week.gross_xpts) : null;
                      if (Number.isFinite(figure)) pills.unshift(pill(`GW${pitchWeek} xPTS`, fmtPts(figure), T.xp));
                    }
                    pills.push(
                      <button key="orderfix" type="button" onClick={orderFix} className="fb-press zeus-order-fix"
                        title="Orders each row of the eleven best first by xPTS. The bench, the formation and the projection are untouched."
                        style={{ background: T.pill, border: `1px solid ${T.line}`, borderRadius: S.radiusSm, padding: "0 10px", height: S.ctrlSm, ...lang(12, 700) }}>
                        ORDER FIX
                      </button>,
                    );
                    /* The week being viewed sits right under ORDER FIX on desktop, a touch smaller than the
                       pills, instead of in a bar above the pitch. */
                    if (hasWeeklyPlan && !isMobile) pills.push(
                      <div key="week" className="zeus-week-team">
                        <GameweekStepper gw={viewGw} from={gwFrom} to={gwTo} live={liveGw} onChange={setViewGw} className="zeus-gw-stepper" />
                      </div>,
                    );
                    return <>{pills}</>;
                  })()}
                  /* The order the solver chose for this week. Without it the pitch falls back to its own
                     automatic sort, so the bench shown was not the bench that would be saved. */
                  benchOrder={hasWeeklyPlan && weekPlan ? weekPlan.benchOrder : null}
                  xrOf={XR_ENABLED && xrOn ? xrOf : null}
                  structures={STRUCTURES} onStructure={setStructure}
                  shapeLocked={formationLocked} onShapeLock={() => setFormationLocked((v) => !v)} xpTotal={selectedTotal} squad={viewSquad} scoreOf={scoreForView} metricName={metricName(model.gateOpen)} oppOf={oppOf} scale={scale}
                  activeSlot={slotPos}
                  onSlotClick={setActiveSlot}
                  onOpenPlayer={(p) => {
                    if (!replacing) return setMenuFor(p);
                    if (p.fpl_id === replacing.fpl_id) return setReplacing(null);
                    if (Boolean(p.starting) === Boolean(replacing.starting)) return;
                    snapshot();
                    if (swap(replacing, p)) say(`${p.web_name} and ${replacing.web_name} swapped.`);
                    setReplacing(null);
                  }}
                  selectedId={replacing ? replacing.fpl_id : (menuFor ? menuFor.fpl_id : null)}
                  swapTargets={replacing
                    ? viewSquad.players.filter((x) => Boolean(x.starting) !== Boolean(replacing.starting)).map((x) => x.fpl_id)
                    : []} />

                {/* No score strip under the pitch: the xPTS pills on the pitch already carry the totals. */}

                {/* Always present. Clicking an empty slot narrows it to that position; otherwise it shows
                    everyone, which is what "the full player selection underneath" means. */}
                  <Candidates pos={replacing ? replacing.position : (slotPos || "ANY")} pool={candidatePool} bankOf={bankOf} squad={squad} scoreOf={xpOverHorizon} bandOf={ctx.bandOf}
                    gateOpen={model.gateOpen} onAdd={add} onExclude={toggleIgnore} max={maxScore} oppOf={oppOf} scale={scale} xpOf={xpOf} run5Of={run5Of}
                    gwFrom={gwFrom} gwTo={gwTo} firstGw={firstGw} maxGw={lastGw}
                    xpRange={xpOverHorizon} showGameweekRange={false}
                    clubs={core ? Object.values(core.teamById).sort((a,b)=>(a.name||"").localeCompare(b.name||"")) : []} />
              </>
            )}
          </div>

          {/* The Checks panel (captain, risk, budget, shape) is gone: it repeated what the pitch pills and
              the breakdown already say and crowded the page. */}
        </div>
      <ConfirmDialog open={Boolean(deleteTeam)} title={`Delete ${deleteTeam ? deleteTeam.name : ""}?`}
        body="This removes the team for good. Your live team is not affected."
        onCancel={() => setDeleteTeam(null)}
        onConfirm={async () => {
          const target = deleteTeam; setDeleteTeam(null);
          if (target && await teamAction("delete", target)) {
            if (String(target.id) === String(planId)) { setPlanId(null); setPlanName(""); setAppliedTransfers([]); setDraftName(""); }
            say(`${target.name} deleted.`);
          }
        }} />
      {managingTeams && (
        <div role="dialog" aria-modal="true" aria-label="Teams"
          onClick={(event) => { if (event.target === event.currentTarget) setManagingTeams(false); }}
          style={{ position: "fixed", inset: 0, zIndex: 70, background: "rgba(0,0,0,0.7)", display: "flex",
            alignItems: "center", justifyContent: "center", padding: 16 }}>
          <div style={{ width: "min(560px, 100%)", maxHeight: "86vh", overflowY: "auto", background: T.card,
            border: `1px solid ${T.line}`, borderRadius: S.radius, padding: 16, display: "flex", flexDirection: "column", gap: 12 }}>
            <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between" }}>
              <span style={lang(18, 700)}>Teams</span>
              <button type="button" onClick={() => setManagingTeams(false)} className="fb-press" aria-label="Close teams"
                style={{ width: S.ctrl, height: S.ctrl, borderRadius: S.radiusSm, background: T.plate, border: `1px solid ${T.line}`, ...lang(16, 700) }}>×</button>
            </div>
            {savedPlans.length === 0 && <span style={lang(14, 600)}>No saved teams yet. Build one, then save it.</span>}
            {savedPlans.map((pl) => {
              const open = String(pl.id) === String(planId);
              return (
                <div key={pl.id} style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap", padding: 12,
                  borderRadius: S.radiusSm, background: T.plate, border: `1px solid ${open ? T.tag : T.line}` }}>
                  <span style={{ flex: "1 1 160px", minWidth: 0, display: "flex", flexDirection: "column", gap: 2 }}>
                    <span style={lang(15, 700)}>{pl.name}</span>
                    <span style={lang(12, 600)}>{(pl.base || []).length}/{RULES.size} players{pl.is_active ? " · active" : ""}{open ? " · open now" : ""}</span>
                  </span>
                  <button type="button" onClick={() => { openPlan(pl); setManagingTeams(false); }} className="fb-press"
                    style={{ height: S.ctrl, padding: "0 12px", borderRadius: S.radiusSm, background: T.green, border: "none", ...lang(13, 700, "var(--on-green)") }}>OPEN</button>
                  <button type="button" onClick={async () => {
                    const name = window.prompt("Rename this team", pl.name);
                    if (name === null || !name.trim() || name.trim() === pl.name) return;
                    if (await teamAction("rename", pl, { name: name.trim() })) { if (open) { setPlanName(name.trim()); setDraftName(name.trim()); } say(`Renamed to ${name.trim()}.`); }
                  }} className="fb-press"
                    style={{ height: S.ctrl, padding: "0 12px", borderRadius: S.radiusSm, background: T.tag, border: "none", ...lang(13, 700, T.onTag) }}>RENAME</button>
                  {!pl.is_active && (
                    <button type="button" onClick={async () => { if (await teamAction("activate", pl)) say(`${pl.name} is the active team.`); }} className="fb-press"
                      style={{ height: S.ctrl, padding: "0 12px", borderRadius: S.radiusSm, background: T.card, border: `1px solid ${T.line}`, ...lang(13, 700) }}>MAKE ACTIVE</button>
                  )}
                  <button type="button" onClick={() => setDeleteTeam(pl)} className="fb-press"
                    style={{ height: S.ctrl, padding: "0 12px", borderRadius: S.radiusSm, background: T.danger, border: "none", ...lang(13, 700, T.onDanger) }}>DELETE</button>
                </div>
              );
            })}
          </div>
        </div>
      )}
      {menuFor && (
        <div onClick={() => setMenuFor(null)} style={{ position: "fixed", inset: 0, zIndex: 50, display: "flex", alignItems: "center", justifyContent: "center", padding: 16, background: "rgba(6,0,10,0.62)" }}>
          <div onClick={(e) => e.stopPropagation()} className="zeus-player-modal" style={{ background: T.row, border: `1px solid ${T.line}`, borderRadius: S.radius, padding: 20, width: 420, maxWidth: "100%", maxHeight: "88vh", overflowY: "auto", display: "flex", flexDirection: "column", gap: S.gapSm }}>
            <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between" }}>
              <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
                <Kit team={menuFor.team} size={26} />
                <div>
                  <div style={lang(18, 700)}>{menuFor.web_name}</div>
                  <div style={{ marginTop: 3, ...code(13) }}>{menuFor.team} · {POS_LABEL[menuFor.position]}</div>
                  {/* BOUGHT AT, for a player in the squad: what you paid. Sets his selling price. */}
                  {squad.players.some((p) => Number(p.fpl_id) === Number(menuFor.fpl_id)) && (() => {
                    const id = Number(menuFor.fpl_id);
                    const now = Number(menuFor.nowPrice ?? menuFor.price);
                    const paid = Number.isFinite(Number(boughtAt[id])) ? Number(boughtAt[id]) : null;
                    const set = (v) => setBoughtAt((cur) => { const next = { ...cur }; if (v === null) delete next[id]; else next[id] = Math.round(v * 10) / 10; return next; });
                    return (
                      <div style={{ marginTop: 6, display: "flex", alignItems: "center", gap: 6, flexWrap: "wrap" }}>
                        <span style={code(12)} title="What you paid for him. Leave blank to use today's price or the official figure.">BOUGHT AT</span>
                        <Stepper label="bought at" onStep={(dir) => set(Math.max(3.5, (paid ?? now) + dir * 0.1))}>
                          <span style={{ minWidth: 44, textAlign: "center", ...val(14) }}>{(paid ?? now).toFixed(1)}</span>
                        </Stepper>
                        {paid !== null && (
                          <button type="button" onClick={() => set(null)} className="fb-press"
                            style={{ height: S.ctrlSm, padding: "0 10px", borderRadius: S.radiusXs, background: T.plate, border: `1px solid ${T.line}`, ...lang(12, 700) }}>RESET</button>
                        )}
                      </div>
                    );
                  })()}
                  {/* Ownership and points so far: the two numbers you weigh a player by at a glance. */}
                  <div style={{ marginTop: 3, ...lang(13, 700) }}>
                    {Number.isFinite(Number(menuFor.own)) ? `${Number(menuFor.own).toFixed(1)}%` : "0.0%"}
                    {" • "}
                    {(() => { const row = SEASON_ACTUALS_BY_ID.get(Number(menuFor.fpl_id)); return row && Number.isFinite(Number(row.total_points)) ? `${row.total_points} points` : "no points yet"; })()}
                  </div>
                </div>
              </div>
              <button onClick={() => setMenuFor(null)} className="fb-press" aria-label="Close" style={{ width: S.ctrl, height: S.ctrl, borderRadius: S.radius, border: `1px solid ${T.line}`, display: "flex", alignItems: "center", justifyContent: "center" }}>
                <X size={15} color="var(--ink)" />
              </button>
            </div>
            <FixtureRun fixtures={nextFixtures(core.fixtures, core.teamById, menuFor.team_id, 5)} scale={scale} n={5}
              xpOf={(gw) => model.scoreForGw(menuFor, gw)} />
            <ForecastBreakdown player={menuFor} model={model} gw={showsOneWeek ? viewGw : gwFrom} />
            <button onClick={() => { setSquad((s) => ({ ...s, captain: menuFor.fpl_id, vice: s.vice === menuFor.fpl_id ? null : s.vice })); setMenuFor(null); say(`${menuFor.web_name} is captain.`); }}
              className="fb-press" style={{ height: S.btn, borderRadius: S.radiusSm, background: T.tag, ...lang(14.5, 700, T.onTag) }}>
              MAKE CAPTAIN
            </button>
            <button onClick={() => { setSquad((s) => ({ ...s, vice: menuFor.fpl_id, captain: s.captain === menuFor.fpl_id ? null : s.captain })); setMenuFor(null); say(`${menuFor.web_name} is vice.`); }}
              className="fb-press" style={{ height: S.btn, borderRadius: S.radiusSm, background: T.card, border: `1px solid ${T.line}`, ...lang(14.5, 700) }}>
              MAKE VICE
            </button>
                <button onClick={() => { setReplacing(menuFor); setMenuFor(null); }} className="fb-press"
              style={{ height: S.btn, borderRadius: S.radiusSm, background: T.card, border: `1px solid ${T.line}`,
            ...lang(14.5, 700) }}>
              SWAP
            </button>
            <a href={`/player/${menuFor.fpl_id}`}
              style={{ display: "flex", alignItems: "center", justifyContent: "center", height: S.ctrl,
                padding: "0 16px", borderRadius: S.radiusSm, background: T.plate, textDecoration: "none",
                ...lang(13.5, 700) }}>
              PLAYER PAGE
            </a>
            <button onClick={() => { snapshot(); toggleLock(menuFor); setMenuFor(null);
                say(locks.includes(menuFor.fpl_id) ? `${menuFor.web_name} unlocked.` : `${menuFor.web_name} locked into the squad.`); }}
              className="fb-press"
              style={{ height: S.btn, borderRadius: S.radiusSm,
                background: locks.includes(menuFor.fpl_id) ? T.lock : T.card,
                border: `1px solid ${locks.includes(menuFor.fpl_id) ? T.lock : T.line}`,
                ...lang(14.5, 700, locks.includes(menuFor.fpl_id) ? "#0D0014" : undefined) }}>
              {locks.includes(menuFor.fpl_id) ? "UNLOCK" : "LOCK INTO SQUAD"}
            </button>
            <button onClick={() => { snapshot(); toggleStartLock(menuFor); if (!startLocks.includes(menuFor.fpl_id) && !locks.includes(menuFor.fpl_id)) toggleLock(menuFor); setMenuFor(null); }} className="fb-press"
              title="Starts every week in every build and layout; also keeps him in the fifteen"
              style={{ height: S.btn, borderRadius: S.radiusSm, background: startLocks.includes(menuFor.fpl_id) ? "#FFFFFF" : T.tag, border: "none", ...lang(14, 700, "#000000") }}>
              {startLocks.includes(menuFor.fpl_id) ? "UNLOCK FROM XI" : "LOCK INTO XI"}
            </button>
            <button onClick={() => { toggleMaybe(menuFor); setMenuFor(null); }} className="fb-press"
              style={{ height: S.btn, borderRadius: S.radiusSm, background: T.card, border: `1px solid ${maybeIds.includes(menuFor.fpl_id) ? T.cyan : T.line}`, ...lang(14.5, 700) }}>
              {maybeIds.includes(menuFor.fpl_id) ? "REMOVE FROM SHORTLIST" : "ADD TO SHORTLIST"}
            </button>
            <button onClick={() => { toggleIgnore(menuFor); setMenuFor(null); }} className="fb-press"
              style={{ height: S.btn, borderRadius: S.radiusSm, background: ignores.includes(menuFor.fpl_id) ? T.pink : T.card,
                border: `1px solid ${ignores.includes(menuFor.fpl_id) ? T.pink : T.line}`, ...lang(14.5, 700) }}>
              {ignores.includes(menuFor.fpl_id) ? "STOP IGNORING" : "IGNORE IN AUTO-BUILD"}
            </button>
            <button onClick={() => remove(menuFor)} className="fb-press"
              style={{ height: S.btn, borderRadius: S.radiusSm, background: T.pinkSoft, ...lang(14.5, 700, T.pink) }}>
              REMOVE FROM SQUAD
            </button>
          </div>
        </div>
      )}

      <Toast toast={toast} onCancel={toast && toast.onCancel} />
    </div>
  );
}
