//! Problems of one object, on request: what the cluster reports about it (observed state, each
//! with the exact fields it was read from) kept apart from hypotheses, which come only from a
//! small closed catalog keyed by an observed reason and are always worded as unconfirmed. Nothing
//! here names a root cause, nothing is inferred from names or timing, and a clean result says only
//! which fields were looked at.
use super::*;
use crate::resource_detail;
use resources::ResourceRef;

const MAX_OBSERVATIONS: usize = 100;
const MAX_CONTAINERS: usize = 64;
const MAX_EVENT_REASONS: usize = 20;
const MAX_TEXT: usize = 300;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub(crate) enum Severity {
    Error,
    Warning,
    Info,
}

/// One field of the object (or one event) and the value the cluster reported for it.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub(crate) struct Evidence {
    pub source: String,
    pub value: String,
}

/// An unconfirmed explanation and what to look at to confirm or discard it.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub(crate) struct Hypothesis {
    pub text: &'static str,
    pub check: &'static str,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Observation {
    pub id: String,
    pub severity: Severity,
    /// What was observed, in a fixed wording around the reported values.
    pub summary: String,
    pub evidence: Vec<Evidence>,
    /// Empty when the catalog has nothing for this evidence: no explanation is made up.
    pub hypotheses: Vec<Hypothesis>,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Problems {
    reference: ResourceRef,
    kind: String,
    observations: Vec<Observation>,
    /// More observations existed than the limit allows.
    truncated: bool,
    /// The fields that were looked at, so an empty result says what it does not cover.
    analyzed: Vec<&'static str>,
    events_error: Option<String>,
    events_partial: bool,
}

/// Text from the cluster as evidence: one line, no control characters, bounded.
pub(crate) fn clean(text: &str) -> String {
    let mut out: String = text
        .chars()
        .take(MAX_TEXT)
        .map(|c| match c {
            '\n' | '\r' | '\t' => ' ',
            c if c.is_control() => '\u{FFFD}',
            c => c,
        })
        .collect();
    if text.chars().count() > MAX_TEXT {
        out.push('…');
    }
    out
}

/// A string, number or boolean at `pointer`, as text.
fn at(value: &Value, pointer: &str) -> Option<String> {
    match value.pointer(pointer)? {
        Value::String(text) if !text.is_empty() => Some(clean(text)),
        Value::Number(number) => Some(number.to_string()),
        Value::Bool(flag) => Some(flag.to_string()),
        _ => None,
    }
}

fn number(value: &Value, pointer: &str) -> Option<u64> {
    value.pointer(pointer)?.as_u64()
}

fn evidence(value: &Value, base: &str, fields: &[&str]) -> Vec<Evidence> {
    let prefix = base.trim_start_matches('/').replace('/', ".");
    fields
        .iter()
        .filter_map(|field| {
            Some(Evidence {
                source: if prefix.is_empty() {
                    (*field).to_string()
                } else {
                    format!("{prefix}.{field}")
                },
                value: at(value, &format!("{base}/{field}"))?,
            })
        })
        .collect()
}

fn observation(
    id: String,
    severity: Severity,
    summary: String,
    evidence: Vec<Evidence>,
    key: &str,
) -> Observation {
    Observation {
        id,
        severity,
        summary,
        evidence,
        hypotheses: hypotheses(key),
    }
}

const fn h(text: &'static str, check: &'static str) -> Hypothesis {
    Hypothesis { text, check }
}

