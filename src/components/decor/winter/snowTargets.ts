/**
 * Where falling snow can settle: Türük's stone and the URL bar's top edge register here while they
 * are on screen. Coordinates passed to `surfaceY` and `land` are the target's own (from its rect).
 */
export interface SnowTarget {
  /** Where the target is in the window now, or null when it is not on screen. */
  rect(): { left: number; top: number; width: number } | null;
  /** The top surface at column x (target coordinates), from `rect().top`; null where there is none. */
  surfaceY(x: number): number | null;
  /** The odds a flake that reaches the surface stays there. */
  chance: number;
  /** How long a settled flake takes to fade, in seconds. */
  landFade: number;
  land(x: number, y: number): void;
  /** False where something covers the target at (x, y) (a menu, a window): no snow lands there. */
  open?(x: number, y: number): boolean;
}

/** Whether the top element at a window point belongs to `el` (always true where that cannot be asked). */
export function showsAt(el: Element, x: number, y: number): boolean {
  if (typeof document.elementFromPoint !== "function") return true;
  const top = document.elementFromPoint(x, y);
  return !top || el.contains(top);
}

let targets: SnowTarget[] = [];

export function addSnowTarget(t: SnowTarget): () => void {
  targets = [...targets, t];
  return () => {
    targets = targets.filter(x => x !== t);
  };
}

export function snowTargets(): readonly SnowTarget[] {
  return targets;
}

/** Tests only. */
export function resetSnowTargets(): void {
  targets = [];
}
