import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { changedLines, scrollTopFor, stripes, viewport, type ChangedLines, type Mark } from "@/lib/minimap";

const ADD = "rgb(34 197 94)"; // green-500
const DEL = "rgb(239 68 68)"; // red-500

/**
 * An overview strip beside the diff: every added and removed line at its place in
 * the whole file, and a box for the part on screen. Click to jump there, drag the
 * box (or anywhere) to scroll. Rows are measured from the rendered diff, so wrap,
 * opened context and split / unified layout all line up.
 */
export function Minimap({
  scroller,
  patch,
  split,
}: {
  readonly scroller: React.RefObject<HTMLDivElement | null>;
  readonly patch: string;
  /** Split view: removed lines in the left half, added in the right. */
  readonly split: boolean;
}) {
  const lines = useMemo(() => changedLines(patch), [patch]);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const [marks, setMarks] = useState<ReadonlyArray<Mark>>([]);
  const [geom, setGeom] = useState({ scrollTop: 0, clientHeight: 0, scrollHeight: 0, mapHeight: 0 });

  // Re-measure the changed rows whenever the diff's DOM or size changes.
  useEffect(() => {
    const root = scroller.current;
    if (!root) return;
    let frame = 0;
    const measure = () => {
      frame = 0;
      setMarks(measureMarks(root, lines));
      setGeom((g) => ({ ...g, scrollTop: root.scrollTop, clientHeight: root.clientHeight, scrollHeight: root.scrollHeight }));
    };
    const schedule = () => {
      if (!frame) frame = requestAnimationFrame(measure);
    };
    const onScroll = () => setGeom((g) => ({ ...g, scrollTop: root.scrollTop }));
    schedule();
    const mutations = new MutationObserver(schedule);
    mutations.observe(root, { childList: true, subtree: true });
    const resize = new ResizeObserver(schedule);
    resize.observe(root);
    if (root.firstElementChild) resize.observe(root.firstElementChild);
    root.addEventListener("scroll", onScroll, { passive: true });
    return () => {
      cancelAnimationFrame(frame);
      mutations.disconnect();
      resize.disconnect();
      root.removeEventListener("scroll", onScroll);
    };
  }, [scroller, lines]);

  // The strip's own height.
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const resize = new ResizeObserver(() => setGeom((g) => ({ ...g, mapHeight: canvas.clientHeight })));
    resize.observe(canvas);
    return () => resize.disconnect();
  }, []);

  const drawn = useMemo(() => stripes(marks, geom.scrollHeight, geom.mapHeight), [marks, geom.scrollHeight, geom.mapHeight]);

  useLayoutEffect(() => {
    const canvas = canvasRef.current;
    const ctx = canvas?.getContext("2d");
    if (!canvas || !ctx) return;
    const dpr = window.devicePixelRatio || 1;
    const w = canvas.clientWidth;
    const h = canvas.clientHeight;
    canvas.width = Math.round(w * dpr);
    canvas.height = Math.round(h * dpr);
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, w, h);
    const pad = 2;
    for (const s of drawn) {
      ctx.fillStyle = s.kind === "add" ? ADD : DEL;
      const half = (w - pad * 2) / 2;
      const x = split && s.kind === "add" ? pad + half : pad;
      ctx.fillRect(x, s.y, split ? half : w - pad * 2, s.h);
    }
  }, [drawn, split]);

  const box = viewport(geom.scrollTop, geom.clientHeight, geom.scrollHeight, geom.mapHeight);
  const overflows = geom.scrollHeight > geom.clientHeight + 1;

  // Pointer offset inside the box while dragging, so grabbing the box doesn't jump.
  const grab = useRef<number | null>(null);
  const scrollTo = (e: React.PointerEvent, offset: number) => {
    const root = scroller.current;
    if (!root) return;
    const y = e.clientY - e.currentTarget.getBoundingClientRect().top;
    root.scrollTop = scrollTopFor(y - offset, geom.mapHeight, root.scrollHeight, root.clientHeight);
  };

  return (
    <div
      className="relative w-3.5 shrink-0 cursor-pointer touch-none border-l select-none"
      hidden={!overflows}
      aria-hidden
      onPointerDown={(e) => {
        if (e.button !== 0) return;
        const y = e.clientY - e.currentTarget.getBoundingClientRect().top;
        const inside = y >= box.y && y <= box.y + box.h;
        grab.current = inside ? y - box.y : box.h / 2;
        e.currentTarget.setPointerCapture(e.pointerId);
        if (!inside) scrollTo(e, grab.current);
      }}
      onPointerMove={(e) => {
        if (grab.current !== null) scrollTo(e, grab.current);
      }}
      onPointerUp={() => (grab.current = null)}
      onPointerCancel={() => (grab.current = null)}
    >
      <canvas ref={canvasRef} className="absolute inset-0 size-full" />
      <div
        className="bg-foreground/10 border-foreground/25 pointer-events-none absolute inset-x-0 border-y"
        style={{ top: box.y, height: Math.max(box.h, 4) }}
      />
    </div>
  );
}

/**
 * Find the rendered rows of changed lines. Split view puts line numbers in
 * `.diff-line-old-num` / `.diff-line-new-num` cells as `data-line-num`; unified view
 * tags them `data-line-old-num` / `data-line-new-num` (context rows carry both, but a
 * context line's numbers are never in the changed sets).
 */
function measureMarks(root: HTMLElement, lines: ChangedLines): Array<Mark> {
  const origin = root.getBoundingClientRect().top - root.scrollTop;
  // Per kind: split view with wrap draws both sides of a replaced line in one row.
  const seen = { add: new Set<Element>(), del: new Set<Element>() };
  const marks: Array<Mark> = [];
  const add = (span: Element, kind: Mark["kind"]) => {
    const row = span.closest("tr");
    if (!row || seen[kind].has(row)) return;
    seen[kind].add(row);
    const rect = row.getBoundingClientRect();
    marks.push({ kind, top: rect.top - origin, height: rect.height });
  };
  for (const span of root.querySelectorAll("[data-line-num], [data-line-old-num], [data-line-new-num]")) {
    const split = span.getAttribute("data-line-num");
    if (split !== null) {
      const n = Number(split);
      const old = span.closest("td")?.classList.contains("diff-line-old-num");
      if (old && lines.del.has(n)) add(span, "del");
      else if (!old && lines.add.has(n)) add(span, "add");
      continue;
    }
    const oldNum = span.getAttribute("data-line-old-num");
    if (oldNum && lines.del.has(Number(oldNum))) add(span, "del");
    const newNum = span.getAttribute("data-line-new-num");
    if (newNum && lines.add.has(Number(newNum))) add(span, "add");
  }
  return marks;
}
