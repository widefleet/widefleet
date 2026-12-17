use clap::Parser;
use std::path::PathBuf;

#[derive(Clone, Parser)]
pub struct Configuration {
    #[arg(long, env = "PLATFORM_URL")]
    pub url: String,
    /// Management origin reachable from fleet containers (defaults to PLATFORM_URL).
    #[arg(long, env = "PLATFORM_RUNTIME_PLATFORM_URL")]
    pub runtime_platform_url: Option<String>,
    #[arg(long, env = "PLATFORM_AGENT_TOKEN", hide_env_values = true)]
    pub token: String,
    #[arg(skip)]
    pub state: PathBuf,
    /// Local runtime metadata and private control sockets.
    #[arg(skip)]
    pub runtime_state: PathBuf,
    #[arg(skip)]
    pub storage: crate::storage::StorageOptions,
    #[arg(long, env = "PLATFORM_AGENT_POLL_SECONDS", default_value_t = 3)]
    pub poll_seconds: u64,
}
