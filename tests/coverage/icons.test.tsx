// @vitest-environment jsdom
// The Icon component and the places that draw it. Every icon is
// decoration beside words or inside a control that has its own name; none stands alone, none takes
// focus, none has a colour of its own.
import { fireEvent, render, screen, within } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import { ColumnMenu } from "../../src/components/ColumnMenu";
import { ContextErrorNotice } from "../../src/components/ContextErrorNotice";
import { DropdownMenu } from "../../src/components/DropdownMenu";
import { Icon } from "../../src/components/Icon";
import { Mascot } from "../../src/components/Mascot";
import { ProtectionBadge } from "../../src/components/ProtectionSection";
import { SplitControls } from "../../src/components/SplitView";
import { StatusBar } from "../../src/components/StatusBar";
import { TabBar } from "../../src/components/TabBar";
import { WriteBlockNote } from "../../src/components/WriteBlock";
import { ICONS, ICON_NAMES, ICON_SIZES } from "../../src/lib/icons";
import { NORMAL } from "../../src/lib/use-protection";

const icons = (root: ParentNode) => [...root.querySelectorAll("svg.icon")];
const names = (root: ParentNode) => icons(root).map((icon) => icon.getAttribute("data-icon"));

/** An icon on the screen is either hidden from the accessibility tree or named, never both and never neither. */
function expectAccessible(root: ParentNode) {
  for (const icon of icons(root)) {
    const hidden = icon.getAttribute("aria-hidden") === "true";
    const named =
      icon.getAttribute("role") === "img" && (icon.getAttribute("aria-label") ?? "") !== "";
    expect(
      hidden !== named,
      `${icon.getAttribute("data-icon")}: oculto ou com nome, não os dois`,
    ).toBe(true);
    expect(icon.getAttribute("focusable")).toBe("false");
    expect(icon.hasAttribute("tabindex")).toBe(false);
  }
}

/** A control that has an icon still has words: its text or an accessible name. */
function expectNamedControls(root: ParentNode) {
  for (const control of root.querySelectorAll("button, summary, a")) {
    if (icons(control).length === 0) continue;
    const text = (control.textContent ?? "").trim();
    const label = control.getAttribute("aria-label") ?? "";
    expect(
      text !== "" || label !== "",
      `controle só com ícone: ${control.outerHTML.slice(0, 100)}`,
    ).toBe(true);
  }
}

it("draws every icon of the set at every size with the stroke, the colour and the box the set defines", () => {
  for (const name of ICON_NAMES) {
    for (const size of ICON_SIZES) {
      const { container, unmount } = render(<Icon name={name} size={size} />);
      const svg = container.querySelector("svg")!;
      expect(svg.getAttribute("width")).toBe(String(size));
      expect(svg.getAttribute("height")).toBe(String(size));
      expect(svg.getAttribute("viewBox")).toBe("0 0 24 24");
      expect(svg.getAttribute("fill")).toBe("none");
      expect(svg.getAttribute("stroke")).toBe("currentColor");
      expect(svg.getAttribute("stroke-width")).toBe("2");
      expect(svg.getAttribute("stroke-linecap")).toBe("round");
      expect(svg.getAttribute("stroke-linejoin")).toBe("round");
      expect(svg.getAttribute("data-icon")).toBe(name);
      expect(svg.children).toHaveLength(ICONS[name].length);
      expectAccessible(container);
      unmount();
    }
  }
});

it("has a default size of 16 px, and a class added to the base class", () => {
  const { container } = render(<Icon name="check" className="extra" />);
  const svg = container.querySelector("svg")!;
  expect(svg.getAttribute("width")).toBe("16");
  expect(svg.getAttribute("class")).toBe("icon extra");
  expect(
    render(<Icon name="check" />)
      .container.querySelector("svg")!
      .getAttribute("class"),
  ).toBe("icon");
});

it("is decoration by default, and with a label it is an image with that name (and no aria-hidden)", () => {
  const decoration = render(<Icon name="warning" />).container.querySelector("svg")!;
  expect(decoration.getAttribute("aria-hidden")).toBe("true");
  expect(decoration.hasAttribute("role")).toBe(false);
  expect(decoration.hasAttribute("aria-label")).toBe(false);

  const named = render(<Icon name="warning" label="Aviso" />);
  const svg = named.container.querySelector("svg")!;
  expect(svg.getAttribute("role")).toBe("img");
  expect(svg.getAttribute("aria-label")).toBe("Aviso");
  expect(svg.hasAttribute("aria-hidden")).toBe(false);
  expect(screen.getByRole("img", { name: "Aviso" })).toBe(svg);

  // An empty label is no name: the icon stays hidden rather than becoming an unnamed image.
  const empty = render(<Icon name="warning" label="" />).container.querySelector("svg")!;
  expect(empty.getAttribute("aria-hidden")).toBe("true");
  expect(empty.hasAttribute("role")).toBe(false);
});

