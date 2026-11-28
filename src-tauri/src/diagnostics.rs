//! Diagnostics of dependencies and connectivity.
//!
//! Two read-only reports, each a list of checks. A check carries a status and a fixed `code`; the
//! screen turns the code into a sentence in the language in use, with what to do about it. The only
//! free values are a `host:port`, a program file name, a count, an HTTP status or a version, each
//! checked by `safe_value`. Nothing here forwards library text, a URL with its path or userinfo,
//! an environment value, a plugin argument, a header or a credential.
//!
//! What runs: file-system lookups (is the program there), one name lookup and a TCP connection to
//! the host that the app would reach first (the proxy, when there is one), and, only for a trusted
//! connection, the same `GET /version` as the version banner through the same cached client (so a
//! credential plugin runs the way it does for any query). Nothing is written, no other request is
//! made, and no program is started to find out if it exists.
use super::*;
use crate::connections::SourceProblem;
use crate::terminal::{self, Lookup};
use kube::config::Cluster;
use std::net::{IpAddr, SocketAddr};
use std::path::{Path, PathBuf};

/// Results of one check. `Skipped` means a step before it failed, or it does not apply.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub(crate) enum Status {
    Ok,
    Warn,
    Fail,
    Skipped,
}

#[derive(Clone, Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Check {
    pub id: &'static str,
    pub status: Status,
    pub code: &'static str,
    /// A `host:port`, a file name, a count, an HTTP status or a version; see `safe_value`.
    pub value: Option<String>,
    /// Where an address lies: `loopback`, `private` or `public`. Network steps only.
    pub scope: Option<&'static str>,
}

impl Check {
    fn new(id: &'static str, status: Status, code: &'static str) -> Self {
        Self {
            id,
            status,
            code,
            value: None,
            scope: None,
        }
    }

    fn skipped(id: &'static str) -> Self {
        Self::new(id, Status::Skipped, "skipped-previous")
    }

    fn value(mut self, value: impl Into<String>) -> Self {
        self.value = safe_value(&value.into());
        self
    }

    fn scope(mut self, scope: &'static str) -> Self {
        self.scope = Some(scope);
        self
    }
}

/// A value that may reach the screen: short, printable, one line. Anything else is dropped.
fn safe_value(text: &str) -> Option<String> {
    (!text.is_empty() && text.chars().count() <= 300 && !text.chars().any(char::is_control))
        .then(|| text.to_string())
}

/// The worst result of a list, ignoring skipped steps.
fn verdict(checks: &[Check]) -> Status {
    if checks.iter().any(|check| check.status == Status::Fail) {
        Status::Fail
    } else if checks.iter().any(|check| check.status == Status::Warn) {
        Status::Warn
    } else {
        Status::Ok
    }
}

// ---------------------------------------------------------------------------------------------
// Where things are looked for: the process environment, or a made-up one in tests.
// ---------------------------------------------------------------------------------------------

/// Names read from the environment, and nothing else: the two the app honours and the three that
/// other tools honour and the app does not.
const PROXY_USED: [&str; 2] = ["HTTPS_PROXY", "https_proxy"];
const PROXY_IGNORED: [&str; 6] = [
    "HTTP_PROXY",
    "http_proxy",
    "ALL_PROXY",
    "all_proxy",
    "NO_PROXY",
    "no_proxy",
];

#[derive(Clone, Debug, Default)]
pub(crate) struct Env {
    pub(crate) vars: HashMap<String, String>,
    pub(crate) path: Vec<PathBuf>,
    pub(crate) windows: bool,
}

impl Env {
    pub(crate) fn system() -> Self {
        let vars = PROXY_USED
            .iter()
            .chain(PROXY_IGNORED.iter())
            .filter_map(|name| {
                std::env::var(name)
                    .ok()
                    .filter(|value| !value.is_empty())
                    .map(|value| (name.to_string(), value))
            })
            .collect();
        Self {
            vars,
            path: std::env::var_os("PATH")
                .map(|value| std::env::split_paths(&value).collect())
                .unwrap_or_default(),
            windows: cfg!(windows),
        }
    }

