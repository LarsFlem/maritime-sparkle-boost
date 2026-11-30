import { useState, useEffect, useRef, useMemo, useCallback, Suspense } from "react";
import { Radio } from "lucide-react";
import { useLanguage } from "@/contexts/LanguageContext";
import Navbar from "@/components/Navbar";
import HMIPanel from "@/components/hmi/HMIPanel";
import StatusIndicator from "@/components/hmi/StatusIndicator";
import CraneChallenge from "@/components/live-demo/CraneChallenge";
import CraneSticks from "@/components/live-demo/CraneSticks";
import { useCraneControls } from "@/components/live-demo/useCraneControls";
import {
  addToBoard, clearBoard, loadBoard, loadName, saveName, loadGhostPref, saveGhostPref, beatThePlc,
  PENALTY_S, type LeaderboardEntry,
} from "@/components/live-demo/craneLeaderboard";
import {
  readRival, challengeUrl, linkedInShareUrl, shareOrCopy, downloadResultCard,
} from "@/components/live-demo/craneShare";
import { lazyWithReload } from "@/lib/lazyWithReload";
import logoUrl from "@/assets/maritime-automation-logo.png";
import CraneSequencePanel, { CraneMode, SequenceStep } from "@/components/live-demo/CraneSequencePanel";
import CraneTelemetry from "@/components/live-demo/CraneTelemetry";
import CraneTrend, { TrendPoint } from "@/components/live-demo/CraneTrend";
import CraneAlarms, { CraneAlarm } from "@/components/live-demo/CraneAlarms";
import CraneExplainer from "@/components/live-demo/CraneExplainer";
import CranePlcView from "@/components/live-demo/CranePlcView";
import DemoPagerNav from "@/components/DemoPagerNav";
import {
  swlAt, pointIn,
  SLEW_MIN, SLEW_MAX, MAIN_MIN, MAIN_MAX, JIB_MIN, JIB_MAX, WIRE_MIN, WIRE_MAX,
  SWL_RATED_T, PICKUP_SPOT, LANDING_SPOT, PICKUP_ZONE, LANDING_ZONE,
} from "@/components/live-demo/craneModel";
import {
  stepSim, makeSimState, hookStatus, randomSpawn, simulateAutoFrom,
  TICK_MS, INIT, TIP0, NO_STICK, type SimState, type CargoState, type StickInput, type GhostFrame,
} from "@/components/live-demo/craneSim";

const TREND_WINDOW_S = 60;
const TREND_CAPACITY = (TREND_WINDOW_S * 1000) / TICK_MS;

const formatClock = (ms: number) => {
  const d = new Date(ms);
  return `${d.getHours().toString().padStart(2, "0")}:${d.getMinutes().toString().padStart(2, "0")}:${d.getSeconds().toString().padStart(2, "0")}`;
};

// The 3D view pulls in three.js, so it loads on demand. Browsers without WebGL
// keep the flat side view.
const CraneScene3D = lazyWithReload(() => import("@/components/live-demo/CraneScene3D"));
const hasWebGL = () => {
  try {
    const c = document.createElement("canvas");
    return !!(c.getContext("webgl2") || c.getContext("webgl"));
  } catch {
    return false;
  }
};

const STEP_IDS = ["position", "lower", "connect", "hoist", "slewBarge", "land", "release"] as const;

