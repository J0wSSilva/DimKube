/**
 * Puts a text on the clipboard. The asynchronous API is used when the webview offers it; when it is
 * missing or refuses, a hidden field and the copy command do the same, and the focus goes back to
 * where it was. It rejects when neither works, so the caller can say so instead of claiming a copy.
 */
export async function writeClipboard(text: string): Promise<void> {
  if (typeof navigator !== "undefined" && navigator.clipboard?.writeText) {
    try {
      await navigator.clipboard.writeText(text);
      return;
    } catch {
      // fall through to the copy command
    }
  }
  const previous = document.activeElement instanceof HTMLElement ? document.activeElement : null;
  const field = document.createElement("textarea");
  field.value = text;
  field.setAttribute("readonly", "");
  field.setAttribute("aria-hidden", "true");
  field.style.position = "fixed";
  field.style.opacity = "0";
  field.style.pointerEvents = "none";
  document.body.appendChild(field);
  field.select();
  let copied = false;
  try {
    copied = document.execCommand("copy");
  } finally {
    field.remove();
    previous?.focus();
  }
  if (!copied) throw new Error("clipboard unavailable");
}
