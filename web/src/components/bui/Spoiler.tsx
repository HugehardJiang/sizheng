import {
  type KeyboardEvent,
  type MouseEvent,
  type ReactNode,
  useCallback,
  useEffect,
  useRef,
  useState,
} from 'react';
import { prefersReducedMotion } from '../../lib/motion';
import { cn } from '../../lib/utils';

export interface SpoilerProps {
  children: ReactNode;
  /** Controlled state. Omit for uncontrolled internal state. */
  revealed?: boolean;
  defaultRevealed?: boolean;
  onRevealedChange?: (revealed: boolean) => void;
  /** Accessible label while hidden. */
  label?: string;
  /** Whether clicking an already-revealed spoiler hides it again. Defaults to true. */
  toggleable?: boolean;
  /** Tooltip shown when revealed and toggleable. */
  hideTitle?: string;
  className?: string;
  'data-tour'?: string;
}

const DENSITY = 1 / 6;
const MAX_SPECKS = 2400;
const DRIFT = 7;
const WAVE_MS = 520;
const FADE_MS = 360;
const THROW = 70;
const BUCKET_COUNT = 6;
const BUCKET_ALPHAS = [0.15, 0.3, 0.45, 0.6, 0.75, 0.9] as const;

// Shared pre-allocated bucket buffers (single-threaded JS executes one draw() at a time)
const sharedBuckets: Uint16Array[] = Array.from(
  { length: BUCKET_COUNT },
  () => new Uint16Array(MAX_SPECKS),
);
const sharedBucketCounts = new Uint16Array(BUCKET_COUNT);

// Shared module-level rAF ticker for all active visible spoilers
type TickFn = (now: number) => void;
const activeTickers = new Set<TickFn>();
let tickerRafId = 0;
let visibilityBound = false;

function onVisibilityChange() {
  if (typeof document === 'undefined') return;
  if (document.hidden) {
    if (tickerRafId) {
      cancelAnimationFrame(tickerRafId);
      tickerRafId = 0;
    }
  } else if (activeTickers.size > 0 && !tickerRafId) {
    tickerRafId = requestAnimationFrame(runSharedTicker);
  }
}

function runSharedTicker(now: number) {
  tickerRafId = 0;
  if (typeof document !== 'undefined' && document.hidden) return;
  // Snapshot allows tickers to unregister themselves cleanly during draw
  const list = Array.from(activeTickers);
  for (let i = 0; i < list.length; i++) {
    list[i](now);
  }
  if (activeTickers.size > 0) {
    tickerRafId = requestAnimationFrame(runSharedTicker);
  }
}

function registerTicker(fn: TickFn) {
  if (!visibilityBound && typeof document !== 'undefined') {
    visibilityBound = true;
    document.addEventListener('visibilitychange', onVisibilityChange);
  }
  activeTickers.add(fn);
  if (!tickerRafId && (typeof document === 'undefined' || !document.hidden)) {
    tickerRafId = requestAnimationFrame(runSharedTicker);
  }
}

function unregisterTicker(fn: TickFn) {
  activeTickers.delete(fn);
  if (activeTickers.size === 0 && tickerRafId) {
    cancelAnimationFrame(tickerRafId);
    tickerRafId = 0;
  }
}

// Shared theme generation counter so spoilers avoid redundant getComputedStyle calls
let themeGeneration = 1;
let themeObserverBound = false;

function ensureThemeObserver() {
  if (
    themeObserverBound ||
    typeof MutationObserver === 'undefined' ||
    typeof document === 'undefined'
  ) {
    return;
  }
  themeObserverBound = true;
  const observer = new MutationObserver(() => {
    themeGeneration += 1;
  });
  observer.observe(document.documentElement, { attributes: true, attributeFilter: ['class'] });
}

interface SoASpecks {
  count: number;
  x: Float32Array;
  y: Float32Array;
  vx: Float32Array;
  vy: Float32Array;
  phase: Float32Array;
  rate: Float32Array;
  size: Float32Array;
  boxIdx: Uint16Array;
  hit: Float32Array;
}

interface Box {
  left: number;
  top: number;
  right: number;
  bottom: number;
}

function farthestCorner(at: { x: number; y: number }, w: number, h: number) {
  return Math.max(
    Math.hypot(at.x, at.y),
    Math.hypot(w - at.x, at.y),
    Math.hypot(at.x, h - at.y),
    Math.hypot(w - at.x, h - at.y),
  );
}

function unionRects(rects: DOMRect[]): Box {
  let left = Infinity;
  let top = Infinity;
  let right = -Infinity;
  let bottom = -Infinity;
  for (let i = 0; i < rects.length; i++) {
    const r = rects[i];
    if (r.left < left) left = r.left;
    if (r.top < top) top = r.top;
    if (r.right > right) right = r.right;
    if (r.bottom > bottom) bottom = r.bottom;
  }
  return { left, top, right, bottom };
}

