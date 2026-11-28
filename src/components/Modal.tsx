import { useEffect, useId, useRef } from "react";
import type { ReactNode } from "react";
import { useT } from "../lib/i18n-context";
import "./Modal.css";

const FOCUSABLE =
  'a[href], button, input, select, textarea, summary, [tabindex]:not([tabindex="-1"])';

/** What can take focus inside the dialog right now (hidden panels and disabled controls do not). */
function focusables(root: HTMLElement): HTMLElement[] {
  return Array.from(root.querySelectorAll<HTMLElement>(FOCUSABLE)).filter(
    (element) =>
      !element.hasAttribute("disabled") &&
      element.getAttribute("tabindex") !== "-1" &&
      !element.closest("[hidden]") &&
      !element.closest("details:not([open]) > :not(summary)"),
  );
}

type Props = {
  title: string;
  onClose: () => void;
  /** A selector for where focus goes on close when the element that had it is gone. */
  fallbackFocus?: string;
  children: ReactNode;
};

/**
 * A modal dialog: the page behind it is `inert` (the caller sets that), focus is held inside until it
 * closes and then goes back to what had it, and Escape, the close button and a click on the
 * backdrop close it. Whatever it shows is a transient view, never part of the saved session.
 */
export function Modal({ title, onClose, fallbackFocus, children }: Props) {
  const t = useT();
  const titleId = useId();
  const dialog = useRef<HTMLDivElement>(null);
  const pressedOnBackdrop = useRef(false);
  const onCloseRef = useRef(onClose);
  useEffect(() => {
    onCloseRef.current = onClose;
  });
  // What had the focus before the dialog existed. Read while rendering: once the page behind turns
  // `inert` (in the same commit) the browser has already taken the focus off it.
  const openerRef = useRef<HTMLElement | null | undefined>(undefined);
  if (openerRef.current === undefined) {
    openerRef.current =
      document.activeElement instanceof HTMLElement ? document.activeElement : null;
  }

  useEffect(() => {
    const element = dialog.current;
    if (!element) return;
    const opener = openerRef.current;
    element.focus();
    // Whatever tries to take focus out of the dialog (a script, a click on the page) is brought back.
    function keepFocusInside(event: FocusEvent) {
      if (event.target instanceof Node && !element!.contains(event.target)) element!.focus();
    }
    // The keys are read on the document, not on the dialog: when the control that had the focus goes
    // away (a confirmation that was clicked) the focus falls to the page, and Escape must still work.
    // A control that handled the key itself (the capture of a shortcut) calls preventDefault and
    // stops it before it gets here.
    function onKeyDown(event: KeyboardEvent) {
      if (event.key === "Escape" && !event.defaultPrevented) {
        event.preventDefault();
        event.stopPropagation();
        onCloseRef.current();
        return;
      }
      if (event.key !== "Tab") return;
      const list = focusables(element!);
      if (list.length === 0) {
        event.preventDefault();
        return;
      }
      const first = list[0];
      const last = list[list.length - 1];
      const active = document.activeElement;
      const inside = active instanceof Node && element!.contains(active);
      if (!inside) {
        event.preventDefault();
        (event.shiftKey ? last : first).focus();
      } else if (event.shiftKey && (active === first || active === element)) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && active === last) {
        event.preventDefault();
        first.focus();
      }
    }
    document.addEventListener("focusin", keepFocusInside);
    document.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("focusin", keepFocusInside);
      document.removeEventListener("keydown", onKeyDown);
      const back =
        opener && opener.isConnected && opener !== document.body
          ? opener
          : fallbackFocus
            ? document.querySelector<HTMLElement>(fallbackFocus)
            : null;
      back?.focus();
    };
  }, [fallbackFocus]);

  return (
    <div
      className="modal-backdrop"
      onMouseDown={(event) => {
        pressedOnBackdrop.current = event.target === event.currentTarget;
      }}
      onClick={(event) => {
        if (pressedOnBackdrop.current && event.target === event.currentTarget) onClose();
        pressedOnBackdrop.current = false;
      }}
    >
      <div
        className="modal"
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        tabIndex={-1}
        ref={dialog}
      >
        <header className="modal__header">
          <h2 id={titleId}>{title}</h2>
          <button
            type="button"
            className="btn btn--small"
            aria-label={t("modal.close", { title })}
            onClick={onClose}
          >
            {t("modal.closeText")}
          </button>
        </header>
        <div className="modal__body">{children}</div>
      </div>
    </div>
  );
}
