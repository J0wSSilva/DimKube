//! Progressive server queries. Kubernetes tokens stay in a bounded session store.
use super::*;
use resources::{ListResourcesRequest, ServerQuery};
use std::collections::VecDeque;

pub(super) const INVALID_CURSOR: &str = "Continuação inválida ou expirada. Atualize a consulta.";
pub(super) const MAX_CURSORS: usize = 256;

#[derive(Clone, PartialEq, Eq)]
pub(super) struct Scope {
    revision: String,
    kind: Kind,
    namespace: Option<String>,
    query: ServerQuery,
}

#[derive(Clone)]
pub(super) struct Cursor<S = Scope> {
    pub(super) scope: S,
    pub(super) token: String,
    pub(super) pages: usize,
}

/// Bounded handles for server continuation tokens, bound to the scope that created them.
/// Static kinds and custom resources use separate stores of the same shape.
pub(super) struct Cursors<S = Scope> {
    next: u64,
    entries: VecDeque<(String, Cursor<S>)>,
}

pub(super) type Continuations = Cursors<Scope>;

impl<S> Default for Cursors<S> {
    fn default() -> Self {
        Self {
            next: 0,
            entries: VecDeque::new(),
        }
    }
}

impl<S: PartialEq + Clone> Cursors<S> {
    pub(super) fn insert(&mut self, cursor: Cursor<S>) -> String {
        self.next += 1;
        let handle = format!("page-{}", self.next);
        self.entries.push_back((handle.clone(), cursor));
        while self.entries.len() > MAX_CURSORS {
            self.entries.pop_front();
        }
        handle
    }

    pub(super) fn get(&self, handle: &str, scope: &S) -> Result<Cursor<S>, Failure> {
        self.entries
            .iter()
            .find(|(id, cursor)| id == handle && &cursor.scope == scope)
            .map(|(_, cursor)| cursor.clone())
            .ok_or_else(|| Failure::message(INVALID_CURSOR))
    }
}

pub(super) fn validate(query: &ServerQuery) -> Result<(), String> {
    let name = &query.exact_name;
    if !name.is_empty()
        && (name.len() > 253
            || name.split('.').any(|part| {
                part.is_empty()
                    || !part
                        .bytes()
                        .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'-')
                    || !part.as_bytes()[0].is_ascii_alphanumeric()
                    || !part.as_bytes()[part.len() - 1].is_ascii_alphanumeric()
            }))
    {
        return Err("Nome exato inválido.".into());
    }
    // Kubernetes validates selector grammar. Bound input and never reflect it in errors.
    if query.label_selector.len() > 4096 || query.label_selector.chars().any(char::is_control) {
        return Err("Seletor de labels inválido.".into());
    }
    Ok(())
}

