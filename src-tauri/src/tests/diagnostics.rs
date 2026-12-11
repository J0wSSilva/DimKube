//! Diagnostics without a cluster: addresses, programs, the plan read from a kubeconfig, the
//! network steps with probes that fail on demand, and the rule that no report carries a secret.
use super::*;
use std::io::ErrorKind;
use std::net::{Ipv4Addr, Ipv6Addr};

fn temp_dir(tag: &str) -> PathBuf {
    let dir = std::env::temp_dir().join(format!("dimkube diag {tag} {}", std::process::id()));
    let _ = std::fs::remove_dir_all(&dir);
    std::fs::create_dir_all(&dir).unwrap();
    dir
}

fn touch(dir: &Path, name: &str) -> PathBuf {
    let path = dir.join(name);
    std::fs::write(&path, "synthetic program").unwrap();
    path
}

fn env_with(path: Vec<PathBuf>, windows: bool, vars: &[(&str, &str)]) -> Env {
    Env {
        vars: vars
            .iter()
            .map(|(name, value)| (name.to_string(), value.to_string()))
            .collect(),
        path,
        windows,
    }
}

fn kubeconfig(server: &str, user: &str, proxy: Option<&str>) -> Kubeconfig {
    let proxy = proxy.map_or(String::new(), |url| format!("    proxy-url: {url}\n"));
    Kubeconfig::from_yaml(&format!(
        "apiVersion: v1\nkind: Config\nclusters:\n- name: c\n  cluster:\n    server: {server}\n{proxy}users:\n- name: u\n  user:\n{user}contexts:\n- name: ctx\n  context:\n    cluster: c\n    user: u\n"
    ))
    .unwrap()
}

const TOKEN: &str = "      token: synthetic-token-secret\n";
const EXEC: &str = "      exec:\n        command: synthetic-plugin\n        apiVersion: client.authentication.k8s.io/v1\n        interactiveMode: Never\n";

fn codes(plan: &Plan) -> Vec<(&'static str, &'static str)> {
    plan.checks.iter().map(|c| (c.id, c.code)).collect()
}

fn endpoint(text: &str) -> Result<Endpoint, EndpointError> {
    parse_endpoint(text, &["http", "https"])
}

#[test]
fn endpoints_keep_only_scheme_host_and_port() {
    for (text, scheme, host, port, shown) in [
        (
            "https://cluster.example:6443",
            "https",
            "cluster.example",
            6443,
            "cluster.example:6443",
        ),
        (
            "https://cluster.example",
            "https",
            "cluster.example",
            443,
            "cluster.example:443",
        ),
        (
            "http://cluster.example",
            "http",
            "cluster.example",
            80,
            "cluster.example:80",
        ),
        (
            "HTTPS://Cluster.Example:1/",
            "https",
            "Cluster.Example",
            1,
            "Cluster.Example:1",
        ),
        (
            "https://10.0.0.5:6443/api?x=1#y",
            "https",
            "10.0.0.5",
            6443,
            "10.0.0.5:6443",
        ),
        ("https://[::1]:6443", "https", "::1", 6443, "[::1]:6443"),
        (
            "https://[fd00::5]",
            "https",
            "fd00::5",
            443,
            "[fd00::5]:443",
        ),
        (
            "  https://a_b.c-d.example:65535  ",
            "https",
            "a_b.c-d.example",
            65535,
            "a_b.c-d.example:65535",
        ),
        // Userinfo, path, query and fragment never survive.
        (
            "https://user:pass-secret@cluster.example:6443/secret/path?token=secret#frag",
            "https",
            "cluster.example",
            6443,
            "cluster.example:6443",
        ),
        (
            "https://a@b@cluster.example",
            "https",
            "cluster.example",
            443,
            "cluster.example:443",
        ),
    ] {
        let parsed = endpoint(text).unwrap_or_else(|e| panic!("{text}: {e:?}"));
        assert_eq!(
            (parsed.scheme.as_str(), parsed.host.as_str(), parsed.port),
            (scheme, host, port),
            "{text}"
        );
        assert_eq!(parsed.display(), shown, "{text}");
        let shown = parsed.display();
        for secret in ["pass-secret", "user", "secret", "token", "frag", "?"] {
            assert!(!shown.contains(secret), "{text} leaked {secret}");
        }
    }
}

#[test]
fn endpoints_that_are_not_urls_are_invalid_and_foreign_schemes_are_named_as_such() {
    for text in [
        "",
        "   ",
        "cluster.example:6443",
        "://cluster.example",
        "https://",
        "https:///path",
        "https://:6443",
        "https://cluster.example:0",
        "https://cluster.example:65536",
        "https://cluster.example:+443",
        "https://cluster.example:-1",
        "https://cluster.example:abc",
        "https://cluster.example:",
        "https://cluster.example:443:443",
        "https://[::1",
        "https://[::1]6443",
        "https://[nothex]:1",
        "https://cluster..example",
        "https://.cluster.example",
        "https://cluster example",
        "https://clusté.example",
        "https://cluster.example\u{7}",
        "https://cluster\n.example",
        "ht tp://cluster.example",
        "ht!tp://cluster.example",
    ] {
        assert_eq!(endpoint(text), Err(EndpointError::Invalid), "{text:?}");
    }
    let long_label = format!("https://{}.example", "a".repeat(64));
    assert_eq!(endpoint(&long_label), Err(EndpointError::Invalid));
    let long_host = format!("https://{}", vec!["a".repeat(60); 5].join("."));
    assert_eq!(endpoint(&long_host), Err(EndpointError::Invalid));
    let long_url = format!("https://cluster.example/{}", "a".repeat(2100));
    assert_eq!(endpoint(&long_url), Err(EndpointError::Invalid));
    for text in [
        "socks5://proxy.example:1080",
        "ftp://cluster.example",
        "file://cluster.example",
        "tcp://127.0.0.1:1",
    ] {
        assert_eq!(endpoint(text), Err(EndpointError::Scheme), "{text}");
    }
}

