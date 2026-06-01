/**
 * Animated number that eases from its previous value to the next on change.
 *
 * Used by the overview KPI cards (and anywhere a value should "roll" when it
 * updates). The raw numeric value drives the animation, but rendering is
 * delegated to a `format` callback so callers can show bytes, rates, percent,
 * etc. Respects `prefers-reduced-motion` (snaps instantly) and cancels its
 * RAF loop on unmount.
 */
import { useEffect, useRef, useState } from "react";

export interface CountUpProps {
  /** Target value to animate toward. */
  value: number;
  /** Animation duration in milliseconds. */
  durationMs?: number;
  /** Render the interpolated value (defaults to a localized integer). */
  format?: (v: number) => string;
}

const easeOutCubic = (t: number): number => 1 - Math.pow(1 - t, 3);

const prefersReducedMotion = (): boolean =>
  typeof window !== "undefined" &&
  typeof window.matchMedia === "function" &&
  window.matchMedia("(prefers-reduced-motion: reduce)").matches;

const CountUp = ({ value, durationMs = 700, format }: CountUpProps) => {
  const [display, setDisplay] = useState(value);
  const fromRef = useRef(value);
  const rafRef = useRef<number | undefined>(undefined);

  useEffect(() => {
    const from = fromRef.current;
    const to = value;
    if (from === to) return;

    if (prefersReducedMotion() || durationMs <= 0) {
      fromRef.current = to;
      setDisplay(to);
      return;
    }

    const start = performance.now();
    const step = (now: number) => {
      const elapsed = now - start;
      const progress = Math.min(1, elapsed / durationMs);
      const current = from + (to - from) * easeOutCubic(progress);
      setDisplay(current);
      if (progress < 1) {
        rafRef.current = requestAnimationFrame(step);
      } else {
        fromRef.current = to;
        setDisplay(to);
      }
    };
    rafRef.current = requestAnimationFrame(step);

    return () => {
      if (rafRef.current !== undefined) cancelAnimationFrame(rafRef.current);
      // On interruption, treat the current target as the new baseline.
      fromRef.current = to;
    };
  }, [value, durationMs]);

  const fmt = format ?? ((v: number) => Math.round(v).toLocaleString());
  return <>{fmt(display)}</>;
};

export default CountUp;
