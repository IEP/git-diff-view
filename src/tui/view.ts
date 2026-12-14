/**
 * Draws the state as one string per terminal row. Pure: the same state and size always
 * give the same frame, so `bun test` can check screens without a terminal.
 */
import { segments, untab, type DiffLine, type Side } from "./diffModel";
import type { SyntaxKind, SyntaxRun } from "./syntax";
import { clean, ellipsize, ellipsizeStart, fit, width, type Span, type Style } from "./ansi";
import { diffFlow, emptyMessage, type DiffFlow, type ScreenLine, graphMarks, graphRows, layoutFor, layoutOf, pickerItems, revLabel, searchRows, selectedFile, setupLines, treeRows, type Layout, type State } from "./state";
import { graphCells } from "./graph";
import { isUncommittedRev, PSEUDO_LABEL, WORKTREE, worktreeLabel } from "@/shared/api";
import { ADD, DEL, mapCells, rowKinds } from "./minimap";

// 256-colour palette, tuned for dark terminals.
const C = {
  bar: 236, barText: 252, accent: 75, dim: 244, gutter: 242, rule: 238,
  cursor: 238, cursorMark: 75,
  addBg: 22, delBg: 52, addWord: 28, delWord: 88, emptySide: 235,
  hunk: 74, hunkBg: 235, hitBg: 178, hitFg: 16, jumpMark: 178,
  add: 114, del: 174, mod: 179, ren: 74, error: 203, worktree: 205,
  mapBg: 235, mapView: 240, mapDelDim: 131, mapAddDim: 65,
};

const SYNTAX: Record<SyntaxKind, number> = {
  keyword: 176, string: 114, number: 179, comment: 245, function: 75, type: 80, attr: 180, tag: 204, meta: 109,
};

const STATUS: Record<string, { letter: string; fg: number }> = {
  added: { letter: "A", fg: C.add }, deleted: { letter: "D", fg: C.del }, modified: { letter: "M", fg: C.mod },
  renamed: { letter: "R", fg: C.ren }, copied: { letter: "C", fg: C.ren }, typechange: { letter: "T", fg: C.mod }, unknown: { letter: "?", fg: C.dim },
};

const bar: Style = { bg: C.bar, fg: C.barText };

export function frame(state: State, cols: number, rows: number): Array<string> {
  const L = layoutFor(state, cols, rows);
  const out: Array<string> = [header(state, cols)];
  let body: Array<string>;
  if (state.fatal) body = message(L.body, cols, state.fatal, C.error);
  else if (state.help) body = help(L.body, cols);
  else if (state.picker) body = picker(state, L.body, cols);
  else if (state.graph) body = graphScreen(state, L.body, cols);
  else if (state.setup) body = setupScreen(state, L.body, cols);
  else body = panes(state, L);
  out.push(...body, footer(state, cols));
  return out;
}

// ---------------------------------------------------------------- header / footer

/** What clicking a part of the header does. */
export type HeaderAction = "base" | "head" | "pr" | "wrap" | "mode";
type HeaderSpan = Span & { readonly action?: HeaderAction };

function headerParts(state: State): { left: Array<HeaderSpan>; right: Array<HeaderSpan> } {
  const name = state.info?.name ?? state.root.split("/").pop() ?? "";
  const left: Array<HeaderSpan> = [{ text: ` ${name} `, style: { ...bar, bold: true, fg: C.accent } }];
  if (state.pr !== null) {
    const title = state.pull ? ` ${state.pull.title}` : "";
    left.push({ text: ` #${state.pr}${title} `, style: { ...bar, bold: true }, action: "pr" });
    if (state.pull) left.push({ text: ` ${state.pull.baseRef} ← ${state.pull.headRef} `, style: { ...bar, fg: C.dim }, action: "pr" });
  } else if (state.base || state.head) {
    left.push({ text: ` ${revLabel(state.base)} `, style: { ...bar, bold: true }, action: "base" }, { text: "→", style: { ...bar, fg: C.dim } }, { text: ` ${revLabel(state.head)} `, style: { ...bar, bold: true }, action: "head" });
  }
  const files = state.compare?.files;
  if (files) {
    const add = files.reduce((n, f) => n + f.additions, 0);
    const del = files.reduce((n, f) => n + f.deletions, 0);
    left.push({ text: `  ${files.length} file${files.length === 1 ? "" : "s"} `, style: { ...bar, fg: C.dim } }, { text: `+${add}`, style: { ...bar, fg: C.add } }, { text: " ", style: bar }, { text: `−${del}`, style: { ...bar, fg: C.del } });
  }
  const right: Array<HeaderSpan> = [];
  if (state.loading) right.push({ text: " loading…", style: { ...bar, fg: C.dim } });
  right.push(
    { text: " wrap ", style: { ...bar, fg: state.wrap ? C.accent : C.dim, bold: state.wrap }, action: "wrap" },
    { text: "·", style: { ...bar, fg: C.rule } },
    { text: ` ${layoutOf(state) === "split" ? "side by side" : "unified"} `, style: { ...bar, fg: C.dim }, action: "mode" },
  );
  return { left, right };
}

