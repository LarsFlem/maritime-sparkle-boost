import { useState, useEffect, useRef, useMemo, useCallback, Suspense } from "react";
import { Radio } from "lucide-react";
import { useLanguage } from "@/contexts/LanguageContext";
import Navbar from "@/components/Navbar";
import HMIPanel from "@/components/hmi/HMIPanel";
import StatusIndicator from "@/components/hmi/StatusIndicator";
import CraneChallenge from "@/components/live-demo/CraneChallenge";
import {
  addToBoard, clearBoard, loadBoard, loadName, saveName, PENALTY_S, type LeaderboardEntry,
} from "@/components/live-demo/craneLeaderboard";
import { lazyWithReload } from "@/lib/lazyWithReload";
import CraneSequencePanel, { CraneMode, SequenceStep } from "@/components/live-demo/CraneSequencePanel";
import CraneTelemetry from "@/components/live-demo/CraneTelemetry";
import CraneTrend, { TrendPoint } from "@/components/live-demo/CraneTrend";
import CraneAlarms, { CraneAlarm } from "@/components/live-demo/CraneAlarms";
import CraneExplainer from "@/components/live-demo/CraneExplainer";
import CranePlcView from "@/components/live-demo/CranePlcView";
import DemoPagerNav from "@/components/DemoPagerNav";
import {
  craneFk, craneIk, swlAt, slewDir, polarOf, surfacePlan, restingOn, loadHits,
  footprintAt, rectContains, rectsOverlap, pointIn,
  SLEW_MIN, SLEW_MAX, MAIN_MIN, MAIN_MAX, JIB_MIN, JIB_MAX, WIRE_MIN, WIRE_MAX,
  CONTAINER_T, CONTAINER_H_M, SWL_RATED_T,
  PICKUP_SLEW, LANDING_SLEW, LANDING_R, BARGE_DECK_Z, WATER_Z,
  PICKUP_SPOT, LANDING_SPOT, PICKUP_ZONE, LANDING_ZONE,
} from "@/components/live-demo/craneModel";

// --- Sim constants ---
const TICK_MS = 100; // 10 Hz
const TREND_WINDOW_S = 60;
const TREND_CAPACITY = (TREND_WINDOW_S * 1000) / TICK_MS;

// Axis dynamics: max speed + acceleration per axis (real units/s)
const AXIS_DYN = {
  slew: { vmax: 9, acc: 6 },     // °/s, °/s²
  main: { vmax: 3.5, acc: 2.2 }, // °/s
  jib: { vmax: 6, acc: 4.5 },    // °/s
  wire: { vmax: 1.5, acc: 1.8 }, // m/s
};

// Softer acceleration ramps for the shaped (anti-sway / auto) reference: a load
// lags its sheave by roughly a/g while the boom accelerates, so gentle ramps keep
// the swing small during the move and the shaper removes what is left at the end.
const SHAPED_DYN = {
  slew: { vmax: 9, acc: 2.0 },
  main: { vmax: 3.5, acc: 1.0 },
  jib: { vmax: 6, acc: 2.0 },
};

// Command smoothing (s) per mode. This only takes the edge off slider steps;
// sway suppression is done by the input shaper in the sim loop.
const TAU = {
  manual: { slew: 0.06, other: 0.05 },
  semi: { slew: 0.25, other: 0.2 },
  auto: { slew: 0.2, other: 0.15 },
};

// Input-shaper history: enough reference samples for half a pendulum period
// at the longest wire (28 m → ~5.3 s).
const SHAPER_HISTORY = 80;

const MOMENT_TRIP = 0.98; // load-moment utilisation that blocks outreach-increasing motion
const MOMENT_RESET = 0.95;

// Auto-sequence working points — all verified reachable inside the axis
// limits via craneIk (main ≤ 80°, fold ≤ 150°).
const HOVER_Z = 5.4;     // hook hover above deck container
const TRANSIT_Z = 7.5;   // hook height while slewing
const PICKUP_TIP_Z = 10.5;
const LANDING_TIP = { r: LANDING_R, z: 12.5 };
const LAND_HOOK_Z = BARGE_DECK_Z + CONTAINER_H_M; // hook when container sits on barge