#[test]
fn address_scopes_separate_a_tunnel_from_a_vpn_from_the_internet() {
    for (text, scope) in [
        ("127.0.0.1", "loopback"),
        ("127.5.5.5", "loopback"),
        ("::1", "loopback"),
        ("10.0.0.1", "private"),
        ("10.255.255.255", "private"),
        ("172.16.0.1", "private"),
        ("172.31.255.255", "private"),
        ("172.32.0.1", "public"),
        ("172.15.0.1", "public"),
        ("192.168.1.1", "private"),
        ("169.254.10.10", "private"),
        ("100.64.0.1", "private"),
        ("100.127.255.255", "private"),
        ("100.128.0.1", "public"),
        ("100.63.0.1", "public"),
        ("8.8.8.8", "public"),
        ("fd00::1", "private"),
        ("fc00::1", "private"),
        ("fe80::1", "private"),
        ("2001:db8::1", "public"),
        ("::ffff:10.0.0.1", "private"),
        ("::ffff:127.0.0.1", "loopback"),
        ("::ffff:8.8.8.8", "public"),
    ] {
        assert_eq!(scope_of(text.parse().unwrap()), scope, "{text}");
    }
}

#[test]
fn a_program_is_found_by_looking_at_files_never_by_running_it() {
    let dir = temp_dir("plugins");
    let other = temp_dir("plugins-other");
    touch(&dir, "aws");
    touch(&other, "kubelogin.exe");
    touch(&other, "gcloud.cmd");
    touch(&other, "az.bat");
    let unix = env_with(vec![dir.clone(), other.clone()], false, &[]);
    assert_eq!(find_plugin("aws", &unix), PluginLookup::Found);
    // Unix does not add extensions: the file name is the whole name.
    assert_eq!(find_plugin("kubelogin", &unix), PluginLookup::Missing);
    assert_eq!(find_plugin("kubelogin.exe", &unix), PluginLookup::Found);
    assert_eq!(find_plugin("nowhere", &unix), PluginLookup::Missing);
    let windows = env_with(vec![other.clone(), dir.clone()], true, &[]);
    assert_eq!(find_plugin("kubelogin", &windows), PluginLookup::Found);
    assert_eq!(find_plugin("gcloud", &windows), PluginLookup::Script);
    assert_eq!(find_plugin("az", &windows), PluginLookup::Script);
    assert_eq!(find_plugin("aws", &windows), PluginLookup::Found);
    // A runnable one anywhere on the path wins over a script earlier on it.
    touch(&dir, "gcloud.exe");
    assert_eq!(find_plugin("gcloud", &windows), PluginLookup::Found);
    // Absolute paths are checked as given; relative ones depend on the working directory.
    let absolute = dir.join("aws");
    assert_eq!(
        find_plugin(&absolute.to_string_lossy(), &unix),
        PluginLookup::Found
    );
    assert_eq!(
        find_plugin(&dir.join("absent").to_string_lossy(), &unix),
        PluginLookup::Missing
    );
    assert_eq!(find_plugin("./aws", &unix), PluginLookup::Relative);
    assert_eq!(find_plugin("bin\\aws", &windows), PluginLookup::Relative);
    assert_eq!(find_plugin("../aws", &unix), PluginLookup::Relative);
    // A relative entry of PATH is never searched: a working directory must not decide what runs.
    let relative_path = env_with(vec![PathBuf::from("relative-dir"), dir.clone()], false, &[]);
    assert_eq!(find_plugin("aws", &relative_path), PluginLookup::Found);
    let only_relative = env_with(vec![PathBuf::from(".")], false, &[]);
    assert_eq!(find_plugin("aws", &only_relative), PluginLookup::Missing);
    assert_eq!(
        find_plugin("aws", &env_with(vec![], false, &[])),
        PluginLookup::Missing
    );
    // A directory with the name is not a program.
    std::fs::create_dir_all(dir.join("folder")).unwrap();
    assert_eq!(find_plugin("folder", &unix), PluginLookup::Missing);
}

#[test]
fn a_plugin_check_names_the_file_only_when_the_name_is_plain() {
    let dir = temp_dir("plugin-names");
    touch(&dir, "aws");
    let env = env_with(vec![dir.clone()], false, &[]);
    let found = plugin_check("aws", &env);
    assert_eq!((found.status, found.code), (Status::Ok, "plugin-found"));
    assert_eq!(found.value.as_deref(), Some("aws"));
    let full = plugin_check(&dir.join("aws").to_string_lossy(), &env);
    assert_eq!(
        full.value.as_deref(),
        Some("aws"),
        "only the file name is public"
    );
    let spaced = dir.join("with space");
    std::fs::create_dir_all(&spaced).unwrap();
    touch(&spaced, "tool");
    let unusual = plugin_check(&spaced.join("tool").to_string_lossy(), &env);
    assert_eq!(unusual.code, "plugin-found");
    assert_eq!(unusual.value.as_deref(), Some("tool"));
    let odd = plugin_check("we ird;name", &env);
    assert_eq!((odd.status, odd.code), (Status::Fail, "plugin-missing"));
    assert_eq!(odd.value, None, "an unusual name is not echoed");
    assert_eq!(
        plugin_check("./aws", &env).status,
        Status::Warn,
        "relative is a warning"
    );
}

