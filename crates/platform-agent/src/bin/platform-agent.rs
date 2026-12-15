use clap::Parser;

#[tokio::main]
async fn main() {
    if let Err(error) = platform_agent::agent(platform_agent::Configuration::parse()).await {
        tracing::error!(%error, "Agent stopped");
        std::process::exit(1);
    }
}
