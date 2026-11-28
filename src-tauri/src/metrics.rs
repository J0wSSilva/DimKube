//! Current CPU and memory of one Pod or Node (metrics.k8s.io), read-only and on explicit
//! request, next to what the object declares (requests, limits, allocatable). Quantities are
//! parsed with integer arithmetic (nanocores and bytes), a figure the cluster did not report
//! stays absent and is never shown as zero, and "no metrics API", "no permission", "not
//! collected yet" and "API unavailable" are distinct states of their own.
use super::*;
use crate::resource_detail;
use kube::core::{ApiResource, GroupVersionKind};
use resources::ResourceRef;

const API: &str = "/apis/metrics.k8s.io/v1beta1";
/// Largest integer a JSON number carries exactly.
const MAX_SAFE: u128 = 9_007_199_254_740_991;

/// A Kubernetes quantity in thousandths of a billionth (10^-9): nanocores or nano-bytes. Integer
/// arithmetic only, so `0.1` is exactly one hundred million and nothing drifts.
pub(crate) fn parse_nano(text: &str) -> Option<u128> {
    if text.is_empty() || text.len() > 40 || !text.is_ascii() {
        return None;
    }
    let digits = text
        .bytes()
        .take_while(|b| b.is_ascii_digit() || *b == b'.')
        .count();
    let (number, suffix) = text.split_at(digits);
    let (whole, fraction) = match number.split_once('.') {
        Some((whole, fraction)) => (whole, fraction),
        None => (number, ""),
    };
    if number.matches('.').count() > 1
        || (whole.is_empty() && fraction.is_empty())
        || (number.contains('.') && fraction.is_empty())
        || whole.len() > 24
        || !whole
            .bytes()
            .chain(fraction.bytes())
            .all(|b| b.is_ascii_digit())
    {
        return None;
    }
    // The exponent forms: `1e3`, `12E-2`. A bare `E` (exa) or `Ei` is a suffix, not an exponent.
    let (suffix, exponent): (&str, i32) = match suffix
        .strip_prefix(['e', 'E'])
        .filter(|power| !power.is_empty() && !power.starts_with('i'))
    {
        Some(power) => {
            let power: i32 = power.parse().ok().filter(|p| (-18..=24).contains(p))?;
            ("", power)
        }
        None => (suffix, 0),
    };
    // Nano units per one unit of the suffix: 10^-9 → 1, "u" → 10^3, "m" → 10^6, "" → 10^9...
    let scale: u128 = match suffix {
        "n" => 1,
        "u" => 1_000,
        "m" => 1_000_000,
        "" => 1_000_000_000,
        "k" => 10u128.pow(12),
        "M" => 10u128.pow(15),
        "G" => 10u128.pow(18),
        "T" => 10u128.pow(21),
        "P" => 10u128.pow(24),
        "E" => 10u128.pow(27),
        "Ki" => 1024 * 1_000_000_000,
        "Mi" => 1024u128.pow(2) * 1_000_000_000,
        "Gi" => 1024u128.pow(3) * 1_000_000_000,
        "Ti" => 1024u128.pow(4) * 1_000_000_000,
        "Pi" => 1024u128.pow(5) * 1_000_000_000,
        "Ei" => 1024u128.pow(6) * 1_000_000_000,
        _ => return None,
    };
    let mut total = whole.parse::<u128>().unwrap_or(0).checked_mul(scale)?;
    // Fraction digits beyond what a nano resolves are dropped, never rounded up.
    let mut place = scale / 10;
    for digit in fraction.bytes() {
        if place == 0 {
            break;
        }
        total = total.checked_add(u128::from(digit - b'0') * place)?;
        place /= 10;
    }
    if exponent >= 0 {
        total.checked_mul(10u128.checked_pow(exponent as u32)?)
    } else {
        Some(total / 10u128.checked_pow(exponent.unsigned_abs())?)
    }
}

/// CPU as whole nanocores; `None` when it is not a valid quantity or does not fit a JSON number.
pub(crate) fn cpu_nano(text: &str) -> Option<u64> {
    parse_nano(text)
        .filter(|nano| *nano <= MAX_SAFE)
        .map(|nano| nano as u64)
}

