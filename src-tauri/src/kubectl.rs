//! Foundation of the kubectl console: find the binary, ask it for its version, and turn what the
//! user typed into an argument vector whose target the backend fixes. Nothing here runs a user
//! command, goes through a shell, or reads a cluster: the only process started is
//! `kubectl version --client -o json`, with a time limit.
//!
//! The UI is not the boundary. Every argument is validated here: the first one must be a verb
//! from a closed read-only list, and any flag that would change the context, kubeconfig, server,
//! identity or namespace is refused (the DimKube adds its own, once).
use super::*;
use serde::Deserialize;
use std::ffi::OsString;
use std::path::{Component, Path, PathBuf};
use std::process::Stdio;
use tokio::io::AsyncReadExt;

/// Most arguments and longest argument accepted for one command.
pub(crate) const MAX_ARGS: usize = 64;
pub(crate) const MAX_ARG_LEN: usize = 4096;
const MAX_PATH_LEN: usize = 1024;
const VERSION_TIMEOUT: Duration = Duration::from_secs(10);
const MAX_VERSION_OUTPUT: u64 = 64 * 1024;

#[cfg(windows)]
const BINARY_NAME: &str = "kubectl.exe";
#[cfg(not(windows))]
const BINARY_NAME: &str = "kubectl";

/// Verbs that only read. Anything else (apply, delete, exec, edit, port-forward, config, plugins,
/// proxy...) is refused until writes get their own confirmation flow.
pub(crate) const VERBS: &[&str] = &[
    "get",
    "describe",
    "logs",
    "top",
    "explain",
    "api-resources",
    "api-versions",
    "cluster-info",
    "version",
    "events",
    "auth",
    "rollout",
    "wait",
];

/// Second word of the verbs that have subcommands; only these are read-only.
const AUTH_SUBCOMMANDS: &[&str] = &["can-i", "whoami"];
const ROLLOUT_SUBCOMMANDS: &[&str] = &["status", "history"];

/// Long flags (normalized: lowercase, `_` as `-`) that pick or override the target or the
/// identity, or send traffic or files somewhere the DimKube did not choose.
const CONFLICTING_LONG: &[&str] = &[
    "kubeconfig",
    "context",
    "cluster",
    "user",
    "server",
    "token",
    "username",
    "password",
    "client-certificate",
    "client-key",
    "certificate-authority",
    "insecure-skip-tls-verify",
    "insecure-skip-tls-verify-backend",
    "tls-server-name",
    "namespace",
    "all-namespaces",
    "kuberc",
    "proxy-url",
    "cache-dir",
    "profile",
    "profile-output",
    "log-dir",
    "log-file",
];
/// `--as`, `--as-group`, `--as-uid`, `--as-user-extra`: impersonation.
const IMPERSONATION: &str = "as";

/// Short flags that always take a value; the rest of the word is that value.
const VALUE_SHORT: &[char] = &['o', 'l', 'L', 'c', 'v', 'k'];
/// Short flags that name the target: `-n`, `-A`, `-s`.
const CONFLICTING_SHORT: &[char] = &['n', 'A', 's'];

#[derive(Clone, Copy, Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) enum Origin {
    Configured,
    Path,
}

#[derive(Clone, Debug, PartialEq)]
pub(crate) struct Binary {
    pub path: PathBuf,
    pub origin: Origin,
}

fn has_control(text: &str) -> bool {
    text.chars().any(char::is_control)
}

/// Characters that reorder or hide text (bidirectional overrides and isolates, direction marks):
/// they can make `--context=prod` look like something harmless in a preview or a history entry.
pub(crate) fn has_spoofing(text: &str) -> bool {
    text.chars().any(|c| {
        matches!(
            c,
            '\u{061C}' | '\u{200E}' | '\u{200F}' | '\u{202A}'..='\u{202E}' | '\u{2066}'..='\u{2069}'
        )
    })
}