const spansWidth = (spans: ReadonlyArray<Span>) => spans.reduce((n, s) => n + width(clean(s.text)), 0);

function header(state: State, cols: number): string {
  const { left, right } = headerParts(state);
  const rw = spansWidth(right);
  return fit(left, Math.max(0, cols - rw), bar) + fit(right, Math.min(cols, rw), bar);
}

/** The header action under a 0-based column, laid out exactly as `header` draws it. */
export function headerAction(state: State, cols: number, x: number): HeaderAction | null {
  const { left, right } = headerParts(state);
  const rw = spansWidth(right);
  const hit = (spans: ReadonlyArray<HeaderSpan>, at: number): HeaderAction | null => {
    for (const span of spans) {
      const w = width(clean(span.text));
      if (x >= at && x < at + w) return span.action ?? null;
      at += w;
    }
    return null;
  };
  return x >= cols - rw ? hit(right, Math.max(0, cols - rw)) : hit(left, 0);
}

function footer(state: State, cols: number): string {
  if (state.filtering) return fit([{ text: " Filter: ", style: { ...bar, fg: C.accent, bold: true } }, { text: state.filter, style: bar }, { text: "▏", style: { ...bar, fg: C.accent } }, { text: "   enter done · esc clear", style: { ...bar, fg: C.dim } }], cols, bar);
  if (state.search.editing) return fit([{ text: " Search: ", style: { ...bar, fg: C.accent, bold: true } }, { text: state.search.query, style: bar }, { text: "▏", style: { ...bar, fg: C.accent } }, { text: "   enter to results · esc close", style: { ...bar, fg: C.dim } }], cols, bar);
  if (state.message) return fit([{ text: ` ${state.message}`, style: { ...bar, fg: C.mod } }], cols, bar);
  const hints = state.picker
    ? "type to filter · ↑↓ move · enter pick · esc cancel"
    : state.help
      ? "esc / ? close"
      : state.graph
        ? "↑↓ move · enter diff this commit · b/h set base/head here · r reload · esc close"
      : state.setup
        ? "↑↓ scroll · PgUp/PgDn · g/G top/bottom · r reload · esc close"
      : state.search.open
        ? "↑↓ hits · enter open · n/N next/prev · / edit · tab diff · esc close"
        : state.focus === "tree"
          ? "↑↓ move · ←→ fold · enter open · tab diff · f filter · / search · b/h base/head · c commits · i hooks · p PRs · s layout · ? help · q quit"
          : `↑↓ scroll · ${state.wrap ? "" : "←→ pan · "}enter expand · [ ] hunk · , . file · tab tree · / search · c commits · s layout · w wrap · ? help · q quit`;
  return fit([{ text: ` ${hints}`, style: { ...bar, fg: C.dim } }], cols, bar);
}

function message(rows: number, cols: number, text: string, fg = C.dim): Array<string> {
  const out: Array<string> = [];
  for (let r = 0; r < rows; r++) out.push(r === Math.floor(rows / 2) - 1 ? fit([{ text: centered(text, cols), style: { fg } }], cols) : fit([], cols));
  return out;
}

const centered = (text: string, cols: number) => {
  const t = ellipsize(text, cols);
  return " ".repeat(Math.max(0, Math.floor((cols - width(t)) / 2))) + t;
};

// ---------------------------------------------------------------- panes

function panes(state: State, L: Layout): Array<string> {
  const left = L.side > 0 ? (state.search.open ? searchPane(state, L) : treePane(state, L)) : null;
  const right = L.diffWidth > 0 ? diffPane(state, L) : null;
  const rule = fit([{ text: "│", style: { fg: state.resizing ? C.accent : C.rule, bold: state.resizing } }], 1);
  const out: Array<string> = [];
  for (let r = 0; r < L.body; r++) out.push((left ? left[r]! + (right ? rule : "") : "") + (right ? right[r]! : ""));
  return out;
}

