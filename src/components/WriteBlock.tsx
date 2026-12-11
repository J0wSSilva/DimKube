import type { ButtonHTMLAttributes } from "react";
import { useI18n } from "../lib/i18n-context";
import type { MessageKey } from "../lib/i18n";
import type { WriteBlock } from "../lib/write-guard";
import { Icon } from "./Icon";

const GUARD_TEXT: Record<WriteBlock["mode"], MessageKey> = {
  protected: "guard.protected",
  readonly: "guard.readonly",
  removed: "guard.removed",
  replaced: "guard.replaced",
};

/**
 * Says, in words, why the writes of a context are off: protected (and how to unlock) or read-only.
 * It is text on the screen, never colour or an icon alone, and the blocked buttons point at it with
 * `aria-describedby`. `names` is for a control that serves several contexts at once.
 */
export function WriteBlockNote({
  block,
  id,
  names,
}: {
  block: WriteBlock | null;
  id?: string;
  names?: string[];
}) {
  const { t } = useI18n();
  if (block === null && (names === undefined || names.length === 0)) return null;
  const text =
    names !== undefined && names.length > 1
      ? t("guard.many", { names: names.join(", ") })
      : block !== null
        ? t(GUARD_TEXT[block.mode], { name: block.name })
        : t("guard.protectedOrReadonly", { name: names![0] });
  return (
    <p role="note" id={id} className="write-block" data-write-block={block?.mode ?? "mixed"}>
      <Icon
        name={block?.mode === "removed" || block?.mode === "replaced" ? "info" : "lock"}
        size={14}
      />
      {text}
    </p>
  );
}

type ButtonProps = Omit<ButtonHTMLAttributes<HTMLButtonElement>, "aria-disabled"> & {
  /** The block of the context this button writes to; `null` is an ordinary button. */
  block: WriteBlock | null;
  /** The id of the `WriteBlockNote` that says why. */
  noteId?: string;
};

/**
 * A button that writes to a context. While the context is blocked it stays in the tab order with
 * `aria-disabled` (so the reason is read when it is focused) and does nothing: no click, Enter,
 * Space or form submit goes through. The backend refuses anyway; this is only the honest screen.
 */
export function WriteButton({
  block,
  noteId,
  onClick,
  type = "button",
  className,
  ...rest
}: ButtonProps) {
  if (block === null) {
    return <button type={type} className={className} onClick={onClick} {...rest} />;
  }
  const { disabled: _disabled, "aria-describedby": describedBy, ...others } = rest;
  void _disabled;
  return (
    <button
      type={type}
      className={className}
      {...others}
      aria-disabled="true"
      aria-describedby={[describedBy, noteId].filter(Boolean).join(" ") || undefined}
      data-write-blocked={block.mode}
      onClick={(event) => event.preventDefault()}
    />
  );
}
