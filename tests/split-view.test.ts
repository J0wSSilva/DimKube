import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import {
  LIST_TAB,
  SPLIT_DEFAULT,
  SPLIT_MAX,
  SPLIT_MIN,
  SPLIT_STEP,
  clampRatio,
  defaultSide,
  nextSide,
  paneOrder,
  ratioFromPointer,
  stepRatio,
  validSide,
  visibleTabs,
} from "../src/lib/split-view.ts";

// The split view is screen state with pure rules. The saved session, the watch
// contract and the backend do not change; these tests hold the rules and the places that must stay
// as they are.

const IDS = [LIST_TAB, "kubectl-tab", "detail-tab-1", "detail-tab-2"];

test("the ratio is kept inside the limits, whole, and a value that is not a number falls back", () => {
  assert.equal(clampRatio(50), 50);
  assert.equal(clampRatio(12), SPLIT_MIN);
  assert.equal(clampRatio(99), SPLIT_MAX);
  assert.equal(clampRatio(-5), SPLIT_MIN);
  assert.equal(clampRatio(50.6), 51);
  assert.equal(clampRatio(Number.NaN), SPLIT_DEFAULT);
  assert.equal(clampRatio(Number.POSITIVE_INFINITY), SPLIT_DEFAULT);
  assert.ok(SPLIT_MIN < SPLIT_DEFAULT && SPLIT_DEFAULT < SPLIT_MAX);
  assert.ok(SPLIT_MIN >= 20 && SPLIT_MAX <= 80, "each pane keeps a useful share of the width");
});

test("the arrows move the divider by a step, Home and End go to the limits, any other key is ignored", () => {
  assert.equal(stepRatio(50, "ArrowLeft"), 50 - SPLIT_STEP);
  assert.equal(stepRatio(50, "ArrowRight"), 50 + SPLIT_STEP);
  assert.equal(stepRatio(50, "ArrowUp"), 50 - SPLIT_STEP);
  assert.equal(stepRatio(50, "ArrowDown"), 50 + SPLIT_STEP);
  assert.equal(stepRatio(50, "Home"), SPLIT_MIN);
  assert.equal(stepRatio(50, "End"), SPLIT_MAX);
  // Never beyond the limits, however many times it is pressed.
  assert.equal(stepRatio(SPLIT_MIN, "ArrowLeft"), SPLIT_MIN);
  assert.equal(stepRatio(SPLIT_MAX, "ArrowRight"), SPLIT_MAX);
  assert.equal(stepRatio(31, "ArrowLeft"), SPLIT_MIN);
  for (const key of ["Enter", " ", "Tab", "Escape", "a", "PageUp", "Delete"])
    assert.equal(stepRatio(50, key), null, key);
});

test("a drag turns the pointer into a percentage of the container and never leaves the limits", () => {
  assert.equal(ratioFromPointer(500, 100, 800), 50);
  assert.equal(ratioFromPointer(100, 100, 800), SPLIT_MIN);
  assert.equal(ratioFromPointer(5000, 100, 800), SPLIT_MAX);
  assert.equal(ratioFromPointer(-20, 100, 800), SPLIT_MIN);
  assert.equal(ratioFromPointer(340, 100, 800), 30);
  // A container with no width (hidden, collapsed) leaves the default instead of dividing by zero.
  assert.equal(ratioFromPointer(10, 0, 0), SPLIT_DEFAULT);
  assert.equal(ratioFromPointer(10, 0, -4), SPLIT_DEFAULT);
  assert.equal(ratioFromPointer(10, 0, Number.NaN), SPLIT_DEFAULT);
});

test("the side tab must exist and must not be the selected one", () => {
  assert.equal(validSide("detail-tab-1", LIST_TAB, IDS), "detail-tab-1");
  assert.equal(validSide(null, LIST_TAB, IDS), null);
  assert.equal(validSide(LIST_TAB, LIST_TAB, IDS), null, "the selected tab is not beside itself");
  assert.equal(validSide("detail-tab-9", LIST_TAB, IDS), null, "a closed tab is not a side tab");
  assert.equal(validSide("", LIST_TAB, IDS), null);
});

test("'Split' puts the newest detail beside the list, and the list beside anything else", () => {
  assert.equal(defaultSide(LIST_TAB, IDS), "detail-tab-2");
  assert.equal(defaultSide("detail-tab-1", IDS), LIST_TAB);
  assert.equal(defaultSide("kubectl-tab", IDS), LIST_TAB);
  assert.equal(defaultSide(LIST_TAB, [LIST_TAB]), null, "one tab has nothing to sit beside");
  assert.equal(defaultSide("detail-tab-1", ["detail-tab-1", "detail-tab-2"]), "detail-tab-2");
  assert.equal(defaultSide(LIST_TAB, [LIST_TAB, "kubectl-tab"]), "kubectl-tab");
});

test("selecting the side tab swaps the two; a side tab that is gone ends the split", () => {
  // The person selects the tab that was beside: the old selection takes its place.
  assert.equal(nextSide("detail-tab-1", LIST_TAB, "detail-tab-1", IDS), LIST_TAB);
  // Another tab is selected: the side tab stays.
  assert.equal(nextSide("detail-tab-1", LIST_TAB, "detail-tab-2", IDS), "detail-tab-1");
  // The side tab was closed: no split.
  assert.equal(nextSide("detail-tab-9", LIST_TAB, "detail-tab-2", IDS), null);
  // The selected tab was closed and the neighbour is the side one: nothing is left to swap with.
  assert.equal(nextSide("detail-tab-1", "detail-tab-9", "detail-tab-1", IDS), null);
  assert.equal(nextSide(null, LIST_TAB, "detail-tab-1", IDS), null);
  assert.equal(nextSide("detail-tab-1", "detail-tab-1", "detail-tab-1", IDS), null);
});