function fitCanvas(canvas: HTMLCanvasElement, ctx: CanvasRenderingContext2D, text: HTMLElement) {
  const lines = Array.from(text.getClientRects());
  if (lines.length === 0) return null;

  const bounds = unionRects(lines);
  canvas.style.left = '0px';
  canvas.style.top = '0px';
  const origin = canvas.getBoundingClientRect();
  const offsetLeft = bounds.left - origin.left;
  const offsetTop = bounds.top - origin.top;

  const width = bounds.right - bounds.left;
  const height = bounds.bottom - bounds.top;
  const dpr = Math.min(window.devicePixelRatio || 1, 2);

  canvas.style.left = `${offsetLeft}px`;
  canvas.style.top = `${offsetTop}px`;
  canvas.width = Math.round(width * dpr);
  canvas.height = Math.round(height * dpr);
  canvas.style.width = `${width}px`;
  canvas.style.height = `${height}px`;
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

  const boxes: Box[] = lines.map((r) => ({
    left: r.left - bounds.left,
    top: r.top - bounds.top,
    right: r.right - bounds.left,
    bottom: r.bottom - bounds.top,
  }));
  return { width, height, boxes };
}

const easeOut = (t: number) => 1 - (1 - t) ** 3;

function makeSpecks(boxes: Box[]): SoASpecks {
  let area = 0;
  for (let i = 0; i < boxes.length; i++) {
    const b = boxes[i];
    area += (b.right - b.left) * (b.bottom - b.top);
  }
  const scale = Math.min(1, MAX_SPECKS / Math.max(1, area * DENSITY));

  let total = 0;
  const counts = new Uint16Array(boxes.length);
  for (let i = 0; i < boxes.length; i++) {
    const b = boxes[i];
    const c = Math.min(
      MAX_SPECKS - total,
      Math.round((b.right - b.left) * (b.bottom - b.top) * DENSITY * scale),
    );
    counts[i] = c;
    total += c;
  }

  const x = new Float32Array(total);
  const y = new Float32Array(total);
  const vx = new Float32Array(total);
  const vy = new Float32Array(total);
  const phase = new Float32Array(total);
  const rate = new Float32Array(total);
  const size = new Float32Array(total);
  const boxIdx = new Uint16Array(total);
  const hit = new Float32Array(total);

  let idx = 0;
  for (let bIndex = 0; bIndex < boxes.length; bIndex++) {
    const box = boxes[bIndex];
    const width = box.right - box.left;
    const height = box.bottom - box.top;
    const count = counts[bIndex];
    for (let i = 0; i < count; i++) {
      const angle = Math.random() * Math.PI * 2;
      const speed = DRIFT * (0.3 + Math.random() * 0.7);
      x[idx] = box.left + Math.random() * width;
      y[idx] = box.top + Math.random() * height;
      vx[idx] = Math.cos(angle) * speed;
      vy[idx] = Math.sin(angle) * speed;
      phase[idx] = Math.random();
      rate[idx] = 0.35 + Math.random() * 0.9;
      size[idx] = Math.random() < 0.18 ? 1.5 : 1;
      boxIdx[idx] = bIndex;
      hit[idx] = 0;
      idx++;
    }
  }

  return { count: total, x, y, vx, vy, phase, rate, size, boxIdx, hit };
}

