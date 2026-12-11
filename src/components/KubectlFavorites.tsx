import { useState } from "react";
import { expandFavorite, favoriteParameters, quoteLine } from "../lib/kubectl-contract";
import type { KubectlFavorite } from "../types";
import { rich, useI18n, type Said } from "../lib/i18n-context";

/**
 * Favourite commands. A favourite is a list of words in which `${name}` is a parameter: filling
 * it replaces that text inside its word, nothing else, so a value cannot become another word, a
 * pipe or a flag the console would not accept (the backend validates the final words again).
 */
export function KubectlFavorites({
  favorites,
  currentLine,
  onUse,
  onSave,
  onDelete,
}: {
  favorites: KubectlFavorite[];
  /** The words the command line holds now, if it can be saved; `null` when it cannot. */
  currentLine: string[] | null;
  onUse: (line: string) => void;
  onSave: (name: string, args: string[]) => Promise<boolean>;
  onDelete: (id: string) => void;
}) {
  const { t, say } = useI18n();
  const [name, setName] = useState("");
  const [open, setOpen] = useState<string | null>(null);
  const [values, setValues] = useState<Record<string, string>>({});
  const [problem, setProblem] = useState<Said | null>(null);

  function use(favorite: KubectlFavorite) {
    setProblem(null);
    const names = favoriteParameters(favorite.args) ?? [];
    if (names.length > 0) {
      setOpen(open === favorite.id ? null : favorite.id);
      setValues({});
      return;
    }
    fill(favorite.args);
  }

  function fill(words: string[] | null) {
    const line = words === null ? null : quoteLine(words);
    if (line === null) {
      setProblem({ key: "kf.noFit" });
      return;
    }
    onUse(line);
    setOpen(null);
  }

  async function save() {
    setProblem(null);
    if (currentLine === null) {
      setProblem({ key: "kf.typeFirst" });
      return;
    }
    if (await onSave(name, currentLine)) setName("");
  }

  return (
    <section aria-label={t("kf.title")} className="kubectl__favorites">
      <h3>{t("kf.title")}</h3>
      <p>
        {rich(t("kf.help"), {
          name: <code>{"${" + t("kf.paramName") + "}"}</code>,
          example: <code>{"logs ${pod} --tail=${" + t("kf.paramLines") + "}"}</code>,
        })}
      </p>
      {favorites.length === 0 && <p>{t("kf.none")}</p>}
      <ul>
        {favorites.map((favorite) => {
          const names = favoriteParameters(favorite.args) ?? [];
          return (
            <li key={favorite.id}>
              <strong>{favorite.name}</strong>{" "}
              <code>{quoteLine(favorite.args) ?? favorite.args.join(" ")}</code>{" "}
              <button
                type="button"
                className="btn"
                aria-label={t("kf.useNamed", { name: favorite.name })}
                onClick={() => use(favorite)}
              >
                {t("kf.use")}
              </button>{" "}
              <button
                type="button"
                className="btn"
                aria-label={t("kf.removeNamed", { name: favorite.name })}
                onClick={() => onDelete(favorite.id)}
              >
                {t("common.remove")}
              </button>
              {open === favorite.id && (
                <form
                  aria-label={t("kf.parametersOf", { name: favorite.name })}
                  onSubmit={(event) => {
                    event.preventDefault();
                    const words = expandFavorite(favorite.args, values);
                    if (words === null) {
                      setProblem({ key: "kf.fillAll" });
                      return;
                    }
                    fill(words);
                  }}
                >
                  {names.map((parameter) => (
                    <label key={parameter}>
                      {parameter}
                      <input
                        value={values[parameter] ?? ""}
                        maxLength={1024}
                        onChange={(event) =>
                          setValues({ ...values, [parameter]: event.target.value })
                        }
                      />
                    </label>
                  ))}
                  <button type="submit" className="btn">
                    {t("kf.apply")}
                  </button>
                </form>
              )}
            </li>
          );
        })}
      </ul>
      <label>
        {t("kf.name")}
        <input value={name} maxLength={60} onChange={(event) => setName(event.target.value)} />
      </label>
      <button
        type="button"
        className="btn"
        disabled={name.trim() === ""}
        onClick={() => void save()}
      >
        {t("kf.save")}
      </button>
      {problem && <p role="alert">{say(problem)}</p>}
    </section>
  );
}
