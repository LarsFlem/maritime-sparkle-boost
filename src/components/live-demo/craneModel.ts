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

export const planAt = (r: number, slewDeg: number): { u: number; v: number } => {
  const d = slewDir(slewDeg);
  return { u: r * d.u, v: r * d.v };
};

/** Outreach and slew angle that put the jib tip over plan point (u, v). */
export const polarOf = (u: number, v: number): { r: number; slew: number } => ({
  r: Math.hypot(u, v),
  slew: LANDING_SLEW + (Math.atan2(v, u) * 180) / Math.PI,
});

// --- Cargo, zones and obstacles ---
// The cargo is a 20 ft container lying fore-and-aft. It keeps that heading on
// the hook (tag lines), so in plan it is always an axis-aligned rectangle.
export const CONT_L = 6.0; // along the ship (v)
export const CONT_B = 2.5; // across the ship (u)

export const PICKUP_SPOT = planAt(PICKUP_R, PICKUP_SLEW);
export const LANDING_SPOT = planAt(LANDING_R, LANDING_SLEW);
/** Where the container starts, marked on deck. */
export const PICKUP_ZONE: PlanRect = {
  u0: PICKUP_SPOT.u - 3, u1: PICKUP_SPOT.u + 3, v0: PICKUP_SPOT.v - 5, v1: PICKUP_SPOT.v + 5,
};
/** The container must end up wholly inside this area on the barge. */
export const LANDING_ZONE: PlanRect = { u0: 17.5, u1: 24.5, v0: -7, v1: 7 };

export const footprintAt = (u: number, v: number): PlanRect => ({
  u0: u - CONT_B / 2, u1: u + CONT_B / 2, v0: v - CONT_L / 2, v1: v + CONT_L / 2,
});
export const rectsOverlap = (a: PlanRect, b: PlanRect, margin = 0) =>
  a.u0 < b.u1 - margin && a.u1 > b.u0 + margin && a.v0 < b.v1 - margin && a.v1 > b.v0 + margin;
export const rectContains = (outer: PlanRect, inner: PlanRect, slack = 0) =>
  inner.u0 >= outer.u0 - slack && inner.u1 <= outer.u1 + slack && inner.v0 >= outer.v0 - slack && inner.v1 <= outer.v1 + slack;
export const pointIn = (u: number, v: number, r: PlanRect) => u >= r.u0 && u <= r.u1 && v >= r.v0 && v <= r.v1;

/** Containers already stowed on deck. The first two sit in the swing path, so the load has to be lifted over them. */
export interface DeckCargo { u: number; v: number; tiers: number }
export const DECK_CARGO: DeckCargo[] = [
  { u: 3, v: -14, tiers: 1 },
  { u: 5.6, v: -14, tiers: 1 },
  { u: -8, v: -33, tiers: 2 },
  { u: -4.6, v: -33, tiers: 1 },
];

/** Surfaces something can rest on: own deck, barge deck and the tops of the deck cargo. */
const SURFACES: { rect: PlanRect; z: number }[] = [
  { rect: HULL, z: 0 },
  { rect: BARGE, z: BARGE_DECK_Z },
  ...DECK_CARGO.map((c) => ({ rect: footprintAt(c.u, c.v), z: c.tiers * CONTAINER_H_M })),
];

/** Height of the highest surface under plan point (u, v); the sea if there is none. */
export const surfacePlan = (u: number, v: number): number =>
  SURFACES.reduce((z, s) => (pointIn(u, v, s.rect) ? Math.max(z, s.z) : z), WATER_Z);

/** Height of whatever lies under the boom at outreach `r` and slew `slewDeg`. */
export const surfaceAt = (r: number, slewDeg: number): number => {
  const p = planAt(r, slewDeg);
  return surfacePlan(p.u, p.v);
};

/**
 * What a container centred on (u, v) would sit on: the highest surface under
 * any part of it. It is only `supported` if that surface carries all of it —
 * a container half over the ship's side would tip.
 */
export const restingOn = (u: number, v: number) => {
  const fp = footprintAt(u, v);
  let floor = WATER_Z;
  let support: PlanRect | null = null;
  for (const s of SURFACES) {
    if (rectsOverlap(fp, s.rect) && s.z > floor) { floor = s.z; support = s.rect; }
  }
  return {
    floor,
    supported: support !== null && rectContains(support, fp, 0.25),
    onBarge: support === BARGE,
  };
};

/** Solid things the load can hit, with their height range (m above main deck). */
interface Box3 extends PlanRect { z0: number; z1: number }
const OBSTACLES: Box3[] = [
  { ...HULL, z0: -7.5, z1: 0 },
  { ...BARGE, z0: BARGE_DECK_Z - 3, z1: BARGE_DECK_Z },
  { ...SUPERSTRUCTURE, z0: 0, z1: 7 },
  { u0: -2.6, u1: 2.6, v0: -2.6, v1: 2.6, z0: 0, z1: 4.9 }, // crane pedestal and house
  ...DECK_CARGO.map((c) => ({ ...footprintAt(c.u, c.v), z0: 0, z1: c.tiers * CONTAINER_H_M })),
];

/**
 * Does a container centred on (u, v) with its bottom at `zBottom` run into
 * something? Settling onto a surface from above is not a hit (the hoist stops
 * on it); only going in from the side, more than 0.3 m below the top, counts.
 */
export const loadHits = (u: number, v: number, zBottom: number): boolean => {
  const fp = footprintAt(u, v);
  const zTop = zBottom + CONTAINER_H_M;
  return OBSTACLES.some((b) => rectsOverlap(fp, b, 0.05) && zBottom < b.z1 - 0.3 && zTop > b.z0 + 0.05);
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
