import { useLayoutEffect, useRef } from 'react';
import { LOUPE, loupePlace, loupeZoom, useLoupePoint, type LoupeSide } from '../loupe';

/** What the magnifier leaves out of its copy of the page: the dots and bubbles over it. */
const NOT_IN_LOUPE = '.mark-handle, .mark-bubble-anchor, .mark-bubble, .loupe';
/** The parts of the page that change while a finger drags (an item, a corner, the crop frame). */
const MOVING = ['.mark-layer', '.crop-frame'];

const cleaned = (el: Element) => {
  const copy = el.cloneNode(true) as HTMLElement;
  copy.querySelectorAll(NOT_IN_LOUPE).forEach((e) => e.remove());
  return copy;
};

/**
 * The magnifier over the page in "Edytuj": while a finger drags a corner dot, an item or the crop
 * frame, a round window near the finger shows the page under it, larger, with a cross at the spot.
 * It shows the page as it is now, with everything put on it (text, numbers, drawings, signatures).
 */
export function EditLoupe({
  stage,
  img,
  zoom,
}: {
  stage: HTMLElement | null;
  img: HTMLImageElement | null;
  zoom: { x: number; y: number; z: number };
}) {
  const point = useLoupePoint();
  const content = useRef<HTMLDivElement>(null);
  /** The side it was on (it stays there while it can: no flicker). */
  const side = useRef<LoupeSide | null>(null);
  // a copy of the zoomed page with all its layers: the whole page once when the magnifier comes,
  // then only the parts that move (the page picture and the signatures stay as they are)
  useLayoutEffect(() => {
    const host = content.current;
    const page = stage?.querySelector<HTMLElement>('.preview-zoom');
    if (!host || !page) return;
    const copy = host.firstElementChild as HTMLElement | null;
    const fresh = () => {
      const c = cleaned(page);
      c.style.transform = 'none';
      host.replaceChildren(c);
    };
    if (!copy) return fresh();
    for (const sel of MOVING) {
      const now = page.querySelector(sel);
      const old = copy.querySelector(sel);
      if (!now && !old) continue;
      if (!now || !old) return fresh();
      old.replaceWith(cleaned(now));
    }
  });
  if (!point || !stage) {
    side.current = null;
    return null;
  }
  const r = stage.getBoundingClientRect();
  // the room over the tool panel: the magnifier never goes under it
  const tools = document.querySelector('.edit-tools')?.getBoundingClientRect();
  const h = tools && tools.top > r.top ? Math.min(r.height, tools.top - r.top) : r.height;
  const sx = point.x - r.left;
  const sy = point.y - r.top;
  // the spot on the unzoomed page, and the scale of the window over the page
  const cx = (sx - zoom.x) / zoom.z;
  const cy = (sy - zoom.y) / zoom.z;
  const k = loupeZoom(zoom.z) * zoom.z;
  const s = LOUPE.size;
  const spot = loupePlace(sx, sy, { w: r.width, h }, side.current);
  side.current = spot.side;
  return (
    <div className="loupe" aria-hidden="true" style={{ left: spot.left, top: spot.top, width: s, height: s }}>
      <div
        ref={content}
        className="loupe-content"
        style={{ width: r.width, height: r.height, transform: `translate(${s / 2 - cx * k}px, ${s / 2 - cy * k}px) scale(${k})` }}
      >
        {img && !stage.querySelector('.preview-zoom') && (
          <img
            className={img.className}
            src={img.currentSrc || img.src}
            alt=""
            draggable={false}
            style={{ width: img.offsetWidth || undefined, height: img.offsetHeight || undefined, transform: img.style.transform }}
          />
        )}
      </div>
    </div>
  );
}
