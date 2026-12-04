/**
 * The diff minimap: one column at the right of the diff pane in which each cell stands
 * for an equal share of the file's rows. A cell shows whether its share removes lines
 * (left half) or adds them (right half), and is lit where the pane shows those rows.
 * Pure, like `view.ts`: the same rows and size give the same column.
 */
import type { DiffRows } from "./state";

export const DEL = 1;
export const ADD = 2;

const kindsCache = new WeakMap<DiffRows, Uint8Array>();

/** Per row: `DEL`, `ADD` or both (a side-by-side row that replaces a line), 0 for the rest. */
export function rowKinds(built: DiffRows): Uint8Array {
  let kinds = kindsCache.get(built);
  if (kinds) return kinds;
  kinds = new Uint8Array(built.rows.length);
  built.rows.forEach((r, i) => {
    if (r.t === "line") kinds![i] = r.line.kind === "del" ? DEL : r.line.kind === "add" ? ADD : 0;
    else if (r.t === "pair") kinds![i] = (r.left?.kind === "del" ? DEL : 0) | (r.right?.kind === "add" ? ADD : 0);
  });
  kindsCache.set(built, kinds);
  return kinds;
}

/** The rows cell `r` of `h` stands for: [start, end). Each cell covers at least one row. */
export function cellRows(r: number, h: number, n: number): { start: number; end: number } {
  const start = Math.min(n - 1, Math.floor((r * n) / h));
  return { start, end: Math.max(start + 1, Math.floor(((r + 1) * n) / h)) };
}

export interface MapCell {
  /** `DEL | ADD` bits of the rows the cell covers. */
  readonly kinds: number;
  /** The pane shows some of these rows. */
  readonly inView: boolean;
}

/** The column, `h` cells tall, with rows `first`..`last` (inclusive) on screen. */
export function mapCells(kinds: Uint8Array, h: number, first: number, last: number): Array<MapCell> {
  const n = kinds.length;
  const out: Array<MapCell> = [];
  if (n === 0) return out;
  for (let r = 0; r < h; r++) {
    const { start, end } = cellRows(r, h, n);
    let k = 0;
    for (let i = start; i < end && k !== (DEL | ADD); i++) k |= kinds[i]!;
    out.push({ kinds: k, inView: start <= last && end > first });
  }
  return out;
}

/** The row a click on cell `r` of `h` goes to: the middle of the rows it covers. */
export function rowAtCell(r: number, h: number, n: number): number {
  const { start, end } = cellRows(Math.max(0, Math.min(h - 1, r)), h, n);
  return Math.min(n - 1, Math.floor((start + end - 1) / 2));
}
