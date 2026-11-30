import { useEffect, useMemo, useRef, useState, type ElementRef, type MutableRefObject } from "react";
import { Canvas, useFrame, useThree } from "@react-three/fiber";
import { Edges, Html, OrbitControls } from "@react-three/drei";
import * as THREE from "three";
import { RotateCcw } from "lucide-react";
import {
  craneFk,
  slewDir,
  CONTAINER_H_M,
  CONT_L,
  CONT_B,
  PIVOT_Z,
  BARGE_DECK_Z,
  WATER_Z,
  HULL,
  BARGE,
  SUPERSTRUCTURE,
  PICKUP_ZONE,
  LANDING_ZONE,
  DECK_CARGO,
  type PlanRect,
} from "./craneModel";
import type { GhostFrame } from "./craneSim";

export interface CraneScene3DProps {
  slewDeg: number;
  mainDeg: number;
  jibFoldDeg: number;
  wireM: number;
  /** Load swing in/out along the boom (deg) */
  swayDeg: number;
  /** Load swing sideways from slewing (deg) */
  swaySideDeg: number;
  /** Elastic boom deflection under load (visual only) */
  deflectDeg: number;
  cargoState: "deck" | "carried" | "landed";
  /** Where the container rests (plan centre, bottom height) when it is not on the hook */
  cargoU: number;
  cargoV: number;
  cargoZ: number;
  /** The load has just hit something */
  hitFlash: boolean;
  /** Carried container vs the landing zone */
  zoneState: "none" | "partial" | "inside";
  run: { active: boolean; elapsed: number; hits: number; par: number | null; rival: { name: string; time: number } | null };
  /** Finished run to announce, if any, with a line comparing it to the PLC */
  result: { total: number; hits: number; rank: number; note: string | null } | null;
  /** The PLC's ghost crane doing the same lift, if shown */
  ghost: GhostFrame | null;
  hookLoadT: number;
  windKt: number;
  running: boolean;
  eStop: boolean;
  modeLabel: string;
  labels: { dragHint: string; resetView: string; time: string; hits: string; landed: string; plc: string; rival: string };
}

// World frame (metres): x = forward, y = up, z = starboard. The crane
// pedestal stands at the origin on the main deck (y = 0). Plan coordinates
// from craneModel (u = outboard towards the barge, v = forward) map as
// x = v, z = -u.
const toWorld = (u: number, v: number, h = 0) => new THREE.Vector3(v, h, -u);
const rad = (d: number) => (d * Math.PI) / 180;

const CONT = { l: CONT_L, h: CONTAINER_H_M, w: CONT_B }; // 20 ft container
const rectCentre = (r: PlanRect) => ({ u: (r.u0 + r.u1) / 2, v: (r.v0 + r.v1) / 2 });

// Seen from above, from the ship's starboard quarter, looking across the deck
// to the barge alongside.
const TARGET = toWorld(9, -3, 1);
const CAM_POS = TARGET.clone().add(new THREE.Vector3(-34, 41, 44));

const GHOST = "#7dd3fc";
const COLORS = {
  sky: "#0a1322",
  water: "#0d2742",
  hull: "#283749",
  deck: "#34475d",
  edge: "#5b7088",
  superstructure: "#8f9bab",
  barge: "#4a3b30",
  bargeDeck: "#6b5848",
  crane: "#f2a516",
  craneDark: "#c47f0e",
  steel: "#94a3b8",
  container: "#c2541a",
  containerEdge: "#7a2f0c",
  deckCargo: "#2f6f8f",
  deckCargoEdge: "#1b4257",
  hit: "#ef4444",
  marking: "#38bdf8",
};

// Reused scratch vectors for the per-frame placement maths.
const UP = new THREE.Vector3(0, 1, 0);
const DOWN = new THREE.Vector3(0, -1, 0);
const vA = new THREE.Vector3();
const vTip = new THREE.Vector3();
const vHook = new THREE.Vector3();
const vRadial = new THREE.Vector3();
const vSide = new THREE.Vector3();