/// The closed catalog. A key is an observed reason; each entry is a possibility to rule in or
/// out, never a conclusion. Anything not listed has no hypothesis.
fn hypotheses(key: &str) -> Vec<Hypothesis> {
    let list: &[Hypothesis] = match key {
        "waiting:CrashLoopBackOff" => &[h(
            "O processo do container pode estar falhando ao iniciar ou logo depois (comando, variáveis, arquivos montados ou dependências).",
            "Ler os logs da instância anterior (seção Logs) e conferir o código de saída do último encerramento.",
        )],
        "waiting:ImagePullBackOff" | "waiting:ErrImagePull" => &[
            h(
                "O nome ou a tag da imagem pode não existir.",
                "Conferir o campo image do container no YAML e a mensagem do evento de pull.",
            ),
            h(
                "O registry pode exigir credenciais que o Pod não referencia ou que o node não tem.",
                "Conferir imagePullSecrets no YAML (os Secrets não são lidos aqui) e a mensagem do evento.",
            ),
        ],
        "waiting:InvalidImageName" => &[h(
            "O campo image do container pode estar mal formado.",
            "Conferir o campo image do container no YAML.",
        )],
        "waiting:CreateContainerConfigError" => &[h(
            "Uma referência do container (ConfigMap, Secret ou chave) pode não existir ou estar inacessível.",
            "Ler a mensagem desta evidência e conferir os objetos citados em env, envFrom e volumes.",
        )],
        "waiting:CreateContainerError" | "waiting:RunContainerError" => &[h(
            "O runtime pode ter recusado o comando, o diretório de trabalho ou uma montagem do container.",
            "Ler a mensagem desta evidência e os eventos do Pod.",
        )],
        "terminated:OOMKilled" => &[h(
            "O limite de memória do container pode ser menor que a necessidade do processo.",
            "Comparar o limit declarado com o uso atual na seção Métricas e com o histórico de reinícios.",
        )],
        "pod:Evicted" => &[h(
            "O node pode ter ficado sem um recurso (memória, disco ou PIDs) e removido o Pod.",
            "Conferir as condições do node em Relações e os eventos do Pod.",
        )],
        "cond:PodScheduled:Unschedulable" => &[
            h(
                "Nenhum node pode ter recursos suficientes para os requests do Pod.",
                "Ler a mensagem do agendador nesta evidência e comparar os requests com a capacidade dos nodes.",
            ),
            h(
                "Taints, nodeSelector, affinity ou volumes podem impedir os nodes disponíveis.",
                "Conferir tolerations, nodeSelector, affinity e PVCs no YAML.",
            ),
        ],
        "ready-probe" => &[h(
            "A readiness probe declarada pode estar falhando.",
            "Procurar eventos Unhealthy e conferir a readinessProbe no YAML.",
        )],
        "event:BackOff" => &[h(
            "O container pode estar reiniciando repetidamente com espera crescente.",
            "Ler os logs da instância anterior e o estado dos containers acima.",
        )],
        "event:Unhealthy" => &[h(
            "Uma probe (liveness, readiness ou startup) pode estar falhando.",
            "Ler a mensagem do evento e conferir as probes no YAML.",
        )],
        "event:FailedScheduling" => &[h(
            "Restrições de agendamento ou falta de recursos podem impedir o Pod de ser colocado.",
            "Ler a mensagem do evento; ela costuma listar quantos nodes foram recusados e por quê.",
        )],
        "event:FailedMount" | "event:FailedAttachVolume" => &[h(
            "Um volume, PVC, ConfigMap ou Secret referenciado pode não existir ou não estar disponível.",
            "Ler a mensagem do evento e conferir os volumes do YAML e o estado do PVC.",
        )],
        "event:FailedCreate" => &[h(
            "Cota, LimitRange, ServiceAccount ausente ou um webhook de admissão podem estar recusando a criação de Pods.",
            "Ler a mensagem do evento; ela costuma citar a regra que recusou.",
        )],
        "event:Evicted" => &[h(
            "O node pode ter removido o Pod por pressão de recursos.",
            "Conferir as condições do node em Relações.",
        )],
        "event:NodeNotReady" => &[h(
            "O kubelet do node pode estar sem comunicação com o plano de controle.",
            "Conferir as condições do node e os eventos dos Pods nele.",
        )],
        "node:Ready" => &[h(
            "O kubelet pode estar parado ou inacessível a partir do plano de controle.",
            "Ler a razão e a mensagem da condição e os eventos do node.",
        )],
        "node:MemoryPressure" | "node:DiskPressure" | "node:PIDPressure" => &[h(
            "O node pode estar com o recurso quase esgotado, o que leva à remoção de Pods.",
            "Conferir o uso na seção Métricas e os Pods agendados no node.",
        )],
        "node:NetworkUnavailable" => &[h(
            "A rede do node pode não ter sido configurada pelo plugin de rede.",
            "Ler a razão e a mensagem da condição e os eventos do node.",
        )],
        "workload:ProgressDeadlineExceeded" => &[h(
            "Os Pods da nova versão podem não estar ficando prontos no prazo (imagem, configuração, probes ou recursos).",
            "Abrir os Pods em Relações e ler o painel de problemas de cada um.",
        )],
        "workload:ReplicaFailure" => &[h(
            "Cota, LimitRange, ServiceAccount ausente ou um webhook de admissão podem estar recusando a criação de Pods.",
            "Ler a mensagem da condição e os eventos FailedCreate.",
        )],
        "workload:BackoffLimitExceeded" => &[h(
            "Os Pods do Job podem ter falhado mais vezes que o backoffLimit permite.",
            "Abrir os Pods em Relações e ler os logs dos que falharam.",
        )],
        "workload:DeadlineExceeded" => &[h(
            "O Job pode ter levado mais que activeDeadlineSeconds.",
            "Conferir activeDeadlineSeconds no YAML e os Pods em Relações.",
        )],
        "workload:replicas-short" => &[h(
            "Alguns Pods desejados podem estar pendentes, em início ou falhando.",
            "Abrir os Pods em Relações e ler o painel de problemas de cada um.",
        )],
        _ => &[],
    };
    list.to_vec()
}