#[test]
fn the_plan_reads_authentication_address_and_proxy_from_the_kubeconfig() {
    let dir = temp_dir("plan");
    touch(&dir, "synthetic-plugin");
    let env = env_with(vec![dir], false, &[]);

    let plan_ok = plan(
        &kubeconfig("https://cluster.example:6443", TOKEN, None),
        "ctx",
        &env,
    );
    assert_eq!(
        codes(&plan_ok),
        [
            ("authentication", "auth-direct"),
            ("plugin", "not-applicable"),
            ("address", "server-ok"),
            ("proxy", "proxy-none"),
        ]
    );
    assert_eq!(
        plan_ok.target.as_ref().unwrap().display(),
        "cluster.example:6443"
    );
    assert!(!plan_ok.via_proxy);

    let with_exec = plan(
        &kubeconfig("https://cluster.example", EXEC, None),
        "ctx",
        &env,
    );
    assert_eq!(
        codes(&with_exec)[..2],
        [("authentication", "auth-exec"), ("plugin", "plugin-found")]
    );
    assert_eq!(
        with_exec.checks[0].value.as_deref(),
        Some("synthetic-plugin")
    );

    let no_plugin = plan(
        &kubeconfig("https://cluster.example", EXEC, None),
        "ctx",
        &env_with(vec![], false, &[]),
    );
    assert_eq!(codes(&no_plugin)[1], ("plugin", "plugin-missing"));
    assert_eq!(no_plugin.checks[1].status, Status::Fail);
    // The network is still measured when the plugin is missing: the report separates the causes.
    assert!(no_plugin.target.is_some());

    // The cluster's proxy-url wins over the environment; both are shown as host:port only.
    let env_proxy = env_with(
        vec![],
        false,
        &[("HTTPS_PROXY", "http://envuser:env-secret@env-proxy:3128/x")],
    );
    let from_env = plan(
        &kubeconfig("https://cluster.example", TOKEN, None),
        "ctx",
        &env_proxy,
    );
    assert_eq!(from_env.checks[3].code, "proxy-env");
    assert_eq!(from_env.checks[3].value.as_deref(), Some("env-proxy:3128"));
    assert!(from_env.via_proxy);
    assert_eq!(
        from_env.target.as_ref().unwrap().display(),
        "env-proxy:3128"
    );
    let lowercase = env_with(vec![], false, &[("https_proxy", "https://lower-proxy")]);
    let from_lower = plan(
        &kubeconfig("https://cluster.example", TOKEN, None),
        "ctx",
        &lowercase,
    );
    assert_eq!(
        from_lower.checks[3].value.as_deref(),
        Some("lower-proxy:443")
    );
    let from_file = plan(
        &kubeconfig(
            "https://cluster.example",
            TOKEN,
            Some("http://fileuser:file-secret@file-proxy:8080"),
        ),
        "ctx",
        &env_proxy,
    );
    assert_eq!(from_file.checks[3].code, "proxy-kubeconfig");
    assert_eq!(
        from_file.checks[3].value.as_deref(),
        Some("file-proxy:8080")
    );
    // An empty proxy-url falls back to the environment, like the client library does.
    let empty = plan(
        &kubeconfig("https://cluster.example", TOKEN, Some("''")),
        "ctx",
        &env_proxy,
    );
    assert_eq!(empty.checks[3].code, "proxy-env");
    // HTTP_PROXY, ALL_PROXY and NO_PROXY are not read by the client: they decide nothing.
    let ignored = env_with(
        vec![],
        false,
        &[
            ("HTTP_PROXY", "http://x:1"),
            ("ALL_PROXY", "http://y:1"),
            ("NO_PROXY", "cluster.example"),
        ],
    );
    let none = plan(
        &kubeconfig("https://cluster.example", TOKEN, None),
        "ctx",
        &ignored,
    );
    assert_eq!(none.checks[3].code, "proxy-none");
    assert!(!none.via_proxy);
}