/** Stretch a unit-length part (along local x) between two points in its parent's x-y plane. */
const placeBetween = (o: THREE.Object3D, x1: number, y1: number, x2: number, y2: number) => {
  const dx = x2 - x1, dy = y2 - y1;
  o.position.set((x1 + x2) / 2, (y1 + y2) / 2, 0);
  o.rotation.set(0, 0, Math.atan2(dy, dx));
  o.scale.x = Math.max(0.01, Math.hypot(dx, dy));
};

/** Stretch a unit-height cylinder (along local y) between two world points. */
const placeAlong = (o: THREE.Object3D, a: THREE.Vector3, b: THREE.Vector3) => {
  vA.subVectors(b, a);
  const len = vA.length();
  o.position.copy(a).addScaledVector(vA, 0.5);
  if (len > 1e-6) o.quaternion.setFromUnitVectors(UP, vA.normalize());
  o.scale.set(1, Math.max(0.01, len), 1);
};

/** Hydraulic cylinder: barrel + rod, lying along local x, unit length. */
const HydraulicCylinder = ({ groupRef }: { groupRef: MutableRefObject<THREE.Group | null> }) => (
  <group ref={groupRef}>
    <mesh position={[-0.2, 0, 0]} rotation={[0, 0, -Math.PI / 2]} castShadow>
      <cylinderGeometry args={[0.28, 0.28, 0.6, 12]} />
      <meshStandardMaterial color="#64748b" metalness={0.6} roughness={0.35} />
    </mesh>
    <mesh position={[0.3, 0, 0]} rotation={[0, 0, -Math.PI / 2]} castShadow>
      <cylinderGeometry args={[0.14, 0.14, 0.4, 10]} />
      <meshStandardMaterial color="#cbd5e1" metalness={0.85} roughness={0.2} />
    </mesh>
  </group>
);

const GhostMaterial = () => <meshBasicMaterial color={GHOST} transparent opacity={0.14} depthWrite={false} />;

const Container = ({ position, color = COLORS.container, edge = COLORS.containerEdge, ghost = false }: {
  position?: [number, number, number];
  color?: string;
  edge?: string;
  ghost?: boolean;
}) => (
  <mesh position={position} castShadow={!ghost} receiveShadow={!ghost}>
    <boxGeometry args={[CONT.l, CONT.h, CONT.w]} />
    {ghost ? <GhostMaterial /> : <meshStandardMaterial color={color} metalness={0.3} roughness={0.6} />}
    <Edges color={ghost ? GHOST : edge} />
  </mesh>
);

/** A zone painted on a surface: dashed outline plus a faint fill that lights up green or amber. */
const ZoneMarking = ({ rect, h, state = "none" }: { rect: PlanRect; h: number; state?: "none" | "partial" | "inside" }) => {
  const len = rect.v1 - rect.v0, wid = rect.u1 - rect.u0;
  const line = useMemo(() => {
    const hl = len / 2, hw = wid / 2;
    const pts = [[-hl, -hw], [hl, -hw], [hl, hw], [-hl, hw], [-hl, -hw]].map(([x, z]) => new THREE.Vector3(x, 0, z));
    const l = new THREE.Line(
      new THREE.BufferGeometry().setFromPoints(pts),
      new THREE.LineDashedMaterial({ color: COLORS.marking, dashSize: 1, gapSize: 0.6, transparent: true, opacity: 0.9 }),
    );
    l.computeLineDistances();
    return l;
  }, [len, wid]);
  const c = rectCentre(rect);
  const fill = state === "inside" ? "#22c55e" : state === "partial" ? "#f59e0b" : COLORS.marking;
  return (
    <group position={toWorld(c.u, c.v, h + 0.04)}>
      <primitive object={line} />
      <mesh rotation={[-Math.PI / 2, 0, 0]}>
        <planeGeometry args={[len, wid]} />
        <meshBasicMaterial color={fill} transparent opacity={state === "none" ? 0.07 : 0.28} depthWrite={false} />
      </mesh>
    </group>
  );
};

