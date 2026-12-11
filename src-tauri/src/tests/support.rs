use super::*;

pub(crate) async fn list_resources_with(
    cache: ClientCache,
    kind: String,
    contexts: Vec<String>,
    namespace: Option<String>,
) -> Result<Vec<ContextResult>, String> {
    resource_query::list(
        cache,
        resources::ListResourcesRequest {
            kind: Kind::parse(&kind)?,
            contexts,
            namespace,
            query: None,
            cursors: HashMap::new(),
        },
    )
    .await
}
