import { loupeAt, loupeLater, loupeOff } from '../loupe';
import { createPortal } from 'react-dom';
import { useLayoutEffect, useRef, useState, type PointerEvent as ReactPointerEvent, type ReactNode } from 'react';
import { fitBubble } from './bubbleFit';
import { buzz } from '../motion';
import type { Box, HighlightColor, InkColor, Mark, Page } from '../../model/document';
import { dragCrop, type CropHandle } from '../../signature/geometry';
import { LINE_DEFAULT, scaleStroke, simplify, strokeBox } from '../../edit/draw';
import { useAppStore } from '../store';
import type { PageBox } from './pageBox';
import { rafThrottle } from '../device';
import { Marks } from './MarksSvg';
import { snapLines, snapMove } from '../../edit/snap';
import { straighten, tapTail } from '../../edit/shapes';
import {
  circleMarks,
  formWords,
  nearWord,
  readingWords,
  selectedRuns,
  strikeMarks,
  textMarks,
  wordAt,
  wordMarkAt,
  zMark,
  type TextMarkKind,
  type WordMarkKind,
} from '../../edit/textMarks';
import type { FixLine } from '../../edit/fixText';
import { LockBadge } from './LockBadge';

/** Tools that put something on the page with a tap. */
export type PlaceTool = 'write' | 'tick' | 'cross' | 'date' | 'num';
/** Tools that draw with a finger drag. */
export type DrawTool = 'pen' | 'highlight' | 'eraser' | 'arrow' | 'line' | 'rect' | 'ellipse' | 'zline' | 'callout';
/** "Na tekście": highlight, underline or strike through real words of the page. */
export type TextTool = 'textHighlight' | 'textUnderline' | 'textStrike';
export const TEXT_TOOLS: readonly TextTool[] = ['textHighlight', 'textUnderline', 'textStrike'];
const TEXT_KIND: Record<TextTool, TextMarkKind> = { textHighlight: 'highlight', textUnderline: 'underline', textStrike: 'strike' };
/** Znaki → "Skreśl" and "Kółko": a tap on a word of a form strikes it out or circles it. */
export type WordTool = 'wordStrike' | 'wordCircle';
export const WORD_TOOLS: readonly WordTool[] = ['wordStrike', 'wordCircle'];
const WORD_KIND: Record<WordTool, WordMarkKind> = { wordStrike: 'strike', wordCircle: 'circle' };
/** Tools that need the words of the page. */
export const needsWords = (t: EditTool) => TEXT_TOOLS.includes(t as TextTool) || WORD_TOOLS.includes(t as WordTool);
export type EditTool = 'cover' | 'crop' | 'fixText' | TextTool | WordTool | PlaceTool | DrawTool | null;
export const PLACE_TOOLS: readonly PlaceTool[] = ['write', 'tick', 'cross', 'date', 'num'];
/** Tools that draw a line, with a "Grubość". */
export const LINE_TOOLS = [
  'pen',
  'arrow',
  'line',
  'rect',
  'ellipse',
  'zline',
  'wordStrike',
  'wordCircle',
  'textUnderline',
  'textStrike',
] as const;
export const DRAW_TOOLS: readonly DrawTool[] = ['pen', 'highlight', 'eraser', 'arrow', 'line', 'rect', 'ellipse', 'zline', 'callout'];
const isPlaceTool = (t: EditTool): t is PlaceTool => PLACE_TOOLS.includes(t as PlaceTool);
export type CoverColor = 'black' | 'white';

/** A tap (no drag) with Zasłoń places a box of this size around the finger. */
const TAP_BOX = { w: 0.3, h: 0.05 };
const MIN = 0.02;
const CORNERS: CropHandle[] = ['nw', 'ne', 'sw', 'se'];
/** Rough size of the bubble over a selected item (px). */
const BUBBLE = { w: 280, h: 56 };
/**
 * Room between the item and its bubble (px), so the bubble never covers the corner dots
 * (they stick out ~25 px with their touch area, more on a small item) or a signature's turn knob.
 */
export const BUBBLE_GAP = { mark: 50, small: 62, stamp: 70 };
/** Gumka: how close (fraction of the page width) the finger must pass to a drawing to rub it out. */
const ERASE = 0.025;
/** An item smaller than this on screen (px) gets its corner dots further out, so they do not hide it. */
const SMALL_PX = 48;
/** Room around a thin drawing so it can still be grabbed (fraction of the page). */
const GRAB = 0.015;
/** A moved item snaps to a line this close to it (px on screen). */
const SNAP_PX = 6;
/** A finger held this long on the page with Wpisz / ✓ / ✗ / Data brings the magnifier (ms). */
const LOUPE_HOLD_MS = 150;