// Initial pose = IK solution for the pickup tip position
const INIT = { slew: PICKUP_SLEW, main: 79, jib: 136, wire: 5 };
// Jib-tip outreach in the initial pose. The sway model differentiates the tip
// position, so it must start here (not at 0) or the first tick reads as a 90 m/s jerk.
const TIP0 = craneFk(INIT.main, INIT.jib).tx;

type ShaperSample = { slew: number; main: number; jib: number };
type CargoState = "deck" | "carried" | "landed";

// Hooking on and setting down
const ATTACH_TOL_M = 1.8;  // hook within this distance of the container's top centre
const ATTACH_TOL_Z = 0.5;
const REST_TOL_Z = 0.35;   // container bottom this close to the surface counts as resting
const CONTACT_GAP_S = 1.0; // a new hit is counted after this long without contact

/** A fresh container somewhere in the pickup zone. */
const randomSpawn = () => ({
  u: PICKUP_SPOT.u + (Math.random() - 0.5) * 1.6,
  v: PICKUP_SPOT.v + (Math.random() - 0.5) * 3,
});

const makeSimState = () => ({
  slew: INIT.slew, slewV: 0,
  main: INIT.main, mainV: 0,
  jib: INIT.jib, jibV: 0,
  wire: INIT.wire, wireV: 0,
  smSlew: INIT.slew, smMain: INIT.main, smJib: INIT.jib, smWire: INIT.wire,
  // Rate-limited reference trajectory fed to the input shaper (anti-sway / auto)
  refSlew: INIT.slew, refSlewV: 0, refMain: INIT.main, refMainV: 0, refJib: INIT.jib, refJibV: 0,
  hist: [] as ShaperSample[],
  shaperHalf: 2.2, shaperK: 0.3,
  momTrip: false,
  // Pendulum in two planes: in/out along the boom and sideways (slew).
  swayRad: 0, swayVel: 0, swaySideRad: 0, swaySideVel: 0,
  prevTipX: TIP0, prevTipVel: 0,
  hookLoadT: 0,
  // The container: where it rests (bottom height) when it is not on the hook.
  cargoState: "deck" as CargoState,
  cargoU: PICKUP_SPOT.u, cargoV: PICKUP_SPOT.v, cargoZ: 0,
  nextU: PICKUP_SPOT.u, nextV: PICKUP_SPOT.v,
  connectT: 0,
  windKt: 18, windPhase: 0,
  hydraulicBar: 195, motorTorque: 0,
  autoStep: 0, autoCycleCount: 0, stepEntryDist: 1,
  waterPhase: 0,
  // Challenge: sim clock, collisions and the run in progress
  simT: 0, contactT: -99, impactT: -99, splashContactT: -99, splashT: -99,
  run: { active: false, t0: 0, hits: 0, assisted: false },
});
type SimState = ReturnType<typeof makeSimState>;

/** Where the hook is (plan + height) and what it can do from there. */
const hookStatus = (s: SimState) => {
  const fk = craneFk(s.main, s.jib);
  const d = slewDir(s.slew);
  const radial = fk.tx + s.wire * Math.sin(s.swayRad);
  const side = s.wire * Math.sin(s.swaySideRad);
  const u = radial * d.u - side * d.v;
  const v = radial * d.v + side * d.u;
  const z = fk.tz - s.wire * Math.cos(s.swayRad) * Math.cos(s.swaySideRad);
  const carried = s.cargoState === "carried";
  const rest = restingOn(u, v);
  const resting = carried && z - (rest.floor + CONTAINER_H_M) < REST_TOL_Z;
  const fp = footprintAt(u, v);
  return {
    u, v, z, rest, resting,
    canRelease: resting && rest.supported,
    inZone: carried && rest.supported && rest.onBarge && rectContains(LANDING_ZONE, fp),
    overZone: carried && rectsOverlap(LANDING_ZONE, fp),
    canAttach: !carried
      && Math.hypot(u - s.cargoU, v - s.cargoV) < ATTACH_TOL_M
      && Math.abs(z - (s.cargoZ + CONTAINER_H_M)) < ATTACH_TOL_Z,
  };
};

// How strongly sheave acceleration drags the load (in/out along the boom and
// sideways when slewing). Below 1 because the rigging and hook block soak up part of it.
const LOAD_COUPLING = 0.55;

