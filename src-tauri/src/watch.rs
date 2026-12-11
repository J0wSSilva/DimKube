//! Continuous updates of one listing scope: list, then watch from the list's resourceVersion,
//! relist when the version expires and reconnect with backoff. Changes are buffered and read by
//! the UI with sequence numbers (long polls), so a consumer that stops reading is detected by
//! its lease, can never see a gap, and is resynchronized with a full snapshot when it falls too
//! far behind. Only the list-row fields leave the backend, as in the listings; Secrets are only
//! ever listed and watched as metadata.
use super::*;
use custom_resources::{CustomScope, CustomTarget, ResolvedApi};
use futures_util::{Stream, StreamExt};
use kube::api::WatchParams;
use kube::core::{ApiResource, WatchEvent};
use kube::discovery::{self};
use resources::{ResourceRow, ServerQuery};
use serde::Deserialize;
use std::collections::{BTreeMap, BTreeSet, HashMap, VecDeque};
use std::pin::Pin;
use std::time::Instant;
use tokio::sync::Notify;

/// The server reported the resourceVersion as too old (HTTP 410): list again.
const EXPIRED: &str =
    "A versão observada expirou no servidor (HTTP 410); a lista será recarregada.";
const PARTIAL: &str = "Lista parcial: a atualização contínua exige a lista completa. Refine os filtros ou use Atualizar.";
const NO_LIVE_RELEASES: &str = "Releases do Helm não têm atualização contínua: use Atualizar.";
const STOPPED: &str = "Atualização encerrada: nenhuma aba consome esta lista.";
const REPLACED: &str = "A conexão foi substituída; reabra a visão para atualizar de novo.";

/// Timing and size limits. Production values come from `Policy::default()`; tests shrink them.
#[derive(Debug, Clone)]
pub(crate) struct Policy {
    pub page_size: u32,
    pub max_pages: usize,
    pub backoff_base: Duration,
    pub backoff_max: Duration,
    /// Without a live watch for this long, the data is reported as stale.
    pub stale_after: Duration,
    /// Server-side timeout of one watch request, in seconds.
    pub watch_timeout_secs: u32,
    /// Changes read within this window are applied as one delta.
    pub flush_interval: Duration,
    pub max_batch: usize,
    /// Deltas kept for slow consumers before they get a snapshot instead.
    pub outbox_cap: usize,
    /// A stream nobody polls for this long ends by itself.
    pub lease: Duration,
    /// A reopened watch counts as live once it stays healthy this long, or delivers anything.
    pub settle: Duration,
    pub jitter: bool,
}

impl Default for Policy {
    fn default() -> Self {
        Self {
            page_size: PAGE_SIZE,
            max_pages: MAX_PAGES,
            backoff_base: Duration::from_secs(1),
            backoff_max: Duration::from_secs(30),
            stale_after: Duration::from_secs(30),
            watch_timeout_secs: 240,
            flush_interval: Duration::from_millis(100),
            max_batch: 500,
            outbox_cap: 2000,
            lease: Duration::from_secs(90),
            settle: Duration::from_secs(1),
            jitter: true,
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Hash)]
pub(crate) enum Source {
    Catalog(Kind),
    Custom(CustomTarget),
}

/// What one stream covers. Two streams of the same scope would show the same data.
#[derive(Debug, Clone, PartialEq, Eq, Hash)]
pub(crate) struct Scope {
    pub connection_id: String,
    pub source: Source,
    pub namespace: Option<String>,
    pub query: ServerQuery,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct WatchRequest {
    pub connection_id: String,
    #[serde(default)]
    pub kind: Option<Kind>,
    #[serde(default)]
    pub custom: Option<CustomTarget>,
    #[serde(default)]
    pub namespace: Option<String>,
    #[serde(default)]
    pub query: Option<ServerQuery>,
}

impl WatchRequest {
    /// Exactly one of a catalog kind or a custom target, with the same limits as a listing.
    pub(crate) fn scope(self) -> Result<Scope, String> {
        let source = match (self.kind, self.custom) {
            (Some(Kind::Helmreleases), None) => return Err(NO_LIVE_RELEASES.into()),
            (Some(kind), None) => Source::Catalog(kind),
            (None, Some(custom)) => {
                custom_resources::validate_target(&custom)?;
                Source::Custom(custom)
            }
            _ => return Err("Destino de atualização inválido.".into()),
        };
        let namespace = match &source {
            Source::Catalog(kind) if kind.cluster_scoped() => None,
            _ => self.namespace,
        };
        if let Some(namespace) = &namespace {
            validate_namespace(namespace)?;
        }
        let query = self.query.unwrap_or_default();
        resource_query::validate(&query)?;
        if self.connection_id.is_empty() {
            return Err("Conexão inválida.".into());
        }
        Ok(Scope {
            connection_id: self.connection_id,
            source,
            namespace,
            query,
        })
    }
}

/// Where the stream is. `Live` data is current; `Reconnecting` is probably current; `Stale`
/// may be outdated. The last four end the stream.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "kebab-case")]
pub(crate) enum Phase {
    Listing,
    Live,
    Reconnecting,
    Relisting,
    Stale,
    Partial,
    Denied,
    Unavailable,
    Stopped,
}

impl Phase {
    #[cfg(test)]
    pub(crate) fn terminal(self) -> bool {
        matches!(
            self,
            Phase::Partial | Phase::Denied | Phase::Unavailable | Phase::Stopped
        )
    }
}

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub(crate) enum Data {
    /// Replaces everything the consumer holds.
    Snapshot { rows: Vec<ResourceRow> },
    /// Applies on top of the data at the consumer's previous sequence.
    Delta {
        upserts: Vec<ResourceRow>,
        /// UIDs of objects that no longer exist.
        removed: Vec<String>,
    },
}

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Poll {
    /// Last sequence this answer covers; the next poll asks for what comes after it.
    pub seq: u64,
    pub phase: Phase,
    /// Consecutive failures behind a reconnecting or stale phase.
    pub attempt: u32,
    /// Fixed text for a degraded or ended stream; never the cluster's own message.
    pub message: Option<String>,
    /// Epoch milliseconds when the phase began.
    pub phase_since: i64,
    /// Epoch milliseconds of the last moment the data was known current.
    pub last_sync: Option<i64>,
    pub data: Option<Data>,
    pub closed: bool,
}

fn now_ms() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|elapsed| elapsed.as_millis() as i64)
        .unwrap_or(0)
}