function treePane(state: State, L: Layout): Array<string> {
  const w = L.side;
  const rows = treeRows(state);
  const out: Array<string> = [];
  const focused = state.focus === "tree";
  const title = state.filter ? `Files · “${state.filter}” (${rows.filter((r) => r.node.kind === "file").length})` : "Files";
  out.push(fit([{ text: ` ${title}`, style: { bold: focused, fg: focused ? C.accent : C.dim } }], w));
  const h = L.body - 1;
  if (!state.compare) {
    for (let r = 0; r < h; r++) out.push(fit(r === 0 && state.loading ? [{ text: " Loading…", style: { fg: C.dim } }] : [], w));
    return out;
  }
  if (rows.length === 0) {
    out.push(fit([{ text: state.filter ? " No files match." : " No changed files.", style: { fg: C.dim } }], w));
    for (let r = 1; r < h; r++) out.push(fit([], w));
    return out;
  }
  for (let r = 0; r < h; r++) {
    const i = state.treeScroll + r;
    const row = rows[i];
    if (!row) {
      out.push(fit([], w));
      continue;
    }
    const isCursor = i === state.treeCursor && focused;
    const base: Style = isCursor ? { bg: C.cursor } : {};
    const indent = "  ".repeat(row.depth);
    const n = row.node;
    let spans: Array<Span>;
    let stats: Array<Span> = [];
    if (n.kind === "dir") {
      const open = state.filter.trim() !== "" || !state.collapsed.has(n.path);
      spans = [{ text: ` ${indent}${open ? "▾" : "▸"} `, style: { ...base, fg: C.dim } }, { text: `${n.name}/`, style: { ...base, fg: C.accent } }];
    } else {
      const s = STATUS[n.change.status] ?? STATUS.unknown!;
      const sel = n.path === state.selected;
      spans = [{ text: ` ${indent}`, style: base }, { text: s.letter, style: { ...base, fg: s.fg, bold: true } }, { text: " ", style: base }, { text: n.name, style: { ...base, bold: sel, underline: sel && !focused } }];
      if (n.change.binary) stats = [{ text: " bin ", style: { ...base, fg: C.dim } }];
      else stats = [{ text: ` +${n.change.additions}`, style: { ...base, fg: C.add } }, { text: ` −${n.change.deletions} `, style: { ...base, fg: C.del } }];
    }
    // The name comes first: counts show only where they fit beside it.
    const nameW = spans.reduce((x, s) => x + width(clean(s.text)), 0);
    if (nameW + stats.reduce((x, s) => x + width(s.text), 0) > w) stats = [];
    const statW = stats.reduce((x, s) => x + width(s.text), 0);
    out.push(fit(spans, w - statW, base) + (statW ? fit(stats, statW, base) : ""));
  }
  return out;
}

function searchPane(state: State, L: Layout): Array<string> {
  const w = L.side;
  const s = state.search;
  const out: Array<string> = [];
  out.push(fit([{ text: " Search ", style: { bold: true, fg: C.accent } }, { text: `“${s.query}”`, style: { bold: true } }], w));
  const res = s.result;
  const summary = s.error
    ? s.error
    : s.busy
      ? "Searching…"
      : !s.query.trim()
        ? "Type to search the changed lines."
        : res && res.total > 0
          ? `${res.total} line${res.total === 1 ? "" : "s"} in ${new Set(res.hits.map((h) => h.path)).size} file${new Set(res.hits.map((h) => h.path)).size === 1 ? "" : "s"}${res.total > res.hits.length ? ` (first ${res.hits.length})` : ""}${res.partial ? " · partial" : ""}`
          : "No matches.";
  out.push(fit([{ text: ` ${summary}`, style: { fg: s.error ? C.error : C.dim } }], w));
  const rows = searchRows(res);
  const h = L.body - 2;
  const q = s.query;
  for (let r = 0; r < h; r++) {
    const row = rows[s.scroll + r];
    if (!row) {
      out.push(fit([], w));
      continue;
    }
    if (row.t === "file") {
      out.push(fit([{ text: ` ${ellipsizeStart(row.path, w - 6)}`, style: { fg: C.accent } }, { text: ` ${row.count}`, style: { fg: C.dim } }], w));
      continue;
    }
    const hit = res!.hits[row.i]!;
    const cur = row.i === s.cursor;
    const base: Style = cur ? { bg: C.cursor } : {};
    const sign = hit.side === "new" ? "+" : "−";
    const spans: Array<Span> = [{ text: `  ${sign}`, style: { ...base, fg: hit.side === "new" ? C.add : C.del } }, { text: `${String(hit.line).padStart(5)} `, style: { ...base, fg: C.gutter } }];
    // Start the snippet near the match when it would be cut off.
    let text = untab(hit.text).trimStart();
    const at = text.toLowerCase().indexOf(q.toLowerCase());
    const room = w - 9;
    if (at > 0 && at + q.length > room) text = "…" + text.slice(Math.max(0, at - Math.max(2, Math.floor((room - q.length) / 2))));
    for (const seg of segments(text, undefined, q)) spans.push({ text: seg.text, style: seg.hit ? { bg: C.hitBg, fg: C.hitFg } : base });
    out.push(fit(spans, w, base));
  }
  return out;
}

