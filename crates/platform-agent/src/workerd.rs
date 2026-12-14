use crate::storage::{AzureIdentity, FleetStorage};
use object_store::{ObjectStore, ObjectStoreExt, path::Path as ObjectPath};
use platform_core::{Error, Result, sha256};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::{path::Path, process::Command};

pub const VERSION: &str = "2026-12-10";
pub const CURRENT: &str = "workerd/current.json";
pub const PACKAGES: &str = "workerd/v1/services/r2/widefleet-packages";
pub const OPERATOR: &str = "/state/operator.sock";

fn invalid(message: &str) -> Error {
    Error::invalid(message.into())
}

#[derive(Deserialize, Serialize)]
pub struct Deployment {
    pub config: Value,
    pub loader: String,
}

impl Deployment {
    pub async fn stage(
        store: &dyn ObjectStore,
        prefix: &str,
        config: Value,
        loader: Vec<u8>,
    ) -> Result<Self> {
        let digest = sha256(&loader);
        store
            .put(
                &ObjectPath::from(format!("{prefix}/workerd/modules/{digest}")),
                loader.into(),
            )
            .await
            .map_err(|e| Error::invalid(format!("Storing runtime loader: {e}")))?;
        Ok(Self {
            config,
            loader: digest,
        })
    }

    pub async fn install(&self, store: &dyn ObjectStore, prefix: &str, dir: &Path) -> Result<()> {
        let path = ObjectPath::from(format!("{prefix}/workerd/modules/{}", self.loader));
        let error = |e| Error::invalid(format!("Loading workerd module: {e}"));
        let loader = store
            .get(&path)
            .await
            .map_err(error)?
            .bytes()
            .await
            .map_err(error)?;
        if sha256(&loader) != self.loader {
            return Err(invalid("Invalid loader checksum"));
        }
        tokio::fs::write(dir.join("loader.js"), loader).await?;
        write_config(dir, &self.config).await
    }
}

fn string<'a>(item: &'a Value, field: &str) -> Result<&'a str> {
    item[field]
        .as_str()
        .ok_or_else(|| Error::invalid(format!("Missing runtime field {field}")))
}
fn entries(value: &Value) -> impl Iterator<Item = &Value> {
    value.as_array().into_iter().flatten()
}
fn props(value: Value) -> Result<String> {
    Ok(serde_json::to_string(&value.to_string())?)
}

pub fn render(config: &Value) -> Result<String> {
    render_template(config, include_str!("workerd/runtime.capnp"))
}

