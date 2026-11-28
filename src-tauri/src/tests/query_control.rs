use super::*;
use std::sync::{
    Arc,
    atomic::{AtomicBool, Ordering},
};
use std::time::Duration;

fn ticket(lane: Lane, generation: u64) -> Ticket {
    Ticket { lane, generation }
}

#[test]
fn rejects_invalid_and_cancelled_generations_before_polling_work() {
    tauri::async_runtime::block_on(async {
        let queries = Queries::default();
        let t = ticket(Lane::Foreground, 2);
        queries.cancel("main", t).unwrap();
        for generation in [0, 1, 9_007_199_254_740_992] {
            let outcome: Result<(), _> = queries
                .run("main", ticket(Lane::Foreground, generation), async {
                    panic!("stale work was polled");
                })
                .await;
            assert!(outcome.is_err());
        }
        assert_eq!(queries.run("main", t, async { Ok(42) }).await, Ok(42));
        assert_eq!(
            queries
                .run::<()>("main", t, async { Err("sanitized".into()) })
                .await,
            Err("sanitized".into())
        );
    });
}

struct Dropped(Arc<AtomicBool>);
impl Drop for Dropped {
    fn drop(&mut self) {
        self.0.store(true, Ordering::SeqCst);
    }
}

#[test]
fn cancelling_drops_active_work_and_isolates_windows_and_lanes() {
    tauri::async_runtime::block_on(async {
        let queries = Arc::new(Queries::default());
        let dropped = Arc::new(AtomicBool::new(false));
        let (started, ready) = tokio::sync::oneshot::channel();
        let worker = {
            let queries = queries.clone();
            let guard = Dropped(dropped.clone());
            tauri::async_runtime::spawn(async move {
                queries
                    .run("main", ticket(Lane::Foreground, 1), async move {
                        let _guard = guard;
                        started.send(()).unwrap();
                        std::future::pending::<Result<(), String>>().await
                    })
                    .await
            })
        };
        ready.await.unwrap();
        queries
            .cancel("other", ticket(Lane::Foreground, 9))
            .unwrap();
        queries.cancel("main", ticket(Lane::Catalog, 9)).unwrap();
        assert!(!dropped.load(Ordering::SeqCst));
        queries.cancel("main", ticket(Lane::Foreground, 2)).unwrap();
        assert_eq!(
            tokio::time::timeout(Duration::from_secs(1), worker)
                .await
                .unwrap()
                .unwrap(),
            Err(CANCELLED.into())
        );
        assert!(dropped.load(Ordering::SeqCst));
        // An older cancel must not supersede a newer generation.
        assert!(queries.cancel("main", ticket(Lane::Foreground, 1)).is_err());
        assert_eq!(
            queries
                .run("main", ticket(Lane::Foreground, 2), async { Ok(()) })
                .await,
            Ok(())
        );
        queries.close("main");
        assert_eq!(queries.0.lock().unwrap().len(), 1);
    });
}

#[test]
fn closing_window_wakes_active_query_and_removes_watermarks() {
    tauri::async_runtime::block_on(async {
        let queries = Queries::default();
        let mut receiver = queries.subscribe("main", ticket(Lane::Catalog, 1)).unwrap();
        queries.close("main");
        assert!(receiver.changed().await.is_err());
        assert!(queries.0.lock().unwrap().is_empty());
    });
}

#[test]
fn dropping_multicontext_search_aborts_every_child() {
    tauri::async_runtime::block_on(async {
        let dropped = Arc::new(std::sync::atomic::AtomicUsize::new(0));
        struct Guard(Arc<std::sync::atomic::AtomicUsize>);
        impl Drop for Guard {
            fn drop(&mut self) {
                self.0.fetch_add(1, Ordering::SeqCst);
            }
        }
        let (tx, mut rx) = tokio::sync::mpsc::unbounded_channel();
        let task = tauri::async_runtime::spawn(crate::search_contexts(
            vec!["a".into(), "b".into()],
            Duration::from_secs(30),
            {
                let dropped = dropped.clone();
                move |_| {
                    let guard = Guard(dropped.clone());
                    let tx = tx.clone();
                    async move {
                        let _guard = guard;
                        tx.send(()).unwrap();
                        std::future::pending().await
                    }
                }
            },
        ));
        rx.recv().await.unwrap();
        rx.recv().await.unwrap();
        task.abort();
        let _ = task.await;
        tokio::time::timeout(Duration::from_secs(1), async {
            while dropped.load(Ordering::SeqCst) != 2 {
                tokio::task::yield_now().await;
            }
        })
        .await
        .unwrap();
    });
}