type Handle = CropHandle | 'start' | 'end';
/** Items a chosen tool reaches through (things are put inside them); small ones stay tappable. */
const THROUGH = new Set<Mark['kind']>(['rect', 'ellipse', 'arrow', 'line', 'cover', 'pen', 'highlight']);
type BoxMark = Extract<Mark, Box>;

const clamp01 = (v: number) => Math.min(1, Math.max(0, v));
const hasBox = (m: Mark): m is BoxMark => 'w' in m;

/** The area that selects a mark: its box (an arrow's box made positive), or around a stroke. */
function hitBox(m: Mark): Box {
  if (!hasBox(m)) {
    const b = strokeBox(m.points);
    return { x: b.x - GRAB, y: b.y - GRAB, w: b.w + 2 * GRAB, h: b.h + 2 * GRAB };
  }
  if (m.kind === 'arrow' || m.kind === 'line') {
    const b = { x: Math.min(m.x, m.x + m.w), y: Math.min(m.y, m.y + m.h), w: Math.abs(m.w), h: Math.abs(m.h) };
    return { x: b.x - GRAB, y: b.y - GRAB, w: b.w + 2 * GRAB, h: b.h + 2 * GRAB };
  }
  return m;
}

/** Distance from point p to the segment a–b (all in the same units). */
function segDist(px: number, py: number, ax: number, ay: number, bx: number, by: number): number {
  const vx = bx - ax;
  const vy = by - ay;
  const len = vx * vx + vy * vy;
  const t = len ? Math.min(1, Math.max(0, ((px - ax) * vx + (py - ay) * vy) / len)) : 0;
  return Math.hypot(px - (ax + t * vx), py - (ay + t * vy));
}

/** Whether the gumka at (x, y) (page fractions; aspect = page height / width) touches a drawing. */
export function erases(m: Mark, x: number, y: number, aspect: number, zoom = 1): boolean {
  // the same reach on the screen at any zoom: zoomed in, the gumka rubs out more precisely
  const r = ERASE / zoom;
  if (m.kind === 'pen' || m.kind === 'highlight') {
    const pts = m.points;
    if (pts.length === 2) return Math.hypot(pts[0] - x, (pts[1] - y) * aspect) < r;
    for (let i = 0; i + 3 < pts.length; i += 2) {
      if (segDist(x, y * aspect, pts[i], pts[i + 1] * aspect, pts[i + 2], pts[i + 3] * aspect) < r) return true;
    }
    return false;
  }
  if (m.kind === 'arrow' || m.kind === 'line') return segDist(x, y * aspect, m.x, m.y * aspect, m.x + m.w, (m.y + m.h) * aspect) < r;
  if (m.kind === 'rect' || m.kind === 'ellipse' || m.kind === 'num' || m.kind === 'callout') {
    const inX = x > m.x - r && x < m.x + m.w + r;
    const inY = y * aspect > m.y * aspect - r && y * aspect < (m.y + m.h) * aspect + r;
    return inX && inY;
  }
  return false;
}

export interface BubbleAt {
  left: number;
  top: number;
  above: boolean;
  /** No room over or under the item: in its middle (the corner dots stay free). */
  inside?: boolean;
  /** The item itself (page px, as left/top) and the room kept from it (screen px): the bar is fitted on the screen from these. */
  item?: { x: number; y: number; w: number; h: number };
  gap?: number;
}

/**
 * Where the bubble over a selected item goes: over it, under it when there is no room above, or in
 * its middle when there is room neither over nor under it (an item over the whole page); inside
 * the screen sideways.
 */
export function bubblePlace(b: Box, rect: PageBox, zoom = 1, gap = BUBBLE_GAP.mark): BubbleAt {
  const half = Math.min(BUBBLE.w, rect.stageW - 16) / 2 / zoom;
  const cx = rect.left + (b.x + b.w / 2) * rect.width;
  const left = Math.min(Math.max(cx, half + 8), rect.stageW - half - 8) - rect.left;
  const need = (BUBBLE.h + gap) / zoom;
  const fit = { item: { x: b.x * rect.width, y: b.y * rect.height, w: b.w * rect.width, h: b.h * rect.height }, gap };
  if (rect.top + b.y * rect.height - need > 0) return { left, top: b.y * rect.height - gap / zoom, above: true, ...fit };
  if (rect.top + (b.y + b.h) * rect.height + need < rect.stageH)
    return { left, top: (b.y + b.h) * rect.height + gap / zoom, above: false, ...fit };
  return { left, top: (b.y + b.h / 2) * rect.height, above: false, inside: true, ...fit };
}

