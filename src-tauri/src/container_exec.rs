//! A terminal inside a container: `kubectl exec -it` run in a PTY of the window. The target is fixed
//! by the backend, never by the screen: the Pod is read again and must still be the opened one (same
//! UID), running (an init container: while it runs), not being deleted, with the container running; kubectl gets a private kubeconfig
//! with only the selected context, a scrubbed environment and either a closed list of shells or a
//! command given as separate words (never joined, never read by a shell). The kubeconfig
//! lives as long as the session and is removed with it. What is typed in the container can change
//! the container and, through it, the cluster: this is the explicit exception to the read-only
//! console, and the screen says so.
use super::*;
use kubectl_run::TempKubeconfig;
use pty::{PtyHub, PtyPolicy, PtyRequest};
use resources::ResourceRef;
use std::path::PathBuf;

const NOT_A_POD: &str = "O terminal em container só está disponível para Pods.";
const UNKNOWN_SHELL: &str =
    "Shell desconhecido: escolha automático, sh, bash, ash ou comando direto.";
const COMMAND_WITH_SHELL: &str = "Um comando só vale com a opção de comando direto.";

/// What can run in the container, by id. `auto` uses bash when the image has it and `sh` otherwise,
/// decided inside the container; the others are the plain programs. Absolute paths: the container's
/// own `PATH` is not consulted for the first program.
pub(crate) fn shell_argv(id: &str) -> Option<Vec<String>> {
    let words: &[&str] = match id {
        "auto" => &[
            "/bin/sh",
            "-c",
            "if command -v bash >/dev/null 2>&1; then exec bash -i; else exec sh -i; fi",
        ],
        "sh" => &["/bin/sh"],
        "bash" => &["/bin/bash"],
        "ash" => &["/bin/ash"],
        _ => return None,
    };
    Some(words.iter().map(|word| word.to_string()).collect())
}

fn state_text(status: &Value) -> String {
    let state = status.get("state").and_then(Value::as_object);
    let reason = |kind: &str| {
        state
            .and_then(|state| state.get(kind))
            .and_then(|value| value.get("reason"))
            .and_then(Value::as_str)
            .map(resource_apply::clean)
    };
    if state.is_some_and(|state| state.contains_key("waiting")) {
        reason("waiting").map_or("aguardando".to_string(), |reason| {
            format!("aguardando: {reason}")
        })
    } else if state.is_some_and(|state| state.contains_key("terminated")) {
        reason("terminated").map_or("terminado".to_string(), |reason| {
            format!("terminado: {reason}")
        })
    } else {
        "sem estado".to_string()
    }
}

/// Which list of the Pod declares `container`. Names are unique across the three lists.
#[derive(Clone, Copy, PartialEq)]
enum Role {
    Main,
    Init,
    Ephemeral,
}

fn role_of(pod: &Value, container: &str) -> Option<Role> {
    let declared = |field: &str| {
        pod.pointer(&format!("/spec/{field}"))
            .and_then(Value::as_array)
            .is_some_and(|list| {
                list.iter()
                    .any(|item| item.get("name").and_then(Value::as_str) == Some(container))
            })
    };
    if declared("containers") {
        Some(Role::Main)
    } else if declared("initContainers") {
        Some(Role::Init)
    } else if declared("ephemeralContainers") {
        Some(Role::Ephemeral)
    } else {
        None
    }
}