// ---------------------------------------------------------------- diff

function diffPane(state: State, L: Layout): Array<string> {
  const full = L.diffWidth;
  // Rows leave the last column to the minimap.
  const w = full - L.map;
  const blank = L.map ? fit([], L.map, { bg: C.mapBg }) : "";
  const out: Array<string> = [];
  const f = selectedFile(state);
  const focused = state.focus === "diff";
  if (f) {
    const s = STATUS[f.status] ?? STATUS.unknown!;
    const name = f.oldPath ? `${f.oldPath} → ${f.path}` : f.path;
    const stats = f.binary ? " binary " : ` +${f.additions} −${f.deletions} `;
    out.push(fit([{ text: ` ${s.letter} `, style: { fg: s.fg, bold: true } }, { text: ellipsizeStart(name, Math.max(1, w - width(stats) - 4)), style: { bold: true, fg: focused ? C.accent : undefined } }, { text: stats, style: { fg: C.dim } }], full));
  } else out.push(fit([], full));

  const h = L.diffBody;
  const empty = emptyMessage(state);
  if (empty) {
    const failed = empty === state.compareError || empty === state.fileError;
    return [...out, ...message(h, w, empty, failed ? C.error : C.dim).map((l) => l + blank)];
  }
  const flow = diffFlow(state, L);
  const file = state.file;
  if (!flow || !file) return [...out, ...message(h, w, "").map((l) => l + blank)];
  const built = flow.built;
  const m = flow.m;
  const docs = file.syntax;
  const runs = (side: "old" | "new", n: number): ReadonlyArray<SyntaxRun> | null | undefined => (side === "old" ? docs?.old : docs?.new)?.runs[n - 1];
  const query = state.search.open ? state.search.query.trim() : "";
  const jump = state.search.jump && state.search.jump.path === file.path ? state.search.jump : null;
  const nw = m.nw;
  const lines = flow.screen({ i: state.diffScroll, sub: state.diffSub });
  // Wrapped: each line shows its slice; otherwise the whole row, panned.
  const cut = (starts: ReadonlyArray<number>, k: number): Cut => (state.wrap ? { starts, k } : { skip: state.hscroll });

  for (let r = 0; r < h; r++) {
    const at = lines[r];
    if (!at) {
      out.push(fit([], w));
      continue;
    }
    const i = at.i;
    const first = at.sub === 0;
    const row = built.rows[i]!;
    const isCursor = focused && i === state.diffCursor;
    const mark: Span = { text: isCursor ? "▌" : " ", style: { fg: C.cursorMark } };
    if (row.t === "hunk") {
      out.push(fit([mark, { text: ` ${row.text}`, style: { fg: C.hunk, bg: C.hunkBg } }], w, { bg: C.hunkBg }));
      continue;
    }
    if (row.t === "gap") {
      out.push(fit([mark, ...gapSpans(row.hidden, isCursor)], w, { bg: C.hunkBg }));
      continue;
    }
    if (row.t === "line") {
      const line = row.line;
      const jumped = first && jump !== null && (jump.side === "old" ? line.old === jump.line && line.kind === "del" : line.new === jump.line && line.kind === "add");
      const gw = 2 * nw + 2;
      const gutter = first ? `${line.old === null ? "".padStart(nw) : String(line.old).padStart(nw)} ${line.new === null ? "".padStart(nw) : String(line.new).padStart(nw)} ` : "";
      const textW = Math.max(0, w - 1 - gw);
      out.push(fit([isCursor ? mark : jumped ? { text: "▌", style: { fg: C.jumpMark } } : mark, { text: gutter, style: { fg: C.gutter, bg: lineBg(line.kind) } }], 1 + gw, { bg: lineBg(line.kind) }) + lineText(line.kind, line.text, line.kind === "del" ? "old" : "new", line.kind === "del" ? line.old! : line.new!, built.marks, query, runs, textW, cut(at.wrap.one, at.sub)));
      continue;
    }
    // Side by side: the left half is the base file, the right half the head file.
    const jumpedLeft = first && jump !== null && jump.side === "old" && row.left?.kind === "del" && row.left.n === jump.line;
    const jumpedRight = first && jump !== null && jump.side === "new" && row.right?.kind === "add" && row.right.n === jump.line;
    const mk = isCursor ? mark : jumpedLeft || jumpedRight ? { text: "▌", style: { fg: C.jumpMark } } : mark;
    out.push(fit([mk], 1) + half(row.left, "old", m.leftW, nw, built.marks, query, runs, cut(at.wrap.left, at.sub)) + fit([{ text: "│", style: { fg: C.rule } }], 1) + half(row.right, "new", m.rightW, nw, built.marks, query, runs, cut(at.wrap.right, at.sub)));
  }
  if (!L.map) return out;
  const column = minimap(flow, lines, h);
  return out.map((l, r) => (r === 0 ? l : l + (column[r - 1] ?? blank)));
}

