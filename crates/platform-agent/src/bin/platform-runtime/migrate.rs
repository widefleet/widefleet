use super::{Installation, Options, read};
use base64::{Engine, engine::general_purpose::STANDARD};
use celld_ltx::{
    TXID,
    client::{epochs::EpochChain, file::FileReplicaClient},
    ltx, restore,
};
use futures_util::TryStreamExt;
use object_store::{
    Attribute, ObjectStore, ObjectStoreExt, PutMode, PutOptions, path::Path as ObjectPath,
};
use platform_agent::{storage::FleetStorage, workerd};
use platform_core::sha256;
use rusqlite::{Connection, OpenFlags};
use serde_json::{Value, json};
use std::{
    collections::{BTreeMap, BTreeSet},
    path::{Path, PathBuf},
    time::{Duration, SystemTime, UNIX_EPOCH},
};
use tokio::{fs, process::Command};

#[path = "sql.rs"]
mod sql;

type Result<T> = std::result::Result<T, Box<dyn std::error::Error>>;

struct Source<'a> {
    store: &'a dyn ObjectStore,
    root: String,
}

impl Source<'_> {
    async fn get(&self, key: &str) -> Result<Vec<u8>> {
        read(self.store, format!("{}/{key}", self.root))
            .await?
            .ok_or_else(|| format!("Missing celld object {key}").into())
    }

    async fn json(&self, key: &str) -> Result<Value> {
        Ok(serde_json::from_slice(&self.get(key).await?)?)
    }

    async fn list(&self, dir: &str) -> Result<Vec<String>> {
        let prefix = ObjectPath::parse(format!("{}/{dir}", self.root))?;
        let mut objects = self.store.list(Some(&prefix));
        let mut keys = vec![];
        while let Some(item) = objects.try_next().await? {
            keys.push(item.location.as_ref()[self.root.len() + 1..].to_owned());
        }
        Ok(keys)
    }

    async fn stopped(&self) -> Result<()> {
        if read(self.store, format!("{}/pending.json", self.root))
            .await?
            .is_some()
        {
            return Err(
                "Finish the pending deployment with the previous agent before migrating".into(),
            );
        }
        for key in self.list("nodes").await? {
            let record = self.json(&key).await?;
            if record["expires_ms"]
                .as_u64()
                .ok_or("Invalid celld node record")?
                > now()?
            {
                return Err(
                    "Stop celld and wait for its node lease to expire before migrating".into(),
                );
            }
        }
        Ok(())
    }

    async fn restore_cells(&self, dir: &Path) -> Result<Vec<Cell>> {
        let mut epochs: BTreeMap<String, BTreeSet<u64>> = BTreeMap::new();
        for key in self.list("cells").await? {
            if !key.ends_with(".ltx") {
                continue;
            }
            let parts = key.split('/').collect::<Vec<_>>();
            let ["cells", scope, "ltx", epoch, level, file] = parts.as_slice() else {
                return Err("Invalid celld LTX path".into());
            };
            let Some((kind, hash)) = scope.split_once(':') else {
                return Err("Invalid celld scope".into());
            };
            if !matches!(kind, "__D1Database" | "__KvNamespace") {
                continue;
            }
            if hash.len() != 64 || !hash.bytes().all(|c| c.is_ascii_hexdigit()) {
                return Err("Invalid celld actor id".into());
            }
            ltx::parse_filename(file)?;
            let n = epoch
                .strip_prefix('e')
                .ok_or("Invalid epoch")?
                .parse::<u64>()?;
            let level = u32::from_str_radix(level, 16)?;
            let dest = dir
                .join(scope)
                .join(n.to_string())
                .join("ltx")
                .join(level.to_string());
            fs::create_dir_all(&dest).await?;
            fs::write(dest.join(file), self.get(&key).await?).await?;
            epochs.entry(scope.to_string()).or_default().insert(n);
        }
        let mut cells = vec![];
        for (scope, epochs) in epochs {
            let folder = dir.join(&scope);
            let clients = epochs
                .into_iter()
                .map(|n| {
                    (
                        n,
                        FileReplicaClient::new(folder.join(n.to_string()).display().to_string()),
                    )
                })
                .collect();
            let chain = EpochChain::build(clients).await?;
            let path = folder.with_extension("sqlite");
            restore(&chain, &path, TXID(0)).await?;
            // FTS5 integrity_check needs a write transaction on this temporary copy.
            let db = Connection::open_with_flags(&path, OpenFlags::SQLITE_OPEN_READ_WRITE)?;
            if scope.starts_with("__D1Database:") {
                sql::check_schema(&db)?;
            }
            let integrity =
                db.query_row("PRAGMA integrity_check", [], |row| row.get::<_, String>(0))?;
            if integrity != "ok" {
                return Err(format!("Corrupt celld database {scope}: {integrity}").into());
            }
            let actor: String = db.query_row(
                "SELECT actor_name FROM _cf_METADATA WHERE scope=?",
                [&scope],
                |row| row.get(0),
            )?;
            let (kind, id) = if scope.starts_with("__D1Database:") {
                ("d1", actor)
            } else {
                (
                    "kv",
                    actor
                        .rsplit_once('/')
                        .ok_or("Invalid KV actor")?
                        .0
                        .to_owned(),
                )
            };
            cells.push(Cell {
                scope,
                path,
                kind,
                id,
            });
        }
        Ok(cells)
    }

    async fn kv(
        &self,
        client: &reqwest::Client,
        db: &Connection,
        scope: &str,
        binding: &str,
    ) -> Result<u64> {
        let mut publish_after = 0;
        let mut query =
            db.prepare("SELECT name,value,blob_id,size,metadata,expires_at FROM __kv")?;
        let mut rows = query.query([])?;
        while let Some(row) = rows.next()? {
            let expiration = row.get::<_, Option<u64>>(5)?;
            // workerd rejects writes with less than 60 seconds remaining. Let
            // these keys expire while other data copies and before publishing.
            if let Some(expires) = expiration
                && expires / 1000 <= now()? / 1000 + 60
            {
                publish_after = publish_after.max(expires);
                continue;
            }
            let mut options = json!({});
            if let Some(expires) = expiration {
                options["expiration"] = json!(expires / 1000);
            }
            if let Some(metadata) = row.get::<_, Option<String>>(4)? {
                options["metadata"] = serde_json::from_str(&metadata)?;
            }
            let value = if let Some(blob) = row.get::<_, Option<String>>(2)? {
                let (key, digest) = if let Some(rest) = blob.strip_prefix("v2:") {
                    let (epoch, digest) = rest.split_once(':').ok_or("Invalid KV blob id")?;
                    let n = epoch
                        .strip_prefix('e')
                        .ok_or("Invalid KV epoch")?
                        .parse::<u64>()?;
                    (format!("kv/blobs-v2/{scope}/e{n}/{digest}"), digest)
                } else {
                    (format!("kv/blobs/{scope}/{blob}"), blob.as_str())
                };
                if digest.len() != 64 || !digest.bytes().all(|b| b.is_ascii_hexdigit()) {
                    return Err("Invalid KV digest".into());
                }
                let bytes = self.get(&key).await?;
                if sha256(&bytes) != digest {
                    return Err("Invalid KV blob checksum".into());
                }
                bytes
            } else {
                row.get(1)?
            };
            if value.len() != row.get::<_, usize>(3)? {
                return Err("Invalid KV value length".into());
            }
            let result = send(
                client.post("http://import/put").body(value),
                json!({"binding":binding,"key":row.get::<_,String>(0)?,"options":options}),
            )
            .await;
            // A large blob can cross the cutoff while being transferred.
            if let Err(error) = result {
                if let Some(expires) = expiration
                    && expires / 1000 <= now()? / 1000 + 60
                {
                    publish_after = publish_after.max(expires);
                } else {
                    return Err(error);
                }
            }
        }
        Ok(publish_after)
    }

    async fn r2(
        &self,
        client: &reqwest::Client,
        path: &str,
        binding: &str,
        key: &str,
    ) -> Result<()> {
        let result = self
            .store
            .get(&ObjectPath::parse(format!("{}/{path}", self.root))?)
            .await?;
        let mut options = json!({});
        if let Some(meta) = result
            .attributes
            .get(&Attribute::Metadata("celld-r2".into()))
            // celld uses underscores for Azure Blob metadata names.
            .or_else(|| {
                result
                    .attributes
                    .get(&Attribute::Metadata("celld_r2".into()))
            })
        {
            let data: Value = serde_json::from_str(meta.as_ref())
                .map_err(|e| format!("Invalid celld R2 metadata in {path}: {e}"))?;
            if let Some(http) = data.get("http") {
                options["httpMetadata"] = http.clone()
            }
            if let Some(custom) = data.get("custom") {
                options["customMetadata"] = custom.clone()
            }
        }
        let key = decode_key(key)?;
        let header = json!({"binding":binding,"key":key,"options":options});
        let request = client
            .post("http://import/put")
            .header(reqwest::header::CONTENT_LENGTH, result.meta.size)
            .body(reqwest::Body::wrap_stream(result.into_stream()));
        send(request, header).await
    }
}

