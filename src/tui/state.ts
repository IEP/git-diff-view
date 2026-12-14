/**
 * The terminal viewer's state and what is derived from it (tree rows, diff rows, picker
 * entries, pane sizes). Pure: no terminal, no git. `app.ts` changes it, `view.ts` draws it.
 */
import { commitsInRange, layoutGraph, shownWorktrees, withUncommitted, type GraphRow } from "@/lib/graph";
import { buildTree, visibleRows, type DirNode, type VisibleRow } from "@/lib/tree";
import { INDEX, isOneSided, isPseudoRev, otherWorktreeBranch, otherWorktreeRev, PSEUDO_LABEL, WORKTREE, worktreeLabel, type CompareResponse, type GraphCommit, type FileChange, type FileDiffResponse, type PullResolved, type PullsResponse, type RefsResponse, type RepoInfo, type SearchHit, type SearchResponse } from "@/shared/api";
import { inlineMarks, splitRows, unifiedRows, untab, type Expansions, type ParsedPatch, type Range, type SplitRow, type UnifiedRow } from "./diffModel";
import type { SyntaxRun } from "./syntax";
import type { RepoSetupResponse } from "@/shared/repoSetup";
import { clean, width, wrapStarts } from "./ansi";

export type Mode = "split" | "unified";
export type Focus = "tree" | "diff";

export interface FileView {
  /** Base sha, head sha, old path and path: what this diff is of. */
  readonly key: string;
  readonly path: string;
  readonly data: FileDiffResponse;
  readonly parsed: ParsedPatch;
  readonly oldLines: ReadonlyArray<string> | null;
  readonly newLines: ReadonlyArray<string> | null;
  /** Filled in just after the file first draws (plain until then); null without a known language. */
  syntax: { readonly old: SyntaxSide | null; readonly new: SyntaxSide | null } | null;
}

export interface SyntaxSide {
  /** The text the runs were worked out from: a refresh with the same text keeps them. */
  readonly source: string;
  /** Runs per line (index 0 is line 1); null for a line left plain. */
  readonly runs: ReadonlyArray<ReadonlyArray<SyntaxRun> | null>;
}

export interface Picker {
  readonly which: "base" | "head" | "pr";
  query: string;
  cursor: number;
  scroll: number;
}

export interface GraphState {
  /** Newest first; null until the first load. */
  commits: ReadonlyArray<GraphCommit> | null;
  /** More history exists beyond `commits`. */
  truncated: boolean;
  /** Commits asked for: grows as the cursor nears the bottom. */
  limit: number;
  loading: boolean;
  error: string | null;
  cursor: number;
  scroll: number;
}

export interface SetupState {
  data: RepoSetupResponse | null;
  loading: boolean;
  error: string | null;
  /** First line shown. */
  scroll: number;
}

export interface SearchState {
  open: boolean;
  /** Typing in the query line. */
  editing: boolean;
  query: string;
  result: SearchResponse | null;
  cursor: number;
  scroll: number;
  busy: boolean;
  error: string | null;
  /** The hit last jumped to: its line is marked in the diff. */
  jump: SearchHit | null;
}

export interface State {
  root: string;
  info: RepoInfo | null;
  refs: RefsResponse | null;
  fatal: string | null;

  base: string;
  head: string;
  pr: number | null;
  pull: PullResolved | null;
  pullError: string | null;
  pulls: PullsResponse | null;
  pullsError: string | null;

  compare: CompareResponse | null;
  compareError: string | null;
  loading: boolean;

  focus: Focus;
  /** Sidebar columns set by dragging the divider or `<` / `>`; null is automatic. */
  sideWidth: number | null;
  /** The divider is being dragged. */
  resizing: boolean;
  /** The minimap is being dragged. */
  mapping: boolean;
  filter: string;
  /** Typing in the filter line. */
  filtering: boolean;
  collapsed: Set<string>;
  treeCursor: number;
  treeScroll: number;
  selected: string | null;

  file: FileView | null;
  fileError: string | null;
  fileLoading: boolean;
  expanded: Map<string, Expansions>;
  mode: Mode;
  diffCursor: number;
  /** The diff row at the top of the pane… */
  diffScroll: number;
  /** …and how many of its wrapped lines are scrolled off above (0 without wrapping). */
  diffSub: number;
  hscroll: number;
  /** Long lines wrap to the pane's width instead of panning sideways. */
  wrap: boolean;