const SceneLabel = ({ position, text }: { position: THREE.Vector3; text: string }) => (
  <Html position={position} center zIndexRange={[10, 0]} style={{ pointerEvents: "none" }}>
    <span className="font-mono text-[9px] sm:text-[10px] tracking-wider whitespace-nowrap rounded border border-sky-400/40 bg-background/70 px-1.5 py-0.5 text-sky-300">
      {text}
    </span>
  </Html>
);

/** Own vessel, barge, sea — everything that does not move. */
const Surroundings = ({ zoneState }: { zoneState: CraneScene3DProps["zoneState"] }) => {
  const hullGeom = useMemo(() => {
    // Outline in plan (v, u): square stern, parallel sides, pointed bow.
    const s = new THREE.Shape();
    const mid = (HULL.u0 + HULL.u1) / 2;
    s.moveTo(HULL.v0, HULL.u0);
    s.lineTo(HULL.v0, HULL.u1);
    s.lineTo(20, HULL.u1);
    s.quadraticCurveTo(34, HULL.u1, 42, mid);
    s.quadraticCurveTo(34, HULL.u0, 20, HULL.u0);
    s.closePath();
    const g = new THREE.ExtrudeGeometry(s, { depth: 7.5, bevelEnabled: false });
    // Extrusion runs along +z; turn it so it runs up and the outline lies in x/z with z = -u.
    g.rotateX(-Math.PI / 2);
    g.translate(0, -7.5, 0);
    return g;
  }, []);

  const ss = SUPERSTRUCTURE;
  const b = BARGE;

  return (
    <group>
      {/* Sea with a faint 5 m grid for scale */}
      <mesh rotation={[-Math.PI / 2, 0, 0]} position={[0, WATER_Z, 0]} receiveShadow>
        <planeGeometry args={[600, 600]} />
        <meshStandardMaterial color={COLORS.water} roughness={0.55} metalness={0.15} />
      </mesh>
      <gridHelper args={[300, 60, "#143a5c", "#11314f"]} position={[0, WATER_Z + 0.02, 0]} />

      {/* Own vessel */}
      <mesh geometry={hullGeom} receiveShadow castShadow>
        <meshStandardMaterial attach="material-0" color={COLORS.deck} roughness={0.85} />
        <meshStandardMaterial attach="material-1" color={COLORS.hull} roughness={0.7} metalness={0.2} />
        <Edges color={COLORS.edge} threshold={20} />
      </mesh>

      {/* Superstructure forward of the crane */}
      <mesh position={[(ss.v0 + ss.v1) / 2, 3.5, -(ss.u0 + ss.u1) / 2]} castShadow receiveShadow>
        <boxGeometry args={[ss.v1 - ss.v0, 7, ss.u1 - ss.u0]} />
        <meshStandardMaterial color={COLORS.superstructure} roughness={0.6} />
        <Edges color="#6b7788" />
      </mesh>
      {/* Bridge windows facing aft */}
      <mesh position={[ss.v0 - 0.02, 5.8, -(ss.u0 + ss.u1) / 2]}>
        <boxGeometry args={[0.05, 1, ss.u1 - ss.u0 - 1.5]} />
        <meshStandardMaterial color="#0f2a44" emissive="#1d6fa5" emissiveIntensity={0.45} />
      </mesh>

      {/* Containers already stowed on deck: the near pair is in the swing path */}
      {DECK_CARGO.flatMap((c) =>
        Array.from({ length: c.tiers }, (_, tier) => (
          <Container
            key={`${c.u}/${c.v}/${tier}`}
            position={toWorld(c.u, c.v, CONT.h * (tier + 0.5)).toArray()}
            color={COLORS.deckCargo}
            edge={COLORS.deckCargoEdge}
          />
        )),
      )}

      <ZoneMarking rect={PICKUP_ZONE} h={0} />
      <ZoneMarking rect={LANDING_ZONE} h={BARGE_DECK_Z} state={zoneState} />

      {/* Barge alongside */}
      <mesh position={[(b.v0 + b.v1) / 2, (BARGE_DECK_Z + WATER_Z - 2) / 2, -(b.u0 + b.u1) / 2]} castShadow receiveShadow>
        <boxGeometry args={[b.v1 - b.v0, BARGE_DECK_Z - (WATER_Z - 2), b.u1 - b.u0]} />
        <meshStandardMaterial attach="material-0" color={COLORS.barge} />
        <meshStandardMaterial attach="material-1" color={COLORS.barge} />
        <meshStandardMaterial attach="material-2" color={COLORS.bargeDeck} roughness={0.9} />
        <meshStandardMaterial attach="material-3" color={COLORS.barge} />
        <meshStandardMaterial attach="material-4" color={COLORS.barge} />
        <meshStandardMaterial attach="material-5" color={COLORS.barge} />
        <Edges color="#5b4d44" />
      </mesh>

      <SceneLabel position={toWorld(rectCentre(PICKUP_ZONE).u, PICKUP_ZONE.v0 - 1.5, 0.2)} text="PICKUP" />
      <SceneLabel position={toWorld(rectCentre(LANDING_ZONE).u, LANDING_ZONE.v0 - 1.8, BARGE_DECK_Z + 0.2)} text="LANDING" />
    </group>
  );
};

