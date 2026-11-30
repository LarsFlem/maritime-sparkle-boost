import { useCallback, useEffect, useRef, useState } from "react";
import { NO_STICK, type StickInput } from "./craneSim";

// Lever layout as in a crane cabin:
//   left lever  — sideways slew, forward/back main boom (forward = boom down)
//   right lever — sideways knuckle (right = jib out), forward/back winch (forward = hoist up)
// Keyboard: left hand W/A/S/D is the left lever, right hand the arrows is the right
// lever. Shift slow, Space hook on / set down.
const CONTROL_KEYS = new Set([
  "KeyA", "KeyD", "KeyW", "KeyS", "ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight", "ShiftLeft", "ShiftRight",
]);

export interface StickXY { x: number; y: number }

const clamp1 = (v: number) => Math.max(-1, Math.min(1, v));
/** Gamepad stick with a dead zone and a soft curve for fine control near the middle. */
const padAxis = (v: number | undefined) => {
  const a = Math.abs(v ?? 0);
  return a < 0.15 ? 0 : Math.sign(v ?? 0) * Math.pow((a - 0.15) / 0.85, 1.5);
};

const isTypingTarget = (target: EventTarget | null) => {
  const el = target as HTMLElement | null;
  if (!el || !el.tagName) return false;
  return el.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(el.tagName) || !!el.closest('[role="slider"]');
};

/**
 * Joystick input from the keyboard, a game controller and the on-screen sticks,
 * merged into one set of lever deflections. `read()` is called once per sim tick.
 */
export const useCraneControls = ({ enabled, onHook }: { enabled: boolean; onHook: () => void }) => {
  const keys = useRef(new Set<string>());
  const touch = useRef<{ left: StickXY; right: StickXY }>({ left: { x: 0, y: 0 }, right: { x: 0, y: 0 } });
  const padHookDown = useRef(false);
  const onHookRef = useRef(onHook);
  onHookRef.current = onHook;
  const enabledRef = useRef(enabled);
  enabledRef.current = enabled;
  const [padConnected, setPadConnected] = useState(false);

  useEffect(() => {
    const down = (e: KeyboardEvent) => {
      if (!enabledRef.current || isTypingTarget(e.target) || e.ctrlKey || e.metaKey || e.altKey) return;
      if (CONTROL_KEYS.has(e.code)) {
        e.preventDefault();
        keys.current.add(e.code);
      } else if (e.code === "Space") {
        e.preventDefault();
        if (!e.repeat) onHookRef.current();
      }
    };
    const up = (e: KeyboardEvent) => keys.current.delete(e.code);
    const clear = () => keys.current.clear();
    const pads = () => setPadConnected(!!navigator.getGamepads?.().some(Boolean));
    window.addEventListener("keydown", down);
    window.addEventListener("keyup", up);
    window.addEventListener("blur", clear);
    window.addEventListener("gamepadconnected", pads);
    window.addEventListener("gamepaddisconnected", pads);
    return () => {
      window.removeEventListener("keydown", down);
      window.removeEventListener("keyup", up);
      window.removeEventListener("blur", clear);
      window.removeEventListener("gamepadconnected", pads);
      window.removeEventListener("gamepaddisconnected", pads);
    };
  }, []);

  // Letting go of everything when control is handed back (auto mode, scrolled away).
  useEffect(() => {
    if (!enabled) {
      keys.current.clear();
      touch.current = { left: { x: 0, y: 0 }, right: { x: 0, y: 0 } };
    }
  }, [enabled]);

  const setTouch = useCallback((side: "left" | "right", v: StickXY) => {
    touch.current = { ...touch.current, [side]: v };
  }, []);

  const read = useCallback((): StickInput => {
    if (!enabledRef.current) return NO_STICK;
    const k = keys.current;
    const axis = (neg: string, pos: string) => (k.has(pos) ? 1 : 0) - (k.has(neg) ? 1 : 0);
    let slew = axis("KeyA", "KeyD");
    let main = axis("KeyW", "KeyS"); // lever forward (W) lowers the boom
    let hoist = axis("ArrowDown", "ArrowUp");
    let knuckle = axis("ArrowLeft", "ArrowRight");
    let slow = k.has("ShiftLeft") || k.has("ShiftRight");

    const t = touch.current;
    slew += t.left.x; main -= t.left.y; knuckle += t.right.x; hoist += t.right.y;

    const pad = navigator.getGamepads?.().find(Boolean);
    if (pad) {
      // Standard mapping: left stick axes 0/1, right stick 2/3 (forward is negative).
      slew += padAxis(pad.axes[0]);
      main += padAxis(pad.axes[1]); // forward lowers the boom
      knuckle += padAxis(pad.axes[2]);
      hoist -= padAxis(pad.axes[3]);
      slow ||= !!(pad.buttons[4]?.pressed || pad.buttons[5]?.pressed);
      const hookBtn = !!pad.buttons[0]?.pressed;
      if (hookBtn && !padHookDown.current) onHookRef.current();
      padHookDown.current = hookBtn;
    }
    return { slew: clamp1(slew), hoist: clamp1(hoist), main: clamp1(main), knuckle: clamp1(knuckle), slow };
  }, []);

  return { read, setTouch, padConnected };
};
