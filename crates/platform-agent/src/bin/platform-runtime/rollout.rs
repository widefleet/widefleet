use object_store::{ObjectStore, ObjectStoreExt, PutMode, UpdateVersion, path::Path};
use std::time::{Duration, SystemTime};

// Keep serving replicas from restarting together. A lost node cannot
// permanently block its peers. Only the holder's version can release the slot.
pub struct Slot {
    path: Path,
    version: UpdateVersion,
}

pub async fn acquire(store: &dyn ObjectStore, prefix: &str) -> object_store::Result<Option<Slot>> {
    let path = Path::from(format!("{prefix}/workerd/rollout"));
    let mode = match store.get(&path).await {
        Err(object_store::Error::NotFound { .. }) => PutMode::Create,
        Err(error) => return Err(error),
        Ok(object) => {
            let since = SystemTime::from(object.meta.last_modified);
            let version = UpdateVersion {
                e_tag: object.meta.e_tag.clone(),
                version: object.meta.version.clone(),
            };
            if since.elapsed().unwrap_or_default() < Duration::from_secs(120)
                && !object.bytes().await?.is_empty()
            {
                return Ok(None);
            }
            PutMode::Update(version)
        }
    };
    let id = uuid::Uuid::new_v4().to_string();
    match store.put_opts(&path, id.into(), mode.into()).await {
        Ok(result) => Ok(Some(Slot {
            path,
            version: result.into(),
        })),
        Err(
            object_store::Error::AlreadyExists { .. } | object_store::Error::Precondition { .. },
        ) => Ok(None),
        Err(error) => Err(error),
    }
}
impl Slot {
    pub async fn release(self, store: &dyn ObjectStore) {
        if let Err(error) = store
            .put_opts(
                &self.path,
                Vec::new().into(),
                PutMode::Update(self.version).into(),
            )
            .await
        {
            eprintln!("Releasing runtime update slot: {error}");
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[tokio::test]
    async fn concurrent_replicas_take_turns() -> object_store::Result<()> {
        let store = object_store::memory::InMemory::new();
        for _ in 0..2 {
            let (left, right) = tokio::join!(acquire(&store, "org"), acquire(&store, "org"));
            let holders = [left?, right?];
            assert_eq!(holders.iter().flatten().count(), 1);
            for slot in holders.into_iter().flatten() {
                slot.release(&store).await;
            }
        }
        Ok(())
    }
}