/**
 * The bubble at a place from bubblePlace; `shift` moves it from page to stage coordinates. With `host`
 * it is drawn there (over the page, outside the crop clip), so a cropped page does not cut it off.
 */
export function BubbleAnchor({
  at,
  zoom,
  shift,
  host,
  children,
}: {
  at: BubbleAt;
  zoom: number;
  shift?: { x: number; y: number };
  host?: HTMLElement | null;
  children: ReactNode;
}) {
  const anchorEl = useRef<HTMLDivElement>(null);
  const posEl = useRef<HTMLDivElement>(null);
  // the first guess (above) is then fitted on the screen as it really is: the bar's own size, the zoom
  // and the page moved by the fingers, the top bar and the tools at the bottom (they cover the page)
  useLayoutEffect(() => {
    const anchor = anchorEl.current;
    const pos = posEl.current;
    const bar = pos?.firstElementChild as HTMLElement | null;
    const root = anchor?.closest('.preview');
    if (!anchor || !pos || !bar || !root || !at.item) return;
    const item = at.item;
    const place = () => {
      const r = root.getBoundingClientRect();
      if (r.height === 0 || bar.offsetWidth === 0) return; // not laid out (tests): the guess stays
      const top = root.querySelector('.preview-bar')?.getBoundingClientRect();
      const lows = [...root.querySelectorAll('.edit-tools, .preview-actions')]
        .map((e) => e.getBoundingClientRect())
        .filter((b) => b.height > 0)
        .map((b) => b.top);
      const area = {
        left: Math.max(r.left, 0),
        right: Math.min(r.right, window.innerWidth),
        top: Math.max(r.top, top?.bottom ?? r.top),
        bottom: Math.min(r.bottom, window.innerHeight, ...lows),
      };
      const p = anchor.getBoundingClientRect();
      const fit = fitBubble(
        {
          left: p.left + (item.x - at.left) * zoom,
          right: p.left + (item.x + item.w - at.left) * zoom,
          top: p.top + (item.y - at.top) * zoom,
          bottom: p.top + (item.y + item.h - at.top) * zoom,
        },
        { w: bar.offsetWidth, h: bar.offsetHeight },
        at.gap ?? BUBBLE_GAP.mark,
        area,
      );
      pos.style.transform = `translate(${fit.x - p.left}px, ${fit.y - p.top}px)`;
      pos.classList.remove('above', 'below', 'inside');
      pos.classList.add(fit.side);
      pos.style.setProperty('--arrow-x', `${fit.arrow}px`);
      pos.style.visibility = fit.hidden ? 'hidden' : '';
    };
    place();
    // a row opened in the bar (colours, sizes) makes it bigger: fitted again
    const seen = typeof ResizeObserver === 'function' ? new ResizeObserver(place) : null;
    seen?.observe(bar);
    window.addEventListener('resize', place);
    return () => {
      seen?.disconnect();
      window.removeEventListener('resize', place);
    };
  });
  const anchor = (
    <div
      ref={anchorEl}
      className="mark-bubble-anchor"
      style={{ left: at.left + (shift?.x ?? 0), top: at.top + (shift?.y ?? 0), transform: zoom !== 1 ? `scale(${1 / zoom})` : undefined }}
    >
      <div
        ref={posEl}
        className={`mark-bubble-pos ${at.inside ? 'inside' : at.above ? 'above' : 'below'}`}
        style={{ transform: at.inside ? 'translate(-50%, -50%)' : at.above ? 'translate(-50%, -100%)' : 'translate(-50%, 0)' }}
      >
        {children}
      </div>
    </div>
  );
  return host ? createPortal(anchor, host) : anchor;
}

/** A mark moved by (dx, dy) page fractions. */
export function moved(m: Mark, dx: number, dy: number): Mark {
  if (!hasBox(m)) return { ...m, points: m.points.map((v, i) => clamp01(v + (i % 2 ? dy : dx))) };
  if (m.kind === 'arrow' || m.kind === 'line') return { ...m, x: m.x + dx, y: m.y + dy };
  const box = dragCrop(m, 'move', dx, dy, 1, 1, MIN);
  // a Dymek's tail moves with it
  if (m.kind === 'callout') return { ...m, ...box, tx: clamp01(m.tx + box.x - m.x), ty: clamp01(m.ty + box.y - m.y) };
  return { ...m, ...box };
}