    fn var(&self, name: &str) -> Option<&str> {
        self.vars.get(name).map(String::as_str)
    }

    /// The proxy the client library uses when the kubeconfig names none.
    fn https_proxy(&self) -> Option<&str> {
        PROXY_USED.iter().find_map(|name| self.var(name))
    }

    /// Variables other tools read and the app does not, by upper-case name.
    fn ignored_proxy_names(&self) -> Vec<String> {
        let mut names: Vec<String> = PROXY_IGNORED
            .iter()
            .filter(|name| self.var(name).is_some())
            .map(|name| name.to_ascii_uppercase())
            .collect();
        names.sort();
        names.dedup();
        names
    }
}

// ---------------------------------------------------------------------------------------------
// Addresses: `host:port` is the only part of a URL that is ever shown.
// ---------------------------------------------------------------------------------------------

#[derive(Clone, Debug, PartialEq, Eq)]
pub(crate) struct Endpoint {
    pub scheme: String,
    pub host: String,
    pub port: u16,
}

impl Endpoint {
    pub(crate) fn display(&self) -> String {
        if self.host.contains(':') {
            format!("[{}]:{}", self.host, self.port)
        } else {
            format!("{}:{}", self.host, self.port)
        }
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum EndpointError {
    /// Not a URL the app can read: no scheme, no host, a bad port or a stray character.
    Invalid,
    /// A well-formed URL with a scheme the app does not speak. Carries nothing else.
    Scheme,
}

/// Reads `scheme://[userinfo@]host[:port][/path][?query]` and keeps scheme, host and port. The
/// userinfo, path and query are dropped here and never seen again.
pub(crate) fn parse_endpoint(text: &str, schemes: &[&str]) -> Result<Endpoint, EndpointError> {
    let text = text.trim();
    if text.is_empty()
        || text.len() > 2048
        || text.chars().any(|c| c.is_control() || c.is_whitespace())
    {
        return Err(EndpointError::Invalid);
    }
    let (scheme, rest) = text.split_once("://").ok_or(EndpointError::Invalid)?;
    if scheme.is_empty()
        || !scheme
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || "+-.".contains(c))
    {
        return Err(EndpointError::Invalid);
    }
    let scheme = scheme.to_ascii_lowercase();
    let authority = rest.split(['/', '?', '#']).next().unwrap_or_default();
    let hostport = authority
        .rsplit_once('@')
        .map_or(authority, |(_, rest)| rest);
    let (host, port) = if let Some(inner) = hostport.strip_prefix('[') {
        let (host, after) = inner.split_once(']').ok_or(EndpointError::Invalid)?;
        let port = match after {
            "" => None,
            after => Some(after.strip_prefix(':').ok_or(EndpointError::Invalid)?),
        };
        if host.parse::<std::net::Ipv6Addr>().is_err() {
            return Err(EndpointError::Invalid);
        }
        (host.to_string(), port)
    } else {
        match hostport.split_once(':') {
            Some((_, port)) if port.contains(':') => return Err(EndpointError::Invalid),
            Some((host, port)) => (host.to_string(), Some(port)),
            None => (hostport.to_string(), None),
        }
    };
    if !valid_host(&host) {
        return Err(EndpointError::Invalid);
    }
    let port = match port {
        Some(port) => Some(port)
            .filter(|port| !port.is_empty() && port.chars().all(|c| c.is_ascii_digit()))
            .and_then(|port| port.parse::<u16>().ok())
            .filter(|port| *port != 0)
            .ok_or(EndpointError::Invalid)?,
        None => match scheme.as_str() {
            "https" => 443,
            "http" => 80,
            _ => 0,
        },
    };
    if !schemes.contains(&scheme.as_str()) {
        return Err(EndpointError::Scheme);
    }
    Ok(Endpoint { scheme, host, port })
}

fn valid_host(host: &str) -> bool {
    if host.parse::<IpAddr>().is_ok() {
        return true;
    }
    !host.is_empty()
        && host.len() <= 253
        && host.split('.').all(|label| {
            !label.is_empty()
                && label.len() <= 63
                && label
                    .chars()
                    .all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_')
        })
}

/// Where an address lies, to tell a VPN that is off from a tunnel that is closed.
pub(crate) fn scope_of(address: IpAddr) -> &'static str {
    let address = match address {
        IpAddr::V6(v6) => v6.to_ipv4_mapped().map_or(IpAddr::V6(v6), IpAddr::V4),
        v4 => v4,
    };
    if address.is_loopback() {
        return "loopback";
    }
    let private = match address {
        IpAddr::V4(v4) => {
            let [a, b, ..] = v4.octets();
            v4.is_private() || v4.is_link_local() || (a == 100 && (64..=127).contains(&b))
        }
        IpAddr::V6(v6) => {
            let first = v6.segments()[0];
            (first & 0xfe00) == 0xfc00 || (first & 0xffc0) == 0xfe80
        }
    };
    if private { "private" } else { "public" }
}