  search: SearchState;
  picker: Picker | null;
  /** The commit graph screen, when open. */
  graph: GraphState | null;
  /** The hooks and config screen (`i`), when open. */
  setup: SetupState | null;
  help: boolean;
  /** A one-line notice in the footer, cleared by the next key. */
  message: string | null;
}

export function initialState(root: string, opts: { base?: string; head?: string; pr?: number | null; mode?: Mode; wrap?: boolean } = {}): State {
  return {
    root, info: null, refs: null, fatal: null,
    base: opts.base ?? "", head: opts.head ?? "", pr: opts.pr ?? null, pull: null, pullError: null, pulls: null, pullsError: null,
    compare: null, compareError: null, loading: false,
    focus: "tree", sideWidth: null, resizing: false, mapping: false, filter: "", filtering: false, collapsed: new Set(), treeCursor: 0, treeScroll: 0, selected: null,
    file: null, fileError: null, fileLoading: false, expanded: new Map(), mode: opts.mode ?? "split", diffCursor: 0, diffScroll: 0, diffSub: 0, hscroll: 0, wrap: opts.wrap ?? false,
    search: { open: false, editing: false, query: "", result: null, cursor: 0, scroll: 0, busy: false, error: null, jump: null },
    picker: null, graph: null, setup: null, help: false, message: null,
  };
}

// ---------------------------------------------------------------- geometry

export interface Layout {
  readonly cols: number;
  readonly rows: number;
  /** Rows between the header and the footer. */
  readonly body: number;
  /** Left pane (tree or search) width, 0 when hidden; a divider column follows it. */
  readonly side: number;
  readonly diffLeft: number;
  readonly diffWidth: number;
  /** The minimap's column at the diff pane's right edge: 1, or 0 when the pane is too narrow. */
  readonly map: number;
  /** Diff text rows, below the file header. */
  readonly diffBody: number;
}

export function layoutFor(state: State, cols: number, rows: number): Layout {
  const body = Math.max(1, rows - 2);
  // Narrow terminals show one pane at a time: the focused one.
  const narrow = cols < 70;
  const side = narrow ? (state.focus === "tree" ? cols : 0) : sideWidth(state.sideWidth ?? Math.min(48, Math.max(22, Math.round(cols * 0.28))), cols);
  const diffLeft = side === 0 ? 0 : side + 1;
  const diffWidth = Math.max(0, cols - diffLeft);
  return { cols, rows, body, side, diffLeft, diffWidth, map: diffWidth >= MIN_MAP_PANE ? 1 : 0, diffBody: Math.max(1, body - 1) };
}

/** Narrower diff panes keep every column for the text. */
const MIN_MAP_PANE = 30;

/** The sidebar's width kept within reach: room for names, and for the diff beside it. */
export const sideWidth = (want: number, cols: number) => Math.max(MIN_SIDE, Math.min(Math.round(want), cols - MIN_DIFF - 1));
const MIN_SIDE = 16;
const MIN_DIFF = 30;

// ---------------------------------------------------------------- tree

const treeCache = new WeakMap<CompareResponse, { filter: string; tree: DirNode }>();

export function filteredTree(state: State): DirNode | null {
  const cmp = state.compare;
  if (!cmp) return null;
  const hit = treeCache.get(cmp);
  if (hit && hit.filter === state.filter) return hit.tree;
  const q = state.filter.trim().toLowerCase();
  const files = q ? cmp.files.filter((f) => f.path.toLowerCase().includes(q) || (f.oldPath?.toLowerCase().includes(q) ?? false)) : cmp.files;
  const tree = buildTree(files);
  treeCache.set(cmp, { filter: state.filter, tree });
  return tree;
}

export function treeRows(state: State): Array<VisibleRow> {
  const tree = filteredTree(state);
  // A filter shows every match: collapsed folders would hide them.
  return tree ? visibleRows(tree, state.filter.trim() ? new Set() : state.collapsed) : [];
}

export const selectedFile = (state: State): FileChange | null => state.compare?.files.find((f) => f.path === state.selected) ?? null;

// ---------------------------------------------------------------- diff rows

/**
 * Only additions or only deletions (new and deleted files included): side by side
 * would leave half the pane empty, so it gets one column, as on the web.
 */
export function layoutOf(state: State): Mode {
  const file = selectedFile(state);
  return file && isOneSided(file) ? "unified" : state.mode;
}

