use clap::{Args, Subcommand};
use platform_core::{
    Result,
    http::{Api, json},
};
use reqwest::Method;
use serde::{Deserialize, Serialize};

#[derive(Args)]
pub struct Options {
    #[command(subcommand)]
    command: Command,
}

#[derive(Subcommand)]
enum Command {
    /// List or find the organization's groups and their identifiers for app permission checks.
    Search {
        /// Part of a group name; without it, every group is listed.
        query: Option<String>,
        #[arg(long, default_value_t = 20, value_parser = clap::value_parser!(u8).range(1..=50))]
        limit: u8,
        /// Continue with the next page that a previous search reported.
        #[arg(long)]
        cursor: Option<String>,
        /// Return the same structured result for every directory integration.
        #[arg(long)]
        json: bool,
    },
    /// List the people in a group, as apps receive the group in its members' groups.
    Members {
        /// The group's ID, as group search returns it.
        id: String,
        #[arg(long, default_value_t = 25, value_parser = clap::value_parser!(u8).range(1..=100))]
        limit: u8,
        /// Continue with the next page that a previous listing reported.
        #[arg(long)]
        cursor: Option<String>,
        /// Print every attribute apps receive for each person.
        #[arg(long)]
        json: bool,
    },
}

#[derive(Deserialize, Serialize)]
struct Group {
    id: String,
    name: String,
    description: Option<String>,
    source: String,
}

#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
struct SearchResult {
    groups: Vec<Group>,
    cursor: Option<String>,
}

pub async fn run(api: &Api, token: &str, options: Options) -> Result<()> {
    match options.command {
        Command::Members {
            id,
            limit,
            cursor,
            json: json_output,
        } => {
            let later_page = cursor.is_some();
            let mut body = serde_json::json!({ "id": id, "limit": limit });
            if let Some(cursor) = cursor {
                body["cursor"] = cursor.into();
            }
            let page: super::people::Page = json(
                api.authenticated(Method::POST, "/groups/members", token)
                    .json(&body)
                    .send()
                    .await?,
            )
            .await?;
            super::people::print(&page, json_output, "The group has no members.", later_page)
        }
        Command::Search {
            query,
            limit,
            cursor,
            json: json_output,
        } => {
            let mut parameters = vec![("limit", limit.to_string())];
            if let Some(query) = &query {
                parameters.push(("query", query.clone()));
            }
            if let Some(cursor) = cursor {
                parameters.push(("cursor", cursor));
            }
            let result: SearchResult = json(
                api.authenticated(Method::GET, "/groups", token)
                    .query(&parameters)
                    .send()
                    .await?,
            )
            .await?;
            if json_output {
                return super::print_json(&result);
            }
            for group in &result.groups {
                println!("{}\t{}\t{}", group.id, group.name, group.source);
            }
            if result.groups.is_empty() {
                println!("No matching groups.");
            }
            if let Some(cursor) = &result.cursor {
                eprintln!("More groups match. Show the next page with --cursor {cursor}");
            }
            Ok(())
        }
    }
}