/// Where kubectl is: the absolute path the user configured, or the first `kubectl` in the PATH.
/// Relative PATH entries are skipped (a working directory must never decide what runs). The path
/// is used as given, never resolved through a shell; spaces in it are fine.
pub(crate) fn locate(
    configured: Option<&str>,
    path_var: Option<OsString>,
) -> Result<Binary, String> {
    if let Some(text) = configured.map(str::trim).filter(|text| !text.is_empty()) {
        if text.len() > MAX_PATH_LEN || has_control(text) {
            return Err("O caminho do kubectl é inválido.".into());
        }
        // A network share (`\\server\share`, `//server/share`) or a device path (`\\?\`, `\\.\`)
        // would run a program that is not on this computer.
        if cfg!(windows) && (text.starts_with("\\\\") || text.starts_with("//")) {
            return Err(
                "O kubectl precisa estar em um disco local, não em um compartilhamento de rede."
                    .into(),
            );
        }
        let path = PathBuf::from(text);
        if !path.is_absolute() || path.components().any(|part| part == Component::ParentDir) {
            return Err("Informe o caminho absoluto do kubectl, sem “..”.".into());
        }
        check_binary(&path)?;
        return Ok(Binary {
            path,
            origin: Origin::Configured,
        });
    }
    let found = path_var
        .iter()
        .flat_map(std::env::split_paths)
        .filter(|dir| dir.is_absolute())
        .map(|dir| dir.join(BINARY_NAME))
        .find(|candidate| check_binary(candidate).is_ok());
    found
        .map(|path| Binary {
            path,
            origin: Origin::Path,
        })
        .ok_or_else(|| {
            format!(
                "{BINARY_NAME} não foi encontrado no PATH. Instale o kubectl fora do DimKube e reabra o aplicativo, ou informe o caminho do executável."
            )
        })
}

fn check_binary(path: &Path) -> Result<(), String> {
    let named = path
        .file_name()
        .and_then(|name| name.to_str())
        .is_some_and(|name| {
            if cfg!(windows) {
                name.eq_ignore_ascii_case(BINARY_NAME)
            } else {
                name == BINARY_NAME
            }
        });
    if !named {
        return Err(format!(
            "O executável precisa se chamar {BINARY_NAME}; scripts e outros programas não são aceitos."
        ));
    }
    let metadata = std::fs::metadata(path)
        .map_err(|_| "O kubectl não foi encontrado no caminho informado.".to_string())?;
    if !metadata.is_file() {
        return Err("O caminho informado não é um arquivo.".into());
    }
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        if metadata.permissions().mode() & 0o111 == 0 {
            return Err("O arquivo informado não é executável.".into());
        }
    }
    Ok(())
}

#[derive(Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct ClientVersion {
    pub git_version: String,
    pub major: String,
    pub minor: String,
    pub platform: String,
    /// Whether the client minor is in the range this build was tested against.
    pub tested: bool,
}

#[derive(Deserialize)]
struct VersionOutput {
    #[serde(rename = "clientVersion")]
    client_version: RawVersion,
}

#[derive(Deserialize)]
struct RawVersion {
    major: String,
    minor: String,
    #[serde(rename = "gitVersion")]
    git_version: String,
    platform: String,
}

fn plain(text: &str, longest: usize, extra: &[char]) -> bool {
    !text.is_empty()
        && text.len() <= longest
        && text
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || extra.contains(&c))
}

fn parse_version(output: &[u8]) -> Result<ClientVersion, String> {
    let unexpected = || {
        "A resposta de versão não é a de um kubectl. Confira o executável informado.".to_string()
    };
    let parsed: VersionOutput = serde_json::from_slice(output).map_err(|_| unexpected())?;
    let raw = parsed.client_version;
    let version = raw.git_version.strip_prefix('v').unwrap_or("");
    let core = version.split(['-', '+']).next().unwrap_or("");
    let numbers: Vec<&str> = core.split('.').collect();
    if numbers.len() != 3
        || !numbers
            .iter()
            .all(|n| !n.is_empty() && n.len() <= 4 && n.bytes().all(|b| b.is_ascii_digit()))
        || !plain(&raw.git_version, 64, &['.', '-', '+'])
        || !plain(&raw.major, 8, &['+'])
        || !plain(&raw.minor, 8, &['+'])
        || !plain(&raw.platform, 40, &['/', '_', '.', '-'])
    {
        return Err(unexpected());
    }
    let tested = numbers[0] == "1"
        && numbers[1]
            .parse::<u32>()
            .is_ok_and(|minor| (SUPPORTED_MINOR_MIN..=SUPPORTED_MINOR_MAX).contains(&minor));
    Ok(ClientVersion {
        git_version: raw.git_version,
        major: raw.major,
        minor: raw.minor,
        platform: raw.platform,
        tested,
    })
}

