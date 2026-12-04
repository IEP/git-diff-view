import { describe, expect, test } from "bun:test";
import { changedLines, scrollTopFor, stripes, viewport } from "./minimap";
import { ADD, DEL, cellRows, mapCells, rowAtCell } from "@/tui/minimap";

describe("web minimap", () => {
  test("changedLines reads removed lines by base number and added lines by head number", () => {
    const patch = "diff --git a/f b/f\n--- a/f\n+++ b/f\n@@ -1,4 +1,4 @@\n a\n-b\n+B\n c\n-d\n\\ No newline at end of file\n+D\n";
    const { del, add } = changedLines(patch);
    expect([...del]).toEqual([2, 4]);
    expect([...add]).toEqual([2, 4]);
  });

  test("stripes scale to the strip, stay visible and merge when they touch", () => {
    const marks = [
      { kind: "add" as const, top: 0, height: 20 },
      { kind: "add" as const, top: 20, height: 20 },
      { kind: "del" as const, top: 500, height: 20 },
      { kind: "add" as const, top: 990, height: 10 },
    ];
    expect(stripes(marks, 1000, 100)).toEqual([
      { kind: "add", y: 0, h: 4 },
      { kind: "del", y: 50, h: 2 },
      { kind: "add", y: 98, h: 2 },
    ]);
    expect(stripes(marks, 0, 100)).toEqual([]);
  });

  test("the viewport box and clicks map between the strip and the scroll range", () => {
    expect(viewport(500, 200, 1000, 100)).toEqual({ y: 50, h: 20 });
    expect(scrollTopFor(50, 100, 1000, 200)).toBe(500);
    // Clamped: the box can't go past either end.
    expect(scrollTopFor(-10, 100, 1000, 200)).toBe(0);
    expect(scrollTopFor(95, 100, 1000, 200)).toBe(800);
  });
});

describe("terminal minimap", () => {
  test("cells cover equal shares of the rows, at least one each", () => {
    expect(cellRows(0, 4, 100)).toEqual({ start: 0, end: 25 });
    expect(cellRows(3, 4, 100)).toEqual({ start: 75, end: 100 });
    expect(cellRows(5, 10, 3)).toEqual({ start: 1, end: 2 });
  });

  test("a cell shows the changes in its share and whether the pane shows it", () => {
    const kinds = new Uint8Array(8);
    kinds[1] = DEL;
    kinds[2] = ADD;
    kinds[6] = DEL | ADD;
    expect(mapCells(kinds, 4, 4, 5)).toEqual([
      { kinds: DEL, inView: false },
      { kinds: ADD, inView: false },
      { kinds: 0, inView: true },
      { kinds: DEL | ADD, inView: false },
    ]);
    expect(rowAtCell(3, 4, 8)).toBe(6);
    expect(rowAtCell(99, 4, 8)).toBe(6);
  });
});