const WAITING_ERRORS: &[&str] = &[
    "CrashLoopBackOff",
    "ImagePullBackOff",
    "ErrImagePull",
    "InvalidImageName",
    "CreateContainerConfigError",
    "CreateContainerError",
    "RunContainerError",
    "ErrImageNeverPull",
];
const WAITING_NORMAL: &[&str] = &["PodInitializing", "ContainerCreating"];

fn status_severity(status: &str, bad_when_true: bool) -> Option<Severity> {
    match (status, bad_when_true) {
        ("True", true) | ("False", false) => Some(Severity::Error),
        ("Unknown", _) => Some(Severity::Warning),
        _ => None,
    }
}

fn pod(object: &Value) -> Vec<Observation> {
    let mut out = vec![];
    let phase = at(object, "/status/phase");
    let finished = phase.as_deref() == Some("Succeeded");
    match phase.as_deref() {
        Some("Failed") => {
            let reason = at(object, "/status/reason");
            let key = reason
                .as_deref()
                .map(|r| format!("pod:{r}"))
                .unwrap_or_default();
            out.push(observation(
                "pod/phase".into(),
                Severity::Error,
                "O Pod está na fase Failed.".into(),
                evidence(object, "/status", &["phase", "reason", "message"]),
                &key,
            ));
        }
        Some("Unknown") => out.push(observation(
            "pod/phase".into(),
            Severity::Warning,
            "A fase do Pod é desconhecida para o cluster.".into(),
            evidence(object, "/status", &["phase", "reason", "message"]),
            "",
        )),
        Some("Pending") => out.push(observation(
            "pod/phase".into(),
            Severity::Info,
            "O Pod está na fase Pending (ainda não iniciou todos os containers).".into(),
            evidence(object, "/status", &["phase", "reason", "message"]),
            "",
        )),
        _ => {}
    }
    if object.pointer("/metadata/deletionTimestamp").is_some() {
        out.push(observation(
            "pod/terminating".into(),
            Severity::Info,
            "O Pod está sendo encerrado (deletionTimestamp definido).".into(),
            evidence(
                object,
                "/metadata",
                &["deletionTimestamp", "deletionGracePeriodSeconds"],
            ),
            "",
        ));
    }
    if !finished {
        for kind in ["PodScheduled", "Initialized", "Ready"] {
            let Some(condition) = object
                .pointer("/status/conditions")
                .and_then(Value::as_array)
                .and_then(|list| {
                    list.iter()
                        .find(|c| c.get("type").and_then(Value::as_str) == Some(kind))
                })
            else {
                continue;
            };
            let status = condition
                .get("status")
                .and_then(Value::as_str)
                .unwrap_or("");
            if status == "True" || status.is_empty() {
                continue;
            }
            let reason = condition
                .get("reason")
                .and_then(Value::as_str)
                .unwrap_or("");
            let unschedulable = kind == "PodScheduled" && reason == "Unschedulable";
            let severity = if unschedulable || (kind == "Initialized" && status == "False") {
                Severity::Error
            } else {
                Severity::Warning
            };
            out.push(observation(
                format!("pod/condition/{kind}"),
                severity,
                format!("A condição {kind} do Pod está {status}."),
                evidence(
                    condition,
                    "",
                    &["type", "status", "reason", "message", "lastTransitionTime"],
                )
                .into_iter()
                .map(|e| Evidence {
                    source: format!("status.conditions[{kind}].{}", e.source),
                    value: e.value,
                })
                .collect(),
                &if unschedulable {
                    "cond:PodScheduled:Unschedulable".to_string()
                } else {
                    String::new()
                },
            ));
        }
    }
    for (statuses, spec, role) in [
        ("containerStatuses", "containers", "container"),
        ("initContainerStatuses", "initContainers", "init"),
        (
            "ephemeralContainerStatuses",
            "ephemeralContainers",
            "ephemeral",
        ),
    ] {
        let list = object
            .pointer(&format!("/status/{statuses}"))
            .and_then(Value::as_array)
            .map_or(&[][..], Vec::as_slice);
        for status in list.iter().take(MAX_CONTAINERS) {
            let Some(name) = status
                .get("name")
                .and_then(Value::as_str)
                .filter(|n| custom_resources::dns_label(n, 63))
            else {
                continue;
            };
            let base = format!("status.{statuses}[{name}]");
            out.extend(container(object, status, name, spec, role, &base));
        }
    }
    out
}

