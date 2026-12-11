import { useId, useState } from "react";
import type { ContainerInfo, ResourceRef } from "../types";
import { commandWords } from "../lib/exec-command";
import { rich, useI18n } from "../lib/i18n-context";
import type { MessageKey } from "../lib/i18n";
import { LiveTerminal } from "./LiveTerminal";
import { ScreenReaderOption } from "./ScreenReaderOption";
import { useWriteBlock } from "../lib/write-guard-context";
import { WriteBlockNote, WriteButton } from "./WriteBlock";

const DIRECT = "direct";

const SHELLS: { id: string; label: MessageKey | string }[] = [
  { id: "auto", label: "exec.auto" },
  { id: "sh", label: "/bin/sh" },
  { id: "bash", label: "/bin/bash" },
  { id: "ash", label: "/bin/ash" },
  { id: DIRECT, label: "exec.direct" },
];

/**
 * A shell, or a command run directly, inside a container of the opened Pod. The Pod is checked again
 * right before it opens (it must still be this one, with the container running; an init container
 * only while it runs) and a Pod that is recreated ends the session. A direct command has no shell:
 * the words go to the program one by one, and the screen shows them and asks for a confirmation of
 * exactly what is shown. It is not read-only and the screen says so before anything is started.
 */
export function ContainerTerminal({
  reference,
  containers,
  contextLabel,
}: {
  reference: ResourceRef;
  containers: ContainerInfo[];
  contextLabel: string;
}) {
  const { t, tb } = useI18n();
  const block = useWriteBlock(reference.connectionId);
  const note = useId();
  // Init containers are offered too: the backend lets one in only while it runs.
  const enterable = containers;
  const [container, setContainer] = useState(
    (containers.find((item) => item.kind !== "init") ?? containers[0])?.name ?? "",
  );
  const [shell, setShell] = useState("auto");
  const [program, setProgram] = useState("");
  const [argumentsText, setArgumentsText] = useState("");
  const [confirmed, setConfirmed] = useState<string | null>(null);
  const [binary, setBinary] = useState("");
  const [running, setRunning] = useState<number | null>(null);
  const [count, setCount] = useState(0);
  const [screenReader, setScreenReader] = useState(false);
  if (enterable.length === 0) return null;
  const direct = shell === DIRECT;
  const typed = commandWords(program, argumentsText);
  // The confirmation is for the command as shown, in the container shown: any change asks again.
  const key = JSON.stringify([container, typed.words]);
  const isConfirmed = typed.words !== null && confirmed === key;
  const chosenKind = enterable.find((item) => item.name === container)?.kind;
  const canOpen = container !== "" && (!direct || isConfirmed);

  return (
    <section aria-label={t("exec.title")} className="editor__apply">
      <h2>{t("exec.title")}</h2>
      <p role="note" className="terminal-panel__warning">
        {rich(t("exec.warning"), {
          lead: <strong>{t("exec.warningLead")}</strong>,
          inside: <strong>{t("exec.warningInside")}</strong>,
          code: <code>kubectl exec</code>,
          notReadonly: <strong>{t("exec.warningNotReadonly")}</strong>,
        })}
      </p>
      <WriteBlockNote block={block} id={note} />
      <ScreenReaderOption checked={screenReader} onChange={setScreenReader} />
      {running === null && (
        <div role="group" aria-label={t("quick.podGroup")} className="terminal-panel__quick">
          <p className="terminal-panel__path">{t("quick.podHelp")}</p>
          {enterable.map((item) => (
            <WriteButton
              key={item.name}
              block={block}
              noteId={note}
              className="btn btn--primary"
              onClick={() => {
                // Already pointed: this container, the automatic shell, nothing typed.
                setContainer(item.name);
                setShell("auto");
                setConfirmed(null);
                setRunning(count + 1);
                setCount(count + 1);
              }}
            >
              {item.kind === "container"
                ? t("quick.podOpen", { container: item.name })
                : t("quick.podOpenKind", {
                    container: item.name,
                    kind: item.kind === "init" ? t("exec.kindInit") : t("exec.kindEphemeral"),
                  })}
            </WriteButton>
          ))}
        </div>
      )}
      {running === null ? (
        <form
          className="terminal-panel__form"
          onSubmit={(event) => {
            event.preventDefault();
            if (!canOpen || block !== null) return;
            setConfirmed(null);
            setRunning(count + 1);
            setCount(count + 1);
          }}
        >
          <label>
            {t("exec.container")}
            <select
              aria-label={t("exec.container")}
              value={container}
              onChange={(event) => setContainer(event.target.value)}
            >
              {enterable.map((item) => (
                <option key={item.name} value={item.name}>
                  {item.name}
                  {item.kind === "ephemeral" ? ` (${t("exec.kindEphemeral")})` : ""}
                  {item.kind === "init" ? ` (${t("exec.kindInit")})` : ""}
                </option>
              ))}
            </select>
          </label>
          <label>
            {t("exec.shell")}
            <select
              aria-label={t("exec.shell")}
              value={shell}
              onChange={(event) => setShell(event.target.value)}
            >
              {SHELLS.map((item) => (
                <option key={item.id} value={item.id}>
                  {item.label.startsWith("exec.") ? t(item.label as MessageKey) : item.label}
                </option>
              ))}
            </select>
          </label>
          {chosenKind === "init" && (
            <p role="note" className="terminal-panel__path">
              {t("exec.initNote")}
            </p>
          )}
          {direct && (
            <fieldset className="terminal-panel__command">
              <legend>{t("exec.directLegend")}</legend>
              <p className="terminal-panel__path">
                {rich(t("exec.directHelp"), {
                  vars: (
                    <>
                      <code>$VAR</code>, <code>*</code>, <code>;</code>, <code>&amp;&amp;</code>,{" "}
                      <code>|</code> {t("exec.and")} <code>&gt;</code>
                    </>
                  ),
                })}
              </p>
              <label>
                {t("exec.program")}
                <input
                  aria-label={t("exec.program")}
                  value={program}
                  placeholder={t("exec.programHint")}
                  autoComplete="off"
                  spellCheck={false}
                  onChange={(event) => setProgram(event.target.value)}
                />
              </label>
              <label>
                {t("exec.arguments")}
                <input
                  aria-label={t("exec.arguments")}
                  value={argumentsText}
                  placeholder={"-la '/var/log/my dir'"}
                  autoComplete="off"
                  spellCheck={false}
                  onChange={(event) => setArgumentsText(event.target.value)}
                />
              </label>
              {typed.error !== null && program.trim() !== "" && (
                <p role="alert">{tb(typed.error)}</p>
              )}
              {typed.words !== null && (
                <>
                  <p>{t("exec.willRun")}</p>
                  <ol aria-label={t("exec.words")} className="terminal-panel__words">
                    {typed.words.map((word, index) => (
                      <li key={index}>
                        <code>{word === "" ? t("exec.empty") : word}</code>
                      </li>
                    ))}
                  </ol>
                  <label>
                    <input
                      type="checkbox"
                      checked={isConfirmed}
                      onChange={(event) => setConfirmed(event.target.checked ? key : null)}
                    />
                    {t("exec.confirm", { container })}
                  </label>
                </>
              )}
            </fieldset>
          )}
          <label>
            {t("exec.kubectlPath")}
            <input
              aria-label={t("exec.kubectlPathShort")}
              value={binary}
              placeholder={t("exec.kubectlHint")}
              autoComplete="off"
              spellCheck={false}
              onChange={(event) => setBinary(event.target.value)}
            />
          </label>
          <WriteButton
            type="submit"
            block={block}
            noteId={note}
            className="btn btn--primary"
            disabled={!canOpen}
          >
            {t("exec.open")}
          </WriteButton>
        </form>
      ) : (
        <>
          <div className="editor__actions">
            <p>
              <code>{reference.namespace ?? "cluster"}</code> / <strong>{reference.name}</strong> ·{" "}
              <code>{container}</code> · {contextLabel}
            </p>
            {direct && (
              <p>
                {t("exec.directLabel")} <code>{typed.words?.join(" ")}</code>
              </p>
            )}
            <button type="button" className="btn" onClick={() => setRunning(null)}>
              {t("exec.close")}
            </button>
          </div>
          <LiveTerminal
            key={running}
            target={{
              kind: "container",
              reference,
              container,
              shell,
              command: direct ? typed.words : null,
              binaryPath: binary.trim() || null,
            }}
            label={t("exec.terminalOf", { container })}
            screenReader={screenReader}
          />
        </>
      )}
    </section>
  );
}
