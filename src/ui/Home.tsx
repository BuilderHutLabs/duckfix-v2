import { useEffect, useRef, useState, type CSSProperties, type ReactNode } from 'react';
import { Ticker } from './Ticker';
import { IdCopySheet } from './IdCopySheet';
import { NewDocSheet } from './NewDocSheet';
import { DuckLogo } from './DuckLogo';
import { SPLASH_TOTAL_MS, isStandaloneLaunch } from './Splash';
import { useAppStore } from './store';
import { strings } from './strings';
import { noteTap } from './motion';
import { Settings } from './Toolbar';
import { OpeningSkeleton } from './OpeningSkeleton';
import { useSecretTaps } from './Diagnostics';
import { isSinglePhoto, openCamera } from './camera';
import { DocsSheet } from './DocsSheet';
import { IconCamera } from './icons';
import { ToolGrid } from './ToolGrid';
import { useBackdropClose } from './backdrop';
import { useBackLayer } from './backStack';
import type { Tool } from './store';

/** The number of documents when the start screen was last left (-1: not yet this visit). */
let lastDocsCount = -1;

export const FILE_ACCEPT = 'application/pdf,image/*';

/** "Narzędzia PDF" on the start screen, "Popraw skan" first (it is what DuckFix does). */
export const HOME_TOOLS: readonly Tool[] = [
  'fix',
  'sign',
  'fixtext',
  'redact',
  'compress',
  'merge',
  'split',
  'number',
  'text',
  'create',
  'idcopy',
  'encrypt',
  'delete',
  'reorder',
  'convert',
  'unlock',
];

let introPlayed = false;
/** The tool tiles start coming in this long after the panel starts sliding up (ms). */
const TILES_AFTER_PANEL_MS = 220;

/** The panel comes up when the "Kwa kwa!" bubble is out (the quack starts the bubble at ~0.4 s). */
const PANEL_AFTER_QUACK_MS = 1300;

const IconFolder = () => (
  <svg
    width="22"
    height="22"
    viewBox="0 0 24 24"
    fill="none"
    stroke="currentColor"
    strokeWidth="2"
    strokeLinecap="round"
    strokeLinejoin="round"
    aria-hidden="true"
  >
    <path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z" />
  </svg>
);
/** Documents: a page with a second one behind it. */
const IconDocs = () => (
  <svg
    width="18"
    height="18"
    viewBox="0 0 24 24"
    fill="none"
    stroke="currentColor"
    strokeWidth="2"
    strokeLinecap="round"
    strokeLinejoin="round"
    aria-hidden="true"
  >
    <path d="M8 3h7l4 4v11a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2z" />
    <path d="M15 3v4h4M9.5 12h5M9.5 15.5h5" />
    <path d="M3.5 7.5V19a3 3 0 0 0 3 3h8.5" />
  </svg>
);

const IconShield = () => (
  <svg
    width="20"
    height="20"
    viewBox="0 0 24 24"
    fill="none"
    stroke="currentColor"
    strokeWidth="2"
    strokeLinecap="round"
    strokeLinejoin="round"
    aria-hidden="true"
  >
    <path d="M12 3l7 3v5c0 4.5-3 8.3-7 10-4-1.7-7-5.5-7-10V6z" />
    <path d="M9 12l2 2 4-4" />
  </svg>
);

/** One big row of the home panel: icon, name, a short hint under it, an arrow. */
function HomeAction({
  id,
  icon,
  label,
  hint,
  primary = false,
  disabled = false,
  onClick,
}: {
  id: string;
  icon: ReactNode;
  label: string;
  hint: string;
  primary?: boolean;
  disabled?: boolean;
  onClick(): void;
}) {
  return (
    <button
      type="button"
      className={primary ? 'home-action primary' : 'home-action'}
      aria-label={label}
      aria-describedby={`home-${id}-hint`}
      disabled={disabled}
      onClick={onClick}
    >
      <span className="home-action-icon">{icon}</span>
      <span className="home-action-text">
        <span className="home-action-label">{label}</span>
        <span className="home-action-hint" id={`home-${id}-hint`}>
          {hint}
        </span>
      </span>
      <span className="home-action-arrow" aria-hidden="true">
        ›
      </span>
    </button>
  );
}

/** How far the panel can be pulled (px) and how much it gives (harder and harder). */
const PULL_MAX = 120;
/** How far the panel follows a finger `dy` px down: ever harder, and never above its place. */
const pullOf = (dy: number) => PULL_MAX * (1 - Math.exp(-Math.max(0, dy) / 220));

/**
 * The panel can be pulled down with a finger, ever harder, and springs back when let go (just for
 * the feel of it). A pull that starts on a button does not press it.
 */