/**
 * The minimap column beside the diff, one cell per screen row: a removed line in a cell's
 * share of the file draws its left half, an added line its right half, and the cells for
 * the rows on screen are lit. A diff that fits the pane gets a blank column.
 */
function minimap(flow: DiffFlow, lines: ReadonlyArray<ScreenLine>, h: number): Array<string> {
  const end = flow.last();
  const blank = fit([], 1, { bg: C.mapBg });
  if (end.i === 0 && end.sub === 0) return Array.from({ length: h }, () => blank);
  return mapCells(rowKinds(flow.built), h, lines[0]?.i ?? 0, lines.at(-1)?.i ?? 0).map(({ kinds, inView }) => {
    const bg = inView ? C.mapView : C.mapBg;
    // Both halves coloured: brighter ones mark the cells on screen.
    if (kinds === (DEL | ADD)) return fit([{ text: "▌", style: inView ? { fg: C.del, bg: C.add } : { fg: C.mapDelDim, bg: C.mapAddDim } }], 1);
    if (kinds === DEL) return fit([{ text: "▌", style: { fg: C.del, bg } }], 1);
    if (kinds === ADD) return fit([{ text: "▐", style: { fg: C.add, bg } }], 1);
    return fit([], 1, { bg });
  });
}

/** Which part of a line to draw: panned by `skip` columns, or wrapped line `k` of those starting at `starts`. */
type Cut = { readonly skip: number } | { readonly starts: ReadonlyArray<number>; readonly k: number };

/** What clicking part of a `⋯` row does: 20 more lines from its top or bottom, or all. */
export type GapAction = "down" | "up" | "all";
type GapSpan = Span & { readonly action: GapAction };

/** A gap row after its cursor mark: the count, then the buttons (partial ones only when they'd leave some hidden). */
function gapSpans(hidden: number, isCursor: boolean): Array<GapSpan> {
  const bg = C.hunkBg;
  const spans: Array<GapSpan> = [{ text: ` ⋯ ${hidden} unchanged line${hidden === 1 ? "" : "s"}  `, style: { fg: C.dim, bg }, action: "all" }];
  const button = (text: string, action: GapAction): GapSpan => ({ text: ` ${text} `, style: { fg: isCursor ? C.accent : C.gutter, bg: C.bar }, action });
  const gapAfter: GapSpan = { text: " ", style: { bg }, action: "all" };
  if (hidden > GAP_STEP) spans.push(button(`↓ ${GAP_STEP}`, "down"), gapAfter, button(`↑ ${GAP_STEP}`, "up"), gapAfter);
  spans.push(button("all", "all"));
  if (isCursor) spans.push({ text: hidden > GAP_STEP ? "   enter all · J / K 20 down / up" : "   enter", style: { fg: C.gutter, bg }, action: "all" });
  return spans;
}
const GAP_STEP = 20;

/** The gap action under a 0-based column of the diff pane (column 0 is the cursor mark). */
export function gapAction(hidden: number, x: number): GapAction {
  let at = 1;
  for (const span of gapSpans(hidden, false)) {
    const w = width(span.text);
    if (x >= at && x < at + w) return span.action;
    at += w;
  }
  return "all";
}

const lineBg = (kind: DiffLine["kind"]) => (kind === "add" ? C.addBg : kind === "del" ? C.delBg : undefined);