fn container(
    object: &Value,
    status: &Value,
    name: &str,
    spec: &str,
    role: &str,
    base: &str,
) -> Vec<Observation> {
    let mut out = vec![];
    let label = match role {
        "init" => format!("init container {name}"),
        "ephemeral" => format!("container efêmero {name}"),
        _ => format!("container {name}"),
    };
    let fields = |pointer: &str, names: &[&str]| -> Vec<Evidence> {
        evidence(status, pointer, names)
            .into_iter()
            .map(|e| Evidence {
                source: format!("{base}.{}", e.source),
                value: e.value,
            })
            .collect()
    };
    if let Some(reason) = at(status, "/state/waiting/reason") {
        let severity = if WAITING_ERRORS.contains(&reason.as_str()) {
            Severity::Error
        } else if WAITING_NORMAL.contains(&reason.as_str()) {
            Severity::Info
        } else {
            Severity::Warning
        };
        out.push(observation(
            format!("container/{name}/waiting"),
            severity,
            format!("O {label} está aguardando: {reason}."),
            fields("/state/waiting", &["reason", "message"]),
            &format!("waiting:{reason}"),
        ));
    }
    if let Some(code) = number(status, "/state/terminated/exitCode").filter(|code| *code != 0) {
        let reason = at(status, "/state/terminated/reason").unwrap_or_default();
        out.push(observation(
            format!("container/{name}/terminated"),
            Severity::Error,
            format!("O {label} terminou com código de saída {code}."),
            fields(
                "/state/terminated",
                &["reason", "exitCode", "signal", "message", "finishedAt"],
            ),
            &format!("terminated:{reason}"),
        ));
    }
    let restarts = number(status, "/restartCount").unwrap_or(0);
    if restarts > 0 {
        let last = status.pointer("/lastState/terminated");
        let last_reason = last.and_then(|l| at(l, "/reason")).unwrap_or_default();
        let last_code = last.and_then(|l| number(l, "/exitCode"));
        let abnormal = last_reason == "OOMKilled" || last_code.is_some_and(|c| c != 0);
        let mut items = fields("", &["restartCount"]);
        items.extend(fields(
            "/lastState/terminated",
            &["reason", "exitCode", "signal", "finishedAt"],
        ));
        out.push(observation(
            format!("container/{name}/restarts"),
            if abnormal {
                Severity::Warning
            } else {
                Severity::Info
            },
            format!("O {label} foi reiniciado {restarts} vez(es)."),
            items,
            &if last_reason == "OOMKilled" {
                "terminated:OOMKilled".to_string()
            } else {
                String::new()
            },
        ));
    }
    if role == "container"
        && status.pointer("/ready").and_then(Value::as_bool) == Some(false)
        && status.pointer("/state/running").is_some()
    {
        let probe = object
            .pointer(&format!("/spec/{spec}"))
            .and_then(Value::as_array)
            .and_then(|list| {
                list.iter()
                    .find(|c| c.get("name").and_then(Value::as_str) == Some(name))
            })
            .is_some_and(|c| c.get("readinessProbe").is_some());
        let mut items = fields("", &["ready"]);
        items.extend(fields("/state/running", &["startedAt"]));
        if probe {
            items.push(Evidence {
                source: format!("spec.{spec}[{name}].readinessProbe"),
                value: "declarada".into(),
            });
        }
        out.push(observation(
            format!("container/{name}/not-ready"),
            Severity::Warning,
            format!("O {label} está em execução, mas não está pronto."),
            items,
            if probe { "ready-probe" } else { "" },
        ));
    }
    out
}

