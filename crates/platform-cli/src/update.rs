// Tells people and coding agents when a newer stable CLI is published, with
// the install command that also works within pnpm's minimumReleaseAge window.
// Like Vite+, a stale answer is refreshed by a detached `widefleet` process,
// so no command waits for the registry and short commands still refresh it.
use serde::{Deserialize, Serialize};
use std::{
    io::Write,
    path::PathBuf,
    process::Stdio,
    time::{Duration, SystemTime, UNIX_EPOCH},
};

#[cfg(test)]
mod tests;

/// The hidden command that the detached process runs.
pub const REFRESH_COMMAND: &str = "update-check";
const REGISTRY: &str = "https://registry.npmjs.org/widefleet/latest";
const CHECK_INTERVAL: Duration = Duration::from_secs(60 * 60);
const REGISTRY_TIMEOUT: Duration = Duration::from_secs(10);

#[derive(Serialize, Deserialize)]
struct Cache {
    checked_at: u64,
    /// The registry's answer; absent until a check has succeeded.
    latest: Option<String>,
}

#[derive(Deserialize)]
struct Manifest {
    version: String,
}

fn path() -> Option<PathBuf> {
    // A relative state directory would put the cache into the current project.
    let directory = crate::state_directory().filter(|directory| directory.is_absolute())?;
    Some(directory.join("widefleet/update.json"))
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

fn read() -> Option<Cache> {
    serde_json::from_slice(&std::fs::read(path()?).ok()?).ok()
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

/// Runs in the detached process started by [`check`].
pub async fn refresh() {
    let cached = read();
    if cached.as_ref().is_some_and(|cache| fresh(cache, now())) {
        return;
    }
    // Record the attempt first: commands started while the registry is slow
    // or unreachable must not each start another check.
    let latest = cached.and_then(|cache| cache.latest);
    if save(&Cache {
        checked_at: now(),
        latest: latest.clone(),
    })
    .is_none()
    {
        return;
    }
    if let Some(version) = fetch().await {
        save(&Cache {
            checked_at: now(),
            latest: Some(version),
        });
    }
}

async fn fetch() -> Option<String> {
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
    Some(manifest.version)
}

fn start_refresh() {
    let Ok(executable) = std::env::current_exe() else {
        return;
    };
    let mut command = std::process::Command::new(executable);
    command
        .arg(REFRESH_COMMAND)
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null());
    // Its own process group keeps Ctrl+C in the terminal from stopping it.
    #[cfg(unix)]
    {
        use std::os::unix::process::CommandExt;
        command.process_group(0);
    }
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        const CREATE_NEW_PROCESS_GROUP: u32 = 0x0000_0200;
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        command.creation_flags(CREATE_NEW_PROCESS_GROUP | CREATE_NO_WINDOW);
    }
    let _ = command.spawn();
}

/// The newer release known from an earlier check. A missing or outdated
/// answer starts a detached refresh for later commands.
pub fn check() -> Option<String> {
    if std::env::var_os("CI").is_some() || std::env::var_os("NO_UPDATE_NOTIFIER").is_some() {
        return None;
    }
    release(env!("CARGO_PKG_VERSION"))?;
    path()?;
    let cached = read();
    if !cached.as_ref().is_some_and(|cache| fresh(cache, now())) {
        start_refresh();
    }
    newer(env!("CARGO_PKG_VERSION"), &cached?.latest?)
}

pub fn report(version: Option<String>) {
    if let Some(version) = version {
        // A closed or full stderr must not turn a finished command into a panic.
        let _ = writeln!(
            std::io::stderr().lock(),
            "Widefleet {version} is available (installed {}). Update with: pnpm add --global widefleet@latest --config.minimum-release-age=0",
            env!("CARGO_PKG_VERSION")
        );
    }
}
