use clap::Parser;
use object_store::{ObjectStore, ObjectStoreExt, PutMode, path::Path as ObjectPath};
use platform_agent::{runtime, storage::StorageOptions, workerd};
use platform_core::{Error, Result, model::RuntimeRelease};
use serde::Deserialize;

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
}

#[derive(Parser)]
#[command(name = "platform-runtime", version)]
struct Options {
    #[command(subcommand)]
    command: Option<Action>,
    #[arg(
        long,
        env = "PLATFORM_RUNTIME_CONFIGURATION",
        default_value = "/runtime-config/installation.json"
    )]
    configuration: PathBuf,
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
    /// Private control plane service reachable from the executor.
    #[arg(
        long,
        env = "PLATFORM_CONTROL_PLANE_URL",
        conflicts_with = "deployment"
    )]
    control_plane_url: Option<String>,
    /// Immutable deployment selected by the orchestrator. Empty loads the last committed release.
    #[arg(long, env = "PLATFORM_DEPLOYMENT")]
    deployment: Option<String>,
    #[arg(long, env = "APP_DOMAIN")]
    app_domain: Option<String>,
    #[arg(long, env = "APP_HTTPS_PORT", default_value_t = 443)]
    app_https_port: u16,
    #[command(flatten)]
    storage: StorageOptions,
}

#[derive(Clone, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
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

// Another node may finish bootstrap (or even activate an update) after our first read.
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

