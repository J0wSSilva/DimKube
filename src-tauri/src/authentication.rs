//! Credential plugins run only while building a trusted connection snapshot.
//! No shell, inherited terminal, plugin output or credential crosses IPC.
use crate::process_tree::ProcessTree;
use k8s_openapi::jiff::Timestamp;
use kube::config::{AuthInfo, Config, ExecConfig, ExecInteractiveMode, Kubeconfig};
use serde::{Deserialize, Serialize};
use std::collections::HashSet;
use std::ffi::OsStr;
use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::time::Duration;
use tokio::io::AsyncReadExt;

const MAX_OUTPUT: u64 = 1024 * 1024;
/// Names of variables listed on the trust screen; the rest are counted. The notices look at all.
const MAX_SHOWN_VARIABLES: usize = 100;
const NOT_FOUND: &str = "Plugin de autenticação não encontrado. Instale a ferramenta do provedor e confira o PATH do processo DimKube; se mudou o PATH, reabra o aplicativo.";
const LOGIN: &str = "Faça login na ferramenta do provedor fora do DimKube e use Renovar autenticação para tentar novamente.";
const INTERACTIVE: &str = "O plugin exige um terminal interativo. Faça login fora do DimKube e configure um modo sem terminal antes de recarregar a fonte.";

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AuthenticationInfo {
    pub method: &'static str,
    pub program: Option<String>,
    /// How the program is found, never the path itself: `path` (a bare name searched in the PATH of
    /// the app), `absolute`, `relative` (depends on the folder the app started in) or `network`.
    /// The name alone cannot tell `aws` in the PATH from `aws` in a folder anyone can write to.
    pub location: Option<&'static str>,
    /// How many arguments the plugin gets (their text is not public: it can hold secrets).
    pub arguments: usize,
    /// Names of the environment variables the file gives the plugin, never their values.
    pub variables: Vec<String>,
    /// How many names are left out: not plain names, or past the limit of the list.
    pub hidden_variables: usize,
    /// Fixed codes for things the person should know before trusting the file: `interpreter` (the
    /// plugin is a shell or script engine), `env-refused` (a variable the app refuses),
    /// `env-redirect` (a variable that decides which programs and settings the plugin uses),
    /// `token-file` (a local file is read and sent as the token), `insecure-tls` (the cluster entry
    /// turns the certificate check off) and `proxy`.
    pub notices: Vec<&'static str>,
    pub issue: Option<String>,
}

const INTERPRETERS: &[&str] = &[
    "sh",
    "bash",
    "zsh",
    "dash",
    "fish",
    "ksh",
    "csh",
    "tcsh",
    "cmd",
    "powershell",
    "pwsh",
    "python",
    "python2",
    "python3",
    "py",
    "node",
    "deno",
    "bun",
    "perl",
    "ruby",
    "php",
    "lua",
    "wscript",
    "cscript",
    "mshta",
    "rundll32",
    "regsvr32",
    "curl",
    "wget",
    "env",
    "osascript",
];

/// A shell, a script engine or a downloader: legitimate plugins are single-purpose programs, and
/// these run whatever the arguments of the file say.
pub fn is_interpreter(command: &str) -> bool {
    let name = command
        .rsplit(['/', '\\'])
        .next()
        .unwrap_or_default()
        .to_ascii_lowercase();
    let stem = name
        .strip_suffix(".exe")
        .or_else(|| name.strip_suffix(".com"))
        .unwrap_or(&name);
    INTERPRETERS.contains(&stem)
        || (stem.starts_with("python") && stem[6..].chars().all(|c| c.is_ascii_digit() || c == '.'))
}

/// `C:\dir` or `C:/dir`: a drive and a root, read from the text so a kubeconfig written on Windows
/// is classified the same on every system (`C:aws.exe` is relative to the drive's folder).
fn has_drive_root(command: &str) -> bool {
    let bytes = command.as_bytes();
    bytes.len() >= 3
        && bytes[0].is_ascii_alphabetic()
        && bytes[1] == b':'
        && matches!(bytes[2], b'/' | b'\\')
}

/// Where the command of a plugin is looked for, from its text alone (nothing is opened).
pub fn location_of(command: &str) -> &'static str {
    if is_network_path(command) {
        "network"
    } else if !command.contains(['/', '\\', ':']) {
        "path"
    } else if has_drive_root(command)
        || std::path::Path::new(command).is_absolute()
        || command.starts_with(['/', '\\'])
    {
        "absolute"
    } else {
        "relative"
    }
}