test("the panes sit in the order of the panels, whichever of them is selected", () => {
  assert.deepEqual(paneOrder(LIST_TAB, "detail-tab-1", IDS), [LIST_TAB, "detail-tab-1"]);
  assert.deepEqual(paneOrder("detail-tab-1", LIST_TAB, IDS), [LIST_TAB, "detail-tab-1"]);
  assert.deepEqual(paneOrder("detail-tab-2", "detail-tab-1", IDS), [
    "detail-tab-1",
    "detail-tab-2",
  ]);
  assert.equal(paneOrder(LIST_TAB, null, IDS), null);
  assert.equal(paneOrder(LIST_TAB, LIST_TAB, IDS), null);
});

test("only the tabs on screen are visible: the selected one and, in a split, the side one", () => {
  assert.deepEqual(visibleTabs("a", null), ["a"]);
  assert.deepEqual(visibleTabs("a", "b"), ["a", "b"]);
  assert.deepEqual(visibleTabs("a", "a"), ["a"]);
});

const read = (path: string) => readFileSync(path, "utf8");

test("the screen shows a detail tab as live while it is on screen, and the list too", () => {
  const app = read("src/App.tsx");
  // The detail is a consumer of its stream while visible: both panes of a split, none when hidden.
  assert.match(app, /active=\{shown\(tab\.id\)\}/);
  assert.match(app, /hidden=\{!shown\(tab\.id\)\}/);
  // The list stream and the refresh follow what is on screen, not only the selected tab.
  assert.match(app, /view !== "helmreleases" &&\s+listVisible &&/);
  assert.match(app, /if \(!listVisible \|\| loading/);
  assert.ok(!/activeTab === "namespace-tab"\s*&&\s*contextsReady/.test(app));
  // The divider sits right after the left pane: the reading order is the one on screen.
  assert.match(app, /dividerAfter\(LIST_TAB\)/);
  assert.match(app, /dividerAfter\(tab\.id\)/);
});

test("the split is screen state only: the saved session and its contract do not know it", () => {
  const own = /split-view|splitRatio|sideTab|sideRaw|SplitView/;
  assert.ok(!own.test(read("src/lib/session-contract.ts")));
  const types = read("src/types.ts");
  const savedSession = types.slice(types.indexOf("export type SavedSession"));
  assert.ok(!own.test(savedSession.slice(0, 600)));
  const rust = read("src-tauri/src/session_state.rs");
  assert.ok(!own.test(rust) && !/split_view|split_ratio/.test(rust));
});

test("the divider is a keyboard-reachable window splitter with its value, name and help", () => {
  const source = read("src/components/SplitView.tsx");
  assert.match(source, /role="separator"/);
  assert.match(source, /tabIndex=\{0\}/);
  assert.match(source, /aria-orientation="vertical"/);
  assert.match(source, /aria-valuenow=\{ratio\}/);
  assert.match(source, /aria-valuemin=\{SPLIT_MIN\}/);
  assert.match(source, /aria-valuemax=\{SPLIT_MAX\}/);
  assert.match(source, /aria-label=\{t\("split\.divider"\)\}/);
  assert.match(source, /aria-describedby="split-divider-help"/);
  // The disabled "Split" says why in words, not only by looking dim.
  assert.match(source, /aria-disabled=\{!canSplit \|\| undefined\}/);
  assert.match(source, /split\.none/);
  // Dragging works with the pointer and never needs it: the keys are the other way in.
  assert.match(source, /onKeyDown/);
  assert.match(source, /onPointerDown/);
});

test("the focus of a pane is visible and the divider has a visible focus", () => {
  const css = read("src/components/SplitView.css");
  assert.match(css, /\[data-pane\]:focus-within/);
  assert.match(css, /\.split-divider:focus/);
  assert.match(css, /outline: 2px solid var\(--accent\)/);
});

test("every split sentence exists in both catalogs, with the same placeholders", () => {
  const keys = [
    "split.start",
    "split.startTitle",
    "split.none",
    "split.end",
    "split.side",
    "split.divider",
    "split.dividerValue",
    "split.dividerHelp",
    "split.sideMark",
    "split.on",
    "split.off",
  ];
  const pt = read("src/lib/messages/pt-BR.ts");
  const en = read("src/lib/messages/en.ts");
  const holders = (text: string) =>
    [...text.matchAll(/\{(\w+)\}/g)].map((match) => match[1]).sort();
  for (const key of keys) {
    const line = (source: string) =>
      source.split(/\r?\n/).find((text) => text.trim().startsWith(`"${key}":`));
    const a = line(pt);
    const b = line(en);
    assert.ok(a && b, `${key} faltando em um dos catálogos`);
    assert.deepEqual(holders(a), holders(b), key);
    assert.notEqual(a!.split(": ").slice(1).join(": "), b!.split(": ").slice(1).join(": "), key);
  }
});
