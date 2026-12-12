import { useSyncExternalStore } from 'react';

/**
 * Where a finger is dragging something on the page (screen pixels), for the magnifier that shows
 * what the finger covers. A mouse or pen does not cover anything: no magnifier for them.
 */
let point: { x: number; y: number } | null = null;
const listeners = new Set<() => void>();
const emit = () => listeners.forEach((l) => l());

/** A magnifier waiting for the finger to be held still (see loupeLater). */
let pending = 0;
const stopPending = () => {
  if (pending) window.clearTimeout(pending);
  pending = 0;
};

export function loupeAt(e: { clientX: number; clientY: number; pointerType?: string }): void {
  if (e.pointerType !== 'touch') return;
  // the finger moved: it is followed from here (a waiting one would bring it back to where it started)
  stopPending();
  point = { x: e.clientX, y: e.clientY };
  emit();
}

/** The magnifier after `ms` of a finger held still at `e`; any move or loupeOff calls it off. */
export function loupeLater(e: { clientX: number; clientY: number; pointerType?: string }, ms: number): void {
  if (e.pointerType !== 'touch') return;
  stopPending();
  const at = { clientX: e.clientX, clientY: e.clientY, pointerType: e.pointerType };
  pending = window.setTimeout(() => {
    pending = 0;
    loupeAt(at);
  }, ms);
}

export function loupeOff(): void {
  stopPending();
  if (!point) return;
  point = null;
  emit();
}

/** Where the magnifier is now (null: none). */
export const peekLoupe = () => point;

export function useLoupePoint(): { x: number; y: number } | null {
  return useSyncExternalStore(
    (cb) => {
      listeners.add(cb);
      return () => listeners.delete(cb);
    },
    () => point,
  );
}

/** Size of the magnifier (px), how much it magnifies, and how far above the finger it floats. */
export const LOUPE = { size: 112, zoom: 2.2, lift: 76 };

/** Top-left of the magnifier for a finger at (x, y) in a box w wide: above the finger, below it near the top. */
export function loupeSpot(x: number, y: number, w: number): { left: number; top: number } {
  const s = LOUPE.size;
  const left = Math.min(Math.max(x - s / 2, 4), Math.max(4, w - s - 4));
  const above = y - LOUPE.lift - s;
  return { left, top: above >= 4 ? above : y + LOUPE.lift };
}

/**
 * How much the magnifier enlarges on top of the page's zoom: less the more the page is zoomed in, so
 * the spot keeps its surroundings (2.2× at 100% down to 1.2× from 400%; in between, a straight line).
 */
export function loupeZoom(z: number): number {
  const steps: Array<[number, number]> = [
    [1, 2.2],
    [1.5, 1.9],
    [2, 1.6],
    [3, 1.4],
    [4, 1.2],
  ];
  if (z <= steps[0][0]) return steps[0][1];
  for (let i = 1; i < steps.length; i++) {
    const [z1, k1] = steps[i];
    const [z0, k0] = steps[i - 1];
    if (z <= z1) return k0 + ((z - z0) / (z1 - z0)) * (k1 - k0);
  }
  return steps[steps.length - 1][1];
}

export type LoupeSide = 'above' | 'below' | 'beside';
/** Extra room needed above the finger to go back there once the magnifier went under it (px). */
const SWITCH_MARGIN = 24;

/**
 * Where the magnifier goes for a finger at (x, y) in an area w × h (the part of the screen over the
 * tool panel): above the finger; under it when there is no room above (and it stays under until
 * there is clearly room again, so it does not flicker); beside it, on the roomier side, when there
 * is no room above or below. Always inside the area.
 */
export function loupePlace(
  x: number,
  y: number,
  area: { w: number; h: number },
  was: LoupeSide | null,
): { left: number; top: number; side: LoupeSide } {
  const s = LOUPE.size;
  const pad = 4;
  const clampX = (v: number) => Math.min(Math.max(v, pad), Math.max(pad, area.w - s - pad));
  const clampY = (v: number) => Math.min(Math.max(v, pad), Math.max(pad, area.h - s - pad));
  const above = y - LOUPE.lift - s;
  const below = y + LOUPE.lift;
  const roomAbove = above >= pad + (was === 'below' || was === 'beside' ? SWITCH_MARGIN : 0);
  const roomBelow = below + s <= area.h - pad;
  if (roomAbove) return { left: clampX(x - s / 2), top: above, side: 'above' };
  if (roomBelow) return { left: clampX(x - s / 2), top: below, side: 'below' };
  // neither: beside the finger, on the side with more room
  const right = x + LOUPE.lift;
  const left = x - LOUPE.lift - s;
  const goRight = area.w - x >= x;
  return { left: clampX(goRight ? right : left), top: clampY(y - s / 2), side: 'beside' };
}
