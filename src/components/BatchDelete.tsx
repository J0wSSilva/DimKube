import { useEffect, useId, useRef, useState } from "react";
import { MAX_BATCH, batchPhrase, batchable } from "../lib/batch-contract";
import { invokeCommand } from "../lib/ipc";
import { resourceRowKey, type TableRow } from "../lib/resources";
import type { ApplyState, BatchItem, GitOpsMark, ResourceRef } from "../types";
import { GitOpsBatchNotice } from "./GitOpsNotice";
import { OUTCOME_LABELS } from "./OutcomeBox";
import { rich, useI18n, type Said } from "../lib/i18n-context";
import { blockedNames } from "../lib/write-guard";
import { useBlockOf } from "../lib/write-guard-context";
import { WriteBlockNote, WriteButton } from "./WriteBlock";
import { Icon } from "./Icon";

const POLL_MS = 700;

type Phase = "closed" | "select" | "confirm" | "running" | "done";

/**
 * Deleting several objects of one context. The objects are chosen from the loaded list, the whole
 * list is named and a phrase with its size is typed; then each object is deleted on its own, with
 * the same UID precondition as a single delete, and every item shows its own result. There is no
 * transaction and nothing is undone: an item that failed leaves the ones before it deleted. The
 * batch can be stopped, which ends it before the next item.
 */
