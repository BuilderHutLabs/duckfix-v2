import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  useSyncExternalStore,
  type MouseEvent as ReactMouseEvent,
  type PointerEvent as ReactPointerEvent,
  type CSSProperties,
} from 'react';
import { buzz, canAnimate, motionReduced, thumbOf } from './motion';
import { effectiveRotation } from '../model/document';
import { releaseCanvas, renderNow, renderPage } from '../imaging/render';
import { applyCanvasFilter } from '../imaging/filter';
import type { ThumbnailCache } from './thumbnails';
import { footerWords, useAppStore } from './store';
import { strings } from './strings';
import { FixTextTip, PreviewTip, SignTip, StraightenTip } from './Tips';
import { PagesPickSheet } from './edit/PagesPickSheet';
import { loadInsertImage } from '../edit/imageInsert';
import { MAX_SKEW } from '../model/document';
import { useContinuousAngle } from './angle';
import { IconChevronLeft, IconChevronRight, IconClose, IconRedo, IconUndo } from './icons';
import { StampLayer } from './StampLayer';
import { usePageBox } from './edit/pageBox';
import { usePageSwipe } from './edit/usePageSwipe';
import { skewPage } from '../edit/turn';
import { MarkLayer, WORD_TOOLS, moved, needsWords, type CoverColor, type EditTool, type WordTool } from './edit/MarkLayer';
import { EditTools, type ToolGroup } from './edit/EditTools';
import { MarkBubble, SnapNote, StampBubble } from './edit/MarkBubble';
import { FixTextSheet, type FixFont } from './edit/FixTextSheet';
import { replaceBoxes, sampleColors, uncovered, type FixLine, type FixWord, type Rgba } from '../edit/fixText';
import { cropUrl, grayOf, pageImage } from './edit/pageGray';
import { findLine, textOnLine, type Gray, type WriteLine } from '../edit/lines';
import { findCheckbox, tickInBox } from '../edit/boxes';
import { calloutBox, calloutFont, nextNumber, numBox } from '../edit/shapes';
import { EditLoupe } from './edit/EditLoupe';
import { loupeOff } from './loupe';
import { ZoomChip } from './edit/ZoomPanel';
import { fitStamp } from '../edit/stampFit';
import { StraightenRuler } from './edit/StraightenRuler';
import { MIN_SKEW_SCORE, estimateSkew } from '../imaging/deskew';
import { toGray } from '../imaging/gray';
import { CropFrame } from './edit/CropFrame';
import { cropClip } from './edit/MarksSvg';
import { footerPlace, pageFooter } from '../edit/footer';
import type { Doc } from '../model/document';

/** The page numbers of "Numeracja i stopka" on this page (none when it is not numbered). */
function previewFooter(doc: Doc, page: Doc['pages'][number]) {
  if (!doc.footer) return undefined;
  const at = footerPlace(
    doc.footer,
    doc.pages.map((p) => p.id),
    page.id,
  );
  return at ? pageFooter(doc.footer, page, at.index, at.total, footerWords()) : undefined;
}
import { TextSheet } from './TextSheet';
import { SignatureSheet } from './SignatureSheet';
import {
  loadSignWithDate,
  loadSignatures,
  removeSignature,
  saveSignWithDate,
  type SavedSignature,
  type SignatureKind,
  type StoredSignature,
} from '../signature/storage';
import { findSignSpots, signFallback, signOnLine } from '../edit/signDate';
import { loadMyData, setMyData } from './TemplateSheet';
import { SignaturePicker } from './SignaturePicker';
import { StampCaseSheet, StampDateSheet, StampPicker, isDated, type PickedStamp } from './StampPicker';
import { QrSheet } from './QrSheet';
import { stepBack, useBackLayer } from './backStack';
import { isWeakDevice } from './device';
import { fromIsoDay } from '../edit/stamps';
import { stampImage } from '../edit/stampImage';
import { isoDay } from '../edit/stamps';
import { QuickInsert, quickText } from './edit/QuickInsert';
import type { QuickItem } from '../edit/quick';
import { MarkTextSheet } from './edit/MarkTextSheet';
import { loadEditStyle, saveEditStyle, swapInRow, type EditStyle } from './edit/style';
import { FONT_FRAC, TICK_FRAC, newTextBox, textFont, tickBox, todayText, type MarkSize } from '../edit/text';
import { currentLanguage } from '../i18n';
import type { Box, HighlightColor, InkColor, Mark, Stamp } from '../model/document';

interface Props {
  /** Visible pages in grid order; the arrows walk this list. */
  pageIds: string[];
  /** Injectable for tests. */
  render?: typeof renderPage;
  /** Its miniature is shown while the sharp render loads. */
  cache?: ThumbnailCache;
}

/** A touch hold opens the preview under the finger; the click that follows the touchend must not hit it. */
const GHOST_CLICK_MS = 400;
const noSubscribe = () => () => {};
/** Pinch zoom of the page in Edytuj. */
const MAX_ZOOM = 4;
/** How long "Ustawiony na linii · Cofnij" stays (ms). */
const SNAP_NOTE_MS = 4000;
/** Two taps this close in time are a double tap (ms); it zooms in this much. */
const DOUBLE_TAP_MS = 320;
const DOUBLE_TAP_ZOOM = 2;
/** "Auto" in Prostuj: how long the angle glides to its place (ms). */
const AUTO_GLIDE_MS = 550;
/** The page growing out of its thumbnail as the preview opens (ms). */
const GROW_MS = 320;
type Zoom = { z: number; x: number; y: number };
const NO_ZOOM: Zoom = { z: 1, x: 0, y: 0 };

/** Long side of the sharp render: enough for the screen at its pixel density, bounded for iOS memory. */
function previewMaxSide(): number {
  const screenSide = Math.max(window.innerWidth, window.innerHeight) * (window.devicePixelRatio || 1);
  return Math.round(Math.min(isWeakDevice() ? 1600 : 2400, Math.max(1600, screenSide)));
}

function canvasToBlob(canvas: HTMLCanvasElement): Promise<Blob> {
  return new Promise((resolve, reject) => canvas.toBlob((b) => (b ? resolve(b) : reject(new Error('toBlob failed'))), 'image/jpeg', 0.92));
}

let measureCtx: CanvasRenderingContext2D | null | undefined;
/** Width of a line of text in the font of a text mark; estimated when there is no canvas. */
function measureText(line: string, px: number, style: { bold?: boolean; font?: 'hand' | 'serif' | 'mono' } = {}): number {
  if (measureCtx === undefined) measureCtx = document.createElement('canvas').getContext('2d');
  if (!measureCtx) return line.length * (style.bold ? 0.6 : 0.55) * px;
  measureCtx.font = textFont(style, px);
  return measureCtx.measureText(line).width;
}

/**
 * The transform that lays the page shown in the stage (fitted, centred) over a thumbnail's picture:
 * the same page, so only the size and the place change.
 */
function thumbTransform(stage: HTMLElement, thumb: DOMRect): string {
  const s = stage.getBoundingClientRect();
  // the page fills the stage the way the thumbnail's picture fills its box: the same shape, fitted
  const k = Math.min(s.width / thumb.width, s.height / thumb.height);
  const scale = 1 / k;
  const dx = thumb.left + thumb.width / 2 - (s.left + s.width / 2);
  const dy = thumb.top + thumb.height / 2 - (s.top + s.height / 2);
  return `translate(${dx}px, ${dy}px) scale(${scale})`;
}