function half(
  side: Side | null,
  which: "old" | "new",
  w: number,
  nw: number,
  marks: Map<string, Array<readonly [number, number]>>,
  query: string,
  runs: (side: "old" | "new", n: number) => ReadonlyArray<SyntaxRun> | null | undefined,
  cut: Cut,
): string {
  if (!side) return fit([], w, { bg: C.emptySide });
  const gw = Math.min(w, nw + 1);
  const first = !("starts" in cut) || cut.k === 0;
  const bg = lineBg(side.kind);
  return fit([{ text: first ? `${String(side.n).padStart(nw)} ` : "", style: { fg: C.gutter, bg } }], gw, { bg }) + lineText(side.kind, side.text, which, side.n, marks, query, runs, w - gw, cut);
}

function lineText(
  kind: DiffLine["kind"],
  raw: string,
  side: "old" | "new",
  n: number,
  marks: Map<string, Array<readonly [number, number]>>,
  query: string,
  runs: (side: "old" | "new", n: number) => ReadonlyArray<SyntaxRun> | null | undefined,
  w: number,
  cut: Cut,
): string {
  if (w <= 0) return "";
  const bg = lineBg(kind);
  const text = untab(raw);
  let skip: number;
  let take = w - 1;
  let first = true;
  if ("starts" in cut) {
    // The shorter side of a wrapped pair: blank below its last line.
    if (cut.k >= cut.starts.length) return fit([], w, { bg });
    skip = cut.starts[cut.k]!;
    first = cut.k === 0;
    // Exactly this line's slice: a wide character that didn't fit is drawn on the next line only.
    take = Math.min(take, (cut.starts[cut.k + 1] ?? width(clean(text))) - skip);
  } else skip = cut.skip;
  const word = kind === "add" ? C.addWord : kind === "del" ? C.delWord : undefined;
  const sign = !first ? " " : kind === "add" ? "+" : kind === "del" ? "-" : " ";
  const changed = kind === "ctx" ? undefined : marks.get(`${kind}${n}`);
  const spans: Array<Span> = [];
  for (const seg of segments(text, changed, query, runs(side, n))) {
    const style: Style = seg.hit
      ? { bg: C.hitBg, fg: C.hitFg }
      : { bg: seg.changed ? word : bg, fg: seg.kind ? SYNTAX[seg.kind] : undefined };
    spans.push({ text: seg.text, style });
  }
  return fit([{ text: sign, style: { bg, fg: kind === "add" ? C.add : kind === "del" ? C.del : C.gutter } }], 1) + fit(spans, take, { bg }, skip) + (take < w - 1 ? fit([], w - 1 - take, { bg }) : "");
}

// ---------------------------------------------------------------- commit graph

/** Lane colours, cycled. */
const LANES = [75, 114, 179, 176, 80, 204, 109, 180];
const REF_FG = { head: C.accent, branch: C.add, remote: C.ren, tag: C.mod } as const;

