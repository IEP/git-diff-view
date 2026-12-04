/**
 * The diff minimap's geometry, kept free of the DOM so it can be tested: which
 * lines a patch changes, how changed rows become stripes on a strip of a given
 * height, and where a click or drag on the strip scrolls the diff to.
 */

import { parseFilePatch } from "@/tui/diffModel";

export type MarkKind = "add" | "del";

/** Removed lines by their base line number, added lines by their head line number. */
export interface ChangedLines {
  readonly del: ReadonlySet<number>;
  readonly add: ReadonlySet<number>;
}

export function changedLines(patch: string): ChangedLines {
  const del = new Set<number>();
  const add = new Set<number>();
  for (const hunk of parseFilePatch(patch).hunks) {
    for (const line of hunk.lines) {
      if (line.kind === "del" && line.old !== null) del.add(line.old);
      else if (line.kind === "add" && line.new !== null) add.add(line.new);
    }
  }
  return { del, add };
}

/** A changed row where the diff lays it out: pixels from the top of the scrolled content. */
export interface Mark {
  readonly kind: MarkKind;
  readonly top: number;
  readonly height: number;
}

/** A stripe on the minimap, in the strip's pixels. */
export interface Stripe {
  readonly kind: MarkKind;
  readonly y: number;
  readonly h: number;
}

/**
 * Scale marks from content pixels to a strip `mapHeight` tall. Every stripe is at
 * least `minPx` tall so a single changed line in a long file stays visible, and
 * stripes of one kind that touch or overlap are merged into one.
 */
export function stripes(marks: ReadonlyArray<Mark>, contentHeight: number, mapHeight: number, minPx = 2): Array<Stripe> {
  if (contentHeight <= 0 || mapHeight <= 0) return [];
  const scale = mapHeight / contentHeight;
  const out: Array<Stripe> = [];
  const last: Partial<Record<MarkKind, { y: number; h: number }>> = {};
  for (const mark of [...marks].sort((a, b) => a.top - b.top)) {
    const y = Math.min(mark.top * scale, Math.max(0, mapHeight - minPx));
    const h = Math.max(minPx, mark.height * scale);
    const prev = last[mark.kind];
    if (prev && y <= prev.y + prev.h) {
      prev.h = Math.max(prev.h, y + h - prev.y);
      continue;
    }
    const stripe = { kind: mark.kind, y, h };
    out.push(stripe);
    last[mark.kind] = stripe;
  }
  return out;
}

/** The visible part of the diff as a box on the strip. */
export function viewport(scrollTop: number, clientHeight: number, scrollHeight: number, mapHeight: number): { y: number; h: number } {
  if (scrollHeight <= 0) return { y: 0, h: mapHeight };
  const scale = mapHeight / scrollHeight;
  return { y: scrollTop * scale, h: Math.min(mapHeight, clientHeight * scale) };
}

/** The scrollTop that puts the viewport box's top at `boxTop` on the strip, clamped to the scroll range. */
export function scrollTopFor(boxTop: number, mapHeight: number, scrollHeight: number, clientHeight: number): number {
  if (mapHeight <= 0) return 0;
  const top = (boxTop / mapHeight) * scrollHeight;
  return Math.max(0, Math.min(top, scrollHeight - clientHeight));
}