#[test]
fn authentication_problems_are_named_by_a_fixed_code_without_echoing_the_file() {
    let env = env_with(vec![], false, &[]);
    let legacy = "      auth-provider:\n        name: gcp\n        config:\n          access-token: synthetic-legacy-secret\n";
    let mixed = format!("{TOKEN}{EXEC}");
    let version =
        "      exec:\n        command: synthetic-plugin\n        apiVersion: example/v9\n";
    let no_mode = "      exec:\n        command: synthetic-plugin\n        apiVersion: client.authentication.k8s.io/v1\n";
    let always = "      exec:\n        command: synthetic-plugin\n        apiVersion: client.authentication.k8s.io/v1\n        interactiveMode: Always\n";
    let no_command = "      exec:\n        apiVersion: client.authentication.k8s.io/v1\n        interactiveMode: Never\n";
    for (user, code) in [
        (legacy.to_string(), "auth-legacy"),
        (mixed, "auth-mixed"),
        (version.to_string(), "auth-version"),
        (no_mode.to_string(), "auth-interactive-mode"),
        (always.to_string(), "auth-interactive"),
        (no_command.to_string(), "auth-command"),
    ] {
        let plan = plan(
            &kubeconfig("https://cluster.example", &user, None),
            "ctx",
            &env,
        );
        assert_eq!(plan.checks[0].code, code);
        assert_eq!(plan.checks[0].status, Status::Fail);
        assert_eq!(
            plan.checks[1].code, "skipped-previous",
            "no plugin lookup after {code}"
        );
        // The address and the proxy are still read.
        assert_eq!(plan.checks[2].code, "server-ok");
        assert!(
            !serde_json::to_string(&plan.checks)
                .unwrap()
                .contains("synthetic")
        );
    }
    // A user with no credentials at all is a warning, not a failure: some clusters allow it.
    let anonymous = plan(
        &kubeconfig(
            "https://cluster.example",
            "      username: only-a-name\n",
            None,
        ),
        "ctx",
        &env,
    );
    assert_eq!(
        (anonymous.checks[0].status, anonymous.checks[0].code),
        (Status::Warn, "auth-missing")
    );
    let unknown_context = plan(
        &kubeconfig("https://cluster.example", TOKEN, None),
        "other",
        &env,
    );
    assert_eq!(unknown_context.checks[0].code, "auth-missing");
    assert_eq!(unknown_context.checks[2].code, "server-missing");
    // Certificate and password pairs count as credentials; half a pair does not.
    let cert = "      client-certificate-data: c3ludGhldGlj\n      client-key-data: c3ludGhldGlj\n";
    assert_eq!(
        plan(
            &kubeconfig("https://cluster.example", cert, None),
            "ctx",
            &env
        )
        .checks[0]
            .code,
        "auth-direct"
    );
    let half = "      client-certificate-data: c3ludGhldGlj\n";
    assert_eq!(
        plan(
            &kubeconfig("https://cluster.example", half, None),
            "ctx",
            &env
        )
        .checks[0]
            .code,
        "auth-missing"
    );
    let basic = "      username: someone\n      password: synthetic-password\n";
    assert_eq!(
        plan(
            &kubeconfig("https://cluster.example", basic, None),
            "ctx",
            &env
        )
        .checks[0]
            .code,
        "auth-direct"
    );
}

#[test]
fn server_and_proxy_problems_have_codes_and_stop_the_network_steps() {
    let env = env_with(vec![], false, &[]);
    for (server, code, status) in [
        ("''", "server-missing", Status::Fail),
        ("not-a-url", "server-invalid", Status::Fail),
        ("https://", "server-invalid", Status::Fail),
        ("ftp://cluster.example", "server-scheme", Status::Fail),
        ("http://cluster.example:8080", "server-http", Status::Warn),
        ("https://cluster.example", "server-ok", Status::Ok),
    ] {
        let plan = plan(&kubeconfig(server, TOKEN, None), "ctx", &env);
        assert_eq!(
            (plan.checks[2].code, plan.checks[2].status),
            (code, status),
            "{server}"
        );
        assert_eq!(plan.target.is_some(), status != Status::Fail, "{server}");
    }
    for (proxy, code) in [
        ("socks5://proxy.example:1080", "proxy-scheme"),
        ("ftp://proxy.example", "proxy-scheme"),
        ("proxy.example:3128", "proxy-invalid"),
        ("http://", "proxy-invalid"),
    ] {
        let plan = plan(
            &kubeconfig("https://cluster.example", TOKEN, Some(proxy)),
            "ctx",
            &env,
        );
        assert_eq!(
            (plan.checks[3].code, plan.checks[3].status),
            (code, Status::Fail),
            "{proxy}"
        );
        assert!(
            plan.target.is_none(),
            "a proxy that cannot be read stops the client: {proxy}"
        );
        assert_eq!(
            plan.checks[3].value, None,
            "the rejected text is not echoed: {proxy}"
        );
    }
    // A cluster in the file that the context does not name is not used.
    let wrong = Kubeconfig::from_yaml("apiVersion: v1\nkind: Config\nclusters:\n- name: other\n  cluster:\n    server: https://other.example\ncontexts:\n- name: ctx\n  context:\n    cluster: missing\n").unwrap();
    assert_eq!(plan(&wrong, "ctx", &env).checks[2].code, "server-missing");
}

enum Reply {
    Ok,
    Err(ErrorKind),
    Hang,
}

type Resolver = Box<dyn Fn(&str, u16) -> Reply2 + Send + Sync>;
type Connector = Box<dyn Fn(SocketAddr) -> Reply + Send + Sync>;

struct Fake {
    resolve: Resolver,
    connect: Connector,
    connects: Mutex<Vec<SocketAddr>>,
}

enum Reply2 {
    Addresses(Vec<SocketAddr>),
    Err(ErrorKind),
    Hang,
}

impl Probe for Fake {
    async fn resolve(&self, host: &str, port: u16) -> std::io::Result<Vec<SocketAddr>> {
        match (self.resolve)(host, port) {
            Reply2::Addresses(list) => Ok(list),
            Reply2::Err(kind) => Err(kind.into()),
            Reply2::Hang => std::future::pending().await,
        }
    }

    async fn connect(&self, address: SocketAddr) -> std::io::Result<()> {
        self.connects.lock().unwrap().push(address);
        match (self.connect)(address) {
            Reply::Ok => Ok(()),
            Reply::Err(kind) => Err(kind.into()),
            Reply::Hang => std::future::pending().await,
        }
    }
}

