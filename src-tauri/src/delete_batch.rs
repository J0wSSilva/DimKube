//! Deleting several objects of one context. There is no transaction: the objects are deleted one
//! after the other, each with the same checks and the same UID precondition as a single delete, and
//! every item has its own result. A failure of one item does not undo the ones before it (nothing is
//! "rolled back": what was deleted stays deleted) and does not stop the next ones; the user can stop
//! the batch, which ends it before the next item (the one in flight finishes). A batch lives in the
//! backend, owned by the window that started it, so it goes on if the screen is busy and ends with
//! the window.
use super::*;
use resource_apply::{ApplyOutcome, Writes, guarded};
use resource_delete::delete_target;
use resources::ResourceRef;
use std::collections::{HashMap, HashSet};
use std::sync::atomic::{AtomicBool, AtomicU64};

pub(crate) const MAX_ITEMS: usize = 50;
const MAX_ACTIVE: usize = 8;
const UNKNOWN_BATCH: &str = "Lote desconhecido ou encerrado.";
const MISMATCH: &str = "A confirmação não confere com os recursos do lote.";
const SKIPPED: &str = "Não enviado: o lote foi interrompido antes deste item. Nada foi excluído.";

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct ItemResult {
    index: usize,
    resource: String,
    namespace: Option<String>,
    name: String,
    /// The same states as a single delete, plus `skipped` for an item that was never sent.
    outcome: ApplyOutcome,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct BatchStarted {
    pub(crate) id: String,
    pub(crate) total: usize,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct BatchPoll {
    pub(crate) results: Vec<ItemResult>,
    pub(crate) total: usize,
    pub(crate) done: bool,
    pub(crate) cancelled: bool,
}

struct Batch {
    owner: String,
    items: Vec<ResourceRef>,
    results: Mutex<Vec<ItemResult>>,
    cancel: AtomicBool,
    done: AtomicBool,
}

#[derive(Default)]
pub(crate) struct DeleteHub {
    batches: Mutex<HashMap<String, Arc<Batch>>>,
    next: AtomicU64,
}

fn result(index: usize, item: &ResourceRef, outcome: ApplyOutcome) -> ItemResult {
    ItemResult {
        index,
        resource: item.resource.clone(),
        namespace: item.namespace.clone(),
        name: item.name.clone(),
        outcome,
    }
}

async fn run(batch: Arc<Batch>, cache: ClientCache, writes: Writes) {
    for (index, item) in batch.items.iter().enumerate() {
        let outcome = if batch.cancel.load(Ordering::SeqCst) {
            ApplyOutcome::new("skipped", SKIPPED)
        } else {
            let kind = resource_detail::validate(item).ok().flatten();
            match guarded(
                &cache,
                &writes,
                item,
                false,
                |client, sent: Arc<AtomicBool>| async move {
                    delete_target(client, item, kind, &sent).await
                },
            )
            .await
            {
                Ok(outcome) => outcome,
                Err(message) => {
                    ApplyOutcome::new("failed", format!("{message} Nada foi excluído."))
                }
            }
        };
        batch
            .results
            .lock()
            .unwrap_or_else(PoisonError::into_inner)
            .push(result(index, item, outcome));
    }
    batch.done.store(true, Ordering::SeqCst);
}

impl DeleteHub {
    fn batch(&self, owner: &str, id: &str) -> Result<Arc<Batch>, String> {
        self.batches
            .lock()
            .unwrap_or_else(PoisonError::into_inner)
            .get(id)
            .filter(|batch| batch.owner == owner)
            .cloned()
            .ok_or_else(|| UNKNOWN_BATCH.to_string())
    }

    /// Checks the whole batch before anything is sent, then deletes in the background.
    pub(crate) fn start(
        &self,
        cache: &ClientCache,
        writes: &Writes,
        owner: &str,
        items: Vec<ResourceRef>,
        confirmation: &[String],
    ) -> Result<BatchStarted, String> {
        if items.is_empty() || items.len() > MAX_ITEMS {
            return Err(format!("Um lote tem de 1 a {MAX_ITEMS} recursos."));
        }
        if confirmation.len() != items.len()
            || items
                .iter()
                .zip(confirmation)
                .any(|(item, typed)| item.name != *typed)
        {
            return Err(MISMATCH.into());
        }
        let connection = &items[0].connection_id;
        if items.iter().any(|item| &item.connection_id != connection) {
            return Err("Um lote só pode ter recursos de um único contexto.".into());
        }
        cache.connections.ensure_writable(connection)?;
        let mut seen = HashSet::new();
        for item in &items {
            let kind = resource_detail::validate(item)?;
            if helm::is_release_reference(item) {
                return Err(helm::BLOCKED.into());
            }
            if matches!(
                kind,
                Some(Kind::Namespaces | Kind::Customresourcedefinitions)
            ) {
                return Err(
                    "Namespaces e CRDs levam tudo o que depende deles e só podem ser excluídos um por vez."
                        .into(),
                );
            }
            if !seen.insert(item.uid.clone()) {
                return Err("O lote repete o mesmo recurso.".into());
            }
        }
        cache
            .connections
            .snapshot(connection)
            .map_err(|error| error.to_string())?;
        let mut batches = self.batches.lock().unwrap_or_else(PoisonError::into_inner);
        let active = batches
            .values()
            .filter(|batch| batch.owner == owner && !batch.done.load(Ordering::SeqCst))
            .count();
        if active >= MAX_ACTIVE {
            return Err("Há lotes demais em andamento nesta janela.".into());
        }
        let total = items.len();
        let id = format!(
            "batch-{}-{}",
            self.next.fetch_add(1, Ordering::SeqCst),
            SystemTime::now()
                .duration_since(UNIX_EPOCH)
                .map_or(0, |elapsed| elapsed.as_nanos())
        );
        let batch = Arc::new(Batch {
            owner: owner.to_string(),
            items,
            results: Mutex::new(Vec::new()),
            cancel: AtomicBool::new(false),
            done: AtomicBool::new(false),
        });
        batches.insert(id.clone(), batch.clone());
        drop(batches);
        tauri::async_runtime::spawn(run(batch, cache.clone(), writes.clone()));
        Ok(BatchStarted { id, total })
    }

    /// The results from index `after` on.
    pub(crate) fn poll(&self, owner: &str, id: &str, after: usize) -> Result<BatchPoll, String> {
        let batch = self.batch(owner, id)?;
        let results = batch.results.lock().unwrap_or_else(PoisonError::into_inner);
        let done = batch.done.load(Ordering::SeqCst);
        Ok(BatchPoll {
            results: results
                .iter()
                .skip(after)
                .map(|item| ItemResult {
                    index: item.index,
                    resource: item.resource.clone(),
                    namespace: item.namespace.clone(),
                    name: item.name.clone(),
                    outcome: item.outcome.clone(),
                })
                .collect(),
            total: batch.items.len(),
            done,
            cancelled: batch.cancel.load(Ordering::SeqCst),
        })
    }

    /// Ends the batch before its next item.
    pub(crate) fn cancel(&self, owner: &str, id: &str) {
        if let Ok(batch) = self.batch(owner, id) {
            batch.cancel.store(true, Ordering::SeqCst);
        }
    }

    pub(crate) fn release(&self, owner: &str, id: &str) {
        if self.batch(owner, id).is_ok() {
            self.batches
                .lock()
                .unwrap_or_else(PoisonError::into_inner)
                .remove(id);
        }
    }

    /// A window that is gone stops its batches before their next item.
    pub(crate) fn close_window(&self, owner: &str) {
        let mut batches = self.batches.lock().unwrap_or_else(PoisonError::into_inner);
        batches.retain(|_, batch| {
            if batch.owner == owner {
                batch.cancel.store(true, Ordering::SeqCst);
                false
            } else {
                true
            }
        });
    }
}

#[tauri::command]
pub(crate) fn delete_batch_start(
    cache: State<'_, ClientCache>,
    writes: State<'_, Writes>,
    hub: State<'_, DeleteHub>,
    window: tauri::Window,
    items: Vec<ResourceRef>,
    confirmation: Vec<String>,
) -> Result<BatchStarted, String> {
    hub.start(
        cache.inner(),
        writes.inner(),
        window.label(),
        items,
        &confirmation,
    )
}

#[tauri::command]
pub(crate) fn delete_batch_poll(
    hub: State<'_, DeleteHub>,
    window: tauri::Window,
    id: String,
    after: usize,
) -> Result<BatchPoll, String> {
    hub.poll(window.label(), &id, after)
}

#[tauri::command]
pub(crate) fn delete_batch_cancel(hub: State<'_, DeleteHub>, window: tauri::Window, id: String) {
    hub.cancel(window.label(), &id);
}

#[tauri::command]
pub(crate) fn delete_batch_release(hub: State<'_, DeleteHub>, window: tauri::Window, id: String) {
    hub.release(window.label(), &id);
}
