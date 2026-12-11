//! In-memory kubeconfig snapshots. Discovery never builds a client or runs plugins.
use kube::config::Kubeconfig;
use serde::Serialize;
use std::collections::{HashMap, HashSet};
use std::path::PathBuf;
use std::sync::{Arc, Mutex, PoisonError};

#[derive(Clone, Default)]
pub struct Connections {
    registry: Arc<Mutex<Registry>>,
    protection: crate::protection::Protection,
}

#[derive(Default)]
struct Registry {
    sources: Vec<Source>,
    next_id: u64,
}

struct Source {
    origin: Option<PathBuf>,
    label: String,
    config: Kubeconfig,
    ids: HashMap<String, String>,
    trusted: bool,
    revision: u64,
    error: Option<String>,
}

pub struct ConnectionSnapshot {
    pub config: Kubeconfig,
    pub context: String,
    pub cache_key: String,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum SourceProblem {
    Unknown,
    Unavailable,
    Untrusted,
}

#[derive(Debug, Default)]
pub struct Overview {
    pub contexts: usize,
    pub trusted: usize,
    pub unavailable: usize,
    pub commands: Vec<String>,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ConnectionInfo {
    pub id: String,
    pub name: String,
    pub source: String,
    pub trusted: bool,
    pub current: bool,
    pub error: Option<String>,
    pub authentication: crate::authentication::AuthenticationInfo,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ReloadResult {
    pub connections: Vec<ConnectionInfo>,
    pub errors: Vec<String>,
}

/// Preserve kube-rs relative-path resolution; never modify the selected file.
pub fn read_selected(path: &std::path::Path) -> Result<(PathBuf, Kubeconfig), String> {
    let path = path
        .canonicalize()
        .map_err(|_| "Não foi possível abrir o arquivo selecionado.".to_string())?;
    let metadata = std::fs::metadata(&path)
        .map_err(|_| "Não foi possível ler o arquivo selecionado.".to_string())?;
    if !metadata.is_file() {
        return Err("Selecione um arquivo local.".into());
    }
    if metadata.len() > 10 * 1024 * 1024 {
        return Err("O kubeconfig excede o limite de 10 MiB.".into());
    }
    let config = Kubeconfig::read_from(&path).map_err(|error| crate::describe_error(&error))?;
    Ok((path, config))
}

impl Connections {
    /// The protection marks of the contexts and the unlocks in force.
    pub fn protection(&self) -> &crate::protection::Protection {
        &self.protection
    }

    /// `(kubeconfig source, context name)` of a connection, whatever its trust.
    pub(crate) fn identity(&self, id: &str) -> Option<crate::protection::Identity> {
        let registry = self.registry.lock().unwrap_or_else(PoisonError::into_inner);
        registry.sources.iter().find_map(|source| {
            source
                .ids
                .iter()
                .find(|(_, candidate)| candidate.as_str() == id)
                .map(|(name, _)| (source.label.clone(), name.clone()))
        })
    }

    /// Every connection id with its identity.
    pub(crate) fn identities(&self) -> Vec<(String, crate::protection::Identity)> {
        let registry = self.registry.lock().unwrap_or_else(PoisonError::into_inner);
        registry
            .sources
            .iter()
            .flat_map(|source| {
                source
                    .ids
                    .iter()
                    .map(|(name, id)| (id.clone(), (source.label.clone(), name.clone())))
            })
            .collect()
    }

    pub fn is_empty(&self) -> bool {
        self.registry
            .lock()
            .unwrap_or_else(PoisonError::into_inner)
            .sources
            .is_empty()
    }

    pub fn register(
        &self,
        origin: Option<PathBuf>,
        config: Kubeconfig,
    ) -> Result<Vec<ConnectionInfo>, String> {
        self.registry
            .lock()
            .unwrap_or_else(PoisonError::into_inner)
            .register(origin, config)
    }

    /// Serialize replacement with trust/import. Invalidate even unreadable sources:
    /// retaining an old trusted snapshot after a failed reload is unsafe.
    pub fn reload(&self) -> ReloadResult {
        self.reload_with(|origin| match origin {
            Some(path) => read_selected(path).map(|(_, config)| config),
            None => crate::load_kubeconfig().map(|resolved| resolved.config),
        })
    }

    fn reload_with(
        &self,
        read: impl Fn(Option<&std::path::Path>) -> Result<Kubeconfig, String>,
    ) -> ReloadResult {
        let mut registry = self.registry.lock().unwrap_or_else(PoisonError::into_inner);
        let mut origins: Vec<_> = registry
            .sources
            .iter()
            .map(|source| source.origin.clone())
            .collect();
        if origins.is_empty() {
            origins.push(None);
        }
        for source in &mut registry.sources {
            source.trusted = false;
            source.error =
                Some("Fonte indisponível. Recarregue o kubeconfig antes de confiar.".into());
        }
        let mut errors = Vec::new();
        for origin in origins {
            let outcome = read(origin.as_deref())
                .and_then(|config| registry.register(origin.clone(), config));
            if let Err(error) = outcome {
                errors.push(error.clone());
                if let Some(source) = registry
                    .sources
                    .iter_mut()
                    .find(|source| source.origin == origin)
                {
                    source.error = Some(error);
                }
            }
        }
        ReloadResult {
            connections: registry.list(),
            errors,
        }
    }

    pub fn list(&self) -> Vec<ConnectionInfo> {
        self.registry
            .lock()
            .unwrap_or_else(PoisonError::into_inner)
            .list()
    }

    /// Trust applies to the entire displayed file snapshot, not only one context.
    pub fn trust(&self, ids: &[String]) -> Result<Vec<ConnectionInfo>, String> {
        let mut registry = self.registry.lock().unwrap_or_else(PoisonError::into_inner);
        if ids.is_empty()
            || ids.iter().any(|id| {
                !registry.sources.iter().any(|source| {
                    source.error.is_none() && source.ids.values().any(|candidate| candidate == id)
                })
            })
        {
            return Err("Selecione uma conexão válida e recarregada.".into());
        }
        for source in &mut registry.sources {
            if source.ids.values().any(|id| ids.contains(id)) {
                source.trusted = true;
            }
        }
        Ok(registry.list())
    }

    /// Why `snapshot` refuses a connection, as a fixed kind for the diagnostics.
    pub fn problem(&self, id: &str) -> Option<SourceProblem> {
        let registry = self.registry.lock().unwrap_or_else(PoisonError::into_inner);
        let Some(source) = registry
            .sources
            .iter()
            .find(|source| source.ids.values().any(|candidate| candidate == id))
        else {
            return Some(SourceProblem::Unknown);
        };
        if source.error.is_some() {
            Some(SourceProblem::Unavailable)
        } else if !source.trusted {
            Some(SourceProblem::Untrusted)
        } else {
            None
        }
    }

    /// Counts and plugin commands of everything loaded, without resolving or running anything.
    /// The commands stay inside the backend: only the diagnostics look for them.
    pub fn overview(&self) -> Overview {
        let registry = self.registry.lock().unwrap_or_else(PoisonError::into_inner);
        let mut overview = Overview::default();
        for source in &registry.sources {
            let contexts = source.config.contexts.len();
            overview.contexts += contexts;
            if source.error.is_some() {
                overview.unavailable += contexts;
            } else if source.trusted {
                overview.trusted += contexts;
            }
            for context in &source.config.contexts {
                if let Some(command) = crate::authentication::user_of(&source.config, &context.name)
                    .and_then(|user| user.exec.as_ref())
                    .and_then(|exec| exec.command.clone())
                {
                    overview.commands.push(command);
                }
            }
        }
        overview
    }

    pub fn snapshot(&self, id: &str) -> Result<ConnectionSnapshot, String> {
        let registry = self.registry.lock().unwrap_or_else(PoisonError::into_inner);
        for source in &registry.sources {
            if let Some((name, _)) = source
                .ids
                .iter()
                .find(|(_, candidate)| candidate.as_str() == id)
            {
                if let Some(error) = &source.error {
                    return Err(error.clone());
                }
                if !source.trusted {
                    return Err("Confie na origem do kubeconfig antes de conectar; ela pode executar plugins locais.".into());
                }
                return Ok(ConnectionSnapshot {
                    config: source.config.clone(),
                    context: name.clone(),
                    cache_key: format!("{id}/{}", source.revision),
                });
            }
        }
        Err("Conexão não encontrada. Recarregue as conexões.".into())
    }

    /// Explicit renewal keeps trust in the same snapshot and invalidates every
    /// context of its source, just like trust is scoped to the whole source.
    pub fn renew(&self, ids: &[String]) -> Result<Vec<ConnectionInfo>, String> {
        let mut registry = self.registry.lock().unwrap_or_else(PoisonError::into_inner);
        if ids.is_empty()
            || ids.iter().any(|id| {
                !registry.sources.iter().any(|source| {
                    source.trusted
                        && source.error.is_none()
                        && source.ids.values().any(|candidate| candidate == id)
                })
            })
        {
            return Err(
                "Selecione conexões válidas e confiadas antes de renovar a autenticação.".into(),
            );
        }
        for index in 0..registry.sources.len() {
            if registry.sources[index]
                .ids
                .values()
                .any(|id| ids.contains(id))
            {
                registry.next_id += 1;
                registry.sources[index].revision = registry.next_id;
            }
        }
        Ok(registry.list())
    }

    pub fn ensure_current(&self, id: &str, key: &str) -> Result<(), String> {
        let current = self.snapshot(id)?;
        if current.cache_key != key {
            return Err("A configuração mudou. Consulte novamente após confiar na origem.".into());
        }
        Ok(())
    }
}

impl Registry {
    fn register(
        &mut self,
        origin: Option<PathBuf>,
        config: Kubeconfig,
    ) -> Result<Vec<ConnectionInfo>, String> {
        let mut seen = HashSet::new();
        if config
            .contexts
            .iter()
            .any(|context| !seen.insert(context.name.clone()))
        {
            return Err("O arquivo contém nomes de contexto duplicados.".into());
        }
        let registry = self;
        let existing = registry
            .sources
            .iter()
            .position(|source| source.origin == origin);
        let old_ids = existing
            .map(|index| registry.sources[index].ids.clone())
            .unwrap_or_default();
        let mut ids = HashMap::new();
        for context in &config.contexts {
            let id = old_ids.get(&context.name).cloned().unwrap_or_else(|| {
                registry.next_id += 1;
                format!("connection-{}", registry.next_id)
            });
            ids.insert(context.name.clone(), id);
        }
        let label = origin
            .as_ref()
            .map(|path| path.display().to_string())
            .unwrap_or_else(|| "Kubeconfig padrão (KUBECONFIG ou ~/.kube/config)".into());
        registry.next_id += 1;
        let revision = registry.next_id;
        let source = Source {
            origin,
            label,
            config,
            ids,
            trusted: false,
            revision,
            error: None,
        };
        if let Some(index) = existing {
            registry.sources[index] = source;
        } else {
            registry.sources.push(source);
        }
        Ok(registry.list())
    }

    fn list(&self) -> Vec<ConnectionInfo> {
        self.sources
            .iter()
            .flat_map(|source| {
                source.config.contexts.iter().map(|context| ConnectionInfo {
                    id: source.ids[&context.name].clone(),
                    name: context.name.clone(),
                    source: source.label.clone(),
                    trusted: source.trusted,
                    current: source.config.current_context.as_deref()
                        == Some(context.name.as_str()),
                    error: source.error.clone(),
                    authentication: crate::authentication::inspect(&source.config, &context.name),
                })
            })
            .collect()
    }
}

#[cfg(test)]
#[path = "tests/connections.rs"]
mod tests;