fn now() -> Result<u64> {
    Ok(SystemTime::now()
        .duration_since(UNIX_EPOCH)?
        .as_millis()
        .try_into()?)
}
fn open(path: &Path) -> Result<Connection> {
    Ok(Connection::open_with_flags(
        path,
        OpenFlags::SQLITE_OPEN_READ_ONLY,
    )?)
}
struct Cell {
    scope: String,
    path: PathBuf,
    kind: &'static str,
    id: String,
}

fn decode_key(encoded: &str) -> Result<String> {
    let mut parts = vec![];
    for part in encoded.split('/') {
        parts.push(if part == "%" {
            String::new()
        } else {
            percent_encoding::percent_decode_str(part)
                .decode_utf8()?
                .into_owned()
        });
    }
    Ok(parts.join("/"))
}

async fn send(request: reqwest::RequestBuilder, header: Value) -> Result<()> {
    let response = request
        .header("x-import", STANDARD.encode(serde_json::to_vec(&header)?))
        .send()
        .await?;
    if !response.status().is_success() {
        return Err(format!("Import failed: {}", response.text().await?).into());
    }
    Ok(())
}

// Generate separate bindings for every stored resource, including those
// currently detached from an app. No app, cron or consumer runs during import.
fn binding(config: &mut Value, kind: &str, id: &str) -> Result<String> {
    let (list, key) = match kind {
        "d1" => ("d1_databases", "database_id"),
        "kv" => ("kv_namespaces", "id"),
        "r2" => ("r2_buckets", "bucket_name"),
        _ => return Err("Unknown resource".into()),
    };
    let name = format!("{kind}_{}", sha256(id.as_bytes()));
    let items = config[list]
        .as_array_mut()
        .ok_or("Invalid import configuration")?;
    if !items.iter().any(|item| item[key] == id) {
        items.push(json!({"binding":name,(key):id}))
    }
    Ok(name)
}

