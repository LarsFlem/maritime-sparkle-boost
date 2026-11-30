import { useRef, useState, type PointerEvent as ReactPointerEvent } from "react";
import { Anchor } from "lucide-react";
import type { StickXY } from "./useCraneControls";

const ZERO: StickXY = { x: 0, y: 0 };

/** On-screen lever: drag the knob; it springs back to the middle when let go. */
const VirtualStick = ({ value, onChange, label }: {
  value: StickXY;
  onChange: (v: StickXY) => void;
  label: string;
}) => {
  const baseRef = useRef<HTMLDivElement>(null);
  const dragging = useRef(false);
  const [drag, setDrag] = useState<StickXY | null>(null);

  const update = (e: ReactPointerEvent) => {
    const r = baseRef.current?.getBoundingClientRect();
    if (!r) return;
    const reach = (r.width / 2) * 0.72;
    let x = (e.clientX - (r.left + r.width / 2)) / reach;
    let y = -(e.clientY - (r.top + r.height / 2)) / reach;
    const m = Math.hypot(x, y);
    if (m > 1) { x /= m; y /= m; }
    setDrag({ x, y });
    onChange({ x, y });
  };
  const release = () => {
    dragging.current = false;
    setDrag(null);
    onChange(ZERO);
  };

  // While dragging, show the finger; otherwise show what the keyboard or controller does.
  const shown = drag ?? value;
  return (
    <div className="flex flex-col items-center gap-1">
      <span className="pointer-events-none font-mono text-[8px] uppercase tracking-wider text-muted-foreground/90 sm:text-[9px]">
        {label}
      </span>
      <div
        ref={baseRef}
        role="presentation"
        onPointerDown={(e) => {
          e.currentTarget.setPointerCapture(e.pointerId);
          dragging.current = true;
          update(e);
        }}
        onPointerMove={(e) => { if (dragging.current) update(e); }}
        onPointerUp={release}
        onPointerCancel={release}
        style={{ touchAction: "none" }}
        className="relative h-[68px] w-[68px] cursor-grab select-none rounded-full border border-sky-300/40 bg-background/45 backdrop-blur-sm active:cursor-grabbing sm:h-[84px] sm:w-[84px]"
      >
        <div className="pointer-events-none absolute left-1/2 top-2 h-[calc(100%-1rem)] w-px -translate-x-1/2 bg-sky-300/15" />
        <div className="pointer-events-none absolute left-2 top-1/2 h-px w-[calc(100%-1rem)] -translate-y-1/2 bg-sky-300/15" />
        <div
          className="pointer-events-none absolute left-1/2 top-1/2 h-[42%] w-[42%] rounded-full border border-sky-200/70 bg-sky-400/35 shadow-[0_0_12px_rgba(56,189,248,0.45)]"
          style={{ transform: `translate(calc(-50% + ${shown.x * 36}%), calc(-50% + ${-shown.y * 36}%))` }}
        />
      </div>
    </div>
  );
};

interface CraneSticksProps {
  left: StickXY;
  right: StickXY;
  onLeft: (v: StickXY) => void;
  onRight: (v: StickXY) => void;
  hook: { enabled: boolean; carrying: boolean; onPress: () => void; label: string };
  labels: { left: string; right: string };
}

/** The two cabin levers and the hook button, laid over the 3D view. */
const CraneSticks = ({ left, right, onLeft, onRight, hook, labels }: CraneSticksProps) => (
  <div className="pointer-events-none absolute inset-x-0 bottom-0 z-20 flex items-end justify-between p-2 sm:p-3">
    <div className="pointer-events-auto"><VirtualStick value={left} onChange={onLeft} label={labels.left} /></div>
    <button
      type="button"
      onClick={hook.onPress}
      disabled={!hook.enabled}
      className={`pointer-events-auto mb-1 flex h-12 w-12 flex-col items-center justify-center rounded-full border font-mono text-[8px] uppercase tracking-wider backdrop-blur-sm transition-colors disabled:opacity-35 sm:h-14 sm:w-14 ${
        hook.carrying
          ? "border-orange-400/70 bg-orange-500/25 text-orange-200"
          : "border-emerald-400/70 bg-emerald-500/20 text-emerald-200"
      } ${hook.enabled ? "animate-pulse" : ""}`}
    >
      <Anchor className="h-4 w-4" />
      {hook.label}
    </button>
    <div className="pointer-events-auto"><VirtualStick value={right} onChange={onRight} label={labels.right} /></div>
  </div>
);

export default CraneSticks;