function paintSpecks(
  ctx: CanvasRenderingContext2D,
  s: SoASpecks,
  now: number,
  dt: number,
  wave: { x: number; y: number } | null,
  radius: number,
  boxes: Box[],
  reduced: boolean,
): number {
  const { count, x, y, vx, vy, phase, rate, size, boxIdx, hit } = s;
  sharedBucketCounts.fill(0);
  const r2 = radius >= 0 ? radius * radius : -1;
  const wx = wave ? wave.x : 0;
  const wy = wave ? wave.y : 0;
  let alive = 0;

  for (let i = 0; i < count; i++) {
    let hitTime = hit[i];
    if (wave && hitTime === 0) {
      const dx = x[i] - wx;
      const dy = y[i] - wy;
      if (dx * dx + dy * dy <= r2) {
        hitTime = now;
        hit[i] = now;
        const length = Math.hypot(dx, dy) || 1;
        const push = THROW * (0.5 + Math.random());
        vx[i] += (dx / length) * push;
        vy[i] += (dy / length) * push;
      }
    }

    const fade = hitTime ? 1 - (now - hitTime) / FADE_MS : 1;
    if (fade <= 0) continue;
    alive++;

    let px = x[i];
    let py = y[i];
    let pPhase = phase[i];
    if (!reduced || hitTime !== 0) {
      px += vx[i] * dt;
      py += vy[i] * dt;
      pPhase = (pPhase + rate[i] * dt) % 1;
      phase[i] = pPhase;
    }

    if (hitTime === 0) {
      const box = boxes[boxIdx[i]];
      if (box) {
        if (px < box.left || px > box.right) {
          vx[i] = -vx[i];
          px = px < box.left ? box.left : box.right;
        }
        if (py < box.top || py > box.bottom) {
          vy[i] = -vy[i];
          py = py < box.top ? box.top : box.bottom;
        }
      }
    }
    x[i] = px;
    y[i] = py;

    const twinkle = 0.35 + 0.65 * Math.abs(Math.sin(pPhase * Math.PI));
    const alpha = twinkle * fade * 0.9;
    if (alpha > 0) {
      const bucket = Math.min(BUCKET_COUNT - 1, (alpha * (BUCKET_COUNT / 0.9)) | 0);
      const pos = sharedBucketCounts[bucket];
      sharedBuckets[bucket][pos] = i;
      sharedBucketCounts[bucket] = pos + 1;
    }
  }

  for (let b = 0; b < BUCKET_COUNT; b++) {
    const n = sharedBucketCounts[b];
    if (n === 0) continue;
    ctx.globalAlpha = BUCKET_ALPHAS[b];
    const indices = sharedBuckets[b];
    for (let k = 0; k < n; k++) {
      const i = indices[k];
      const sz = size[i];
      ctx.fillRect(x[i], y[i], sz, sz);
    }
  }
  ctx.globalAlpha = 1;
  return alive;
}

/**
 * Inline cloze / spoiler text hidden under drifting monochrome specks.
 * Clicking or pressing Enter/Space blows the specks radially away from the point of activation.
 */