/// Rows keep the server's order (namespace, name); the UID is the identity.
type RowKey = (String, String, String);

struct Inner {
    seq: u64,
    /// Sequence of the last full replacement of the rows.
    snapshot_seq: u64,
    /// Deltas up to this sequence were dropped to bound memory.
    trimmed_through: u64,
    phase: Phase,
    attempt: u32,
    message: Option<String>,
    phase_since: i64,
    last_sync: Option<i64>,
    rows: BTreeMap<RowKey, ResourceRow>,
    keys: HashMap<String, RowKey>,
    outbox: VecDeque<(u64, Vec<ResourceRow>, Vec<String>)>,
    closed: bool,
    last_poll: Instant,
}

/// The shared state of one scope's stream.
pub(crate) struct Feed {
    inner: Mutex<Inner>,
    notify: Notify,
    policy: Policy,
    /// Something outside the stream changed the cluster's state (an operation, a credential):
    /// the next step lists again instead of trusting the watch.
    relist: std::sync::atomic::AtomicBool,
}

fn key_of(row: &ResourceRow) -> Option<(String, RowKey)> {
    let uid = row.uid.clone().filter(|uid| !uid.is_empty())?;
    Some((
        uid.clone(),
        (
            row.namespace.clone().unwrap_or_default(),
            row.name.clone().unwrap_or_default(),
            uid,
        ),
    ))
}

impl Feed {
    pub(crate) fn new(policy: Policy) -> Arc<Self> {
        Arc::new(Self {
            inner: Mutex::new(Inner {
                seq: 0,
                snapshot_seq: 0,
                trimmed_through: 0,
                phase: Phase::Listing,
                attempt: 0,
                message: None,
                phase_since: now_ms(),
                last_sync: None,
                rows: BTreeMap::new(),
                keys: HashMap::new(),
                outbox: VecDeque::new(),
                closed: false,
                last_poll: Instant::now(),
            }),
            notify: Notify::new(),
            policy,
            relist: std::sync::atomic::AtomicBool::new(false),
        })
    }