#[test]
fn concurrent_search_preserves_input_order_and_isolates_a_panicking_context() {
    tauri::async_runtime::block_on(async {
        let (release, ready) = tokio::sync::oneshot::channel();
        let ready = Arc::new(Mutex::new(Some(ready)));
        let release = Arc::new(Mutex::new(Some(release)));
        let results = crate::search_contexts(
            vec!["first".into(), "panics".into(), "last".into()],
            Duration::from_secs(1),
            move |context| {
                let ready = ready.clone();
                let release = release.clone();
                async move {
                    if context == "panics" {
                        panic!("synthetic worker failure");
                    }
                    if context == "first" {
                        let receiver = ready.lock().unwrap().take().unwrap();
                        receiver.await.unwrap();
                    } else {
                        release.lock().unwrap().take().unwrap().send(()).unwrap();
                    }
                    Ok(crate::resources::ListOutcome {
                        rows: vec![],
                        partial: false,
                        continuation: None,
                    })
                }
            },
        )
        .await;
        assert_eq!(
            results
                .iter()
                .map(|r| r.context.as_str())
                .collect::<Vec<_>>(),
            ["first", "panics", "last"]
        );
        assert!(results[0].ok && results[2].ok);
        assert!(!results[1].ok);
        assert_eq!(
            results[1].error.as_deref(),
            Some("Falha ao consultar o contexto.")
        );
    });
}

fn empty_outcome() -> Result<crate::resources::ListOutcome, crate::Failure> {
    Ok(crate::resources::ListOutcome {
        rows: vec![],
        partial: false,
        continuation: None,
    })
}

#[test]
fn listings_never_run_more_at_once_than_the_slots_allow_and_all_of_them_finish() {
    tauri::async_runtime::block_on(async {
        let running = Arc::new(std::sync::atomic::AtomicUsize::new(0));
        let peak = Arc::new(std::sync::atomic::AtomicUsize::new(0));
        let contexts: Vec<String> = (0..12).map(|n| format!("ctx-{n}")).collect();
        let results = crate::search_contexts_within(
            Arc::new(tokio::sync::Semaphore::new(3)),
            contexts.clone(),
            Duration::from_secs(10),
            {
                let running = running.clone();
                let peak = peak.clone();
                move |_| {
                    let running = running.clone();
                    let peak = peak.clone();
                    async move {
                        let now = running.fetch_add(1, Ordering::SeqCst) + 1;
                        peak.fetch_max(now, Ordering::SeqCst);
                        tokio::time::sleep(Duration::from_millis(20)).await;
                        running.fetch_sub(1, Ordering::SeqCst);
                        empty_outcome()
                    }
                }
            },
        )
        .await;
        assert_eq!(peak.load(Ordering::SeqCst), 3);
        assert_eq!(running.load(Ordering::SeqCst), 0);
        assert_eq!(
            results
                .iter()
                .map(|r| r.context.clone())
                .collect::<Vec<_>>(),
            contexts
        );
        assert!(results.iter().all(|r| r.ok));
    });
}

#[test]
fn a_full_house_ends_in_the_per_context_timeout_and_frees_the_slot_for_the_next_query() {
    tauri::async_runtime::block_on(async {
        let slots = Arc::new(tokio::sync::Semaphore::new(1));
        let results = crate::search_contexts_within(
            slots.clone(),
            vec!["stuck".into(), "waiting".into()],
            Duration::from_millis(150),
            |context| async move {
                if context == "stuck" {
                    std::future::pending::<()>().await;
                }
                empty_outcome()
            },
        )
        .await;
        // Whoever got the only slot first holds it until its deadline; the other one either
        // ran before it or timed out waiting. Neither hangs, and the slot is free afterwards.
        assert_eq!(results.len(), 2);
        assert!(results.iter().any(|r| !r.ok));
        assert_eq!(slots.available_permits(), 1);
    });
}