fn user_for<'a>(config: &'a Kubeconfig, context: &str) -> Option<&'a AuthInfo> {
    let name = config
        .contexts
        .iter()
        .find(|row| row.name == context)?
        .context
        .as_ref()?
        .user
        .as_ref()?;
    config
        .auth_infos
        .iter()
        .find(|row| &row.name == name)?
        .auth_info
        .as_ref()
}

/// The only part of a plugin command that is public: a conservative file name.
pub fn public_program(command: &str) -> Option<String> {
    let name = command.rsplit(['/', '\\']).next().unwrap_or_default();
    (!name.is_empty()
        && name.len() <= 80
        && name
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || "._-".contains(c)))
    .then(|| name.to_string())
}

/// A Windows network share (`\servershare`, `//server/share`) or device path. Opening one makes the
/// machine authenticate to the server named in the path, so such a command is never probed or run.
/// Windows takes both slashes for each other, in any mix.
pub fn is_network_path(command: &str) -> bool {
    let command = command.trim_start();
    let separator = |at| matches!(command.as_bytes().get(at), Some(b'/' | b'\\'));
    (separator(0) && separator(1)) || command.starts_with("\\??\\")
}

/// Variables that make a program load code the file chooses: the dynamic loader, the .NET profiler
/// and the start-up hooks of script engines. A credential plugin has no use for them.
const CODE_PREFIXES: &[&str] = &["LD_", "DYLD_", "CORECLR_", "COR_PROFILER", "BASH_FUNC_"];
const CODE_VARIABLES: &[&str] = &[
    "BASH_ENV",
    "COR_ENABLE_PROFILING",
    "DOTNET_ADDITIONAL_DEPS",
    "DOTNET_STARTUP_HOOKS",
    "GCONV_PATH",
    "GLIBC_TUNABLES",
    "JAVA_TOOL_OPTIONS",
    "JDK_JAVA_OPTIONS",
    "_JAVA_OPTIONS",
    "LIBPATH",
    "SHLIB_PATH",
    "NODE_OPTIONS",
    "NODE_PATH",
    "PERL5LIB",
    "PERL5OPT",
    "PERLLIB",
    "PYTHONHOME",
    "PYTHONPATH",
    "PYTHONSTARTUP",
    "RUBYLIB",
    "RUBYOPT",
];

/// Variables that decide which programs a plugin starts and where it reads its settings. They have
/// honest uses, so the trust screen warns about them instead.
const REDIRECT_VARIABLES: &[&str] = &[
    "PATH",
    "PATHEXT",
    "COMSPEC",
    "SYSTEMROOT",
    "WINDIR",
    "PSMODULEPATH",
    "HOME",
    "USERPROFILE",
    "ENV",
];

/// Names are compared without case: Windows does, and a file is judged the same on every system.
fn redirects(name: &str) -> bool {
    REDIRECT_VARIABLES.contains(&name.to_ascii_uppercase().as_str())
}

/// A variable of `exec.env` the app never gives to a plugin: one that loads code, or, on Windows,
/// one of the redirecting ones with a network folder in it (for `PATH`, in any of its entries).
pub fn is_refused_variable(name: &str, value: &str, windows: bool) -> bool {
    let upper = name.to_ascii_uppercase();
    CODE_PREFIXES.iter().any(|prefix| upper.starts_with(prefix))
        || CODE_VARIABLES.contains(&upper.as_str())
        || (windows
            && redirects(name)
            && value
                .split(';')
                .any(|entry| is_network_path(&entry.replace('"', ""))))
}

/// The name of a variable, if it is a plain one that is safe to show.
fn public_variable(name: &str) -> Option<String> {
    (!name.is_empty()
        && name.len() <= 80
        && name
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || "._-()".contains(c)))
    .then(|| name.to_string())
}

/// What is started for the command of a plugin. A bare name is searched only in `path`, the `PATH`
/// of the app, as the trust screen says: left to the standard library, the `PATH` the file gives the
/// plugin would choose the program.
fn program_of(command: &str, path: Option<&OsStr>) -> Option<PathBuf> {
    let bare = if cfg!(windows) {
        location_of(command) == "path"
    } else {
        !command.contains('/')
    };
    if !bare {
        return Some(command.into());
    }
    let name = if cfg!(windows) && !command.contains('.') {
        format!("{command}.exe")
    } else {
        command.to_string()
    };
    // Relative entries depend on the folder the app was started in; they are not searched.
    let files: Vec<PathBuf> = std::env::split_paths(path?)
        .filter(|dir| dir.is_absolute())
        .map(|dir| dir.join(&name))
        .filter(|file| file.is_file())
        .collect();
    // A file without the execute permission is passed over; if there is no other, starting it
    // reports the missing permission.
    files
        .iter()
        .find(|file| is_executable(file))
        .or(files.first())
        .cloned()
}

