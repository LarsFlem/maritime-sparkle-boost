import {
  craneFk,
  CONTAINER_H_M,
  CONTAINER_W_M,
  PICKUP_R,
  LANDING_R,
  BARGE_DECK_Z,
  PICKUP_SLEW,
  LANDING_SLEW,
  SLEW_MIN,
  SLEW_MAX,
  L_MAIN,
  L_JIB,
  HULL,
  BARGE,
  SUPERSTRUCTURE,
  PlanRect,
  inSector,
  slewDir,
  rayThrough,
  surfaceAt,
} from "./craneModel";

interface CraneSceneProps {
  slewDeg: number;
  mainDeg: number;
  jibFoldDeg: number;
  wireM: number;
  /** Load swing in/out along the boom (deg), drawn in the side view */
  swayDeg: number;
  /** Load swing sideways from slewing (deg), drawn in the top view and sway indicator */
  swaySideDeg: number;
  /** Elastic boom deflection under load (visual only) */
  deflectDeg: number;
  cargoState: "deck" | "carried" | "landed";
  hookLoadT: number;
  windKt: number;
  running: boolean;
  eStop: boolean;
  waterPhase: number;
  modeLabel: string;
}

// --- Canvas mapping (viewBox 800 × 450) ---
const VB_W = 800;
const VB_H = 450;
const SCALE = 12; // px per metre
const PED_X = 665;
const DECK_Y = 348;
const WATER_Y = 396;

const mx = (r: number) => PED_X - r * SCALE;
const my = (z: number) => DECK_Y - z * SCALE;
const rad = (d: number) => (d * Math.PI) / 180;

const CONT_W = CONTAINER_W_M * SCALE;
const CONT_H = CONTAINER_H_M * SCALE;

// --- Top-view inset (plan). Outboard points left, as in the side view, forward points up. ---
const PLAN = { x: 10, y: 10, w: 150, h: 142, cx: 80, cy: 85, k: 2.3 };
const pu = (u: number) => PLAN.cx - u * PLAN.k;
const pv = (v: number) => PLAN.cy - v * PLAN.k;
const planRect = (r: PlanRect) => ({
  x: pu(r.u1), y: pv(r.v1), width: (r.u1 - r.u0) * PLAN.k, height: (r.v1 - r.v0) * PLAN.k,
});
const REACH = L_MAIN + L_JIB;
const CONT_PLAN = { du: 2.5, dv: 6 }; // container footprint seen from above (m)
const planAt = (r: number, slewDeg: number) => {
  const d = slewDir(slewDeg);
  return { u: r * d.u, v: r * d.v };
};
const PICKUP_PLAN = planAt(PICKUP_R, PICKUP_SLEW);
const LANDING_PLAN = planAt(LANDING_R, LANDING_SLEW);
const REACH_ARC = Array.from({ length: 37 }, (_, i) => {
  const p = planAt(REACH, SLEW_MIN + ((SLEW_MAX - SLEW_MIN) * i) / 36);
  return `${pu(p.u).toFixed(1)},${pv(p.v).toFixed(1)}`;
}).join(" ");

/** Container seen from above, centred on (u, v). */
const PlanContainer = ({ u, v, dashed }: { u: number; v: number; dashed?: boolean }) => (
  <rect
    x={pu(u) - (CONT_PLAN.du * PLAN.k) / 2} y={pv(v) - (CONT_PLAN.dv * PLAN.k) / 2}
    width={CONT_PLAN.du * PLAN.k} height={CONT_PLAN.dv * PLAN.k} rx={0.8}
    fill={dashed ? "none" : "hsl(22, 60%, 45%)"}
    stroke={dashed ? "hsl(200, 100%, 60%)" : "hsl(22, 70%, 30%)"}
    strokeOpacity={dashed ? 0.5 : 1} strokeWidth={0.8}
    strokeDasharray={dashed ? "2 1.5" : undefined}
  />
);