// ---------------------------------------------------------------------------------------------
// Programs: found by looking at the file system, never by running them.
// ---------------------------------------------------------------------------------------------

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum PluginLookup {
    Found,
    Missing,
    /// Only a `.bat`/`.cmd` of that name exists (Windows); the app does not run those.
    Script,
    /// The command is a relative path: it depends on the folder the app was started in.
    Relative,
}

fn is_file(path: &Path) -> bool {
    path.is_file()
}

fn with_extensions(base: &Path, extensions: &[&str]) -> Vec<PathBuf> {
    let mut candidates = vec![base.to_path_buf()];
    for extension in extensions {
        let mut name = base.as_os_str().to_os_string();
        name.push(extension);
        candidates.push(PathBuf::from(name));
    }
    candidates
}

pub(crate) fn find_plugin(command: &str, env: &Env) -> PluginLookup {
    find_plugin_with(command, env, &is_file)
}

/// The command comes from a kubeconfig that may not be trusted yet, so nothing is opened for a
/// network path: probing a UNC path would make Windows authenticate to the server it names.
pub(crate) fn find_plugin_with(
    command: &str,
    env: &Env,
    is_file: &dyn Fn(&Path) -> bool,
) -> PluginLookup {
    if env.windows && crate::authentication::is_network_path(command) {
        return PluginLookup::Missing;
    }
    let runnable: &[&str] = if env.windows { &[".exe", ".com"] } else { &[] };
    let scripts: &[&str] = if env.windows { &[".cmd", ".bat"] } else { &[] };
    let probe = |base: &Path| {
        if with_extensions(base, runnable).iter().any(|p| is_file(p)) {
            Some(PluginLookup::Found)
        } else if with_extensions(base, scripts)
            .iter()
            .skip(1)
            .any(|p| is_file(p))
        {
            Some(PluginLookup::Script)
        } else {
            None
        }
    };
    if command.contains(['/', '\\']) {
        let path = Path::new(command);
        if !path.is_absolute() {
            return PluginLookup::Relative;
        }
        return probe(path).unwrap_or(PluginLookup::Missing);
    }
    let mut script = false;
    for dir in env.path.iter().filter(|dir| dir.is_absolute()) {
        match probe(&dir.join(command)) {
            Some(PluginLookup::Found) => return PluginLookup::Found,
            Some(PluginLookup::Script) => script = true,
            _ => {}
        }
    }
    if script {
        PluginLookup::Script
    } else {
        PluginLookup::Missing
    }
}

fn plugin_check(command: &str, env: &Env) -> Check {
    let name = crate::authentication::public_program(command);
    let (status, code) = match find_plugin(command, env) {
        PluginLookup::Found => (Status::Ok, "plugin-found"),
        PluginLookup::Missing => (Status::Fail, "plugin-missing"),
        PluginLookup::Script => (Status::Fail, "plugin-script"),
        PluginLookup::Relative => (Status::Warn, "plugin-relative"),
    };
    let check = Check::new("plugin", status, code);
    match name {
        Some(name) => check.value(name),
        None => check,
    }
}