#[cfg(unix)]
fn is_executable(file: &Path) -> bool {
    use std::os::unix::fs::PermissionsExt;
    file.metadata()
        .is_ok_and(|metadata| metadata.permissions().mode() & 0o111 != 0)
}

#[cfg(not(unix))]
fn is_executable(_: &Path) -> bool {
    true
}

/// Metadata inspection does not resolve executables, read credentials or run I/O.
pub fn inspect(config: &Kubeconfig, context: &str) -> AuthenticationInfo {
    let user = user_for(config, context);
    let exec = user.and_then(|user| user.exec.as_ref());
    let environment: Vec<(&str, &str)> = exec
        .and_then(|exec| exec.env.as_ref())
        .into_iter()
        .flatten()
        .map(|env| {
            let field = |key| env.get(key).map_or("", String::as_str);
            (field("name"), field("value"))
        })
        .collect();
    let mut seen = HashSet::new();
    let mut variables = Vec::new();
    let mut hidden_variables = 0;
    for (name, _) in &environment {
        match public_variable(name) {
            Some(name) if !seen.insert(name.clone()) => {}
            Some(name) if variables.len() < MAX_SHOWN_VARIABLES => variables.push(name),
            _ => hidden_variables += 1,
        }
    }
    AuthenticationInfo {
        method: if user.is_some_and(|user| user.auth_provider.is_some()) {
            "legacy"
        } else if exec.is_some() {
            "exec"
        } else {
            "credentials"
        },
        // Only a conservative basename is public. Arguments, env, installHint,
        // paths and arbitrary command text may contain secrets or instructions.
        program: exec
            .and_then(|exec| exec.command.as_deref())
            .map(|command| {
                public_program(command).unwrap_or_else(|| "programa definido no kubeconfig".into())
            }),
        location: exec
            .and_then(|exec| exec.command.as_deref())
            .map(location_of),
        arguments: exec.map_or(0, |exec| exec.args.as_ref().map_or(0, Vec::len)),
        variables,
        hidden_variables,
        notices: {
            let cluster = crate::diagnostics::cluster_of(config, context);
            let mut notices = Vec::new();
            if exec
                .and_then(|exec| exec.command.as_deref())
                .is_some_and(is_interpreter)
            {
                notices.push("interpreter");
            }
            if environment
                .iter()
                .any(|(name, value)| is_refused_variable(name, value, cfg!(windows)))
            {
                notices.push("env-refused");
            }
            if environment.iter().any(|(name, _)| redirects(name)) {
                notices.push("env-redirect");
            }
            if user.is_some_and(|user| user.token_file.is_some()) {
                notices.push("token-file");
            }
            if cluster.is_some_and(|cluster| cluster.insecure_skip_tls_verify == Some(true)) {
                notices.push("insecure-tls");
            }
            if cluster.is_some_and(|cluster| cluster.proxy_url.is_some()) {
                notices.push("proxy");
            }
            notices
        },
        issue: user.and_then(|user| validate(user).err()),
    }
}

/// Why a kubeconfig user cannot be used. The screen of the diagnostics gets the variant (a fixed
/// code); everything else gets `message`.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum AuthIssue {
    Legacy,
    Mixed,
    Version,
    InteractiveMode,
    Interactive,
    Command,
    /// Only built on Windows, where `.bat` and `.cmd` plugins exist.
    #[cfg_attr(not(windows), allow(dead_code))]
    Script,
    Arguments,
    Environment,
}