    fn lock(&self) -> std::sync::MutexGuard<'_, Inner> {
        self.inner.lock().unwrap_or_else(PoisonError::into_inner)
    }

    fn changed(&self, inner: &mut Inner) {
        inner.seq += 1;
        self.notify.notify_waiters();
    }

    pub(crate) fn set_phase(&self, phase: Phase, attempt: u32, message: Option<&str>) {
        let mut inner = self.lock();
        if inner.closed {
            return;
        }
        if inner.phase != phase || inner.attempt != attempt || inner.message.as_deref() != message {
            if inner.phase != phase {
                inner.phase_since = now_ms();
            }
            inner.phase = phase;
            inner.attempt = attempt;
            inner.message = message.map(str::to_string);
            self.changed(&mut inner);
        }
    }

    /// Ends the stream in a terminal phase; consumers see it on their next poll.
    pub(crate) fn finish(&self, phase: Phase, message: &str) {
        let mut inner = self.lock();
        if inner.closed {
            return;
        }
        inner.phase = phase;
        inner.attempt = 0;
        inner.message = Some(message.to_string());
        inner.phase_since = now_ms();
        inner.closed = true;
        self.changed(&mut inner);
    }

    /// Asks the stream to list again as soon as it can.
    pub(crate) fn request_relist(&self) {
        self.relist.store(true, Ordering::SeqCst);
    }

    fn take_relist(&self) -> bool {
        self.relist.swap(false, Ordering::SeqCst)
    }

    pub(crate) fn mark_sync(&self) {
        self.lock().last_sync = Some(now_ms());
    }

    /// A relist: everything consumers hold is replaced.
    fn replace(&self, rows: Vec<ResourceRow>) {
        let mut inner = self.lock();
        inner.rows.clear();
        inner.keys.clear();
        for row in rows {
            if let Some((uid, key)) = key_of(&row) {
                inner.keys.insert(uid, key.clone());
                inner.rows.insert(key, row);
            }
        }
        inner.outbox.clear();
        inner.trimmed_through = 0;
        self.changed(&mut inner);
        inner.snapshot_seq = inner.seq;
    }

    fn apply(&self, upserts: Vec<ResourceRow>, removed: Vec<String>) {
        if upserts.is_empty() && removed.is_empty() {
            return;
        }
        let mut inner = self.lock();
        if inner.closed {
            return;
        }
        let mut next_uids: BTreeSet<_> = inner.keys.keys().cloned().collect();
        for uid in &removed {
            next_uids.remove(uid);
        }
        for row in &upserts {
            if let Some((uid, _)) = key_of(row) {
                next_uids.insert(uid);
            }
        }
        if next_uids.len() > self.policy.page_size as usize * self.policy.max_pages {
            drop(inner);
            self.finish(Phase::Partial, PARTIAL);
            return;
        }
        for uid in &removed {
            if let Some(key) = inner.keys.remove(uid) {
                inner.rows.remove(&key);
            }
        }
        for row in &upserts {
            if let Some((uid, key)) = key_of(row) {
                if let Some(old) = inner.keys.insert(uid.clone(), key.clone()) {
                    inner.rows.remove(&old);
                }
                // A recreation at the same namespace/name replaces the old UID.
                let replaced: Vec<_> = inner
                    .rows
                    .keys()
                    .filter(|old| old.0 == key.0 && old.1 == key.1 && old.2 != key.2)
                    .cloned()
                    .collect();
                for old in replaced {
                    inner.rows.remove(&old);
                    inner.keys.remove(&old.2);
                }
                inner.rows.insert(key, row.clone());
            }
        }
        self.changed(&mut inner);
        let seq = inner.seq;
        inner.outbox.push_back((seq, upserts, removed));
        while inner.outbox.len() > self.policy.outbox_cap {
            if let Some((dropped, ..)) = inner.outbox.pop_front() {
                inner.trimmed_through = dropped;
            }
        }
    }

    pub(crate) fn is_closed(&self) -> bool {
        self.lock().closed
    }

    fn stopped(&self) -> bool {
        let inner = self.lock();
        inner.closed || inner.last_poll.elapsed() > self.policy.lease
    }

    /// Whether the data was current less than `stale_after` ago.
    fn fresh(&self) -> bool {
        let inner = self.lock();
        inner.last_sync.is_some_and(|at| {
            now_ms().saturating_sub(at) < self.policy.stale_after.as_millis() as i64
        })
    }

    fn poll_now(inner: &Inner, after: u64) -> Poll {
        let data = if inner.seq <= after || inner.snapshot_seq == 0 {
            None
        } else if after < inner.snapshot_seq || after < inner.trimmed_through {
            Some(Data::Snapshot {
                rows: inner.rows.values().cloned().collect(),
            })
        } else {
            // Later changes override earlier ones, so a slow consumer reads one delta.
            let mut upserts: BTreeMap<String, ResourceRow> = BTreeMap::new();
            let mut removed: BTreeSet<String> = BTreeSet::new();
            for (seq, ups, rem) in &inner.outbox {
                if *seq <= after {
                    continue;
                }
                for uid in rem {
                    upserts.remove(uid);
                    removed.insert(uid.clone());
                }
                for row in ups {
                    if let Some(uid) = &row.uid {
                        removed.remove(uid);
                        upserts.insert(uid.clone(), row.clone());
                    }
                }
            }
            (!upserts.is_empty() || !removed.is_empty()).then(|| Data::Delta {
                upserts: upserts.into_values().collect(),
                removed: removed.into_iter().collect(),
            })
        };
        Poll {
            seq: inner.seq,
            phase: inner.phase,
            attempt: inner.attempt,
            message: inner.message.clone(),
            phase_since: inner.phase_since,
            last_sync: inner.last_sync,
            data,
            closed: inner.closed,
        }
    }

    /// Everything after `after`, waiting up to `wait` for something to change. Each call is
    /// also the consumer's proof of life.
    pub(crate) async fn poll(&self, after: u64, wait: Duration) -> Poll {
        let deadline = tokio::time::Instant::now() + wait;
        loop {
            let mut notified = std::pin::pin!(self.notify.notified());
            notified.as_mut().enable();
            {
                let mut inner = self.lock();
                inner.last_poll = Instant::now();
                if inner.seq > after || inner.closed {
                    return Self::poll_now(&inner, after);
                }
            }
            let remaining = deadline.saturating_duration_since(tokio::time::Instant::now());
            if remaining.is_zero() || tokio::time::timeout(remaining, notified).await.is_err() {
                return Self::poll_now(&self.lock(), after);
            }
        }
    }
}

/// How one scope is read and mapped to rows.
#[derive(Clone)]
enum Mapper {
    Catalog(Kind),
    Custom(ResolvedApi),
}

struct Target {
    mapper: Mapper,
    resource: ApiResource,
    namespaced: bool,
}

impl Target {
    fn api(&self, client: Client, namespace: Option<&str>) -> Api<DynamicObject> {
        match namespace.filter(|_| self.namespaced) {
            Some(namespace) => Api::namespaced_with(client, namespace, &self.resource),
            None => Api::all_with(client, &self.resource),
        }
    }

