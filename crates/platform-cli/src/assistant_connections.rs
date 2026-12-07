use clap::{Args, Subcommand};
use platform_core::{
    Result,
    http::{Api, json},
};
use reqwest::Method;
use serde_json::Value;

#[derive(Args)]
pub struct Options {
    #[command(subcommand)]
    command: Command,
}

#[derive(Subcommand)]
enum Command {
    /// List the AI assistants you connected to the organization.
    List,
    /// Revoke an AI assistant's MCP connection to the organization.
    Disconnect {
        #[arg(allow_hyphen_values = true)]
        id: String,
    },
}

pub async fn run(api: &Api, token: &str, options: Options) -> Result<()> {
    let request = match options.command {
        Command::List => api.authenticated(Method::GET, "/assistant-connections", token),
        Command::Disconnect { id } => api.authenticated(
            Method::DELETE,
            &format!("/assistant-connections/{id}"),
            token,
        ),
    };
    super::print_json(&json::<Value>(request.send().await?).await?)
}