pub(super) async fn run(
    options: &Options,
    installation: &Installation,
    storage: &FleetStorage,
    store: &dyn ObjectStore,
    config: Value,
    loader: &str,
) -> platform_core::Result<()> {
    let source = Source {
        store,
        root: format!("organizations/{}", installation.organization_id),
    };
    import(&source, options, installation, storage, config, loader)
        .await
        .map_err(|e| platform_core::Error::invalid(format!("celld migration failed: {e}")))
}

async fn import(
    source: &Source<'_>,
    options: &Options,
    installation: &Installation,
    storage: &FleetStorage,
    config: Value,
    loader: &str,
) -> Result<()> {
    source.stopped().await?;
    let pointer = source.json("deploy/current.json").await?;
    let version = pointer["version"].as_str().ok_or("Missing celld version")?;
    let prefix = format!("deploy/widefleet/{version}");
    if !version.bytes().all(|c| c.is_ascii_hexdigit())
        || pointer["prefix"] != prefix
        || pointer["script_name"] != "widefleet"
    {
        return Err("Unexpected celld deployment".into());
    }
    let manifest = source.json(&format!("{prefix}/manifest.json")).await?;
    if manifest["version"] != version || manifest["script_name"] != "widefleet" {
        return Err("The celld manifest does not match the active deployment".into());
    }
    // Check serving apps, not the native manifest. celld can retain old producers
    // and registers a placeholder cron even when no app has a schedule.
    for key in source.list("r2/widefleet-packages/hosts").await? {
        let app = source.json(&key).await?;
        let metadata = &app["metadata"];
        if ["crons", "queue_consumers"].iter().any(|field| {
            metadata[*field]
                .as_array()
                .is_some_and(|items| !items.is_empty())
        }) || metadata["bindings"]
            .as_array()
            .is_some_and(|bindings| bindings.iter().any(|binding| binding["type"] == "queue"))
        {
            return Err(format!("Remove app cron triggers and queues from {key} and redeploy on celld before migrating. Use Workflow schedules for recurring work.").into());
        }
    }
    workerd::render(&config)?;
    fs::create_dir_all(&options.state).await?;
    let temp = tempfile::tempdir_in(&options.state)?;
    let dir = temp.path();
    let cells = source.restore_cells(dir).await?;
    let objects = source.list("r2").await?;
    let mut resources = json!({"vars":{},"d1_databases":[],"kv_namespaces":[],"r2_buckets":[]});
    let mut inputs = vec![];
    for cell in &cells {
        inputs.push(binding(&mut resources, cell.kind, &cell.id)?)
    }
    let mut buckets = vec![];
    for path in &objects {
        let (bucket, key) = path
            .strip_prefix("r2/")
            .and_then(|v| v.split_once('/'))
            .ok_or("Invalid R2 key")?;
        buckets.push((path, binding(&mut resources, "r2", bucket)?, key));
    }
    fs::create_dir(dir.join("disk")).await?;
    fs::write(
        dir.join("runtime.capnp"),
        workerd::render_template(&resources, include_str!("import.capnp"))?,
    )
    .await?;
    workerd::write_storage_services(dir).await?;
    fs::write(dir.join("import.js"), include_str!("import.js")).await?;
    if !source.list("workerd").await?.is_empty() {
        return Err("Migration requires an empty workerd prefix".into());
    }
    let command = workerd::server(
        &options.workerd,
        dir,
        storage,
        &installation.organization_id,
        &installation.control_token,
    )?;
    // Reserve this destination before a second process can open the same D1 databases.
    let reservation = ObjectPath::from(format!("{}/workerd/import.json", source.root));
    source
        .store
        .put_opts(
            &reservation,
            serde_json::to_vec(&pointer)?.into(),
            PutOptions {
                mode: PutMode::Create,
                ..Default::default()
            },
        )
        .await?;
    let mut process = None;
    let staged: Result<_> = async {
        let child = process.insert(
            Command::from(command)
                .arg("--cluster-addr=127.0.0.1:0")
                .kill_on_drop(true)
                .spawn()?,
        );
        let client = reqwest::Client::builder()
            .unix_socket(dir.join("operator.sock"))
            .no_proxy()
            .build()?;
        tokio::time::timeout(Duration::from_secs(30), async {
            while client.get("http://import/").send().await.is_err() {
                if child.try_wait()?.is_some() {
                    return Err("workerd import process exited".into());
                }
                tokio::time::sleep(Duration::from_millis(100)).await;
            }
            Ok::<(), Box<dyn std::error::Error>>(())
        })
        .await??;
        let mut publish_after = 0;
        for (cell, name) in cells.iter().zip(inputs) {
            let db = open(&cell.path)?;
            if cell.kind == "d1" {
                sql::import(&db, async |batch| {
                    send(
                        client.post("http://import/sql").json(batch),
                        json!({"binding":name}),
                    )
                    .await
                })
                .await?;
            } else {
                publish_after =
                    publish_after.max(source.kv(&client, &db, &cell.scope, &name).await?);
            }
        }
        for (path, name, key) in buckets {
            source.r2(&client, path, &name, key).await?
        }
        drop(client);
        let pid = rustix::process::Pid::from_raw(child.id().ok_or("Importer stopped")?.try_into()?)
            .ok_or("Invalid importer PID")?;
        rustix::process::kill_process(pid, rustix::process::Signal::TERM)?;
        if !child.wait().await?.success() {
            return Err("Failed to flush workerd migration".into());
        }
        tokio::time::sleep(Duration::from_millis(publish_after.saturating_sub(now()?))).await;
        source.stopped().await?;
        if source.json("deploy/current.json").await? != pointer {
            return Err("celld deployment changed during migration".into());
        }
        Ok(workerd::Deployment::stage(
            source.store,
            &source.root,
            config,
            loader.as_bytes().to_vec(),
        )
        .await?)
    }
    .await;

    // We exclusively reserved an empty destination. Stop its only writer and
    // release the reservation last. Never clean up after attempting publication:
    // a failed response could mean current.json was committed.
    let staged = match staged {
        Ok(deployment) => deployment,
        Err(error) => {
            if let Some(mut child) = process
                && child.try_wait()?.is_none()
            {
                child.kill().await?;
            }
            let keys = source.list("workerd").await?;
            if !keys.iter().any(|key| key == workerd::CURRENT) {
                for key in keys {
                    let path = ObjectPath::parse(format!("{}/{key}", source.root))?;
                    if path != reservation {
                        source.store.delete(&path).await?;
                    }
                }
                source.store.delete(&reservation).await?;
            }
            return Err(error);
        }
    };
    source
        .store
        .put_opts(
            &ObjectPath::from(format!("{}/{}", source.root, workerd::CURRENT)),
            serde_json::to_vec(&staged)?.into(),
            PutOptions {
                mode: PutMode::Create,
                ..Default::default()
            },
        )
        .await?;
    println!(
        "Migrated {} D1/KV cells and {} R2 objects. Workflow runs, history, schedules and queued messages were not transferred.",
        cells.len(),
        objects.len()
    );
    Ok(())
}