/** Reference position `delay` seconds ago, linearly interpolated from the 10 Hz history. */
const sampleHistory = (hist: ShaperSample[], delay: number, dt: number): ShaperSample => {
  const back = delay / dt;
  const iHi = hist.length - 1 - Math.floor(back);
  const iLo = iHi - 1;
  if (iLo < 0) return hist[0];
  const f = back - Math.floor(back);
  const a = hist[iHi], b = hist[iLo];
  return { slew: a.slew + (b.slew - a.slew) * f, main: a.main + (b.main - a.main) * f, jib: a.jib + (b.jib - a.jib) * f };
};

const formatClock = (ms: number) => {
  const d = new Date(ms);
  return `${d.getHours().toString().padStart(2, "0")}:${d.getMinutes().toString().padStart(2, "0")}:${d.getSeconds().toString().padStart(2, "0")}`;
};

const clamp = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, v));
const rad = (d: number) => (d * Math.PI) / 180;

/** Trapezoidal axis drive: accel-limited velocity toward a clamped velocity command. */
const drive = (
  pos: number, vel: number, target: number,
  dyn: { vmax: number; acc: number }, dt: number, enabled: boolean
): [number, number] => {
  const vCmd = enabled ? clamp((target - pos) * 1.8, -dyn.vmax, dyn.vmax) : 0;
  const newVel = vel + clamp(vCmd - vel, -dyn.acc * dt * (enabled ? 1 : 2), dyn.acc * dt * (enabled ? 1 : 2));
  return [pos + newVel * dt, newVel];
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
  }));

  const [trend, setTrend] = useState<TrendPoint[]>(() => {
    const now = Date.now();
    return Array.from({ length: TREND_CAPACITY }, (_, i) => ({
      t: now - (TREND_CAPACITY - 1 - i) * TICK_MS, load: null, sway: null, swaySide: null,
    }));
  });

  const alarmStartRef = useRef<Record<string, number>>({});

  // --- Sim loop ---
  useEffect(() => {
    const interval = setInterval(() => {
      const dt = TICK_MS / 1000;
      const s = stateRef.current;
      const moveAllowed = running && !eStop;

      // 1. Wind
      s.windPhase += dt * 0.06;
      const baseWind = 18 + Math.sin(s.windPhase * 2 * Math.PI) * 9 + Math.sin(s.windPhase * 7) * 3;
      s.windKt = Math.max(0, baseWind + (Math.random() - 0.5) * 1.2);

      // 2. Targets per mode
      let tSlew = s.smSlew, tMain = s.smMain, tJib = s.smJib, tWire = s.smWire;
      let rawSlew = cmdRef.current.slew;
      let rawMain = cmdRef.current.main;
      let rawJib = cmdRef.current.jib;
      let rawWire = cmdRef.current.wire;

      const fkNow = craneFk(s.main, s.jib);
      const hookZNow = fkNow.tz - s.wire;

      if (mode === "auto" && moveAllowed) {
        // Condition-based sequence — each step drives targets and completes
        // on measured position, not on a timer.
        // Pick the container up wherever it stands; set it down in the middle of the landing zone.
        const pick = polarOf(s.cargoU, s.cargoV);
        const ikPickup = craneIk(pick.r, PICKUP_TIP_Z);
        const ikLanding = craneIk(LANDING_TIP.r, LANDING_TIP.z);
        const pickTop = s.cargoZ + CONTAINER_H_M;
        switch (s.autoStep) {
          case 0: { // position over pickup
            rawSlew = pick.slew; rawMain = ikPickup.mainDeg; rawJib = ikPickup.jibFoldDeg;
            rawWire = clamp(fkNow.tz - (pickTop + HOVER_Z - CONTAINER_H_M), WIRE_MIN, WIRE_MAX);
            const dist = Math.abs(s.slew - pick.slew) / 9 + Math.abs(fkNow.tx - pick.r) + Math.abs(hookZNow - (pickTop + HOVER_Z - CONTAINER_H_M)) / 2;
            if (dist < 0.45) { s.autoStep = 1; s.stepEntryDist = 1; }
            else if (s.stepEntryDist === 1) s.stepEntryDist = Math.max(1, dist);
            break;
          }
          case 1: { // lower onto container
            rawSlew = pick.slew; rawMain = ikPickup.mainDeg; rawJib = ikPickup.jibFoldDeg;
            rawWire = clamp(fkNow.tz - pickTop, WIRE_MIN, WIRE_MAX);
            if (hookZNow <= pickTop + 0.08) { s.autoStep = 2; s.connectT = 0; }
            break;
          }
          case 2: { // connect — twist-locks + load transfer
            rawSlew = s.slew; rawMain = s.main; rawJib = s.jib; rawWire = s.wire;
            s.connectT += dt;
            if (s.connectT >= 1.4) { s.cargoState = "carried"; s.autoStep = 3; }
            break;
          }
          case 3: { // hoist clear
            rawSlew = pick.slew; rawMain = ikPickup.mainDeg; rawJib = ikPickup.jibFoldDeg;
            rawWire = clamp(fkNow.tz - TRANSIT_Z, WIRE_MIN, WIRE_MAX);
            if (hookZNow >= TRANSIT_Z - 0.3) s.autoStep = 4;
            break;
          }
          case 4: { // slew + reach out to barge
            rawSlew = LANDING_SLEW; rawMain = ikLanding.mainDeg; rawJib = ikLanding.jibFoldDeg;
            rawWire = clamp(fkNow.tz - TRANSIT_Z, WIRE_MIN, WIRE_MAX);
            if (Math.abs(s.slew - LANDING_SLEW) < 1.2 && Math.abs(fkNow.tx - LANDING_R) < 0.4) s.autoStep = 5;
            break;
          }
          case 5: { // lower to barge deck
            rawSlew = LANDING_SLEW; rawMain = ikLanding.mainDeg; rawJib = ikLanding.jibFoldDeg;
            rawWire = clamp(fkNow.tz - LAND_HOOK_Z, WIRE_MIN, WIRE_MAX);
            if (hookZNow <= LAND_HOOK_Z + 0.08) {
              // Set down where it actually hangs, and pick where the next one will appear.
              const h = hookStatus(s);
              s.cargoU = h.u; s.cargoV = h.v; s.cargoZ = BARGE_DECK_Z;
              s.cargoState = "landed"; s.autoStep = 6; s.connectT = 0;
              const next = randomSpawn(); s.nextU = next.u; s.nextV = next.v;
            }
            break;
          }
          case 6: { // release + return empty
            s.connectT += dt;
            if (s.connectT < 1.0) {
              rawSlew = s.slew; rawMain = s.main; rawJib = s.jib; rawWire = s.wire;
            } else {
              const next = polarOf(s.nextU, s.nextV);
              const ikNext = craneIk(next.r, PICKUP_TIP_Z);
              const clear = hookZNow >= TRANSIT_Z - 2.5;
              rawWire = clamp(fkNow.tz - TRANSIT_Z, WIRE_MIN, WIRE_MAX);
              rawSlew = clear ? next.slew : s.slew;
              rawMain = clear ? ikNext.mainDeg : s.main;
              rawJib = clear ? ikNext.jibFoldDeg : s.jib;
              if (Math.abs(s.slew - next.slew) < 2 && hookZNow > HOVER_Z - 0.6) {
                s.autoStep = 0;
                s.autoCycleCount += 1;
                // next container staged on deck
                s.cargoState = "deck"; s.cargoU = s.nextU; s.cargoV = s.nextV; s.cargoZ = 0;
              }
            }
            break;
          }
        }
      }

      // 3. Anti-sway smoothing on targets
      const tau = TAU[mode];
      const aSlew = 1 - Math.exp(-dt / tau.slew);
      const aOther = 1 - Math.exp(-dt / tau.other);
      s.smSlew += (rawSlew - s.smSlew) * aSlew;
      s.smMain += (rawMain - s.smMain) * aOther;
      s.smJib += (rawJib - s.smJib) * aOther;
      s.smWire += (rawWire - s.smWire) * aOther;
      tSlew = clamp(s.smSlew, SLEW_MIN, SLEW_MAX);
      tMain = clamp(s.smMain, MAIN_MIN, MAIN_MAX);
      tJib = clamp(s.smJib, JIB_MIN, JIB_MAX);
      tWire = clamp(s.smWire, WIRE_MIN, WIRE_MAX);

      // 3b. Interlocks, as a load-moment limiter would enforce them.
      //   - Load moment ≥ 98 % of the load chart: block any boom motion that increases outreach.
      //   - Hoist lower limit: the hook (or the carried container) stops on the deck,
      //     the barge or the water instead of passing through.
      const shapingActive = mode !== "manual";
      const refMain = shapingActive ? s.refMain : s.main;
      const refJib = shapingActive ? s.refJib : s.jib;
      const util = s.cargoState === "carried" ? s.hookLoadT / swlAt(fkNow.tx) : 0;
      s.momTrip = s.momTrip ? util > MOMENT_RESET : util >= MOMENT_TRIP;
      if (s.momTrip && craneFk(tMain, tJib).tx > craneFk(refMain, refJib).tx + 0.01) {
        tMain = refMain; tJib = refJib;
      }
      const dNow = slewDir(s.slew);
      const tipU = fkNow.tx * dNow.u, tipV = fkNow.tx * dNow.v;
      let floorZ: number;
      if (s.cargoState === "carried") {
        floorZ = restingOn(tipU, tipV).floor + CONTAINER_H_M;
      } else {
        // Empty hook: stops on the container's top if it is under the hook.
        floorZ = surfacePlan(tipU, tipV) + 0.3;
        if (pointIn(tipU, tipV, footprintAt(s.cargoU, s.cargoV))) floorZ = Math.max(floorZ, s.cargoZ + CONTAINER_H_M);
      }
      tWire = Math.min(tWire, Math.max(WIRE_MIN, fkNow.tz - floorZ));

      // Everything that moves this tick, so a collision can put it back.
      const before = {
        slew: s.slew, main: s.main, jib: s.jib, wire: s.wire,
        swayRad: s.swayRad, swaySideRad: s.swaySideRad, prevTipX: s.prevTipX,
      };

      // 4. Accel-limited axis motion.
      //    Manual: the axes follow the operator directly.
      //    Anti-sway / auto: a rate-limited reference trajectory goes through a
      //    zero-vibration (ZV) input shaper tuned to the pendulum, so the boom
      //    accelerates in two steps half a sway period apart and the second
      //    cancels the swing the first one starts.
      const wireLen = Math.max(1.5, s.wire);
      const omega = Math.sqrt(9.81 / wireLen);
      // Anti-sway / auto also close the loop on the measured sway rate (the tip is nudged
      // to follow the swing), which shows up in this 1-DOF model as extra damping.
      const SWAY_FEEDBACK = 0.9;
      // Short wire damps the swing hard; ramp that in over 1 m so the damping
      // (and the shaper tuned from it) never jumps.
      const shortWire = clamp((3.5 - s.wire) / 1.0, 0, 1);
      const damping = 0.22 + shortWire * 1.0 + (s.cargoState !== "carried" ? 0.25 : 0)
        + (shapingActive && moveAllowed ? SWAY_FEEDBACK : 0);
      const zeta = Math.min(0.6, damping / (2 * omega));
      const halfPeriodNow = Math.PI / (omega * Math.sqrt(1 - zeta * zeta));
      const Know = Math.exp((-zeta * Math.PI) / Math.sqrt(1 - zeta * zeta));
      // Retune the shaper gradually: a sudden change while the boom moves would
      // itself shift the axes and kick the load.
      const retune = 1 - Math.exp(-dt / 0.8);
      s.shaperHalf += (halfPeriodNow - s.shaperHalf) * retune;
      s.shaperK += (Know - s.shaperK) * retune;
      const halfPeriod = s.shaperHalf;
      const a1 = 1 / (1 + s.shaperK), a2 = s.shaperK / (1 + s.shaperK);

      const prevSlewV = s.slewV;
      if (shapingActive && moveAllowed) {
        [s.refSlew, s.refSlewV] = drive(s.refSlew, s.refSlewV, tSlew, SHAPED_DYN.slew, dt, true);
        [s.refMain, s.refMainV] = drive(s.refMain, s.refMainV, tMain, SHAPED_DYN.main, dt, true);
        [s.refJib, s.refJibV] = drive(s.refJib, s.refJibV, tJib, SHAPED_DYN.jib, dt, true);
        s.hist.push({ slew: s.refSlew, main: s.refMain, jib: s.refJib });
        if (s.hist.length > SHAPER_HISTORY) s.hist.shift();
        const old = sampleHistory(s.hist, halfPeriod, dt);
        const nSlew = a1 * s.refSlew + a2 * old.slew;
        const nMain = a1 * s.refMain + a2 * old.main;
        const nJib = a1 * s.refJib + a2 * old.jib;
        s.slewV = (nSlew - s.slew) / dt; s.slew = nSlew;
        s.mainV = (nMain - s.main) / dt; s.main = nMain;
        s.jibV = (nJib - s.jib) / dt; s.jib = nJib;
      } else {
        [s.slew, s.slewV] = drive(s.slew, s.slewV, tSlew, AXIS_DYN.slew, dt, moveAllowed);
        [s.main, s.mainV] = drive(s.main, s.mainV, tMain, AXIS_DYN.main, dt, moveAllowed);
        [s.jib, s.jibV] = drive(s.jib, s.jibV, tJib, AXIS_DYN.jib, dt, moveAllowed);
        // Keep the shaper's reference on the real axes so it takes over without a bump.
        s.refSlew = s.slew; s.refSlewV = s.slewV;
        s.refMain = s.main; s.refMainV = s.mainV;
        s.refJib = s.jib; s.refJibV = s.jibV;
        s.hist = [];
      }
      [s.wire, s.wireV] = drive(s.wire, s.wireV, tWire, AXIS_DYN.wire, dt, moveAllowed);

      // 5. Pendulum sway in two planes.
      //    In/out: forced by the jib tip accelerating along the boom (luff + knuckle).
      //    Sideways: forced by the tip accelerating round the slew circle.
      //    Wind blows outboard; how it splits between the two depends on where the boom points.
      let fk = craneFk(s.main, s.jib);
      const tipVel = (fk.tx - s.prevTipX) / dt;
      const tipAcc = (tipVel - s.prevTipVel) / dt;
      s.prevTipX = fk.tx;
      s.prevTipVel = tipVel;
      const slewTangAcc = ((s.slewV - prevSlewV) / dt) * rad(1) * fk.tx; // m/s² at the tip
      const omega2 = omega * omega;
      const windForce = (s.windKt - 18) * 0.0012;
      const windAngle = rad(s.slew - LANDING_SLEW);
      const swayAcc = -omega2 * Math.sin(s.swayRad) - damping * s.swayVel
        - (tipAcc * LOAD_COUPLING * Math.cos(s.swayRad)) / wireLen + windForce * Math.cos(windAngle);
      const swaySideAcc = -omega2 * Math.sin(s.swaySideRad) - damping * s.swaySideVel
        - (slewTangAcc * LOAD_COUPLING * Math.cos(s.swaySideRad)) / wireLen - windForce * Math.sin(windAngle);
      s.swayVel += swayAcc * dt;
      s.swayRad += s.swayVel * dt;
      s.swaySideVel += swaySideAcc * dt;
      s.swaySideRad += s.swaySideVel * dt;
      const maxSway = rad(25);
      if (Math.abs(s.swayRad) > maxSway) { s.swayRad = Math.sign(s.swayRad) * maxSway; s.swayVel = 0; }
      if (Math.abs(s.swaySideRad) > maxSway) { s.swaySideRad = Math.sign(s.swaySideRad) * maxSway; s.swaySideVel = 0; }

      // 5b. Load collisions. If the container would run into the ship's side, the barge,
      //     deck cargo or the crane itself, everything goes back to where it was at the
      //     start of the tick and stops dead — the load is stuck until the operator backs off.
      s.simT += dt;
      if (s.cargoState === "carried") {
        const h = hookStatus(s);
        const bottom = h.z - CONTAINER_H_M;
        if (loadHits(h.u, h.v, bottom)) {
          Object.assign(s, before);
          s.slewV = 0; s.mainV = 0; s.jibV = 0; s.wireV = 0;
          s.swayVel = 0; s.swaySideVel = 0; s.prevTipVel = 0;
          s.refSlew = s.slew; s.refSlewV = 0; s.refMain = s.main; s.refMainV = 0; s.refJib = s.jib; s.refJibV = 0;
          s.hist = [];
          fk = craneFk(s.main, s.jib);
          if (s.simT - s.contactT > CONTACT_GAP_S) {
            s.impactT = s.simT;
            if (s.run.active) s.run.hits += 1;
          }
          s.contactT = s.simT;
        } else if (bottom <= WATER_Z + 0.05 && h.rest.floor === WATER_Z) {
          // Dipped in the sea
          if (s.simT - s.splashContactT > CONTACT_GAP_S) {
            s.splashT = s.simT;
            if (s.run.active) s.run.hits += 1;
          }
          s.splashContactT = s.simT;
        }
      }
      if (s.run.active && mode === "semi") s.run.assisted = true;

      // 6. Hook load: ramps during connect/release, dynamic factor while carried
      if (s.cargoState === "carried") {
        // Dynamic amplification on the load cell — modest, like a real crane
        const dyn = 1 + Math.hypot(s.swayVel, s.swaySideVel) * 0.16 + Math.abs(s.wireV) * 0.05;
        const target = CONTAINER_T * dyn;
        s.hookLoadT += (target - s.hookLoadT) * 0.25 + (Math.random() - 0.5) * 0.04;
      } else if (mode === "auto" && s.autoStep === 2) {
        s.hookLoadT = CONTAINER_T * clamp(s.connectT / 1.2, 0, 1); // load transfer
      } else {
        s.hookLoadT *= 0.78; // release / slack
        if (s.hookLoadT < 0.05) s.hookLoadT = 0;
      }

      // 7. Hydraulics: demand from axis motion + held load moment
      const demand =
        Math.abs(s.slewV) / AXIS_DYN.slew.vmax +
        Math.abs(s.mainV) / AXIS_DYN.main.vmax +
        Math.abs(s.jibV) / AXIS_DYN.jib.vmax +
        Math.abs(s.wireV) / AXIS_DYN.wire.vmax;
      s.motorTorque = Math.min(100, demand * 38 + (s.hookLoadT / SWL_RATED_T) * 30);
      const targetBar = 192 + s.motorTorque * 0.42 + s.hookLoadT * 1.6 - (running ? 0 : 7);
      s.hydraulicBar += (targetBar - s.hydraulicBar) * 0.15 + (Math.random() - 0.5) * 0.6;

      // 8. Water + step progress
      s.waterPhase = (s.waterPhase + dt * 0.18) % 1;
      let stepProgress = 0;
      if (mode === "auto") {
        if (s.autoStep === 2) stepProgress = clamp(s.connectT / 1.4, 0, 1);
        else if (s.autoStep === 6) stepProgress = clamp(s.connectT / 3.5, 0, 1);
        else {
          // distance-based estimate toward the step's done condition
          const hookZ = fk.tz - s.wire;
          const pick = polarOf(s.cargoU, s.cargoV);
          const top = s.cargoZ + CONTAINER_H_M;
          const targets: Record<number, number> = {
            0: Math.abs(s.slew - pick.slew) / 9 + Math.abs(fk.tx - pick.r) + Math.abs(hookZ - (top + HOVER_Z - CONTAINER_H_M)) / 2,
            1: Math.abs(hookZ - top),
            3: Math.abs(hookZ - TRANSIT_Z),
            4: Math.abs(s.slew - LANDING_SLEW) / 9 + Math.abs(fk.tx - LANDING_R),
            5: Math.abs(hookZ - LAND_HOOK_Z),
          };
          const d = targets[s.autoStep] ?? 0;
          if (d > s.stepEntryDist) s.stepEntryDist = d;
          stepProgress = s.stepEntryDist > 0.01 ? clamp(1 - d / s.stepEntryDist, 0, 1) : 1;
        }
      }

      // 9. Elastic deflection under load (visual)
      const deflectDeg = -(s.hookLoadT / SWL_RATED_T) * 0.9 * (fk.tx / (16 + 11));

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
      }
      s.cargoState = "carried";
    }
  };

  const hookHint = hookCarrying
    ? render.canRelease
      ? render.inZone ? t("liveDemo.controls.hookHintReleaseInZone") : t("liveDemo.controls.hookHintReleaseReady")
      : render.resting ? t("liveDemo.controls.hookHintUnsupported") : t("liveDemo.controls.hookHintSetDown")
    : render.canAttach ? t("liveDemo.controls.hookHintAttachReady") : t("liveDemo.controls.hookHintToPickup");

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
              <div className="aspect-[4/3] sm:aspect-[16/9]">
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
                      run={{ active: render.runActive, elapsed: render.runElapsed, hits: render.runHits }}
                      result={lastResult && Date.now() - lastResult.date < 8000 ? lastResult : null}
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
                      }}
                    />
                  </Suspense>
                ) : (
                  <div className="flex h-full items-center justify-center p-6 text-center font-mono text-xs text-muted-foreground">
                    {t("liveDemo.scene.noWebgl")}
                  </div>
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