/// Whether this Pod can be entered through `container`: it is not being deleted, and the container
/// is one of its own and running. A container of the Pod proper needs the Pod to be `Running`; an
/// init container is entered while it runs, which is while the Pod is still `Pending` (or, for an
/// init container that keeps running beside the others, `Running`). One that has finished, or has
/// not started, is said so: there is nothing to enter.
pub(crate) fn check_pod(pod: &Value, container: &str) -> Result<(), String> {
    if pod.pointer("/metadata/deletionTimestamp").is_some() {
        return Err("O Pod está sendo excluído.".into());
    }
    if pod.pointer("/spec/os/name").and_then(Value::as_str) == Some("windows") {
        return Err("Pods Windows não são suportados pelo terminal em container.".into());
    }
    let phase = pod
        .pointer("/status/phase")
        .and_then(Value::as_str)
        .unwrap_or("desconhecida");
    let role = role_of(pod, container);
    let phase_allowed = phase == "Running" || (role == Some(Role::Init) && phase == "Pending");
    if !phase_allowed {
        return Err(format!(
            "O Pod não está em execução (fase {}).",
            resource_apply::clean(phase)
        ));
    }
    let Some(role) = role else {
        return Err("O container não existe neste Pod.".into());
    };
    let list = match role {
        Role::Main => "containerStatuses",
        Role::Init => "initContainerStatuses",
        Role::Ephemeral => "ephemeralContainerStatuses",
    };
    let status = pod
        .pointer(&format!("/status/{list}"))
        .and_then(Value::as_array)
        .into_iter()
        .flatten()
        .find(|status| status.get("name").and_then(Value::as_str) == Some(container));
    let kind = if role == Role::Init {
        "O container de inicialização"
    } else {
        "O container"
    };
    match status {
        Some(status)
            if status
                .pointer("/state/running")
                .is_some_and(|running| !running.is_null()) =>
        {
            Ok(())
        }
        Some(status) => Err(format!(
            "{kind} não está em execução ({}).{}",
            state_text(status),
            if role == Role::Init {
                " Um container de inicialização só aceita terminal enquanto roda."
            } else {
                ""
            }
        )),
        None => Err(format!(
            "{kind} ainda não tem estado: aguarde o Pod iniciar."
        )),
    }
}

const MAX_WORDS: usize = 32;
const MAX_WORD: usize = 1024;
const MAX_COMMAND: usize = 8192;

/// A command run directly in the container, with no shell in between: the words are the arguments
/// of the program, passed one by one after `--`, so nothing in them is expanded, split or joined
/// (`;`, `&&`, `$(…)`, quotes and globs are plain text). The program is a name for the container's
/// own `PATH` or an absolute path in the container. Nothing here is logged.
pub(crate) fn direct_argv(words: &[String]) -> Result<Vec<String>, String> {
    let Some(program) = words.first() else {
        return Err("Informe o programa a executar no container.".into());
    };
    if words.len() > MAX_WORDS {
        return Err(format!(
            "O comando tem palavras demais (no máximo {MAX_WORDS}, programa incluído)."
        ));
    }
    let program_ok = !program.is_empty()
        && program.len() <= 255
        && !program.starts_with('-')
        && program
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || "/._+-".contains(c))
        && (!program.contains('/')
            || (program.starts_with('/') && !program.split('/').any(|part| part == "..")));
    if !program_ok {
        return Err(
            "O programa deve ser um nome (como ls) ou um caminho absoluto no container (como /usr/bin/ls), sem espaços; os argumentos vão no outro campo."
                .into(),
        );
    }
    let mut total = 0;
    for word in words {
        total += word.len();
        if word.len() > MAX_WORD {
            return Err(format!("Uma palavra do comando passa de {MAX_WORD} bytes."));
        }
        if word.chars().any(char::is_control) || kubectl::has_spoofing(word) {
            return Err("O comando tem caracteres de controle ou de direção de texto.".into());
        }
    }
    if total > MAX_COMMAND {
        return Err(format!("O comando passa de {MAX_COMMAND} bytes."));
    }
    Ok(words.to_vec())
}

/// The shell id of the screen that means "run this command".
pub(crate) const DIRECT: &str = "direct";

pub(crate) struct ExecRequest<'a> {
    pub(crate) reference: &'a ResourceRef,
    pub(crate) container: &'a str,
    pub(crate) shell: &'a str,
    /// The program and its arguments when `shell` is `direct`; must be `None` otherwise.
    pub(crate) command: Option<&'a [String]>,
    pub(crate) binary_path: Option<&'a str>,
    pub(crate) rows: u16,
    pub(crate) cols: u16,
    /// Where the private kubeconfig goes; the system temporary directory when `None`.
    pub(crate) temp_root: Option<PathBuf>,
}

/// Names of the variables kubectl would read for its target or behaviour, which a terminal for a
/// container must not inherit.
pub(crate) fn scrubbed() -> Vec<String> {
    std::env::vars_os()
        .filter_map(|(name, _)| name.into_string().ok())
        .filter(|name| name.to_ascii_uppercase().starts_with("KUBE"))
        .filter(|name| {
            !name.is_empty()
                && name.chars().all(|c| c.is_ascii_alphanumeric() || c == '_')
                && !name.starts_with(|c: char| c.is_ascii_digit())
        })
        .collect()
}

