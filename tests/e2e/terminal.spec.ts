import { expect, test, type Page } from "@playwright/test";

type Proof = {
  inputs: string[];
  sizes: { cols: number; rows: number }[];
  lastSize: () => { cols: number; rows: number };
  replay: () => Promise<void>;
  write: (text: string) => void;
  lines: () => string[];
  pageKeys: string[];
};
type ProofWindow = Window & { __proof: Proof };

const open = async (page: Page) => {
  await page.goto("/tests/fixtures/terminal-proof.html");
  await page.waitForFunction(() => Boolean((window as unknown as ProofWindow).__proof));
};
const lines = (page: Page) =>
  page.evaluate(() =>
    (window as unknown as ProofWindow).__proof.lines().filter((line) => line.length > 0),
  );
const inputs = (page: Page) =>
  page.evaluate(() => (window as unknown as ProofWindow).__proof.inputs.slice());

test("terminal emulator: draws a real ConPTY session, answers its query, sends keys and Ctrl+C, and follows the size", async ({
  page,
}) => {
  await open(page);

  // The session captured from the real ConPTY: its own query, text, colour, an interrupt.
  await page.evaluate(() => (window as unknown as ProofWindow).__proof.replay());
  await expect.poll(() => lines(page)).toContain("got:hello world");
  const shown = await lines(page);
  expect(shown).toEqual(
    expect.arrayContaining(["READY", "red done", "got:hello world", "interrupted", "size=80x24"]),
  );
  // Escape sequences were interpreted, never shown as text.
  expect(shown.join("\n")).not.toContain("[31m");
  expect(shown.join("\n")).not.toContain("\u001b");
  // The red word really is red: the emulator drew colour, not just text.
  await expect(page.locator(".xterm-fg-1", { hasText: "red" }).first()).toBeVisible();

  // ConPTY asked where the cursor is (ESC [ 6 n) and the emulator answered, which is what lets
  // the program start; the answer goes to the program like any other keystroke.
  const first = await inputs(page);
  expect(first.length).toBeGreaterThan(0);
  expect(first[0]).toMatch(/^\u001b\[\d+;\d+R$/);

  // Typing: letters, Enter, Ctrl+C and the arrows reach the program as a terminal sends them.
  await page.getByLabel("Terminal de prova").first().click();
  await page.keyboard.type("kubectl get pods");
  await page.keyboard.press("Enter");
  await page.keyboard.press("Control+C");
  await page.keyboard.press("ArrowUp");
  const typed = (await inputs(page)).slice(first.length).join("");
  // ConPTY turned focus reporting on (`?1004h` is in the capture), so clicking the terminal first
  // reports the focus (`ESC [ I`), as a real terminal does.
  expect(typed).toBe("\u001b[Ikubectl get pods\r\u0003\u001b[A");
  await page.mouse.move(700, 600);
  await page.screenshot({ path: "test-results/m08-01-emulador.png" });

  // Resizing the area resizes the terminal and the program is told the new size.
  const before = await page.evaluate(
    () => (window as unknown as ProofWindow).__proof.lastSize() ?? null,
  );
  expect(before).not.toBeNull();
  await page.evaluate(() => {
    const host = document.getElementById("host") as HTMLElement;
    host.style.width = "900px";
    host.style.height = "480px";
  });
  await expect
    .poll(() => page.evaluate(() => (window as unknown as ProofWindow).__proof.lastSize()))
    .not.toEqual(before);
  const after = await page.evaluate(
    () => (window as unknown as ProofWindow).__proof.lastSize() as { cols: number; rows: number },
  );
  expect(after.cols).toBeGreaterThan((before as { cols: number }).cols);
  expect(after.rows).toBeGreaterThan((before as { rows: number }).rows);
  await page.mouse.move(700, 700);
  await page.screenshot({ path: "test-results/m08-01-emulador-redimensionado.png" });
});

test("terminal emulator: a program cannot reach the clipboard, the window or the page through escape sequences", async ({
  page,
}) => {
  await open(page);
  const spies = await page.evaluate(() => {
    const calls: string[] = [];
    const win = window as unknown as { __calls: string[] };
    win.__calls = calls;
    if (navigator.clipboard) {
      navigator.clipboard.writeText = async (value: string) => {
        calls.push(`writeText:${value}`);
      };
    }
    const copy = document.execCommand.bind(document);
    document.execCommand = (command: string, ...rest: [boolean?, string?]) => {
      calls.push(`exec:${command}`);
      return copy(command, ...rest);
    };
    window.open = () => {
      calls.push("open");
      return null;
    };
    // xterm asks with confirm() before it opens an OSC 8 link, unless the app handles links.
    window.confirm = () => {
      calls.push("confirm");
      return true;
    };
    return { title: document.title, href: location.href };
  });
  const sizeBefore = await page.evaluate(() =>
    (window as unknown as ProofWindow).__proof.lastSize(),
  );
  // OSC 52 (set the clipboard), OSC 0 and 2 (title), CSI 8 t (resize the window), CSI 22 t (push
  // the title), a hyperlink (OSC 8), a bell and a request for the title back (CSI 21 t).
  await page.evaluate(() =>
    (window as unknown as ProofWindow).__proof.write(
      "\u001b]52;c;c2VjcmV0\u0007\u001b]0;pwned\u0007\u001b]2;pwned\u0007\u001b[8;50;200t" +
        "\u001b[22;0t\u001b[21t\u001b]8;;https://evil.invalid\u0007link\u001b]8;;\u0007 plain\u0007\r\n",
    ),
  );
  await expect.poll(() => lines(page)).toContain("link plain");
  // The hyperlink is not just absent from the DOM; clicking it does nothing.
  const link = page.locator(".xterm-rows span", { hasText: /^link$/ }).first();
  const box = (await link.boundingBox())!;
  // The screen layer sits over the rows and takes the pointer, as it does for a person.
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
  expect(await page.title()).toBe(spies.title);
  expect(page.url()).toBe(spies.href);
  expect(await page.evaluate(() => (window as unknown as { __calls: string[] }).__calls)).toEqual(
    [],
  );
  expect(await page.evaluate(() => (window as unknown as ProofWindow).__proof.lastSize())).toEqual(
    sizeBefore,
  );
  // The program cannot make the emulator answer with its title or window state either.
  expect(await inputs(page)).toEqual([]);
  await expect(page.locator("a[href]")).toHaveCount(0);
});

test("terminal emulator: a key that leads out of the terminal goes to the page, not to the program", async ({
  page,
}) => {
  await open(page);
  await page.locator("#host").click();
  const before = (await inputs(page)).length;
  await page.keyboard.press("Control+PageDown");
  await page.keyboard.type("ok");
  // The program got "ok" and nothing for Ctrl+PageDown (no escape sequence, no stray byte) ...
  await expect.poll(async () => (await inputs(page)).slice(before)).toEqual(["o", "k"]);
  // ... and the page saw the key, so a shortcut can take the person out of the terminal.
  const seen = await page.evaluate(() => (window as unknown as ProofWindow).__proof.pageKeys);
  expect(seen).toContain("PageDown");
});

// With the real emulator, Ctrl+V pastes instead of typing ^V. On macOS the system pastes with
// Command+V, and the other paste keys do not exist there.
const MAC = process.platform === "darwin";
const PASTE = "ControlOrMeta+V";
const pasteFrom = async (page: Page, text: string) => {
  await page.evaluate((value) => navigator.clipboard.writeText(value), text);
};

for (const mode of ["", "?screenreader=1"]) {
  test(`terminal emulator${mode ? " (screen reader mode)" : ""}: Ctrl+V, Ctrl+Shift+V and Shift+Insert paste, Ctrl+Q types ^V and no paste sends ^V`, async ({
    page,
    context,
  }) => {
    await context.grantPermissions(["clipboard-read", "clipboard-write"]);
    await page.goto(`/tests/fixtures/terminal-proof.html${mode}`);
    await page.waitForFunction(() => Boolean((window as unknown as ProofWindow).__proof));
    await page.locator("#host").click();
    // Whatever the emulator sent while opening (focus report, its own answers) is not the test.
    const before = (await inputs(page)).length;
    const sent = async () => (await inputs(page)).slice(before).join("");

    await pasteFrom(page, "kubectl get pods -A");
    await page.keyboard.press(PASTE);
    await expect.poll(sent).toBe("kubectl get pods -A");
    // No ^V on the way: the text is there and the control character is not.
    expect(await sent()).not.toContain("\u0016");

    if (!MAC) {
      await page.keyboard.press("Control+Shift+V");
      await expect.poll(sent).toBe("kubectl get pods -Akubectl get pods -A");
      await page.keyboard.press("Shift+Insert");
      await expect.poll(sent).toBe("kubectl get pods -A".repeat(3));
      expect(await sent()).not.toContain("\u0016");
    }

    // A line break in the paste is a Return, as the emulator sends it.
    const start = (await sent()).length;
    await pasteFrom(page, "a\nb");
    await page.keyboard.press(PASTE);
    await expect.poll(async () => (await sent()).slice(start)).toBe("a\rb");

    // The ways to get ^V and ^Q: Ctrl+Q and Ctrl+Shift+Q. Nothing else types them.
    const mark = (await sent()).length;
    await page.keyboard.press("Control+Q");
    await expect.poll(async () => (await sent()).slice(mark)).toBe("\u0016");
    await page.keyboard.press("Control+Shift+Q");
    await expect.poll(async () => (await sent()).slice(mark)).toBe("\u0016\u0011");
    // The page saw neither as a paste: the text did not change.
    await page.keyboard.press("Control+C");
    await expect.poll(async () => (await sent()).slice(mark)).toBe("\u0016\u0011\u0003");
    await page.screenshot({ path: `test-results/mel-02-colar${mode ? "-leitor" : ""}.png` });
  });
}

test("terminal emulator: a large paste with Ctrl+V reaches the program whole and in order", async ({
  page,
  context,
}) => {
  await context.grantPermissions(["clipboard-read", "clipboard-write"]);
  await open(page);
  await page.locator("#host").click();
  const before = (await inputs(page)).length;
  const big = Array.from({ length: 4000 }, (_, i) => `linha-${i}-é€😀`).join("\n");
  await pasteFrom(page, big);
  await page.keyboard.press(PASTE);
  const expected = big.replace(/\r?\n/g, "\r");
  await expect
    .poll(async () => (await inputs(page)).slice(before).join(""), { timeout: 15000 })
    .toBe(expected);
});