export function Spoiler({
  children,
  revealed: revealedProp,
  defaultRevealed = false,
  onRevealedChange,
  label = '隐藏内容，点击或按回车显示',
  toggleable = true,
  hideTitle = '点击重新遮挡默背',
  className,
  'data-tour': dataTour,
}: SpoilerProps) {
  const [ownRevealed, setOwnRevealed] = useState(defaultRevealed);
  const revealed = revealedProp ?? ownRevealed;
  const [clearing, setClearing] = useState(false);
  const [hideNonce, setHideNonce] = useState(0);
  const rootRef = useRef<HTMLSpanElement>(null);
  const textRef = useRef<HTMLSpanElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const waveRef = useRef<{ x: number; y: number; start: number } | null>(null);

  const reveal = useCallback(
    (clientX?: number, clientY?: number) => {
      if (revealed) return;
      const reduced = prefersReducedMotion();
      const canvas = canvasRef.current;
      const rect = canvas?.getBoundingClientRect();
      const first = textRef.current?.getClientRects()[0];
      if (rect && !reduced) {
        const x = clientX ?? (first ? first.left + 4 : rect.left);
        const y = clientY ?? (first ? first.top + first.height / 2 : rect.top);
        waveRef.current = {
          x: x - rect.left,
          y: y - rect.top,
          start: performance.now(),
        };
        setClearing(true);
      }
      setOwnRevealed(true);
      onRevealedChange?.(true);
    },
    [revealed, onRevealedChange],
  );

  const hide = useCallback(() => {
    if (!revealed || !toggleable) return;
    waveRef.current = null;
    setClearing(false);
    setHideNonce((n) => n + 1);
    setOwnRevealed(false);
    onRevealedChange?.(false);
  }, [revealed, toggleable, onRevealedChange]);

  useEffect(() => {
    if (!revealed) {
      waveRef.current = null;
      setClearing(false);
    }
  }, [revealed]);

  const showSpecks = !revealed || clearing;

  useEffect(() => {
    if (!showSpecks) return;
    const root = rootRef.current;
    const text = textRef.current;
    const canvas = canvasRef.current;
    const ctx = canvas?.getContext('2d');
    if (!(root && text && canvas && ctx)) return;

    ensureThemeObserver();

    const reduced = prefersReducedMotion();
    let boxes: Box[] = [];
    let specks: SoASpecks = makeSpecks([]);
    let width = 0;
    let height = 0;
    let cachedColor = 'currentColor';
    let cachedGen = 0;
    let last = 0;
    let visible = true;

    const refreshColor = () => {
      if (cachedGen !== themeGeneration) {
        cachedGen = themeGeneration;
        cachedColor = getComputedStyle(root).color;
      }
    };

    const draw = (now: number) => {
      const dt = last ? Math.min(0.05, (now - last) / 1000) : 0;
      last = now;
      refreshColor();
      ctx.clearRect(0, 0, width, height);
      ctx.fillStyle = cachedColor;

      const wave = waveRef.current;
      const radius = wave
        ? farthestCorner(wave, width, height) * easeOut(Math.min(1, (now - wave.start) / WAVE_MS))
        : -1;
      const alive = paintSpecks(ctx, specks, now, dt, wave, radius, boxes, reduced);

      if (wave && alive === 0) {
        waveRef.current = null;
        unregisterTicker(draw);
        setClearing(false);
        return;
      }
      if (reduced && !wave) {
        unregisterTicker(draw);
      }
    };

    const layout = () => {
      const fitted = fitCanvas(canvas, ctx, text);
      if (!fitted) return;
      ({ width, height, boxes } = fitted);
      specks = makeSpecks(boxes);
      cachedGen = 0;
      refreshColor();
    };

    const startOrDraw = () => {
      last = 0;
      if (reduced && !waveRef.current) {
        draw(performance.now());
      } else if (visible) {
        registerTicker(draw);
      }
    };

    layout();
    startOrDraw();

    const resize = new ResizeObserver(() => {
      if (!waveRef.current) {
        layout();
        startOrDraw();
      }
    });
    const block = root.parentElement ?? root;
    resize.observe(block);

    const seen = new IntersectionObserver(([entry]) => {
      visible = entry?.isIntersecting ?? true;
      if (visible) {
        if (!waveRef.current) {
          const lines = Array.from(text.getClientRects());
          if (lines.length > 0) {
            const bounds = unionRects(lines);
            const curW = bounds.right - bounds.left;
            const curH = bounds.bottom - bounds.top;
            if (
              lines.length !== boxes.length ||
              Math.abs(curW - width) > 0.5 ||
              Math.abs(curH - height) > 0.5
            ) {
              layout();
            }
          }
        }
        startOrDraw();
      } else {
        unregisterTicker(draw);
      }
    });
    seen.observe(root);

    return () => {
      unregisterTicker(draw);
      resize.disconnect();
      seen.disconnect();
    };
  }, [showSpecks, hideNonce]);

  const onClick = (event: MouseEvent<HTMLSpanElement>) => {
    if (revealed) {
      if (!toggleable) return;
      // Preserve text drag-selection without accidentally hiding the keyword
      if (typeof window !== 'undefined' && window.getSelection()?.toString()) {
        return;
      }
      hide();
      return;
    }
    if (event.detail === 0) {
      reveal();
    } else {
      reveal(event.clientX, event.clientY);
    }
  };

  const onKeyDown = (event: KeyboardEvent<HTMLSpanElement>) => {
    if (event.key === 'Enter' || event.key === ' ') {
      event.preventDefault();
      if (revealed) {
        hide();
      } else {
        reveal();
      }
    }
  };

  const text = (
    <span
      aria-hidden={revealed ? undefined : true}
      className={cn(
        'transition-[opacity,filter] duration-[420ms] ease-[cubic-bezier(0.23,1,0.32,1)] motion-reduce:transition-opacity',
        revealed ? 'opacity-100 blur-0' : 'select-none opacity-0 blur-[6px]',
      )}
      ref={textRef}
    >
      {children}
    </span>
  );

  const specksLayer = showSpecks && (
    <canvas aria-hidden="true" className="pointer-events-none absolute" ref={canvasRef} />
  );

  const shape =
    'relative rounded-[4px] px-1 py-0.5 [-webkit-box-decoration-break:clone] [box-decoration-break:clone]';

  if (revealed) {
    return (
      <span
        data-tour={dataTour}
        aria-expanded={toggleable ? true : undefined}
        title={toggleable ? hideTitle : undefined}
        onClick={toggleable ? onClick : undefined}
        onKeyDown={toggleable ? onKeyDown : undefined}
        role={toggleable ? 'button' : undefined}
        tabIndex={toggleable ? 0 : -1}
        className={cn(
          shape,
          'bui-kw-highlight outline-none',
          toggleable &&
            'cursor-pointer transition-opacity duration-150 hover:opacity-80 focus-visible:ring-2 focus-visible:ring-zinc-400 focus-visible:ring-offset-1',
          className,
        )}
        ref={rootRef}
      >
        {text}
        {specksLayer}
      </span>
    );
  }

  return (
    <span
      data-tour={dataTour}
      aria-label={label}
      aria-expanded={false}
      className={cn(
        shape,
        'cursor-pointer bg-zinc-900/[0.06] text-zinc-900 outline-none transition-colors duration-150 hover:bg-zinc-900/10 focus-visible:ring-2 focus-visible:ring-zinc-400 focus-visible:ring-offset-1 dark:bg-white/[0.09] dark:text-zinc-100 dark:hover:bg-white/[0.14]',
        className,
      )}
      onClick={onClick}
      onKeyDown={onKeyDown}
      ref={rootRef}
      role="button"
      tabIndex={0}
    >
      {text}
      {specksLayer}
    </span>
  );
}
