use clap::{Parser, ValueEnum};
use std::path::PathBuf;

#[derive(Clone, Copy, PartialEq, Eq, ValueEnum)]
pub enum TlsMode {
    Provided,
    Cloudflare,
}

#[derive(Clone, Parser)]
#[command(version, about = "Poll and execute App Platform deployment jobs")]
pub struct Configuration {
    #[arg(long, env = "PLATFORM_URL")]
    pub url: String,
    /// Management origin reachable from fleet containers (defaults to PLATFORM_URL).
    #[arg(long, env = "PLATFORM_RUNTIME_PLATFORM_URL")]
    pub runtime_platform_url: Option<String>,
    #[arg(long, env = "PLATFORM_AGENT_TOKEN", hide_env_values = true)]
    pub token: String,
    #[arg(long, env = "PLATFORM_AGENT_STATE", default_value = ".local/agent")]
    pub state: PathBuf,
    /// Local runtime metadata and private control sockets.
    #[arg(long, env = "PLATFORM_RUNTIME_STATE", default_value = "/state")]
    pub runtime_state: PathBuf,
    /// Upstream name used in Traefik routes.
    #[arg(
        long,
        env = "PLATFORM_RUNTIME_CONTAINER",
        default_value = "app-platform-runtime"
    )]
    pub runtime_container: String,
    #[command(flatten)]
    pub storage: crate::storage::StorageOptions,
    /// The ingress routes the entire app domain to the public listener.
    #[arg(
        long,
        env = "PLATFORM_EXTERNAL_ROUTING",
        conflicts_with = "routing_directory"
    )]
    pub external_routing: bool,
    /// Traefik watches this persistent directory independently of the agent.
    #[arg(
        long,
        env = "PLATFORM_ROUTING_DIRECTORY",
        required_unless_present = "external_routing"
    )]
    pub routing_directory: Option<PathBuf>,
    /// Private Traefik HTTPS origin reachable from fleet containers for access-rule verification.
    #[arg(
        long,
        env = "PLATFORM_PROXY_URL",
        default_value = "https://app-platform-proxy:8443"
    )]
    pub proxy_url: String,
    /// Private runtime origin reachable from the agent and Traefik.
    #[arg(
        long,
        env = "PLATFORM_APP_RUNTIME_URL",
        default_value = "http://runtime:8080/"
    )]
    pub app_runtime_url: String,
    #[arg(
        long,
        env = "PLATFORM_RUNTIME_KEY_FILE",
        default_value = "/runtime-config/control-token"
    )]
    pub runtime_key_file: PathBuf,
    /// Match the certificate mode configured for Traefik.
    #[arg(long, env = "TLS_MODE", default_value = "provided")]
    pub tls_mode: TlsMode,
    /// App namespace used to request preview wildcard certificates.
    #[arg(long, env = "APP_DOMAIN", required_if_eq("tls_mode", "cloudflare"))]
    pub app_domain: Option<String>,
    #[arg(long, env = "APP_HTTPS_PORT", default_value_t = 443)]
    pub app_https_port: u16,
    #[arg(long, default_value_t = 3)]
    pub poll_seconds: u64,
    /// Handle at most one job, useful for a local integration test.
    #[arg(long)]
    pub once: bool,
}
