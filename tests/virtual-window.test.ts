// Run with: node --test "tests/*.test.ts"
import assert from "node:assert/strict";
import { test } from "node:test";
import {
  LOG_DEFAULT_VIEWPORT,
  LOG_OVERSCAN,
  LOG_ROW_HEIGHT,
  MENU_ROW_HEIGHT,
  MENU_WINDOW_ABOVE,
  visibleRange,
} from "../src/lib/virtual-window.ts";

// The one window every long list uses (logs, namespace menu).

test("a window covers the viewport plus the overscan, and nothing else", () => {
  const range = visibleRange(5000, 0, 280, MENU_ROW_HEIGHT, 6);
  assert.deepEqual(range, { start: 0, end: Math.ceil(280 / MENU_ROW_HEIGHT) + 6 });
  const middle = visibleRange(5000, 28 * 2500, 280, MENU_ROW_HEIGHT, 6);
  assert.equal(middle.start, 2500 - 6);
  assert.equal(middle.end, 2500 + 10 + 6);
});

test("the window never leaves the list, at either end", () => {
  const end = visibleRange(100, 1e9, 280, MENU_ROW_HEIGHT, 6);
  assert.deepEqual(end, { start: 100, end: 100 });
  const near = visibleRange(100, 28 * 95, 280, MENU_ROW_HEIGHT, 6);
  assert.equal(near.end, 100);
  assert.ok(near.start >= 0 && near.start <= near.end);
});

test("bad numbers are treated as an empty or a first page, never as a crash", () => {
  assert.deepEqual(visibleRange(0, 0, 280), { start: 0, end: 0 });
  assert.deepEqual(visibleRange(-5, 0, 280), { start: 0, end: 0 });
  assert.deepEqual(visibleRange(Number.NaN, 0, 280), { start: 0, end: 0 });
  assert.deepEqual(visibleRange(Number.POSITIVE_INFINITY, 0, 280), { start: 0, end: 0 });
  const first = visibleRange(1000, Number.NaN, Number.NaN);
  assert.equal(first.start, 0);
  assert.equal(first.end, Math.ceil(LOG_DEFAULT_VIEWPORT / LOG_ROW_HEIGHT) + LOG_OVERSCAN);
  assert.deepEqual(visibleRange(1000, -40, 0).start, 0);
});

test("the menu constants the stylesheet and the component share", () => {
  assert.equal(MENU_ROW_HEIGHT, 28);
  assert.equal(MENU_WINDOW_ABOVE, 200);
});
