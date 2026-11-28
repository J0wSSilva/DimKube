import { createHash } from "node:crypto";
import assert from "node:assert/strict";
import { existsSync, readFileSync, statSync } from "node:fs";
import { test } from "node:test";

// The brand mascot is the icon of the application and a picture in the interface. These guards keep
// the generated icon set whole (every size the bundle and the Windows tiles name, from the same
// picture), the picture in the interface decorative and light, and the page allowed to show it.

const read = (path: string) => readFileSync(path);

type Png = { width: number; height: number; colorType: number };
function png(path: string): Png {
  const bytes = read(path);
  assert.equal(bytes.subarray(1, 4).toString("latin1"), "PNG", `${path} não é PNG`);
  return {
    width: bytes.readUInt32BE(16),
    height: bytes.readUInt32BE(20),
    colorType: bytes[25],
  };
}

const config = JSON.parse(read("src-tauri/tauri.conf.json").toString("utf8")) as {
  app: { security: { csp: string } };
  bundle: { icon: string[] };
};

test("every icon the bundle names exists and has the size its name says", () => {
  assert.ok(config.bundle.icon.length >= 5);
  for (const path of config.bundle.icon) {
    assert.ok(existsSync(`src-tauri/${path}`), `${path} não existe`);
  }
  const sizes: Record<string, number> = {
    "32x32.png": 32,
    "128x128.png": 128,
    "128x128@2x.png": 256,
  };
  for (const [name, size] of Object.entries(sizes)) {
    const found = png(`src-tauri/icons/${name}`);
    assert.deepEqual([found.width, found.height], [size, size], name);
    assert.equal(found.colorType, 6, `${name} perdeu o canal alfa`);
  }
  const main = png("src-tauri/icons/icon.png");
  assert.equal(main.width, main.height);
  assert.ok(main.width >= 512, "icon.png deve ter ao menos 512 px");
  assert.equal(main.colorType, 6);
});

test("the Windows tiles and the store logo are square and named by their size", () => {
  const tiles = [30, 44, 71, 89, 107, 142, 150, 284, 310];
  for (const size of tiles) {
    const found = png(`src-tauri/icons/Square${size}x${size}Logo.png`);
    assert.deepEqual([found.width, found.height], [size, size], `Square${size}`);
  }
  const store = png("src-tauri/icons/StoreLogo.png");
  assert.equal(store.width, store.height);
});

test("the .ico carries several sizes up to 256 and the .icns has its signature", () => {
  const ico = read("src-tauri/icons/icon.ico");
  assert.equal(ico.readUInt16LE(0), 0, "reservado");
  assert.equal(ico.readUInt16LE(2), 1, "tipo ícone");
  const count = ico.readUInt16LE(4);
  assert.ok(count >= 4, `o .ico tem só ${count} tamanhos`);
  const widths = Array.from({ length: count }, (_, i) => ico[6 + i * 16] || 256);
  assert.ok(widths.includes(256), "falta o tamanho 256");
  assert.ok(widths.includes(32) || widths.includes(48), "falta um tamanho pequeno");
  assert.equal(read("src-tauri/icons/icon.icns").subarray(0, 4).toString("latin1"), "icns");
});

test("the picture of the interface is small, square, transparent and the page uses it as favicon", () => {
  const picture = "src/assets/mascot.png";
  const found = png(picture);
  assert.deepEqual([found.width, found.height], [256, 256]);
  assert.equal(found.colorType, 6);
  assert.ok(
    statSync(picture).size < 200 * 1024,
    "a imagem da interface deve ficar abaixo de 200 KiB",
  );
  const favicon = png("public/favicon.png");
  assert.deepEqual([favicon.width, favicon.height], [64, 64]);
  const html = read("index.html").toString("utf8");
  assert.match(html, /<link rel="icon" type="image\/png" href="\/favicon\.png" \/>/);
  assert.ok(!html.includes("vite.svg"), "o favicon do esqueleto saiu");
});

test("the original of the mascot is kept for the next time the icons are generated", () => {
  const found = png("docs/images/dimkube-mascote.png");
  assert.deepEqual([found.width, found.height], [1254, 1254]);
  assert.equal(found.colorType, 6);
});

test("the page may show its own pictures and nothing from outside", () => {
  const img = /img-src ([^;]*)/.exec(config.app.security.csp)?.[1] ?? "";
  assert.match(img, /'self'/);
  assert.doesNotMatch(img, /https?:|\*/);
});

// The face-only variant of the mascot for 48 px or less. It is cut from the
// original (scripts/brand/make-face-icons.ps1), so it holds only pixels of the approved art: the
// head and the top of the bandana on a navy plate, no lettering, no wheel, no other picture.

const sha256 = (path: string) => createHash("sha256").update(read(path)).digest("hex");

/** The variant files and the size each one has. Changing one means looking at it again. */
const FACE_FILES = [
  ["docs/images/dimkube-mascote-rosto.png", 512],
  ["src/assets/mascot-face.png", 256],
  ["public/favicon.png", 64],
  ["src-tauri/icons/32x32.png", 32],
  ["src-tauri/icons/Square30x30Logo.png", 30],
  ["src-tauri/icons/Square44x44Logo.png", 44],
] as const;