// The screen sends one request per context, all under one ticket. Siblings of a ticket never
// cancel each other (one finishing or failing leaves the rest running); a newer ticket ends every one
// still open, and each of them drops its work.
#[test]
fn requests_of_one_ticket_run_side_by_side_and_a_newer_ticket_ends_all_of_them() {
    tauri::async_runtime::block_on(async {
        let queries = Arc::new(Queries::default());
        let dropped: Vec<Arc<AtomicBool>> =
            (0..4).map(|_| Arc::new(AtomicBool::new(false))).collect();
        let mut workers = Vec::new();
        for flag in &dropped {
            let (queries, guard) = (queries.clone(), Dropped(flag.clone()));
            let (started, ready) = tokio::sync::oneshot::channel();
            workers.push((
                ready,
                tauri::async_runtime::spawn(async move {
                    queries
                        .run("main", ticket(Lane::Foreground, 5), async move {
                            let _guard = guard;
                            started.send(()).unwrap();
                            std::future::pending::<Result<(), String>>().await
                        })
                        .await
                }),
            ));
        }
        for (ready, _) in &mut workers {
            ready.await.unwrap();
        }
        // A sibling that finishes, and one that fails, with the same ticket: nobody else is touched.
        assert_eq!(
            queries
                .run("main", ticket(Lane::Foreground, 5), async { Ok(1) })
                .await,
            Ok(1)
        );
        assert_eq!(
            queries
                .run::<()>("main", ticket(Lane::Foreground, 5), async {
                    Err("falha do contexto".into())
                })
                .await,
            Err("falha do contexto".into())
        );
        assert!(dropped.iter().all(|flag| !flag.load(Ordering::SeqCst)));
        queries.cancel("main", ticket(Lane::Foreground, 6)).unwrap();
        for (_, worker) in workers {
            assert_eq!(
                tokio::time::timeout(Duration::from_secs(1), worker)
                    .await
                    .unwrap()
                    .unwrap(),
                Err(CANCELLED.into())
            );
        }
        assert!(dropped.iter().all(|flag| flag.load(Ordering::SeqCst)));
        // A sibling of the old ticket that was still on its way is refused before it starts.
        let late: Result<(), _> = queries
            .run("main", ticket(Lane::Foreground, 5), async {
                panic!("a request of a cancelled ticket was polled");
            })
            .await;
        assert_eq!(late, Err(CANCELLED.into()));
    });
}

#[test]
fn the_health_lane_has_its_own_watermark_and_never_cancels_the_others() {
    tauri::async_runtime::block_on(async {
        let queries = Queries::default();
        // A newer ticket of every other lane does not cancel a health ticket, nor the reverse.
        queries.cancel("main", ticket(Lane::Health, 5)).unwrap();
        for lane in [Lane::Foreground, Lane::Catalog, Lane::Detail] {
            queries.cancel("main", ticket(lane, 9)).unwrap();
        }
        assert_eq!(
            queries
                .run("main", ticket(Lane::Health, 5), async { Ok(1) })
                .await,
            Ok(1)
        );
        // Inside the lane, a newer ticket ends the older one: a refresh replaces the reading.
        queries.cancel("main", ticket(Lane::Health, 6)).unwrap();
        assert!(
            queries
                .run::<()>("main", ticket(Lane::Health, 5), async {
                    panic!("a stale health reading was polled")
                })
                .await
                .is_err()
        );
        // The foreground, the catalog and the detail lanes were not moved by it.
        for lane in [Lane::Foreground, Lane::Catalog, Lane::Detail] {
            assert_eq!(
                queries.run("main", ticket(lane, 9), async { Ok(2) }).await,
                Ok(2)
            );
        }
        // Another window has its own health lane.
        assert_eq!(
            queries
                .run("other", ticket(Lane::Health, 1), async { Ok(3) })
                .await,
            Ok(3)
        );
    });
}

#[test]
fn the_health_lane_is_read_from_its_lowercase_name() {
    let ticket: Ticket = serde_json::from_str(r#"{"lane":"health","generation":3}"#).unwrap();
    assert_eq!(ticket.lane, Lane::Health);
    assert!(serde_json::from_str::<Ticket>(r#"{"lane":"Health","generation":3}"#).is_err());
    assert!(serde_json::from_str::<Ticket>(r#"{"lane":"healthy","generation":3}"#).is_err());
}