    fn rows(&self, connection_id: &str, items: Vec<Value>) -> Vec<ResourceRow> {
        let list = serde_json::json!({ "items": items });
        let now = now_epoch();
        match &self.mapper {
            Mapper::Catalog(kind) => {
                resources::rows_from_list(*kind, connection_id, &list, now).unwrap_or_default()
            }
            Mapper::Custom(api) => {
                custom_resources::rows_from_list(connection_id, api, &list, now).unwrap_or_default()
            }
        }
    }
}

async fn resolve(client: &Client, scope: &Scope) -> Result<Target, Failure> {
    match &scope.source {
        Source::Catalog(kind) => {
            let (resource, _) = call(KUBE_TIMEOUT, discovery::pinned_kind(client, &kind.gvk()))
                .await
                .map_err(|error| error.into_failure_for(*kind, &scope.connection_id))?;
            Ok(Target {
                mapper: Mapper::Catalog(*kind),
                resource,
                namespaced: !kind.cluster_scoped(),
            })
        }
        Source::Custom(custom) => {
            let (api, resource) =
                custom_resources::resolve_api(client, custom, None, &scope.connection_id).await?;
            Ok(Target {
                namespaced: api.scope == CustomScope::Namespaced,
                mapper: Mapper::Custom(api),
                resource,
            })
        }
    }
}

struct Listed {
    rows: Vec<ResourceRow>,
    resource_version: String,
    complete: bool,
}

async fn list_all(
    client: &Client,
    target: &Target,
    scope: &Scope,
    policy: &Policy,
) -> Result<Listed, Failure> {
    let api = target.api(client.clone(), scope.namespace.as_deref());
    // Secrets are never requested as full objects, not even to be listed for a watch.
    let metadata_only = scope.source == Source::Catalog(Kind::Secrets);
    let mut token: Option<String> = None;
    let mut resource_version = String::new();
    let mut rows = Vec::new();
    for page in 1..=policy.max_pages {
        let mut params = ListParams::default().limit(policy.page_size);
        if !scope.query.exact_name.is_empty() {
            params = params.fields(&format!("metadata.name={}", scope.query.exact_name));
        }
        if !scope.query.label_selector.is_empty() {
            params = params.labels(&scope.query.label_selector);
        }
        if let Some(token) = &token {
            params = params.continue_token(token);
        }
        let json = call(KUBE_TIMEOUT, async {
            if metadata_only {
                api.list_metadata(&params)
                    .await
                    .and_then(|list| serde_json::to_value(list).map_err(kube::Error::SerdeError))
            } else {
                api.list(&params)
                    .await
                    .and_then(|list| serde_json::to_value(list).map_err(kube::Error::SerdeError))
            }
        })
        .await
        .map_err(|error| match error {
            CallError::Kube(kube::Error::Api(ref status)) if status.code == 403 => {
                Failure::denied(format!(
                    "Sem permissão para listar {} em {}",
                    target.resource.plural, scope.connection_id
                ))
            }
            CallError::Kube(kube::Error::Api(ref status)) if status.code == 410 => {
                Failure::message("A paginação expirou no servidor (HTTP 410).")
            }
            error => error.into_failure(),
        })?;
        if page == 1 {
            resource_version = json
                .pointer("/metadata/resourceVersion")
                .and_then(Value::as_str)
                .filter(|version| !version.is_empty())
                .ok_or_else(|| Failure::message("A lista não informou resourceVersion."))?
                .to_string();
        }
        if json
            .pointer("/metadata/resourceVersion")
            .and_then(Value::as_str)
            != Some(resource_version.as_str())
        {
            return Err(Failure::message(
                "A versão da lista mudou durante a paginação; recarregando.",
            ));
        }
        let items = json
            .get("items")
            .and_then(Value::as_array)
            .cloned()
            .ok_or_else(|| Failure::message("Resposta inesperada do cluster."))?;
        rows.extend(target.rows(&scope.connection_id, items));
        token = json
            .pointer("/metadata/continue")
            .and_then(Value::as_str)
            .filter(|token| !token.is_empty())
            .map(str::to_string);
        if rows.len() > policy.page_size as usize * policy.max_pages {
            rows.truncate(policy.page_size as usize * policy.max_pages);
            return Ok(Listed {
                rows,
                resource_version,
                complete: false,
            });
        }
        if token.is_none() {
            return Ok(Listed {
                rows,
                resource_version,
                complete: true,
            });
        }
    }
    Ok(Listed {
        rows,
        resource_version,
        complete: false,
    })
}

enum Ev {
    Upsert(Value),
    Remove(Value),
    Bookmark(String),
    Error(u16),
}

type Events = Pin<Box<dyn Stream<Item = Result<Ev, kube::Error>> + Send>>;

fn convert<K: Serialize>(event: Result<WatchEvent<K>, kube::Error>) -> Result<Ev, kube::Error> {
    let value = |object: K| serde_json::to_value(object).map_err(kube::Error::SerdeError);
    Ok(match event? {
        WatchEvent::Added(object) | WatchEvent::Modified(object) => Ev::Upsert(value(object)?),
        WatchEvent::Deleted(object) => Ev::Remove(value(object)?),
        WatchEvent::Bookmark(bookmark) => Ev::Bookmark(bookmark.metadata.resource_version),
        WatchEvent::Error(status) => Ev::Error(status.code),
    })
}