/// Environment the child must not inherit: kubectl reads its target, identity and behaviour from
/// KUBECONFIG, KUBECTL_*, KUBERNETES_* and KUBE*, which would defeat the fixed target. Proxy and
/// the rest of the user's environment stay, since credential plugins need them.
pub(crate) fn clean_environment(command: &mut tokio::process::Command) {
    scrub(command, std::env::vars_os().map(|(name, _)| name));
    // The user's kuberc may define aliases and default flags; nothing of it applies here.
    command.env("KUBECTL_KUBERC", "false");
}

/// Removes every variable of `names` that kubectl would read for its target or behaviour.
fn scrub(command: &mut tokio::process::Command, names: impl IntoIterator<Item = OsString>) {
    for name in names {
        if name
            .to_string_lossy()
            .to_ascii_uppercase()
            .starts_with("KUBE")
        {
            command.env_remove(name);
        }
    }
}

/// Why the process did not start, in words that do not repeat the path.
pub(crate) fn spawn_message(error: &std::io::Error) -> String {
    match error.kind() {
        std::io::ErrorKind::NotFound => {
            "O kubectl não foi encontrado no caminho informado.".to_string()
        }
        std::io::ErrorKind::PermissionDenied => {
            "Sem permissão para executar o kubectl. Confira as permissões do arquivo.".to_string()
        }
        _ => "Não foi possível iniciar o kubectl. Confira o executável e suas dependências."
            .to_string(),
    }
}

fn silent(command: &mut tokio::process::Command) {
    command
        .stdin(Stdio::null())
        .stderr(Stdio::null())
        .kill_on_drop(true);
    #[cfg(windows)]
    command.creation_flags(0x08000000); // CREATE_NO_WINDOW: no inherited terminal.
}

/// `kubectl version --client -o json`, killed if it takes longer than `limit`. The output is
/// read with a ceiling and must have the shape of kubectl's: any other program fails here.
pub(crate) async fn client_version(
    binary: &Path,
    limit: Duration,
) -> Result<ClientVersion, String> {
    let mut command = tokio::process::Command::new(binary);
    command.args(["version", "--client", "-o", "json"]);
    clean_environment(&mut command);
    silent(&mut command);
    command.stdout(Stdio::piped());
    let mut child = command.spawn().map_err(|error| spawn_message(&error))?;
    let mut stdout = child
        .stdout
        .take()
        .expect("piped stdout")
        .take(MAX_VERSION_OUTPUT + 1);
    let mut output = Vec::new();
    let run = async {
        stdout
            .read_to_end(&mut output)
            .await
            .map_err(|_| "Não foi possível ler a versão do kubectl.".to_string())?;
        if output.len() as u64 > MAX_VERSION_OUTPUT {
            return Err("A resposta de versão excede o limite de 64 KiB.".to_string());
        }
        let status = child
            .wait()
            .await
            .map_err(|_| "Não foi possível aguardar o kubectl.".to_string())?;
        if !status.success() {
            return Err("O kubectl terminou com erro ao informar a versão.".to_string());
        }
        Ok(())
    };
    // Dropping the future on timeout drops `child`, which kills it.
    match tokio::time::timeout(limit, run).await {
        Ok(outcome) => outcome?,
        Err(_) => {
            return Err(format!(
                "O kubectl não respondeu em {} s e foi encerrado.",
                limit.as_secs().max(1)
            ));
        }
    }
    parse_version(&output)
}

/// A flag name for messages: never the value, which can be a token or a password.
fn flag_name(argument: &str) -> String {
    argument
        .split('=')
        .next()
        .unwrap_or("")
        .chars()
        .take(40)
        .collect()
}

fn conflict(argument: &str) -> String {
    format!(
        "A flag {} não é permitida: o contexto, o kubeconfig, o servidor, a identidade e o namespace são fixados pelo DimKube.",
        flag_name(argument)
    )
}

