use clap::{Args, Subcommand};
use platform_core::{
    Result,
    http::{Api, json},
};
use reqwest::Method;
use serde::{Deserialize, Serialize};
use serde_json::{Map, Value};

#[derive(Args)]
pub struct Options {
    #[command(subcommand)]
    command: Command,
}

#[derive(Subcommand)]
enum Command {
    /// List or find the organization's people as apps receive them through WIDEFLEET_DIRECTORY.
    Search {
        /// Part of a name or email address; without it, everyone is listed.
        query: Option<String>,
        /// Only the people app access admits for this group: its members, in Entra also those of
        /// nested groups. Google Workspace lists them without a query.
        #[arg(long)]
        group: Option<String>,
        #[arg(long, default_value_t = 25, value_parser = clap::value_parser!(u8).range(1..=100))]
        limit: u8,
        /// Continue with the next page that a previous search reported.
        #[arg(long)]
        cursor: Option<String>,
        /// Print every attribute apps receive for each person.
        #[arg(long)]
        json: bool,
    },
}

// A person keeps every attribute the directory returns, so --json shows what apps receive.
#[derive(Deserialize, Serialize)]
struct Person {
    id: String,
    name: String,
    email: Option<String>,
    #[serde(flatten)]
    attributes: Map<String, Value>,
}

// The result keeps every field the directory returns, such as the total, for --json.
#[derive(Deserialize, Serialize)]
struct SearchResult {
    people: Vec<Person>,
    cursor: Option<String>,
    #[serde(flatten)]
    details: Map<String, Value>,
}

pub async fn run(api: &Api, token: &str, options: Options) -> Result<()> {
    match options.command {
        Command::Search {
            query,
            group,
            limit,
            cursor,
            json: json_output,
        } => {
            let mut parameters = vec![("limit", limit.to_string())];
            if let Some(query) = &query {
                parameters.push(("query", query.clone()));
            }
            if let Some(group) = group {
                parameters.push(("group", group));
            }
            if let Some(cursor) = cursor {
                parameters.push(("cursor", cursor));
            }
            let result: SearchResult = json(
                api.authenticated(Method::GET, "/people", token)
                    .query(&parameters)
                    .send()
                    .await?,
            )
            .await?;
            if json_output {
                return super::print_json(&result);
            }
            for person in &result.people {
                println!(
                    "{}\t{}\t{}",
                    person.id,
                    person.name,
                    person.email.as_deref().unwrap_or("")
                );
            }
            if result.people.is_empty() {
                println!("No matching people.");
            }
            if let Some(cursor) = &result.cursor {
                eprintln!("More people match. Show the next page with --cursor {cursor}");
            }
            Ok(())
        }
    }
}