async fn open(
    client: &Client,
    target: &Target,
    scope: &Scope,
    policy: &Policy,
    resource_version: &str,
) -> Result<Events, Failure> {
    let api = target.api(client.clone(), scope.namespace.as_deref());
    let mut params = WatchParams::default().timeout(policy.watch_timeout_secs);
    if !scope.query.exact_name.is_empty() {
        params = params.fields(&format!("metadata.name={}", scope.query.exact_name));
    }
    if !scope.query.label_selector.is_empty() {
        params = params.labels(&scope.query.label_selector);
    }
    let metadata_only = scope.source == Source::Catalog(Kind::Secrets);
    match call_open(&api, &params, resource_version, metadata_only).await {
        Ok(events) => Ok(events),
        Err(CallError::Kube(kube::Error::Api(ref status))) if status.code == 410 => {
            Err(Failure::message(EXPIRED))
        }
        Err(CallError::Kube(kube::Error::Api(ref status))) if status.code == 403 => {
            Err(Failure::denied(format!(
                "Sem permissão para observar {} em {}",
                target.resource.plural, scope.connection_id
            )))
        }
        Err(error) => Err(error.into_failure()),
    }
}

async fn call_open(
    api: &Api<DynamicObject>,
    params: &WatchParams,
    resource_version: &str,
    metadata_only: bool,
) -> Result<Events, CallError> {
    let request = async {
        if metadata_only {
            let stream = api.watch_metadata(params, resource_version).await?;
            Ok::<Events, kube::Error>(Box::pin(stream.map(convert)))
        } else {
            let stream = api.watch(params, resource_version).await?;
            Ok::<Events, kube::Error>(Box::pin(stream.map(convert)))
        }
    };
    call(KUBE_TIMEOUT, request).await
}

/// Why reading a watch ended.
enum Ended {
    /// Nobody reads this stream any more.
    Stopped,
    /// The connection was replaced (reload, renewed credentials).
    Replaced,
    /// The server closed the watch (its timeout). `established`: it had proven healthy.
    Closed {
        established: bool,
    },
    /// The resourceVersion is too old.
    Expired,
    /// The server refuses the watch.
    Denied,
    Failed {
        established: bool,
    },
}

/// Changes read since the last flush; a later change to the same object wins.
#[derive(Default)]
struct Batch {
    upserts: BTreeMap<String, ResourceRow>,
    removed: BTreeSet<String>,
}

impl Batch {
    fn len(&self) -> usize {
        self.upserts.len() + self.removed.len()
    }

    fn flush(&mut self, feed: &Feed) {
        feed.apply(
            std::mem::take(&mut self.upserts).into_values().collect(),
            std::mem::take(&mut self.removed).into_iter().collect(),
        );
    }

    /// Takes one added, modified or deleted object. Objects without a UID cannot be keyed.
    fn absorb(
        &mut self,
        feed: &Feed,
        target: &Target,
        scope: &Scope,
        resource_version: &mut String,
        deleted: bool,
        object: Value,
    ) {
        if let Some(version) = object
            .pointer("/metadata/resourceVersion")
            .and_then(Value::as_str)
            .filter(|version| !version.is_empty())
        {
            *resource_version = version.to_string();
        }
        feed.mark_sync();
        let Some(uid) = object
            .pointer("/metadata/uid")
            .and_then(Value::as_str)
            .filter(|uid| !uid.is_empty())
            .map(str::to_string)
        else {
            return;
        };
        if deleted {
            self.upserts.remove(&uid);
            self.removed.insert(uid);
        } else if let Some(row) = target
            .rows(&scope.connection_id, vec![object])
            .into_iter()
            .next()
        {
            self.removed.remove(&uid);
            self.upserts.insert(uid, row);
        }
    }
}

/// Reads one watch connection, applying changes in batches. A stream that was not live (the
/// first watch after a failure) becomes live with its first event or after `settle`.
async fn read(
    feed: &Feed,
    events: &mut Events,
    target: &Target,
    scope: &Scope,
    resource_version: &mut String,
    connected: &(dyn Fn() -> bool + Sync),
) -> Ended {
    let policy = &feed.policy;
    let mut batch = Batch::default();
    let mut established = false;
    let opened = Instant::now();
    loop {
        if feed.stopped() {
            batch.flush(feed);
            return Ended::Stopped;
        }
        if !connected() {
            batch.flush(feed);
            return Ended::Replaced;
        }
        if feed.take_relist() {
            batch.flush(feed);
            return Ended::Expired;
        }
        if !established && opened.elapsed() >= policy.settle {
            established = true;
            feed.set_phase(Phase::Live, 0, None);
        }
        match tokio::time::timeout(policy.flush_interval, events.next()).await {
            Err(_) => batch.flush(feed),
            Ok(None) => {
                batch.flush(feed);
                return Ended::Closed { established };
            }
            Ok(Some(Err(error))) => {
                batch.flush(feed);
                return match error {
                    kube::Error::Api(ref status) if status.code == 410 => Ended::Expired,
                    kube::Error::Api(ref status) if status.code == 403 => Ended::Denied,
                    _ => Ended::Failed { established },
                };
            }
            Ok(Some(Ok(Ev::Error(code)))) => {
                batch.flush(feed);
                return match code {
                    410 => Ended::Expired,
                    403 => Ended::Denied,
                    _ => Ended::Failed { established },
                };
            }
            Ok(Some(Ok(event))) => {
                if !established {
                    established = true;
                    feed.set_phase(Phase::Live, 0, None);
                }
                match event {
                    Ev::Bookmark(version) => {
                        *resource_version = version;
                        feed.mark_sync();
                    }
                    Ev::Upsert(object) => {
                        batch.absorb(feed, target, scope, resource_version, false, object)
                    }
                    Ev::Remove(object) => {
                        batch.absorb(feed, target, scope, resource_version, true, object)
                    }
                    Ev::Error(_) => {}
                }
            }
        }
        if batch.len() >= policy.max_batch {
            batch.flush(feed);
        }
    }
}