/** Marks of the page drawn over the preview; in "Edytuj" they can be made, moved, resized, removed. */
export function MarkLayer({
  page,
  rect,
  editing,
  tool,
  coverColor,
  ink,
  highlight,
  line = LINE_DEFAULT,
  zoom = 1,
  bubbleHost,
  selectedId,
  onSelect,
  onPlace,
  onCallout,
  filled = false,
  onFixText,
  onEditText,
  extra,
  bubble,
  onEmptyTap,
  words,
  onOpen,
}: {
  page: Page;
  rect: PageBox;
  editing: boolean;
  tool: EditTool;
  coverColor: CoverColor;
  /** Colour of new pen lines, arrows and shapes. */
  ink: InkColor;
  /** Colour of new highlighter strokes. */
  highlight: HighlightColor;
  /** "Grubość" of new lines, 1–12. */
  line?: number;
  /** Pinch zoom of the page in "Edytuj" (the bubble keeps its size). */
  zoom?: number;
  /** Where the bubble is drawn (outside the crop clip); inside the layer when missing. */
  bubbleHost?: HTMLElement | null;
  selectedId: string | null;
  onSelect(id: string | null): void;
  /** A tap on the page with Wpisz / ✓ / ✗ / Data, at page fractions. */
  onPlace(tool: PlaceTool, at: { x: number; y: number }): void;
  /** "Dymek": dragged from the point it shows (`tip`) to where its box goes (`at`); the text is asked for next. */
  onCallout?(tip: { x: number; y: number }, at: { x: number; y: number }): void;
  /** "Wypełnienie" of new Prostokąty and Kółka. */
  filled?: boolean;
  /** "Popraw napis": the box dragged over the old words. */
  onFixText?(box: Box): void;
  /** Drawn with the marks but not editable here (the page numbers of "Numeracja i stopka"). */
  extra?: Mark[];
  /** A second tap on a selected text: change it. */
  onEditText(m: Extract<Mark, { kind: 'text' | 'callout' }>): void;
  /** Panel shown over the selected item (colour, size, duplicate, remove). */
  bubble?(m: Mark): ReactNode;
  /** The preview (not editing): a tap on something added opens "Edytuj" with it chosen. */
  onOpen?(id: string): void;
  /** A touch on the page where no drawing is, with no tool chosen (a signature "Pod spód" may lie there). */
  onEmptyTap?(at: { x: number; y: number }): void;
  /** "Na tekście": the words of the page (null while they are still looked for). */
  words?: FixLine[] | null;
}) {
  const { addMark, addMarks, updateMark, removeMarks } = useAppStore();
  /** "Na tekście": the marks over the words chosen so far (before the finger lifts). */
  const [liveRuns, setLiveRuns] = useState<Mark[]>([]);
  /** A mark being drawn or changed, shown before it is committed (one undo step per gesture). */
  const [live, setLive] = useState<Mark | null>(null);
  /** Drawings the gumka went over in the gesture under way (removed when the finger lifts). */
  const [erased, setErased] = useState<string[]>([]);
  /** Guide lines while a moved item lies on a line of another (page fractions). */
  const [guides, setGuides] = useState<{ x: number | null; y: number | null }>({ x: null, y: null });
  /** The lines the moved item lies on now (a new one gives a tick). */
  const snapped = useRef<{ x: number | null; y: number | null }>({ x: null, y: null });

  /** Pointer position as fractions of the page. */
  const frac = (e: { clientX: number; clientY: number }, layer: HTMLElement) => {
    // the drawn size of the layer (it is bigger on screen when the page is zoomed in)
    const b = layer.getBoundingClientRect();
    return { x: (e.clientX - b.left) / (b.width || rect.width), y: (e.clientY - b.top) / (b.height || rect.height) };
  };
  /** How far the finger went, in px on the screen (zoomed in, the page is bigger there). */
  const dist = (a: { x: number; y: number }, b: { x: number; y: number }) =>
    Math.hypot((b.x - a.x) * rect.width, (b.y - a.y) * rect.height) * zoom;
  /** A tap's ready-made box (Zasłoń, Popraw napis): the same size on the screen at any zoom. */
  const tapBox = (a: { x: number; y: number }) => {
    const w = TAP_BOX.w / zoom;
    const h = TAP_BOX.h / zoom;
    return { x: clamp01(a.x - w / 2), y: clamp01(a.y - h / 2), w, h };
  };

  const follow = (
    el: HTMLElement,
    pointerId: number,
    eachMove: (e: PointerEvent) => void,
    lift: (e: PointerEvent) => void,
    /** Every finger move counts (a pen line keeps all its points; it throttles its own drawing). */
    every = false,
  ) => {
    // finger moves come far more often than the screen redraws: one update per frame
    const frame = rafThrottle(eachMove);
    const move = (e: PointerEvent) => (every ? eachMove(e) : frame(e));
    const up = (e: PointerEvent) => {
      frame.flush();
      lift(e);
    };
    try {
      el.setPointerCapture?.(pointerId);
    } catch {
      // a pointer the browser no longer tracks: follow it without capture
    }
    const off = () => {
      el.removeEventListener('pointermove', move);
      el.removeEventListener('pointerup', end);
      el.removeEventListener('pointercancel', cancel);
    };
    const end = (e: PointerEvent) => {
      off();
      up(e);
    };
    // a second finger (pinch zoom) or the browser took the pointer: nothing is made
    const cancel = () => {
      frame.cancel();
      off();
      loupeOff();
      setLive(null);
      setLiveRuns([]);
      setErased([]);
    };
    el.addEventListener('pointermove', move);
    el.addEventListener('pointerup', end);
    el.addEventListener('pointercancel', cancel);
  };

  /** A finger on an empty part of the page: place, draw or cover, depending on the tool. */
  const onLayerDown = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (!editing || e.target !== e.currentTarget) return;
    begin(e, e.currentTarget);
  };
  /** Starts the tool's work at the finger (also over an item the tool passes through). */
  const begin = (e: ReactPointerEvent<HTMLElement>, layer: HTMLElement) => {
    // a touch outside the selected item hides its handles; new items come without them
    onSelect(null);
    if (!tool) onEmptyTap?.(frac(e, layer));
    if (!tool || tool === 'crop') return;
    e.preventDefault();
    const a = frac(e, layer);
    const id = crypto.randomUUID();

    if (isPlaceTool(tool)) {
      // a finger covers the spot: held or slid, the magnifier shows it and the item goes where the finger lifts
      const finger = e.pointerType === 'touch';
      let at = a;
      let far = false;
      // held still a moment: the magnifier (a move or a second finger calls it off)
      loupeLater(e, LOUPE_HOLD_MS);
      follow(
        layer,
        e.pointerId,
        (ev) => {
          at = frac(ev, layer);
          if (dist(a, at) > 10) far = true;
          if (finger) loupeAt(ev);
        },
        () => {
          loupeOff();
          if (finger) onPlace(tool, { x: clamp01(at.x), y: clamp01(at.y) });
          else if (!far) onPlace(tool, a);
        },
      );
      return;
    }

    if (TEXT_TOOLS.includes(tool as TextTool)) {
      const list = readingWords(words ?? []);
      if (!list.length) return;
      const aspect = rect.height / rect.width;
      const kind = TEXT_KIND[tool as TextTool];
      const from = wordAt(list, a, aspect);
      let to = from;
      const make = () => textMarks(selectedRuns(list, from, to), kind, { highlight, ink }, aspect, line);
      setLiveRuns(make());
      follow(
        layer,
        e.pointerId,
        (ev) => {
          const next = wordAt(list, frac(ev, layer), aspect);
          if (next === to) return;
          to = next;
          setLiveRuns(make());
        },
        () => {
          setLiveRuns([]);
          addMarks(page.id, make()); // one undo step for the whole run of words
        },
      );
      return;
    }

    if (WORD_TOOLS.includes(tool as WordTool)) {
      // still reading the page: the tap waits for the words (the hint says so)
      if (words === null || words === undefined) return;
      const aspect = rect.height / rect.width;
      const kind = WORD_KIND[tool as WordTool];
      const list = formWords(words);
      const from = nearWord(list, a, aspect);
      if (from < 0) {
        // away from every word (or a page with no text): the mark goes where the finger lifts
        let at = a;
        follow(
          layer,
          e.pointerId,
          (ev) => (at = frac(ev, layer)),
          () => addMark(page.id, wordMarkAt(kind, { x: clamp01(at.x), y: clamp01(at.y) }, ink, line)),
        );
        return;
      }
      let to = from;
      const make = () => {
        const runs = selectedRuns(list, from, to);
        return kind === 'strike' ? strikeMarks(runs, ink, line) : circleMarks(runs, ink, aspect, line);
      };
      setLiveRuns(make());
      follow(
        layer,
        e.pointerId,
        (ev) => {
          const next = wordAt(list, frac(ev, layer), aspect);
          if (next === to) return;
          to = next;
          setLiveRuns(make());
        },
        () => {
          setLiveRuns([]);
          addMarks(page.id, make());
        },
      );
      return;
    }

    if (tool === 'eraser') {
      const aspect = rect.height / rect.width;
      const hit = new Set<string>();
      const rub = (p: { x: number; y: number }) => {
        let more = false;
        for (const m of page.marks ?? []) {
          if (!m.locked && !hit.has(m.id) && erases(m, p.x, p.y, aspect, zoom)) {
            hit.add(m.id);
            more = true;
          }
        }
        if (more) showErased();
      };
      const showErased = rafThrottle(() => setErased([...hit]));
      rub(a);
      showErased.flush();
      follow(
        layer,
        e.pointerId,
        (ev) => rub(frac(ev, layer)),
        () => {
          showErased.cancel();
          setErased([]);
          removeMarks(page.id, [...hit]); // one undo step for the whole rub
        },
        true,
      );
      return;
    }

    if (tool === 'pen' || tool === 'highlight') {
      const points = [clamp01(a.x), clamp01(a.y)];
      const make = (): Mark =>
        tool === 'pen'
          ? { id, kind: 'pen', color: ink, points: [...points], lw: line }
          : { id, kind: 'highlight', color: highlight, points: [...points] };
      setLive(make());
      // every point is kept; the line on the screen is redrawn once per frame
      const show = rafThrottle(() => setLive(make()));
      follow(
        layer,
        e.pointerId,
        (ev) => {
          const b = frac(ev, layer);
          points.push(clamp01(b.x), clamp01(b.y));
          show();
        },
        () => {
          show.cancel();
          setLive(null);
          const m = make() as Extract<Mark, { points: number[] }>;
          addMark(page.id, { ...m, points: simplify(m.points, 0.0015) });
        },
        true,
      );
      return;
    }

    // Zasłoń, Popraw napis, Strzałka, Prostokąt, Kółko, Zetka: a drag from corner to corner (arrow: from start to tip)
    let b = a;
    /** Linia, Strzałka: nearly level or upright is made so, and the guide shows it. */
    let axis: 'h' | 'v' | null = null;
    const shape = (): Mark => {
      if (tool === 'arrow' || tool === 'line') {
        const s = straighten(a, { x: clamp01(b.x), y: clamp01(b.y) }, rect.width, rect.height);
        if (s.axis !== axis) {
          if (s.axis) buzz(4);
          axis = s.axis;
          setGuides({ x: axis === 'v' ? a.x : null, y: axis === 'h' ? a.y : null });
        }
        return { id, kind: tool, color: ink, x: a.x, y: a.y, w: s.b.x - a.x, h: s.b.y - a.y, lw: line };
      }
      // Dymek: while dragging, a line from the point shown to where the box goes
      if (tool === 'callout') return { id, kind: 'line', color: ink, x: a.x, y: a.y, w: clamp01(b.x) - a.x, h: clamp01(b.y) - a.y };
      const x = clamp01(Math.min(a.x, b.x));
      const y = clamp01(Math.min(a.y, b.y));
      const box = { x, y, w: clamp01(Math.max(a.x, b.x)) - x, h: clamp01(Math.max(a.y, b.y)) - y };
      if (tool === 'fixText') return { id, kind: 'cover', color: 'white', ...box };
      if (tool === 'zline') return zMark(box, ink, id, line);
      return tool === 'cover'
        ? { id, kind: 'cover', color: coverColor, ...box }
        : { id, kind: tool as 'rect' | 'ellipse', color: ink, ...box, lw: line, ...(filled ? { filled: true } : {}) };
    };
    follow(
      layer,
      e.pointerId,
      (ev) => {
        b = frac(ev, layer);
        loupeAt(ev); // the corner under the finger, magnified
        setLive(shape());
      },
      () => {
        loupeOff();
        setLive(null);
        if (axis) setGuides({ x: null, y: null });
        const small = dist(a, b) < 12;
        if (tool === 'callout') {
          // a tap: a Dymek where the finger was, its tail down and to the left
          if (small) onCallout?.(tapTail(a), a);
          else onCallout?.(a, { x: clamp01(b.x), y: clamp01(b.y) });
          return;
        }
        if (tool === 'fixText') {
          const m = shape() as BoxMark;
          // a tap: a line-high box from the finger
          const box = small ? tapBox(a) : m;
          onFixText?.({
            x: Math.min(box.x, 1 - box.w),
            y: Math.min(box.y, 1 - box.h),
            w: Math.max(box.w, MIN / zoom),
            h: Math.max(box.h, MIN / zoom),
          });
          return;
        }
        if (tool === 'cover' && small) {
          // a tap: a ready-made box around the finger
          const box = tapBox(a);
          addMark(page.id, {
            id,
            kind: 'cover',
            color: coverColor,
            x: Math.min(box.x, 1 - box.w),
            y: Math.min(box.y, 1 - box.h),
            w: box.w,
            h: box.h,
          });
        } else if (small) {
          return; // a tap with an arrow or a shape draws nothing
        } else {
          const m = shape();
          addMark(page.id, tool === 'cover' && hasBox(m) ? { ...m, w: Math.max(m.w, MIN / zoom), h: Math.max(m.h, MIN / zoom) } : m);
        }
      },
    );
  };

  /** Moving (middle), resizing (corner) or bending an arrow (its ends): one undo step per drag. */
  /** A shape (not a small text / tick / date) the chosen tool reaches through. */
  const passes = (m: Mark) => !!tool && tool !== 'crop' && m.id !== selectedId && THROUGH.has(m.kind);

  const onItemDown = (m: Mark, handle: Handle) => (e: ReactPointerEvent<HTMLElement>) => {
    if (!editing) return;
    e.stopPropagation();
    // with a tool chosen, shapes let the finger through: a tick inside a big square, text on a cover
    if (passes(m)) {
      begin(e, e.currentTarget.closest('.mark-layer') as HTMLElement);
      return;
    }
    e.preventDefault();
    const wasSelected = m.id === selectedId;
    onSelect(m.id);
    snapped.current = { x: null, y: null };
    if (m.locked) return; // "Zablokuj": a touch only selects it (its bubble has "Odblokuj")
    const layer = e.currentTarget.closest('.mark-layer') as HTMLElement;
    const a = frac(e, layer);
    // text and ticks keep their shape when resized (the text grows with the box height)
    const keepShape =
      (m.kind === 'text' || m.kind === 'check' || m.kind === 'cross' || m.kind === 'num' || m.kind === 'callout') && handle !== 'move';
    let next: Mark = m;
    let far = false;
    // a moved item snaps to the middle of the page and to the edges and middles of the other items
    const lines = snapLines(
      [...(page.marks ?? []).filter((o) => o.id !== m.id).map(hitBox), ...(page.stamps ?? [])].filter((o) => o.w > 0 && o.h > 0),
    );
    const own = hitBox(m);
    follow(
      e.currentTarget,
      e.pointerId,
      (ev) => {
        loupeAt(ev); // a finger hides the spot it drags: show it magnified
        const b = frac(ev, layer);
        if (dist(a, b) > 6) far = true;
        if (!far) return;
        let dx = b.x - a.x;
        let dy = b.y - a.y;
        if (handle === 'move') {
          const s = snapMove({ ...own, x: own.x + dx, y: own.y + dy }, lines, SNAP_PX / zoom / rect.width, SNAP_PX / zoom / rect.height);
          dx += s.dx;
          dy += s.dy;
          // a small tick in the hand the moment it lines up (Android)
          if ((s.gx !== null && s.gx !== snapped.current.x) || (s.gy !== null && s.gy !== snapped.current.y)) buzz(4);
          snapped.current = { x: s.gx, y: s.gy };
          setGuides({ x: s.gx, y: s.gy });
        }
        if (handle === 'move') next = moved(m, dx, dy);
        else if ((m.kind === 'arrow' || m.kind === 'line') && handle === 'start')
          next = { ...m, x: m.x + dx, y: m.y + dy, w: m.w - dx, h: m.h - dy };
        else if ((m.kind === 'arrow' || m.kind === 'line') && handle === 'end') next = { ...m, w: m.w + dx, h: m.h + dy };
        else if (m.kind === 'callout' && handle === 'end') next = { ...m, tx: clamp01(m.tx + dx), ty: clamp01(m.ty + dy) };
        else if (m.kind === 'pen' && handle !== 'start' && handle !== 'end') {
          // a pen line (a Zetka, a drawing) stretched by a corner: its points move with the box
          const from = strokeBox(m.points);
          next = { ...m, points: scaleStroke(m.points, from, dragCrop(from, handle, dx, dy, 1, 1, 0.01)) };
        } else if (hasBox(m) && handle !== 'start' && handle !== 'end') {
          let box = dragCrop(m, handle, dx, dy, 1, 1, MIN / zoom);
          if (keepShape) {
            const w = Math.min(1 - box.x, m.w * (box.h / m.h));
            box = { ...box, w, x: handle === 'nw' || handle === 'sw' ? m.x + m.w - w : box.x };
          }
          next = { ...m, ...box } as Mark;
        }
        setLive(next);
      },
      () => {
        loupeOff();
        setLive(null);
        setGuides({ x: null, y: null });
        if (far && next !== m) {
          const { id: _id, kind: _kind, ...patch } = next as Mark & Record<string, unknown>;
          updateMark(page.id, m.id, patch);
        } else if (!far && wasSelected && handle === 'move' && (m.kind === 'text' || m.kind === 'callout')) onEditText(m);
      },
    );
  };

  /** An item is being dragged (moved, resized): its frame and dots step aside so its real place shows. */
  const moving = !!live && (page.marks ?? []).some((m) => m.id === live.id);
  const marks = (page.marks ?? []).filter((m) => !erased.includes(m.id));
  const withLive = live
    ? marks.some((m) => m.id === live.id)
      ? marks.map((m) => (m.id === live.id ? live : m))
      : [...marks, live]
    : marks;
  const shown = liveRuns.length ? [...withLive, ...liveRuns] : withLive;
  const pct = (v: number) => `${v * 100}%`;
  const chosen = marks.find((m) => m.id === selectedId);
  const drawing = editing && tool !== null && tool !== 'crop';

  return (
    <div
      className={`${drawing ? 'mark-layer drawing' : editing ? 'mark-layer editing' : 'mark-layer'}${moving ? ' moving' : ''}`}
      style={{ left: rect.left, top: rect.top, width: rect.width, height: rect.height }}
      onPointerDown={onLayerDown}
    >
      <Marks marks={extra?.length ? [...shown, ...extra] : shown} pageW={rect.width} pageH={rect.height} />
      {live && guides.x !== null && <span className="snap-guide v" aria-hidden="true" style={{ left: pct(guides.x) }} />}
      {live && guides.y !== null && <span className="snap-guide h" aria-hidden="true" style={{ top: pct(guides.y) }} />}
      {editing &&
        shown.map((m) => {
          const b = hitBox(m);
          const selected = m.id === selectedId;
          const ends = m.kind === 'arrow' || m.kind === 'line';
          // turned with its page: the frame turns with it; its size is changed in the bubble (S / M / L)
          const turn = 'rot' in m && m.kind !== 'arrow' && m.rot ? m.rot : 0;
          const corners = (hasBox(m) || m.kind === 'pen') && !ends && !turn && !m.locked;
          return (
            <div
              key={m.id}
              data-mark={m.id}
              className={`mark-item${selected ? ' selected' : ''}${passes(m) ? ' through' : ''}${b.w * rect.width < SMALL_PX || b.h * rect.height < SMALL_PX ? ' small' : ''}`}
              style={{
                left: pct(b.x),
                top: pct(b.y),
                width: pct(b.w),
                height: pct(b.h),
                ...(turn ? { transform: `rotate(${turn}deg)`, transformOrigin: 'center' } : {}),
              }}
              onPointerDown={onItemDown(m, 'move')}
            >
              {m.locked && <LockBadge />}
              {selected && !m.locked && (
                <>
                  {corners &&
                    CORNERS.map((c) => <span key={c} className={`mark-handle ${c}`} aria-hidden="true" onPointerDown={onItemDown(m, c)} />)}
                  {ends &&
                    (['start', 'end'] as const).map((h) => {
                      const px = h === 'start' ? m.x : m.x + m.w;
                      const py = h === 'start' ? m.y : m.y + m.h;
                      return (
                        <span
                          key={h}
                          className="mark-handle end"
                          data-handle={h}
                          aria-hidden="true"
                          style={{ left: pct((px - b.x) / b.w), top: pct((py - b.y) / b.h) }}
                          onPointerDown={onItemDown(m, h)}
                        />
                      );
                    })}
                  {m.kind === 'callout' && (
                    // the tail's tip: dragged to point somewhere else
                    <span
                      className="mark-handle end"
                      data-handle="tip"
                      aria-hidden="true"
                      style={{ left: pct((m.tx - b.x) / b.w), top: pct((m.ty - b.y) / b.h) }}
                      onPointerDown={onItemDown(m, 'end')}
                    />
                  )}
                </>
              )}
            </div>
          );
        })}
      {/* the preview: what was added is part of the page; a tap on it opens Edytuj with it chosen */}
      {!editing &&
        onOpen &&
        marks.map((m) => {
          const b = hitBox(m);
          return (
            <div
              key={m.id}
              data-mark={m.id}
              className="mark-item still"
              style={{ left: pct(b.x), top: pct(b.y), width: pct(b.w), height: pct(b.h) }}
              onClick={() => onOpen(m.id)}
            />
          );
        })}
      {editing && bubble && chosen && !live && (
        <BubbleAnchor
          at={bubblePlace(
            hitBox(chosen),
            rect,
            zoom,
            hitBox(chosen).w * rect.width < SMALL_PX || hitBox(chosen).h * rect.height < SMALL_PX ? BUBBLE_GAP.small : BUBBLE_GAP.mark,
          )}
          zoom={zoom}
          host={bubbleHost}
          shift={bubbleHost ? { x: rect.left, y: rect.top } : undefined}
        >
          {bubble(chosen)}
        </BubbleAnchor>
      )}
    </div>
  );
}