function useSpringPull(ref: React.RefObject<HTMLElement | null>) {
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    let start: { y: number; x: number } | null = null;
    let pulling = false;
    const set = (v: number | null) => {
      if (v === null) el.style.removeProperty('--pull');
      else el.style.setProperty('--pull', `${v.toFixed(1)}px`);
    };
    const onStart = (e: TouchEvent) => {
      const t = e.touches[0];
      start = t ? { y: t.clientY, x: t.clientX } : null;
      pulling = false;
    };
    const onMove = (e: TouchEvent) => {
      const t = e.touches[0];
      if (!start || !t) return;
      const dy = t.clientY - start.y;
      const dx = t.clientX - start.x;
      if (!pulling) {
        if (dy <= 8 || Math.abs(dx) > dy) {
          if (dy < -8 || Math.abs(dx) > 8) start = null; // up or sideways: not a pull
          return;
        }
        pulling = true;
        el.classList.add('pulling');
      }
      e.preventDefault();
      set(pullOf(dy));
    };
    const onEnd = () => {
      start = null;
      if (!pulling) return;
      pulling = false;
      el.classList.remove('pulling');
      set(null); // back up with a little bounce (CSS)
      // the click that follows the finger must not press a button
      const swallow = (ev: Event) => {
        ev.stopPropagation();
        ev.preventDefault();
      };
      el.addEventListener('click', swallow, { capture: true, once: true });
      window.setTimeout(() => el.removeEventListener('click', swallow, { capture: true }), 400);
    };
    el.addEventListener('touchstart', onStart, { passive: true });
    el.addEventListener('touchmove', onMove, { passive: false });
    el.addEventListener('touchend', onEnd);
    el.addEventListener('touchcancel', onEnd);
    return () => {
      el.removeEventListener('touchstart', onStart);
      el.removeEventListener('touchmove', onMove);
      el.removeEventListener('touchend', onEnd);
      el.removeEventListener('touchcancel', onEnd);
    };
  }, [ref]);
}

/** "Wszystkie": every PDF tool in a sheet from the bottom. */
function ToolsSheet({ onPick, onClose }: { onPick(tool: Tool): void; onClose(): void }) {
  const backdrop = useBackdropClose(onClose);
  useBackLayer(true, onClose); // the phone's Back closes it
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [onClose]);
  return (
    <div className="sheet-backdrop" {...backdrop}>
      <div className="sheet tools-sheet" role="dialog" aria-modal="true" aria-label={strings.toolsTitle}>
        <div className="sheet-grabber" aria-hidden="true" />
        <h2 className="sheet-title">{strings.toolsTitle}</h2>
        <ToolGrid tools={HOME_TOOLS} onPick={onPick} />
      </div>
    </div>
  );
}