/// Checks everything, then starts `kubectl exec` in a PTY owned by `window`. Anything refused here
/// starts nothing and leaves no file.
pub(crate) async fn open_exec(
    cache: &ClientCache,
    hub: &PtyHub,
    window: &str,
    request: &ExecRequest<'_>,
    policy: PtyPolicy,
) -> Result<String, String> {
    let reference = request.reference;
    if resource_detail::validate(reference)? != Some(Kind::Pods) || reference.namespace.is_none() {
        return Err(NOT_A_POD.into());
    }
    if !custom_resources::dns_label(request.container, 63) {
        return Err("Nome de container inválido.".into());
    }
    let shell = if request.shell == DIRECT {
        direct_argv(request.command.unwrap_or_default())?
    } else if request.command.is_some() {
        return Err(COMMAND_WITH_SHELL.into());
    } else {
        shell_argv(request.shell).ok_or(UNKNOWN_SHELL)?
    };
    let snapshot = cache
        .connections
        .snapshot(&reference.connection_id)
        .map_err(|error| error.to_string())?;
    // A shell in a container can change anything: protected and read-only contexts refuse it.
    cache
        .connections
        .ensure_writable(&reference.connection_id)?;
    // The Pod as it is now: still the one that was opened, with the container running.
    let id = reference.connection_id.clone();
    within_context_deadline(
        CONTEXT_DEADLINE,
        &id,
        with_connection(cache, &id, |client| {
            let container = request.container;
            async move {
                let (object, expected) =
                    resource_detail::fetch_object(client, reference, Some(Kind::Pods)).await?;
                resource_detail::verify(&object, reference, &expected)?;
                check_pod(&object, container).map_err(Failure::message)
            }
        }),
    )
    .await
    .map_err(|failure| failure.message)?;
    let binary = kubectl::locate(request.binary_path, std::env::var_os("PATH"))?;
    let root = request.temp_root.clone().unwrap_or_else(std::env::temp_dir);
    let config = Arc::new(TempKubeconfig::create(
        &snapshot.config,
        &snapshot.context,
        &root,
    )?);
    let namespace = reference.namespace.as_deref().unwrap_or_default();
    let mut args = vec![
        format!("--kubeconfig={}", config.path().display()),
        format!("--context={}", snapshot.context),
        format!("--namespace={namespace}"),
        "exec".into(),
        "-i".into(),
        "-t".into(),
        format!("--container={}", request.container),
        reference.name.clone(),
        "--".into(),
    ];
    args.extend(shell);
    // The private kubeconfig is tied to the session: it is removed when the session is closed, and
    // right away if the terminal cannot be opened (the guard is dropped with the refusal).
    hub.open_with(
        window,
        &PtyRequest {
            program: binary.path,
            args,
            cwd: Some(config.dir().to_path_buf()),
            env: vec![("KUBECTL_KUBERC".into(), "false".into())],
            env_remove: scrubbed(),
            rows: request.rows,
            cols: request.cols,
        },
        policy,
        Some(Box::new(config)),
        Some((id.clone(), snapshot.cache_key.clone())),
    )
}

// Each argument is a distinct decision of the screen (which Pod, container, shell, program, size).
#[allow(clippy::too_many_arguments)]
#[tauri::command]
pub(crate) async fn terminal_open_container(
    cache: State<'_, ClientCache>,
    hub: State<'_, PtyHub>,
    window: tauri::Window,
    reference: ResourceRef,
    container: String,
    shell: String,
    command: Option<Vec<String>>,
    binary_path: Option<String>,
    rows: u16,
    cols: u16,
) -> Result<String, String> {
    open_exec(
        cache.inner(),
        &hub,
        window.label(),
        &ExecRequest {
            reference: &reference,
            container: &container,
            shell: &shell,
            command: command.as_deref(),
            binary_path: binary_path.as_deref(),
            rows,
            cols,
            temp_root: None,
        },
        PtyPolicy::default(),
    )
    .await
}

#[cfg(test)]
#[path = "tests/container_exec.rs"]
mod tests;
