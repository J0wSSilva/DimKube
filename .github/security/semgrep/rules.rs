fn configuration(client: Client, config: Config) {
    // ruleid: tls-verification-disabled
    client.danger_accept_invalid_certs(true);
    // ruleid: tls-verification-disabled
    config.insecure_skip_tls_verify = Some(true);
    // ok: tls-verification-disabled
    config.insecure_skip_tls_verify = Some(false);
    // ruleid: shell-command-execution
    Command::new("sh");
    // ok: shell-command-execution
    Command::new("literal-auth-plugin");
}