fn node(object: &Value) -> Vec<Observation> {
    let mut out = vec![];
    for (kind, bad_when_true) in [
        ("Ready", false),
        ("MemoryPressure", true),
        ("DiskPressure", true),
        ("PIDPressure", true),
        ("NetworkUnavailable", true),
    ] {
        out.extend(condition(
            object,
            kind,
            bad_when_true,
            "node",
            "o node",
            &format!("node:{kind}"),
            |_| String::new(),
        ));
    }
    if object
        .pointer("/spec/unschedulable")
        .and_then(Value::as_bool)
        == Some(true)
    {
        out.push(observation(
            "node/cordoned".into(),
            Severity::Info,
            "O node está bloqueado para novos agendamentos (cordon).".into(),
            evidence(object, "/spec", &["unschedulable"]),
            "",
        ));
    }
    let taints = object
        .pointer("/spec/taints")
        .and_then(Value::as_array)
        .map_or(&[][..], Vec::as_slice);
    for taint in taints.iter().take(10) {
        let effect = taint.get("effect").and_then(Value::as_str).unwrap_or("");
        let (Some(key), true) = (
            at(taint, "/key"),
            ["NoSchedule", "NoExecute"].contains(&effect),
        ) else {
            continue;
        };
        out.push(observation(
            format!("node/taint/{key}/{effect}"),
            Severity::Info,
            format!("O node tem o taint {key} com efeito {effect}."),
            vec![
                Evidence {
                    source: "spec.taints[].key".into(),
                    value: key.clone(),
                },
                Evidence {
                    source: "spec.taints[].effect".into(),
                    value: effect.to_string(),
                },
            ],
            "",
        ));
    }
    out
}

/// An abnormal condition as one observation, or none.
fn condition(
    object: &Value,
    kind: &str,
    bad_when_true: bool,
    prefix: &str,
    subject: &str,
    key: &str,
    key_of: impl Fn(&str) -> String,
) -> Option<Observation> {
    let condition = object
        .pointer("/status/conditions")
        .and_then(Value::as_array)?
        .iter()
        .find(|c| c.get("type").and_then(Value::as_str) == Some(kind))?;
    let status = condition.get("status").and_then(Value::as_str)?;
    let severity = status_severity(status, bad_when_true)?;
    let reason = condition
        .get("reason")
        .and_then(Value::as_str)
        .unwrap_or("");
    let specific = key_of(reason);
    let mut observed = observation(
        format!("{prefix}/condition/{kind}"),
        severity,
        format!("A condição {kind} d{subject} está {status}."),
        evidence(
            condition,
            "",
            &["type", "status", "reason", "message", "lastTransitionTime"],
        )
        .into_iter()
        .map(|e| Evidence {
            source: format!("status.conditions[{kind}].{}", e.source),
            value: e.value,
        })
        .collect(),
        if specific.is_empty() { key } else { &specific },
    );
    if observed.hypotheses.is_empty() && !specific.is_empty() {
        observed.hypotheses = hypotheses(key);
    }
    Some(observed)
}