export type DiffRows =
  | { readonly layout: "unified"; readonly rows: ReadonlyArray<UnifiedRow>; readonly marks: Map<string, Array<Range>> }
  | { readonly layout: "split"; readonly rows: ReadonlyArray<SplitRow>; readonly marks: Map<string, Array<Range>> };

const rowsCache = new WeakMap<FileView, { open: Expansions | undefined; layout: Mode; rows: DiffRows }>();

export function diffRows(state: State): DiffRows | null {
  const f = state.file;
  if (!f || f.path !== state.selected) return null;
  const open = state.expanded.get(f.path);
  const layout = layoutOf(state);
  const hit = rowsCache.get(f);
  if (hit && hit.open === open && hit.layout === layout) return hit.rows;
  const unified = unifiedRows(f.parsed, f.oldLines, f.newLines, open ?? new Map());
  const marks = inlineMarks(unified);
  const rows: DiffRows = layout === "split" ? { layout, rows: splitRows(unified), marks } : { layout, rows: unified, marks };
  rowsCache.set(f, { open, layout, rows });
  return rows;
}

// ---------------------------------------------------------------- diff flow

/** The diff pane's columns for a file: line numbers, the split halves, and the text after gutter and sign. */
export interface DiffMetrics {
  readonly nw: number;
  readonly leftW: number;
  readonly rightW: number;
  /** Text columns: unified, left half, right half. */
  readonly text: number;
  readonly leftText: number;
  readonly rightText: number;
}

export function diffMetrics(file: FileView, w: number): DiffMetrics {
  // Line numbers fit the longest file.
  let maxLine = Math.max(file.oldLines?.length ?? 0, file.newLines?.length ?? 0);
  for (const h of file.parsed.hunks) maxLine = Math.max(maxLine, h.oldStart + h.oldCount, h.newStart + h.newCount);
  const nw = Math.max(3, String(maxLine).length);
  const leftW = Math.max(0, Math.floor((w - 2) / 2));
  const rightW = Math.max(0, w - 2 - leftW);
  const halfText = (hw: number) => Math.max(0, hw - Math.min(hw, nw + 1) - 1);
  return { nw, leftW, rightW, text: Math.max(0, w - 1 - (2 * nw + 2) - 1), leftText: halfText(leftW), rightText: halfText(rightW) };
}

/** Where each wrapped line of a diff row starts (see `wrapStarts`), per side. */
export interface RowWrap {
  readonly height: number;
  readonly one: ReadonlyArray<number>;
  readonly left: ReadonlyArray<number>;
  readonly right: ReadonlyArray<number>;
}

const ONE: ReadonlyArray<number> = [0];
const FLAT: RowWrap = { height: 1, one: ONE, left: ONE, right: ONE };

export interface DiffPos {
  readonly i: number;
  readonly sub: number;
}

/** One line of the pane: row `i`, its wrapped line `sub`. */
export interface ScreenLine extends DiffPos {
  readonly wrap: RowWrap;
}

const longestCache = new WeakMap<DiffRows, number>();

/**
 * The diff's rows laid out at the pane's width: how tall each is once wrapped, scrolling
 * by screen lines, and which row each screen line shows. Worked out per frame from the
 * width, so a resize re-flows from the same top row and keeps the cursor on its line.
 */
export class DiffFlow {
  private readonly wraps = new Map<number, RowWrap>();

  constructor(
    readonly built: DiffRows,
    readonly m: DiffMetrics,
    readonly wrap: boolean,
    /** Screen lines in the pane. */
    readonly body: number,
  ) {}

  get count(): number {
    return this.built.rows.length;
  }

  at(i: number): RowWrap {
    if (!this.wrap) return FLAT;
    let w = this.wraps.get(i);
    if (!w) {
      const r = this.built.rows[i];
      if (!r || r.t === "hunk" || r.t === "gap") w = FLAT;
      else if (r.t === "line") {
        const one = wrapStarts(untab(r.line.text), this.m.text);
        w = { height: one.length, one, left: ONE, right: ONE };
      } else {
        const left = r.left ? wrapStarts(untab(r.left.text), this.m.leftText) : ONE;
        const right = r.right ? wrapStarts(untab(r.right.text), this.m.rightText) : ONE;
        w = { height: Math.max(left.length, right.length), one: ONE, left, right };
      }
      this.wraps.set(i, w);
    }
    return w;
  }

  height(i: number): number {
    return this.at(i).height;
  }