function graphScreen(state: State, rows: number, cols: number): Array<string> {
  const g = state.graph!;
  const all = graphRows(state);
  const marks = graphMarks(state);
  const out: Array<string> = [];
  const count = g.commits ? `${g.commits.length}${g.truncated ? "+" : ""} commit${g.commits.length === 1 ? "" : "s"}` : "";
  const note = g.error ?? (g.loading ? "loading…" : "");
  out.push(fit([{ text: " Commits", style: { bold: true, fg: C.accent } }, { text: count ? `  ${count}` : "", style: { fg: C.dim } }, { text: "   A ", style: { fg: C.dim } }, { text: revLabel(state.base), style: { bold: true } }, { text: " → B ", style: { fg: C.dim } }, { text: revLabel(state.head), style: { bold: true } }, { text: note ? `   ${note}` : "", style: { fg: g.error ? C.error : C.dim } }], cols));
  const h = rows - 1;
  if (g.commits?.length === 0) return [...out, ...message(h, cols, "No commits yet.")];
  const shown = all.slice(g.scroll, g.scroll + h);
  // One graph width per screen, so the text lines up; a very wide history is cut off.
  const gw = Math.min(Math.max(2, ...shown.map((r) => r.width * 2)), Math.max(8, Math.floor(cols * 0.4)));
  for (let r = 0; r < h; r++) {
    const row = shown[r];
    if (!row) {
      out.push(fit([], cols));
      continue;
    }
    const c = row.commit;
    // An uncommitted row: a hollow dot, no commit id, the checkout's name, an italic subject.
    const local = isUncommittedRev(c.sha);
    const cur = g.scroll + r === g.cursor;
    const base: Style = cur ? { bg: C.cursor } : {};
    const end = c.sha === marks.head ? "B" : c.sha === marks.base ? "A" : marks.range.has(c.sha) ? "┃" : " ";
    const spans: Array<Span> = [{ text: cur ? "▌" : " ", style: { ...base, fg: C.cursorMark } }, { text: end, style: { ...base, fg: C.accent, bold: end !== "┃" } }, { text: " ", style: base }];
    let cells = graphCells(row);
    if (cells.length > gw) cells = [...cells.slice(0, gw - 1), { text: "…", color: null }];
    for (const cell of cells) {
      const dot = cell.text === "●";
      spans.push({ text: dot && local ? "○" : cell.text, style: { ...base, fg: cell.color === null ? C.dim : LANES[cell.color % LANES.length], bold: dot } });
    }
    spans.push({ text: " ".repeat(gw - cells.length + 1), style: base }, { text: c.shortSha || " ".repeat(7), style: { ...base, fg: C.gutter } }, { text: " ", style: base });
    if (c.sha === WORKTREE) spans.push({ text: PSEUDO_LABEL[WORKTREE], style: { ...base, fg: C.accent, bold: true } }, { text: " ", style: base });
    for (const ref of c.refs) {
      if (ref.worktree) {
        // Filled pink, folder first: no other ref is drawn on a background.
        spans.push(
          { text: ` ${worktreeLabel(ref.worktree)} `, style: { ...base, fg: 16, bg: C.worktree, bold: true } },
          { text: ` ${ref.name}`, style: { ...base, fg: C.worktree } },
        );
      } else spans.push({ text: ref.name, style: { ...base, fg: REF_FG[ref.kind], bold: true } });
      spans.push({ text: " ", style: base });
    }
    spans.push({ text: c.subject, style: { ...base, fg: marks.range.has(c.sha) || cur ? undefined : C.dim, italic: local } });
    // Who and when, on the right, while the subject keeps some room.
    const meta = c.author ? ` ${c.author} · ${c.date.slice(0, 10)} ` : "";
    const used = spans.reduce((x, s) => x + width(clean(s.text)), 0) - width(clean(c.subject));
    const metaW = cols - used >= width(clean(meta)) + 20 ? width(clean(meta)) : 0;
    out.push(fit(spans, cols - metaW, base) + (metaW ? fit([{ text: meta, style: { ...base, fg: C.gutter } }], metaW, base) : ""));
  }
  return out;
}

// ---------------------------------------------------------------- hooks and config

function setupScreen(state: State, rows: number, cols: number): Array<string> {
  const st = state.setup!;
  const note = st.error ?? (st.loading ? "loading…" : "");
  const out = [fit([{ text: " Hooks and config", style: { bold: true, fg: C.accent } }, { text: "  read-only view into .git", style: { fg: C.dim } }, { text: note ? `   ${note}` : "", style: { fg: st.error ? C.error : C.dim } }], cols)];
  const lines = st.data ? setupLines(st.data) : [];
  const keyW = Math.min(40, Math.max(0, ...lines.map((l) => (l.t === "config" ? width(clean(l.key)) : 0))));
  for (let r = 0; r < rows - 1; r++) {
    const l = lines[st.scroll + r];
    if (!l) out.push(fit([], cols));
    else if (l.t === "title") out.push(fit([{ text: ` ${l.text}`, style: { bold: true, fg: C.accent } }, { text: `  ${l.note}`, style: { fg: C.dim } }], cols));
    else if (l.t === "hook") out.push(fit([{ text: `   ${l.name}`, style: { bold: true } }, { text: l.link !== null ? ` → ${l.link}` : "", style: { fg: C.ren } }, { text: l.warn ? `  (${l.warn})` : "", style: { fg: C.mod } }], cols));
    else if (l.t === "code") out.push(fit([{ text: "     │ ", style: { fg: C.rule } }, { text: l.text }], cols));
    else if (l.t === "config") out.push(fit([{ text: `   ${ellipsize(clean(l.key), keyW).padEnd(keyW)}  `, style: { fg: C.gutter } }, { text: l.value, style: l.hidden ? { fg: C.dim, italic: true } : {} }], cols));
    else out.push(fit([{ text: `   ${l.text}`, style: { fg: C.dim } }], cols));
  }
  return out;
}

// ---------------------------------------------------------------- overlays