/** Full-screen view of one page, rotated the way it will be saved. */
export function PagePreview({ pageIds, render = renderNow, cache }: Props) {
  const {
    previewId,
    previewTool,
    takePreviewTool,
    pageWords,
    doc,
    sources,
    rotate,
    closePreview,
    openPreview,
    addStamp,
    addSignWithDate,
    setCrop,
    addMark,
    updateMark,
    removeMark,
    removeStamp,
    moveStamp,
    markOnAllPages,
    stampOnAllPages,
    markOnPages,
    stampOnPages,
    addMarks,
    setSkew,
    showError,
    hidePersonal,
    undo,
    redo,
    canUndo,
    canRedo,
    restoreDoc,
    layerItem,
    lockItem,
  } = useAppStore();
  /** Drawing a new signature or initials. */
  const [signing, setSigning] = useState<SignatureKind | null>(null);
  /** "Twoje podpisy" open, with the saved ones. */
  const [picking, setPicking] = useState<StoredSignature[] | null>(null);
  /** "Dodaj miejscowość i datę" (in "Moje podpisy") and the town it writes. */
  const [withDate, setWithDate] = useState(loadSignWithDate);
  const [city, setCity] = useState(() => loadMyData().city ?? '');
  /** "Podpis z datą" with no signature saved yet: it is drawn first, then both go on the page. */
  const signDateNext = useRef(false);
  /** "Pieczątki" open, with your own stamps. */
  const [stamping, setStamping] = useState<StoredSignature[] | null>(null);
  /** "Kod QR" open. */
  const [qr, setQr] = useState(false);
  /** "Zmień datę" of a placed ready-made stamp. */
  const [redating, setRedating] = useState<string | null>(null);
  /** "Nr sprawy" of a placed "Wpłynęło" being written (its id). */
  const [casing, setCasing] = useState<string | null>(null);
  const ownStamps = () => loadSignatures().filter((s) => s.kind === 'stamp');
  const openStamps = () => setStamping(ownStamps());
  const [reading, setReading] = useState(false);
  /** "Prostuj": the tilt shown while the slider moves (degrees), kept on Gotowe; null when not straightening. */
  const [straight, setStraight] = useState<number | null>(null);
  const straightRef = useRef(straight);
  straightRef.current = straight;
  /** "Na wybrane strony…" open for an item of this page. */
  const [pickPages, setPickPages] = useState<{ mark: Mark } | { stamp: Stamp } | null>(null);
  const imageInput = useRef<HTMLInputElement>(null);
  const [editing, setEditing] = useState(false);
  /** The document as it was when Edytuj started: ✕ brings it back. */
  const editStart = useRef<Doc | null>(null);
  const [tool, setTool] = useState<EditTool>(null);
  const [group, setGroup] = useState<ToolGroup>('text');
  const [folded, setFolded] = useState(false);
  /** The arrows' glide to a page beside (set below, where it can see the page box): for the keyboard too. */
  const slideToRef = useRef<(to: string | null, side: -1 | 1) => void>(() => {});
  const [zoom, setZoom] = useState<Zoom>(NO_ZOOM);
  /** Fingers on the page in Edytuj, and the pinch they make once there are two. */
  const fingers = useRef(new Map<number, { x: number; y: number; target: EventTarget | null }>());
  /** One finger moving a zoomed page in the preview. */
  const pan = useRef<{ id: number; x: number; y: number; from: Zoom; moved: boolean } | null>(null);
  /** For a double tap in the preview. */
  const tapStart = useRef<{ id: number; x: number; y: number } | null>(null);
  const lastTap = useRef<{ x: number; y: number; t: number } | null>(null);
  /** The kind of the last pointer on the page: a double click counts only from a mouse (a touch one is a double tap). */
  const lastPointer = useRef('');
  /** The frame of the angle gliding after "Auto" in Prostuj. */
  const glide = useRef(0);
  /** Where a glide of the angle is going (null: none under way). */
  const glideGoal = useRef<number | null>(null);
  /** Stops a glide at once; gives where it was going (so Gotowe keeps that, not a frame on the way). */
  const stopGlide = () => {
    cancelAnimationFrame(glide.current);
    const goal = glideGoal.current;
    glideGoal.current = null;
    return goal;
  };
  /** "Auto" could not read the page: said in the Prostuj panel itself (not under the preview). */
  const [autoNote, setAutoNote] = useState<string | null>(null);
  useEffect(() => {
    if (!autoNote) return;
    const t = window.setTimeout(() => setAutoNote(null), 3500);
    return () => window.clearTimeout(t);
  }, [autoNote]);
  /** Prostuj closes (Gotowe, Anuluj, Back): no late frame of a glide opens it again. */
  const endStraight = () => {
    stopGlide();
    setAutoNote(null);
    setStraight(null);
  };
  const pinch = useRef<{ d0: number; mx: number; my: number; from: Zoom } | null>(null);
  const pinchDone = useRef(false);
  const callingOff = useRef(false);
  const [coverColor, setCoverColor] = useState<CoverColor>('black');
  const [selectedId, setSelectedId] = useState<string | null>(null);
  /** "Przezroczystość" while its slider moves (kept when the finger lifts). */
  const [seeThrough, setSeeThrough] = useState<{ id: string; opacity: number } | null>(null);
  const [style, setStyle] = useState<EditStyle>(loadEditStyle);
  /** The "Wpisz" sheet: a new text at a tap, or changing a text already on the page. */
  /** The layer over the page where an item's bubble is drawn (not cut by the crop). */
  const [bubbleHost, setBubbleHost] = useState<HTMLDivElement | null>(null);
  const [writing, setWriting] = useState<
    | { at: { x: number; y: number }; line?: WriteLine | null }
    | { id: string; text: string }
    | { fix: Box }
    | { callout: { tip: { x: number; y: number }; at: { x: number; y: number } } }
    | null
  >(null);
  /** "Pisanie na kropkach": the text just put on a line, and where it would have gone without it ("Cofnij"). */
  const [snap, setSnap] = useState<{ id: string; plain?: Box } | null>(null);
  /** "Popraw tekst": choosing the old words by hand (a drag) instead of tapping a word found on the page. */
  const [fixManual, setFixManual] = useState(false);
  /** The words found on the page for "Popraw tekst" (null while they are looked for). */
  const [found, setFound] = useState<{ pageId: string; lines: FixLine[] | null; failed?: boolean } | null>(null);
  /** The word being replaced, with its line and the colours of the paper and the ink around it. */
  const [fixing, setFixing] = useState<{ word: FixWord; line: FixLine; colors: { paper: string; ink: string }; manual?: boolean } | null>(
    null,
  );
  // the note goes when something else is chosen, or by itself after a moment (the text stays chosen)
  useEffect(() => {
    if (!snap) return;
    if (selectedId !== snap.id) return setSnap(null);
    const t = setTimeout(() => setSnap(null), SNAP_NOTE_MS);
    return () => clearTimeout(t);
  }, [snap, selectedId]);
  /** The page in grey levels, looked at for lines to write on (made at the first tap, kept for the page). */
  const picture = useRef<{ key: string; img: Rgba | null; gray?: Gray | null } | null>(null);
  /** The page as it is seen (turned, straightened), made once per page and kept. */
  const pagePicture = () => {
    const img = imgRef.current;
    const key = `${page?.id}:${img?.currentSrc || img?.src || ''}:${angleNow}`;
    if (picture.current?.key !== key) picture.current = { key, img: pageImage(img, angleNow) };
    return picture.current;
  };
  const imgRef = useRef<HTMLImageElement>(null);
  const stageRef = useRef<HTMLDivElement>(null);
  const page = previewId === null ? undefined : doc.pages.find((p) => p.id === previewId);
  const index = previewId === null ? -1 : pageIds.indexOf(previewId);
  const open = page !== undefined && index >= 0;
  const source = page ? sources.get(page.source.fileId) : undefined;
  const sourceRef = page?.source;
  const look = page?.filter;
  const pageId = open ? page.id : null;
  // "Popraw tekst": the words of the page are looked for once the tool is on (read again for another page)
  // and for "Na tekście" (zakreśl, podkreśl, przekreśl real words)
  const textTool = editing && needsWords(tool);
  const lookingForWords = (editing && tool === 'fixText' && !fixManual) || textTool;
  const fixWords =
    lookingForWords && !textTool && page && found?.pageId === page.id && found.lines ? uncovered(found.lines, page.marks) : null;
  const textWords = textTool && page && found?.pageId === page.id ? found.lines : null;
  useEffect(() => {
    if (!lookingForWords || !page || found?.pageId === page.id) return;
    const pageId = page.id;
    setFound({ pageId, lines: null });
    pageWords(pageId).then(
      (lines) => setFound((f) => (f?.pageId === pageId ? { pageId, lines } : f)),
      () => setFound((f) => (f?.pageId === pageId ? { pageId, lines: [], failed: true } : f)),
    );
  }, [lookingForWords, page, found, pageWords]);

  const [full, setFull] = useState<{ id: string; url: string } | null>(null);

  // the magnifier goes with the gesture that brought it: never left over after another tool, page or
  // leaving Edytuj
  useEffect(() => loupeOff(), [tool, previewId, editing]);
  useEffect(() => () => loupeOff(), []);
  // another page or a closed preview leaves "Edytuj" (nothing half-made is kept)
  useEffect(() => {
    setEditing(false);
    setTool(null);
    setSelectedId(null);
    setWriting(null);
    setFolded(false);
    setZoom(NO_ZOOM);
    stopGlide();
    setStraight(null);
    setPickPages(null);
  }, [pageId]);
  // (after the reset above) from the start-screen tile: straight into "Edytuj" with "Popraw tekst"
  // ("Podpisz": into Edytuj with the signature to choose or draw; "Zamaż ręcznie": with Zakryj)
  useEffect(() => {
    if (!previewTool || !page) return;
    takePreviewTool();
    editStart.current = doc;
    setEditing(true);
    if (previewTool === 'fixText') {
      setGroup('text');
      setTool('fixText');
    } else if (previewTool === 'cover') {
      setGroup('hide');
      setTool('cover');
    } else if (previewTool === 'sign' && open) sign(); // 'edit': Edytuj with no tool chosen
    // sign() reads the saved signatures as it is called
  }, [previewTool, page, takePreviewTool]); // eslint-disable-line react-hooks/exhaustive-deps
  useBackLayer(straight !== null, () => endStraight()); // the phone's Back: Anuluj
  const angleNow = page ? effectiveRotation(page) + (straight ?? page.skewDeg) : 0;
  /** Width / height of the raw page (before any turn): what is on it turns with it exactly. */
  const rawAspect = () => {
    const img = imgRef.current;
    return img && img.naturalWidth && img.naturalHeight ? img.naturalWidth / img.naturalHeight : undefined;
  };
  // while the slider moves, what is on the page turns with it (shown; kept on Gotowe)
  const shownPage =
    page && straight !== null && straight !== page.skewDeg ? skewPage(page, page.skewDeg, straight, rawAspect() ?? Math.SQRT1_2) : page;
  // turned one quarter at a time, forward (animated); another page starts at its own angle
  const shownAngle = useContinuousAngle(angleNow, page?.id);
  // measured again when the picture changes (miniature → sharp) and when the tool strip takes room
  const thumbStatus = cache && pageId !== null ? cache.get(pageId)?.status : undefined;
  const rect = usePageBox(imgRef, stageRef, angleNow, `${pageId}:${full?.url ?? ''}:${thumbStatus}:${editing}`);
  const dialog = useRef<HTMLDivElement>(null);

  // Sharp render of the shown page. A result for a page the user already left is dropped, and the
  // canvas is released as soon as it became an image (iOS memory).
  useEffect(() => {
    if (pageId === null || !source || !sourceRef) return;
    let cancelled = false;
    let url: string | null = null;
    void (async () => {
      let canvas: HTMLCanvasElement | null = null;
      try {
        canvas = await render(source, sourceRef, previewMaxSide());
        if (cancelled) return;
        applyCanvasFilter(canvas, look);
        const blob = await canvasToBlob(canvas);
        if (cancelled) return;
        url = URL.createObjectURL(blob);
        setFull({ id: pageId, url });
      } catch {
        // keep showing the miniature
      } finally {
        if (canvas) releaseCanvas(canvas);
      }
    })();
    return () => {
      cancelled = true;
      if (url) {
        URL.revokeObjectURL(url);
        const revoked = url;
        setFull((cur) => (cur?.url === revoked ? null : cur));
      }
    };
  }, [pageId, source, sourceRef, look, render]);

  const prevId = index > 0 ? pageIds[index - 1] : null;
  const nextId = index >= 0 && index < pageIds.length - 1 ? pageIds[index + 1] : null;

  /** The page goes back into its thumbnail as the preview closes (where it is seen and motion is welcome). */
  const closing = useRef(false);
  const closeFrom = useCallback(
    (from: string) => {
      const stage = stageRef.current;
      const box = previewId !== null && canAnimate(stage) ? thumbOf(previewId) : null;
      if (!stage || !box || closing.current) return closePreview();
      closing.current = true;
      const t = thumbTransform(stage, box);
      stage.style.animation = 'none';
      const a = stage.animate(
        [
          { transform: from, opacity: 1 },
          { transform: t, opacity: 0.35 },
        ],
        {
          duration: 240,
          easing: 'cubic-bezier(0.4, 0, 0.6, 1)',
          fill: 'forwards',
        },
      );
      dialog.current?.animate([{ backgroundColor: getComputedStyle(dialog.current).backgroundColor }, { backgroundColor: 'transparent' }], {
        duration: 240,
        fill: 'forwards',
      });
      dialog.current
        ?.querySelectorAll('.preview-bar, .preview-actions, .edit-tools')
        .forEach((el) => (el as HTMLElement).animate([{ opacity: 1 }, { opacity: 0 }], { duration: 160, fill: 'forwards' }));
      const done = () => {
        closing.current = false;
        closePreview();
      };
      a.onfinish = done;
      a.oncancel = done;
    },
    [previewId, closePreview],
  );
  const closeToThumb = useCallback(() => closeFrom('none'), [closeFrom]);
  // the page grows out of its thumbnail as the preview opens
  const grownFor = useRef<string | null>(null);
  useLayoutEffect(() => {
    if (!open || previewId === null || grownFor.current === previewId) return;
    const first = grownFor.current === null;
    grownFor.current = previewId;
    const stage = stageRef.current;
    const box = first && canAnimate(stage) ? thumbOf(previewId) : null;
    if (!stage || !box) return;
    stage.style.animation = 'none'; // instead of the plain zoom-in
    stage.animate(
      [
        { transform: thumbTransform(stage, box), opacity: 0.4 },
        { transform: 'none', opacity: 1 },
      ],
      {
        duration: GROW_MS,
        easing: 'cubic-bezier(0.2, 0.9, 0.3, 1)',
      },
    );
  }, [open, previewId]);
  useEffect(() => {
    if (!open) grownFor.current = null;
  }, [open]);

  useBackLayer(open, closeToThumb); // the phone's Back closes the preview
  /** Leaving Edytuj (as Gotowe: what was done stays); set below, where it is defined. */
  const leaveEditRef = useRef<() => void>(() => {});
  // the phone's Back (and Esc) in Edytuj: first the tool, then Więcej, then Edytuj itself, then the preview
  useBackLayer(open && editing, () => leaveEditRef.current());

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      // typing (a text field, a sheet's input): the keys are the field's, never "next page" or "close"
      const t = e.target as HTMLElement | null;
      if (e.defaultPrevented || (t && (t.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName)))) return;
      if (e.key === 'Escape') {
        // a sheet over the preview closes itself; otherwise one step back, as the phone's Back
        if (document.querySelector('.sheet-backdrop')) return;
        if (!stepBack()) closeToThumb();
      } else if (e.key === 'ArrowLeft' && prevId) slideToRef.current(prevId, -1);
      else if (e.key === 'ArrowRight' && nextId) slideToRef.current(nextId, 1);
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [open, prevId, nextId, closeToThumb, openPreview]);

  const thumb = useSyncExternalStore(
    (cb) => (cache && pageId !== null ? cache.subscribe(pageId, cb) : noSubscribe()),
    () => (cache && pageId !== null ? cache.get(pageId) : undefined),
  );

  const wasOpen = useRef(false);
  const openedAt = useRef(0);
  const guarded = (fn: () => void) => () => {
    if (Date.now() - openedAt.current >= GHOST_CLICK_MS) fn();
  };
  useEffect(() => {
    if (open && !wasOpen.current) {
      openedAt.current = Date.now();
      dialog.current?.focus({ preventScroll: true });
    }
    wasOpen.current = open;
  }, [open]);

  const zoomAtRef = useRef<(k: number, at?: { x: number; y: number }) => void>(() => {});
  /** Ctrl + the wheel (or a laptop's two-finger pinch, which the browser sends as one): zoom around the pointer. */
  useEffect(() => {
    const el = stageRef.current;
    if (!el) return;
    const wheel = (e: WheelEvent) => {
      if (!e.ctrlKey || straightRef.current !== null) return;
      e.preventDefault();
      const b = stageRef.current?.getBoundingClientRect();
      zoomAtRef.current(Math.exp(-e.deltaY / 200), { x: e.clientX - (b?.left ?? 0), y: e.clientY - (b?.top ?? 0) });
    };
    el.addEventListener('wheel', wheel, { passive: false });
    return () => el.removeEventListener('wheel', wheel);
  }, [open]); // the page area is there only while the preview is open
  // moving between pages: a swipe, the arrows, a pull down to close
  const { drop, slideStyle, onSwipeStart, onSwipeMove, onSwipeEnd, onSwipeCancel, stopForPinch, slideTo, neighbour } = usePageSwipe({
    blocked: editing || zoom.z > 1 || straight !== null,
    zoomed: zoom.z !== 1,
    stageRef,
    imgRef,
    prevId,
    nextId,
    openPreview,
    closeFrom,
    doc,
    cache,
    stage: rect,
  });
  slideToRef.current = slideTo;

  if (!open) return null;

  /**
   * Width / height of the page as shown: the page box, not the image element (that fills the whole
   * stage and draws the page inside it, so on a wide laptop screen it is far wider than the page).
   */
  const pageAspectNow = () => (rect && rect.height ? rect.width / rect.height : 0.707);
  /**
   * Puts a signature in the lower right part of the page (35 % of its width), initials small in the
   * lower right corner. Returns what was placed.
   */
  const place = (sig: SavedSignature) => {
    const pageAspect = pageAspectNow();
    const initials = sig.kind === 'initials';
    const { w, h } = fitStamp(initials ? 0.12 : 0.35, pageAspect, sig.aspect, 0.5);
    const id = crypto.randomUUID();
    const stamp = initials
      ? { id, src: sig.src, x: 0.95 - w, y: Math.max(0, 0.96 - h), w, h }
      : { id, src: sig.src, x: 0.55, y: Math.max(0, 0.82 - h), w, h };
    addStamp(page.id, stamp);
    setSelectedId(id); // a new signature comes with its handles, ready to be moved
    return stamp;
  };
  /** A ready-made stamp goes into the upper right part of the page, a third of its width. */
  const placeStamp = (s: PickedStamp, allPages: boolean, what: 'qr' | 'stamp' = 'stamp') => {
    const pageAspect = pageAspectNow();
    const { w, h } = fitStamp(s.kind === 'certified' ? 0.36 : 0.3, pageAspect, s.aspect, 0.4);
    const id = crypto.randomUUID();
    const x = 0.94 - w;
    // under the stamps already there, not on top of them
    let y = 0.05;
    const hit = (yy: number) => (page.stamps ?? []).find((o) => o.x < x + w && o.x + o.w > x && o.y < yy + h && o.y + o.h > yy);
    for (let o = hit(y); o && y < 1 - h; o = hit(y)) y = o.y + o.h + 0.015;
    y = Math.min(y, Math.max(0, 1 - h - 0.02));
    const stamp = { id, src: s.src, x, y, w, h, what, ...(s.preset ? { preset: s.preset } : {}) };
    addStamp(page.id, stamp);
    setSelectedId(id); // ready to be moved
    if (allPages) void stampOnAllPages(page.id, stamp, pageAspect);
  };
  /** "Wrocław, dnia 10.12.2026" (no town known yet: "dnia 10.12.2026"). */
  const placeDateLine = (town = city) => strings.quickPlaceLine(town.trim(), todayText(currentLanguage()));
  /**
   * "Podpis z datą": the signature and the place and date together, in one step ("Cofnij" takes both).
   * On a form they go on its lines marked "data" and "podpis" (read from the page's words); otherwise
   * the signature low on the right, as "Podpisz" puts it, and the date beside it on the left.
   */
  const signWithDate = async (sig: SavedSignature) => {
    const pageId = page.id;
    const text = placeDateLine();
    const known = found?.pageId === pageId ? found.lines : null;
    const words =
      known ?? (await Promise.race([pageWords(pageId).catch(() => []), new Promise<FixLine[]>((r) => setTimeout(() => r([]), 3000))]));
    const spots = findSignSpots(words, lineAt);
    const aspect = pageAspectNow();
    const box = spots.sign ? signOnLine(spots.sign, aspect, sig.aspect) : signFallback(aspect, sig.aspect);
    const stamp = { id: crypto.randomUUID(), src: sig.src, ...box };
    let date = spots.date ? textOnLine(spots.date, text, style.size, pageW, pageH, measureText) : null;
    if (!date) {
      const b = newTextBox(text, style.size, { x: 0, y: 0 }, pageW, pageH, measureText);
      date = { ...b, x: Math.max(0.04, box.x - b.w - 0.04), y: Math.min(1 - b.h, Math.max(0, box.y + box.h - b.h)) };
    }
    addSignWithDate(pageId, stamp, { id: crypto.randomUUID(), kind: 'text', text, color: style.ink, size: style.size, ...date });
    setSelectedId(stamp.id);
  };
  /** "Podpisz": the saved signatures to choose from; none yet: draw the first one. */
  const sign = () => {
    const saved = loadSignatures().filter((s) => s.kind !== 'stamp'); // own stamps are under "Pieczątka"
    if (saved.length) setPicking(saved);
    else setSigning('signature');
  };

  const pageW = rect?.width || 1;
  const pageH = rect?.height || 1;
  const selected = page.marks?.find((m) => m.id === selectedId);

  const changeStyle = (next: Partial<EditStyle>) => {
    const s = { ...style, ...next };
    setStyle(s);
    saveEditStyle(s);
    // a selected text or tick takes the new colour / size at once
    if (!selected) return;
    if (next.ink && selected.kind !== 'cover' && selected.kind !== 'highlight') {
      updateMark(page.id, selected.id, { color: next.ink });
    }
    if (next.line && ['pen', 'rect', 'ellipse', 'arrow', 'line', 'callout'].includes(selected.kind)) {
      updateMark(page.id, selected.id, { lw: next.line });
    }
    if (next.filled !== undefined && (selected.kind === 'rect' || selected.kind === 'ellipse')) {
      updateMark(page.id, selected.id, { filled: next.filled || undefined });
    }
    if (next.highlight && selected.kind === 'highlight') {
      updateMark(page.id, selected.id, { color: next.highlight });
    }
    if (next.size && selected.kind === 'text') {
      const h = selected.text.split('\n').length * 1.25 * FONT_FRAC[next.size];
      updateMark(page.id, selected.id, { size: next.size, h, w: Math.min(1 - selected.x, selected.w * (h / selected.h)) });
    } else if (next.size && selected.kind === 'num') {
      const b = numBox(next.size, { x: selected.x + selected.w / 2, y: selected.y + selected.h / 2 }, pageW, pageH);
      updateMark(page.id, selected.id, b);
    } else if (next.size && (selected.kind === 'check' || selected.kind === 'cross')) {
      const w = TICK_FRAC[next.size];
      updateMark(page.id, selected.id, { w, h: (w * pageW) / pageH });
    }
  };

  /** The line to write on under the finger, if the page has one there. */
  const lineAt = (at: { x: number; y: number }): WriteLine | null => {
    const pic = pagePicture();
    if (pic.gray === undefined) pic.gray = pic.img ? grayOf(pic.img) : null;
    return pic.gray ? findLine(pic.gray, at) : null;
  };
  /** "Dotknij kratki": the empty box of a form under the finger, if the page has one there. */
  const kratkaAt = (at: { x: number; y: number }): Box | null => {
    const pic = pagePicture();
    if (pic.gray === undefined) pic.gray = pic.img ? grayOf(pic.img) : null;
    return pic.gray ? findCheckbox(pic.gray, at) : null;
  };
  /** A new text: on the line when there is one (with "Ustawiony na linii · Cofnij"), else where the finger was. */
  const addText = (text: string, at: { x: number; y: number }, line: WriteLine | null | undefined) => {
    const id = crypto.randomUUID();
    const plain = newTextBox(text, style.size, at, pageW, pageH, measureText);
    const box = line ? textOnLine(line, text, style.size, pageW, pageH, measureText) : plain;
    addMark(page.id, { id, kind: 'text', text, color: style.ink, size: style.size, ...box });
    if (line) {
      setSelectedId(id);
      setSnap({ id, plain });
    }
  };

  /** "Szybko wstaw": the chosen thing goes in the middle of the page, selected, ready to be moved. */
  const quickPick = (i: QuickItem) => {
    const id = crypto.randomUUID();
    if (i.kind === 'check' || i.kind === 'cross') {
      addMark(page.id, { id, kind: i.kind, color: style.ink, ...tickBox(style.size, { x: 0.5, y: 0.45 }, pageW, pageH) });
      return setSelectedId(id);
    }
    if (i.kind === 'stamp' && i.stamp) {
      const img = stampImage(i.stamp, 'blue');
      return placeStamp(
        { kind: i.stamp, src: img.src, aspect: img.aspect, preset: { kind: i.stamp, ink: 'blue', date: isoDay(new Date()) } },
        false,
      );
    }
    if (i.kind === 'signDate') {
      const sig = loadSignatures().find((s) => s.kind === 'signature');
      if (sig) return void signWithDate(sig);
      signDateNext.current = true; // no signature yet: drawn first
      return setSigning('signature');
    }
    const text = quickText(i);
    if (!text) return;
    addMark(page.id, {
      id,
      kind: 'text',
      text,
      color: style.ink,
      size: style.size,
      ...newTextBox(text, style.size, { x: 0.3, y: 0.45 }, pageW, pageH, measureText),
    });
    setSelectedId(id);
  };

  const placeMark = (tool: 'write' | 'tick' | 'cross' | 'date' | 'num', at: { x: number; y: number }) => {
    const id = crypto.randomUUID();
    if (tool === 'write') return setWriting({ at, line: lineAt(at) });
    if (tool === 'num') {
      addMark(page.id, { id, kind: 'num', color: style.ink, n: nextNumber(page.marks), ...numBox(style.size, at, pageW, pageH) });
      return;
    }
    if (tool === 'date') {
      addText(todayText(currentLanguage()), at, lineAt(at));
    } else {
      const kind = tool === 'tick' ? 'check' : 'cross';
      // in a kratka: fitted to it; elsewhere: the chosen size, centred on the finger
      const box = kratkaAt(at);
      addMark(page.id, {
        id,
        kind,
        color: style.ink,
        ...(box ? tickInBox(box, kind, pageW, pageH) : tickBox(style.size, at, pageW, pageH)),
      });
    }
  };

  /** "Popraw tekst": the colours around a word, black on white when the page cannot be read. */
  const colorsAt = (b: Box) => {
    const img = pagePicture().img;
    return img ? sampleColors(img, b) : { paper: '#ffffff', ink: '#111111' };
  };
  const openFix = (word: FixWord, line: FixLine) => setFixing({ word, line, colors: colorsAt(word) });
  /** Where the cover and the new text go: from the letters read, or (by hand) the box dragged. */
  const fixPlan = (manual: boolean | undefined) => (target: Box, text: string, font: FixFont) => {
    const measure = (l: string, px: number) => measureText(l, px, { font: font === 'sans' ? undefined : font });
    if (!manual) return replaceBoxes(target, text, pageW, pageH, measure);
    const em = target.h / 1.25 / Math.max(1, text.split('\n').length);
    const w = (Math.max(1, ...text.split('\n').map((l) => measure(l, em * pageH))) * 1.04) / pageW;
    return { cover: target, text: { x: target.x, y: target.y, w: Math.min(1 - target.x, w), h: target.h } };
  };
  const finishFix = (fix: { scope: 'word' | 'line'; text: string; font: FixFont }) => {
    if (!fixing) return;
    const target = fix.scope === 'word' ? fixing.word : fixing.line.box;
    const colors = fix.scope === 'word' ? fixing.colors : colorsAt(target);
    const boxes = fixPlan(fixing.manual)(target, fix.text, fix.font);
    const em = boxes.text.h / 1.25;
    const size = ([1, 2, 3] as const).reduce(
      (best, z) => (Math.abs(FONT_FRAC[z] - em) < Math.abs(FONT_FRAC[best] - em) ? z : best),
      2 as MarkSize,
    );
    const id = crypto.randomUUID();
    const coverId = crypto.randomUUID();
    addMarks(page.id, [
      { id: coverId, kind: 'cover', color: 'white', fill: colors.paper, ...boxes.cover },
      {
        id,
        kind: 'text',
        text: fix.text,
        covers: coverId,
        color: 'black',
        ink: colors.ink,
        size,
        ...(fix.font !== 'sans' && { font: fix.font }),
        ...boxes.text,
      },
    ]);
    setFixing(null);
    setSelectedId(id);
    setSnap({ id });
  };

  const finishWriting = (text: string) => {
    if (!writing) return;
    if ('fix' in writing) {
      // "Popraw napis": a white cover over the old words and the new text on it, as high as they were
      const b = writing.fix;
      const lines = text.split('\n');
      const font = b.h / (lines.length * 1.25);
      const widest = Math.max(1, ...lines.map((l) => measureText(l, font * pageH)));
      const size = ([1, 2, 3] as const).reduce(
        (best, s) => (Math.abs(FONT_FRAC[s] - font) < Math.abs(FONT_FRAC[best] - font) ? s : best),
        2 as MarkSize,
      );
      const coverId = crypto.randomUUID();
      addMarks(page.id, [
        { id: coverId, kind: 'cover', color: 'white', ...b },
        {
          id: crypto.randomUUID(),
          kind: 'text',
          text,
          covers: coverId,
          color: style.ink,
          size,
          x: b.x,
          y: b.y,
          w: Math.min(1 - b.x, (widest * 1.04) / pageW),
          h: b.h,
        },
      ]);
      setWriting(null);
      return;
    }
    if ('callout' in writing) {
      // "Dymek": its box fitted round the text, where the finger lifted; the tail to the point shown
      if (text.trim()) {
        const { tip, at } = writing.callout;
        const box = calloutBox(text, style.size, at, pageW, pageH, (l, px) => measureText(l, px));
        const id = crypto.randomUUID();
        addMark(page.id, { id, kind: 'callout', color: style.ink, text, tx: tip.x, ty: tip.y, ...box, lw: style.line });
        setSelectedId(id);
      }
      setWriting(null);
      return;
    }
    if ('at' in writing) {
      addText(text, writing.at, writing.line);
    } else {
      const m = page.marks?.find((x) => x.id === writing.id);
      if (m?.kind === 'callout') {
        // same font, box fitted to the new text from its top-left
        const font = calloutFont(m);
        const fresh = calloutBox(text, 2, { x: 0, y: 0 }, pageW, pageH, (l, px) => measureText(l, px));
        const k = font / calloutFont({ text, h: fresh.h });
        updateMark(page.id, m.id, { text, w: Math.min(1 - m.x, fresh.w * k), h: Math.min(1 - m.y, fresh.h * k) });
      }
      if (m?.kind === 'text') {
        // same font size, box fitted to the new text
        const size = m.size as MarkSize;
        const fresh = newTextBox(text, size, { x: m.x, y: m.y }, pageW, pageH, measureText);
        const k = m.h / (m.text.split('\n').length * 1.25 * FONT_FRAC[size]);
        updateMark(page.id, m.id, { text, w: Math.min(1 - m.x, fresh.w * k), h: Math.min(1 - m.y, fresh.h * k) });
      }
    }
    setWriting(null);
  };

  /** Pogrubienie / białe tło / pismo odręczne: the box takes the width of the text in its new look. */
  const textStyle = (m: Extract<Mark, { kind: 'text' }>, patch: { bold?: boolean; bg?: boolean; font?: 'hand' | undefined }) => {
    const next = { ...m, ...patch };
    const font = (m.h / (m.text.split('\n').length * 1.25)) * pageH;
    const widest = Math.max(1, ...m.text.split('\n').map((l) => measureText(l, font, next)));
    updateMark(page.id, m.id, { ...patch, w: Math.min(1 - m.x, (widest * 1.04) / pageW) });
  };

  /** "Obrazek": the chosen picture goes on the page like a stamp, to move, resize and turn. */
  const insertImage = async (file: File) => {
    try {
      const img = await loadInsertImage(file);
      placeStamp({ kind: 'own', src: img.src, aspect: img.aspect }, false);
    } catch {
      showError(strings.genericError);
    }
  };

  const duplicate = (m: Mark) => {
    const id = crypto.randomUUID();
    addMark(page.id, { ...moved(m, 0.03, 0.03), id } as Mark);
    setSelectedId(id);
  };

  /** Two fingers zoom and move the page in Edytuj; one finger keeps drawing and placing. */
  const stagePoint = (e: { clientX: number; clientY: number }) => {
    const b = stageRef.current?.getBoundingClientRect();
    return { x: e.clientX - (b?.left ?? 0), y: e.clientY - (b?.top ?? 0) };
  };
  const pinchState = () => {
    const [a, b] = [...fingers.current.values()];
    return { d: Math.hypot(b.x - a.x, b.y - a.y), mx: (a.x + b.x) / 2, my: (a.y + b.y) / 2 };
  };
  const onFingerDown = (e: ReactPointerEvent<HTMLDivElement>) => {
    lastPointer.current = e.pointerType;
    if (straight !== null || (e.target as Element | null)?.closest?.('.zoom-chip')) return;
    if (!editing) {
      // the preview: two fingers zoom, one finger (or the mouse) moves a zoomed page
      if (e.pointerType === 'mouse' && zoom.z <= 1) return;
      fingers.current.set(e.pointerId, { ...stagePoint(e), target: null });
      if (fingers.current.size === 2) {
        pan.current = null;
        stopForPinch(); // two fingers: a zoom, not a swipe
        const p = pinchState();
        pinch.current = { d0: p.d || 1, mx: p.mx, my: p.my, from: zoom };
        pinchDone.current = true;
      } else if (fingers.current.size === 1) {
        const at = stagePoint(e);
        pan.current = zoom.z > 1 ? { id: e.pointerId, x: at.x, y: at.y, from: zoom, moved: false } : null;
        tapStart.current = { ...at, id: e.pointerId };
      }
      return;
    }
    if (e.pointerType === 'mouse') return;
    fingers.current.set(e.pointerId, { ...stagePoint(e), target: e.target });
    // Edytuj with no tool chosen: one finger may be the first of a double tap (zoom)
    if (!tool && fingers.current.size === 1) tapStart.current = { ...stagePoint(e), id: e.pointerId };
    if (fingers.current.size === 2) {
      // the first finger had started drawing or placing: that is called off
      for (const [id, f] of fingers.current) {
        if (id !== e.pointerId && f.target) {
          const ev =
            typeof PointerEvent !== 'undefined'
              ? new PointerEvent('pointercancel', { pointerId: id, bubbles: true })
              : Object.assign(new Event('pointercancel', { bubbles: true }), { pointerId: id });
          callingOff.current = true;
          try {
            f.target.dispatchEvent(ev);
          } finally {
            callingOff.current = false;
          }
        }
      }
      const p = pinchState();
      pinch.current = { d0: p.d || 1, mx: p.mx, my: p.my, from: zoom };
      pinchDone.current = true;
    }
    if (pinchDone.current) e.stopPropagation();
  };
  const onFingerMove = (e: ReactPointerEvent<HTMLDivElement>) => {
    const f = fingers.current.get(e.pointerId);
    if (!f) return;
    Object.assign(f, stagePoint(e));
    const pn = pan.current;
    if (pn && pn.id === e.pointerId && fingers.current.size === 1) {
      const at = stagePoint(e);
      if (Math.hypot(at.x - pn.x, at.y - pn.y) > 6) pn.moved = true;
      if (pn.moved) setZoom(clampZoom({ ...pn.from, x: pn.from.x + at.x - pn.x, y: pn.from.y + at.y - pn.y }));
    }
    const st = pinch.current;
    if (st && fingers.current.size === 2) {
      const p = pinchState();
      const z = Math.min(MAX_ZOOM, Math.max(1, (st.from.z * p.d) / st.d0));
      // the point of the page under the fingers stays under them
      const px = (st.mx - st.from.x) / st.from.z;
      const py = (st.my - st.from.y) / st.from.z;
      const w = rect?.stageW ?? 0;
      const h = rect?.stageH ?? 0;
      const x = Math.min(0, Math.max(w * (1 - z), p.mx - px * z));
      const y = Math.min(0, Math.max(h * (1 - z), p.my - py * z));
      setZoom(z < 1.03 ? NO_ZOOM : { z, x, y });
    }
    if (pinchDone.current) e.stopPropagation();
  };
  /** The zoomed page never leaves an empty edge in the stage. */
  const clampZoom = (zz: Zoom): Zoom => {
    const w = rect?.stageW ?? 0;
    const h = rect?.stageH ?? 0;
    return { z: zz.z, x: Math.min(0, Math.max(w * (1 - zz.z), zz.x)), y: Math.min(0, Math.max(h * (1 - zz.z), zz.y)) };
  };
  /** "+" / "−" (around the middle of what is seen) or a double tap (around the finger): a step of the zoom. */
  const zoomAt = (k: number, at?: { x: number; y: number }) => {
    const cx = at?.x ?? (rect?.stageW ?? 0) / 2;
    const cy = at?.y ?? (rect?.stageH ?? 0) / 2;
    const z = Math.min(MAX_ZOOM, Math.max(1, Math.round(zoom.z * k * 1000) / 1000));
    if (z < 1.03) return setZoom(NO_ZOOM);
    const px = (cx - zoom.x) / zoom.z;
    const py = (cy - zoom.y) / zoom.z;
    setZoom(clampZoom({ z, x: cx - px * z, y: cy - py * z }));
  };
  /** A double click (a computer): the same as a double tap. A touch double tap is handled above. */
  const onDoubleClick = (e: ReactMouseEvent<HTMLDivElement>) => {
    if (lastPointer.current !== 'mouse' || straight !== null || (editing && tool)) return;
    if ((e.target as Element | null)?.closest?.('.zoom-chip')) return;
    if (zoom.z > 1) setZoom(NO_ZOOM);
    else zoomAt(DOUBLE_TAP_ZOOM, stagePoint(e));
  };
  zoomAtRef.current = zoomAt;
  const onFingerUp = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (callingOff.current || !fingers.current.delete(e.pointerId)) return;
    if (!editing || !tool) {
      // a double tap on the page (the preview, or Edytuj with no tool): zoom in there, or back to the whole page
      const t = tapStart.current;
      const at = stagePoint(e);
      const still = t && t.id === e.pointerId && !pinchDone.current && Math.hypot(at.x - t.x, at.y - t.y) < 12;
      tapStart.current = null;
      if (pan.current?.id === e.pointerId) pan.current = null;
      if (still) {
        const last = lastTap.current;
        const now = Date.now();
        if (last && now - last.t < DOUBLE_TAP_MS && Math.hypot(at.x - last.x, at.y - last.y) < 30) {
          lastTap.current = null;
          if (zoom.z > 1) setZoom(NO_ZOOM);
          else zoomAt(DOUBLE_TAP_ZOOM, at);
        } else lastTap.current = { ...at, t: now };
      }
    }
    if (fingers.current.size < 2) pinch.current = null;
    const wasPinch = pinchDone.current;
    if (fingers.current.size === 0) pinchDone.current = false;
    if (wasPinch) e.stopPropagation();
  };

  /** "Auto" in Prostuj: the tilt of the lines of text, read from the page as it is turned (not straightened). */
  const autoStraight = () => {
    const img = pageImage(imgRef.current, effectiveRotation(page));
    const est = img ? estimateSkew(toGray(img.data as Uint8ClampedArray, img.width, img.height), { maxDeg: MAX_SKEW }) : null;
    if (!est || est.score < MIN_SKEW_SCORE) {
      // a page made in the app (its text is placed on a blank sheet): straight means 0°
      if (page.marks?.some((m) => m.kind === 'text')) {
        if ((straight ?? 0) !== 0) return glideTo(0);
        return setAutoNote(strings.straightenAlready);
      }
      return setAutoNote(strings.straightenNoAuto);
    }
    glideTo(Math.round(est.angleDeg * 10) / 10);
  };
  /** The angle (and with it the page and the scale) glides to `to` instead of jumping there. */
  const glideTo = (to: number) => {
    stopGlide();
    const from = straight ?? 0;
    const still = motionReduced();
    if (still || from === to) return setStraight(to);
    glideGoal.current = to;
    const t0 = performance.now();
    const step = () => {
      if (glideGoal.current !== to) return; // stopped (Gotowe, Anuluj) or another glide took over
      // the time read here, not the frame's own stamp (it may count from another start)
      const k = Math.min(1, Math.max(0, (performance.now() - t0) / AUTO_GLIDE_MS));
      const ease = 1 - Math.pow(1 - k, 3);
      setStraight(k < 1 ? from + (to - from) * ease : to);
      if (k < 1) glide.current = requestAnimationFrame(step);
      else glideGoal.current = null;
    };
    glide.current = requestAnimationFrame(step);
  };

  const duplicateStamp = (s: Stamp) => {
    const id = crypto.randomUUID();
    addStamp(page.id, { ...s, id, x: Math.min(1 - s.w, s.x + 0.03), y: Math.min(1 - s.h, s.y + 0.03) });
    setSelectedId(id);
  };

  const leaveEdit = () => {
    const changed = editStart.current !== null && editStart.current !== doc;
    setZoom(NO_ZOOM);
    setEditing(false);
    setTool(null);
    setSelectedId(null);
    if (changed) settle();
  };
  leaveEditRef.current = leaveEdit;
  /**
   * Gotowe after a change: the page gives a short soft press, as if what was added were printed on
   * it; it is part of the page now, no longer something lying on top.
   */
  const settle = () => {
    requestAnimationFrame(() => {
      const clip = stageRef.current?.querySelector('.preview-clip');
      if (!canAnimate(clip)) return;
      buzz(8);
      clip.animate(
        [
          { transform: 'scale(1)', filter: 'brightness(1)' },
          { transform: 'scale(0.982)', filter: 'brightness(0.97)', offset: 0.35 },
          { transform: 'scale(1.004)', filter: 'brightness(1.01)', offset: 0.7 },
          { transform: 'scale(1)', filter: 'brightness(1)' },
        ],
        { duration: 460, easing: 'cubic-bezier(0.3, 0.7, 0.4, 1)' },
      );
    });
  };
  const startEdit = () => {
    editStart.current = doc;
    setEditing(true);
  };
  /** The preview: a tap on a signature, a text or a drawing opens "Edytuj" with it chosen. */
  const openEditOn = (id: string) =>
    guarded(() => {
      startEdit();
      setSelectedId(id);
    })();
  /** ✕ while editing: leave, taking back what was changed (asked first when there is something). */
  const discardEdit = () => {
    const before = editStart.current;
    if (before && doc !== before) {
      if (!window.confirm(strings.editDiscardConfirm)) return;
      restoreDoc(before);
    }
    leaveEdit();
  };

  const angle = shownAngle;
  const sideways = Math.round(angle / 90) % 2 !== 0;
  const src = full?.id === page.id ? full.url : thumb?.status === 'ready' ? thumb.url : null;
  const number = doc.pages.indexOf(page) + 1;

  return (
    <div
      ref={dialog}
      className={`${editing ? 'preview editing' : 'preview'}${drop.dy || drop.back ? ' dropping' : ''}`}
      style={drop.dy || drop.back ? ({ '--drop': Math.min(1, drop.dy / 400) } as CSSProperties) : undefined}
      role="dialog"
      aria-modal="true"
      aria-label={strings.preview(number)}
      tabIndex={-1}
    >
      <div className="preview-bar">
        {editing ? (
          <div className="preview-bar-side">
            <button
              type="button"
              className="btn btn-icon preview-btn"
              aria-label={strings.editDiscard}
              title={strings.editDiscard}
              onClick={discardEdit}
            >
              <IconClose />
            </button>
            <button type="button" className="btn btn-icon preview-btn" aria-label={strings.undo} disabled={!canUndo} onClick={undo}>
              <IconUndo />
            </button>
            <button type="button" className="btn btn-icon preview-btn" aria-label={strings.redo} disabled={!canRedo} onClick={redo}>
              <IconRedo />
            </button>
          </div>
        ) : (
          <div className="preview-bar-side">
            <button type="button" className="btn btn-icon preview-btn" aria-label={strings.close} onClick={guarded(closeToThumb)}>
              <IconClose />
            </button>
          </div>
        )}
        <span className="preview-title" aria-hidden="true">
          {strings.page(number)}
          {pageIds.length > 1 && (
            <small className="preview-count">
              {index + 1} / {pageIds.length}
            </small>
          )}
        </span>
        <div className="preview-bar-side end">
          {editing && (
            <button type="button" className="btn preview-done" onClick={leaveEdit}>
              {strings.editDone}
            </button>
          )}
        </div>
      </div>
      <div
        className="preview-stage"
        ref={stageRef}
        onPointerDown={onSwipeStart}
        onPointerMove={onSwipeMove}
        onPointerUp={onSwipeEnd}
        onPointerCancel={onSwipeCancel}
        onPointerDownCapture={onFingerDown}
        onDoubleClick={onDoubleClick}
        onPointerMoveCapture={onFingerMove}
        onPointerUpCapture={onFingerUp}
        onPointerCancelCapture={onFingerUp}
      >
        <div className="preview-slide" style={slideStyle}>
          {/* the pages on either side, waiting to slide in with the finger */}
          {neighbour(prevId, -1)}
          {neighbour(nextId, 1)}
          <div
            className="preview-zoom"
            // --z: the zoom, so the dots and frames over the page keep their size on the screen
            style={
              zoom.z !== 1
                ? ({ transform: `translate(${zoom.x}px, ${zoom.y}px) scale(${zoom.z})`, '--z': zoom.z } as CSSProperties)
                : undefined
            }
          >
            {/* the crop cuts the page and what is on it, not the bubble over a selected item */}
            <div
              className="preview-clip"
              style={
                (shownPage ?? page).crop && rect && tool !== 'crop'
                  ? { clipPath: cropClip((shownPage ?? page).crop!, rect, rect.stageW, rect.stageH) }
                  : undefined
              }
            >
              {src && (
                <img
                  ref={imgRef}
                  className={`preview-img${sideways ? ' sideways' : ''}${straight !== null ? ' straightening' : ''}`}
                  src={src}
                  alt=""
                  draggable={false}
                  style={{ transform: `translate(-50%, -50%) rotate(${angle}deg)` }}
                />
              )}
              {rect && (
                <MarkLayer
                  page={shownPage ?? page}
                  rect={rect}
                  extra={previewFooter(doc, page)}
                  editing={editing && tool !== 'crop'}
                  tool={tool === 'fixText' && !fixManual ? null : tool}
                  coverColor={coverColor}
                  ink={style.ink}
                  highlight={style.highlight}
                  line={style.line}
                  zoom={zoom.z}
                  bubbleHost={bubbleHost}
                  selectedId={selectedId}
                  onSelect={setSelectedId}
                  onPlace={placeMark}
                  onFixText={(box) => {
                    const word = { text: '', ...box };
                    setFixing({ word, line: { text: '', words: [word], box }, colors: colorsAt(box), manual: true });
                  }}
                  onEmptyTap={(at) => {
                    // a signature "Pod spód" lies under the drawings' layer: a touch on it selects it
                    const under = [...(page.stamps ?? [])]
                      .reverse()
                      .find((o) => o.under && at.x >= o.x && at.x <= o.x + o.w && at.y >= o.y && at.y <= o.y + o.h);
                    if (under) setSelectedId(under.id);
                  }}
                  onEditText={(m: Extract<Mark, { kind: 'text' | 'callout' }>) => setWriting({ id: m.id, text: m.text })}
                  onCallout={(tip, at) => setWriting({ callout: { tip, at } })}
                  filled={style.filled}
                  onOpen={openEditOn}
                  words={textWords}
                  bubble={(m) =>
                    snap?.id === m.id ? (
                      <SnapNote
                        label={snap.plain ? strings.onLine : strings.fixDone}
                        onUndo={() => {
                          if (snap.plain) updateMark(page.id, m.id, snap.plain);
                          else undo();
                          setSnap(null);
                        }}
                      />
                    ) : (
                      <MarkBubble
                        mark={m}
                        onInk={(ink) => changeStyle({ ink })}
                        row={style.row}
                        hlRow={style.hlRow}
                        onPaletteHighlight={(highlight) =>
                          changeStyle({
                            highlight,
                            hlRow: swapInRow(style.hlRow, m.kind === 'highlight' ? m.color : style.highlight, highlight),
                          })
                        }
                        onPaletteInk={(ink) =>
                          changeStyle({
                            ink,
                            row: swapInRow(style.row, 'color' in m && typeof m.color === 'string' ? (m.color as InkColor) : style.ink, ink),
                          })
                        }
                        onLine={(line) => changeStyle({ line })}
                        onHighlight={(highlight) => changeStyle({ highlight })}
                        onCover={(c) => {
                          setCoverColor(c);
                          updateMark(page.id, m.id, { color: c });
                        }}
                        onSize={(size) => changeStyle({ size })}
                        onNum={(n) => updateMark(page.id, m.id, { n })}
                        onFilled={(filled) => changeStyle({ filled })}
                        onEditText={() => (m.kind === 'text' || m.kind === 'callout') && setWriting({ id: m.id, text: m.text })}
                        onDuplicate={() => duplicate(m)}
                        onAllPages={doc.pages.length > 1 ? () => markOnAllPages(page.id, m) : undefined}
                        onSomePages={doc.pages.length > 2 ? () => setPickPages({ mark: m }) : undefined}
                        onTextStyle={m.kind === 'text' ? (patch) => textStyle(m, patch) : undefined}
                        onRemove={() => {
                          removeMark(page.id, m.id);
                          setSelectedId(null);
                        }}
                        onLayer={(to) => layerItem(page.id, m.id, to)}
                        onLock={(locked) => lockItem(page.id, m.id, locked)}
                      />
                    )
                  }
                />
              )}
              <StampLayer
                page={shownPage ?? page}
                rect={rect}
                zoom={zoom.z}
                bubbleHost={bubbleHost}
                selectedId={editing ? selectedId : undefined}
                onSelect={editing ? setSelectedId : undefined}
                passive={editing && tool !== null && tool !== 'crop'}
                seeThrough={seeThrough}
                onOpen={openEditOn}
                bubble={(s) => (
                  <StampBubble
                    key={s.id}
                    stamp={s}
                    onOpacity={(v, done) => {
                      if (!done) setSeeThrough({ id: s.id, opacity: v });
                      else {
                        setSeeThrough(null);
                        if (v !== (s.opacity ?? 1)) moveStamp(page.id, s.id, { opacity: v >= 1 ? undefined : v });
                      }
                    }}
                    onLayer={(to) => layerItem(page.id, s.id, to)}
                    onLock={(locked) => lockItem(page.id, s.id, locked)}
                    onChangeDate={isDated(s.preset) ? () => setRedating(s.id) : undefined}
                    onCaseNo={s.preset?.kind === 'received' ? () => setCasing(s.id) : undefined}
                    onDuplicate={() => duplicateStamp(s)}
                    onAllPages={doc.pages.length > 1 ? () => void stampOnAllPages(page.id, s, pageAspectNow()) : undefined}
                    onSomePages={doc.pages.length > 2 ? () => setPickPages({ stamp: s }) : undefined}
                    onRemove={() => {
                      removeStamp(page.id, s.id);
                      setSelectedId(null);
                    }}
                  />
                )}
              />
              {fixWords && rect && (
                <div className="word-layer" style={{ left: rect.left, top: rect.top, width: rect.width, height: rect.height }}>
                  {fixWords.flatMap((l) =>
                    l.words.map((w, i) => (
                      <button
                        key={`${w.x}:${w.y}:${i}`}
                        type="button"
                        className="word-box"
                        aria-label={w.text}
                        style={{ left: `${w.x * 100}%`, top: `${w.y * 100}%`, width: `${w.w * 100}%`, height: `${w.h * 100}%` }}
                        onClick={() => openFix(w, l)}
                      />
                    )),
                  )}
                </div>
              )}
            </div>
            <div className="preview-bubbles" ref={setBubbleHost} />
            {editing && tool === 'crop' && rect && (
              <CropFrame rect={rect} zoom={zoom.z} crop={page.crop} onCommit={(b) => setCrop([page.id], b)} />
            )}
          </div>
        </div>
        {editing && <EditLoupe stage={stageRef.current} img={imgRef.current} zoom={zoom} />}
        {straight !== null && <div className="straighten-grid" aria-hidden="true" />}
        {straight === null && <ZoomChip z={zoom.z} onFit={() => setZoom(NO_ZOOM)} />}
      </div>
      {editing && (
        <EditTools
          quick={<QuickInsert onPick={quickPick} />}
          tool={tool}
          onTool={(t) => {
            setTool(t);
            setSelectedId(null);
          }}
          group={group}
          onGroup={(g) => {
            if (g !== group) setTool(null);
            setGroup(g);
          }}
          folded={folded}
          onFold={setFolded}
          coverColor={coverColor}
          onCoverColor={setCoverColor}
          ink={style.ink}
          onInk={(ink: InkColor) => changeStyle({ ink })}
          row={style.row}
          onPaletteInk={(ink: InkColor) => changeStyle({ ink, row: swapInRow(style.row, style.ink, ink) })}
          hlRow={style.hlRow}
          onPaletteHighlight={(highlight: HighlightColor) =>
            changeStyle({ highlight, hlRow: swapInRow(style.hlRow, style.highlight, highlight) })
          }
          line={style.line}
          onLine={(line: number) => changeStyle({ line })}
          filled={style.filled}
          onFilled={(filled: boolean) => changeStyle({ filled })}
          nextNum={nextNumber(page.marks)}
          size={style.size}
          onSize={(size: MarkSize) => changeStyle({ size })}
          highlight={style.highlight}
          onHighlight={(highlight: HighlightColor) => changeStyle({ highlight })}
          onSign={sign}
          onStamp={openStamps}
          onQr={() => setQr(true)}
          onImage={() => imageInput.current?.click()}
          onHidePersonal={() => hidePersonal(page.id, coverColor)}
          textStatus={
            textTool
              ? textWords === null
                ? 'busy'
                : // "Skreśl" and "Kółko" work on a page with no words too (where the finger is)
                  textWords.length || WORD_TOOLS.includes(tool as WordTool)
                  ? 'ready'
                  : 'none'
              : undefined
          }
          fix={{
            manual: fixManual,
            onManual: setFixManual,
            status: fixManual
              ? 'manual'
              : !found || found.pageId !== page.id || found.lines === null
                ? 'busy'
                : found.failed || !fixWords?.length
                  ? 'none'
                  : 'ready',
          }}
          onCropAll={() =>
            setCrop(
              doc.pages.map((p) => p.id),
              page.crop,
            )
          }
          onCropNone={() => setCrop([page.id], undefined)}
        />
      )}
      {fixing && (
        <FixTextSheet
          key={`${fixing.word.x}:${fixing.word.y}`}
          word={fixing.word}
          line={fixing.line}
          colors={fixing.colors}
          aspect={pageH / pageW}
          crop={(b) => {
            const img = pagePicture().img;
            return img ? cropUrl(img, b) : null;
          }}
          plan={fixPlan(fixing.manual)}
          onDone={finishFix}
          onClose={() => setFixing(null)}
        />
      )}
      {writing && <MarkTextSheet initial={'text' in writing ? writing.text : ''} onDone={finishWriting} onClose={() => setWriting(null)} />}
      {editing && !tool && !writing && !folded && <SignTip />}
      {fixWords && fixWords.length > 0 && !fixing && <FixTextTip />}
      <input
        ref={imageInput}
        className="visually-hidden insert-image"
        type="file"
        accept="image/*"
        tabIndex={-1}
        aria-hidden="true"
        onChange={(e) => {
          const file = e.target.files?.[0];
          e.target.value = '';
          if (file) void insertImage(file);
        }}
      />
      {pickPages && (
        <PagesPickSheet
          pageIds={doc.pages.map((p) => p.id)}
          current={page.id}
          onClose={() => setPickPages(null)}
          onPick={(ids) => {
            if ('mark' in pickPages) markOnPages(pickPages.mark, ids);
            else stampOnPages(pickPages.stamp, ids);
            setPickPages(null);
          }}
        />
      )}
      {reading && <TextSheet pageId={page.id} onClose={() => setReading(false)} />}
      {picking && (
        <SignaturePicker
          items={picking}
          onPick={(sig) => {
            setPicking(null);
            if (withDate && sig.kind === 'signature') void signWithDate(sig);
            else place(sig);
          }}
          withDate={withDate}
          dateLine={placeDateLine()}
          city={city}
          onWithDate={(on) => {
            setWithDate(on);
            saveSignWithDate(on);
          }}
          onCity={(c) => {
            setCity(c);
            setMyData({ city: c.trim() });
          }}
          onAllPages={
            doc.pages.length > 1
              ? (sig) => {
                  setPicking(null);
                  void stampOnAllPages(page.id, place(sig), pageAspectNow()); // "Parafuj wszystkie strony"
                }
              : undefined
          }
          onNew={(kind) => {
            setPicking(null);
            setSigning(kind);
          }}
          onRemove={(id) => {
            removeSignature(id);
            setPicking(loadSignatures().filter((s) => s.kind !== 'stamp'));
          }}
          onClose={() => setPicking(null)}
        />
      )}
      {stamping && (
        <StampPicker
          pages={doc.pages.length}
          own={stamping}
          onPick={(s, all) => {
            setStamping(null);
            placeStamp(s, all);
          }}
          onAddOwn={() => {
            setStamping(null);
            setSigning('stamp');
          }}
          onRemoveOwn={(id) => {
            removeSignature(id);
            setStamping(ownStamps());
          }}
          onClose={() => setStamping(null)}
        />
      )}
      {qr && (
        <QrSheet
          onClose={() => setQr(false)}
          onInsert={(img) => {
            setQr(false);
            placeStamp({ kind: 'own', src: img.src, aspect: img.aspect }, false, 'qr');
          }}
        />
      )}
      {redating &&
        (() => {
          const st = page.stamps?.find((x) => x.id === redating);
          if (!st?.preset) return null;
          const preset = st.preset;
          return (
            <StampDateSheet
              initial={preset.date}
              onClose={() => setRedating(null)}
              onApply={(date) => {
                setRedating(null);
                const day = fromIsoDay(date);
                if (!day || date === preset.date) return;
                try {
                  const img = stampImage(preset.kind, preset.ink, day, preset.caseNo);
                  moveStamp(page.id, st.id, { src: img.src, preset: { ...preset, date } }); // same place and size
                } catch {
                  /* no canvas: the stamp stays as it was */
                }
              }}
            />
          );
        })()}
      {casing &&
        (() => {
          const st = page.stamps?.find((x) => x.id === casing);
          if (!st?.preset) return null;
          const preset = st.preset;
          return (
            <StampCaseSheet
              initial={preset.caseNo ?? ''}
              onClose={() => setCasing(null)}
              onApply={(value) => {
                setCasing(null);
                const caseNo = value || undefined;
                if (caseNo === preset.caseNo) return;
                try {
                  const img = stampImage(preset.kind, preset.ink, fromIsoDay(preset.date) ?? new Date(), caseNo);
                  const next = { ...preset, caseNo };
                  if (!caseNo) delete next.caseNo;
                  // same place and height; as wide as the number needs (a long one is not squeezed)
                  // (at the page's edge it moves in rather than being squeezed)
                  const w = Math.min(1, (img.aspect * st.h) / pageAspectNow());
                  moveStamp(page.id, st.id, { src: img.src, w, x: Math.min(st.x, 1 - w), preset: next });
                } catch {
                  /* no canvas: the stamp stays as it was */
                }
              }}
            />
          );
        })()}
      {signing && (
        <SignatureSheet
          kind={signing}
          onClose={() => {
            signDateNext.current = false;
            setSigning(null);
          }}
          onSaved={(sig) => {
            setSigning(null);
            const withPlace = signDateNext.current && sig.kind === 'signature';
            signDateNext.current = false;
            if (sig.kind === 'stamp') placeStamp({ kind: 'own', src: sig.src, aspect: sig.aspect }, false);
            else if (withPlace) void signWithDate(sig);
            else place(sig);
          }}
        />
      )}
      {!editing && straight !== null && (
        <div className="straighten-bar">
          <p className="straighten-hint" role="status">
            {autoNote ?? strings.straightenHint}
          </p>
          <StraightenTip />
          <StraightenRuler
            value={straight}
            min={-MAX_SKEW}
            max={MAX_SKEW}
            onChange={(v) => {
              stopGlide(); // the finger takes over from a glide
              setStraight(v);
            }}
            onAuto={autoStraight}
            onZero={() => glideTo(0)}
          />
          <div className="straighten-actions">
            <button type="button" className="btn" onClick={endStraight}>
              {strings.cancel}
            </button>
            <button
              type="button"
              className="btn btn-primary"
              onClick={() => {
                // a glide still under way: what it was going to (the scale already shows it)
                const goal = stopGlide();
                setSkew(page.id, goal ?? straight, rawAspect());
                endStraight();
              }}
            >
              {strings.editDone}
            </button>
          </div>
        </div>
      )}
      {!editing && straight === null && (
        <>
          <PreviewTip />
          <div className="preview-actions">
            <button
              type="button"
              className="preview-action"
              onClick={guarded(() => rotate([page.id], 90, () => (rect && rect.height > 0 ? rect.width / rect.height : undefined)))}
            >
              <span className="preview-action-icon" aria-hidden="true">
                ↻
              </span>
              {strings.rotate}
            </button>
            <button type="button" className="preview-action" onClick={guarded(() => setStraight(page.skewDeg))}>
              <span className="preview-action-icon" aria-hidden="true">
                ⟋
              </span>
              {strings.straighten}
            </button>
            <button type="button" className="preview-action" onClick={guarded(() => setReading(true))}>
              <span className="preview-action-icon" aria-hidden="true">
                Aa
              </span>
              {strings.copyText}
            </button>
            <button type="button" className="preview-action primary" onClick={guarded(startEdit)}>
              <span className="preview-action-icon" aria-hidden="true">
                ✎
              </span>
              {strings.edit}
            </button>
          </div>
          <button
            type="button"
            className="btn btn-icon preview-nav preview-prev"
            aria-label={strings.previousPage}
            disabled={!prevId}
            onClick={guarded(() => slideTo(prevId, -1))}
          >
            <IconChevronLeft />
          </button>
          <button
            type="button"
            className="btn btn-icon preview-nav preview-next"
            aria-label={strings.nextPage}
            disabled={!nextId}
            onClick={guarded(() => slideTo(nextId, 1))}
          >
            <IconChevronRight />
          </button>
        </>
      )}
    </div>
  );
}