  /** The furthest the pane can scroll: the last line on its bottom row. */
  last(): DiffPos {
    let room = this.body;
    for (let i = this.count - 1; i >= 0; i--) {
      const h = this.height(i);
      if (h >= room) return { i, sub: h - room };
      room -= h;
    }
    return { i: 0, sub: 0 };
  }

  clamp(p: DiffPos): DiffPos {
    if (this.count === 0) return { i: 0, sub: 0 };
    const i = Math.max(0, Math.min(p.i, this.count - 1));
    const q = { i, sub: Math.max(0, Math.min(p.sub, this.height(i) - 1)) };
    const end = this.last();
    return q.i > end.i || (q.i === end.i && q.sub > end.sub) ? end : q;
  }

  /** `p` moved by `lines` screen lines (negative: up). */
  by(p: DiffPos, lines: number): DiffPos {
    let { i, sub } = p;
    while (lines > 0 && i < this.count) {
      const left = this.height(i) - 1 - sub;
      if (lines <= left) {
        sub += lines;
        lines = 0;
      } else {
        lines -= left + 1;
        i++;
        sub = 0;
      }
    }
    while (lines < 0) {
      if (sub >= -lines) {
        sub += lines;
        lines = 0;
      } else if (i === 0) {
        sub = 0;
        lines = 0;
      } else {
        lines += sub + 1;
        i--;
        sub = this.height(i) - 1;
      }
    }
    return this.clamp({ i, sub });
  }

  /** The screen lines from `p` down, as many as fit (fewer at the end of the file). */
  screen(p: DiffPos): Array<ScreenLine> {
    const out: Array<ScreenLine> = [];
    let sub = p.sub;
    for (let i = p.i; i < this.count && out.length < this.body; i++, sub = 0) {
      const wrap = this.at(i);
      for (let k = sub; k < wrap.height && out.length < this.body; k++) out.push({ i, sub: k, wrap });
    }
    return out;
  }

  /** Rows wholly on screen from `p`, top to bottom. */
  whole(p: DiffPos): Array<number> {
    const lines = this.screen(p);
    return lines.filter((l) => l.sub === 0 && lines.some((e) => e.i === l.i && e.sub === l.wrap.height - 1)).map((l) => l.i);
  }

  /**
   * Scrolled from `p` just enough to show row `c`: whole when it fits, from its first line
   * when it doesn't. The top row counts as shown even part scrolled off, so the wheel can
   * move through it (keys that land the cursor there scroll its first line back).
   */
  follow(p: DiffPos, c: number): DiffPos {
    let q = this.clamp(p);
    const hc = this.height(c);
    if (c < q.i) q = { i: c, sub: 0 };
    else if (c > q.i) {
      let lines = this.height(q.i) - q.sub;
      for (let k = q.i + 1; k <= c && lines <= this.body; k++) lines += this.height(k);
      if (lines > this.body) q = hc >= this.body ? { i: c, sub: 0 } : this.by({ i: c, sub: 0 }, hc - this.body);
    }
    return this.clamp(q);
  }

  /** How far long lines can pan: the widest one just shows its end. */
  maxPan(): number {
    let longest = longestCache.get(this.built);
    if (longest === undefined) {
      longest = 0;
      for (const r of this.built.rows) {
        if (r.t === "line") longest = Math.max(longest, textWidth(r.line.text));
        else if (r.t === "pair") longest = Math.max(longest, textWidth(r.left?.text ?? ""), textWidth(r.right?.text ?? ""));
      }
      longestCache.set(this.built, longest);
    }
    const room = this.built.layout === "split" ? Math.min(this.m.leftText, this.m.rightText) : this.m.text;
    return Math.max(0, longest - room + 1);
  }
}

const textWidth = (raw: string) => width(clean(untab(raw)));

/** The selected file's rows laid out for this pane size; null while there are none. */
export function diffFlow(state: State, L: Layout): DiffFlow | null {
  const built = diffRows(state);
  if (!built || !state.file) return null;
  return new DiffFlow(built, diffMetrics(state.file, L.diffWidth - L.map), state.wrap, L.diffBody);
}