/// Memory as whole bytes (a sub-byte remainder is dropped); `None` when invalid or too large.
pub(crate) fn memory_bytes(text: &str) -> Option<u64> {
    parse_nano(text)
        .map(|nano| nano / 1_000_000_000)
        .filter(|bytes| *bytes <= MAX_SAFE)
        .map(|bytes| bytes as u64)
}

/// What one side (usage, request, limit, allocatable) says; a missing figure is `None`.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Quantities {
    pub cpu_nano: Option<u64>,
    pub memory_bytes: Option<u64>,
}

impl Quantities {
    fn of(value: Option<&Value>) -> Self {
        let text = |name: &str| value?.get(name)?.as_str();
        Self {
            cpu_nano: text("cpu").and_then(cpu_nano),
            memory_bytes: text("memory").and_then(memory_bytes),
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "kebab-case")]
pub(crate) enum MetricsState {
    Available,
    /// The cluster has no metrics API (no metrics-server): nothing is known, not "zero".
    ApiMissing,
    Denied,
    /// The API exists but has no sample for this object yet.
    NotCollected,
    /// The API is registered but not answering (or throttling).
    Unavailable,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct ContainerMetrics {
    pub name: String,
    /// `container`, `init` or `ephemeral`.
    pub kind: &'static str,
    /// Whether the metrics API reported this container (an init container never is).
    pub reported: bool,
    pub usage: Quantities,
    pub requests: Quantities,
    pub limits: Quantities,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Metrics {
    reference: ResourceRef,
    state: MetricsState,
    message: Option<String>,
    /// The sample's own timestamp and the window it averages, as the API reports them.
    collected_at: Option<String>,
    window_seconds: Option<u64>,
    /// A Pod: the regular containers and the sums; a Node: empty.
    containers: Vec<ContainerMetrics>,
    /// Pod or Node usage (the Pod's is the sum of its reported regular containers).
    usage: Quantities,
    /// Some regular container of the Pod did not report, so `usage` is only part of it.
    usage_partial: bool,
    /// Sums over the regular containers; a figure is absent unless every one of them declares it.
    requests: Quantities,
    limits: Quantities,
    /// A Node: what it can schedule and what it has.
    allocatable: Quantities,
    capacity: Quantities,
}

fn timestamp(value: Option<&Value>) -> Option<String> {
    let text = value?.as_str()?;
    (text.len() <= 40
        && text
            .bytes()
            .all(|b| b.is_ascii_digit() || b"-:TZ.+".contains(&b)))
    .then(|| text.to_string())
}

/// `"30s"` or `"1m0s"` style durations as the API writes them.
fn window_seconds(value: Option<&Value>) -> Option<u64> {
    let text = value?.as_str()?;
    let mut total = 0u64;
    let mut digits = String::new();
    for c in text.chars() {
        if c.is_ascii_digit() {
            digits.push(c);
        } else {
            let amount: u64 = digits.parse().ok()?;
            digits.clear();
            total = total.checked_add(match c {
                's' => amount,
                'm' => amount.checked_mul(60)?,
                'h' => amount.checked_mul(3600)?,
                _ => return None,
            })?;
        }
    }
    (digits.is_empty() && total > 0).then_some(total)
}

fn sum(parts: &[Option<u64>]) -> Option<u64> {
    parts
        .iter()
        .try_fold(0u64, |total, part| total.checked_add((*part)?))
        .filter(|total| u128::from(*total) <= MAX_SAFE)
}

fn empty(reference: ResourceRef, state: MetricsState, message: &str) -> Metrics {
    Metrics {
        reference,
        state,
        message: Some(message.to_string()),
        collected_at: None,
        window_seconds: None,
        containers: vec![],
        usage: Quantities::default(),
        usage_partial: false,
        requests: Quantities::default(),
        limits: Quantities::default(),
        allocatable: Quantities::default(),
        capacity: Quantities::default(),
    }
}

/// The containers a Pod declares, with their usage as the metrics API reported it.
fn pod_containers(pod: &Value, sample: &Value) -> Vec<ContainerMetrics> {
    let reported = sample
        .get("containers")
        .and_then(Value::as_array)
        .map_or(&[][..], Vec::as_slice);
    [
        ("containers", "container"),
        ("initContainers", "init"),
        ("ephemeralContainers", "ephemeral"),
    ]
    .into_iter()
    .flat_map(|(field, kind)| {
        pod.pointer(&format!("/spec/{field}"))
            .and_then(Value::as_array)
            .into_iter()
            .flatten()
            .filter_map(move |container| {
                let name = container.get("name")?.as_str()?;
                custom_resources::dns_label(name, 63).then_some((name, kind, container))
            })
    })
    .take(64)
    .map(|(name, kind, container)| {
        let measured = reported
            .iter()
            .find(|c| c.get("name").and_then(Value::as_str) == Some(name));
        ContainerMetrics {
            name: name.to_string(),
            kind,
            reported: measured.is_some(),
            usage: Quantities::of(measured.and_then(|c| c.get("usage"))),
            requests: Quantities::of(container.pointer("/resources/requests")),
            limits: Quantities::of(container.pointer("/resources/limits")),
        }
    })
    .collect()
}

/// Assembles a Pod's answer from the Pod object and its metrics sample.
pub(crate) fn pod_metrics(reference: ResourceRef, pod: &Value, sample: &Value) -> Metrics {
    let containers = pod_containers(pod, sample);
    let regular: Vec<&ContainerMetrics> = containers
        .iter()
        .filter(|c| c.kind == "container")
        .collect();
    let measured: Vec<&&ContainerMetrics> = regular.iter().filter(|c| c.reported).collect();
    let all = |pick: fn(&ContainerMetrics) -> Option<u64>| -> Option<u64> {
        if regular.is_empty() {
            return None;
        }
        sum(&regular.iter().map(|c| pick(c)).collect::<Vec<_>>())
    };
    Metrics {
        reference,
        state: MetricsState::Available,
        message: None,
        collected_at: timestamp(sample.get("timestamp")),
        window_seconds: window_seconds(sample.get("window")),
        usage: Quantities {
            cpu_nano: (!measured.is_empty())
                .then(|| {
                    sum(&measured
                        .iter()
                        .map(|c| c.usage.cpu_nano)
                        .collect::<Vec<_>>())
                })
                .flatten(),
            memory_bytes: (!measured.is_empty())
                .then(|| {
                    sum(&measured
                        .iter()
                        .map(|c| c.usage.memory_bytes)
                        .collect::<Vec<_>>())
                })
                .flatten(),
        },
        usage_partial: measured.len() < regular.len(),
        requests: Quantities {
            cpu_nano: all(|c| c.requests.cpu_nano),
            memory_bytes: all(|c| c.requests.memory_bytes),
        },
        limits: Quantities {
            cpu_nano: all(|c| c.limits.cpu_nano),
            memory_bytes: all(|c| c.limits.memory_bytes),
        },
        containers,
        allocatable: Quantities::default(),
        capacity: Quantities::default(),
    }
}

/// Assembles a Node's answer from the Node object and its metrics sample.
pub(crate) fn node_metrics(reference: ResourceRef, node: &Value, sample: &Value) -> Metrics {
    Metrics {
        usage: Quantities::of(sample.get("usage")),
        allocatable: Quantities::of(node.pointer("/status/allocatable")),
        capacity: Quantities::of(node.pointer("/status/capacity")),
        collected_at: timestamp(sample.get("timestamp")),
        window_seconds: window_seconds(sample.get("window")),
        ..empty(reference, MetricsState::Available, "")
    }
    .without_message()
}

impl Metrics {
    fn without_message(mut self) -> Self {
        self.message = None;
        self
    }
}

/// Why the metrics could not be read, by what the cluster answered.
fn refusal(error: &CallError) -> Option<(MetricsState, &'static str)> {
    match error {
        CallError::Kube(kube::Error::Api(status)) => match status.code {
            403 => Some((
                MetricsState::Denied,
                "Sem permissão para ler as métricas deste objeto.",
            )),
            404 => Some((
                MetricsState::NotCollected,
                "O cluster ainda não coletou métricas deste objeto.",
            )),
            429 | 500..=599 => Some((
                MetricsState::Unavailable,
                "A API de métricas não respondeu (indisponível ou limitando requisições). Nenhum valor é mostrado.",
            )),
            _ => None,
        },
        // The client retries a throttling or failing API until the deadline; the object itself
        // was just read, so the cluster is reachable and it is the metrics API that is silent.
        CallError::Timeout => Some((
            MetricsState::Unavailable,
            "A API de métricas não respondeu no prazo. Nenhum valor é mostrado.",
        )),
        _ => None,
    }
}

const NO_API: &str = "A API de métricas (metrics.k8s.io) não existe neste cluster: instale ou habilite o metrics-server. Nenhum valor é mostrado.";

async fn read(cache: &ClientCache, target: ResourceRef, kind: Kind) -> Result<Metrics, Failure> {
    with_connection(cache, &target.connection_id, |client| {
        let target = target.clone();
        async move {
            let (object, expected) =
                resource_detail::fetch_object(client.clone(), &target, Some(kind)).await?;
            resource_detail::verify(&object, &target, &expected)?;
            // Is there a metrics API at all? Its absence is not an answer about this object.
            match call(KUBE_TIMEOUT, async {
                let request = kube::core::Request::new(API)
                    .list(&ListParams::default())
                    .map_err(kube::Error::BuildRequest)?;
                client.request::<Value>(request).await
            })
            .await
            {
                Ok(list) => {
                    let wanted = if kind == Kind::Nodes { "nodes" } else { "pods" };
                    let offered =
                        list.get("resources")
                            .and_then(Value::as_array)
                            .is_some_and(|resources| {
                                resources
                                    .iter()
                                    .any(|r| r.get("name").and_then(Value::as_str) == Some(wanted))
                            });
                    if !offered {
                        return Ok(empty(target, MetricsState::ApiMissing, NO_API));
                    }
                }
                Err(CallError::Kube(kube::Error::Api(ref status))) if status.code == 404 => {
                    return Ok(empty(target, MetricsState::ApiMissing, NO_API));
                }
                Err(error) => {
                    return match refusal(&error) {
                        Some((state, message)) => Ok(empty(target, state, message)),
                        None => Err(error.into_failure()),
                    };
                }
            }
            let gvk = GroupVersionKind::gvk(
                "metrics.k8s.io",
                "v1beta1",
                if kind == Kind::Nodes {
                    "NodeMetrics"
                } else {
                    "PodMetrics"
                },
            );
            let resource = ApiResource::from_gvk_with_plural(
                &gvk,
                if kind == Kind::Nodes { "nodes" } else { "pods" },
            );
            let api: Api<DynamicObject> = match target.namespace.as_deref() {
                Some(namespace) if kind != Kind::Nodes => {
                    Api::namespaced_with(client.clone(), namespace, &resource)
                }
                _ => Api::all_with(client.clone(), &resource),
            };
            let sample = match call(KUBE_TIMEOUT, api.get(&target.name)).await {
                Ok(sample) => serde_json::to_value(sample)
                    .map_err(|_| Failure::message("Resposta de métricas inválida."))?,
                Err(error) => {
                    return match refusal(&error) {
                        Some((state, message)) => Ok(empty(target, state, message)),
                        None => Err(error.into_failure()),
                    };
                }
            };
            // A sample is for this object by name and namespace, or it is not used.
            let named = sample.pointer("/metadata/name").and_then(Value::as_str)
                == Some(target.name.as_str());
            let placed = kind == Kind::Nodes
                || sample
                    .pointer("/metadata/namespace")
                    .and_then(Value::as_str)
                    == target.namespace.as_deref();
            if !named || !placed {
                return Ok(empty(
                    target,
                    MetricsState::Unavailable,
                    "A API de métricas respondeu para outro objeto. Nenhum valor é mostrado.",
                ));
            }
            Ok(if kind == Kind::Nodes {
                node_metrics(target, &object, &sample)
            } else {
                pod_metrics(target, &object, &sample)
            })
        }
    })
    .await
}

pub(crate) async fn load(cache: &ClientCache, target: ResourceRef) -> Result<Metrics, String> {
    let kind = match resource_detail::validate(&target)? {
        Some(kind @ (Kind::Pods | Kind::Nodes)) => kind,
        _ => return Err("Métricas só estão disponíveis para Pods e Nodes.".into()),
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

/// Current usage next to requests, limits and allocatable, read on request.
#[tauri::command]
pub(crate) async fn get_metrics(
    cache: State<'_, ClientCache>,
    queries: State<'_, query_control::Queries>,
    window: tauri::Window,
    ticket: query_control::Ticket,
    reference: ResourceRef,
) -> Result<Metrics, String> {
    queries
        .run(window.label(), ticket, load(cache.inner(), reference))
        .await
}

#[cfg(test)]
#[path = "tests/metrics.rs"]
mod tests;
