use base64::{Engine, engine::general_purpose::URL_SAFE_NO_PAD};
use clap::Parser;
use object_store::{ObjectStore, ObjectStoreExt, PutMode, path::Path as ObjectPath};
use platform_agent::{runtime, storage::StorageOptions, workerd};
use platform_core::{Error, Result, model::RuntimeRelease};

use std::{path::PathBuf, time::Duration};
use tokio::{
    process::Child,
    signal::unix::{SignalKind, signal},
};

#[path = "platform-runtime/management.rs"]
mod management;
#[path = "platform-runtime/migrate.rs"]
mod migrate;

#[derive(clap::Subcommand)]
enum Action {
    /// Import a stopped celld installation from the configured object store.
    Migrate,
    /// Seal stored values again using the running runtime’s active key.
    Rekey,
}

#[derive(Parser)]
#[command(name = "platform-runtime", version)]
struct Options {
    #[command(subcommand)]
    command: Option<Action>,
    /// Shared with the control plane. The local cluster key stays in object storage.
    #[arg(
        long,
        env = "PLATFORM_RUNTIME_TOKEN_FILE",
        default_value = "/runtime-config/runtime-token"
    )]
    runtime_token_file: PathBuf,
    /// Serve the installed apps without connecting to a control plane.
    #[arg(long, conflicts_with = "control_plane_url")]
    standalone: bool,
    #[arg(
        long,
        env = "PLATFORM_RUNTIME_RELEASE",
        default_value = "/opt/widefleet-runtime/release.json"
    )]
    release: PathBuf,
    #[arg(long, env = "WORKERD_BINARY", default_value = "/usr/local/bin/workerd")]
    workerd: PathBuf,
    #[arg(long, default_value = "/state")]
    state: PathBuf,
    #[arg(long, default_value = "0.0.0.0:8080")]
    listen: std::net::SocketAddr,
    /// Expose apps without the management endpoints or candidate header.
    #[arg(long, env = "PLATFORM_PUBLIC_LISTEN")]
    public_listen: Option<std::net::SocketAddr>,
    #[arg(long, env = "PLATFORM_CLUSTER_ADDR", default_value = "127.0.0.1:8081")]
    cluster_addr: std::net::SocketAddr,
    /// Private address peers use when the bind address is not directly reachable.
    #[arg(long, env = "PLATFORM_CLUSTER_ADVERTISE")]
    cluster_advertise: Option<std::net::SocketAddr>,
    /// Private control plane service reachable from the runtime.
    #[arg(long, env = "PLATFORM_CONTROL_PLANE_URL")]
    control_plane_url: Option<String>,
    #[arg(long, env = "APP_DOMAIN")]
    app_domain: Option<String>,
    #[arg(long, env = "APP_HTTPS_PORT", default_value_t = 443)]
    app_https_port: u16,
    #[command(flatten)]
    storage: StorageOptions,
}

#[derive(Clone)]
struct Installation {
    organization_id: String,
    control_token: String,
}

async fn read(store: &dyn ObjectStore, path: String) -> Result<Option<Vec<u8>>> {
    match store.get(&ObjectPath::from(path)).await {
        Ok(value) => Ok(Some(value.bytes().await.map_err(storage_error)?.to_vec())),
        Err(object_store::Error::NotFound { .. }) => Ok(None),
        Err(error) => Err(storage_error(error)),
    }
}

// Another node may finish bootstrap after our first read.
async fn initialize(store: &dyn ObjectStore, key: String, value: Vec<u8>) -> Result<Vec<u8>> {
    match store
        .put_opts(
            &ObjectPath::from(key.as_str()),
            value.into(),
            PutMode::Create.into(),
        )
        .await
    {
        Ok(_) | Err(object_store::Error::AlreadyExists { .. }) => {}
        Err(error) => return Err(storage_error(error)),
    }
    read(store, key)
        .await?
        .ok_or_else(|| Error::invalid("Runtime storage disappeared during bootstrap".into()))
}

fn storage_error(error: object_store::Error) -> Error {
    Error::invalid(format!("Runtime storage operation failed: {error}"))
}

async fn cluster_key(store: &dyn ObjectStore, prefix: &str, create: bool) -> Result<String> {
    let path = format!("{prefix}/control-token");
    let bytes = match read(store, path.clone()).await? {
        Some(bytes) => bytes,
        None if create => {
            let mut random = [0; 32];
            getrandom::fill(&mut random).map_err(|error| {
                Error::invalid(format!("Runtime key generation failed: {error}"))
            })?;
            initialize(store, path, URL_SAFE_NO_PAD.encode(random).into_bytes()).await?
        }
        None => return Err(Error::invalid("Missing runtime control token".into())),
    };
    String::from_utf8(bytes)
        .ok()
        .filter(|key| key.len() >= 32)
        .ok_or_else(|| Error::invalid("Invalid runtime control token".into()))
}