fn fake(
    resolve: impl Fn(&str, u16) -> Reply2 + Send + Sync + 'static,
    connect: impl Fn(SocketAddr) -> Reply + Send + Sync + 'static,
) -> Fake {
    Fake {
        resolve: Box::new(resolve),
        connect: Box::new(connect),
        connects: Mutex::new(vec![]),
    }
}

fn v4(a: u8, b: u8, c: u8, d: u8, port: u16) -> SocketAddr {
    SocketAddr::new(IpAddr::V4(Ipv4Addr::new(a, b, c, d)), port)
}

fn quick() -> Limits {
    Limits {
        dns: Duration::from_millis(40),
        connect: Duration::from_millis(40),
        connect_total: Duration::from_millis(120),
        attempts: 4,
    }
}

fn target(host: &str, port: u16) -> Endpoint {
    Endpoint {
        scheme: "https".into(),
        host: host.into(),
        port,
    }
}

#[test]
fn a_name_that_resolves_then_connects_reports_where_the_address_lies() {
    tauri::async_runtime::block_on(async {
        let probe = fake(
            |_, port| Reply2::Addresses(vec![v4(10, 1, 2, 3, port)]),
            |_| Reply::Ok,
        );
        let target = target("cluster.example", 6443);
        let (dns, addresses) = dns_step(&probe, &target, &quick()).await;
        assert_eq!((dns.status, dns.code), (Status::Ok, "dns-ok"));
        assert_eq!(dns.value.as_deref(), Some("1"));
        let tcp = tcp_step(&probe, &target, &addresses, &quick()).await;
        assert_eq!(
            (tcp.status, tcp.code, tcp.scope),
            (Status::Ok, "tcp-ok", Some("private"))
        );
        assert_eq!(tcp.value.as_deref(), Some("cluster.example:6443"));
    });
}

#[test]
fn name_lookup_failures_are_named_and_never_reach_the_connection() {
    tauri::async_runtime::block_on(async {
        let target = target("gone.example", 443);
        for (reply, code) in [
            (Reply2::Err(ErrorKind::NotFound), "dns-failed"),
            (Reply2::Err(ErrorKind::Other), "dns-failed"),
            (Reply2::Addresses(vec![]), "dns-failed"),
            (Reply2::Hang, "dns-timeout"),
        ] {
            let reply = Mutex::new(Some(reply));
            let probe = fake(
                move |_, _| reply.lock().unwrap().take().unwrap(),
                |_| Reply::Ok,
            );
            let (dns, addresses) = dns_step(&probe, &target, &quick()).await;
            assert_eq!((dns.status, dns.code), (Status::Fail, code));
            assert_eq!(dns.value.as_deref(), Some("gone.example:443"));
            assert!(addresses.is_empty());
            assert!(probe.connects.lock().unwrap().is_empty());
        }
    });
}

#[test]
fn an_address_literal_skips_the_name_lookup() {
    tauri::async_runtime::block_on(async {
        let probe = fake(|_, _| panic!("a literal needs no lookup"), |_| Reply::Ok);
        for (host, scope) in [
            ("127.0.0.1", "loopback"),
            ("10.9.8.7", "private"),
            ("::1", "loopback"),
            ("8.8.4.4", "public"),
        ] {
            let target = target(host, 6443);
            let (dns, addresses) = dns_step(&probe, &target, &quick()).await;
            assert_eq!((dns.status, dns.code), (Status::Skipped, "dns-literal"));
            assert_eq!(addresses.len(), 1);
            assert_eq!(addresses[0].port(), 6443);
            let tcp = tcp_step(&probe, &target, &addresses, &quick()).await;
            assert_eq!(tcp.scope, Some(scope), "{host}");
        }
    });
}