fn refused_flag(argument: &str) -> Option<String> {
    if let Some(long) = argument.strip_prefix("--") {
        let name = long
            .split('=')
            .next()
            .unwrap_or("")
            .to_ascii_lowercase()
            .replace('_', "-");
        let impersonation = name == IMPERSONATION || name.starts_with("as-");
        return (impersonation || CONFLICTING_LONG.contains(&name.as_str()))
            .then(|| conflict(argument));
    }
    // A cluster of short flags (`-nfoo`, `-lapp`, `-oname`): letters up to the first one that
    // takes a value are flags, the rest is that value.
    for letter in argument.strip_prefix('-')?.chars() {
        if CONFLICTING_SHORT.contains(&letter) {
            return Some(conflict(&format!("-{letter}")));
        }
        if VALUE_SHORT.contains(&letter) || letter == '=' {
            break;
        }
    }
    None
}

/// The text is one the console may pass to kubectl: bounded, without control characters, with a
/// read-only verb first and no flag that would move the target. Returns the first refusal.
pub(crate) fn validate_args(args: &[String]) -> Result<(), String> {
    if args.is_empty() {
        return Err("Informe o comando kubectl (por exemplo: get pods).".into());
    }
    if args.len() > MAX_ARGS {
        return Err(format!(
            "O comando excede o limite de {MAX_ARGS} argumentos."
        ));
    }
    for argument in args {
        if argument.is_empty() {
            return Err("Argumentos vazios não são aceitos.".into());
        }
        if argument.len() > MAX_ARG_LEN {
            return Err(format!(
                "Um argumento excede o limite de {MAX_ARG_LEN} caracteres."
            ));
        }
        if has_control(argument) {
            return Err("Os argumentos não podem ter caracteres de controle.".into());
        }
        if has_spoofing(argument) {
            return Err(
                "Os argumentos não podem ter caracteres que alteram a direção do texto.".into(),
            );
        }
    }
    let verb = args[0].as_str();
    if verb.starts_with('-') {
        return Err(
            "O primeiro argumento deve ser o verbo do kubectl, antes de qualquer flag.".into(),
        );
    }
    if !VERBS.contains(&verb) {
        return Err(format!(
            "O verbo “{}” não está na lista de leitura do console ({}). Verbos que alteram o cluster, abrem sessões ou executam plugins ficam recusados.",
            verb.chars().take(40).collect::<String>(),
            VERBS.join(", ")
        ));
    }
    let second = args.get(1).map(String::as_str);
    let allowed = match verb {
        "auth" => Some(AUTH_SUBCOMMANDS),
        "rollout" => Some(ROLLOUT_SUBCOMMANDS),
        _ => None,
    };
    if let Some(allowed) = allowed
        && !second.is_some_and(|word| allowed.contains(&word))
    {
        return Err(format!(
            "“{verb}” só aceita {} neste console, logo após o verbo.",
            allowed.join(" ou ")
        ));
    }
    // `cluster-info dump` writes files to disk. kubectl finds the subcommand after any flags
    // (`cluster-info --request-timeout=5s dump`), so no word that is not a flag is accepted
    // anywhere: a flag value has to be attached with `=`.
    if verb == "cluster-info"
        && args[1..]
            .iter()
            .any(|word| !word.starts_with('-') || word == "--")
    {
        return Err(
            "“cluster-info” não aceita subcomandos nem palavras soltas neste console; escreva os valores das flags com “=” (--request-timeout=5s)."
                .into(),
        );
    }
    for argument in &args[1..] {
        // After `--` kubectl takes everything as plain words.
        if argument == "--" {
            break;
        }
        if let Some(message) = refused_flag(argument) {
            return Err(message);
        }
    }
    Ok(())
}

/// A namespace as the API server accepts it (a DNS label).
pub(crate) fn validate_namespace(namespace: &str) -> Result<(), String> {
    let edge = |c: Option<char>| c.is_some_and(|c| c.is_ascii_lowercase() || c.is_ascii_digit());
    if namespace.len() > 63
        || !edge(namespace.chars().next())
        || !edge(namespace.chars().last())
        || !namespace
            .chars()
            .all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || c == '-')
    {
        return Err("Informe um namespace válido (letras minúsculas, números e hífens).".into());
    }
    Ok(())
}