/** The message drawn instead of rows, when there are none to draw. */
export function emptyMessage(state: State): string | null {
  const f = selectedFile(state);
  if (state.compareError) return state.compareError;
  if (!state.compare) return "Loading…";
  if (!f) return state.compare.files.length ? "Select a file in the tree to see its diff." : "No differences between these revisions.";
  if (state.fileError) return state.fileError;
  const file = state.file;
  if (!file || file.path !== f.path) return "Loading…";
  // Same wording as the web view's.
  if (file.data.binary) return "Binary file changed. No text diff to show.";
  if (diffRows(state)?.rows.length) return null;
  if (file.data.tooLarge) return "File too large to show.";
  if (f.status === "renamed") return "File renamed without content changes.";
  if (f.status === "copied") return "File copied without content changes.";
  if (file.data.patch.includes("old mode")) return "Only the file mode changed.";
  return "No content changes.";
}

// ---------------------------------------------------------------- pickers

export interface PickerItem {
  readonly label: string;
  readonly detail: string;
  /** A revision, a pull request number, or "stop" (leave pull request mode). */
  readonly value: string;
  readonly group: string;
}

export function pickerItems(state: State, picker: Picker): Array<PickerItem> {
  const q = picker.query.trim().toLowerCase();
  const match = (...texts: Array<string>) => !q || texts.some((t) => t.toLowerCase().includes(q));
  const items: Array<PickerItem> = [];
  if (picker.which === "pr") {
    if (state.pr !== null) items.push({ label: `Stop comparing #${state.pr}`, detail: "", value: "stop", group: "" });
    for (const p of state.pulls?.pulls ?? []) {
      if (!match(`#${p.number}`, p.title, p.author, p.headRef, p.baseRef)) continue;
      items.push({ label: `#${p.number} ${p.title}`, detail: `${p.baseRef} ← ${p.headRef} · ${p.author}${p.isDraft ? " · draft" : ""}`, value: String(p.number), group: "Pull requests" });
    }
    return items;
  }
  const refs = state.refs;
  const exact = refs && [...refs.branches, ...refs.remoteBranches, ...refs.tags].some((r) => r.name === picker.query.trim());
  if (q && !exact) items.push({ label: `Use “${picker.query.trim()}”`, detail: "any revision: HEAD~3, a sha, a tag…", value: picker.query.trim(), group: "" });
  for (const rev of [WORKTREE, INDEX] as const) if (match(PSEUDO_LABEL[rev])) items.push({ label: PSEUDO_LABEL[rev], detail: rev === WORKTREE ? "files on disk, untracked included" : "what the next commit holds", value: rev, group: "Local changes" });
  for (const b of refs?.branches ?? []) if (b.worktree && match(b.worktree, b.name)) items.push({ label: worktreeLabel(b.worktree), detail: `${b.name} · files on disk`, value: otherWorktreeRev(b.name), group: "Other worktrees" });
  for (const b of refs?.branches ?? []) if (match(b.name, b.subject)) items.push({ label: b.name, detail: b.subject, value: b.name, group: "Branches" });
  for (const b of refs?.remoteBranches ?? []) if (match(b.name, b.subject)) items.push({ label: b.name, detail: b.subject, value: b.name, group: "Remote branches" });
  for (const t of refs?.tags ?? []) if (match(t.name, t.subject)) items.push({ label: t.name, detail: t.subject, value: t.name, group: "Tags" });
  for (const c of refs?.commits ?? []) if (match(c.shortSha, c.sha, c.subject, c.author)) items.push({ label: c.shortSha, detail: `${c.subject} · ${c.author}`, value: c.sha, group: "Commits" });
  return items;
}

/** A revision as people read it: "Working tree", a branch name, or a short sha. */
export function revLabel(rev: string): string {
  if (rev === WORKTREE || rev === INDEX) return PSEUDO_LABEL[rev];
  const branch = otherWorktreeBranch(rev);
  if (branch !== null) return `${branch} (worktree)`;
  return /^[0-9a-f]{40,64}$/.test(rev) ? rev.slice(0, 8) : rev;
}

// ---------------------------------------------------------------- graph

/** Per loaded history: the list with uncommitted rows and its layout, redone when what they show changes. */
const graphCache = new WeakMap<ReadonlyArray<GraphCommit>, { key: string; list: Array<GraphCommit>; rows: Array<GraphRow> }>();

/**
 * The graph's rows, as the web view draws them: the loaded history plus an uncommitted row
 * for this checkout on top of HEAD and one above each other worktree's tip that has changes
 * (or is A or B). The cursor indexes this list.
 */
export function graphList(state: State): ReadonlyArray<GraphCommit> | null {
  return graphEntry(state)?.list ?? null;
}

