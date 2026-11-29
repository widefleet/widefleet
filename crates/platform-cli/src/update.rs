// Tells people and coding agents when a newer stable CLI is published, with
// the install command that also works within pnpm's minimumReleaseAge window.
use serde::{Deserialize, Serialize};
use std::{
    io::Write,
    path::PathBuf,
    time::{Duration, SystemTime, UNIX_EPOCH},
};

#[cfg(test)]
mod tests;

const REGISTRY: &str = "https://registry.npmjs.org/widefleet/latest";
const CHECK_INTERVAL: Duration = Duration::from_secs(24 * 60 * 60);
const REGISTRY_TIMEOUT: Duration = Duration::from_secs(3);

#[derive(Serialize, Deserialize)]
struct Cache {
    checked_at: u64,
    /// The registry's answer; absent while the first check has not succeeded.
    latest: Option<String>,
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

fn save(cache: &Cache) -> Option<()> {
    let path = path()?;
    let parent = path.parent()?;
    std::fs::create_dir_all(parent).ok()?;
    let mut file = tempfile::NamedTempFile::new_in(parent).ok()?;
    file.write_all(&serde_json::to_vec(cache).ok()?).ok()?;
    file.persist(path).ok()?;
    Some(())
}

async fn latest() -> Option<String> {
    let cached = path()
        .and_then(|path| std::fs::read(path).ok())
        .and_then(|bytes| serde_json::from_slice::<Cache>(&bytes).ok());
    if let Some(cache) = cached.as_ref().filter(|cache| fresh(cache, now())) {
        return cache.latest.clone();
    }
    // Record the attempt first: a slow registry or an unwritable state
    // directory must not make every command wait for the registry again.
    save(&Cache {
        checked_at: now(),
        latest: cached.and_then(|cache| cache.latest),
    })?;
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
    save(&Cache {
        checked_at: now(),
        latest: Some(manifest.version.clone()),
    });
    Some(manifest.version)
}

/// Starts the check alongside the command; a failed check never affects the command.
pub fn check() -> Option<tokio::task::JoinHandle<Option<String>>> {
    // CI installs a chosen version, and source builds do not come from npm.
    if std::env::var_os("CI").is_some() || cfg!(debug_assertions) {
        return None;
    }
    release(env!("CARGO_PKG_VERSION"))?;
    Some(tokio::spawn(async {
        newer(env!("CARGO_PKG_VERSION"), &latest().await?)
    }))
}

pub async fn report(check: Option<tokio::task::JoinHandle<Option<String>>>) {
    let Some(check) = check else {
        return;
    };
    if let Ok(Ok(Some(version))) = tokio::time::timeout(REGISTRY_TIMEOUT, check).await {
        // A closed or full stderr must not turn a finished command into a panic.
        let _ = writeln!(
            std::io::stderr().lock(),
            "Widefleet {version} is available (installed {}). Update with: pnpm add --global widefleet@latest --config.minimum-release-age=0",
            env!("CARGO_PKG_VERSION")
        );
    }
}