const LiveDemo = () => {
  const { t } = useLanguage();

  const stateRef = useRef<SimState>(makeSimState());

  const [webgl] = useState(hasWebGL);
  const [mode, setMode] = useState<CraneMode>("auto");
  const [running, setRunning] = useState(false);
  const [eStop, setEStop] = useState(false);
  const [cmdSlew, setCmdSlew] = useState(INIT.slew);
  const [cmdMain, setCmdMain] = useState(INIT.main);
  const [cmdJib, setCmdJib] = useState(INIT.jib);
  const [cmdWire, setCmdWire] = useState(INIT.wire);
  const cmdRef = useRef({ ...INIT });
  useEffect(() => { cmdRef.current = { slew: cmdSlew, main: cmdMain, jib: cmdJib, wire: cmdWire }; },
    [cmdSlew, cmdMain, cmdJib, cmdWire]);

  const [render, setRender] = useState(() => ({
    slew: INIT.slew, main: INIT.main, jib: INIT.jib, wire: INIT.wire,
    swayDeg: 0, swaySideDeg: 0, deflectDeg: 0, hookLoadT: 0,
    cargoState: "deck" as CargoState,
    cargoU: PICKUP_SPOT.u, cargoV: PICKUP_SPOT.v, cargoZ: 0,
    hookU: 0, hookV: 0,
    canAttach: false, canRelease: false, resting: false, inZone: false, overZone: false,
    runActive: false, runElapsed: 0, runHits: 0, impactAge: 99, splashAge: 99,
    windKt: 18, hydraulicBar: 195,
    outreach: 0, hookZ: 0, swl: SWL_RATED_T,
    autoStep: 0, stepProgress: 0, cycles: 0, waterPhase: 0,
    cmdRawSlew: INIT.slew, cmdSmSlew: INIT.slew,
    momTrip: false, shaperDelay: 0,
    stick: NO_STICK as StickInput,
  }));

  const [trend, setTrend] = useState<TrendPoint[]>(() => {
    const now = Date.now();
    return Array.from({ length: TREND_CAPACITY }, (_, i) => ({
      t: now - (TREND_CAPACITY - 1 - i) * TICK_MS, load: null, sway: null, swaySide: null,
    }));
  });

  const alarmStartRef = useRef<Record<string, number>>({});
  // Joystick reader; set once the controls hook below is set up.
  const readSticksRef = useRef<() => StickInput>(() => NO_STICK);

  // --- Sim loop ---
  useEffect(() => {
    const interval = setInterval(() => {
      const s = stateRef.current;
      const stick = readSticksRef.current();
      const stickMoved = stick.slew !== 0 || stick.hoist !== 0 || stick.main !== 0 || stick.knuckle !== 0;
      // Moving a lever is enough to get going; no need to find the Start button first.
      if (stickMoved && !running && !eStop && mode !== "auto") setRunning(true);
      const { rawSlew, stepProgress, shapingActive, halfPeriod, deflectDeg, fk, cmd } =
        stepSim(s, { mode, running, eStop, cmd: cmdRef.current, stick });
      if (cmd) {
        // The levers moved the commands: keep the sliders in step.
        cmdRef.current = cmd;
        setCmdSlew(cmd.slew); setCmdMain(cmd.main); setCmdJib(cmd.jib); setCmdWire(cmd.wire);
      }

      // 10. Mirror to render state
      const swayDeg = (s.swayRad * 180) / Math.PI;
      const swaySideDeg = (s.swaySideRad * 180) / Math.PI;
      const hs = hookStatus(s);
      const hookZ = hs.z;
      setRender({
        slew: s.slew, main: s.main, jib: s.jib, wire: s.wire,
        swayDeg, swaySideDeg, deflectDeg, hookLoadT: s.hookLoadT,
        cargoState: s.cargoState,
        cargoU: s.cargoU, cargoV: s.cargoV, cargoZ: s.cargoZ,
        hookU: hs.u, hookV: hs.v,
        canAttach: hs.canAttach, canRelease: hs.canRelease, resting: hs.resting,
        inZone: hs.inZone, overZone: hs.overZone,
        runActive: s.run.active, runElapsed: s.run.active ? s.simT - s.run.t0 : 0, runHits: s.run.hits,
        impactAge: s.simT - s.impactT, splashAge: s.simT - s.splashT,
        windKt: s.windKt, hydraulicBar: s.hydraulicBar,
        outreach: fk.tx, hookZ, swl: swlAt(fk.tx),
        autoStep: s.autoStep, stepProgress, cycles: s.autoCycleCount,
        waterPhase: s.waterPhase,
        cmdRawSlew: rawSlew, cmdSmSlew: s.smSlew,
        stick,
        momTrip: s.momTrip, shaperDelay: shapingActive ? halfPeriod : 0,
      });

      // 11. Trend
      const now = Date.now();
      setTrend((prev) => {
        const next = [...prev, {
          t: now,
          load: parseFloat(s.hookLoadT.toFixed(2)),
          sway: parseFloat(swayDeg.toFixed(2)),
          swaySide: parseFloat(swaySideDeg.toFixed(2)),
        }];
        const cutoff = now - TREND_WINDOW_S * 1000;
        while (next.length > 1 && next[0].t < cutoff) next.shift();
        return next;
      });
    }, TICK_MS);

    return () => clearInterval(interval);
  }, [mode, running, eStop]);

  // When entering auto, restart the sequence cleanly from wherever we are. A run on the
  // clock ends here; a container already on the barge is done, so a new one is staged.
  useEffect(() => {
    if (mode === "auto") {
      const s = stateRef.current;
      s.run.active = false;
      ghostRef.current = null;
      if (s.cargoState === "landed") {
        const next = randomSpawn();
        s.cargoState = "deck"; s.cargoU = next.u; s.cargoV = next.v; s.cargoZ = 0;
      }
      s.autoStep = s.cargoState === "carried" ? 4 : 0;
      s.stepEntryDist = 1;
    }
  }, [mode]);

  // --- Alarms ---
  const momentUtil = render.swl > 0 ? render.hookLoadT / render.swl : 0;
  // Total swing of the load, whichever way it goes.
  const swayTotal = Math.hypot(render.swayDeg, render.swaySideDeg);
  const alarms: CraneAlarm[] = useMemo(() => {
    const result: CraneAlarm[] = [];
    const now = Date.now();
    const start = alarmStartRef.current;
    const seen = new Set<string>();
    const push = (severity: CraneAlarm["severity"], code: string, msg: string) => {
      seen.add(code);
      if (!start[code]) start[code] = now;
      result.push({ id: code, severity, code, msg, ts: start[code] });
    };

    if (eStop) push("critical", "ESD-001", t("liveDemo.alarm.eStop"));
    if (momentUtil > 1.0) push("critical", "MOM-002", t("liveDemo.alarm.momentCritical"));
    else if (momentUtil > 0.9) push("warning", "MOM-001", t("liveDemo.alarm.momentHigh"));
    if (render.windKt > 45) push("critical", "WND-002", t("liveDemo.alarm.windCritical"));
    else if (render.windKt > 35) push("warning", "WND-001", t("liveDemo.alarm.windHigh"));
    if (swayTotal > 10) push("critical", "SWY-002", t("liveDemo.alarm.swayCritical"));
    else if (swayTotal > 5) push("warning", "SWY-001", t("liveDemo.alarm.swayHigh"));
    if (render.hydraulicBar < 165) push("warning", "HYD-001", t("liveDemo.alarm.hydraulicLow"));
    else if (render.hydraulicBar > 248) push("warning", "HYD-002", t("liveDemo.alarm.hydraulicHigh"));
    if (render.cargoState === "carried" && render.hookZ < 1.5 && swayTotal > 6) {
      push("warning", "COL-001", t("liveDemo.alarm.collisionRisk"));
    }
    if (render.impactAge < 3) push("critical", "COL-002", t("liveDemo.alarm.loadImpact"));
    if (render.splashAge < 3) push("warning", "COL-003", t("liveDemo.alarm.loadSplash"));

    Object.keys(start).forEach((k) => { if (!seen.has(k)) delete start[k]; });
    const sevRank = { critical: 0, warning: 1, info: 2 };
    return result.sort((a, b) => sevRank[a.severity] - sevRank[b.severity]);
  }, [render.windKt, swayTotal, render.hydraulicBar, render.cargoState, render.hookZ,
    render.impactAge, render.splashAge, momentUtil, eStop, t]);

  // --- Handlers ---
  // Bumpless transfer: a mode change never moves the crane by itself. The manual
  // command sliders and the shaper reference take over from where the axes are now.
  const handleModeChange = useCallback((next: CraneMode) => {
    const s = stateRef.current;
    setCmdSlew(s.slew); setCmdMain(s.main); setCmdJib(s.jib); setCmdWire(s.wire);
    cmdRef.current = { slew: s.slew, main: s.main, jib: s.jib, wire: s.wire };
    s.smSlew = s.slew; s.smMain = s.main; s.smJib = s.jib; s.smWire = s.wire;
    s.refSlew = s.slew; s.refSlewV = s.slewV; s.refMain = s.main; s.refMainV = s.mainV; s.refJib = s.jib; s.refJibV = s.jibV;
    s.hist = [];
    setMode(next);
  }, []);

  const handleStart = () => { if (!eStop) setRunning(true); };
  const handleStop = () => setRunning(false);
  // Challenge: local leaderboard and the result of the last run
  const [board, setBoard] = useState<LeaderboardEntry[]>(loadBoard);
  const [playerName, setPlayerName] = useState(loadName);
  const [lastResult, setLastResult] = useState<(LeaderboardEntry & { rank: number }) | null>(null);
  const handleNameChange = (name: string) => { setPlayerName(name); saveName(name); };
  const handleClearBoard = () => { clearBoard(); setBoard([]); };
  // The PLC's own run of the same lift, worked out when the container is hooked on.
  const ghostRef = useRef<{ frames: GhostFrame[]; par: number | null } | null>(null);
  const [ghostOn, setGhostOn] = useState(loadGhostPref);
  const handleGhostChange = (on: boolean) => { setGhostOn(on); saveGhostPref(on); };
  // Someone dared you via a shared link (?beat=41.2&from=Lars)
  const [rival] = useState(readRival);

  const handleReset = useCallback(() => {
    setRunning(false);
    setEStop(false);
    setLastResult(null);
    const s = stateRef.current;
    s.slew = INIT.slew; s.slewV = 0;
    s.main = INIT.main; s.mainV = 0;
    s.jib = INIT.jib; s.jibV = 0;
    s.wire = INIT.wire; s.wireV = 0;
    s.smSlew = INIT.slew; s.smMain = INIT.main; s.smJib = INIT.jib; s.smWire = INIT.wire;
    s.refSlew = INIT.slew; s.refSlewV = 0; s.refMain = INIT.main; s.refMainV = 0; s.refJib = INIT.jib; s.refJibV = 0;
    s.hist = []; s.momTrip = false;
    s.prevTipX = TIP0; s.prevTipVel = 0;
    s.swayRad = 0; s.swayVel = 0; s.swaySideRad = 0; s.swaySideVel = 0;
    s.hookLoadT = 0;
    const spawn = randomSpawn();
    s.cargoState = "deck"; s.cargoU = spawn.u; s.cargoV = spawn.v; s.cargoZ = 0;
    s.run = { active: false, t0: 0, hits: 0, assisted: false };
    s.contactT = -99; s.impactT = -99; s.splashContactT = -99; s.splashT = -99;
    s.autoStep = 0; s.autoCycleCount = 0; s.stepEntryDist = 1;
    ghostRef.current = null;
    setCmdSlew(INIT.slew); setCmdMain(INIT.main); setCmdJib(INIT.jib); setCmdWire(INIT.wire);
    cmdRef.current = { ...INIT };
  }, []);
  /** New round: crane back to the start pose, a fresh container, and go (in manual if auto was on). */
  const handleNewRound = () => {
    handleReset();
    if (mode === "auto") handleModeChange("manual");
    setRunning(true);
  };
  const handleEStop = () => {
    setEStop((prev) => {
      const next = !prev;
      if (next) setRunning(false);
      return next;
    });
  };

  // Manual hook on / set down — position-checked like a real load-handling system.
  // The container stays exactly where it is set down; nothing snaps into place.
  const hookCarrying = render.cargoState === "carried";
  const hookActionEnabled = !eStop && mode !== "auto" && (hookCarrying ? render.canRelease : render.canAttach);

  const handleHookAction = () => {
    const s = stateRef.current;
    if (eStop || mode === "auto") return;
    const h = hookStatus(s);
    if (s.cargoState === "carried") {
      if (!h.canRelease) return;
      s.cargoU = h.u; s.cargoV = h.v; s.cargoZ = h.rest.floor;
      s.cargoState = h.rest.onBarge ? "landed" : "deck";
      if (s.run.active && h.inZone) {
        // Run complete: on the barge, wholly inside the landing zone.
        const time = s.simT - s.run.t0;
        const entry: LeaderboardEntry = {
          id: `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
          name: playerName.trim() || t("liveDemo.game.anonymous"),
          time, hits: s.run.hits, total: time + s.run.hits * PENALTY_S,
          mode: s.run.assisted ? "semi" : "manual",
          offset: Math.hypot(h.u - LANDING_SPOT.u, h.v - LANDING_SPOT.v),
          par: ghostRef.current?.par ?? null,
          date: Date.now(),
        };
        s.run.active = false;
        const { board: next, rank } = addToBoard(entry);
        setBoard(next);
        setLastResult({ ...entry, rank });
      }
    } else {
      if (!h.canAttach) return;
      // The clock starts when a container is hooked on from the ship's deck.
      if (!s.run.active && s.cargoState === "deck") {
        s.run = { active: true, t0: s.simT, hits: 0, assisted: mode === "semi" };
        setLastResult(null);
        ghostRef.current = simulateAutoFrom(s);
      }
      s.cargoState = "carried";
    }
  };

  const hookHint = hookCarrying
    ? render.canRelease
      ? render.inZone ? t("liveDemo.controls.hookHintReleaseInZone") : t("liveDemo.controls.hookHintReleaseReady")
      : render.resting ? t("liveDemo.controls.hookHintUnsupported") : t("liveDemo.controls.hookHintSetDown")
    : render.canAttach ? t("liveDemo.controls.hookHintAttachReady") : t("liveDemo.controls.hookHintToPickup");

  // Joysticks: keyboard, game controller and the on-screen levers. They only take
  // input while the crane is under manual or anti-sway control and in view.
  const sceneRef = useRef<HTMLDivElement>(null);
  const [sceneVisible, setSceneVisible] = useState(true);
  useEffect(() => {
    const el = sceneRef.current;
    if (!el || typeof IntersectionObserver === "undefined") return;
    const io = new IntersectionObserver(([e]) => setSceneVisible(e.isIntersecting), { threshold: 0.25 });
    io.observe(el);
    return () => io.disconnect();
  }, []);
  const controls = useCraneControls({ enabled: mode !== "auto" && !eStop && sceneVisible, onHook: handleHookAction });
  readSticksRef.current = controls.read;

  // PLC ghost playback in step with the run clock
  const ghostRun = render.runActive ? ghostRef.current : null;
  const ghostFrame = ghostRun
    ? ghostRun.frames[Math.min(ghostRun.frames.length - 1, Math.floor(render.runElapsed / (TICK_MS / 1000)))] ?? null
    : null;
  const fillT = (key: string, params: Record<string, string | number>) =>
    t(key).replace(/\{(\w+)\}/g, (_, k) => String(params[k] ?? ""));
  const plcNote = (e: LeaderboardEntry | null) => {
    if (!e || e.par == null) return null;
    return beatThePlc(e)
      ? fillT("liveDemo.game.beatPlc", { s: (e.par - e.total).toFixed(1) })
      : fillT("liveDemo.game.lostPlc", { s: (e.total - e.par).toFixed(1) });
  };
  const resultRecent = !!lastResult && Date.now() - lastResult.date < 8000;

  // Sharing the last result
  const [shareMsg, setShareMsg] = useState<string | null>(null);
  const shareText = (e: LeaderboardEntry) => fillT("liveDemo.game.shareText", { time: e.total.toFixed(1) });
  const handleShare = async () => {
    if (!lastResult) return;
    const outcome = await shareOrCopy(t("liveDemo.title"), shareText(lastResult), challengeUrl(lastResult.total, lastResult.name));
    setShareMsg(outcome === "copied" ? t("liveDemo.game.linkCopied") : outcome === "failed" ? null : t("liveDemo.game.shared"));
    setTimeout(() => setShareMsg(null), 3000);
  };
  const handleLinkedIn = () => {
    if (!lastResult) return;
    window.open(linkedInShareUrl(challengeUrl(lastResult.total, lastResult.name)), "_blank", "noopener,noreferrer");
  };
  const handleDownloadCard = () => {
    if (!lastResult) return;
    const lines = [
      fillT("liveDemo.game.cardDrive", { time: lastResult.time.toFixed(1), hits: lastResult.hits }),
      `${lastResult.mode === "semi" ? t("liveDemo.mode.semi") : t("liveDemo.mode.manual")} · ${lastResult.name}`,
    ];
    const note = plcNote(lastResult);
    if (note) lines.push(note);
    void downloadResultCard({
      heading: t("liveDemo.game.cardHeading"),
      time: `${lastResult.total.toFixed(1)} s`,
      lines,
      badge: beatThePlc(lastResult) ? t("liveDemo.game.cardBadge") : null,
      footer: "maritime-automation.no/live-demo",
      logoUrl,
    }, `kran-${lastResult.total.toFixed(1)}s.png`);
  };

  const hookZone = pointIn(render.hookU, render.hookV, PICKUP_ZONE) ? "pickup"
    : pointIn(render.hookU, render.hookV, LANDING_ZONE) ? "landing" : null;

  // --- Derived UI ---
  const status = eStop ? "warning" : running ? "operational" : "offline";
  const statusLabel = eStop ? t("liveDemo.status.eStop") : running ? t("liveDemo.status.running") : t("liveDemo.status.stopped");
  const modeLabel = mode === "manual" ? t("liveDemo.mode.manual") : mode === "semi" ? t("liveDemo.mode.semi") : t("liveDemo.mode.auto");

  const steps: SequenceStep[] = useMemo(
    () => STEP_IDS.map((id, i) => ({ id, label: `${i + 1}. ${t(`liveDemo.step.${id}`)}` })),
    [t]
  );

  return (
    <div className="min-h-screen bg-background relative overflow-hidden">
      <div className="absolute inset-0 bg-[linear-gradient(hsl(200_100%_50%/0.03)_1px,transparent_1px),linear-gradient(90deg,hsl(200_100%_50%/0.03)_1px,transparent_1px)] bg-[size:60px_60px] pointer-events-none" />
      <div className="absolute top-0 left-1/2 -translate-x-1/2 w-[800px] h-[600px] rounded-full bg-[radial-gradient(ellipse,hsl(200_100%_50%/0.08),transparent_70%)] pointer-events-none" />
      <div className="pointer-events-none fixed inset-0 z-30 hmi-scanlines" />

      <Navbar />

      <div id="main" role="main" className="pt-16 relative z-10">
        {/* Top status bar */}
        <div className="border-b border-border/40 bg-card/40 backdrop-blur-sm px-6 py-2 flex items-center justify-between">
          <div className="flex items-center gap-6">
            <div className="flex items-center gap-2">
              <Radio className="w-3 h-3 text-primary animate-pulse" />
              <span className="font-mono text-[10px] uppercase tracking-[0.2em] text-primary">
                {t("liveDemo.statusBar")} — {modeLabel}
              </span>
            </div>
            <div className="h-4 w-px bg-border hidden sm:block" />
            <span className="font-mono text-[10px] text-muted-foreground uppercase tracking-wider hidden sm:inline">
              {t("liveDemo.station")}
            </span>
          </div>
          <div className="flex items-center gap-4">
            <StatusIndicator status={status} label={statusLabel} size="sm" />
            <div className="h-4 w-px bg-border hidden sm:block" />
            <span className="font-mono text-sm font-semibold tabular-nums hidden sm:inline">
              {formatClock(Date.now())}
            </span>
          </div>
        </div>

      <div className="container mx-auto px-4 pt-6 pb-10">
        {/* Header */}
        <div className="mb-6 text-center">
          <h1 className="text-3xl md:text-4xl font-bold text-foreground mb-2">
            {t("liveDemo.title")}
          </h1>
          <p className="text-sm md:text-base text-muted-foreground max-w-2xl mx-auto">
            {t("liveDemo.subtitle")}
          </p>

          {/* KPI strip */}
          <div className="flex flex-wrap items-center justify-center gap-x-6 gap-y-2 mt-4 font-mono text-[11px] uppercase tracking-wider">
            <span className="text-muted-foreground">
              {t("liveDemo.kpi.load")}:{" "}
              <span className="text-foreground tabular-nums">{render.hookLoadT.toFixed(1)} t</span>
            </span>
            <span className="text-muted-foreground">
              {t("liveDemo.kpi.outreach")}:{" "}
              <span className="text-foreground tabular-nums">{render.outreach.toFixed(1)} m</span>
            </span>
            <span className="text-muted-foreground">
              {t("liveDemo.kpi.wind")}:{" "}
              <span className="text-foreground tabular-nums">{render.windKt.toFixed(0)} kt</span>
            </span>
            <span className="text-muted-foreground">
              {t("liveDemo.kpi.mode")}: <span className="text-foreground">{modeLabel}</span>
            </span>
            <span className="text-muted-foreground">
              {t("liveDemo.kpi.cycles")}:{" "}
              <span className="text-foreground tabular-nums">{render.cycles}</span>
            </span>
          </div>
        </div>

        {/* Main row: scene + sequence panel */}
        <div className="grid grid-cols-1 lg:grid-cols-3 gap-4">
          <HMIPanel
            title={t("liveDemo.scene.title")}
            className="lg:col-span-2"
            glowColor={eStop ? "hsl(0, 70%, 60%)" : undefined}
          >
            <div className="relative w-full overflow-hidden rounded border border-border/30 bg-background">
              <div ref={sceneRef} className="relative aspect-[4/3] sm:aspect-[16/9]">
                {webgl ? (
                  <Suspense
                    fallback={
                      <div className="flex h-full items-center justify-center font-mono text-xs text-muted-foreground">
                        {t("liveDemo.scene.loading")}
                      </div>
                    }
                  >
                    <CraneScene3D
                      slewDeg={render.slew}
                      mainDeg={render.main}
                      jibFoldDeg={render.jib}
                      wireM={render.wire}
                      swayDeg={render.swayDeg}
                      swaySideDeg={render.swaySideDeg}
                      deflectDeg={render.deflectDeg}
                      cargoState={render.cargoState}
                      cargoU={render.cargoU}
                      cargoV={render.cargoV}
                      cargoZ={render.cargoZ}
                      hitFlash={render.impactAge < 0.6}
                      zoneState={render.inZone ? "inside" : render.overZone ? "partial" : "none"}
                      run={{
                        active: render.runActive, elapsed: render.runElapsed, hits: render.runHits,
                        par: ghostRun?.par ?? null, rival,
                      }}
                      result={resultRecent && lastResult ? { ...lastResult, note: plcNote(lastResult) } : null}
                      ghost={ghostOn ? ghostFrame : null}
                      hookLoadT={render.hookLoadT}
                      windKt={render.windKt}
                      running={running}
                      eStop={eStop}
                      modeLabel={modeLabel}
                      labels={{
                        dragHint: t("liveDemo.scene.dragHint"),
                        resetView: t("liveDemo.scene.resetView"),
                        time: t("liveDemo.game.hudTime"),
                        hits: t("liveDemo.game.hudHits"),
                        landed: t("liveDemo.game.hudLanded"),
                        plc: t("liveDemo.game.hudPlc"),
                        rival: t("liveDemo.game.hudRival"),
                      }}
                    />
                  </Suspense>
                ) : (
                  <div className="flex h-full items-center justify-center p-6 text-center font-mono text-xs text-muted-foreground">
                    {t("liveDemo.scene.noWebgl")}
                  </div>
                )}
                {webgl && mode !== "auto" && (
                  <CraneSticks
                    left={{ x: render.stick.slew, y: -render.stick.main }}
                    right={{ x: render.stick.knuckle, y: render.stick.hoist }}
                    onLeft={(v) => controls.setTouch("left", v)}
                    onRight={(v) => controls.setTouch("right", v)}
                    hook={{
                      enabled: hookActionEnabled,
                      carrying: hookCarrying,
                      onPress: handleHookAction,
                      label: hookCarrying ? t("liveDemo.controls.stickRelease") : t("liveDemo.controls.stickHook"),
                    }}
                    labels={{ left: t("liveDemo.controls.stickLeft"), right: t("liveDemo.controls.stickRight") }}
                  />
                )}
              </div>
            </div>
          </HMIPanel>

          <HMIPanel title={t("liveDemo.controls.title")}>
            <CraneSequencePanel
              mode={mode}
              onModeChange={handleModeChange}
              running={running}
              eStop={eStop}
              onStart={handleStart}
              onStop={handleStop}
              onReset={handleReset}
              onEStop={handleEStop}
              cmdSlew={cmdSlew}
              cmdMain={cmdMain}
              cmdJib={cmdJib}
              cmdWire={cmdWire}
              slewRange={[SLEW_MIN, SLEW_MAX]}
              mainRange={[MAIN_MIN, MAIN_MAX]}
              jibRange={[JIB_MIN, JIB_MAX]}
              wireRange={[WIRE_MIN, WIRE_MAX]}
              onCmdSlewChange={setCmdSlew}
              onCmdMainChange={setCmdMain}
              onCmdJibChange={setCmdJib}
              onCmdWireChange={setCmdWire}
              steps={steps}
              activeStepIndex={render.autoStep}
              stepProgress={render.stepProgress}
              cycleCount={render.cycles}
              hookCarrying={hookCarrying}
              hookActionEnabled={hookActionEnabled}
              hookHint={hookHint}
              onHookAction={handleHookAction}
              labels={{
                modeManual: t("liveDemo.mode.manual"),
                modeSemi: t("liveDemo.mode.semi"),
                modeAuto: t("liveDemo.mode.auto"),
                controlsHelp: controls.padConnected ? t("liveDemo.controls.helpPad") : t("liveDemo.controls.helpKeys"),
                targetSlew: t("liveDemo.controls.targetSlew"),
                targetMain: t("liveDemo.controls.targetMain"),
                targetJib: t("liveDemo.controls.targetJib"),
                targetWire: t("liveDemo.controls.targetWire"),
                pickupZone: t("liveDemo.controls.pickup"),
                landingZone: t("liveDemo.controls.landing"),
                boomLow: t("liveDemo.controls.boomLow"),
                boomHigh: t("liveDemo.controls.boomHigh"),
                jibFolded: t("liveDemo.controls.jibFolded"),
                jibExtended: t("liveDemo.controls.jibExtended"),
                wireIn: t("liveDemo.controls.wireIn"),
                wireOut: t("liveDemo.controls.wireOut"),
                sequence: t("liveDemo.controls.sequence"),
                cycles: t("liveDemo.controls.cycles"),
                start: t("liveDemo.controls.start"),
                stop: t("liveDemo.controls.stop"),
                reset: t("liveDemo.controls.reset"),
                eStop: t("liveDemo.controls.eStop"),
                eStopReset: t("liveDemo.controls.eStopReset"),
                panelTitle: t("liveDemo.controls.modeTitle"),
                attach: t("liveDemo.controls.attach"),
                release: t("liveDemo.controls.release"),
              }}
            />
          </HMIPanel>
        </div>

        {/* Challenge + local leaderboard */}
        <HMIPanel title={t("liveDemo.game.title")} className="mt-4" glowColor="hsl(38, 90%, 60%)">
          <CraneChallenge
            mode={mode}
            run={{ active: render.runActive, elapsed: render.runElapsed, hits: render.runHits }}
            lastResult={lastResult}
            board={board}
            playerName={playerName}
            onNameChange={handleNameChange}
            onNewRound={handleNewRound}
            onClearBoard={handleClearBoard}
            penaltyS={PENALTY_S}
            ghostOn={ghostOn}
            onGhostChange={handleGhostChange}
            rival={rival}
            plcNote={plcNote(lastResult)}
            share={{ onShare: handleShare, onLinkedIn: handleLinkedIn, onDownload: handleDownloadCard, message: shareMsg }}
            t={t}
          />
        </HMIPanel>

        {/* Telemetry strip */}
        <HMIPanel title={t("liveDemo.telemetry.title")} className="mt-4">
          <CraneTelemetry
            hookLoadT={render.hookLoadT}
            swlT={render.swl}
            outreachM={render.outreach}
            hookHeightM={render.hookZ}
            wireOutM={render.wire}
            slewDeg={render.slew}
            mainDeg={render.main}
            jibFoldDeg={render.jib}
            hydraulicBar={render.hydraulicBar}
            windKt={render.windKt}
            swayDeg={swayTotal}
            slewSector={hookZone}
            labels={{
              load: t("liveDemo.gauge.load"),
              swl: t("liveDemo.gauge.swl"),
              outreach: t("liveDemo.gauge.outreach"),
              hookHeight: t("liveDemo.gauge.hookHeight"),
              wire: t("liveDemo.gauge.wire"),
              slew: t("liveDemo.gauge.slew"),
              main: t("liveDemo.gauge.main"),
              knuckle: t("liveDemo.gauge.knuckle"),
              hydraulic: t("liveDemo.gauge.hydraulic"),
              windSway: t("liveDemo.gauge.windSway"),
              pickup: t("liveDemo.controls.pickup"),
              landing: t("liveDemo.controls.landing"),
              utilization: t("liveDemo.gauge.utilization"),
            }}
          />
        </HMIPanel>

        {/* PLC logic + alarms */}
        <div className="grid grid-cols-1 lg:grid-cols-3 gap-4 mt-4">
          <HMIPanel title={t("liveDemo.plc.title")} className="lg:col-span-2" glowColor="hsl(180, 100%, 55%)">
            <CranePlcView
              snap={{
                autoStep: render.autoStep,
                stepProgress: render.stepProgress,
                mode,
                running,
                slew: render.slew,
                outreach: render.outreach,
                hookZ: render.hookZ,
                hookLoadT: render.hookLoadT,
                swl: render.swl,
                swayDeg: render.swayDeg,
                swaySideDeg: render.swaySideDeg,
                loadHits: render.runHits,
                loadContact: render.impactAge < 0.5,
                cmdRawSlew: render.cmdRawSlew,
                wire: render.wire,
                shaperDelay: render.shaperDelay,
                momTrip: render.momTrip,
                cycles: render.cycles,
              }}
              hint={t("liveDemo.plc.hint")}
            />
          </HMIPanel>

          <HMIPanel
            title={t("liveDemo.alarms.title")}
            glowColor={alarms.some((a) => a.severity === "critical") ? "hsl(0, 70%, 60%)" : undefined}
          >
            <CraneAlarms
              alarms={alarms}
              labels={{
                allClear: t("liveDemo.alarms.allClear"),
                title: t("liveDemo.alarms.title"),
              }}
            />
          </HMIPanel>
        </div>

        {/* Trend */}
        <HMIPanel title={t("liveDemo.trend.title")} className="mt-4">
          <CraneTrend
            data={trend}
            windowSeconds={TREND_WINDOW_S}
            labels={{
              load: t("liveDemo.trend.load"),
              sway: t("liveDemo.trend.sway"),
              swaySide: t("liveDemo.trend.swaySide"),
            }}
          />
        </HMIPanel>

        {/* Explainer */}
        <HMIPanel title={t("liveDemo.explainer.title")} className="mt-4">
          <CraneExplainer
            labels={{
              title: t("liveDemo.explainer.title"),
              antiSwayTitle: t("liveDemo.explainer.antiSwayTitle"),
              antiSwayBody: t("liveDemo.explainer.antiSwayBody"),
              safetyTitle: t("liveDemo.explainer.safetyTitle"),
              safetyBody: t("liveDemo.explainer.safetyBody"),
              sequenceTitle: t("liveDemo.explainer.sequenceTitle"),
              sequenceBody: t("liveDemo.explainer.sequenceBody"),
            }}
          />
        </HMIPanel>
        <DemoPagerNav />
      </div>
      </div>
    </div>
  );
};

export default LiveDemo;