async fn page(
    cache: &ClientCache,
    context: &str,
    request: &ListResourcesRequest,
) -> Result<ListOutcome, Failure> {
    let snapshot = cache
        .connections
        .snapshot(context)
        .map_err(Failure::message)?;
    let scope = Scope {
        revision: snapshot.cache_key,
        kind: request.kind,
        namespace: request.namespace.clone(),
        query: request.query.clone().unwrap_or_default(),
    };
    let cursor = request
        .cursors
        .get(context)
        .map(|handle| {
            cache
                .continuations
                .lock()
                .unwrap_or_else(PoisonError::into_inner)
                .get(handle, &scope)
        })
        .transpose()?;
    let pages = cursor.as_ref().map_or(1, |cursor| cursor.pages + 1);
    let (rows, token, truncated) = with_connection(cache, context, |client| {
        let scope = &scope;
        let cursor = &cursor;
        async move {
            let (resource, _) = call(KUBE_TIMEOUT, kube::discovery::pinned_kind(&client, &scope.kind.gvk()))
                .await.map_err(|error| error.into_failure_for(scope.kind, context))?;
            let api: Api<DynamicObject> = match scope.namespace.as_deref().filter(|_| !scope.kind.cluster_scoped()) {
                Some(namespace) => Api::namespaced_with(client, namespace, &resource),
                None => Api::all_with(client, &resource),
            };
            let failure = |error: CallError| match error {
                CallError::Kube(kube::Error::Api(ref status)) if status.code == 410 =>
                    Failure::message("A paginação expirou no servidor (HTTP 410). Atualize a consulta para reiniciar."),
                CallError::Kube(kube::Error::Api(ref status)) if status.code == 400 || status.code == 422 =>
                    Failure::message("O servidor rejeitou os filtros da consulta (HTTP 400/422). Confira o nome e o seletor de labels."),
                error => error.into_failure_for(scope.kind, context),
            };
            // Releases need every page to tell the latest revision of each one, so they are read
            // whole (as metadata, never the payload) and returned without a continuation.
            if scope.kind == Kind::Helmreleases {
                let (json, truncated) = helm::list_records(&api, &scope.query).await.map_err(failure)?;
                let rows = rows_from_list(scope.kind, context, &json, now_epoch()).map_err(Failure::message)?;
                return Ok((rows, None, truncated));
            }
            let mut params = ListParams::default().limit(PAGE_SIZE);
            if !scope.query.exact_name.is_empty() {
                params = params.fields(&format!("metadata.name={}", scope.query.exact_name));
            }
            if !scope.query.label_selector.is_empty() {
                params = params.labels(&scope.query.label_selector);
            }
            if let Some(cursor) = cursor { params = params.continue_token(&cursor.token); }
            // Secrets must never request full objects while browsing. The kube
            // metadata API sends an exclusive PartialObjectMetadataList Accept
            // header, with no application/json fallback or retry to full listing.
            let listed = async {
                if scope.kind == Kind::Secrets {
                    api.list_metadata(&params).await.and_then(|list| {
                        serde_json::to_value(list).map_err(kube::Error::SerdeError)
                    })
                } else {
                    api.list(&params).await.and_then(|list| {
                        serde_json::to_value(list).map_err(kube::Error::SerdeError)
                    })
                }
            };
            let json = call(KUBE_TIMEOUT, listed).await.map_err(failure)?;
            let rows = rows_from_list(scope.kind, context, &json, now_epoch()).map_err(Failure::message)?;
            Ok((rows, json.pointer("/metadata/continue").and_then(Value::as_str).map(str::to_string), false))
        }
    }).await?;
    cache
        .connections
        .ensure_current(context, &scope.revision)
        .map_err(Failure::message)?;
    let decision = next_page(token, pages, MAX_PAGES);
    let partial = truncated || decision != NextPage::Done;
    let continuation = match decision {
        NextPage::Fetch(token) => Some(
            cache
                .continuations
                .lock()
                .unwrap_or_else(PoisonError::into_inner)
                .insert(Cursor {
                    scope,
                    token,
                    pages,
                }),
        ),
        _ => None,
    };
    Ok(ListOutcome {
        rows,
        partial,
        continuation,
    })
}

pub(super) async fn list(
    cache: ClientCache,
    mut request: ListResourcesRequest,
) -> Result<Vec<ContextResult>, String> {
    if request.kind.cluster_scoped() {
        request.namespace = None;
    }
    if let Some(namespace) = &request.namespace {
        validate_namespace(namespace)?;
    }
    validate(&request.query.clone().unwrap_or_default())?;
    if request
        .cursors
        .keys()
        .any(|id| !request.contexts.contains(id))
    {
        return Err(INVALID_CURSOR.into());
    }
    let mut seen = std::collections::HashSet::new();
    request.contexts.retain(|id| seen.insert(id.clone()));
    let request = Arc::new(request);
    Ok(
        search_contexts(request.contexts.clone(), CONTEXT_DEADLINE, |context| {
            let cache = cache.clone();
            let request = request.clone();
            async move { page(&cache, &context, &request).await }
        })
        .await,
    )
}

#[cfg(test)]
#[path = "tests/resource_query.rs"]
mod tests;