// ---------------------------------------------------------------------------------------------
// What the kubeconfig says, before any network.
// ---------------------------------------------------------------------------------------------

pub(crate) fn cluster_of<'a>(config: &'a Kubeconfig, context: &str) -> Option<&'a Cluster> {
    let name = &config
        .contexts
        .iter()
        .find(|row| row.name == context)?
        .context
        .as_ref()?
        .cluster;
    config
        .clusters
        .iter()
        .find(|row| &row.name == name)?
        .cluster
        .as_ref()
}

fn has_direct_credentials(user: &kube::config::AuthInfo) -> bool {
    user.token.is_some()
        || user.token_file.is_some()
        || (user.username.is_some() && user.password.is_some())
        || ((user.client_certificate.is_some() || user.client_certificate_data.is_some())
            && (user.client_key.is_some() || user.client_key_data.is_some()))
}

fn authentication_check(config: &Kubeconfig, context: &str) -> (Check, Option<String>) {
    let Some(user) = crate::authentication::user_of(config, context) else {
        return (
            Check::new("authentication", Status::Warn, "auth-missing"),
            None,
        );
    };
    if let Err(issue) = crate::authentication::check(user) {
        return (
            Check::new("authentication", Status::Fail, issue.code()),
            None,
        );
    }
    if let Some(exec) = &user.exec {
        let check = Check::new("authentication", Status::Ok, "auth-exec");
        let check = match exec
            .command
            .as_deref()
            .and_then(crate::authentication::public_program)
        {
            Some(name) => check.value(name),
            None => check,
        };
        return (check, exec.command.clone());
    }
    if has_direct_credentials(user) {
        (
            Check::new("authentication", Status::Ok, "auth-direct"),
            None,
        )
    } else {
        (
            Check::new("authentication", Status::Warn, "auth-missing"),
            None,
        )
    }
}

fn address_check(config: &Kubeconfig, context: &str) -> (Check, Option<Endpoint>) {
    let Some(server) = cluster_of(config, context)
        .and_then(|cluster| cluster.server.as_deref())
        .filter(|server| !server.trim().is_empty())
    else {
        return (Check::new("address", Status::Fail, "server-missing"), None);
    };
    match parse_endpoint(server, &["http", "https"]) {
        Ok(endpoint) => {
            let status = if endpoint.scheme == "http" {
                (Status::Warn, "server-http")
            } else {
                (Status::Ok, "server-ok")
            };
            (
                Check::new("address", status.0, status.1).value(endpoint.display()),
                Some(endpoint),
            )
        }
        Err(EndpointError::Scheme) => (Check::new("address", Status::Fail, "server-scheme"), None),
        Err(EndpointError::Invalid) => {
            (Check::new("address", Status::Fail, "server-invalid"), None)
        }
    }
}

/// The proxy the app would use: the cluster's `proxy-url`, else `HTTPS_PROXY`/`https_proxy`.
fn proxy_check(id: &'static str, kubeconfig: Option<&str>, env: &Env) -> (Check, Option<Endpoint>) {
    let kubeconfig = kubeconfig.filter(|text| !text.is_empty());
    let (text, from_kubeconfig) = match (kubeconfig, env.https_proxy()) {
        (Some(text), _) => (text, true),
        (None, Some(text)) => (text, false),
        (None, None) => return (Check::new(id, Status::Ok, "proxy-none"), None),
    };
    match parse_endpoint(text, &["http", "https"]) {
        Ok(endpoint) => (
            Check::new(
                id,
                Status::Ok,
                if from_kubeconfig {
                    "proxy-kubeconfig"
                } else {
                    "proxy-env"
                },
            )
            .value(endpoint.display()),
            Some(endpoint),
        ),
        Err(EndpointError::Scheme) => (Check::new(id, Status::Fail, "proxy-scheme"), None),
        Err(EndpointError::Invalid) => (Check::new(id, Status::Fail, "proxy-invalid"), None),
    }
}