function picker(state: State, rows: number, cols: number): Array<string> {
  const p = state.picker!;
  const items = pickerItems(state, p);
  const title = p.which === "pr" ? "Pull request" : p.which === "base" ? "Base revision (A)" : "Head revision (B)";
  const current = p.which === "base" ? revLabel(state.base) : p.which === "head" ? revLabel(state.head) : state.pr !== null ? `#${state.pr}` : "";
  const out: Array<string> = [];
  out.push(fit([{ text: ` ${title}`, style: { bold: true, fg: C.accent } }, { text: current ? `  now: ${current}` : "", style: { fg: C.dim } }], cols));
  out.push(fit([{ text: " › ", style: { fg: C.accent, bold: true } }, { text: p.query }, { text: "▏", style: { fg: C.accent } }], cols));
  const note = p.which === "pr" ? (state.pullsError ?? (state.pulls === null ? "Loading pull requests…" : state.pulls.github === null ? "No GitHub remote (upstream or origin)." : items.length === 0 ? "No open pull requests match." : "")) : items.length === 0 ? "Nothing matches." : "";
  out.push(fit([{ text: note ? ` ${note}` : "", style: { fg: state.pullsError && p.which === "pr" ? C.error : C.dim } }], cols));
  const h = rows - 3;
  for (let r = 0; r < h; r++) {
    const i = p.scroll + r;
    const it = items[i];
    if (!it) {
      out.push(fit([], cols));
      continue;
    }
    const cur = i === p.cursor;
    const base: Style = cur ? { bg: C.cursor } : {};
    const groupW = 17;
    out.push(fit([{ text: cur ? "▌" : " ", style: { ...base, fg: C.cursorMark } }, { text: it.group.padEnd(groupW).slice(0, groupW), style: { ...base, fg: C.gutter } }, { text: it.label, style: { ...base, bold: true, ...(it.group === "Other worktrees" ? { fg: C.worktree } : {}) } }, { text: it.detail ? `  ${it.detail}` : "", style: { ...base, fg: C.dim } }], cols, base));
  }
  return out;
}

const HELP: ReadonlyArray<readonly [string, string]> = [
  ["", "Anywhere"],
  ["tab", "switch between the file list and the diff"],
  ["b / h", "pick the base (A) / head (B) revision: branches, tags, commits, working tree, index"],
  ["x", "swap base and head"],
  ["p", "pick a GitHub pull request (needs `gh`)"],
  ["c", "commit graph: enter diffs a commit against its parent, b / h set base / head to it"],
  ["i", "hooks and config: the hooks git runs and `git config --local` (credentials hidden)"],
  ["/", "search the changed lines of the whole comparison"],
  ["n / N", "next / previous search hit"],
  [", .", "previous / next file (also Shift+F7 / F7)"],
  ["s", "side by side ↔ unified"],
  ["w", "wrap long lines to the pane's width (follows window resizes)"],
  ["< >  =", "narrower / wider sidebar, automatic width (or drag the │ divider)"],
  ["r", "reload now (live comparisons also refresh every 2 s)"],
  ["q  ctrl+c", "quit"],
  ["minimap", "the diff's last column: red left half removes lines, green right half adds them, brighter on screen; click or drag it"],
  ["mouse", "click a file, a ⋯ row, a search hit or a picker entry; click the revisions, wrap or the layout in the top bar; the wheel scrolls, shift+wheel or a sideways swipe pans long lines"],
  ["", ""],
  ["", "File list"],
  ["↑ ↓  j k", "move · Home / End"],
  ["← →", "collapse / expand a folder"],
  ["enter", "open the file (or fold a folder)"],
  ["f", "filter files by path (esc clears)"],
  ["", ""],
  ["", "Diff"],
  ["↑ ↓  j k", "move · PgUp / PgDn · g / G top / bottom"],
  ["← →", "scroll long lines sideways (0 resets; off while wrapping)"],
  ["[ ]", "previous / next change"],
  ["enter", "on a ⋯ row: show the hidden lines (J / K, or click ↓ 20 / ↑ 20: 20 more from the top / bottom)"],
];

function help(rows: number, cols: number): Array<string> {
  const out: Array<string> = [];
  for (let r = 0; r < rows; r++) {
    const e = HELP[r];
    if (!e) out.push(fit([], cols));
    else if (!e[0]) out.push(fit([{ text: ` ${e[1]}`, style: { bold: true, fg: C.accent } }], cols));
    else out.push(fit([{ text: `   ${e[0].padEnd(12)}`, style: { bold: true } }, { text: e[1], style: { fg: C.dim } }], cols));
  }
  return out;
}