export function Home() {
  const { open, setScanPhoto, busy, openDiagnostics, library, docsOpen, openDocs, passwordAsk } = useAppStore();
  /** The tool tile tapped: it goes with the files chosen next, and only with them. */
  const pendingTool = useRef<Tool | null>(null);
  const [allTools, setAllTools] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  const onTitleTap = useSecretTaps(openDiagnostics);
  // the duck quacks once per app start, not every time the user comes back to the home screen
  // (marked after mount, so a double render in development does not use it up)
  const [intro] = useState(() => !introPlayed);
  useEffect(() => {
    introPlayed = true;
  }, []);

  // the panel slides up from the bottom once the duck has said "Kwa kwa!" (first start), else at once
  const panelDelay = intro ? (isStandaloneLaunch() ? SPLASH_TOTAL_MS : 0) + PANEL_AFTER_QUACK_MS : 80;
  const pickFiles = () => {
    pendingTool.current = null;
    input.current?.click();
  };
  /** A tool tile: the files chosen next open with the tool. */
  const [newDoc, setNewDoc] = useState(false);
  const [idCopy, setIdCopy] = useState(false);
  const pickForTool = (tool: Tool) => {
    // "Nowy dokument" starts from nothing: no file to choose
    if (tool === 'create') return setNewDoc(true);
    if (tool === 'idcopy') return setIdCopy(true);
    pendingTool.current = tool;
    input.current?.click();
  };
  // the chooser closed without a file: the tool is forgotten
  useEffect(() => {
    const el = input.current;
    if (!el) return;
    const onCancel = () => (pendingTool.current = null);
    el.addEventListener('cancel', onCancel);
    return () => el.removeEventListener('cancel', onCancel);
  }, []);
  const panel = useRef<HTMLElement>(null);
  useSpringPull(panel);
  // the place of the last tap: the document that opens next grows out of it
  useEffect(() => {
    const note = (e: PointerEvent) => noteTap(e.clientX, e.clientY);
    document.addEventListener('pointerdown', note, true);
    return () => document.removeEventListener('pointerdown', note, true);
  }, []);
  // a document more than when the start screen was left: the count jumps (also when the list comes a moment later)
  const [docsBump, setDocsBump] = useState(false);
  const docsNow = useRef(library.length);
  docsNow.current = library.length;
  useEffect(() => {
    if (lastDocsCount >= 0 && library.length > lastDocsCount) setDocsBump(true);
  }, [library.length]);
  useEffect(
    () => () => {
      lastDocsCount = docsNow.current; // remembered as the start screen is left
    },
    [],
  );

  return (
    <main className="home">
      {busy === 'opening' && !passwordAsk && <OpeningSkeleton />}
      {/* slowly drifting colour blobs (the chosen colour set) behind the content */}
      <div className="home-glow" aria-hidden="true">
        <span className="glow glow-1" />
        <span className="glow glow-2" />
        <span className="glow glow-3" />
        <span className="glow glow-4" />
      </div>
      <div className="home-top">
        {/* always there, also with no documents yet: the list then says how to get the first one */}
        <button
          type="button"
          className="home-docs"
          aria-label={library.length ? strings.docsShort(library.length) : strings.docsButton}
          onClick={openDocs}
        >
          <IconDocs />
          {strings.docsButton}
          {library.length > 0 && (
            <span className={docsBump ? 'home-docs-count bump' : 'home-docs-count'} aria-hidden="true">
              <Ticker text={String(library.length)} />
            </span>
          )}
        </button>
        <Settings />
      </div>
      <div className="home-hero">
        {/* 5 taps on the title open the diagnostics screen */}
        <DuckLogo autoplay={intro} delayMs={isStandaloneLaunch() ? SPLASH_TOTAL_MS : 0} />
        <h1 className="home-title" onClick={onTitleTap}>
          {strings.appName}
        </h1>
        <p className="home-subtitle">{strings.homeTagline}</p>
      </div>
      <section
        ref={panel}
        className="home-panel"
        // the tool tiles come in one by one once the panel is up
        style={{ animationDelay: `${panelDelay}ms`, '--start': `${panelDelay + TILES_AFTER_PANEL_MS}ms` } as CSSProperties}
      >
        <span className="home-panel-grip" aria-hidden="true" />
        <HomeAction
          id="scan"
          primary
          icon={<IconCamera size={22} />}
          label={strings.homeScan}
          hint={strings.homeScanHint}
          disabled={busy === 'opening'}
          onClick={() => openCamera()}
        />
        <HomeAction
          id="open"
          icon={<IconFolder />}
          label={busy === 'opening' ? strings.opening : strings.homeOpen}
          hint={strings.mergeHint}
          disabled={busy === 'opening'}
          onClick={pickFiles}
        />
        <div className="home-tools-head">
          <h2 className="home-tools-title">{strings.toolsTitle}</h2>
          <button type="button" className="home-tools-all" onClick={() => setAllTools(true)}>
            {strings.toolsAll} <span aria-hidden="true">›</span>
          </button>
        </div>
        <ToolGrid tools={HOME_TOOLS} onPick={pickForTool} disabled={busy === 'opening'} row />
        <div className="home-privacy">
          <span className="home-privacy-icon">
            <IconShield />
          </span>
          <span className="home-privacy-text">
            <strong>{strings.privacyTitle}</strong>
            <span>{strings.privacyNote}</span>
          </span>
        </div>
      </section>
      {docsOpen && <DocsSheet />}
      {newDoc && <NewDocSheet onClose={() => setNewDoc(false)} />}
      {idCopy && <IdCopySheet onClose={() => setIdCopy(false)} />}
      {allTools && (
        <ToolsSheet
          onClose={() => setAllTools(false)}
          onPick={(t) => {
            setAllTools(false);
            pickForTool(t);
          }}
        />
      )}
      <input
        ref={input}
        className="visually-hidden"
        type="file"
        multiple
        accept={FILE_ACCEPT}
        tabIndex={-1}
        aria-hidden="true"
        onChange={(e) => {
          const files = Array.from(e.target.files ?? []);
          e.target.value = ''; // allow picking the same file again
          const tool = pendingTool.current;
          pendingTool.current = null;
          if (files.length === 0) return;
          if (isSinglePhoto(files))
            setScanPhoto(files[0], null, tool); // one photo goes through the crop screen, as a scan (the tool after it)
          else void open(files, tool ?? undefined);
        }}
      />
    </main>
  );
}