/// What the kubeconfig and the environment say about one connection, with no network.
pub(crate) struct Plan {
    pub checks: Vec<Check>,
    /// Where the first connection goes: the proxy if there is one, else the cluster.
    pub target: Option<Endpoint>,
    pub via_proxy: bool,
}

pub(crate) fn plan(config: &Kubeconfig, context: &str, env: &Env) -> Plan {
    let (authentication, command) = authentication_check(config, context);
    let plugin = match (&command, authentication.status) {
        (Some(command), Status::Ok) => plugin_check(command, env),
        (None, Status::Ok | Status::Warn) => {
            Check::new("plugin", Status::Skipped, "not-applicable")
        }
        _ => Check::skipped("plugin"),
    };
    let (address, server) = address_check(config, context);
    let proxy_text = cluster_of(config, context).and_then(|cluster| cluster.proxy_url.as_deref());
    let (proxy, proxy_endpoint) = proxy_check("proxy", proxy_text, env);
    let via_proxy = proxy_endpoint.is_some();
    // A proxy that cannot be read stops the client from being built: nothing to measure.
    let target = if proxy.status == Status::Fail {
        None
    } else {
        proxy_endpoint.or(server)
    };
    Plan {
        checks: vec![authentication, plugin, address, proxy],
        target,
        via_proxy,
    }
}

// ---------------------------------------------------------------------------------------------
// Network: a name lookup and a TCP connection, each with a limit.
// ---------------------------------------------------------------------------------------------

/// The two network operations, so tests can make them fail on demand.
pub(crate) trait Probe {
    async fn resolve(&self, host: &str, port: u16) -> std::io::Result<Vec<SocketAddr>>;
    async fn connect(&self, address: SocketAddr) -> std::io::Result<()>;
}

pub(crate) struct System;

impl Probe for System {
    async fn resolve(&self, host: &str, port: u16) -> std::io::Result<Vec<SocketAddr>> {
        Ok(tokio::net::lookup_host((host, port)).await?.collect())
    }

    async fn connect(&self, address: SocketAddr) -> std::io::Result<()> {
        tokio::net::TcpStream::connect(address).await.map(drop)
    }
}

#[derive(Clone, Copy, Debug)]
pub(crate) struct Limits {
    pub dns: Duration,
    /// One connection attempt.
    pub connect: Duration,
    /// All attempts of one step.
    pub connect_total: Duration,
    /// Addresses tried at most.
    pub attempts: usize,
}

impl Default for Limits {
    fn default() -> Self {
        Self {
            dns: Duration::from_secs(5),
            connect: Duration::from_secs(5),
            connect_total: Duration::from_secs(10),
            attempts: 4,
        }
    }
}

/// Worse is more informative: a refusal proves the host answered, a timeout proves less.
#[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord)]
enum Reach {
    Other,
    Unreachable,
    Timeout,
    Refused,
}

fn connect_failure(error: &std::io::Error) -> Reach {
    use std::io::ErrorKind::*;
    match error.kind() {
        ConnectionRefused => Reach::Refused,
        TimedOut => Reach::Timeout,
        NetworkUnreachable | HostUnreachable | NetworkDown => Reach::Unreachable,
        _ => Reach::Other,
    }
}

async fn dns_step<P: Probe>(
    probe: &P,
    target: &Endpoint,
    limits: &Limits,
) -> (Check, Vec<SocketAddr>) {
    if let Ok(ip) = target.host.parse::<IpAddr>() {
        return (
            Check::new("dns", Status::Skipped, "dns-literal").value(target.display()),
            vec![SocketAddr::new(ip, target.port)],
        );
    }
    match tokio::time::timeout(limits.dns, probe.resolve(&target.host, target.port)).await {
        Err(_) => (
            Check::new("dns", Status::Fail, "dns-timeout").value(target.display()),
            vec![],
        ),
        Ok(Err(_)) => (
            Check::new("dns", Status::Fail, "dns-failed").value(target.display()),
            vec![],
        ),
        Ok(Ok(addresses)) if addresses.is_empty() => (
            Check::new("dns", Status::Fail, "dns-failed").value(target.display()),
            vec![],
        ),
        Ok(Ok(addresses)) => (
            Check::new("dns", Status::Ok, "dns-ok").value(addresses.len().to_string()),
            addresses,
        ),
    }
}