/// Exponential backoff, capped, with a little jitter so reconnecting streams spread out.
pub(crate) fn backoff(policy: &Policy, attempt: u32) -> Duration {
    let exponent = attempt.saturating_sub(1).min(16);
    let delay = policy
        .backoff_base
        .saturating_mul(1u32 << exponent)
        .min(policy.backoff_max);
    if !policy.jitter {
        return delay;
    }
    let spread = (SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|elapsed| elapsed.subsec_nanos())
        .unwrap_or(0)
        % 41) as i64
        - 20;
    Duration::from_millis((delay.as_millis() as i64 * (100 + spread) / 100).max(1) as u64)
}

/// Waits out the backoff, moving from `Reconnecting` to `Stale` once the data is old enough.
/// Returns false when the stream was stopped meanwhile.
async fn wait(stream: &Feed, attempt: u32, message: &str) -> bool {
    let policy = &stream.policy;
    let mut remaining = backoff(policy, attempt);
    loop {
        let phase = if stream.fresh() {
            Phase::Reconnecting
        } else {
            Phase::Stale
        };
        stream.set_phase(phase, attempt, Some(message));
        if stream.stopped() {
            return false;
        }
        if remaining.is_zero() {
            return true;
        }
        let step = remaining.min(policy.flush_interval.max(Duration::from_millis(5)));
        tokio::time::sleep(step).await;
        remaining -= step;
    }
}

/// The failure of a list or a watch, as the stream's next step.
enum Next {
    Retry(&'static str),
    End(Phase, String),
}

fn classify(failure: &Failure) -> Next {
    if failure.denied {
        Next::End(Phase::Denied, failure.message.clone())
    } else {
        Next::Retry("Falha ao atualizar; nova tentativa em andamento.")
    }
}

/// The whole life of one scope's stream: list, watch, reconnect, relist.
pub(crate) async fn run(cache: ClientCache, scope: Scope, feed: Arc<Feed>) {
    let policy = feed.policy.clone();
    let revision = match cache.connections.snapshot(&scope.connection_id) {
        Ok(snapshot) => snapshot.cache_key,
        Err(error) => {
            feed.finish(Phase::Unavailable, &error.to_string());
            return;
        }
    };
    let connected = || {
        cache
            .connections
            .ensure_current(&scope.connection_id, &revision)
            .is_ok()
    };
    let mut attempt: u32 = 0;
    let mut first = true;
    let mut relist = true;
    let mut resource_version = String::new();
    let mut target: Option<Arc<Target>> = None;
    loop {
        if feed.stopped() {
            feed.finish(Phase::Stopped, STOPPED);
            return;
        }
        if !connected() {
            feed.finish(Phase::Unavailable, REPLACED);
            return;
        }
        if feed.take_relist() {
            relist = true;
            attempt = 0;
        }
        if relist {
            if attempt == 0 {
                feed.set_phase(
                    if first {
                        Phase::Listing
                    } else {
                        Phase::Relisting
                    },
                    0,
                    None,
                );
            }
            let listed = with_connection(&cache, &scope.connection_id, |client| {
                let (scope, policy) = (&scope, &policy);
                async move {
                    let target = resolve(&client, scope).await?;
                    let listed = list_all(&client, &target, scope, policy).await?;
                    Ok((target, listed))
                }
            })
            .await;
            match listed {
                Ok((resolved, listed)) => {
                    feed.replace(listed.rows);
                    feed.mark_sync();
                    first = false;
                    attempt = 0;
                    if !listed.complete {
                        feed.finish(Phase::Partial, PARTIAL);
                        return;
                    }
                    resource_version = listed.resource_version;
                    target = Some(Arc::new(resolved));
                    relist = false;
                    // A fresh list is current data, whatever happens to the watch next.
                    feed.set_phase(Phase::Live, 0, None);
                }
                Err(failure) => match classify(&failure) {
                    Next::End(phase, message) => {
                        feed.finish(phase, &message);
                        return;
                    }
                    Next::Retry(message) => {
                        attempt += 1;
                        if !wait(&feed, attempt, message).await {
                            feed.finish(Phase::Stopped, STOPPED);
                            return;
                        }
                        continue;
                    }
                },
            }
        }
        let Some(current) = target.clone() else {
            relist = true;
            continue;
        };
        let opened = with_stream_connection(&cache, &scope.connection_id, |client| {
            let (current, scope, policy, version) = (&current, &scope, &policy, &resource_version);
            async move { open(&client, current, scope, policy, version).await }
        })
        .await;
        let mut events = match opened {
            Ok(events) => events,
            Err(failure) if failure.message == EXPIRED => {
                relist = true;
                continue;
            }
            Err(failure) => match classify(&failure) {
                Next::End(phase, message) => {
                    feed.finish(phase, &message);
                    return;
                }
                Next::Retry(message) => {
                    attempt += 1;
                    if !wait(&feed, attempt, message).await {
                        feed.finish(Phase::Stopped, STOPPED);
                        return;
                    }
                    continue;
                }
            },
        };
        match read(
            &feed,
            &mut events,
            &current,
            &scope,
            &mut resource_version,
            &connected,
        )
        .await
        {
            Ended::Stopped => {
                feed.finish(Phase::Stopped, STOPPED);
                return;
            }
            Ended::Replaced => {
                feed.finish(Phase::Unavailable, REPLACED);
                return;
            }
            Ended::Denied => {
                feed.finish(
                    Phase::Denied,
                    &format!(
                        "Sem permissão para observar {} em {}",
                        current.resource.plural, scope.connection_id
                    ),
                );
                return;
            }
            Ended::Expired => {
                attempt = 0;
                relist = true;
            }
            // A watch that ran healthy and ended (the server's timeout) reopens at once.
            Ended::Closed { established: true } => attempt = 0,
            Ended::Failed { established } | Ended::Closed { established } => {
                attempt = if established { 1 } else { attempt + 1 };
                if !wait(
                    &feed,
                    attempt,
                    "Conexão de atualização interrompida; reconectando.",
                )
                .await
                {
                    feed.finish(Phase::Stopped, STOPPED);
                    return;
                }
            }
        }
    }
}

/// Streams the app keeps open at once, in total and for one connection.
pub(crate) const MAX_STREAMS: usize = 16;
pub(crate) const MAX_STREAMS_PER_CONNECTION: usize = 8;

#[derive(Debug, Clone, Copy)]
pub(crate) struct Limits {
    pub global: usize,
    pub per_connection: usize,
}

impl Default for Limits {
    fn default() -> Self {
        Self {
            global: MAX_STREAMS,
            per_connection: MAX_STREAMS_PER_CONNECTION,
        }
    }
}

const UNKNOWN: &str = "Atualização desconhecida ou encerrada.";

struct Entry {
    window: String,
    scope: Scope,
    feed: Arc<Feed>,
    task: tauri::async_runtime::JoinHandle<()>,
    /// Who reads this stream (a list, a detail tab), and when each last did.
    consumers: HashMap<String, Instant>,
}

impl Entry {
    fn end(self) {
        self.feed.finish(Phase::Stopped, STOPPED);
        self.task.abort();
    }
}

/// A consumer id names a tab or a view; it never carries data.
fn valid_consumer(consumer: &str) -> bool {
    !consumer.is_empty()
        && consumer.len() <= 64
        && consumer
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_' | b':'))
}

#[derive(Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Started {
    pub id: String,
    /// Another consumer already had this scope: no new connection to the cluster was opened.
    pub shared: bool,
    pub consumers: usize,
}

