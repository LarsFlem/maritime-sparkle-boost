// Crane simulation: one 10 Hz tick of the knuckle-boom crane, its load and the
// auto sequence, as a plain function of the state. The page runs it for the
// live crane; the challenge also runs it ahead of time for the PLC ghost.
import {
  craneFk, craneIk, swlAt, slewDir, polarOf, surfacePlan, restingOn, loadHits,
  footprintAt, rectContains, rectsOverlap, pointIn,
  SLEW_MIN, SLEW_MAX, MAIN_MIN, MAIN_MAX, JIB_MIN, JIB_MAX, WIRE_MIN, WIRE_MAX,
  CONTAINER_T, CONTAINER_H_M, SWL_RATED_T,
  PICKUP_SLEW, LANDING_SLEW, LANDING_R, BARGE_DECK_Z, WATER_Z,
  PICKUP_SPOT, LANDING_ZONE,
} from "./craneModel";

export type CraneMode = "manual" | "semi" | "auto";
export interface AxisCmd { slew: number; main: number; jib: number; wire: number }

/**
 * Lever demands per axis, -1..1: slew + = clockwise, hoist + = up, main boom
 * + = up, knuckle + = jib out. How the two cabin levers map onto these is up to
 * the input layer (left lever: slew and main boom, right lever: knuckle and winch).
 */
export interface StickInput { slew: number; hoist: number; main: number; knuckle: number; slow: boolean }
export const NO_STICK: StickInput = { slew: 0, hoist: 0, main: 0, knuckle: 0, slow: false };
const STICK_SLOW = 0.3;
// The hoist stays position-controlled (so it still stops on the deck): its
// command leads the wire by deflection x top speed x this time, and with the
// drive's position gain of 1.8 /s the wire then runs at deflection x top speed.
const STICK_LEAD_S = 1 / 1.8;

// --- Sim constants ---
export const TICK_MS = 100; // 10 Hz

// Axis dynamics: max speed + acceleration per axis (real units/s)
export const AXIS_DYN = {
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
export const LAND_HOOK_Z = BARGE_DECK_Z + CONTAINER_H_M; // hook when container sits on barge

// Initial pose = IK solution for the pickup tip position
export const INIT = { slew: PICKUP_SLEW, main: 79, jib: 136, wire: 5 };
// Jib-tip outreach in the initial pose. The sway model differentiates the tip
// position, so it must start here (not at 0) or the first tick reads as a 90 m/s jerk.
export const TIP0 = craneFk(INIT.main, INIT.jib).tx;

type ShaperSample = { slew: number; main: number; jib: number };
export type CargoState = "deck" | "carried" | "landed";

// Hooking on and setting down
const ATTACH_TOL_M = 1.8;  // hook within this distance of the container's top centre
const ATTACH_TOL_Z = 0.5;
const REST_TOL_Z = 0.35;   // container bottom this close to the surface counts as resting
const CONTACT_GAP_S = 1.0; // a new hit is counted after this long without contact

/** A fresh container somewhere in the pickup zone. */
export const randomSpawn = () => ({
  u: PICKUP_SPOT.u + (Math.random() - 0.5) * 1.6,
  v: PICKUP_SPOT.v + (Math.random() - 0.5) * 3,
});

export const makeSimState = () => ({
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
  // Levers in charge of slew, boom and knuckle (speed control) until everything has stopped
  stickMode: false,
});
export type SimState = ReturnType<typeof makeSimState>;

/** Where the hook is (plan + height) and what it can do from there. */
export const hookStatus = (s: SimState) => {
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


export const clamp = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, v));
export const rad = (d: number) => (d * Math.PI) / 180;

/** Trapezoidal axis drive: accel-limited velocity toward a clamped velocity command. */
const drive = (
  pos: number, vel: number, target: number,
  dyn: { vmax: number; acc: number }, dt: number, enabled: boolean
): [number, number] => {
  const vCmd = enabled ? clamp((target - pos) * 1.8, -dyn.vmax, dyn.vmax) : 0;
  const newVel = vel + clamp(vCmd - vel, -dyn.acc * dt * (enabled ? 1 : 2), dyn.acc * dt * (enabled ? 1 : 2));
  return [pos + newVel * dt, newVel];
};

/**
 * Speed-controlled axis drive for the levers: ramps towards the commanded speed
 * and, when the lever is let go, ramps down and stops where it is — no swing back
 * to a target. Brakes in time for the travel limits.
 */
const driveRate = (
  pos: number, vel: number, vTarget: number,
  dyn: { vmax: number; acc: number }, dt: number, lo: number, hi: number,
): [number, number] => {
  let vt = clamp(vTarget, -dyn.vmax, dyn.vmax);
  const brake = (v: number) => (v * v) / (2 * dyn.acc);
  if (vt > 0 && pos + brake(Math.max(vel, 0)) >= hi) vt = 0;
  if (vt < 0 && pos - brake(Math.max(-vel, 0)) <= lo) vt = 0;
  const v = vel + clamp(vt - vel, -dyn.acc * dt, dyn.acc * dt);
  const p = clamp(pos + v * dt, lo, hi);
  return [p, p <= lo || p >= hi ? 0 : v];
};