impl AuthIssue {
    pub const fn code(self) -> &'static str {
        match self {
            AuthIssue::Legacy => "auth-legacy",
            AuthIssue::Mixed => "auth-mixed",
            AuthIssue::Version => "auth-version",
            AuthIssue::InteractiveMode => "auth-interactive-mode",
            AuthIssue::Interactive => "auth-interactive",
            AuthIssue::Command => "auth-command",
            AuthIssue::Script => "auth-script",
            AuthIssue::Arguments => "auth-arguments",
            AuthIssue::Environment => "auth-environment",
        }
    }

    pub fn message(self) -> String {
        match self {
            AuthIssue::Legacy => "auth-provider legado não é suportado neste fluxo. Atualize o kubeconfig para um plugin exec do provedor e recarregue a fonte.".into(),
            AuthIssue::Mixed => "O usuário do kubeconfig mistura exec com outras credenciais. Configure um único método e recarregue a fonte.".into(),
            AuthIssue::Version => "Versão do plugin não suportada. Use ExecCredential v1 ou v1beta1.".into(),
            AuthIssue::InteractiveMode => "ExecCredential v1 exige interactiveMode no kubeconfig. Corrija o arquivo e recarregue a fonte.".into(),
            AuthIssue::Interactive => INTERACTIVE.into(),
            AuthIssue::Command => "O plugin não define um executável válido. Corrija o kubeconfig e recarregue a fonte.".into(),
            AuthIssue::Script => "Use um executável de plugin, não um arquivo .bat ou .cmd. Corrija o kubeconfig e recarregue a fonte.".into(),
            AuthIssue::Arguments => "Argumentos ou ambiente do plugin inválidos. Corrija o kubeconfig e recarregue a fonte.".into(),
            AuthIssue::Environment => "O ambiente do plugin tem uma variável que carrega código (LD_*, DYLD_* ou equivalente) ou um caminho de rede no PATH ou equivalente. Remova-a do kubeconfig e recarregue a fonte.".into(),
        }
    }
}

pub fn check(user: &AuthInfo) -> Result<(), AuthIssue> {
    if user.auth_provider.is_some() {
        return Err(AuthIssue::Legacy);
    }
    let Some(exec) = &user.exec else {
        return Ok(());
    };
    if user.token.is_some()
        || user.token_file.is_some()
        || user.username.is_some()
        || user.password.is_some()
        || user.client_certificate.is_some()
        || user.client_certificate_data.is_some()
        || user.client_key.is_some()
        || user.client_key_data.is_some()
    {
        return Err(AuthIssue::Mixed);
    }
    if !matches!(
        exec.api_version.as_deref(),
        Some("client.authentication.k8s.io/v1" | "client.authentication.k8s.io/v1beta1")
    ) {
        return Err(AuthIssue::Version);
    }
    if exec.api_version.as_deref() == Some("client.authentication.k8s.io/v1")
        && exec.interactive_mode.is_none()
    {
        return Err(AuthIssue::InteractiveMode);
    }
    if exec.interactive_mode == Some(ExecInteractiveMode::Always) {
        return Err(AuthIssue::Interactive);
    }
    if exec
        .command
        .as_ref()
        .is_none_or(|value| value.trim().is_empty() || value.contains('\0'))
    {
        return Err(AuthIssue::Command);
    }
    if cfg!(windows) && exec.command.as_deref().is_some_and(is_network_path) {
        return Err(AuthIssue::Command);
    }
    #[cfg(windows)]
    if exec.command.as_ref().is_some_and(|value| {
        let lower = value.to_ascii_lowercase();
        lower.ends_with(".bat") || lower.ends_with(".cmd")
    }) {
        return Err(AuthIssue::Script);
    }
    if exec.args.iter().flatten().any(|value| value.contains('\0'))
        || exec.env.iter().flatten().any(|env| {
            env.get("name")
                .is_none_or(|name| name.is_empty() || name.contains(['=', '\0']))
                || env.get("value").is_none_or(|value| value.contains('\0'))
        })
    {
        return Err(AuthIssue::Arguments);
    }
    if exec
        .env
        .iter()
        .flatten()
        .any(|env| is_refused_variable(&env["name"], &env["value"], cfg!(windows)))
    {
        return Err(AuthIssue::Environment);
    }
    Ok(())
}

fn validate(user: &AuthInfo) -> Result<(), String> {
    check(user).map_err(AuthIssue::message)
}