/** Tapered boom segment drawn as a polygon between two joints. */
const BoomSegment = ({
  x1, y1, x2, y2, w1, w2, glow,
}: { x1: number; y1: number; x2: number; y2: number; w1: number; w2: number; glow: boolean }) => {
  const a = Math.atan2(y2 - y1, x2 - x1);
  const px = Math.sin(a);
  const py = -Math.cos(a);
  const pts = [
    `${x1 + px * w1},${y1 + py * w1}`,
    `${x2 + px * w2},${y2 + py * w2}`,
    `${x2 - px * w2},${y2 - py * w2}`,
    `${x1 - px * w1},${y1 - py * w1}`,
  ].join(" ");
  return (
    <polygon
      points={pts}
      fill="url(#craneBoomGrad)"
      stroke="hsl(38, 70%, 40%)"
      strokeWidth={0.8}
      filter={glow ? "url(#craneGlow)" : undefined}
    />
  );
};

/** Hydraulic cylinder: thick barrel from anchor, thin rod to attachment. */
const Cylinder = ({
  x1, y1, x2, y2,
}: { x1: number; y1: number; x2: number; y2: number }) => {
  const bx = x1 + (x2 - x1) * 0.55;
  const by = y1 + (y2 - y1) * 0.55;
  return (
    <g>
      <line x1={x1} y1={y1} x2={bx} y2={by} stroke="hsl(210, 18%, 30%)" strokeWidth={6} strokeLinecap="round" />
      <line x1={x1} y1={y1} x2={bx} y2={by} stroke="hsl(210, 25%, 45%)" strokeWidth={3.5} strokeLinecap="round" />
      <line x1={bx} y1={by} x2={x2} y2={y2} stroke="hsl(195, 40%, 65%)" strokeWidth={2} strokeLinecap="round" />
      <circle cx={x1} cy={y1} r={2.5} fill="hsl(210, 25%, 45%)" />
      <circle cx={x2} cy={y2} r={2.5} fill="hsl(210, 25%, 45%)" />
    </g>
  );
};