export interface SimInput {
  mode: CraneMode;
  running: boolean;
  eStop: boolean;
  /** Operator position commands (the sliders) */
  cmd: AxisCmd;
  /** Joysticks; while deflected they drive the axes at a rate instead of to a position */
  stick?: StickInput | null;
}

export interface SimStep {
  rawSlew: number;
  stepProgress: number;
  shapingActive: boolean;
  halfPeriod: number;
  deflectDeg: number;
  fk: ReturnType<typeof craneFk>;
  /** New position commands when the joysticks moved them, so the sliders can follow */
  cmd: AxisCmd | null;
}

/** Advance the simulation by one tick (TICK_MS). Mutates `s`. */
export const stepSim = (s: SimState, input: SimInput): SimStep => {
  const { mode, running, eStop } = input;
  const dt = TICK_MS / 1000;
  const moveAllowed = running && !eStop;

  // 1. Wind
  s.windPhase += dt * 0.06;
  const baseWind = 18 + Math.sin(s.windPhase * 2 * Math.PI) * 9 + Math.sin(s.windPhase * 7) * 3;
  s.windKt = Math.max(0, baseWind + (Math.random() - 0.5) * 1.2);

  // 2. Targets per mode
  // Levers (manual / anti-sway): slew, main boom and knuckle are speed-controlled
  // while a lever is out and until they have come to rest; the hoist leads its
  // position command. In anti-sway the speed drives the shaper's reference, so
  // starts and stops are shaped too.
  const st = input.stick;
  const stickActive = !!st && (st.slew !== 0 || st.hoist !== 0 || st.main !== 0 || st.knuckle !== 0);
  const canStick = !!st && mode !== "auto" && moveAllowed;
  if (!canStick) s.stickMode = false;
  else if (stickActive) s.stickMode = true;
  const shapedNow = mode !== "manual";
  const kStick = st?.slow ? STICK_SLOW : 1;
  const rate = s.stickMode && st ? {
    slew: st.slew * kStick * AXIS_DYN.slew.vmax,
    main: st.main * kStick * AXIS_DYN.main.vmax,
    jib: -st.knuckle * kStick * AXIS_DYN.jib.vmax,
  } : null;
  let stickCmd: AxisCmd | null = null;
  if (s.stickMode && st) {
    stickCmd = {
      slew: shapedNow ? s.refSlew : s.slew,
      main: shapedNow ? s.refMain : s.main,
      jib: shapedNow ? s.refJib : s.jib,
      wire: clamp(s.wire - st.hoist * kStick * STICK_LEAD_S * AXIS_DYN.wire.vmax, WIRE_MIN, WIRE_MAX),
    };
    // Keep the smoothed targets on the axes so slider control takes over without a jump.
    s.smSlew = stickCmd.slew; s.smMain = stickCmd.main; s.smJib = stickCmd.jib;
  }
  const cmd = stickCmd ?? input.cmd;
  let tSlew = s.smSlew, tMain = s.smMain, tJib = s.smJib, tWire = s.smWire;
  let rawSlew = cmd.slew;
  let rawMain = cmd.main;
  let rawJib = cmd.jib;
  let rawWire = cmd.wire;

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
  if (s.momTrip && rate && craneFk(refMain + rate.main * dt, refJib + rate.jib * dt).tx > craneFk(refMain, refJib).tx + 0.001) {
    rate.main = 0; rate.jib = 0;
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
    if (rate) {
      [s.refSlew, s.refSlewV] = driveRate(s.refSlew, s.refSlewV, rate.slew, SHAPED_DYN.slew, dt, SLEW_MIN, SLEW_MAX);
      [s.refMain, s.refMainV] = driveRate(s.refMain, s.refMainV, rate.main, SHAPED_DYN.main, dt, MAIN_MIN, MAIN_MAX);
      [s.refJib, s.refJibV] = driveRate(s.refJib, s.refJibV, rate.jib, SHAPED_DYN.jib, dt, JIB_MIN, JIB_MAX);
    } else {
      [s.refSlew, s.refSlewV] = drive(s.refSlew, s.refSlewV, tSlew, SHAPED_DYN.slew, dt, true);
      [s.refMain, s.refMainV] = drive(s.refMain, s.refMainV, tMain, SHAPED_DYN.main, dt, true);
      [s.refJib, s.refJibV] = drive(s.refJib, s.refJibV, tJib, SHAPED_DYN.jib, dt, true);
    }
    s.hist.push({ slew: s.refSlew, main: s.refMain, jib: s.refJib });
    if (s.hist.length > SHAPER_HISTORY) s.hist.shift();
    const old = sampleHistory(s.hist, halfPeriod, dt);
    const nSlew = a1 * s.refSlew + a2 * old.slew;
    const nMain = a1 * s.refMain + a2 * old.main;
    const nJib = a1 * s.refJib + a2 * old.jib;
    s.slewV = (nSlew - s.slew) / dt; s.slew = nSlew;
    s.mainV = (nMain - s.main) / dt; s.main = nMain;
    s.jibV = (nJib - s.jib) / dt; s.jib = nJib;
  } else if (rate) {
    [s.slew, s.slewV] = driveRate(s.slew, s.slewV, rate.slew, AXIS_DYN.slew, dt, SLEW_MIN, SLEW_MAX);
    [s.main, s.mainV] = driveRate(s.main, s.mainV, rate.main, AXIS_DYN.main, dt, MAIN_MIN, MAIN_MAX);
    [s.jib, s.jibV] = driveRate(s.jib, s.jibV, rate.jib, AXIS_DYN.jib, dt, JIB_MIN, JIB_MAX);
    s.refSlew = s.slew; s.refSlewV = s.slewV;
    s.refMain = s.main; s.refMainV = s.mainV;
    s.refJib = s.jib; s.refJibV = s.jibV;
    s.hist = [];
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

  if (s.stickMode && !stickActive) {
    const still = (v: number) => Math.abs(v) < 0.05;
    const stopped = shapingActive
      ? still(s.refSlewV) && still(s.refMainV) && still(s.refJibV)
      : still(s.slewV) && still(s.mainV) && still(s.jibV);
    if (stopped && still(s.wireV)) {
      s.stickMode = false;
      stickCmd = {
        slew: shapingActive ? s.refSlew : s.slew,
        main: shapingActive ? s.refMain : s.main,
        jib: shapingActive ? s.refJib : s.jib,
        wire: s.wire,
      };
      s.smSlew = stickCmd.slew; s.smMain = stickCmd.main; s.smJib = stickCmd.jib; s.smWire = stickCmd.wire;
    }
  }

  return { rawSlew, stepProgress, shapingActive, halfPeriod, deflectDeg, fk, cmd: stickCmd };
};

// --- PLC ghost -------------------------------------------------------------

/** One recorded tick of the ghost crane, enough to draw it. */
export interface GhostFrame {
  slewDeg: number;
  mainDeg: number;
  jibFoldDeg: number;
  wireM: number;
  swayDeg: number;
  swaySideDeg: number;
  deflectDeg: number;
  cargoState: CargoState;
  cargoU: number;
  cargoV: number;
  cargoZ: number;
}

/**
 * Runs the auto sequence ahead of time from the moment a container is hooked on,
 * on a copy of the state: hoist, slew, reach out and land. Returns every tick so
 * it can be played back as a ghost next to the player, and `par` — how long the
 * PLC takes from hooking on to the container standing on the barge.
 */
export const simulateAutoFrom = (live: SimState, maxSeconds = 150): { frames: GhostFrame[]; par: number | null } => {
  const g: SimState = structuredClone(live);
  const dt = TICK_MS / 1000;
  // Bumpless hand-over to auto: commands, smoothing and shaper start from where the axes are.
  g.cargoState = "carried";
  g.autoStep = 3;
  g.stepEntryDist = 1;
  g.stickMode = false;
  g.run = { active: false, t0: 0, hits: 0, assisted: false };
  g.smSlew = g.slew; g.smMain = g.main; g.smJib = g.jib; g.smWire = g.wire;
  g.refSlew = g.slew; g.refSlewV = g.slewV; g.refMain = g.main; g.refMainV = g.mainV; g.refJib = g.jib; g.refJibV = g.jibV;
  g.hist = [];
  const frames: GhostFrame[] = [];
  let par: number | null = null;
  const deg = (r: number) => (r * 180) / Math.PI;
  for (let i = 0; i < maxSeconds / dt; i++) {
    const { deflectDeg } = stepSim(g, {
      mode: "auto", running: true, eStop: false,
      cmd: { slew: g.slew, main: g.main, jib: g.jib, wire: g.wire },
    });
    frames.push({
      slewDeg: g.slew, mainDeg: g.main, jibFoldDeg: g.jib, wireM: g.wire,
      swayDeg: deg(g.swayRad), swaySideDeg: deg(g.swaySideRad), deflectDeg,
      cargoState: g.cargoState, cargoU: g.cargoU, cargoV: g.cargoV, cargoZ: g.cargoZ,
    });
    if (par === null && (g.cargoState as CargoState) === "landed") par = (i + 1) * dt;
    // A little after landing is enough: the ghost then rests there.
    if (par !== null && (i + 1) * dt > par + 2) break;
  }
  return { frames, par };
};
