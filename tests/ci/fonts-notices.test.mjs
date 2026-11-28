import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { buildReleaseDocuments } from "../../scripts/release/prepare.mjs";

// The font the screen is drawn with ships with its licence. The release documents
// (the inventory and THIRD-PARTY-NOTICES.txt, the same bytes the installer carries) list Open Sans with
// its SPDX licence, its version pinned by the lockfile and the full text of the licence with the
// copyright, and a font that is not allowed by the policy would refuse the inventory.

const documents = () =>
  buildReleaseDocuments({ root: ".", target: "x86_64-pc-windows-msvc", version: "0.1.0" });

test("Open Sans is a required component of the inventory, under OFL-1.1, with a hashed, pinned package", () => {
  const { components, bom } = documents();
  const font = components.filter((component) => component.name === "@fontsource/open-sans");
  assert.equal(font.length, 1);
  assert.equal(font[0].license, "OFL-1.1");
  assert.equal(font[0].required, true, "the font reaches the app, it is not only a build tool");
  const lock = JSON.parse(readFileSync("package-lock.json", "utf8"));
  assert.equal(font[0].version, lock.packages["node_modules/@fontsource/open-sans"].version);
  assert.equal(font[0].hash.alg, "SHA-512");
  assert.match(
    font[0].distribution,
    /^https:\/\/registry\.npmjs\.org\/@fontsource\/open-sans\/-\//,
  );
  const entry = bom.components.find((item) => item.name === "@fontsource/open-sans");
  assert.ok(entry, "the CycloneDX inventory has it");
  assert.deepEqual(entry.licenses, [{ expression: "OFL-1.1" }]);
  assert.equal(entry.scope, "required");
  assert.equal(entry.purl, `pkg:npm/%40fontsource/open-sans@${font[0].version}`);
});

test("the notices carry the copyright and the whole text of the licence, and say which package they are for", () => {
  const { notices } = documents();
  const text = notices.text;
  assert.match(text, /@fontsource\/open-sans@\d+\.\d+\.\d+ \(OFL-1\.1\)/);
  const used = text.indexOf("Used by: @fontsource/open-sans@");
  assert.ok(used > 0, "no licence section for the font");
  const section = text.slice(
    used,
    text.indexOf(
      "\n------------------------------------------------------------------------------",
      used + 200,
    ),
  );
  assert.match(
    section,
    /Copyright 2020 The Open Sans Project Authors \(https:\/\/github\.com\/googlefonts\/opensans\)/,
  );
  assert.match(section, /SIL OPEN FONT LICENSE Version 1\.1 - 26 February 2007/);
  // The conditions a redistributor has to keep: permission, the notice, the reserved names, the warranty.
  for (const clause of [
    "PERMISSION & CONDITIONS",
    "contains the above copyright notice and this license",
    "TERMINATION",
    "DISCLAIMER",
  ])
    assert.ok(section.includes(clause), `the notice lacks: ${clause}`);
  // The text shipped is the one in the package, not a paraphrase.
  const original = readFileSync("node_modules/@fontsource/open-sans/LICENSE", "utf8").trim();
  assert.ok(text.includes(original.slice(0, 400)), "the licence text is not the package's");
  assert.ok(
    text.includes(original.slice(-400)),
    "the end of the licence text is not the package's",
  );
});

test("the policy that lets the font in is limited to that one package and says why", () => {
  const policy = JSON.parse(readFileSync(".github/security/license-policy.json", "utf8"));
  assert.ok(
    !policy.allowed.includes("OFL-1.1"),
    "OFL-1.1 is a reviewed exception, never a blanket allowance",
  );
  const entries = policy.reviewed.filter((entry) => entry.license === "OFL-1.1");
  assert.equal(entries.length, 1);
  assert.deepEqual(entries[0].packages, ["@fontsource/open-sans"]);
  assert.equal(entries[0].ecosystem, "npm");
  assert.match(entries[0].reason, /licence text must ship/);
});
