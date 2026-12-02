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

/// A page of people, as people search and group members return it.
#[derive(Deserialize, Serialize)]
pub struct Page {
    people: Vec<Person>,
    cursor: Option<String>,
}

/// Prints a page of people, with every attribute for --json. `empty` is said when the list
/// has no people at all, and a later page ends the list.
pub fn print(page: &Page, json_output: bool, empty: &str, later_page: bool) -> Result<()> {
    if json_output {
        return super::print_json(page);
    }
    for person in &page.people {
        println!(
            "{}\t{}\t{}",
            person.id,
            person.name,
            person.email.as_deref().unwrap_or("")
        );
    }
    // A page can be empty while more people follow.
    if page.people.is_empty() && page.cursor.is_none() {
        println!("{}", if later_page { "No more people." } else { empty });
    }
    if let Some(cursor) = &page.cursor {
        eprintln!("More people follow. Show the next page with --cursor {cursor}");
    }
    Ok(())
}

pub async fn run(api: &Api, token: &str, options: Options) -> Result<()> {
    match options.command {
        Command::Search {
            query,
            limit,
            cursor,
            json: json_output,
        } => {
            let later_page = cursor.is_some();
            let mut parameters = vec![("limit", limit.to_string())];
            if let Some(query) = &query {
                parameters.push(("query", query.clone()));
            }
            if let Some(cursor) = cursor {
                parameters.push(("cursor", cursor));
            }
            let result: Page = json(
                api.authenticated(Method::GET, "/people", token)
                    .query(&parameters)
                    .send()
                    .await?,
            )
            .await?;
            print(&result, json_output, "No matching people.", later_page)
        }
    }
}