type Pose = Pick<CraneScene3DProps, "slewDeg" | "mainDeg" | "jibFoldDeg" | "wireM" | "swayDeg" | "swaySideDeg" | "deflectDeg">;
const POSE_KEYS: (keyof Pose)[] = ["slewDeg", "mainDeg", "jibFoldDeg", "wireM", "swayDeg", "swaySideDeg", "deflectDeg"];

/**
 * The crane itself. The simulation updates at 10 Hz; here every frame eases
 * towards the latest pose so the motion looks continuous.
 */
const Crane = ({ poseRef, cargoState, cargoAt, hookLoadT, eStop, hitFlash, ghost = false }: {
  poseRef: MutableRefObject<Pose>;
  cargoState: CraneScene3DProps["cargoState"];
  /** Resting container: plan centre and bottom height */
  cargoAt: { u: number; v: number; z: number };
  hookLoadT: number;
  eStop: boolean;
  hitFlash: boolean;
  /** Draw as the translucent PLC ghost: outlines only, no pedestal, labels or shadows */
  ghost?: boolean;
}) => {
  const shown = useRef<Pose | null>(null);
  const slewRef = useRef<THREE.Group>(null);
  const mainRef = useRef<THREE.Group>(null);
  const jibRef = useRef<THREE.Group>(null);
  const knuckleRef = useRef<THREE.Group>(null);
  const tipRef = useRef<THREE.Group>(null);
  const luffRef = useRef<THREE.Group | null>(null);
  const foldRef = useRef<THREE.Group | null>(null);
  const wireRef = useRef<THREE.Mesh>(null);
  const hookRef = useRef<THREE.Group>(null);

  useFrame((_, delta) => {
    const target = poseRef.current;
    if (!shown.current) shown.current = { ...target };
    const p = shown.current;
    const k = 1 - Math.exp(-Math.min(delta, 0.1) / 0.09);
    for (const key of POSE_KEYS) p[key] += (target[key] - p[key]) * k;

    const fk = craneFk(p.mainDeg + p.deflectDeg, p.jibFoldDeg);
    const d = slewDir(p.slewDeg);
    // Boom local +x must point along the slew direction: rotate about y.
    if (slewRef.current) slewRef.current.rotation.y = Math.atan2(d.u, d.v);
    if (mainRef.current) placeBetween(mainRef.current, 0, PIVOT_Z, fk.kx, fk.kz);
    if (jibRef.current) placeBetween(jibRef.current, fk.kx, fk.kz, fk.tx, fk.tz);
    knuckleRef.current?.position.set(fk.kx, fk.kz, 0);
    tipRef.current?.position.set(fk.tx, fk.tz, 0);

    // Luffing cylinder: pedestal front → underside of the main boom.
    const lx = 0.48 * fk.kx, ly = PIVOT_Z + 0.48 * (fk.kz - PIVOT_Z) - 0.7;
    if (luffRef.current) placeBetween(luffRef.current, 1.1, 2.9, lx, ly);
    // Knuckle cylinder: top of the main boom → root of the jib.
    const ax = 0.72 * fk.kx, ay = PIVOT_Z + 0.72 * (fk.kz - PIVOT_Z) + 0.8;
    const bx = fk.kx + 0.22 * (fk.tx - fk.kx), by = fk.kz + 0.22 * (fk.tz - fk.kz) + 0.55;
    if (foldRef.current) placeBetween(foldRef.current, ax, ay, bx, by);

    // Wire and hook in world space, swinging in both planes.
    vTip.set(fk.tx * d.v, fk.tz, -fk.tx * d.u);
    vRadial.set(d.v, 0, -d.u);
    vSide.set(d.u, 0, d.v);
    const sr = rad(p.swayDeg), ss = rad(p.swaySideDeg);
    vHook.copy(vTip)
      .addScaledVector(vRadial, p.wireM * Math.sin(sr))
      .addScaledVector(vSide, p.wireM * Math.sin(ss))
      .addScaledVector(UP, -p.wireM * Math.cos(sr) * Math.cos(ss));
    if (wireRef.current) placeAlong(wireRef.current, vTip, vHook);
    if (hookRef.current) {
      hookRef.current.position.copy(vHook);
      vA.subVectors(vHook, vTip);
      if (vA.lengthSq() > 1e-6) hookRef.current.quaternion.setFromUnitVectors(DOWN, vA.normalize());
    }
  });

  const boomMat = ghost ? <GhostMaterial /> : <meshStandardMaterial color={COLORS.crane} metalness={0.35} roughness={0.45} />;
  const jointMat = ghost ? <GhostMaterial /> : <meshStandardMaterial color={COLORS.craneDark} metalness={0.5} roughness={0.4} />;
  const outline = ghost ? <Edges color={GHOST} /> : null;
  const carried = cargoState === "carried";

  return (
    <group>
      {/* Pedestal and slewing ring (fixed to the deck) */}
      {!ghost && <>
      <mesh position={[0, 1.3, 0]} castShadow receiveShadow>
        <cylinderGeometry args={[1.2, 1.5, 2.6, 24]} />
        <meshStandardMaterial color={COLORS.craneDark} metalness={0.4} roughness={0.5} />
      </mesh>
      <mesh position={[0, 2.75, 0]} castShadow>
        <cylinderGeometry args={[1.6, 1.6, 0.3, 28]} />
        <meshStandardMaterial color="#475569" metalness={0.7} roughness={0.35} />
      </mesh>
      </>}

      {/* Everything above the ring turns with the slew */}
      <group ref={slewRef}>
        {/* Crane house with counterweight behind the boom foot */}
        <mesh position={[-0.7, 3.8, 0]} castShadow={!ghost} receiveShadow={!ghost}>
          <boxGeometry args={[3.4, 1.9, 2.4]} />
          {boomMat}
          {outline}
        </mesh>
        {/* Operator cabin on the side, window towards the hook */}
        {!ghost && <>
        <mesh position={[0.4, 3.9, 1.9]} castShadow>
          <boxGeometry args={[1.6, 1.8, 1.3]} />
          <meshStandardMaterial color="#e2e8f0" roughness={0.5} />
        </mesh>
        <mesh position={[1.21, 4.1, 1.9]}>
          <boxGeometry args={[0.03, 0.9, 1.1]} />
          <meshStandardMaterial color="#0f2a44" emissive="#2a8fd0" emissiveIntensity={0.6} />
        </mesh>
        </>}

        {/* Main boom and jib (unit-length boxes stretched between the joints) */}
        <group ref={mainRef}>
          <mesh castShadow={!ghost}>
            <boxGeometry args={[1, 1.05, 0.95]} />
            {boomMat}
            {outline}
          </mesh>
        </group>
        <group ref={jibRef}>
          <mesh castShadow={!ghost}>
            <boxGeometry args={[1, 0.8, 0.75]} />
            {boomMat}
            {outline}
          </mesh>
        </group>
        {!ghost && <HydraulicCylinder groupRef={luffRef} />}
        {!ghost && <HydraulicCylinder groupRef={foldRef} />}

        {/* Joints */}
        <mesh position={[0, PIVOT_Z, 0]} rotation={[Math.PI / 2, 0, 0]}>
          <cylinderGeometry args={[0.6, 0.6, 1.3, 16]} />
          {jointMat}
        </mesh>
        <group ref={knuckleRef}>
          <mesh rotation={[Math.PI / 2, 0, 0]}>
            <cylinderGeometry args={[0.5, 0.5, 1.15, 16]} />
            {jointMat}
          </mesh>
        </group>
        <group ref={tipRef}>
          <mesh rotation={[Math.PI / 2, 0, 0]}>
            <cylinderGeometry args={[0.45, 0.45, 0.95, 16]} />
            {jointMat}
          </mesh>
        </group>
      </group>

      {/* Wire */}
      <mesh ref={wireRef} castShadow={!ghost}>
        <cylinderGeometry args={[0.06, 0.06, 1, 6]} />
        {ghost
          ? <meshBasicMaterial color={GHOST} transparent opacity={0.5} />
          : <meshStandardMaterial color={eStop ? "#f87171" : "#9fe7e7"} metalness={0.6} roughness={0.3} />}
      </mesh>

      {/* Hook block; a carried container hangs from it on four slings. The group's
          origin is the hook point — the container's top when it is attached. */}
      <group ref={hookRef}>
        <mesh position={[0, 0.55, 0]} castShadow={!ghost}>
          <boxGeometry args={[0.9, 1.1, 0.7]} />
          {ghost ? <GhostMaterial /> : <meshStandardMaterial color="#334155" metalness={0.6} roughness={0.35} />}
          <Edges color={ghost ? GHOST : COLORS.crane} />
        </mesh>
        {carried && (
          <>
            <Container
              position={[0, -CONT.h / 2, 0]}
              color={hitFlash ? COLORS.hit : COLORS.container}
              edge={hitFlash ? "#fecaca" : COLORS.containerEdge}
              ghost={ghost}
            />
            {[[-1, -1], [1, -1], [1, 1], [-1, 1]].map(([sx, sz]) => (
              <Sling key={`${sx}${sz}`} to={[sx * (CONT.l / 2 - 0.2), 0, sz * (CONT.w / 2 - 0.15)]} />
            ))}
            {!ghost && hookLoadT > 0.2 && (
              <Html position={[0, 2.2, 0]} center zIndexRange={[10, 0]} style={{ pointerEvents: "none" }}>
                <span className="font-mono text-[10px] text-amber-300 tabular-nums whitespace-nowrap drop-shadow">
                  {hookLoadT.toFixed(1)} t
                </span>
              </Html>
            )}
          </>
        )}
      </group>

      {/* The container where it was set down — no snapping */}
      {cargoState !== "carried" && (!ghost || cargoState === "landed") && (
        <Container position={toWorld(cargoAt.u, cargoAt.v, cargoAt.z + CONT.h / 2).toArray()} ghost={ghost} />
      )}
    </group>
  );
};

