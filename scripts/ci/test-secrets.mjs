import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync, rmSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { tmpdir } from "node:os";
import { spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";

// A fresh credential-shaped value that always clears the detector's entropy floor: 48 hex digits, each
// of the 16 exactly three times, in a random order (entropy 4.0). Plain random bytes fall under the
// floor now and then (about one in fifty), which made this self-test fail by chance.
const freshSecret = () => {
  const digits = [..."0123456789abcdef".repeat(3)];
  const order = randomBytes(digits.length);
  for (let i = digits.length - 1; i > 0; i--) {
    const j = order[i] % (i + 1);
    [digits[i], digits[j]] = [digits[j], digits[i]];
  }
  return digits.join("");
};

const root = mkdtempSync(join(tmpdir(), "dimkube-secret-test-"));
const scanner = process.env.GITLEAKS_BIN || "gitleaks";
const key = readFileSync("tests/fixtures/tls/server-key.pem", "utf8");
try {
  const scan = (name, value, expected, path = "tests/fixtures/tls/server-key.pem") => {
    const folder = join(root, `case-${name}`);
    const fixture = join(folder, path);
    mkdirSync(dirname(fixture), { recursive: true });
    writeFileSync(fixture, value);
    const result = spawnSync(
      scanner,
      [
        "dir",
        "--config",
        resolve(".gitleaks.toml"),
        "--redact",
        "--no-banner",
        "--ignore-gitleaks-allow",
        ".",
      ],
      { encoding: "utf8", cwd: folder },
    );
    assert.equal(
      result.status,
      expected,
      `Secret detector regression: ${name} (scanner output intentionally not echoed)`,
    );
  };
  scan("synthetic", key, 0);
  // Same allowed path and key type; a different key must still fail.
  scan(
    "different",
    key.replace(/\n./, (match) => `\n${match[1] === "A" ? "B" : "A"}`),
    1,
  );
  scan("extra", `${key}\napi_key = "${freshSecret()}"\n`, 1);
  // Synthetic Secret values of the Rust fixtures (decode to fake strings) are accepted only at
  // the exact value and path; the same shape elsewhere, or a different value, still fails.
  const fixturePath = "src-tauri/src/tests/resource_patch.rs";
  const synthetic = `json!({"data": {"password": "T0xELVRPUFNFQ1JFVA=="}})
`;
  scan("rust-fixture", synthetic, 0, fixturePath);
  scan(
    "rust-fixture-other-value",
    synthetic.replace("T0xELVRPUFNFQ1JFVA==", "dGhpcy1pcy1ub3QtYS1maXh0dXJl"),
    1,
    fixturePath,
  );
  scan("rust-fixture-other-path", synthetic, 1, "src-tauri/src/resource_patch.rs");
  const report = spawnSync(
    scanner,
    ["stdin", "--config", resolve(".gitleaks.toml"), "--redact", "--no-banner"],
    { input: `api_key = "${freshSecret()}"`, encoding: "utf8" },
  );
  assert.equal(report.status, 1, "New credentials must be rejected");
  console.log(
    "Secret detector: exact synthetic key and Rust fixture values accepted; changed key or value, other path, appended secret and new credential rejected.",
  );
} finally {
  rmSync(root, { recursive: true, force: true });
}
