import { expect, it } from "vitest";
import { displayPath } from "../../src/lib/display-path";
import { connectionLabels } from "../../src/lib/connections";
import type { ConnectionInfo } from "../../src/types";

it("removes the extended-length prefix of a drive path", () => {
  expect(displayPath(String.raw`\\?\C:\Users\ana\.kube\config`)).toBe(
    String.raw`C:\Users\ana\.kube\config`,
  );
  expect(displayPath(String.raw`\\?\d:\kube\config`)).toBe(String.raw`d:\kube\config`);
});

it("turns the UNC form of the prefix back into a UNC path, whatever the case of UNC", () => {
  expect(displayPath(String.raw`\\?\UNC\server\share\config`)).toBe(
    String.raw`\\server\share\config`,
  );
  expect(displayPath(String.raw`\\?\unc\server\share\config`)).toBe(
    String.raw`\\server\share\config`,
  );
});

it("leaves everything else as it is", () => {
  for (const path of [
    "",
    "synthetic/config",
    String.raw`C:\Users\ana\config`,
    String.raw`\\server\share\config`,
    String.raw`\\?\Volume{0123}\config`,
    String.raw`\\.\pipe\kube`,
    String.raw`\\?\C:`,
    "/home/ana/.kube/config",
    String.raw`C:\dir\\?\file`,
  ]) {
    expect(displayPath(path), path).toBe(path);
  }
});

it("is idempotent", () => {
  const once = displayPath(String.raw`\\?\UNC\server\share\config`);
  expect(displayPath(once)).toBe(once);
});

it("labels that tell equal names apart show the path without the prefix", () => {
  const row = (id: string, source: string): ConnectionInfo => ({
    id,
    name: "dev",
    source,
    trusted: true,
    current: false,
  });
  const labels = connectionLabels(
    [row("a", String.raw`\\?\C:\one\config`), row("b", String.raw`\\?\UNC\srv\two\config`)],
    {},
  );
  expect(labels).toEqual({
    a: String.raw`dev · C:\one\config`,
    b: String.raw`dev · \\srv\two\config`,
  });
});