export function BatchDelete({
  rows,
  contextLabels,
  onFinished,
}: {
  rows: TableRow[];
  contextLabels: Record<string, string>;
  /** The batch ended: the list should be loaded again. */
  onFinished: () => void;
}) {
  const { t, tb, say, language } = useI18n();
  const blockOf = useBlockOf();
  const note = useId();
  const [phase, setPhase] = useState<Phase>("closed");
  const [connection, setConnection] = useState<string | null>(null);
  const [chosen, setChosen] = useState<string[]>([]);
  const [targets, setTargets] = useState<ResourceRef[]>([]);
  // The marks of those same rows, as the list had them when they were reviewed.
  const [marks, setMarks] = useState<(GitOpsMark[] | undefined)[]>([]);
  const [typed, setTyped] = useState("");
  const [id, setId] = useState<string | null>(null);
  const [results, setResults] = useState<BatchItem[]>([]);
  const [stopping, setStopping] = useState(false);
  const [cancelled, setCancelled] = useState(false);
  const [failure, setFailure] = useState<Said | null>(null);
  const [busy, setBusy] = useState(false);
  const mounted = useRef(true);
  // Set on every mount: a development build mounts, unmounts and mounts again.
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  const candidates = rows.filter((row) => row.reference !== null);
  const connections = [...new Set(candidates.map((row) => row.reference!.connectionId))];
  const active =
    connection && connections.includes(connection) ? connection : (connections[0] ?? null);
  const listed = candidates.filter((row) => row.reference!.connectionId === active);
  // The batch goes to one context at a time: the chosen one decides the block, and the button that
  // opens it is blocked only when every context of the list is.
  const block = blockOf(active);
  const blockedAll = connections.length > 0 && connections.every((id) => blockOf(id) !== null);
  const blockedList = blockedNames(connections, blockOf);
  const contextOf = (connectionId: string) =>
    contextLabels[connectionId] ??
    candidates.find((row) => row.reference!.connectionId === connectionId)?.context ??
    connectionId;

  // Follow the batch until every item has its result.
  useEffect(() => {
    if (phase !== "running" || !id) return;
    let cancel = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let have = 0;
    const tick = async () => {
      try {
        const poll = await invokeCommand("delete_batch_poll", {
          id,
          after: have,
          total: targets.length,
        });
        if (cancel) return;
        have += poll.results.length;
        if (poll.results.length > 0) setResults((previous) => [...previous, ...poll.results]);
        if (poll.cancelled) setCancelled(true);
        if (poll.done) {
          setPhase("done");
          void invokeCommand("delete_batch_release", { id }).catch(() => undefined);
          return;
        }
      } catch (error) {
        if (cancel) return;
        setFailure(typeof error === "string" ? error : { key: "bd.followFailed" });
        setPhase("done");
        return;
      }
      timer = setTimeout(tick, POLL_MS);
    };
    void tick();
    return () => {
      cancel = true;
      clearTimeout(timer);
    };
  }, [phase, id, targets.length]);

  // Leaving while it runs stops it before the next item.
  const live = useRef<{ phase: Phase; id: string | null }>({ phase, id });
  live.current = { phase, id };
  useEffect(
    () => () => {
      const { phase: last, id: batch } = live.current;
      if (last === "running" && batch) {
        void invokeCommand("delete_batch_cancel", { id: batch }).catch(() => undefined);
      }
    },
    [],
  );

  function toggle(key: string) {
    setChosen((previous) =>
      previous.includes(key)
        ? previous.filter((item) => item !== key)
        : previous.length >= MAX_BATCH
          ? previous
          : [...previous, key],
    );
  }

  async function start() {
    if (busy || block !== null) return;
    setBusy(true);
    setFailure(null);
    try {
      const started = await invokeCommand("delete_batch_start", {
        items: targets,
        confirmation: targets.map((target) => target.name),
      });
      if (!mounted.current) return;
      setId(started.id);
      setResults([]);
      setStopping(false);
      setCancelled(false);
      setPhase("running");
    } catch (error) {
      if (!mounted.current) return;
      setFailure(typeof error === "string" ? error : { key: "bd.startFailed" });
    } finally {
      if (mounted.current) setBusy(false);
    }
  }

  function stop() {
    if (!id || stopping) return;
    setStopping(true);
    void invokeCommand("delete_batch_cancel", { id }).catch(() => undefined);
  }

  function close() {
    setPhase("closed");
    setChosen([]);
    setTargets([]);
    setMarks([]);
    setTyped("");
    setId(null);
    setResults([]);
    setFailure(null);
  }

  if (phase === "closed") {
    return (
      <>
        {blockedAll && <WriteBlockNote block={block} names={blockedList} id={note} />}
        <div className="editor__actions">
          <WriteButton
            block={blockedAll ? block : null}
            noteId={note}
            className="btn btn--small"
            disabled={listed.length === 0}
            onClick={() => {
              setChosen([]);
              setPhase("select");
            }}
          >
            <Icon name="trash" size={14} />
            {t("bd.open")}
          </WriteButton>
        </div>
      </>
    );
  }

  const count = (state: ApplyState) =>
    results.filter((item) => item.outcome.state === state).length;
  const pending = targets.length - results.length;

  return (
    <section aria-label={t("bd.label")} className="editor__apply">
      <h2>{t("bd.title")}</h2>
      <p>{t("bd.help")}</p>
      <WriteBlockNote block={block} id={note} />
      {failure && <p role="alert">{say(failure)}</p>}

      {phase === "select" && (
        <>
          {connections.length > 1 && (
            <label>
              {t("rd.context")}{" "}
              <select
                aria-label={t("bd.contextLabel")}
                value={active ?? ""}
                onChange={(event) => {
                  setConnection(event.target.value);
                  setChosen([]);
                }}
              >
                {connections.map((connectionId) => (
                  <option key={connectionId} value={connectionId}>
                    {contextOf(connectionId)}
                    {blockOf(connectionId) ? ` (${t("guard.optionBlocked")})` : ""}
                  </option>
                ))}
              </select>
            </label>
          )}
          <ul aria-label={t("bd.resources")} className="editor__list">
            {listed.map((row) => {
              const reference = row.reference!;
              const key = resourceRowKey(row);
              const allowed = batchable(reference);
              const checked = chosen.includes(key!);
              return (
                <li key={key}>
                  <label className="editor__check">
                    <input
                      type="checkbox"
                      aria-label={t("bd.select", { name: reference.name })}
                      checked={checked}
                      disabled={!allowed || (!checked && chosen.length >= MAX_BATCH)}
                      onChange={() => toggle(key!)}
                    />
                    <code>{reference.namespace ?? "cluster"}</code> /{" "}
                    <strong>{reference.name}</strong>
                    {!allowed && ` (${t("bd.individually")})`}
                  </label>
                </li>
              );
            })}
          </ul>
          <p role="status">{t("bd.selected", { count: chosen.length, max: MAX_BATCH })}</p>
          <div className="editor__actions">
            <WriteButton
              block={block}
              noteId={note}
              className="btn"
              disabled={chosen.length === 0}
              onClick={() => {
                const reviewed = listed.filter((row) => chosen.includes(resourceRowKey(row)!));
                setTargets(reviewed.map((row) => row.reference!));
                setMarks(reviewed.map((row) => row.managedBy));
                setTyped("");
                setPhase("confirm");
              }}
            >
              {t("bd.review")}
            </WriteButton>
            <button type="button" className="btn" onClick={close}>
              {t("common.cancel")}
            </button>
          </div>
        </>
      )}

      {phase === "confirm" && (
        <div role="group" aria-label={t("bd.confirmGroup")} className="editor__confirm">
          <p>
            {rich(t("bd.confirmTitle"), {
              count: <strong>{targets.length}</strong>,
              context: <strong>{contextOf(targets[0].connectionId)}</strong>,
            })}
          </p>
          <ul aria-label={t("bd.willDelete")}>
            {targets.map((target) => (
              <li key={target.uid}>
                <code>{target.resource}</code> {target.namespace ?? "cluster"} /{" "}
                <strong>{target.name}</strong>
              </li>
            ))}
          </ul>
          <GitOpsBatchNotice chosen={marks} />
          <label>
            {rich(t("bd.type"), {
              phrase: <strong>{batchPhrase(targets.length, language)}</strong>,
            })}{" "}
            <input
              type="text"
              aria-label={t("bd.confirmGroup")}
              autoComplete="off"
              spellCheck={false}
              value={typed}
              disabled={busy}
              onChange={(event) => setTyped(event.target.value)}
            />
          </label>
          <div className="editor__actions">
            <WriteButton
              block={block}
              noteId={note}
              className="btn btn--primary"
              disabled={busy || typed !== batchPhrase(targets.length, language)}
              onClick={start}
            >
              {busy ? t("wf.sending") : t("bd.send", { count: targets.length })}
            </WriteButton>
            <button
              type="button"
              className="btn"
              disabled={busy}
              onClick={() => setPhase("select")}
            >
              {t("bd.back")}
            </button>
          </div>
        </div>
      )}

      {(phase === "running" || phase === "done") && (
        <>
          <p role="status">
            {phase === "running"
              ? stopping
                ? t("bd.stopping", { done: results.length, total: targets.length })
                : t("bd.deleting", { done: results.length, total: targets.length })
              : t(cancelled ? "bd.finishedStopped" : "bd.finished", {
                  deleted: count("deleted"),
                  terminating: count("terminating"),
                  skipped: count("skipped"),
                  problems:
                    results.length - count("deleted") - count("terminating") - count("skipped"),
                  total: targets.length,
                })}
          </p>
          <table aria-label={t("bd.results")}>
            <thead>
              <tr>
                <th>{t("bd.resource")}</th>
                <th>{t("bd.result")}</th>
                <th>{t("bd.detail")}</th>
              </tr>
            </thead>
            <tbody>
              {targets.map((target, index) => {
                const item = results[index];
                return (
                  <tr key={target.uid}>
                    <td>
                      <code>{target.resource}</code> {target.namespace ?? "cluster"} /{" "}
                      <strong>{target.name}</strong>
                    </td>
                    <td>{item ? t(OUTCOME_LABELS[item.outcome.state]) : t("bd.waiting")}</td>
                    <td>
                      {item
                        ? tb(item.outcome.message) +
                          (item.outcome.details.length > 0
                            ? " (" +
                              item.outcome.details
                                .map((detail) => detail.field ?? detail.message)
                                .join(", ") +
                              ")"
                            : "")
                        : "—"}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
          {phase === "running" && pending > 0 && (
            <div className="editor__actions">
              <button type="button" className="btn" disabled={stopping} onClick={stop}>
                {stopping ? t("bd.stoppingShort") : t("bd.stop")}
              </button>
            </div>
          )}
          {phase === "done" && (
            <>
              <p role="note">{t("bd.afterNote")}</p>
              <div className="editor__actions">
                <button
                  type="button"
                  className="btn"
                  onClick={() => {
                    onFinished();
                    close();
                  }}
                >
                  {t("bd.refreshClose")}
                </button>
                <button type="button" className="btn" onClick={close}>
                  {t("bd.close")}
                </button>
              </div>
            </>
          )}
        </>
      )}
    </section>
  );
}