/** `graphList` with a column and lanes per row. */
export function graphRows(state: State): Array<GraphRow> {
  return graphEntry(state)?.rows ?? [];
}

function graphEntry(state: State) {
  const commits = state.graph?.commits;
  if (!commits) return null;
  const info = state.info;
  const worktree = info?.headSha ? { parent: info.headSha, files: info.uncommitted } : null;
  const others = shownWorktrees(info?.worktrees ?? [], [state.base, state.head]);
  const key = JSON.stringify([worktree, others]);
  let entry = graphCache.get(commits);
  if (!entry || entry.key !== key) {
    const list = withUncommitted(commits, worktree, others);
    graphCache.set(commits, (entry = { key, list, rows: layoutGraph(list) }));
  }
  return entry;
}

/**
 * The rows on screen as A and B, and the ones the current diff spans (`git log A..B`).
 * Working trees have their own rows; the index has none, so it counts as HEAD.
 */
export function graphMarks(state: State): { base: string | null; head: string | null; range: Set<string> } {
  const commits = graphList(state);
  const cmp = state.compare;
  if (!commits || !cmp) return { base: null, head: null, range: new Set() };
  const onGraph = (sha: string) => (sha === INDEX ? (state.info?.headSha ?? null) : sha);
  const base = onGraph(cmp.base.sha);
  const head = onGraph(cmp.head.sha);
  return { base, head, range: commitsInRange(commits, base, head) };
}

// ---------------------------------------------------------------- search

export type SearchRow = { readonly t: "file"; readonly path: string; readonly count: number } | { readonly t: "hit"; readonly i: number };

/** Hits grouped under their file, as the panel lists them. */
export function searchRows(result: SearchResponse | null): Array<SearchRow> {
  const rows: Array<SearchRow> = [];
  const hits = result?.hits ?? [];
  for (let i = 0; i < hits.length; i++) {
    const h = hits[i]!;
    if (i === 0 || hits[i - 1]!.path !== h.path) {
      let count = 0;
      for (let k = i; k < hits.length && hits[k]!.path === h.path; k++) count++;
      rows.push({ t: "file", path: h.path, count });
    }
    rows.push({ t: "hit", i });
  }
  return rows;
}

// ---------------------------------------------------------------- hooks and config

export type SetupLine =
  | { readonly t: "title"; readonly text: string; readonly note: string }
  | { readonly t: "hook"; readonly name: string; readonly link: string | null; readonly warn: string | null }
  | { readonly t: "code"; readonly text: string }
  | { readonly t: "config"; readonly key: string; readonly value: string; readonly hidden: boolean }
  | { readonly t: "note"; readonly text: string };

const setupCache = new WeakMap<RepoSetupResponse, Array<SetupLine>>();

/** The hooks and config screen as lines: every hook's text in full, then the config and excludes. */
export function setupLines(data: RepoSetupResponse): Array<SetupLine> {
  const cached = setupCache.get(data);
  if (cached) return cached;
  const out: Array<SetupLine> = [{ t: "title", text: "Hooks", note: data.hooksDir }];
  if (data.hooks.length === 0) out.push({ t: "note", text: "No hooks installed (sample hooks don't run)." });
  for (const h of data.hooks) {
    const outsideLink = h.symlink !== null && h.content === null && !h.binary && !h.tooLarge;
    const warn = outsideLink ? "links outside the repository: not shown" : !h.executable ? "not executable: git skips it" : null;
    out.push({ t: "hook", name: h.name, link: h.symlink, warn });
    if (h.binary) out.push({ t: "note", text: "binary" });
    else if (h.tooLarge) out.push({ t: "note", text: "too large to show" });
    else if (h.content !== null) for (const line of h.content.replace(/\n$/, "").split("\n")) out.push({ t: "code", text: untab(line) });
    out.push({ t: "note", text: "" });
  }
  out.push({ t: "title", text: "Config", note: "git config --local, values that could hold a credential hidden" });
  if (data.config.length === 0) out.push({ t: "note", text: "Nothing set." });
  for (const e of data.config) out.push({ t: "config", key: e.key, value: e.hidden ? "hidden" : (e.value ?? "true"), hidden: e.hidden });
  if (data.exclude !== null) {
    out.push({ t: "note", text: "" }, { t: "title", text: "Excludes", note: "info/exclude" });
    for (const line of data.exclude.replace(/\n$/, "").split("\n")) out.push({ t: "code", text: untab(line) });
  }
  setupCache.set(data, out);
  return out;
}
