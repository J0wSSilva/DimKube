import { useEffect, useId, useRef, useState } from "react";
import { MAX_EDIT_BYTES, editBytes } from "../lib/edit-contract";
import { invokeCommand } from "../lib/ipc";
import type { ApplyOutcome, ConnectionInfo, CreateReview, CreateTarget } from "../types";
import { ReviewView } from "./ReviewView";
import { WriteFlow } from "./WriteFlow";
import { htmlLang } from "../lib/i18n";
import { rich, useI18n, type Said } from "../lib/i18n-context";
import { useBlockOf } from "../lib/write-guard-context";
import { WriteBlockNote } from "./WriteBlock";
import type { Translate } from "../lib/i18n";

/** Waits for a pause in typing before asking the backend to review. */
const REVIEW_DELAY_MS = 300;

/** The example the "insert example" button writes: the names in it follow the language. */
const sample = (t: Translate) => `apiVersion: v1
kind: ConfigMap
metadata:
  name: ${t("cr.sampleName")}
data:
  ${t("cr.sampleKey")}: ${t("cr.sampleValue")}
`;

function describeTarget(target: CreateTarget): string {
  return `${target.kind} ${target.name}`;
}

/**
 * Creates a new object from a YAML text: the type comes from `apiVersion` and `kind`, the name
 * from `metadata.name` and the namespace from the YAML or from the namespace that is open. The
 * text is reviewed here (nothing is sent), the server validates it (dry-run), and only after a
 * confirmation that names the context, the type, the name and the namespace the object is
 * created. An object that already exists is refused and never overwritten. The text lives only in
 * this component and a Secret's values never appear in the review or in an answer.
 */