const CraneScene = ({
  slewDeg,
  mainDeg,
  jibFoldDeg,
  wireM,
  swayDeg,
  swaySideDeg,
  deflectDeg,
  cargoState,
  hookLoadT,
  windKt,
  running,
  eStop,
  waterPhase,
  modeLabel,
}: CraneSceneProps) => {
  // FK with elastic deflection — the drawn structure is the loaded structure.
  const fk = craneFk(mainDeg + deflectDeg, jibFoldDeg);
  const pivot = { x: PED_X, y: my(4) };
  const knuckle = { x: mx(fk.kx), y: my(fk.kz) };
  const tip = { x: mx(fk.tx), y: my(fk.tz) };

  // Hook hangs from the tip, rotated by sway.
  const hookXm = fk.tx + wireM * Math.sin(rad(swayDeg));
  const hookZm = fk.tz - wireM * Math.cos(rad(swayDeg));
  const hook = { x: mx(hookXm), y: my(hookZm) };

  // The side view is a section along the boom: what it cuts through (own deck,
  // sea, barge) depends on where the crane is slewed.
  const dir = slewDir(slewDeg);
  const hullSec = rayThrough(dir, HULL) ?? [-12, 13.5];
  const deckEdgeR = hullSec[1];
  const hullBackX = Math.min(785, mx(hullSec[0]));
  const bargeHit = rayThrough(dir, BARGE);
  const bargeSec = bargeHit && bargeHit[1] > 0 ? [Math.max(0, bargeHit[0]), bargeHit[1]] : null;
  const landingInSection = !!bargeSec && LANDING_R > bargeSec[0] && LANDING_R < bargeSec[1];

  // Container placement
  const atPickupSector = inSector(slewDeg, PICKUP_SLEW);
  const atLandingSector = inSector(slewDeg, LANDING_SLEW);
  let contCx = 0, contTopY = 0, ghost = false, contSurfaceY = WATER_Y;
  let contVisible = true;
  if (cargoState === "deck") {
    contCx = mx(PICKUP_R);
    contTopY = my(CONTAINER_H_M);
    ghost = !atPickupSector;
    contSurfaceY = DECK_Y;
  } else if (cargoState === "landed") {
    contCx = mx(LANDING_R);
    contTopY = my(BARGE_DECK_Z + CONTAINER_H_M);
    ghost = !atLandingSector;
    contVisible = landingInSection;
    contSurfaceY = my(BARGE_DECK_Z);
  } else {
    contCx = hook.x;
    contTopY = hook.y + 6;
    ghost = false;
    contSurfaceY = my(surfaceAt(hookXm, slewDeg));
  }

  // Top view: boom, hook and the container where it really is.
  const tang = { u: -dir.v, v: dir.u }; // direction of increasing slew
  const sideM = wireM * Math.sin(rad(swaySideDeg));
  const planKnuckle = { u: fk.kx * dir.u, v: fk.kx * dir.v };
  const planTip = { u: fk.tx * dir.u, v: fk.tx * dir.v };
  const planHook = { u: hookXm * dir.u + sideM * tang.u, v: hookXm * dir.v + sideM * tang.v };
  const planCargo = cargoState === "deck" ? PICKUP_PLAN : cargoState === "landed" ? LANDING_PLAN : planHook;

  // Sway indicator: 2.4 px per degree, in/out horizontal (out = left), sideways vertical.
  const swayTotal = Math.hypot(swayDeg, swaySideDeg);
  const swayScale = Math.min(1, 28 / Math.max(0.01, swayTotal * 2.4));
  const swayDot = { x: -swayDeg * 2.4 * swayScale, y: -swaySideDeg * 2.4 * swayScale };
  const swayColor = swayTotal > 10 ? "hsl(0, 70%, 55%)" : swayTotal > 5 ? "hsl(38, 85%, 60%)" : "hsl(180, 70%, 55%)";
  const contBottomY = contTopY + CONT_H;
  const heightAbove = Math.max(0, (contSurfaceY - contBottomY) / SCALE);
  const shadowScale = Math.max(0.25, 1 - heightAbove / 30);
  const shadowOpacity = Math.max(0.06, 0.3 - heightAbove * 0.012);

  // Water surface
  const wavePoints: string[] = [];
  for (let i = 0; i <= 40; i++) {
    const x = (i / 40) * VB_W;
    const y = WATER_Y + Math.sin(waterPhase * Math.PI * 2 + i * 0.4) * 2.5;
    wavePoints.push(`${x},${y}`);
  }
  const wavePath = `M 0 ${VB_H} L ${wavePoints.join(" L ")} L ${VB_W} ${VB_H} Z`;

  const accentColor = eStop ? "hsl(0, 70%, 55%)" : "hsl(200, 100%, 60%)";
  const windArrowLen = Math.min(60, 10 + windKt * 1.4);

  return (
    <svg viewBox={`0 0 ${VB_W} ${VB_H}`} className="w-full h-full" preserveAspectRatio="xMidYMid meet">
      <defs>
        <linearGradient id="craneSkyGrad" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stopColor="hsl(210, 30%, 8%)" />
          <stop offset="100%" stopColor="hsl(205, 35%, 14%)" />
        </linearGradient>
        <linearGradient id="craneWaterGrad" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stopColor="hsl(210, 50%, 14%)" />
          <stop offset="100%" stopColor="hsl(215, 55%, 6%)" />
        </linearGradient>
        <linearGradient id="craneBoomGrad" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stopColor="hsl(38, 85%, 62%)" />
          <stop offset="100%" stopColor="hsl(38, 75%, 48%)" />
        </linearGradient>
        <linearGradient id="craneContainerGrad" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stopColor="hsl(22, 60%, 48%)" />
          <stop offset="100%" stopColor="hsl(22, 55%, 38%)" />
        </linearGradient>
        <pattern id="craneGrid" width="40" height="40" patternUnits="userSpaceOnUse">
          <path d="M 40 0 L 0 0 0 40" fill="none" stroke="hsl(200, 100%, 50%)" strokeOpacity="0.05" strokeWidth="0.5" />
        </pattern>
        <clipPath id="cranePlanClip">
          <rect x={PLAN.x} y={PLAN.y} width={PLAN.w} height={PLAN.h} rx={4} />
        </clipPath>
        <filter id="craneGlow" x="-50%" y="-50%" width="200%" height="200%">
          <feGaussianBlur stdDeviation="2" result="blur" />
          <feMerge>
            <feMergeNode in="blur" />
            <feMergeNode in="SourceGraphic" />
          </feMerge>
        </filter>
      </defs>

      {/* Sky + grid */}
      <rect width={VB_W} height={VB_H} fill="url(#craneSkyGrad)" />
      <rect width={VB_W} height={WATER_Y} fill="url(#craneGrid)" />
      <ellipse cx={VB_W / 2} cy={WATER_Y - 10} rx={VB_W * 0.55} ry={50} fill={accentColor} fillOpacity={0.05} />

      {/* Water */}
      <path d={wavePath} fill="url(#craneWaterGrad)" />
      {[0, 1, 2].map((i) => (
        <path key={i}
          d={`M 0 ${WATER_Y + 12 + i * 14} Q ${VB_W / 2} ${WATER_Y + 15 + i * 14} ${VB_W} ${WATER_Y + 12 + i * 14}`}
          stroke="hsl(200, 60%, 40%)" strokeOpacity={0.18 - i * 0.05} strokeWidth={0.6} fill="none" />
      ))}

      {/* Barge — only where the section along the boom crosses it */}
      {bargeSec && (
        <g>
          <path
            d={`M ${mx(bargeSec[1])} ${my(BARGE_DECK_Z)} L ${mx(bargeSec[0])} ${my(BARGE_DECK_Z)} L ${mx(bargeSec[0] + 0.5)} ${WATER_Y + 8} L ${mx(bargeSec[1] - 0.5)} ${WATER_Y + 8} Z`}
            fill="hsl(210, 20%, 14%)" stroke="hsl(210, 25%, 28%)" strokeWidth={1}
          />
          {bargeSec[1] - bargeSec[0] > 4 && [bargeSec[0] + 1.5, bargeSec[1] - 1.5].map((r) => (
            <circle key={r} cx={mx(r)} cy={my(BARGE_DECK_Z) + 8} r={2.5} fill="hsl(38, 70%, 50%)" fillOpacity={0.5} />
          ))}
          {atLandingSector && landingInSection && (
            <rect x={mx(LANDING_R) - CONT_W / 2 - 4} y={my(BARGE_DECK_Z) - 2} width={CONT_W + 8} height={4}
              fill="none" stroke={accentColor} strokeOpacity={0.45} strokeDasharray="4 3" strokeWidth={1} />
          )}
          {bargeSec[1] - bargeSec[0] > 4 && (
            <text x={mx(atLandingSector && landingInSection ? LANDING_R : (bargeSec[0] + bargeSec[1]) / 2)}
              y={WATER_Y + 22} textAnchor="middle" fontSize={9}
              fontFamily="monospace" fill="hsl(var(--muted-foreground))" opacity={0.7}>
              {atLandingSector && landingInSection ? "BARGE — LANDING" : "BARGE"}
            </text>
          )}
        </g>
      )}

      {/* Own vessel — the deck runs out to the ship's side in this slew direction */}
      <g>
        <path
          d={`M ${mx(deckEdgeR)} ${DECK_Y} L ${hullBackX} ${DECK_Y} L ${hullBackX - 10} ${WATER_Y - 4} L ${mx(deckEdgeR - 0.7)} ${WATER_Y - 4} Z`}
          fill="hsl(210, 20%, 14%)" stroke="hsl(210, 25%, 28%)" strokeWidth={1}
        />
        {[mx(deckEdgeR - 2), PED_X + 60, PED_X + 95].filter((x) => x < hullBackX - 15).map((x) => (
          <circle key={x} cx={x} cy={WATER_Y - 16} r={3} fill="hsl(38, 70%, 50%)" fillOpacity={0.5} />
        ))}
        {atPickupSector && (
          <>
            <rect x={mx(PICKUP_R) - CONT_W / 2 - 4} y={DECK_Y - 2} width={CONT_W + 8} height={4}
              fill="none" stroke={accentColor} strokeOpacity={0.45} strokeDasharray="4 3" strokeWidth={1} />
            <text x={mx(PICKUP_R)} y={DECK_Y - 9} textAnchor="middle" fontSize={9}
              fontFamily="monospace" fill="hsl(var(--muted-foreground))" opacity={0.7}>
              PICKUP
            </text>
          </>
        )}
      </g>

      {/* Container shadow */}
      {!ghost && contVisible && (
        <ellipse cx={contCx} cy={contSurfaceY + 2} rx={(CONT_W / 2) * shadowScale} ry={3.5 * shadowScale}
          fill="black" opacity={cargoState === "carried" ? shadowOpacity : 0.3} />
      )}

      {/* Pedestal + slew ring */}
      <g>
        <rect x={PED_X - 15} y={pivot.y + 10} width={30} height={DECK_Y - pivot.y - 10}
          fill="hsl(38, 55%, 38%)" stroke="hsl(38, 65%, 50%)" strokeWidth={0.8} />
        <ellipse cx={PED_X} cy={pivot.y + 12} rx={19} ry={5}
          fill="hsl(210, 18%, 22%)" stroke="hsl(38, 70%, 55%)" strokeWidth={1} />
        {/* King post up to pivot */}
        <rect x={PED_X - 9} y={pivot.y - 6} width={18} height={20}
          fill="hsl(38, 60%, 45%)" stroke="hsl(38, 70%, 55%)" strokeWidth={0.8} />
      </g>

      {/* Main boom + jib */}
      <BoomSegment x1={pivot.x} y1={pivot.y} x2={knuckle.x} y2={knuckle.y} w1={6} w2={4.5} glow={running && !eStop} />
      <BoomSegment x1={knuckle.x} y1={knuckle.y} x2={tip.x} y2={tip.y} w1={4} w2={2.5} glow={running && !eStop} />

      {/* Luffing cylinder: pedestal front → underside of main boom */}
      <Cylinder
        x1={PED_X - 13} y1={DECK_Y - 6}
        x2={pivot.x + (knuckle.x - pivot.x) * 0.48} y2={pivot.y + (knuckle.y - pivot.y) * 0.48 + 7}
      />
      {/* Knuckle cylinder: top of main boom → jib root */}
      <Cylinder
        x1={pivot.x + (knuckle.x - pivot.x) * 0.72} y1={pivot.y + (knuckle.y - pivot.y) * 0.72 - 8}
        x2={knuckle.x + (tip.x - knuckle.x) * 0.22} y2={knuckle.y + (tip.y - knuckle.y) * 0.22 - 5}
      />

      {/* Joints + tip sheave */}
      <circle cx={pivot.x} cy={pivot.y} r={6} fill="hsl(210, 15%, 18%)" stroke="hsl(38, 80%, 60%)" strokeWidth={1.5} />
      <circle cx={knuckle.x} cy={knuckle.y} r={5} fill="hsl(210, 15%, 18%)" stroke="hsl(38, 80%, 60%)" strokeWidth={1.4} />
      <circle cx={tip.x} cy={tip.y} r={4.5} fill="hsl(210, 15%, 18%)" stroke="hsl(38, 80%, 60%)" strokeWidth={1.2} />
      <circle cx={tip.x} cy={tip.y} r={1.5} fill="hsl(38, 80%, 60%)" />

      {/* Wire + hook block */}
      <line x1={tip.x} y1={tip.y} x2={hook.x} y2={hook.y}
        stroke={eStop ? "hsl(0, 60%, 60%)" : "hsl(180, 50%, 62%)"} strokeWidth={1.3} strokeOpacity={0.9} />
      <g transform={`translate(${hook.x}, ${hook.y}) rotate(${swayDeg * 0.8})`}>
        <rect x={-4} y={-7} width={8} height={9} rx={1.5}
          fill="hsl(210, 18%, 25%)" stroke="hsl(38, 80%, 55%)" strokeWidth={1} />
        <path d="M 0 2 C 0 6, -4 6, -4 9" fill="none" stroke="hsl(38, 80%, 55%)" strokeWidth={1.8} strokeLinecap="round" />
      </g>

      {/* Container */}
      {contVisible && (
      <g
        opacity={ghost ? 0.22 : 1}
        style={{
          transform: cargoState === "carried" ? `rotate(${swayDeg * 0.8}deg)` : "none",
          transformOrigin: `${contCx}px ${contTopY}px`,
          transformBox: "view-box" as const,
        }}
      >
        <rect x={contCx - CONT_W / 2} y={contTopY} width={CONT_W} height={CONT_H} rx={2}
          fill="url(#craneContainerGrad)" stroke="hsl(22, 70%, 28%)" strokeWidth={1}
          strokeDasharray={ghost ? "4 3" : undefined} />
        {[-12, -2, 8].map((off) => (
          <line key={off} x1={contCx + off} y1={contTopY + 3} x2={contCx + off} y2={contBottomY - 3}
            stroke="hsl(22, 70%, 30%)" strokeOpacity={0.5} strokeWidth={0.6} />
        ))}
        <text x={contCx} y={contTopY + CONT_H / 2 + 3} textAnchor="middle" fontSize={8}
          fontFamily="monospace" fill="hsl(38, 70%, 80%)" opacity={0.85}>
          MA-127
        </text>
        {/* Lifting slings when carried */}
        {cargoState === "carried" && (
          <>
            <line x1={contCx} y1={contTopY - 5} x2={contCx - CONT_W / 2 + 3} y2={contTopY}
              stroke="hsl(38, 60%, 55%)" strokeWidth={1} />
            <line x1={contCx} y1={contTopY - 5} x2={contCx + CONT_W / 2 - 3} y2={contTopY}
              stroke="hsl(38, 60%, 55%)" strokeWidth={1} />
          </>
        )}
      </g>
      )}
      {ghost && contVisible && (
        <text x={contCx} y={contTopY - 6} textAnchor="middle" fontSize={8} fontFamily="monospace"
          fill="hsl(var(--muted-foreground))" opacity={0.55}>
          {cargoState === "deck" ? `SLEW ${PICKUP_SLEW}°` : `SLEW ${LANDING_SLEW}°`}
        </text>
      )}

      {/* Top view (top-left): the crane slewing over own deck and the barge alongside */}
      <g>
        <rect x={PLAN.x} y={PLAN.y} width={PLAN.w} height={PLAN.h} rx={4}
          fill="hsl(212, 45%, 9%)" fillOpacity={0.9} stroke="hsl(var(--border))" strokeWidth={1} />
        <g clipPath="url(#cranePlanClip)">
          <rect {...planRect(HULL)} fill="hsl(210, 20%, 15%)" stroke="hsl(210, 25%, 32%)" strokeWidth={0.8} />
          <rect {...planRect(SUPERSTRUCTURE)} fill="hsl(210, 18%, 24%)" stroke="hsl(210, 25%, 36%)" strokeWidth={0.8} />
          <rect {...planRect(BARGE)} fill="hsl(210, 20%, 15%)" stroke="hsl(210, 25%, 32%)" strokeWidth={0.8} />
          {/* Working range: 0–180° slew at full reach */}
          <polyline points={`${pu(0)},${pv(0)} ${REACH_ARC} ${pu(0)},${pv(0)}`}
            fill={accentColor} fillOpacity={0.04}
            stroke="hsl(var(--muted-foreground))" strokeOpacity={0.35} strokeWidth={0.8} strokeDasharray="3 3" />
          {/* Pickup and landing spots */}
          <PlanContainer u={PICKUP_PLAN.u} v={PICKUP_PLAN.v} dashed />
          <PlanContainer u={LANDING_PLAN.u} v={LANDING_PLAN.v} dashed />
          <PlanContainer u={planCargo.u} v={planCargo.v} />
          {/* Boom: main boom to the knuckle, jib to the tip */}
          <line x1={pu(0)} y1={pv(0)} x2={pu(planKnuckle.u)} y2={pv(planKnuckle.v)}
            stroke="hsl(38, 85%, 58%)" strokeWidth={3.2} strokeLinecap="round" />
          <line x1={pu(planKnuckle.u)} y1={pv(planKnuckle.v)} x2={pu(planTip.u)} y2={pv(planTip.v)}
            stroke="hsl(38, 85%, 58%)" strokeWidth={2.2} strokeLinecap="round" />
          <line x1={pu(planTip.u)} y1={pv(planTip.v)} x2={pu(planHook.u)} y2={pv(planHook.v)}
            stroke="hsl(180, 50%, 62%)" strokeWidth={1} />
          <circle cx={pu(planHook.u)} cy={pv(planHook.v)} r={2} fill="hsl(180, 60%, 65%)" />
          <circle cx={pu(0)} cy={pv(0)} r={3.5} fill="hsl(210, 15%, 18%)" stroke="hsl(38, 80%, 60%)" strokeWidth={1.2} />
        </g>
        <text x={PLAN.x + 6} y={PLAN.y + 12} fontSize={8} fontFamily="monospace"
          fill="hsl(var(--muted-foreground))" opacity={0.8}>TOP VIEW</text>
        <text x={PLAN.x + PLAN.w - 6} y={PLAN.y + 12} textAnchor="end" fontSize={10} fontFamily="monospace"
          fill={accentColor}>SLEW {Math.round(slewDeg).toString().padStart(3, "0")}°</text>
        <text x={pu(BARGE.u1) + 1} y={pv(BARGE.v0) + 9} fontSize={7} fontFamily="monospace"
          fill="hsl(var(--muted-foreground))" opacity={0.7}>BARGE</text>
      </g>

      {/* Sway indicator: in/out horizontal (out to the left), sideways vertical */}
      <g transform="translate(212, 74)">
        <text x={0} y={-36} textAnchor="middle" fontSize={9} fontFamily="monospace"
          fill="hsl(var(--muted-foreground))" opacity={0.75}>SWAY</text>
        <circle r={24} fill="hsl(var(--background))" fillOpacity={0.5}
          stroke="hsl(0, 60%, 50%)" strokeOpacity={0.45} strokeWidth={1} />
        <circle r={12} fill="none" stroke="hsl(38, 80%, 55%)" strokeOpacity={0.45} strokeWidth={1} strokeDasharray="2 2" />
        <line x1={-28} y1={0} x2={28} y2={0} stroke="hsl(var(--muted-foreground))" strokeOpacity={0.35} strokeWidth={0.8} />
        <line x1={0} y1={-28} x2={0} y2={28} stroke="hsl(var(--muted-foreground))" strokeOpacity={0.35} strokeWidth={0.8} />
        <circle cx={swayDot.x} cy={swayDot.y} r={3.5} fill={swayColor}
          style={{ filter: `drop-shadow(0 0 3px ${swayColor})` }} />
        <text x={0} y={42} textAnchor="middle" fontSize={10} fontFamily="monospace" fill={swayColor}>
          {swayTotal.toFixed(1)}°
        </text>
      </g>

      {/* Wind indicator — blows outboard, towards the barge */}
      <g transform="translate(262, 40)">
        <text x={0} y={-4} fontSize={9} fontFamily="monospace" fill="hsl(var(--muted-foreground))" opacity={0.75}>WIND</text>
        <line x1={windArrowLen} y1={6} x2={0} y2={6} stroke={accentColor} strokeWidth={1.5} strokeOpacity={0.8} />
        <polygon points={`0,6 6,2 6,10`} fill={accentColor} fillOpacity={0.85} />
        <text x={0} y={22} fontSize={10} fontFamily="monospace" fill={accentColor} opacity={0.9}>
          {windKt.toFixed(0)} kt
        </text>
      </g>

      {/* What the main picture is */}
      <text x={16} y={VB_H - 12} fontSize={9} fontFamily="monospace"
        fill="hsl(var(--muted-foreground))" opacity={0.6}>
        SIDE VIEW ALONG BOOM · SLEW {Math.round(slewDeg).toString().padStart(3, "0")}°
      </text>

      {/* Hook load readout near hook */}
      {cargoState === "carried" && hookLoadT > 0.2 && (
        <text x={hook.x + 14} y={hook.y - 8} fontSize={9} fontFamily="monospace"
          fill="hsl(38, 85%, 65%)" opacity={0.9}>
          {hookLoadT.toFixed(1)} t
        </text>
      )}

      {/* Mode + LIVE badge */}
      <g transform={`translate(${VB_W - 20}, 40)`}>
        <text x={0} y={0} textAnchor="end" fontSize={10} fontFamily="monospace" fill="hsl(var(--muted-foreground))" opacity={0.85}>
          MODE · {modeLabel}
        </text>
        {running && !eStop && (
          <g>
            <circle cx={-6} cy={14} r={3.5} fill="hsl(0, 75%, 60%)">
              <animate attributeName="opacity" values="1;0.3;1" dur="1.4s" repeatCount="indefinite" />
            </circle>
            <text x={-14} y={18} textAnchor="end" fontSize={9} fontFamily="monospace" fill="hsl(0, 75%, 70%)">LIVE</text>
          </g>
        )}
      </g>

      {/* Scale ruler: 10 m = 120 px */}
      <g transform={`translate(${VB_W - 150}, ${VB_H - 24})`}>
        <line x1={0} y1={6} x2={120} y2={6} stroke="hsl(var(--muted-foreground))" strokeOpacity={0.5} strokeWidth={1} />
        {[0, 30, 60, 90, 120].map((x) => (
          <line key={x} x1={x} y1={3} x2={x} y2={9} stroke="hsl(var(--muted-foreground))" strokeOpacity={0.5} strokeWidth={1} />
        ))}
        <text x={60} y={20} textAnchor="middle" fontSize={9} fontFamily="monospace" fill="hsl(var(--muted-foreground))" opacity={0.6}>
          10 m
        </text>
      </g>
    </svg>
  );
};

export default CraneScene;