/**
 * SHA-256 of what was looked at on 17/11/2026: the badge shows the face and nothing else (no "KUBE"
 * lettering, no Kubernetes wheel), at 512, 256, 64, 44, 32 and 30 px, and in the .ico at 16, 24, 32 and 48.
 * A new hash here is a new image: look at it first, then record that it was checked.
 */
const REVIEWED: Record<string, string> = {
  "docs/images/dimkube-mascote-rosto.png":
    "4151b1ab87454e289ba68d1e8228325a332d239f88d30df58b0c4b662f545c78",
  "src/assets/mascot-face.png": "df4784c0d7f322034fe19be8e006268335f387c890e749a58f56a56d28d4b186",
  "public/favicon.png": "f432ff0339409c730046708162580587cf48242d071420474bc13c0344aa4c6c",
  "src-tauri/icons/32x32.png": "2e47b8ed735ea410618e67e1e2776ce511e1dc8b7a965c4bd71f48cb7e3754ca",
  "src-tauri/icons/Square30x30Logo.png":
    "c6d54c192cf0a23bb8ff068c2714a212dd74b83c94ab21ab49d07411ef3dd02f",
  "src-tauri/icons/Square44x44Logo.png":
    "84511f1e323b70d5194c471054d968b2905ff1f2ac384340fdcf6eb06bf61f23",
  // The approved full art, which the variant is cut from, stays as it was.
  "docs/images/dimkube-mascote.png":
    "cac8a306f5bd8ce594356034738881b5a95f3b88117d14e50cfd0fc86f923f1b",
  "src/assets/mascot.png": "4ec46e687d2dc7ba4f40b113ebf6903d35a626cfe647639ca20955854ae09cb8",
};

test("the face-only variant exists at every size of 48 px or less the app shows, with alpha", () => {
  for (const [path, size] of FACE_FILES) {
    const found = png(path);
    assert.deepEqual([found.width, found.height], [size, size], path);
    assert.equal(found.colorType, 6, `${path} perdeu o canal alfa`);
  }
  assert.ok(statSync("src/assets/mascot-face.png").size < 200 * 1024);
  assert.ok(statSync("docs/images/dimkube-mascote-rosto.png").size < 1024 * 1024);
});

test("every image of the mascot is the one that was looked at (no logo, no lettering), and the full art is unchanged", () => {
  for (const [path, hash] of Object.entries(REVIEWED)) {
    assert.equal(sha256(path), hash, `${path} mudou: confira a imagem de novo`);
  }
});

test("the .ico takes its frames of 48 px or less from the variant and keeps the full art for the large ones", () => {
  const ico = read("src-tauri/icons/icon.ico");
  const count = ico.readUInt16LE(4);
  const frames = Array.from({ length: count }, (_, index) => {
    const at = 6 + index * 16;
    const width = ico[at] || 256;
    const length = ico.readUInt32LE(at + 8);
    const offset = ico.readUInt32LE(at + 12);
    return { width, blob: ico.subarray(offset, offset + length) };
  });
  assert.deepEqual(
    frames.map((frame) => frame.width),
    [16, 24, 32, 48, 64, 256],
  );
  for (const frame of frames) {
    assert.equal(frame.blob.subarray(1, 4).toString("latin1"), "PNG", "quadro em PNG");
    assert.equal(frame.blob.readUInt32BE(16), frame.width, "a largura do quadro é a anunciada");
    assert.equal(frame.blob.readUInt32BE(20), frame.width);
  }
  // The 32 px frame is byte for byte the 32x32.png of the bundle: one picture, two places.
  assert.deepEqual(
    frames.find((frame) => frame.width === 32)!.blob,
    read("src-tauri/icons/32x32.png"),
  );
  // Frames above 48 px are not the badge: they are the full art (they differ from every badge file).
  const badge = new Set(FACE_FILES.map(([path]) => sha256(path)));
  for (const frame of frames.filter((item) => item.width > 48)) {
    assert.ok(
      !badge.has(createHash("sha256").update(frame.blob).digest("hex")),
      `quadro ${frame.width} deveria ser a arte completa`,
    );
  }
});

test("the interface picks the variant by size: face at 48 px or less, full art above", () => {
  const source = read("src/components/Mascot.tsx").toString("utf8");
  assert.match(source, /export const FACE_MAX_SIZE = 48;/);
  assert.match(source, /size <= FACE_MAX_SIZE \? face : mascot/);
  assert.match(source, /import face from "\.\.\/assets\/mascot-face\.png";/);
  const sidebar = read("src/components/Sidebar.tsx").toString("utf8");
  assert.match(sidebar, /<Mascot size=\{36\}/, "a barra lateral usa 36 px: a variante só-rosto");
  // The favicon of the page is the badge too (it is shown at 16 to 32 px).
  assert.equal(sha256("public/favicon.png"), REVIEWED["public/favicon.png"]);
});

test("the generator of the variant reads only the original and writes only the files above", () => {
  const script = read("scripts/brand/make-face-icons.ps1").toString("utf8");
  assert.match(script, /docs\/images\/dimkube-mascote\.png/);
  assert.doesNotMatch(
    script,
    /https?:\/\/|Invoke-WebRequest|Invoke-RestMethod|curl|wget/i,
    "sem rede",
  );
  for (const [path] of FACE_FILES) assert.ok(script.includes(path), `${path} falta no gerador`);
  assert.ok(script.includes("src-tauri/icons/icon.ico"));
});