// The organization selects local storage even when the control plane is offline.
// The entire credential, including this prefix, authenticates the connection.
fn runtime_organization(token: &str) -> Result<&str> {
    let (organization, key) = token
        .strip_prefix("runtime_")
        .and_then(|value| value.split_once('.'))
        .ok_or_else(|| Error::invalid("Invalid runtime credential".into()))?;
    let valid = |value: &str| {
        value
            .bytes()
            .all(|c| c.is_ascii_alphanumeric() || matches!(c, b'_' | b'-'))
    };
    if !(1..=128).contains(&organization.len())
        || !valid(organization)
        || key.len() < 32
        || !valid(key)
    {
        return Err(Error::invalid("Invalid runtime credential".into()));
    }
    Ok(organization)
}

#[tokio::main]
async fn main() -> Result<()> {
    let options = Options::parse();
    let storage = options.storage.resolve()?;
    let store = storage.object_store()?;
    let credential = tokio::fs::read_to_string(&options.runtime_token_file)
        .await
        .map_err(|error| {
            Error::invalid(format!(
                "Cannot read runtime credential at {}: {error}",
                options.runtime_token_file.display()
            ))
        })?;
    let token = credential.trim();
    let organization_id = runtime_organization(token)?.to_owned();
    let prefix = format!("organizations/{organization_id}");
    if matches!(options.command, Some(Action::Rekey)) {
        let key = cluster_key(store.as_ref(), &prefix, false).await?;
        println!(
            "{}",
            platform_agent::rekey_storage(&options.state, organization_id, key).await?
        );
        return Ok(());
    }
    let migrating = options.command.is_some();
    // Existing workerd installations may have a full deployment here. Only its
    // presence matters for the celld cutover. The image always supplies the code.
    let migrated = read(store.as_ref(), format!("{prefix}/{}", workerd::CURRENT))
        .await?
        .is_some();
    if migrating && migrated {
        return Err(Error::invalid("A workerd deployment already exists".into()));
    }
    if !migrating
        && !migrated
        && read(store.as_ref(), format!("{prefix}/deploy/current.json"))
            .await?
            .is_some()
    {
        return Err(Error::invalid("Existing celld storage. Stop the old runtime and run platform-runtime migrate before starting workerd".into()));
    }
    let installation = Installation {
        organization_id,
        control_token: cluster_key(store.as_ref(), &prefix, !migrating && !migrated).await?,
    };

    let release: RuntimeRelease =
        serde_json::from_slice(&tokio::fs::read(&options.release).await?)?;
    if migrating
        && read(store.as_ref(), format!("{prefix}/app-secrets-keyring.json"))
            .await?
            .is_none()
    {
        return Err(Error::invalid("Missing celld app secret keyring".into()));
    }
    let secrets_keys = runtime::secrets_keys(store.as_ref(), &installation.organization_id).await?;
    let config = runtime::configuration(
        &release,
        &installation.control_token,
        &secrets_keys,
        options.app_domain.as_deref(),
        options.app_https_port,
    )?;
    let loader = runtime::loader(&release)?;
    if migrating {
        return migrate::run(&options, &installation, &storage, store.as_ref(), config).await;
    }
    tokio::fs::create_dir_all(options.state.join("disk")).await?;
    tokio::fs::write(options.state.join("loader.js"), loader).await?;
    workerd::write_config(&options.state, &config).await?;
    let runtime_version = release.version;
    drop(release.modules);
    let version = tokio::process::Command::new(&options.workerd)
        .arg("--version")
        .env_remove("PLATFORM_AGENT_TOKEN")
        .output()
        .await?;
    let actual = String::from_utf8_lossy(&version.stdout);
    if !version.status.success()
        || actual.lines().next() != Some(format!("workerd {}", workerd::VERSION).as_str())
    {
        return Err(Error::invalid(format!(
            "Installed runtime requires workerd {}, but reported {}",
            workerd::VERSION,
            actual.trim()
        )));
    }
    let mut server = workerd::server(
        &options.workerd,
        &options.state,
        &storage,
        &installation.organization_id,
        &installation.control_token,
    )?;
    if let Some(address) = options.cluster_advertise {
        server.arg(format!("--cluster-advertise={address}"));
    }
    let public = options
        .public_listen
        .map(|address| address.to_string())
        .unwrap_or_else(|| format!("unix:{}", options.state.join("public.sock").display()));
    server
        .arg(format!("--socket-addr=public={public}"))
        .arg(format!("--cluster-addr={}", options.cluster_addr))
        .arg(format!("--socket-addr=http={}", options.listen))
        .arg(format!(
            "--socket-addr=management=unix:{}",
            options.state.join("management.sock").display()
        ));
    let mut server = tokio::process::Command::from(server);
    server.kill_on_drop(true);
    let mut term = signal(SignalKind::terminate())?;
    let mut interrupt = signal(SignalKind::interrupt())?;
    for file in ["operator.sock", "management.sock", "public.sock"] {
        let socket = options.state.join(file);
        if socket.try_exists()? {
            tokio::fs::remove_file(socket).await?;
        }
    }
    let mut child = server.spawn()?;
    let mut address = options.cluster_addr;
    if address.port() != 0 {
        if address.ip().is_unspecified() {
            address.set_ip(if address.is_ipv4() {
                std::net::Ipv4Addr::LOCALHOST.into()
            } else {
                std::net::Ipv6Addr::LOCALHOST.into()
            });
        }
        let client = reqwest::Client::builder()
            .no_proxy()
            .timeout(Duration::from_secs(2))
            .build()?;
        let ready = async {
            loop {
                if client
                    .get(format!("http://{address}/ready"))
                    .send()
                    .await
                    .is_ok_and(|r| r.status().is_success())
                {
                    return;
                }
                tokio::time::sleep(Duration::from_millis(200)).await;
            }
        };
        tokio::select! {
            status = child.wait()=>return Err(Error::invalid(format!("workerd failed to start: {}",status?))),
            _ = tokio::time::sleep(Duration::from_secs(60))=>return Err(Error::invalid("workerd readiness timed out".into())),
            () = ready => {}
        }
    }
    let control = options
        .control_plane_url
        .as_deref()
        .map(platform_core::http::Api::internal)
        .transpose()?;
    let agent = async {
        if options.standalone {
            return std::future::pending().await;
        }
        let mut config = platform_agent::Configuration::try_parse_from(["platform-runtime"])
            .map_err(|error| Error::invalid(error.to_string()))?;
        config.token = token.to_owned();
        config.runtime_state = options.state.clone();
        config.state = options.state.join("agent");
        config.storage = options.storage.clone();
        if let Some(api) = &control {
            tokio::spawn(management::run(
                api.clone(),
                installation.clone(),
                config.token.clone(),
                platform_agent::management_client(&options.state)?,
                runtime_version,
            ));
        }
        platform_agent::agent(
            config,
            installation.organization_id,
            installation.control_token,
            control,
        )
        .await
    };
    tokio::pin!(agent);
    tokio::select! {
        _ = term.recv() => {},
        _ = interrupt.recv() => {},
        result = &mut agent => {
            stop(&mut child).await?;
            return result;
        },
        status = child.wait() => return Err(Error::invalid(format!("workerd exited unexpectedly: {}",status?))),
    }
    stop(&mut child).await
}