it("draws a dot as a filled circle and everything else as a stroke with no fill of its own", () => {
  const { container } = render(<Icon name="warning" />);
  const dot = container.querySelector("circle")!;
  expect(dot.getAttribute("fill")).toBe("currentColor");
  expect(dot.getAttribute("stroke")).toBe("none");
  const ring = render(<Icon name="info" />).container.querySelector("circle")!;
  expect(ring.hasAttribute("fill")).toBe(false);
  for (const name of ICON_NAMES) {
    const html = render(<Icon name={name} />).container.innerHTML;
    expect(html).not.toMatch(/#[0-9a-f]{3,8}|rgb|hsl/i);
  }
});

it("the tab close button is an icon inside a control that has its name", () => {
  const { container } = render(
    <TabBar
      tabs={[
        { id: "a", label: "Lista" },
        { id: "b", label: "web-1", closable: true },
      ]}
      activeId="a"
      onSelect={vi.fn()}
      onClose={vi.fn()}
    />,
  );
  const close = screen.getByRole("button", { name: "Fechar web-1" });
  expect(close.textContent).toBe("");
  expect(names(close)).toEqual(["close"]);
  expectAccessible(container);
  expectNamedControls(container);
});

it("the split controls have an icon and their words, in both states", () => {
  const start = render(
    <SplitControls
      choices={[]}
      side={null}
      canSplit
      onStart={vi.fn()}
      onPick={vi.fn()}
      onEnd={vi.fn()}
    />,
  );
  expect(names(start.container)).toEqual(["split"]);
  expect(screen.getByRole("button", { name: "Dividir" })).toBeTruthy();
  expectNamedControls(start.container);
  start.unmount();
  const end = render(
    <SplitControls
      choices={[{ id: "b", label: "Aba B" }]}
      side="b"
      canSplit
      onStart={vi.fn()}
      onPick={vi.fn()}
      onEnd={vi.fn()}
    />,
  );
  expect(names(end.container)).toEqual(["close"]);
  expect(within(end.container).getByRole("button").textContent).toMatch(/Desfazer divisão/);
  expectAccessible(end.container);
});

it("the dropdown button draws a chevron beside its summary", () => {
  const { container } = render(
    <DropdownMenu label="Contextos" summary="2 contextos">
      {() => <p>itens</p>}
    </DropdownMenu>,
  );
  const button = screen.getByRole("button", { name: "2 contextos" });
  expect(names(button)).toEqual(["chevron-down"]);
  expect(button.getAttribute("aria-expanded")).toBe("false");
  fireEvent.click(button);
  expect(button.getAttribute("aria-expanded")).toBe("true");
  expectAccessible(container);
  expectNamedControls(container);
});

it("the column menu has its icon in the summary and a named remove button for each label column", () => {
  const { container } = render(
    <ColumnMenu
      columns={[]}
      hidden={[]}
      onChange={vi.fn()}
      labelKeys={["app", "team"]}
      onLabelKeysChange={vi.fn()}
    />,
  );
  const summary = container.querySelector("summary")!;
  expect(names(summary)).toEqual(["columns"]);
  expect(summary.textContent!.trim()).not.toBe("");
  const removers = within(container).getAllByRole("button", { name: /^Remover a coluna/ });
  expect(removers).toHaveLength(2);
  for (const button of removers) expect(names(button)).toEqual(["close"]);
  expectAccessible(container);
  expectNamedControls(container);
});

it("the notices keep their text exactly as the catalog says, with the icon beside it", () => {
  const failure = render(
    <ContextErrorNotice context="dev" message="Sem resposta." kind="failure" />,
  );
  const alert = screen.getByRole("alert");
  expect(names(alert)).toEqual(["warning"]);
  expect(alert.textContent).toBe("Falha em dev: Sem resposta.");
  expect(alert.textContent).not.toMatch(/^\s/);
  failure.unmount();

  const note = render(<WriteBlockNote block={{ mode: "readonly", name: "dev" }} />);
  expect(names(note.container)).toEqual(["lock"]);
  expect(note.container.querySelector("p")!.textContent).toMatch(
    /^Bloqueado: o contexto dev está em somente leitura/,
  );
  note.unmount();
  const gone = render(<WriteBlockNote block={{ mode: "removed", name: "web" }} />);
  expect(names(gone.container)).toEqual(["info"]);
  expectAccessible(gone.container);
});

it("the protection badge draws a lock, an open lock or an eye, always with its words", () => {
  const cases = [
    [{ mode: "protected", remainingSeconds: null }, "lock", "Protegido"],
    [{ mode: "protected", remainingSeconds: 120 }, "unlock", "Protegido, desbloqueado"],
    [{ mode: "readonly", remainingSeconds: null }, "eye", "Somente leitura"],
  ] as const;
  for (const [view, icon, words] of cases) {
    const { container, unmount } = render(<ProtectionBadge view={view} />);
    expect(names(container)).toEqual([icon]);
    expect(container.textContent).toBe(words);
    expectAccessible(container);
    unmount();
  }
  expect(render(<ProtectionBadge view={NORMAL} />).container.innerHTML).toBe("");
});

it("the status bar shows the read-only lock with its words", () => {
  const { container } = render(
    <StatusBar
      total={1}
      connected={1}
      fetchedAt={null}
      now={0}
      deadlineSeconds={30}
      versionUnknown={0}
    />,
  );
  const readonly = container.querySelector(".statusbar__readonly")!;
  expect(names(readonly)).toEqual(["lock"]);
  expect(readonly.textContent!.trim()).not.toBe("");
  expectAccessible(container);
});

it("the mascot is the face-only badge at 48 px or less and the full art above, always decoration", () => {
  const face = render(<Mascot size={36} />).container.querySelector("img")!;
  const small = render(<Mascot size={48} />).container.querySelector("img")!;
  const full = render(<Mascot size={160} />).container.querySelector("img")!;
  expect(face.getAttribute("src")).toMatch(/mascot-face/);
  expect(small.getAttribute("src")).toMatch(/mascot-face/);
  expect(full.getAttribute("src")).not.toMatch(/mascot-face/);
  expect(
    render(<Mascot size={49} />)
      .container.querySelector("img")!
      .getAttribute("src"),
  ).not.toMatch(/mascot-face/);
  for (const image of [face, small, full]) {
    expect(image.getAttribute("alt")).toBe("");
    expect(image.getAttribute("aria-hidden")).toBe("true");
  }
});
