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
            let db = open(&path)?;
            if db.query_row("PRAGMA integrity_check", [], |row| row.get::<_, String>(0))? != "ok" {
                return Err(format!("Corrupt celld database {scope}").into());
            }
            let actor: String = db.query_row(
                "SELECT actor_name FROM _cf_METADATA WHERE scope=?",
                [&scope],
                |row| row.get(0),
            )?;
            let (kind, id) = if scope.starts_with("__D1Database:") {
                sql::check_schema(&db)?;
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
    ) -> Result<()> {
        let mut query =
            db.prepare("SELECT name,value,blob_id,size,metadata,expires_at FROM __kv")?;
        let mut rows = query.query([])?;
        while let Some(row) = rows.next()? {
            let expiration = row.get::<_, Option<u64>>(5)?.map(|ms| ms / 1000);
            let mut options = json!({});
            if let Some(expires) = expiration {
                if expires <= now()? / 1000 {
                    continue;
                }
                options["expiration"] = json!(expires);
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
            send(
                client.post("http://import/put").body(value),
                json!({"binding":binding,"key":row.get::<_,String>(0)?,"options":options}),
            )
            .await?;
        }
        Ok(())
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
        {
            let data: Value = serde_json::from_str(meta.as_ref())?;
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

fn deployment(mut config: Value, manifest: &Value) -> Result<Value> {
    let mut producers = vec![];
    let mut d1 = vec![];
    let mut kv = vec![];
    let mut r2 = vec![];
    for item in manifest["raw_metadata"]["bindings"]
        .as_array()
        .ok_or("Missing celld bindings")?
    {
        let name = item["name"].as_str().ok_or("Missing binding name")?;
        match item["type"].as_str() {
            Some("d1") => d1.push(json!({"binding":name,"database_id":item["database_id"]})),
            Some("r2_bucket") => r2.push(json!({"binding":name,"bucket_name":item["bucket_name"]})),
            Some("kv") => kv.push(json!({"binding":name,"id":item["id"]})),
            Some("queue") => producers.push(json!({"binding":name,"queue":item["queue"]})),
            Some("plain_text") if name == "WIDEFLEET_CONFIGURATION" => {
                config["vars"][name] = item["text"].clone()
            }
            _ => {}
        }
    }
    config["d1_databases"] = json!(d1);
    config["kv_namespaces"] = json!(kv);
    config["r2_buckets"] = json!(r2);
    config["triggers"] = json!({"crons":manifest["crons"]});
    config["queues"] = json!({"producers":producers,"consumers":manifest["queue_consumers"]});
    workerd::render(&config)?;
    Ok(config)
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
    let config = deployment(config, &manifest)?;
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
    fs::write(dir.join("paths.js"), include_str!("../../workerd/paths.js")).await?;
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
    source
        .store
        .put_opts(
            &ObjectPath::from(format!("{}/workerd/import.json", source.root)),
            serde_json::to_vec(&pointer)?.into(),
            PutOptions {
                mode: PutMode::Create,
                ..Default::default()
            },
        )
        .await?;
    let mut child = Command::from(command)
        .arg("--cluster-addr=127.0.0.1:0")
        .kill_on_drop(true)
        .spawn()?;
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
    for (cell, name) in cells.iter().zip(inputs) {
        let db = open(&cell.path)?;
        if cell.kind == "d1" {
            send(
                client.post("http://import/sql").json(&sql::dump(&db)?),
                json!({"binding":name}),
            )
            .await?;
        } else {
            source.kv(&client, &db, &cell.scope, &name).await?;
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
    source.stopped().await?;
    if source.json("deploy/current.json").await? != pointer {
        return Err("celld deployment changed during migration".into());
    }
    let staged = workerd::Deployment::stage(
        source.store,
        &source.root,
        config,
        loader.as_bytes().to_vec(),
    )
    .await?;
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