fn workload(kind: Kind, object: &Value) -> Vec<Observation> {
    let mut out = vec![];
    let rules: &[(&str, bool)] = match kind {
        Kind::Deployments => &[
            ("Available", false),
            ("Progressing", false),
            ("ReplicaFailure", true),
        ],
        Kind::Replicasets => &[("ReplicaFailure", true)],
        Kind::Jobs => &[("Failed", true), ("FailureTarget", true)],
        _ => &[],
    };
    for (name, bad_when_true) in rules {
        out.extend(condition(
            object,
            name,
            *bad_when_true,
            "workload",
            "a carga",
            &format!("workload:{name}"),
            |reason| match reason {
                "ProgressDeadlineExceeded" | "BackoffLimitExceeded" | "DeadlineExceeded" => {
                    format!("workload:{reason}")
                }
                _ => String::new(),
            },
        ));
    }
    match kind {
        Kind::Deployments | Kind::Replicasets | Kind::Statefulsets => {
            let desired = number(object, "/spec/replicas").unwrap_or(1);
            let ready = number(object, "/status/readyReplicas").unwrap_or(0);
            if ready < desired {
                let mut items = vec![Evidence {
                    source: "spec.replicas".into(),
                    value: desired.to_string(),
                }];
                items.push(Evidence {
                    source: "status.readyReplicas".into(),
                    value: ready.to_string(),
                });
                items.extend(evidence(
                    object,
                    "/status",
                    &[
                        "replicas",
                        "availableReplicas",
                        "unavailableReplicas",
                        "updatedReplicas",
                    ],
                ));
                out.push(observation(
                    "workload/replicas".into(),
                    Severity::Warning,
                    format!("Há {ready} réplica(s) pronta(s) de {desired} desejada(s)."),
                    items,
                    "workload:replicas-short",
                ));
            }
        }
        Kind::Daemonsets => {
            let desired = number(object, "/status/desiredNumberScheduled").unwrap_or(0);
            let ready = number(object, "/status/numberReady").unwrap_or(0);
            if ready < desired {
                out.push(observation(
                    "workload/replicas".into(),
                    Severity::Warning,
                    format!("Há {ready} Pod(s) pronto(s) de {desired} desejado(s) nos nodes."),
                    evidence(
                        object,
                        "/status",
                        &[
                            "desiredNumberScheduled",
                            "numberReady",
                            "numberAvailable",
                            "numberUnavailable",
                        ],
                    ),
                    "workload:replicas-short",
                ));
            }
            if number(object, "/status/numberMisscheduled").unwrap_or(0) > 0 {
                out.push(observation(
                    "workload/misscheduled".into(),
                    Severity::Warning,
                    "Há Pods rodando em nodes onde não deveriam.".into(),
                    evidence(object, "/status", &["numberMisscheduled"]),
                    "",
                ));
            }
        }
        Kind::Jobs if number(object, "/status/failed").unwrap_or(0) > 0 => {
            let mut items = evidence(object, "/status", &["failed", "active", "succeeded"]);
            items.extend(evidence(object, "/spec", &["backoffLimit"]));
            out.push(observation(
                "workload/failed-pods".into(),
                Severity::Warning,
                "Pods deste Job falharam.".into(),
                items,
                "",
            ));
        }
        _ => {}
    }
    out
}

/// Warning events grouped by reason, each with the latest message.
fn events(list: &[Value]) -> Vec<Observation> {
    let mut groups: Vec<(String, u64, Value)> = vec![];
    for event in list {
        if event.get("type").and_then(Value::as_str) != Some("Warning") {
            continue;
        }
        let Some(reason) = event.get("reason").and_then(Value::as_str).filter(|r| {
            !r.is_empty() && r.len() <= 64 && r.bytes().all(|b| b.is_ascii_alphanumeric())
        }) else {
            continue;
        };
        let count = event
            .get("count")
            .and_then(Value::as_u64)
            .unwrap_or(1)
            .max(1);
        let stamp = |e: &Value| {
            ["lastTimestamp", "eventTime", "firstTimestamp"]
                .iter()
                .find_map(|k| e.get(*k).and_then(Value::as_str))
                .unwrap_or("")
                .to_string()
        };
        match groups.iter_mut().find(|(r, ..)| r == reason) {
            Some((_, total, latest)) => {
                *total = total.saturating_add(count);
                if stamp(event) > stamp(latest) {
                    *latest = event.clone();
                }
            }
            None => groups.push((reason.to_string(), count, event.clone())),
        }
    }
    groups
        .into_iter()
        .take(MAX_EVENT_REASONS)
        .map(|(reason, total, latest)| {
            let mut items = vec![
                Evidence {
                    source: "event.reason".into(),
                    value: reason.clone(),
                },
                Evidence {
                    source: "event.count (soma)".into(),
                    value: total.to_string(),
                },
            ];
            for (source, pointer) in [
                ("event.message (mais recente)", "/message"),
                ("event.lastTimestamp (mais recente)", "/lastTimestamp"),
                ("event.reportingComponent", "/reportingComponent"),
                ("event.source.component", "/source/component"),
            ] {
                if let Some(value) = at(&latest, pointer) {
                    items.push(Evidence {
                        source: source.into(),
                        value,
                    });
                }
            }
            observation(
                format!("event/{reason}"),
                Severity::Warning,
                format!("O cluster registrou eventos de aviso {reason} ({total} ocorrência(s))."),
                items,
                &format!("event:{reason}"),
            )
        })
        .collect()
}

/// The kinds that have a problems panel.
pub(crate) fn supported(kind: Kind) -> bool {
    matches!(
        kind,
        Kind::Pods
            | Kind::Nodes
            | Kind::Deployments
            | Kind::Replicasets
            | Kind::Statefulsets
            | Kind::Daemonsets
            | Kind::Jobs
    )
}

