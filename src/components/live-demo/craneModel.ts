/**
 * Shared kinematic model for the knuckle-boom deck crane.
 * All lengths in metres, angles in degrees, loads in tonnes.
 * Side view: outreach (R) grows to the LEFT on screen, heights (Z) are
 * metres above the main deck datum.
 */

export const L_MAIN = 16; // main boom length
export const L_JIB = 11; // knuckle jib length
export const PIVOT_Z = 4; // boom pivot height above main deck

// Axis travel limits
export const SLEW_MIN = 0;
export const SLEW_MAX = 180;
export const MAIN_MIN = 25;
export const MAIN_MAX = 80;
export const JIB_MIN = 5; // fold angle: 0 = straight extension of main boom
export const JIB_MAX = 150;
export const WIRE_MIN = 1;
export const WIRE_MAX = 28;

// Load chart
export const SWL_RATED_T = 12; // max hook load near pedestal
export const MOMENT_LIMIT_TM = 150; // load moment limit (t·m)
export const CONTAINER_T = 5.8; // cargo mass
export const CONTAINER_H_M = 2.6;
export const CONTAINER_W_M = 3.0;

// Work zones (slew sectors + radial windows)
export const PICKUP_SLEW = 25;
export const LANDING_SLEW = 155;
export const SECTOR_HALF = 12; // ± degrees considered "in sector"
export const PICKUP_R = 9; // container position on own deck
export const LANDING_R = 21; // container position on barge
export const BARGE_DECK_Z = -3; // barge deck below main deck
export const WATER_Z = -4; // sea surface below main deck
export const ZONE_HALF_R = 2.2; // radial tolerance for the zones

const rad = (d: number) => (d * Math.PI) / 180;

// --- Plan (top view) geometry ---
// Pedestal at the origin. u points outboard (towards the barge), v points
// forward. The landing sector looks straight outboard; slew 0..180° sweeps
// from inboard-aft, round the stern side, to outboard-forward. The other half
// is closed off by the superstructure forward of the crane.
export interface PlanRect { u0: number; u1: number; v0: number; v1: number }
export const HULL: PlanRect = { u0: -14, u1: 13.5, v0: -45, v1: 32 };
export const BARGE: PlanRect = { u0: 16.5, u1: 25.5, v0: -14, v1: 14 };
export const SUPERSTRUCTURE: PlanRect = { u0: -11, u1: 7, v0: 14, v1: 24 };

/** Unit vector of the boom in plan for a slew angle. */
export const slewDir = (slewDeg: number): { u: number; v: number } => {
  const a = rad(slewDeg - LANDING_SLEW);
  return { u: Math.cos(a), v: Math.sin(a) };
};

/** Where a ray from the pedestal along `dir` is inside `rect`, as [rIn, rOut] (can be negative). */
export const rayThrough = (dir: { u: number; v: number }, rect: PlanRect): [number, number] | null => {
  let t0 = -Infinity, t1 = Infinity;
  for (const [d, lo, hi] of [[dir.u, rect.u0, rect.u1], [dir.v, rect.v0, rect.v1]]) {
    if (Math.abs(d) < 1e-9) {
      if (lo > 0 || hi < 0) return null;
      continue;
    }
    const a = lo / d, b = hi / d;
    t0 = Math.max(t0, Math.min(a, b));
    t1 = Math.min(t1, Math.max(a, b));
  }
  return t0 < t1 ? [t0, t1] : null;
};

const inRect = (u: number, v: number, r: PlanRect) => u >= r.u0 && u <= r.u1 && v >= r.v0 && v <= r.v1;

/** Height of whatever lies under the boom at outreach `r` and slew `slewDeg`: own deck, barge deck or sea. */
export const surfaceAt = (r: number, slewDeg: number): number => {
  const d = slewDir(slewDeg);
  const u = r * d.u, v = r * d.v;
  if (inRect(u, v, HULL)) return 0;
  if (inRect(u, v, BARGE)) return BARGE_DECK_Z;
  return WATER_Z;
};

export interface CraneFk {
  /** knuckle joint */
  kx: number;
  kz: number;
  /** jib tip (sheave) */
  tx: number;
  tz: number;
  /** jib absolute angle above horizontal (deg) */
  jibAbsDeg: number;
}

/** Forward kinematics: boom angles → knuckle + tip position (R, Z). */
export const craneFk = (mainDeg: number, jibFoldDeg: number): CraneFk => {
  const jibAbsDeg = mainDeg - jibFoldDeg;
  const kx = L_MAIN * Math.cos(rad(mainDeg));
  const kz = PIVOT_Z + L_MAIN * Math.sin(rad(mainDeg));
  return {
    kx,
    kz,
    tx: kx + L_JIB * Math.cos(rad(jibAbsDeg)),
    tz: kz + L_JIB * Math.sin(rad(jibAbsDeg)),
    jibAbsDeg,
  };
};

/**
 * Inverse kinematics: desired tip (R, Z) → { mainDeg, jibFoldDeg }.
 * Elbow-up solution (knuckle above the pivot–tip chord), as a real
 * knuckle-boom crane articulates.
 */
export const craneIk = (R: number, Z: number): { mainDeg: number; jibFoldDeg: number } => {
  const dx = R;
  const dz = Z - PIVOT_Z;
  let D = Math.hypot(dx, dz);
  D = Math.max(Math.abs(L_MAIN - L_JIB) + 0.5, Math.min(L_MAIN + L_JIB - 0.5, D));

  const a = Math.atan2(dz, dx);
  const cosKnee = (L_MAIN * L_MAIN + L_JIB * L_JIB - D * D) / (2 * L_MAIN * L_JIB);
  const knee = Math.acos(Math.max(-1, Math.min(1, cosKnee))); // angle between links
  const cosShoulder = (D * D + L_MAIN * L_MAIN - L_JIB * L_JIB) / (2 * D * L_MAIN);
  const shoulder = Math.acos(Math.max(-1, Math.min(1, cosShoulder)));

  const mainDeg = ((a + shoulder) * 180) / Math.PI;
  const jibFoldDeg = 180 - (knee * 180) / Math.PI;
  return {
    mainDeg: Math.max(MAIN_MIN, Math.min(MAIN_MAX, mainDeg)),
    jibFoldDeg: Math.max(JIB_MIN, Math.min(JIB_MAX, jibFoldDeg)),
  };
};

/** Safe working load at a given outreach — load-moment limited. */
export const swlAt = (outreachM: number): number =>
  Math.min(SWL_RATED_T, MOMENT_LIMIT_TM / Math.max(3, outreachM));

export const inSector = (slewDeg: number, sectorDeg: number): boolean =>
  Math.abs(slewDeg - sectorDeg) <= SECTOR_HALF;