#[test]
fn connection_failures_are_told_apart_and_the_most_informative_one_wins() {
    tauri::async_runtime::block_on(async {
        let target = target("cluster.example", 443);
        let cases: [(ErrorKind, &str); 7] = [
            (ErrorKind::ConnectionRefused, "tcp-refused"),
            (ErrorKind::TimedOut, "tcp-timeout"),
            (ErrorKind::NetworkUnreachable, "tcp-unreachable"),
            (ErrorKind::HostUnreachable, "tcp-unreachable"),
            (ErrorKind::NetworkDown, "tcp-unreachable"),
            (ErrorKind::PermissionDenied, "tcp-failed"),
            (ErrorKind::ConnectionReset, "tcp-failed"),
        ];
        for (kind, code) in cases {
            let probe = fake(
                |_, _| Reply2::Err(ErrorKind::Other),
                move |_| Reply::Err(kind),
            );
            let tcp = tcp_step(&probe, &target, &[v4(10, 0, 0, 9, 443)], &quick()).await;
            assert_eq!(
                (tcp.status, tcp.code, tcp.scope),
                (Status::Fail, code, Some("private")),
                "{kind:?}"
            );
        }
        let hang = fake(|_, _| Reply2::Err(ErrorKind::Other), |_| Reply::Hang);
        let tcp = tcp_step(&hang, &target, &[v4(10, 0, 0, 9, 443)], &quick()).await;
        assert_eq!((tcp.code, tcp.scope), ("tcp-timeout", Some("private")));

        // Several addresses: the first that answers wins, a refusal is kept over a timeout.
        let mixed = fake(
            |_, _| Reply2::Err(ErrorKind::Other),
            |address| match address.ip() {
                IpAddr::V4(ip) if ip.octets()[3] == 1 => Reply::Hang,
                IpAddr::V4(ip) if ip.octets()[3] == 2 => Reply::Err(ErrorKind::ConnectionRefused),
                _ => Reply::Ok,
            },
        );
        let refused = tcp_step(
            &mixed,
            &target,
            &[v4(8, 8, 8, 1, 443), v4(127, 0, 0, 2, 443)],
            &quick(),
        )
        .await;
        assert_eq!(
            (refused.code, refused.scope),
            ("tcp-refused", Some("loopback"))
        );
        let later_ok = tcp_step(
            &mixed,
            &target,
            &[v4(8, 8, 8, 1, 443), v4(8, 8, 8, 3, 443)],
            &quick(),
        )
        .await;
        assert_eq!(
            (later_ok.status, later_ok.code, later_ok.scope),
            (Status::Ok, "tcp-ok", Some("public"))
        );

        // At most `attempts` addresses, and never past the total budget.
        let all_fail = fake(
            |_, _| Reply2::Err(ErrorKind::Other),
            |_| Reply::Err(ErrorKind::ConnectionRefused),
        );
        let many: Vec<_> = (1..=9).map(|n| v4(10, 0, 0, n, 443)).collect();
        let tcp = tcp_step(&all_fail, &target, &many, &quick()).await;
        assert_eq!(tcp.code, "tcp-refused");
        assert_eq!(all_fail.connects.lock().unwrap().len(), 4);
        let slow = fake(|_, _| Reply2::Err(ErrorKind::Other), |_| Reply::Hang);
        let started = std::time::Instant::now();
        let tcp = tcp_step(&slow, &target, &many, &quick()).await;
        assert_eq!(tcp.code, "tcp-timeout");
        assert!(
            started.elapsed() < Duration::from_millis(600),
            "{:?}",
            started.elapsed()
        );
        assert!(
            slow.connects.lock().unwrap().len() <= 3,
            "the total budget ends the loop"
        );
    });
}

#[test]
fn request_failures_are_sorted_into_fixed_codes_without_reading_the_library_text() {
    let api = |code: u16| {
        CallError::Kube(kube::Error::Api(
            kube::core::Status::failure("synthetic-secret https://private.invalid", "Reason")
                .with_code(code)
                .boxed(),
        ))
    };
    for (error, status, code, value) in [
        (CallError::Timeout, Status::Fail, "api-timeout", None),
        (api(401), Status::Fail, "api-401", None),
        (api(403), Status::Warn, "api-403", None),
        (api(404), Status::Fail, "api-404", None),
        (api(407), Status::Fail, "api-proxy-auth", None),
        (api(502), Status::Fail, "api-gateway", Some("502")),
        (api(503), Status::Fail, "api-gateway", Some("503")),
        (api(504), Status::Fail, "api-gateway", Some("504")),
        (api(500), Status::Fail, "api-http", Some("500")),
        (api(429), Status::Fail, "api-http", Some("429")),
        (
            CallError::Kube(kube::Error::Auth(kube::client::AuthError::MissingCommand)),
            Status::Fail,
            "api-failed",
            None,
        ),
    ] {
        let check = api_failure(&error);
        assert_eq!((check.id, check.status, check.code), ("api", status, code));
        assert_eq!(check.value.as_deref(), value);
        let json = serde_json::to_string(&check).unwrap();
        assert!(
            !json.contains("synthetic") && !json.contains("private.invalid"),
            "{json}"
        );
    }
}

#[test]
fn the_version_answer_is_graded_and_odd_values_are_not_shown() {
    use serde_json::json;
    let supported = version_check(&json!({"major": "1", "minor": "35", "gitVersion": "v1.35.2"}));
    assert_eq!((supported.status, supported.code), (Status::Ok, "api-ok"));
    assert_eq!(supported.value.as_deref(), Some("v1.35.2"));
    let provider =
        version_check(&json!({"major": "1", "minor": "36+", "gitVersion": "v1.36.1-eks-abc123"}));
    assert_eq!(
        (provider.code, provider.value.as_deref()),
        ("api-ok", Some("v1.36.1-eks-abc123"))
    );
    let old = version_check(&json!({"major": "1", "minor": "20", "gitVersion": "v1.20.0"}));
    assert_eq!((old.status, old.code), (Status::Warn, "api-version"));
    let new = version_check(&json!({"major": "1", "minor": "99", "gitVersion": "v1.99.0"}));
    assert_eq!(new.code, "api-version");
    let hostile =
        version_check(&json!({"major": "1", "minor": "35", "gitVersion": "v1.35 <script>"}));
    assert_eq!((hostile.code, hostile.value), ("api-ok", None));
    let long = version_check(&json!({"major": "1", "minor": "35", "gitVersion": "v".repeat(41)}));
    assert_eq!(long.value, None);
    for broken in [
        json!({}),
        json!({"major": "1"}),
        json!({"major": 1, "minor": 35, "gitVersion": "v"}),
        json!({"major": "1", "minor": "x", "gitVersion": "v"}),
        json!("text"),
        json!(null),
    ] {
        let check = version_check(&broken);
        assert_eq!(
            (check.status, check.code),
            (Status::Warn, "api-version-unknown"),
            "{broken}"
        );
    }
}