/// The registry of streams. One stream serves every consumer of a scope (in one window); it
/// ends when its last consumer leaves or stops reading, and the number of open streams is
/// bounded in total and per connection.
#[derive(Default)]
pub(crate) struct Hub {
    next: std::sync::atomic::AtomicU64,
    entries: Mutex<HashMap<String, Entry>>,
    limits: Limits,
}

impl Hub {
    #[cfg(test)]
    pub(crate) fn with_limits(limits: Limits) -> Self {
        Self {
            limits,
            ..Self::default()
        }
    }

    fn entries(&self) -> std::sync::MutexGuard<'_, HashMap<String, Entry>> {
        self.entries.lock().unwrap_or_else(PoisonError::into_inner)
    }

    /// Drops consumers that stopped reading, and the streams left with none or already ended.
    fn reap(entries: &mut HashMap<String, Entry>) {
        let dead: Vec<String> = entries
            .iter_mut()
            .filter_map(|(id, entry)| {
                let lease = entry.feed.policy.lease;
                entry.consumers.retain(|_, seen| seen.elapsed() <= lease);
                (entry.consumers.is_empty() || entry.feed.is_closed()).then(|| id.clone())
            })
            .collect();
        for id in dead {
            if let Some(entry) = entries.remove(&id) {
                entry.end();
            }
        }
    }

    pub(crate) fn subscribe(
        &self,
        cache: &ClientCache,
        window: &str,
        scope: Scope,
        consumer: &str,
        policy: Policy,
    ) -> Result<Started, String> {
        if !valid_consumer(consumer) {
            return Err("Consumidor de atualização inválido.".into());
        }
        let mut entries = self.entries();
        Self::reap(&mut entries);
        if let Some((id, entry)) = entries
            .iter_mut()
            .find(|(_, entry)| entry.window == window && entry.scope == scope)
        {
            entry.consumers.insert(consumer.to_string(), Instant::now());
            return Ok(Started {
                id: id.clone(),
                shared: true,
                consumers: entry.consumers.len(),
            });
        }
        if entries.len() >= self.limits.global {
            return Err(format!(
                "Limite de {} atualizações contínuas simultâneas atingido. Feche abas ou desligue a atualização contínua.",
                self.limits.global
            ));
        }
        if entries
            .values()
            .filter(|entry| entry.scope.connection_id == scope.connection_id)
            .count()
            >= self.limits.per_connection
        {
            return Err(format!(
                "Limite de {} atualizações contínuas por conexão atingido. Feche abas ou desligue a atualização contínua.",
                self.limits.per_connection
            ));
        }
        let id = format!("watch-{}", self.next.fetch_add(1, Ordering::Relaxed) + 1);
        let feed = Feed::new(policy);
        let task = tauri::async_runtime::spawn(run(cache.clone(), scope.clone(), feed.clone()));
        entries.insert(
            id.clone(),
            Entry {
                window: window.to_string(),
                scope,
                feed,
                task,
                consumers: HashMap::from([(consumer.to_string(), Instant::now())]),
            },
        );
        Ok(Started {
            id,
            shared: false,
            consumers: 1,
        })
    }

    /// A consumer leaves; the stream ends with its last one.
    pub(crate) fn unsubscribe(&self, window: &str, id: &str, consumer: &str) {
        let mut entries = self.entries();
        let Some(entry) = entries.get_mut(id).filter(|entry| entry.window == window) else {
            return;
        };
        entry.consumers.remove(consumer);
        if entry.consumers.is_empty()
            && let Some(entry) = entries.remove(id)
        {
            entry.end();
        }
    }

    /// Makes every stream of a connection in this window list again: after an operation or a
    /// change of credentials the cluster's state is not what the watch last said. Returns how
    /// many streams were asked.
    pub(crate) fn refresh(&self, window: &str, connection_id: &str) -> usize {
        let entries = self.entries();
        let affected: Vec<_> = entries
            .values()
            .filter(|entry| entry.window == window && entry.scope.connection_id == connection_id)
            .collect();
        for entry in &affected {
            entry.feed.request_relist();
        }
        affected.len()
    }

    /// Ends every stream of a window (the window closed).
    pub(crate) fn close(&self, window: &str) {
        let mut entries = self.entries();
        let ids: Vec<String> = entries
            .iter()
            .filter(|(_, entry)| entry.window == window)
            .map(|(id, _)| id.clone())
            .collect();
        for id in ids {
            if let Some(entry) = entries.remove(&id) {
                entry.end();
            }
        }
    }

    /// Streams open now, in total and per connection.
    #[cfg(test)]
    pub(crate) fn len(&self) -> usize {
        self.entries().len()
    }

    #[cfg(test)]
    pub(crate) fn consumers(&self, id: &str) -> usize {
        self.entries()
            .get(id)
            .map_or(0, |entry| entry.consumers.len())
    }

    pub(crate) async fn poll(
        &self,
        window: &str,
        id: &str,
        consumer: &str,
        after: u64,
        wait: Duration,
    ) -> Result<Poll, String> {
        let feed = {
            let mut entries = self.entries();
            Self::reap(&mut entries);
            let entry = entries
                .get_mut(id)
                .filter(|entry| entry.window == window)
                .ok_or_else(|| UNKNOWN.to_string())?;
            // Every poll is the consumer's proof of life; an unknown consumer cannot read.
            let seen = entry
                .consumers
                .get_mut(consumer)
                .ok_or_else(|| UNKNOWN.to_string())?;
            *seen = Instant::now();
            entry.feed.clone()
        };
        let answer = feed.poll(after, wait.min(Duration::from_secs(30))).await;
        if let Some(seen) = self
            .entries()
            .get_mut(id)
            .and_then(|entry| entry.consumers.get_mut(consumer))
        {
            *seen = Instant::now();
        }
        Ok(answer)
    }
}