/// The user a context points to, for the diagnostics.
pub fn user_of<'a>(config: &'a Kubeconfig, context: &str) -> Option<&'a AuthInfo> {
    user_for(config, context)
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Credential {
    api_version: String,
    kind: String,
    status: Status,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Status {
    token: Option<String>,
    client_certificate_data: Option<String>,
    client_key_data: Option<String>,
    expiration_timestamp: Option<Timestamp>,
}

fn apply_output(
    config: &mut Config,
    exec: &ExecConfig,
    output: &[u8],
) -> Result<Option<Timestamp>, String> {
    let invalid = || {
        "Resposta do plugin inválida. Verifique a versão e a configuração da ferramenta do provedor.".to_string()
    };
    let credential: Credential = serde_json::from_slice(output).map_err(|_| invalid())?;
    if Some(&credential.api_version) != exec.api_version.as_ref()
        || credential.kind != "ExecCredential"
    {
        return Err(invalid());
    }
    let status = credential.status;
    if status
        .expiration_timestamp
        .is_some_and(|expiry| expiry <= Timestamp::now())
    {
        return Err(format!("O plugin devolveu credenciais expiradas. {LOGIN}"));
    }
    match (
        status.token,
        status.client_certificate_data,
        status.client_key_data,
    ) {
        (Some(token), None, None) if !token.is_empty() && !token.chars().any(char::is_control) => {
            config.auth_info.token = Some(token.into());
        }
        (None, Some(cert), Some(key)) if !cert.is_empty() && !key.is_empty() => {
            // AuthInfo expects base64 PEM, while ExecCredential carries plain PEM.
            let encode = |value: String| -> Result<String, String> {
                serde_json::to_value(k8s_openapi::ByteString(value.into_bytes()))
                    .ok()
                    .and_then(|value| value.as_str().map(str::to_string))
                    .ok_or_else(invalid)
            };
            config.auth_info.client_certificate_data = Some(encode(cert)?);
            config.auth_info.client_key_data = Some(encode(key)?.into());
        }
        _ => return Err(invalid()),
    }
    Ok(status.expiration_timestamp)
}

/// Own the child so timeout/cancellation drops it with kill_on_drop. The kube-rs
/// synchronous exec path is removed before Client construction and refresh.
pub async fn prepare(config: &mut Config, limit: Duration) -> Result<Option<Timestamp>, String> {
    validate(&config.auth_info)?;
    let Some(exec) = config.auth_info.exec.take() else {
        return Ok(None);
    };
    let program = program_of(
        exec.command.as_ref().expect("validated command"),
        std::env::var_os("PATH").as_deref(),
    )
    .ok_or_else(|| NOT_FOUND.to_string())?;
    let mut command = tokio::process::Command::new(program);
    command.args(exec.args.iter().flatten());
    for env in exec.env.iter().flatten() {
        command.env(&env["name"], &env["value"]);
    }
    let mut spec = serde_json::json!({ "interactive": false });
    if exec.provide_cluster_info {
        spec["cluster"] = serde_json::to_value(
            exec.cluster
                .as_ref()
                .ok_or_else(|| "Informações do cluster ausentes para o plugin.".to_string())?,
        )
        .map_err(|_| "Não foi possível preparar o plugin.".to_string())?;
    }
    command.env(
        "KUBERNETES_EXEC_INFO",
        serde_json::json!({
            "apiVersion": exec.api_version, "kind": "ExecCredential", "spec": spec,
        })
        .to_string(),
    );
    for name in exec.drop_env.iter().flatten() {
        command.env_remove(name);
    }
    command
        .stdin(Stdio::null())
        .stderr(Stdio::null())
        .stdout(Stdio::piped())
        .kill_on_drop(true);
    // No terminal window, and the plugin together with whatever it starts ends on a timeout, on
    // cancelling the query (the future is dropped) and when it is done: nothing it left behind keeps
    // the pipe open or runs on after the credential was read.
    ProcessTree::configure(&mut command);
    let mut child = command.spawn().map_err(|error| match error.kind() {
        std::io::ErrorKind::NotFound => NOT_FOUND.to_string(),
        std::io::ErrorKind::PermissionDenied => "Sem permissão para executar o plugin de autenticação. Confira as permissões do executável.".to_string(),
        _ => "Não foi possível iniciar o plugin de autenticação. Confira o executável e suas dependências.".to_string(),
    })?;
    // Dropping the tree (every way out of this function, a dropped future included) ends it.
    let tree = ProcessTree::new();
    if tree.attach(&child).is_err() {
        let _ = child.start_kill();
        return Err(
            "Não foi possível isolar o plugin de autenticação para encerrá-lo com segurança."
                .into(),
        );
    }
    let mut stdout = child
        .stdout
        .take()
        .expect("piped stdout")
        .take(MAX_OUTPUT + 1);
    let mut output = Vec::new();
    let run = async {
        stdout
            .read_to_end(&mut output)
            .await
            .map_err(|_| "Não foi possível ler a resposta do plugin.".to_string())?;
        if output.len() as u64 > MAX_OUTPUT {
            return Err("A resposta do plugin excede o limite de 1 MiB.".to_string());
        }
        let status = child
            .wait()
            .await
            .map_err(|_| "Não foi possível aguardar o plugin.".to_string())?;
        if !status.success() {
            return Err(format!("O plugin de autenticação falhou. {LOGIN}"));
        }
        Ok(())
    };
    tokio::time::timeout(limit, run)
        .await
        .map_err(|_| format!("Tempo limite do plugin excedido. {LOGIN}"))??;
    apply_output(config, &exec, &output)
}

#[cfg(test)]
#[path = "tests/authentication.rs"]
pub(crate) mod tests;
