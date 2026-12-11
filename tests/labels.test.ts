// Run with: node --test "tests/*.test.ts"
// Uses Node's built-in runner, so it adds no dependency. These files sit outside
// src/ on purpose: tsc does not check them and the app build does not ship them.
import assert from "node:assert/strict";
import { test } from "node:test";
import { timeoutLabel } from "../src/lib/labels.ts";

test("the timeout label shows the value it is given", () => {
  assert.equal(timeoutLabel(30), "Timeout 30 s por contexto");
});

test("the number comes from the argument, not from the label", () => {
  assert.equal(timeoutLabel(45), "Timeout 45 s por contexto");
  assert.equal(timeoutLabel(5), "Timeout 5 s por contexto");
});

test("before get_app_config has loaded the label shows a dash", () => {
  assert.equal(timeoutLabel(null), "Timeout — por contexto");
});