/** One sling leg from the bottom of the hook block to a container corner (hook-local coordinates). */
const Sling = ({ to }: { to: [number, number, number] }) => {
  const geom = useMemo(
    () => new THREE.BufferGeometry().setFromPoints([new THREE.Vector3(0, 0.05, 0), new THREE.Vector3(...to)]),
    [to],
  );
  return (
    <lineSegments geometry={geom}>
      <lineBasicMaterial color="#e2b25a" />
    </lineSegments>
  );
};

/** Puts the camera back to the default bird's-eye view when `resetKey` changes. */
const CameraReset = ({ resetKey, controlsRef }: {
  resetKey: number;
  controlsRef: MutableRefObject<ElementRef<typeof OrbitControls> | null>;
}) => {
  const camera = useThree((s) => s.camera);
  useEffect(() => {
    camera.position.copy(CAM_POS);
    camera.lookAt(TARGET);
    const c = controlsRef.current;
    if (c) { c.target.copy(TARGET); c.update(); }
  }, [resetKey, camera, controlsRef]);
  return null;
};

const CraneScene3D = (props: CraneScene3DProps) => {
  const {
    cargoState, cargoU, cargoV, cargoZ, hitFlash, zoneState, run, result, ghost,
    hookLoadT, eStop, running, modeLabel, labels, slewDeg, windKt,
  } = props;
  const poseRef = useRef<Pose>(props);
  poseRef.current = props;
  const ghostPoseRef = useRef<Pose>(ghost ?? props);
  if (ghost) ghostPoseRef.current = ghost;
  const controlsRef = useRef<ElementRef<typeof OrbitControls> | null>(null);
  const [resetKey, setResetKey] = useState(0);
  // Drag-to-rotate only with a mouse: on touch screens it would trap page scrolling.
  const [canOrbit] = useState(() => typeof window !== "undefined" && window.matchMedia?.("(pointer: fine)").matches);

  // Stop rendering while the view is scrolled out of sight.
  const wrapRef = useRef<HTMLDivElement>(null);
  const [onScreen, setOnScreen] = useState(true);
  useEffect(() => {
    const el = wrapRef.current;
    if (!el || typeof IntersectionObserver === "undefined") return;
    const io = new IntersectionObserver(([e]) => setOnScreen(e.isIntersecting));
    io.observe(el);
    return () => io.disconnect();
  }, []);

  const swayTotal = Math.hypot(props.swayDeg, props.swaySideDeg);
  const swayColor = swayTotal > 10 ? "text-red-400" : swayTotal > 5 ? "text-amber-400" : "text-cyan-300";

  return (
    <div ref={wrapRef} className="relative h-full w-full">
      <Canvas
        frameloop={onScreen ? "always" : "never"}
        shadows
        dpr={[1, 2]}
        camera={{ position: CAM_POS.toArray(), fov: 36, near: 1, far: 600 }}
        gl={{ antialias: true }}
        aria-label="3D crane view"
      >
        <color attach="background" args={[COLORS.sky]} />
        <fog attach="fog" args={[COLORS.sky, 110, 260]} />
        <hemisphereLight args={["#bcd7ff", "#0b1220", 0.65]} />
        <ambientLight intensity={0.2} />
        <directionalLight
          position={[-30, 60, 40]}
          intensity={1.5}
          castShadow
          shadow-mapSize-width={2048}
          shadow-mapSize-height={2048}
          shadow-camera-left={-50}
          shadow-camera-right={50}
          shadow-camera-top={50}
          shadow-camera-bottom={-50}
          shadow-camera-near={1}
          shadow-camera-far={160}
          shadow-bias={-0.0005}
        />
        <Surroundings zoneState={cargoState === "carried" ? zoneState : "none"} />
        <Crane
          poseRef={poseRef}
          cargoState={cargoState}
          cargoAt={{ u: cargoU, v: cargoV, z: cargoZ }}
          hookLoadT={hookLoadT}
          eStop={eStop}
          hitFlash={hitFlash}
        />
        {ghost && (
          <Crane
            ghost
            poseRef={ghostPoseRef}
            cargoState={ghost.cargoState}
            cargoAt={{ u: ghost.cargoU, v: ghost.cargoV, z: ghost.cargoZ }}
            hookLoadT={0}
            eStop={false}
            hitFlash={false}
          />
        )}
        {canOrbit && (
          <OrbitControls
            ref={controlsRef}
            target={TARGET}
            enablePan={false}
            enableZoom={false}
            enableDamping
            minPolarAngle={0.25}
            maxPolarAngle={1.35}
          />
        )}
        <CameraReset resetKey={resetKey} controlsRef={controlsRef} />
      </Canvas>

      {/* HUD */}
      <div className="pointer-events-none absolute left-2 top-2 rounded border border-border/40 bg-background/65 px-2 py-1.5 font-mono text-[10px] leading-snug sm:text-xs">
        <div className="text-muted-foreground">SLEW <span className="tabular-nums text-sky-300">{Math.round(slewDeg).toString().padStart(3, "0")}°</span></div>
        <div className="text-muted-foreground">SWAY <span className={`tabular-nums ${swayColor}`}>{swayTotal.toFixed(1)}°</span></div>
        <div className="text-muted-foreground">WIND <span className="tabular-nums text-sky-300">{windKt.toFixed(0)} kt</span></div>
      </div>
      <div className="pointer-events-none absolute right-2 top-2 text-right font-mono text-[10px] sm:text-xs">
        <div className="text-muted-foreground">MODE · {modeLabel}</div>
        {running && !eStop && (
          <div className="mt-0.5 flex items-center justify-end gap-1.5 text-red-400">
            <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-red-500" /> LIVE
          </div>
        )}
      </div>
      {/* Challenge clock and result */}
      {run.active && (
        <div className="pointer-events-none absolute left-1/2 top-2 -translate-x-1/2 rounded border border-amber-400/50 bg-background/75 px-3 py-1 font-mono text-xs sm:text-sm">
          <span className="text-muted-foreground">{labels.time} </span>
          <span className="tabular-nums text-amber-300">{run.elapsed.toFixed(1)} s</span>
          <span className={`ml-3 ${run.hits > 0 ? "text-red-400" : "text-muted-foreground"}`}>
            {labels.hits} <span className="tabular-nums">{run.hits}</span>
          </span>
          {run.par !== null && (
            <span className={`ml-3 ${run.elapsed > run.par ? "text-red-400" : "text-sky-300"}`}>
              {labels.plc} <span className="tabular-nums">{run.par.toFixed(1)} s</span>
            </span>
          )}
          {run.rival && (
            <span className="ml-3 text-fuchsia-300">
              {labels.rival} {run.rival.name} <span className="tabular-nums">{run.rival.time.toFixed(1)} s</span>
            </span>
          )}
        </div>
      )}
      {result && (
        <div className="pointer-events-none absolute left-1/2 top-2 -translate-x-1/2 rounded-lg border border-emerald-400/60 bg-background/85 px-5 py-3 text-center font-mono shadow-lg">
          <div className="text-[10px] uppercase tracking-[0.25em] text-emerald-300">{labels.landed}</div>
          <div className="text-2xl font-semibold tabular-nums text-foreground">{result.total.toFixed(1)} s</div>
          {result.rank > 0 && <div className="text-xs text-amber-300">#{result.rank}</div>}
          {result.note && <div className="mt-0.5 text-xs text-sky-300">{result.note}</div>}
        </div>
      )}
      {hitFlash && <div className="pointer-events-none absolute inset-0 rounded ring-4 ring-inset ring-red-500/60" />}

      {canOrbit && (
        <>
          <div className="pointer-events-none absolute left-2 top-[4.6rem] font-mono text-[10px] text-muted-foreground/70 sm:top-[5.2rem]">
            {labels.dragHint}
          </div>
          <button
            type="button"
            onClick={() => setResetKey((k) => k + 1)}
            className="absolute right-2 top-12 rounded border border-border/50 bg-background/70 p-1.5 text-muted-foreground hover:text-foreground"
            aria-label={labels.resetView}
            title={labels.resetView}
          >
            <RotateCcw className="h-3.5 w-3.5" />
          </button>
        </>
      )}
    </div>
  );
};

export default CraneScene3D;