export function CreateResource({
  connections,
  labels,
  preferred,
  namespace,
}: {
  connections: ConnectionInfo[];
  labels: Record<string, string>;
  /** The connection to start from, if it is usable. */
  preferred: string | null;
  /** The namespace open in the sidebar; null means all namespaces. */
  namespace: string | null;
}) {
  const { t, say, language } = useI18n();
  const usable = connections.filter((row) => row.trusted && !row.error);
  const [selected, setSelected] = useState("");
  const connectionId = usable.some((row) => row.id === selected)
    ? selected
    : usable.some((row) => row.id === preferred)
      ? (preferred as string)
      : (usable[0]?.id ?? "");
  const [busy, setBusy] = useState(false);
  const [text, setText] = useState("");
  const [review, setReview] = useState<CreateReview | null>(null);
  const [failure, setFailure] = useState<Said | null>(null);
  const [created, setCreated] = useState<{ outcome: ApplyOutcome; at: number } | null>(null);
  const field = useRef<HTMLTextAreaElement | null>(null);
  const sequence = useRef(0);
  const hint = useId();
  const oversize = editBytes(text) > MAX_EDIT_BYTES;
  const empty = text.trim() === "";
  const contextLabel = labels[connectionId] ?? connectionId;
  const blockOf = useBlockOf();
  const block = blockOf(connectionId);
  const note = useId();

  useEffect(() => {
    const mine = ++sequence.current;
    setFailure(null);
    if (empty || oversize) {
      setReview(null);
      return;
    }
    const timer = setTimeout(() => {
      invokeCommand("review_create", { namespace, yaml: text })
        .then((next) => {
          if (sequence.current === mine) setReview(next);
        })
        .catch((error: unknown) => {
          if (sequence.current !== mine) return;
          setReview(null);
          setFailure(typeof error === "string" ? error : { key: "re.reviewFailed" });
        });
    }, REVIEW_DELAY_MS);
    return () => clearTimeout(timer);
  }, [text, namespace, empty, oversize]);
  useEffect(
    () => () => {
      sequence.current++;
    },
    [],
  );

  function goTo(line: number, column: number | null) {
    const area = field.current;
    if (!area) return;
    let offset = 0;
    const lines = text.split("\n");
    for (let index = 0; index < Math.min(line - 1, lines.length); index++) {
      offset += lines[index].length + 1;
    }
    const at = Math.min(offset + Math.max((column ?? 1) - 1, 0), text.length);
    area.focus();
    area.setSelectionRange(at, at);
  }

  if (usable.length === 0) {
    return (
      <section aria-label={t("tabs.create")} className="editor">
        <p role="status">{t("cr.noConnection")}</p>
      </section>
    );
  }

  const errors = review?.issues.filter((issue) => issue.severity === "error") ?? [];
  const fields = review?.changes.filter((change) => !change.ignored).length ?? 0;
  const status: Said = oversize
    ? { key: "re.oversize" }
    : empty
      ? { key: "cr.write" }
      : failure
        ? failure
        : !review
          ? { key: "re.reviewing" }
          : !review.valid
            ? { key: "re.errors", params: { count: errors.length } }
            : {
                key: "cr.valid",
                params: {
                  target: review.target ? describeTarget(review.target) : t("cr.theResource"),
                  count: fields,
                  plus: review.changesTruncated ? "+" : "",
                },
              };

  return (
    <section aria-label={t("tabs.create")} className="editor">
      <h2>{t("tabs.create")}</h2>
      <p id={hint}>
        {rich(t("cr.hint"), {
          apiVersion: <code>apiVersion</code>,
          kind: <code>kind</code>,
          name: <code>metadata.name</code>,
        })}
      </p>
      <label className="editor__check">
        {t("rd.context")}{" "}
        <select
          aria-label={t("cr.contextLabel")}
          value={connectionId}
          disabled={busy}
          onChange={(event) => setSelected(event.target.value)}
        >
          {usable.map((row) => (
            <option key={row.id} value={row.id}>
              {labels[row.id] ?? row.id}
              {blockOf(row.id) ? ` (${t("guard.optionBlocked")})` : ""}
            </option>
          ))}
        </select>
      </label>
      <WriteBlockNote block={block} id={note} />
      <p>
        {t("cr.openNamespace")} <strong>{namespace ?? t("cr.allNamespaces")}</strong>
      </p>
      {created?.outcome.target && created.outcome.created && (
        <p role="status" className="editor__issue">
          {rich(t("cr.created"), {
            apiVersion: <code>{created.outcome.target.apiVersion}</code>,
            target: describeTarget(created.outcome.target),
            namespace: created.outcome.target.namespace ?? "cluster",
            uid: <code>{created.outcome.created.uid}</code>,
            version: created.outcome.resourceVersion
              ? t("cr.createdVersion", { version: created.outcome.resourceVersion })
              : "",
            time: new Date(created.at).toLocaleTimeString(htmlLang(language)),
          })}
        </p>
      )}
      <textarea
        ref={field}
        className="editor__text"
        aria-label={t("cr.yamlLabel")}
        aria-describedby={hint}
        aria-invalid={review ? !review.valid : undefined}
        spellCheck={false}
        autoCapitalize="off"
        autoComplete="off"
        autoCorrect="off"
        placeholder={sample(t)}
        value={text}
        readOnly={busy}
        onChange={(event) => setText(event.target.value)}
        rows={18}
      />
      <p role="status" className="editor__status">
        {say(status)}
      </p>
      {review && (
        <ReviewView
          review={review}
          onGoTo={goTo}
          issuesLabel={t("re.issues")}
          changesLabel={t("cr.changesLabel")}
        />
      )}
      {review?.valid && review.target && !oversize && (
        <WriteFlow
          connectionId={connectionId}
          noteId={note}
          labels={{
            section: "cr.section",
            heading: "cr.heading",
            open: "cr.open",
            group: "cr.group",
            confirm: "cr.heading",
          }}
          intro={
            <>{rich(t("cr.intro"), { post: <code>POST</code>, manager: <code>dimkube</code> })}</>
          }
          run={(dryRun) =>
            invokeCommand("create_resource", { connectionId, namespace, yaml: text, dryRun })
          }
          describe={(checked) => {
            // A custom resource's scope is only known to the server: its answer names the target.
            const target = checked?.target ?? review.target!;
            return {
              title: (
                <>{rich(t("cr.title"), { target: <strong>{describeTarget(target)}</strong> })}</>
              ),
              rows: [
                [t("rd.context"), contextLabel],
                [t("rd.colType"), <code>{target.apiVersion}</code>],
                [t("rd.name"), <strong>{target.name}</strong>],
                [t("rd.namespace"), target.namespace ?? "cluster"],
              ],
            };
          }}
          inputs={[text, `${connectionId}\u0000${namespace ?? ""}`]}
          canTakeOver={false}
          onBusy={setBusy}
          onApplied={(outcome) => {
            setCreated({ outcome, at: Date.now() });
            setText("");
            setReview(null);
          }}
        />
      )}
      <div className="editor__actions">
        <button
          type="button"
          className="btn"
          disabled={!empty || busy}
          onClick={() => setText(sample(t))}
        >
          {t("cr.insertSample")}
        </button>
        <button type="button" className="btn" disabled={empty || busy} onClick={() => setText("")}>
          {t("cr.clear")}
        </button>
      </div>
    </section>
  );
}
