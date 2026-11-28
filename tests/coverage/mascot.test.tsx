// @vitest-environment jsdom
import { cleanup, render } from "@testing-library/react";
import { afterEach, expect, it } from "vitest";
import { Mascot } from "../../src/components/Mascot";

afterEach(cleanup);

it("is decoration: no text for assistive technology, not focusable, not draggable", () => {
  const { container } = render(<Mascot size={36} className="sidebar__mascot" />);
  const image = container.querySelector("img")!;
  expect(image.getAttribute("alt")).toBe("");
  expect(image.getAttribute("aria-hidden")).toBe("true");
  expect(image.getAttribute("draggable")).toBe("false");
  expect(image.tabIndex).toBe(-1);
  expect(image.className).toBe("mascot sidebar__mascot");
  expect(image.getAttribute("width")).toBe("36");
  expect(image.getAttribute("height")).toBe("36");
  expect(image.getAttribute("src")).toContain("mascot");
});

it("takes no extra class by default and carries no text", () => {
  const { container } = render(<Mascot size={160} />);
  expect(container.querySelector("img")!.className).toBe("mascot");
  expect(container.textContent).toBe("");
});