pub fn render_template(config: &Value, template: &str) -> Result<String> {
    let mut bindings = Vec::new();
    let mut operator = Vec::new();
    let vars = config["vars"]
        .as_object()
        .ok_or_else(|| invalid("Missing runtime variables"))?;
    for (name, value) in vars {
        if !value.is_string() {
            return Err(invalid("Invalid runtime variable"));
        }
        bindings.push(format!("(name = {}, text = {value}),", json!(name)));
    }
    for (key, field, kind, service, property) in [
        ("r2_buckets", "bucket_name", "r2Bucket", "r2", "bucket"),
        ("kv_namespaces", "id", "kvNamespace", "kv", "namespace"),
        ("queues", "queue", "queue", "queues", "queue"),
    ] {
        let items = if key == "queues" {
            &config[key]["producers"]
        } else {
            &config[key]
        };
        for item in entries(items) {
            let name = json!(string(item, "binding")?);
            let options = props(json!({(property):string(item,field)?}))?;
            bindings.push(format!(
                r#"(name = {name}, {kind} = (name = "{service}", props = (json = {options}))),"#
            ));
        }
    }
    for item in entries(&config["d1_databases"]) {
        let name = json!(string(item, "binding")?);
        let id = string(item, "database_id")?;
        let options = props(json!({"database":id}))?;
        let service = format!(
            r#"(name = "d1", entrypoint = "SelectedDatabase", props = (json = {options}))"#
        );
        bindings.push(format!(r#"(name = {name}, wrapped = (moduleName = "cloudflare-internal:d1-api", innerBindings = [(name = "fetcher", service = {service})])),"#));
    }
    let mut consumers = json!({});
    for entry in entries(&config["queues"]["consumers"]) {
        let mut consumer = json!({"consumer":"widefleet"});
        for (src, dst) in [
            ("max_batch_size", "maxBatchSize"),
            ("max_batch_timeout", "maxBatchTimeout"),
            ("max_retries", "maxRetries"),
            ("retry_delay", "retryDelay"),
            ("dead_letter_queue", "deadLetterQueue"),
        ] {
            if let Some(value) = entry.get(src) {
                consumer[dst] = value.clone()
            }
        }
        let queue = string(entry, "queue")?;
        consumers[queue] = consumer;
        // A single node uses the bundled queue service's stable producer shard.
        // Reopening that shard after a change re-arms any detached backlog.
        let options = props(json!({"queue":queue}))?;
        operator.push(format!(
            r#"(name = {}, service = (name = "queues", props = (json = {options}))),"#,
            json!(format!("queue/{queue}"))
        ));
    }
    let crons = entries(&config["triggers"]["crons"]).collect::<Vec<_>>();
    // Substitute only the template's slots. Text inside a binding is never a template.
    let mut output = String::new();
    for piece in template.split('@') {
        match piece {
            "storage" => output.push_str(include_str!("workerd/storage.capnp")),
            "bindings" => output.push_str(&bindings.join("\n")),
            "operator" => output.push_str(&operator.join("\n")),
            "consumers" => output.push_str(&props(consumers.clone())?),
            "crons" => output.push_str(&props(json!({"widefleet":crons}))?),
            text => output.push_str(text),
        }
    }
    Ok(output)
}

pub async fn write_storage_services(dir: &Path) -> Result<()> {
    for (name, source) in [
        ("paths.js", include_str!("workerd/paths.js")),
        ("route-d1.js", include_str!("workerd/route-d1.js")),
        ("route-kv.js", include_str!("workerd/route-kv.js")),
        ("route-r2.js", include_str!("workerd/route-r2.js")),
    ] {
        tokio::fs::write(dir.join(name), source).await?;
    }
    Ok(())
}

pub async fn write_config(dir: &Path, config: &Value) -> Result<()> {
    write_storage_services(dir).await?;
    tokio::fs::write(dir.join("operator.js"), include_str!("workerd/operator.js")).await?;
    tokio::fs::write(dir.join("storage.js"), include_str!("workerd/storage.js")).await?;
    tokio::fs::write(dir.join("runtime.capnp"), render(config)?).await?;
    Ok(())
}

pub fn server(
    binary: &Path,
    dir: &Path,
    storage: &FleetStorage,
    org: &str,
    token: &str,
) -> Result<Command> {
    let mut cmd = Command::new(binary);
    cmd.arg("serve")
        .arg("--experimental")
        .arg(dir.join("runtime.capnp"))
        .arg(format!(
            "--directory-path=do-storage={}",
            dir.join("disk").display()
        ))
        .arg(format!(
            "--socket-addr=operator=unix:{}",
            dir.join("operator.sock").display()
        ))
        .env(
            "WORKERD_CLUSTER_BUCKET",
            format!("{}/workerd", storage.bucket_url(org)),
        )
        .env(
            "WORKERD_CLUSTER_KEY",
            sha256(format!("widefleet:cluster:{token}").as_bytes()),
        )
        .envs(storage.environment(false));
    match storage {
        FleetStorage::S3 {
            endpoint, region, ..
        } => {
            cmd.env("AWS_ENDPOINT_URL", endpoint)
                .env("AWS_REGION", region);
        }
        FleetStorage::Azure {
            account, identity, ..
        } => {
            cmd.env("AZURE_STORAGE_ACCOUNT", account);
            match identity {
                AzureIdentity::Managed(_) => {
                    return Err(invalid(
                        "workerd requires Azure Workload Identity or an account key for Blob Storage",
                    ));
                }
                AzureIdentity::Key(key) => {
                    cmd.env("AZURE_STORAGE_KEY", key);
                }
                AzureIdentity::Workload { .. } => {}
            }
        }
        FleetStorage::Gcs { .. } => {}
    }
    Ok(cmd)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn variables_are_data_even_when_they_contain_template_slots() -> Result<()> {
        let config = json!({
            "vars":{"TEST":"@operator@ \"a\"\n@storage@"},
            "d1_databases":[{"binding":"APP_DB","database_id":"db123"}],
            "queues":{"consumers":[{"queue":"jobs","max_batch_size":3,"dead_letter_queue":"failed"}]},
            "triggers":{"crons":["* * * * *"]}
        });
        let result = render(&config)?;
        assert!(result.contains(&config["vars"]["TEST"].to_string()));
        assert!(result.contains(r#"name = "DATABASE", service = "d1""#));
        assert!(result.contains(r#"name = "APP_DB", wrapped"#));
        assert!(result.contains(r#"\"maxBatchSize\":3"#));
        assert!(result.contains(r#"\"deadLetterQueue\":\"failed\""#));
        assert!(result.contains(r#"\"widefleet\":[\"* * * * *\"]"#));
        Ok(())
    }
}