/// The arguments handed to kubectl, in this order: the target flags the DimKube owns, then the
/// validated user words untouched. One element per argument; no shell ever sees them.
pub(crate) fn build_args(
    kubeconfig: &str,
    context: &str,
    namespace: &str,
    args: &[String],
) -> Result<Vec<String>, String> {
    validate_namespace(namespace)?;
    validate_args(args)?;
    if context.is_empty() || has_control(context) || has_control(kubeconfig) {
        return Err("O destino da conexão é inválido.".into());
    }
    let mut full = vec![
        format!("--kubeconfig={kubeconfig}"),
        format!("--context={context}"),
        format!("--namespace={namespace}"),
    ];
    full.extend(args.iter().cloned());
    Ok(full)
}

/// For display only, never executed: words with spaces or symbols in double quotes.
pub(crate) fn display_word(word: &str) -> String {
    let plain = !word.is_empty()
        && word
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || "_@%+=:,./-".contains(c));
    if plain {
        word.to_string()
    } else {
        format!("\"{}\"", word.replace('\\', "\\\\").replace('"', "\\\""))
    }
}

/// What the console is about to run, shown before anything runs.
#[derive(Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Info {
    pub path: String,
    pub origin: Origin,
    pub version: ClientVersion,
}

#[derive(Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Preview {
    pub path: String,
    pub origin: Origin,
    pub connection_id: String,
    pub context: String,
    pub namespace: String,
    /// One element per argument, with the kubeconfig as a placeholder.
    pub argv: Vec<String>,
    /// `argv` as a line for reading; not what is executed and not interpreted by any shell.
    pub display: String,
}

pub(crate) const KUBECONFIG_PLACEHOLDER: &str = "<kubeconfig da conexão>";

pub(crate) fn preview(
    binary: Binary,
    connection_id: &str,
    context: &str,
    namespace: &str,
    args: &[String],
) -> Result<Preview, String> {
    let argv = build_args(KUBECONFIG_PLACEHOLDER, context, namespace, args)?;
    let display = std::iter::once(BINARY_NAME.trim_end_matches(".exe").to_string())
        .chain(argv.iter().map(|word| display_word(word)))
        .collect::<Vec<_>>()
        .join(" ");
    Ok(Preview {
        path: binary.path.display().to_string(),
        origin: binary.origin,
        connection_id: connection_id.to_string(),
        context: context.to_string(),
        namespace: namespace.to_string(),
        argv,
        display,
    })
}

/// Where kubectl is and which version it reports. Local only: no cluster is contacted.
#[tauri::command]
pub(crate) async fn locate_kubectl(binary_path: Option<String>) -> Result<Info, String> {
    let binary = locate(binary_path.as_deref(), std::env::var_os("PATH"))?;
    let version = client_version(&binary.path, VERSION_TIMEOUT).await?;
    Ok(Info {
        path: binary.path.display().to_string(),
        origin: binary.origin,
        version,
    })
}

/// The command as it would run, for a trusted connection and an explicit namespace. Validates in
/// the backend whatever the UI sent; executes nothing.
pub(crate) fn preview_for(
    cache: &ClientCache,
    connection_id: &str,
    namespace: &str,
    args: &[String],
    binary_path: Option<&str>,
) -> Result<Preview, String> {
    let snapshot = cache.connections.snapshot(connection_id)?;
    let binary = locate(binary_path, std::env::var_os("PATH"))?;
    preview(binary, connection_id, &snapshot.context, namespace, args)
}

#[tauri::command]
pub(crate) fn preview_kubectl(
    cache: State<'_, ClientCache>,
    connection_id: String,
    namespace: String,
    args: Vec<String>,
    binary_path: Option<String>,
) -> Result<Preview, String> {
    preview_for(
        cache.inner(),
        &connection_id,
        &namespace,
        &args,
        binary_path.as_deref(),
    )
}

#[cfg(test)]
#[path = "tests/kubectl.rs"]
mod tests;