#[test]
fn only_short_printable_values_reach_the_screen() {
    assert_eq!(safe_value("host:6443").as_deref(), Some("host:6443"));
    assert_eq!(safe_value(""), None);
    assert_eq!(safe_value("two\nlines"), None);
    assert_eq!(safe_value("bell\u{7}"), None);
    assert_eq!(safe_value(&"x".repeat(301)), None);
    assert!(safe_value(&"x".repeat(300)).is_some());
    let check = Check::new("api", Status::Ok, "api-ok").value("a\nb");
    assert_eq!(check.value, None);
}

#[test]
fn the_verdict_is_the_worst_result_and_skipped_steps_do_not_count() {
    let make = |statuses: &[Status]| -> Vec<Check> {
        statuses.iter().map(|s| Check::new("x", *s, "c")).collect()
    };
    assert_eq!(verdict(&make(&[])), Status::Ok);
    assert_eq!(verdict(&make(&[Status::Ok, Status::Skipped])), Status::Ok);
    assert_eq!(verdict(&make(&[Status::Ok, Status::Warn])), Status::Warn);
    assert_eq!(
        verdict(&make(&[Status::Warn, Status::Fail, Status::Ok])),
        Status::Fail
    );
    assert_eq!(verdict(&make(&[Status::Skipped])), Status::Ok);
}

#[test]
fn the_environment_report_counts_connections_and_finds_the_tools_it_can() {
    let bin = temp_dir("environment-bin");
    let kubectl = touch(
        &bin,
        if cfg!(windows) {
            "kubectl.exe"
        } else {
            "kubectl"
        },
    );
    // Unix only takes a kubectl that can be executed.
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        std::fs::set_permissions(&kubectl, std::fs::Permissions::from_mode(0o755)).unwrap();
    }
    #[cfg(not(unix))]
    let _ = kubectl;
    touch(&bin, "aws");
    let env = env_with(
        vec![bin.clone()],
        false,
        &[
            ("HTTP_PROXY", "http://user:proxy-secret@p:1"),
            ("no_proxy", "x"),
            ("NO_PROXY", "y"),
        ],
    );
    let overview = connections::Overview {
        contexts: 5,
        trusted: 2,
        unavailable: 1,
        commands: vec![
            "aws".into(),
            "/somewhere/else/aws".into(),
            "ghost".into(),
            "ghost".into(),
        ],
    };
    let lookup = Lookup::default();
    let report = environment_with(&overview, &env, &lookup);
    let find = |id: &str, code: &str| report.checks.iter().find(|c| c.id == id && c.code == code);
    assert_eq!(
        find("connections", "connections-loaded")
            .unwrap()
            .value
            .as_deref(),
        Some("5")
    );
    assert_eq!(
        find("connections", "connections-unavailable")
            .unwrap()
            .value
            .as_deref(),
        Some("1")
    );
    assert_eq!(
        find("connections", "connections-untrusted")
            .unwrap()
            .value
            .as_deref(),
        Some("2")
    );
    assert_eq!(
        find("kubectl", "kubectl-found").unwrap().value.as_deref(),
        Some("path")
    );
    assert_eq!(find("shells", "shells-none").unwrap().status, Status::Warn);
    assert_eq!(find("proxy", "proxy-none").unwrap().status, Status::Ok);
    let ignored = find("proxy", "proxy-ignored").unwrap();
    assert_eq!(
        ignored.value.as_deref(),
        Some("HTTP_PROXY, NO_PROXY"),
        "names only, sorted, no values"
    );
    let plugins: Vec<_> = report.checks.iter().filter(|c| c.id == "plugin").collect();
    assert_eq!(plugins.len(), 2, "same program name once");
    assert_eq!(plugins[0].code, "plugin-found");
    assert_eq!(
        (plugins[1].code, plugins[1].value.as_deref()),
        ("plugin-missing", Some("ghost"))
    );
    assert_eq!(report.verdict, Status::Fail);
    let json = serde_json::to_string(&report).unwrap();
    assert!(
        !json.contains("proxy-secret") && !json.contains("user:"),
        "{json}"
    );
    assert!(!json.contains("somewhere"), "{json}");
}

#[test]
fn the_environment_report_says_what_is_missing_and_what_is_fine() {
    let empty = environment_with(
        &connections::Overview::default(),
        &env_with(vec![], false, &[]),
        &Lookup::default(),
    );
    let ids: Vec<_> = empty.checks.iter().map(|c| (c.id, c.code)).collect();
    assert_eq!(
        ids,
        [
            ("connections", "connections-none"),
            ("kubectl", "kubectl-missing"),
            ("shells", "shells-none"),
            ("proxy", "proxy-none"),
        ]
    );
    assert_eq!(empty.verdict, Status::Warn);
    assert!(matches!(empty.platform, "windows" | "macos" | "linux"));

    let dir = temp_dir("environment-shells");
    let shell = touch(&dir, "pwsh.exe");
    let lookup = Lookup {
        windows: true,
        path: vec![dir.clone()],
        ..Lookup::default()
    };
    let overview = connections::Overview {
        contexts: 2,
        trusted: 2,
        ..Default::default()
    };
    let healthy = environment_with(
        &overview,
        &env_with(vec![], false, &[("https_proxy", "http://corp-proxy:8080")]),
        &lookup,
    );
    assert!(shell.exists());
    assert_eq!(
        healthy
            .checks
            .iter()
            .find(|c| c.id == "shells")
            .unwrap()
            .value
            .as_deref(),
        Some("1")
    );
    let proxy = healthy.checks.iter().find(|c| c.id == "proxy").unwrap();
    assert_eq!(
        (proxy.code, proxy.value.as_deref()),
        ("proxy-env", Some("corp-proxy:8080"))
    );
    // No program is listed when no connection asks for one, and the list is capped.
    assert!(healthy.checks.iter().all(|c| c.id != "plugin"));
    let many = connections::Overview {
        contexts: 30,
        trusted: 30,
        commands: (0..40).map(|n| format!("tool-{n}")).collect(),
        ..Default::default()
    };
    let capped = environment_with(&many, &env_with(vec![], false, &[]), &Lookup::default());
    assert_eq!(
        capped.checks.iter().filter(|c| c.id == "plugin").count(),
        MAX_PROGRAMS
    );
    // A proxy the app cannot use is a failure of its own.
    let bad = environment_with(
        &overview,
        &env_with(vec![], false, &[("HTTPS_PROXY", "socks5://p:1")]),
        &lookup,
    );
    assert_eq!(
        bad.checks.iter().find(|c| c.id == "proxy").unwrap().code,
        "proxy-scheme"
    );
    assert_eq!(bad.verdict, Status::Fail);
}