async fn tcp_step<P: Probe>(
    probe: &P,
    target: &Endpoint,
    addresses: &[SocketAddr],
    limits: &Limits,
) -> Check {
    let started = tokio::time::Instant::now();
    let mut worst: Option<(Reach, IpAddr)> = None;
    for address in addresses.iter().take(limits.attempts) {
        let left = limits.connect_total.saturating_sub(started.elapsed());
        if left.is_zero() {
            break;
        }
        let attempt = tokio::time::timeout(limits.connect.min(left), probe.connect(*address));
        let failure = match attempt.await {
            Ok(Ok(())) => {
                return Check::new("tcp", Status::Ok, "tcp-ok")
                    .value(target.display())
                    .scope(scope_of(address.ip()));
            }
            Ok(Err(error)) => connect_failure(&error),
            Err(_) => Reach::Timeout,
        };
        if worst.is_none_or(|(kind, _)| failure > kind) {
            worst = Some((failure, address.ip()));
        }
    }
    let (kind, ip) = worst.unwrap_or((Reach::Timeout, addresses[0].ip()));
    let code = match kind {
        Reach::Refused => "tcp-refused",
        Reach::Timeout => "tcp-timeout",
        Reach::Unreachable => "tcp-unreachable",
        Reach::Other => "tcp-failed",
    };
    Check::new("tcp", Status::Fail, code)
        .value(target.display())
        .scope(scope_of(ip))
}

// ---------------------------------------------------------------------------------------------
// The cluster: the same `GET /version` as the version banner.
// ---------------------------------------------------------------------------------------------

/// A version string is shown only if it looks like one.
fn version_value(text: &str) -> Option<String> {
    (!text.is_empty()
        && text.len() <= 40
        && text
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || "._+-".contains(c)))
    .then(|| text.to_string())
}

/// Sorts a failed request into a fixed code. The library text is never read.
fn api_failure(error: &CallError) -> Check {
    let check = |status, code| Check::new("api", status, code);
    match error {
        CallError::Timeout => check(Status::Fail, "api-timeout"),
        CallError::Kube(error) if is_tls_error(error) => check(Status::Fail, "api-tls"),
        CallError::Kube(kube::Error::Api(status)) => match status.code {
            401 => check(Status::Fail, "api-401"),
            403 => check(Status::Warn, "api-403"),
            404 => check(Status::Fail, "api-404"),
            407 => check(Status::Fail, "api-proxy-auth"),
            code @ 502..=504 => check(Status::Fail, "api-gateway").value(code.to_string()),
            code => check(Status::Fail, "api-http").value(code.to_string()),
        },
        CallError::Kube(kube::Error::HyperError(_) | kube::Error::Service(_)) => {
            check(Status::Fail, "api-network")
        }
        CallError::Kube(
            kube::Error::ProxyProtocolDisabled { .. }
            | kube::Error::ProxyProtocolUnsupported { .. },
        ) => check(Status::Fail, "proxy-scheme"),
        CallError::Kube(_) => check(Status::Fail, "api-failed"),
    }
}

fn version_check(info: &Value) -> Check {
    match cluster_version_from_json("", info) {
        Ok(version) => {
            let (status, code) = if version.supported {
                (Status::Ok, "api-ok")
            } else {
                (Status::Warn, "api-version")
            };
            let check = Check::new("api", status, code);
            match version_value(&version.git_version) {
                Some(value) => check.value(value),
                None => check,
            }
        }
        Err(_) => Check::new("api", Status::Warn, "api-version-unknown"),
    }
}

