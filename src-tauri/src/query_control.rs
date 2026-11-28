//! A monotonic watermark per window and lane also handles cancellation before IPC starts.
use serde::Deserialize;
use std::{collections::HashMap, future::Future, sync::Mutex};
use tokio::sync::watch;

const CANCELLED: &str = "Consulta cancelada.";

#[derive(Clone, Copy, Debug, Deserialize, Hash, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub(crate) enum Lane {
    Foreground,
    Catalog,
    Detail,
    /// The Health tab: its own watermark, so reading the health of the contexts never cancels
    /// the table, the namespace catalog or an open object, and none of them cancels it.
    Health,
}

#[derive(Clone, Copy, Deserialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct Ticket {
    lane: Lane,
    generation: u64,
}

#[derive(Default)]
pub(crate) struct Queries(Mutex<HashMap<(String, Lane), watch::Sender<u64>>>);

impl Queries {
    fn subscribe(&self, owner: &str, ticket: Ticket) -> Result<watch::Receiver<u64>, String> {
        if ticket.generation == 0 || ticket.generation > 9_007_199_254_740_991 {
            return Err("Identificador de consulta inválido.".into());
        }
        let mut lanes = self
            .0
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        let sender = lanes
            .entry((owner.into(), ticket.lane))
            .or_insert_with(|| watch::channel(ticket.generation).0);
        let current = *sender.borrow();
        if ticket.generation < current {
            return Err(CANCELLED.into());
        }
        if ticket.generation > current {
            sender.send_replace(ticket.generation);
        }
        Ok(sender.subscribe())
    }

    pub(crate) fn cancel(&self, owner: &str, ticket: Ticket) -> Result<(), String> {
        self.subscribe(owner, ticket).map(|_| ())
    }

    pub(crate) fn close(&self, owner: &str) {
        self.0
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
            .retain(|(window, _), _| window != owner);
    }

    pub(crate) async fn run<T>(
        &self,
        owner: &str,
        ticket: Ticket,
        work: impl Future<Output = Result<T, String>>,
    ) -> Result<T, String> {
        let mut receiver = self.subscribe(owner, ticket)?;
        let mut cancelled = std::pin::pin!(receiver.changed());
        let mut work = std::pin::pin!(work);
        std::future::poll_fn(|cx| {
            if cancelled.as_mut().poll(cx).is_ready() {
                return std::task::Poll::Ready(Err(CANCELLED.into()));
            }
            work.as_mut().poll(cx)
        })
        .await
    }
}

#[cfg(test)]
#[path = "tests/query_control.rs"]
mod tests;