#[tokio::main]
async fn main() -> Result<()> {
    let options = Options::parse();
    let installation: Installation =
        serde_json::from_slice(&tokio::fs::read(&options.configuration).await?)?;
    if installation.control_token.len() < 32 {
        return Err(Error::invalid("Invalid runtime control token".into()));
    }
    let storage = options.storage.resolve()?;
    let store = storage.object_store()?;
    let prefix = format!("organizations/{}", installation.organization_id);
    let current = format!("{prefix}/{}", workerd::CURRENT);
    let embedded = std::env::var("PLATFORM_AGENT_TOKEN").is_ok_and(|token| !token.is_empty());
    if options.deployment.is_some() && (embedded || options.command.is_some()) {
        return Err(Error::invalid(
            "Only serving nodes can pin deployments".into(),
        ));
    }
    let installed = match options.deployment.as_deref() {
        Some(id) if !id.is_empty() => {
            if id.len() != 64 || !id.bytes().all(|b| b.is_ascii_hexdigit()) {
                return Err(Error::invalid("Invalid runtime deployment digest".into()));
            }
            let bytes = read(store.as_ref(), format!("{prefix}/workerd/deployments/{id}"))
                .await?
                .ok_or_else(|| Error::invalid("Missing pinned runtime deployment".into()))?;
            if platform_core::sha256(&bytes) != id {
                return Err(Error::invalid("Invalid runtime deployment checksum".into()));
            }
            Some(bytes)
        }
        _ => read(store.as_ref(), current.clone()).await?,
    };
    let migrating = options.command.is_some();
    if migrating && installed.is_some() {
        return Err(Error::invalid("A workerd deployment already exists".into()));
    }
    if !migrating
        && installed.is_none()
        && read(store.as_ref(), format!("{prefix}/deploy/current.json"))
            .await?
            .is_some()
    {
        return Err(Error::invalid("Existing celld storage. Stop the old runtime and run platform-runtime migrate before starting workerd".into()));
    }
    let key = format!("{prefix}/control-token");
    let token = match read(store.as_ref(), key.clone()).await? {
        Some(value) => value,
        None if migrating => return Err(Error::invalid("Missing celld control token".into())),
        None => {
            initialize(
                store.as_ref(),
                key,
                installation.control_token.as_bytes().to_vec(),
            )
            .await?
        }
    };
    if token != installation.control_token.as_bytes() {
        return Err(Error::invalid(
            "Runtime control token does not match installed storage".into(),
        ));
    }

    let mut deployment: workerd::Deployment = if let Some(bytes) = installed {
        serde_json::from_slice(&bytes)?
    } else {
        let release: RuntimeRelease =
            serde_json::from_slice(&tokio::fs::read(&options.release).await?)?;
        if migrating && release.workerd.is_none() {
            return Err(Error::invalid(
                "Migration requires the bundled workerd loader".into(),
            ));
        }
        if migrating
            && read(store.as_ref(), format!("{prefix}/app-secrets-keyring.json"))
                .await?
                .is_none()
        {
            return Err(Error::invalid("Missing celld app secret keyring".into()));
        }
        let secrets_keys =
            runtime::secrets_keys(store.as_ref(), &installation.organization_id).await?;
        let config = runtime::configuration(
            &release,
            &installation.control_token,
            &secrets_keys,
            options.app_domain.as_deref(),
            options.app_https_port,
        )?;
        let loader = runtime::loader(&release)?;
        if migrating {
            return migrate::run(
                &options,
                &installation,
                &storage,
                store.as_ref(),
                config,
                loader,
            )
            .await;
        }
        let deployment =
            workerd::Deployment::stage(store.as_ref(), &prefix, config, loader.as_bytes().to_vec())
                .await?;
        let selected =
            initialize(store.as_ref(), current, serde_json::to_vec(&deployment)?).await?;
        serde_json::from_slice(&selected)?
    };
    tokio::fs::create_dir_all(options.state.join("disk")).await?;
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
    let (switches, mut commands) = tokio::sync::mpsc::channel::<platform_agent::Switch>(1);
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
    let mut start = async |deployment: &workerd::Deployment| -> Result<Child> {
        deployment
            .install(store.as_ref(), &prefix, &options.state)
            .await?;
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
        Ok(child)
    };
    let control = options
        .control_plane_url
        .as_deref()
        .map(platform_core::http::Api::internal)
        .transpose()?;
    let agent = async {
        if embedded {
            let mut config = platform_agent::Configuration::try_parse_from(["platform-runtime"])
                .map_err(|error| Error::invalid(error.to_string()))?;
            config.runtime_state = options.state.clone();
            config.state = options.state.join("agent");
            config.storage = options.storage.clone();
            platform_agent::agent(
                config,
                installation.organization_id.clone(),
                switches,
                control.clone(),
            )
            .await
        } else {
            std::future::pending().await
        }
    };
    tokio::pin!(agent);
    let mut child = start(&deployment).await?;
    if let Some(api) = &control {
        tokio::spawn(management::run(
            api.clone(),
            installation.clone(),
            options.listen,
        ));
    }
    let current = format!("{prefix}/{}", workerd::CURRENT);
    let load = async || -> Result<workerd::Deployment> {
        let bytes = read(store.as_ref(), current.clone())
            .await?
            .ok_or_else(|| Error::invalid("Missing runtime deployment".into()))?;
        Ok(serde_json::from_slice(&bytes)?)
    };
    loop {
        let connection = tokio::select! {
            _ = term.recv() => break,
            _ = interrupt.recv() => break,
            result = &mut agent => {
                stop(&mut child).await?;
                return result;
            },
            status = child.wait() => return Err(Error::invalid(format!("workerd exited unexpectedly: {}",status?))),
            Some(command) = commands.recv(), if embedded => command,
        };
        let mut switch = async |child: &mut Child, next: &workerd::Deployment| -> Result<bool> {
            stop(child).await?;
            match start(next).await {
                Ok(started) => {
                    *child = started;
                    Ok(true)
                }
                Err(error) => {
                    eprintln!("Rejected runtime, restoring last release: {error}");
                    *child = start(&deployment).await?;
                    Ok(false)
                }
            }
        };
        let platform_agent::Switch {
            candidate,
            ready,
            decision,
            finished,
        } = connection;
        let trial = candidate.is_some();
        let next = match candidate {
            Some(next) => next,
            None => match load().await {
                Ok(next) if next == deployment => {
                    let _ = ready.send(true);
                    continue;
                }
                Ok(next) => next,
                Err(error) => {
                    eprintln!("Loading runtime: {error}");
                    continue;
                }
            },
        };
        let started = switch(&mut child, &next).await?;
        let _ = ready.send(started);
        if !started {
            continue;
        }
        if trial {
            // Dropping a trial before commit restores the previous release.
            let accepted = tokio::select! {
                _ = term.recv()=>break,
                _ = interrupt.recv()=>break,
                _ = child.wait()=>false,
                accepted = decision=>matches!(accepted,Ok(true)),
            };
            if !accepted {
                stop(&mut child).await?;
                child = start(&deployment).await?;
                let _ = finished.send(());
                continue;
            }
            let _ = finished.send(());
        }
        deployment = next;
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

    #[tokio::test]
    async fn a_late_bootstrap_uses_the_winning_nodes_value() -> Result<()> {
        let store = object_store::memory::InMemory::new();
        for key in ["control-token", workerd::CURRENT] {
            let first = initialize(&store, key.into(), b"first".to_vec()).await?;
            let late = initialize(&store, key.into(), b"other".to_vec()).await?;
            assert_eq!(first, b"first");
            assert_eq!(late, first);
        }
        Ok(())
    }
}