async fn api_step(cache: &ClientCache, id: &str) -> Check {
    let work = async {
        let Ok(snapshot) = cache.connections.snapshot(id) else {
            return Check::new("api", Status::Fail, "source-unavailable");
        };
        // Its own slot, with a client that never retries: a 503 or a 429 is shown, not waited out
        // behind the library's backoff. Renewing or reloading the source drops it like any other.
        let slot = format!("{}#diagnose", snapshot.cache_key);
        let built = cache
            .get_or_build(&slot, || async {
                cache.connections.ensure_current(id, &snapshot.cache_key)?;
                build_client_for(snapshot.config.clone(), &snapshot.context, Use::Write).await
            })
            .await;
        let (generation, client) = match built {
            Ok(pair) => pair,
            // A fixed message of the app (plugin, certificates, kubeconfig), never library text.
            Err(message) => return Check::new("api", Status::Fail, "api-client").value(message),
        };
        let Ok(request) = kube::core::Request::new("/version").list(&ListParams::default()) else {
            return Check::new("api", Status::Fail, "api-failed");
        };
        match call(KUBE_TIMEOUT, client.request::<Value>(request)).await {
            Ok(info) => version_check(&info),
            Err(error) => {
                if matches!(&error, CallError::Kube(kube::Error::Api(status)) if status.code == 401)
                {
                    cache.invalidate(&slot, generation).await;
                }
                api_failure(&error)
            }
        }
    };
    tokio::time::timeout(CONTEXT_DEADLINE, work)
        .await
        .unwrap_or_else(|_| Check::new("api", Status::Fail, "api-timeout"))
}

// ---------------------------------------------------------------------------------------------
// The two reports.
// ---------------------------------------------------------------------------------------------

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct ConnectivityReport {
    pub connection_id: String,
    /// `direct`, `proxy`, or `unknown` when nothing could be read.
    pub via: &'static str,
    pub verdict: Status,
    pub steps: Vec<Check>,
}

const STEP_IDS: [&str; 8] = [
    "source",
    "authentication",
    "plugin",
    "address",
    "proxy",
    "dns",
    "tcp",
    "api",
];

fn source_failure(problem: SourceProblem) -> Check {
    let code = match problem {
        SourceProblem::Unknown => "source-unknown",
        SourceProblem::Unavailable => "source-unavailable",
        SourceProblem::Untrusted => "source-untrusted",
    };
    Check::new("source", Status::Fail, code)
}

fn finish(connection_id: &str, via: &'static str, steps: Vec<Check>) -> ConnectivityReport {
    debug_assert!(steps.iter().map(|s| s.id).eq(STEP_IDS));
    ConnectivityReport {
        connection_id: connection_id.to_string(),
        via,
        verdict: verdict(&steps),
        steps,
    }
}

