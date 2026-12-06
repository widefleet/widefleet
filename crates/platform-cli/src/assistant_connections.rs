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
        #[arg(value_parser = connection_id, allow_hyphen_values = true)]
        id: String,
    },
}

fn connection_id(value: &str) -> std::result::Result<String, String> {
    if value.len() != 16
        || !value
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || matches!(byte, b'-' | b'_'))
    {
        return Err("Use an ID from `widefleet my-assistants list`".into());
    }
    Ok(value.to_owned())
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