fn analyzed(kind: Kind) -> Vec<&'static str> {
    let mut fields: Vec<&'static str> = match kind {
        Kind::Pods => vec![
            "status.phase, status.reason",
            "status.conditions (PodScheduled, Initialized, Ready)",
            "status.containerStatuses, initContainerStatuses e ephemeralContainerStatuses (aguardando, encerrado, reinícios, pronto)",
            "metadata.deletionTimestamp",
        ],
        Kind::Nodes => vec![
            "status.conditions (Ready, MemoryPressure, DiskPressure, PIDPressure, NetworkUnavailable)",
            "spec.unschedulable, spec.taints (NoSchedule, NoExecute)",
        ],
        Kind::Deployments => vec![
            "status.conditions (Available, Progressing, ReplicaFailure)",
            "spec.replicas e status.readyReplicas",
        ],
        Kind::Replicasets => vec![
            "status.conditions (ReplicaFailure)",
            "spec.replicas e status.readyReplicas",
        ],
        Kind::Statefulsets => vec!["spec.replicas e status.readyReplicas"],
        Kind::Daemonsets => vec!["status.desiredNumberScheduled, numberReady e numberMisscheduled"],
        _ => vec!["status.conditions (Failed, FailureTarget)", "status.failed"],
    };
    fields.push("eventos do tipo Warning ligados ao objeto");
    fields
}

/// The observations for an object and its events, errors first (order inside a severity is the
/// order they were found).
pub(crate) fn analyze(kind: Kind, object: &Value, list: &[Value]) -> (Vec<Observation>, bool) {
    let mut found = match kind {
        Kind::Pods => pod(object),
        Kind::Nodes => node(object),
        other => workload(other, object),
    };
    found.extend(events(list));
    found.sort_by_key(|o| match o.severity {
        Severity::Error => 0,
        Severity::Warning => 1,
        Severity::Info => 2,
    });
    let truncated = found.len() > MAX_OBSERVATIONS;
    found.truncate(MAX_OBSERVATIONS);
    (found, truncated)
}

async fn read(cache: &ClientCache, target: ResourceRef, kind: Kind) -> Result<Problems, Failure> {
    with_connection(cache, &target.connection_id, |client| {
        let target = target.clone();
        async move {
            let (object, expected) =
                resource_detail::fetch_object(client.clone(), &target, Some(kind)).await?;
            resource_detail::verify(&object, &target, &expected)?;
            // A failing Events read does not hide what the object itself says.
            let (list, partial, events_error) =
                match resource_detail::list_events(client, &target, &expected).await {
                    Ok((list, partial)) => (list, partial, None),
                    Err(error) => (vec![], false, Some(error.message)),
                };
            let (observations, truncated) = analyze(kind, &object, &list);
            Ok(Problems {
                kind: expected.kind,
                reference: target,
                observations,
                truncated,
                analyzed: analyzed(kind),
                events_error,
                events_partial: partial,
            })
        }
    })
    .await
}

pub(crate) async fn load(cache: &ClientCache, target: ResourceRef) -> Result<Problems, String> {
    let kind = match resource_detail::validate(&target)? {
        Some(kind) if supported(kind) => kind,
        _ => {
            return Err(
                "O painel de problemas está disponível para Pods, Nodes, Deployments, ReplicaSets, StatefulSets, DaemonSets e Jobs."
                    .into(),
            );
        }
    };
    let id = target.connection_id.clone();
    let revision = cache
        .connections
        .snapshot(&id)
        .map_err(|e| e.to_string())?
        .cache_key;
    let result = within_context_deadline(CONTEXT_DEADLINE, &id, read(cache, target, kind)).await;
    cache.connections.ensure_current(&id, &revision)?;
    result.map_err(|failure| failure.message)
}

/// What the cluster reports as wrong with one object, with the evidence for each item.
#[tauri::command]
pub(crate) async fn get_problems(
    cache: State<'_, ClientCache>,
    queries: State<'_, query_control::Queries>,
    window: tauri::Window,
    ticket: query_control::Ticket,
    reference: ResourceRef,
) -> Result<Problems, String> {
    queries
        .run(window.label(), ticket, load(cache.inner(), reference))
        .await
}

#[cfg(test)]
#[path = "tests/problems.rs"]
mod tests;