#[test]
fn nothing_secret_from_a_hostile_kubeconfig_reaches_a_report() {
    let hostile = "      token: synthetic-token-secret\n      password: synthetic-password-secret\n      username: synthetic-user-secret\n      client-key-data: c3ludGhldGljLWtleS1zZWNyZXQ=\n      exec:\n        command: /private/synthetic-path-secret/plugin\n        apiVersion: client.authentication.k8s.io/v1\n        interactiveMode: Never\n        args: [synthetic-arg-secret]\n        env:\n        - name: SECRET\n          value: synthetic-env-secret\n        installHint: synthetic-hint-secret\n";
    let config = kubeconfig(
        "https://synthetic-user:synthetic-pass-secret@cluster.example:6443/synthetic-path-secret?token=synthetic-query-secret",
        hostile,
        Some("http://proxy-user:synthetic-proxy-secret@proxy.example:3128/synthetic-proxy-path"),
    );
    let env = env_with(
        vec![],
        false,
        &[(
            "HTTPS_PROXY",
            "http://env-user:synthetic-env-proxy-secret@env.example:1",
        )],
    );
    let plan = plan(&config, "ctx", &env);
    let json = serde_json::to_string(&plan.checks).unwrap();
    assert!(
        json.contains("proxy.example:3128") && json.contains("plugin"),
        "{json}"
    );
    for secret in [
        "secret",
        "synthetic-user",
        "proxy-user",
        "env-user",
        "private",
        "?token",
        "/synthetic",
    ] {
        assert!(!json.contains(secret), "{secret} in {json}");
    }
    let overview = connections::Overview {
        contexts: 1,
        trusted: 1,
        commands: vec!["/private/synthetic-path-secret/plugin".into()],
        ..Default::default()
    };
    let environment =
        serde_json::to_string(&environment_with(&overview, &env, &Lookup::default())).unwrap();
    for secret in ["secret", "env-user", "private", "/synthetic"] {
        assert!(!environment.contains(secret), "{secret} in {environment}");
    }
}

#[test]
fn ipv6_literals_and_mapped_addresses_survive_the_round_trip() {
    let target = target("::1", 6443);
    assert_eq!(target.display(), "[::1]:6443");
    let literal = Ipv6Addr::LOCALHOST;
    assert_eq!(scope_of(IpAddr::V6(literal)), "loopback");
    assert_eq!(endpoint("https://[::1]:6443").unwrap(), target);
}

#[test]
fn a_handle_must_be_short_text() {
    assert!(check_id("connection-12").is_ok());
    assert!(check_id(&"a".repeat(64)).is_ok());
    for bad in [
        "",
        &"a".repeat(65),
        "line
break",
        "nul byte",
    ] {
        assert_eq!(check_id(bad).unwrap_err(), "Selecione uma conexão válida.");
    }
}

/// The module only looks: it starts no program, writes no file and sends no request but the
/// version read. A reader of the source can check that; so can this test.
#[test]
fn the_module_starts_nothing_and_writes_nothing() {
    let source = include_str!("../diagnostics.rs");
    let code = source.split("#[cfg(test)]").next().unwrap();
    for forbidden in [
        "Command::new",
        "std::process",
        "tokio::process",
        ".spawn(",
        "fs::write",
        "fs::create",
        "fs::remove",
        "fs::rename",
        "File::create",
        "OpenOptions",
        ".post(",
        ".patch(",
        ".delete(",
        "Api::",
    ] {
        assert!(!code.contains(forbidden), "{forbidden} in the diagnostics");
    }
    // The only request is the version read.
    assert_eq!(code.matches("Request::new(").count(), 1);
    assert!(code.contains("Request::new(\"/version\")"));
}

#[test]
fn the_environment_report_is_exactly_what_the_screen_contract_parses() {
    let overview = connections::Overview {
        contexts: 2,
        trusted: 1,
        commands: vec!["ghost".into()],
        ..Default::default()
    };
    let report = environment_with(&overview, &env_with(vec![], false, &[]), &Lookup::default());
    let mut actual = serde_json::to_value(&report).unwrap();
    // The one field that depends on the system the test runs on.
    actual["platform"] = "windows".into();
    let expected: serde_json::Value = serde_json::from_str(include_str!(
        "../../../tests/fixtures/contracts/diagnostics-environment.json"
    ))
    .unwrap();
    assert_eq!(actual, expected);
}
