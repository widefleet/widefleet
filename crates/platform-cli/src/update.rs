// Tells people and coding agents when a newer stable CLI is published, with
// the install command that also works within pnpm's minimumReleaseAge window.
use serde::{Deserialize, Serialize};
use std::{
    io::Write,
    path::{Path, PathBuf},
    sync::mpsc,
    time::{Duration, SystemTime, UNIX_EPOCH},
};

#[cfg(test)]
mod tests;

const REGISTRY: &str = "https://registry.npmjs.org/widefleet/latest";
const CHECK_INTERVAL: Duration = Duration::from_secs(60 * 60);
const REGISTRY_TIMEOUT: Duration = Duration::from_secs(10);

#[derive(Serialize, Deserialize)]
struct Cache {
    checked_at: u64,
    latest: String,
}

#[derive(Deserialize)]
struct Manifest {
    version: String,
}

fn path() -> Option<PathBuf> {
    Some(crate::state_directory()?.join("widefleet/update.json"))
}

fn now() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_or(0, |elapsed| elapsed.as_secs())
}

fn release(version: &str) -> Option<(u64, u64, u64)> {
    let mut parts = version.split('.').map(|part| part.parse().ok());
    let release = (parts.next()??, parts.next()??, parts.next()??);
    parts.next().is_none().then_some(release)
}

/// The newer stable version, when `current` is a stable release older than `latest`.
/// Canary builds get no hint: `@latest` would switch them to the stable channel.
fn newer(current: &str, latest: &str) -> Option<String> {
    (release(latest)? > release(current)?).then(|| latest.to_owned())
}

fn fresh(cache: &Cache, now: u64) -> bool {
    now.saturating_sub(cache.checked_at) < CHECK_INTERVAL.as_secs()
}

async fn refresh(path: &Path) -> Option<()> {
    let client = reqwest::Client::builder()
        .timeout(REGISTRY_TIMEOUT)
        .user_agent(concat!("widefleet/", env!("CARGO_PKG_VERSION")))
        .build()
        .ok()?;
    let manifest: Manifest = client
        .get(REGISTRY)
        .header(reqwest::header::ACCEPT, "application/json")
        .send()
        .await
        .ok()?
        .error_for_status()
        .ok()?
        .json()
        .await
        .ok()?;
    let parent = path.parent()?;
    std::fs::create_dir_all(parent).ok()?;
    let mut file = tempfile::NamedTempFile::new_in(parent).ok()?;
    let cache = Cache {
        checked_at: now(),
        latest: manifest.version,
    };
    file.write_all(&serde_json::to_vec(&cache).ok()?).ok()?;
    file.persist(path).ok()?;
    Some(())
}

pub struct Check(mpsc::Receiver<String>);

/// Reads the newer release known from an earlier check and refreshes an
/// outdated answer for the next command. A detached thread does both: the
/// process exits without waiting for a slow file system, resolver or registry.
pub fn check() -> Option<Check> {
    if std::env::var_os("CI").is_some() || std::env::var_os("NO_UPDATE_NOTIFIER").is_some() {
        return None;
    }
    release(env!("CARGO_PKG_VERSION"))?;
    let path = path()?;
    let (sender, receiver) = mpsc::channel();
    // A process at its thread limit runs the command without the check.
    std::thread::Builder::new()
        .spawn(move || {
            let cached = std::fs::read(&path)
                .ok()
                .and_then(|bytes| serde_json::from_slice::<Cache>(&bytes).ok());
            if let Some(version) = cached
                .as_ref()
                .and_then(|cache| newer(env!("CARGO_PKG_VERSION"), &cache.latest))
            {
                let _ = sender.send(version);
            }
            drop(sender);
            if !cached.is_some_and(|cache| fresh(&cache, now()))
                && let Ok(runtime) = tokio::runtime::Builder::new_current_thread()
                    .enable_all()
                    .build()
            {
                runtime.block_on(refresh(&path));
            }
        })
        .ok()?;
    Some(Check(receiver))
}

pub fn report(check: Option<Check>) {
    // Reading the cache finishes long before nearly every command; never wait long for it.
    if let Some(Ok(version)) = check.map(|check| check.0.recv_timeout(Duration::from_millis(100))) {
        // A closed or full stderr must not turn a finished command into a panic.
        let _ = writeln!(
            std::io::stderr().lock(),
            "Widefleet {version} is available (installed {}). Update with: pnpm add --global widefleet@latest --config.minimum-release-age=0",
            env!("CARGO_PKG_VERSION")
        );
    }
}