/// Starts (or joins) keeping one listing scope up to date. Read-only: a list and watches.
#[tauri::command]
pub(crate) fn watch_start(
    cache: State<'_, ClientCache>,
    hub: State<'_, Hub>,
    window: tauri::Window,
    request: WatchRequest,
    consumer: String,
) -> Result<Started, String> {
    let scope = request.scope()?;
    cache
        .connections
        .snapshot(&scope.connection_id)
        .map_err(|error| error.to_string())?;
    hub.subscribe(
        cache.inner(),
        window.label(),
        scope,
        &consumer,
        Policy::default(),
    )
}

/// Changes since `after_seq`, waiting up to `wait_ms` (at most 30 s) for one.
#[tauri::command]
pub(crate) async fn watch_poll(
    hub: State<'_, Hub>,
    window: tauri::Window,
    id: String,
    consumer: String,
    after_seq: u64,
    wait_ms: u64,
) -> Result<Poll, String> {
    hub.poll(
        window.label(),
        &id,
        &consumer,
        after_seq,
        Duration::from_millis(wait_ms),
    )
    .await
}

/// Lists again every stream of a connection (after an operation that changed the cluster).
#[tauri::command]
pub(crate) fn watch_refresh(
    hub: State<'_, Hub>,
    window: tauri::Window,
    connection_id: String,
) -> usize {
    hub.refresh(window.label(), &connection_id)
}

#[tauri::command]
pub(crate) fn watch_stop(hub: State<'_, Hub>, window: tauri::Window, id: String, consumer: String) {
    hub.unsubscribe(window.label(), &id, &consumer);
}

#[cfg(test)]
#[path = "tests/watch.rs"]
mod tests;