pub(crate) async fn diagnose_with<P: Probe>(
    cache: &ClientCache,
    id: &str,
    env: &Env,
    probe: &P,
    limits: &Limits,
) -> ConnectivityReport {
    let snapshot = match cache.connections.snapshot(id) {
        Ok(snapshot) => snapshot,
        Err(_) => {
            let problem = cache
                .connections
                .problem(id)
                .unwrap_or(SourceProblem::Unavailable);
            let mut steps = vec![source_failure(problem)];
            steps.extend(STEP_IDS[1..].iter().map(|id| Check::skipped(id)));
            return finish(id, "unknown", steps);
        }
    };
    let Plan {
        checks,
        target,
        via_proxy,
    } = plan(&snapshot.config, &snapshot.context, env);
    let mut steps = vec![Check::new("source", Status::Ok, "source-ready")];
    steps.extend(checks);
    match &target {
        Some(target) => {
            let (dns, addresses) = dns_step(probe, target, limits).await;
            let tcp = if addresses.is_empty() {
                Check::skipped("tcp")
            } else {
                tcp_step(probe, target, &addresses, limits).await
            };
            steps.push(dns);
            steps.push(tcp);
        }
        None => {
            steps.push(Check::skipped("dns"));
            steps.push(Check::skipped("tcp"));
        }
    }
    let blocked = steps.iter().any(|step| step.status == Status::Fail);
    steps.push(if blocked {
        Check::skipped("api")
    } else {
        api_step(cache, id).await
    });
    let via = match (&target, via_proxy) {
        (None, _) => "unknown",
        (Some(_), true) => "proxy",
        (Some(_), false) => "direct",
    };
    finish(id, via, steps)
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct EnvironmentReport {
    pub platform: &'static str,
    pub verdict: Status,
    pub checks: Vec<Check>,
}

const MAX_PROGRAMS: usize = 20;

pub(crate) fn environment_with(
    overview: &connections::Overview,
    env: &Env,
    lookup: &Lookup,
) -> EnvironmentReport {
    let mut checks = Vec::new();
    checks.push(if overview.contexts == 0 {
        Check::new("connections", Status::Warn, "connections-none")
    } else {
        Check::new("connections", Status::Ok, "connections-loaded")
            .value(overview.contexts.to_string())
    });
    if overview.unavailable > 0 {
        checks.push(
            Check::new("connections", Status::Warn, "connections-unavailable")
                .value(overview.unavailable.to_string()),
        );
    }
    let untrusted = overview
        .contexts
        .saturating_sub(overview.trusted + overview.unavailable);
    if untrusted > 0 {
        checks.push(
            Check::new("connections", Status::Warn, "connections-untrusted")
                .value(untrusted.to_string()),
        );
    }

    let path = std::env::join_paths(&env.path).ok();
    checks.push(match kubectl::locate(None, path) {
        Ok(binary) => {
            Check::new("kubectl", Status::Ok, "kubectl-found").value(match binary.origin {
                kubectl::Origin::Configured => "configured",
                kubectl::Origin::Path => "path",
            })
        }
        Err(_) => Check::new("kubectl", Status::Warn, "kubectl-missing"),
    });

    let shells = terminal::detect(lookup);
    checks.push(if shells.is_empty() {
        Check::new("shells", Status::Warn, "shells-none")
    } else {
        Check::new("shells", Status::Ok, "shells-found").value(shells.len().to_string())
    });

    checks.push(proxy_check("proxy", None, env).0);
    let ignored = env.ignored_proxy_names();
    if !ignored.is_empty() {
        checks.push(Check::new("proxy", Status::Warn, "proxy-ignored").value(ignored.join(", ")));
    }

    let mut seen = Vec::new();
    for command in &overview.commands {
        let key = crate::authentication::public_program(command).unwrap_or_else(|| command.clone());
        if seen.contains(&key) || seen.len() >= MAX_PROGRAMS {
            continue;
        }
        seen.push(key);
        checks.push(plugin_check(command, env));
    }
    EnvironmentReport {
        platform: if cfg!(windows) {
            "windows"
        } else if cfg!(target_os = "macos") {
            "macos"
        } else {
            "linux"
        },
        verdict: verdict(&checks),
        checks,
    }
}

/// Local only: files and the environment. No cluster is contacted and nothing is started.
#[tauri::command]
pub(crate) fn diagnose_environment(cache: State<'_, ClientCache>) -> EnvironmentReport {
    environment_with(
        &cache.connections.overview(),
        &Env::system(),
        &Lookup::system(),
    )
}

/// A handle is short text; anything else is not one of ours.
pub(crate) fn check_id(id: &str) -> Result<(), String> {
    if id.is_empty() || id.len() > 64 || id.chars().any(char::is_control) {
        return Err("Selecione uma conexão válida.".into());
    }
    Ok(())
}

/// Checks the way from this computer to the cluster of one connection, step by step. The id is a
/// session handle; an unknown, unavailable or untrusted one is a result, not an error.
#[tauri::command]
pub(crate) async fn diagnose_connection(
    cache: State<'_, ClientCache>,
    connection_id: String,
) -> Result<ConnectivityReport, String> {
    check_id(&connection_id)?;
    Ok(diagnose_with(
        &cache,
        &connection_id,
        &Env::system(),
        &System,
        &Limits::default(),
    )
    .await)
}

#[cfg(test)]
#[path = "tests/diagnostics.rs"]
mod tests;