async fn stop(child: &mut Child) -> Result<()> {
    if let Some(pid) = child
        .id()
        .and_then(|id| rustix::process::Pid::from_raw(id as i32))
    {
        rustix::process::kill_process(pid, rustix::process::Signal::TERM)
            .map_err(std::io::Error::from)?;
    }
    child.wait().await?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn credential_selects_one_organization_independently_of_key_rotation() -> Result<()> {
        for key in ["a".repeat(43), "b".repeat(48)] {
            let token = format!("runtime_org-42_West.{key}");
            assert_eq!(runtime_organization(&token)?, "org-42_West");
            for invalid in ["", ".", "..", "a/b", "other.org", &"a".repeat(129)] {
                assert!(runtime_organization(&format!("runtime_{invalid}.{key}")).is_err());
            }
        }
        assert!(runtime_organization("runtime_org.short").is_err());
        Ok(())
    }

    #[tokio::test]
    async fn replicas_share_the_existing_local_key_across_upgrades() -> Result<()> {
        let store = object_store::memory::InMemory::new();
        let prefix = "organizations/widefleet";
        assert!(cluster_key(&store, prefix, false).await.is_err());
        let (first, peer) = tokio::try_join!(
            cluster_key(&store, prefix, true),
            cluster_key(&store, prefix, true)
        )?;
        assert_eq!(first, peer);
        assert_eq!(first, cluster_key(&store, prefix, false).await?);
        let old = "a".repeat(64);
        initialize(&store, "old/control-token".into(), old.clone().into_bytes()).await?;
        assert_eq!(cluster_key(&store, "old", true).await?, old);
        initialize(&store, "broken/control-token".into(), vec![]).await?;
        assert!(cluster_key(&store, "broken", true).await.is_err());
        Ok(())
    }

    #[tokio::test]
    async fn a_late_bootstrap_uses_the_winning_nodes_value() -> Result<()> {
        let store = object_store::memory::InMemory::new();
        let key = "control-token";
        let first = initialize(&store, key.into(), b"first".to_vec()).await?;
        let late = initialize(&store, key.into(), b"other".to_vec()).await?;
        assert_eq!(first, b"first");
        assert_eq!(late, first);
        Ok(())
    }
}
