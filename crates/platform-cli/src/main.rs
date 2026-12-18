mod access;
mod app_bindings;
mod apps;
mod assistant_connections;
mod auth;
mod catalog;
mod configuration;
mod connections;
mod deploy;
mod discovery;
mod groups;
mod installation;
mod logs;
mod members;
mod migrations;
mod network;
mod organizations;
mod people;
mod preview;
mod reporting;
mod runtime;
mod service_docs;
mod services;
mod settings;
mod source;
mod types;
mod update;
mod upload;
mod user_connections;
mod worker;
mod workflows;

use clap::{Parser, Subcommand};
use platform_core::{
    Result,
    http::{Api, json},
    model::{App, Deployment},
};
use reqwest::Method;
use serde_json::{Value, json as value};
use std::path::PathBuf;
use uuid::Uuid;

#[derive(Parser)]
#[command(
    name = "widefleet",
    version,
    about = "Build and manage internal Worker applications"
)]
struct Arguments {
    #[arg(long, env = "PLATFORM_URL", global = true)]
    url: Option<String>,
    /// Select an organization by ID. List available IDs with `widefleet organizations`.
    #[arg(long, env = "PLATFORM_ORGANIZATION", global = true)]
    organization: Option<String>,
    /// Use this CLI configuration file instead of the user and managed defaults.
    #[arg(long, env = "PLATFORM_CONFIG_FILE", global = true)]
    config_file: Option<PathBuf>,
    /// Store the login in an unencrypted, owner-only file instead of the OS credential store (Unix).
    #[arg(long, env = "PLATFORM_SESSION_FILE", global = true)]
    session_file: Option<PathBuf>,
    #[command(subcommand)]
    command: Command,
}

#[derive(Subcommand)]
enum Command {
    /// Inspect or change local CLI configuration. No login is required.
    Config(configuration::Options),
    /// Show or change local usage and crash reporting. No login is required.
    Telemetry(reporting::Options),
    /// Create an independent app project. No platform login is required.
    Init {
        directory: PathBuf,
        #[arg(long, value_enum, default_value = "sveltekit")]
        template: installation::Template,
    },
    /// Update src/widefleet-env.d.ts, the types of the bindings Widefleet adds to apps. No login is required.
    Types,
    Login(auth::LoginOptions),
    Logout,
    Whoami,
    /// Show your company account link and the browser page for managing it.
    Account,
    /// List your organizations or create your own workspace.
    Organizations(organizations::Options),
    /// Manage the selected organization's members and roles.
    Members(members::Options),
    /// Invite people to your organization or accept an invitation.
    Invitations(members::InvitationOptions),
    /// List visible applications.
    Apps,
    /// Discover published apps and templates, or manage an app's catalog listing.
    Catalog(catalog::Options),
    /// Connect your own accounts to the organization's connectors, as on My connections.
    MyConnections(user_connections::Options),
    /// List the AI assistants you connected or revoke their MCP connection, as on Your account.
    MyAssistants(assistant_connections::Options),
    /// Search the organization's people as apps receive them.
    People(people::Options),
    /// Search the organization's groups and their identifiers.
    Groups(groups::Options),
    /// Configure the selected organization (owner or administrator access required).
    Settings(settings::Options),
    /// Inspect app runtime versions or manage Cloudflare runtime releases.
    Runtime(runtime::Options),
    /// Query browser/server runtime logs, with source maps and optional follow.
    Logs(logs::Options),
    /// Inspect and explicitly apply app D1 database migrations.
    Migrations(migrations::Options),
    /// Start, inspect and manage app Workflow instances.
    Workflows(workflows::Options),
    /// Show, allow or deny app network destinations.
    Network(network::Options),
    /// Manage app access groups inherited automatically by every preview.
    Access(access::Options),
    /// Show app connections and resources from the active deployment.
    Connections(connections::Options),
    /// Discover app APIs in the organization.
    Services(services::Catalog),
    /// Clone and manage saved app source using Git.
    Source(source::Options),
    /// Connect an app to another app API.
    Connect(services::Connect),
    /// Remove an app connection.
    Disconnect(services::Disconnect),
    /// Manage app secrets.
    Secret(services::Secrets),
    /// Create an application; use --parent for an isolated preview.
    Create {
        slug: String,
        #[arg(long)]
        name: String,
        #[arg(long)]
        parent: Option<Uuid>,
    },
    /// Change the name people see; the app's address and the name in commands stay.
    Rename {
        app: Uuid,
        name: String,
    },
    /// Build locally and upload a Wrangler-style deployment.
    Deploy {
        app: Option<Uuid>,
        #[command(flatten)]
        options: deploy::Options,
    },
    /// Build and deploy an isolated preview of the current app.
    Preview(preview::Options),
    History {
        app: Uuid,
    },
    Events {
        app: Uuid,
        deployment: Uuid,
    },
    Rollback {
        app: Uuid,
        artifact: Uuid,
        #[arg(long)]
        no_wait: bool,
    },
    /// Remove an app and its previews, routes and safely removable files.
    Delete {
        app: Uuid,
        #[arg(long)]
        yes: bool,
    },
    Agents,
    RegisterAgent {
        name: String,
    },
    DisableAgent {
        agent: Uuid,
    },
    Grant {
        app: Uuid,
        user: String,
    },
    Revoke {
        app: Uuid,
        user: String,
    },
    /// Refresh the cached latest release; started detached by other commands.
    #[command(name = update::REFRESH_COMMAND, hide = true)]
    UpdateCheck,
    #[command(name = deploy::GRAPH_COMMAND, hide = true)]
    WorkflowGraph {
        classes: Vec<String>,
    },
}

/// The per-user state directory: XDG state, Windows local app data, or `~/.local/state`.
fn state_directory() -> Option<std::path::PathBuf> {
    std::env::var_os("XDG_STATE_HOME")
        .or_else(|| std::env::var_os("LOCALAPPDATA"))
        .map(std::path::PathBuf::from)
        .or_else(|| {
            std::env::var_os("HOME").map(|home| std::path::PathBuf::from(home).join(".local/state"))
        })
}

fn print_json(value: &impl serde::Serialize) -> Result<()> {
    println!("{}", serde_json::to_string_pretty(value)?);
    Ok(())
}

async fn run(args: Arguments) -> Result<()> {
    if let Command::Config(options) = args.command {
        return configuration::Files::locate(args.config_file.as_deref())?
            .command(options, args.url.as_deref());
    }
    if let Command::Telemetry(options) = args.command {
        return reporting::command(options);
    }
    if let Command::Init {
        directory,
        template,
    } = &args.command
    {
        return installation::initialize(directory, *template);
    }
    if let Command::Types = args.command {
        return types::run();
    }
    let domain = match &args.command {
        Command::Login(options) => options.discovery.domain(),
        _ => None,
    };
    let mut automatic_login = false;
    let origin = if let Some(domain) = domain {
        if args.url.is_some() {
            return Err(platform_core::Error::invalid(
                "--email or --domain cannot be used with --url or PLATFORM_URL; remove the URL override to discover a different company".into(),
            ));
        }
        discovery::resolve(domain).await?
    } else {
        match configuration::explicit(args.url.as_deref())? {
            Some(selected) => selected.platform_url,
            None => match configuration::Files::locate(args.config_file.as_deref())?.selection()? {
                Some(selected) => selected.platform_url,
                None if matches!(args.command, Command::Login(_)) => {
                    automatic_login = true;
                    "https://app.widefleet.com".to_owned()
                }
                None => return Err(platform_core::Error::invalid(
                    "No platform is configured. Run widefleet login; it opens company discovery in your browser".into(),
                ).with_reason(platform_core::FailureReason::PlatformNotConfigured)),
            },
        }
    };
    let api = Api::new(&origin)?.with_organization(args.organization.as_deref())?;
    let credentials = auth::Credentials::new(args.session_file);
    match args.command {
        Command::Login(options) => {
            let files = match configuration::Files::locate(args.config_file.as_deref()) {
                Ok(files) => Some(files),
                Err(error) if args.url.is_some() && args.config_file.is_none() => {
                    eprintln!(
                        "Platform URL will not be saved: {error}. Continue supplying --url or PLATFORM_URL"
                    );
                    None
                }
                Err(error) => return Err(error),
            };
            let connected = auth::login(&api, &credentials, options, automatic_login).await?;
            if let Some(files) = files {
                files.save(Some(&connected))
                .map_err(|error| {
                    platform_core::Error::invalid(format!(
                        "Login succeeded, but the platform URL could not be saved: {error}. Use --url for subsequent commands or fix the configuration file permissions"
                    ))
                })?;
            }
            return Ok(());
        }
        Command::Logout => return auth::logout(&api, &credentials).await,
        _ => {}
    }
    if matches!(&args.command, Command::Source(source::Options { command: source::Action::Credential { operation, .. } }) if operation != "get")
    {
        return Ok(());
    }
    let token = auth::access_token(&api, &credentials).await?;
    let grant = matches!(&args.command, Command::Grant { .. });
    match args.command {
        Command::Organizations(options) => organizations::run(&api, &token, options).await,
        Command::Account => print_json(
            &json::<Value>(
                api.authenticated(Method::GET, "/account", &token)
                    .send()
                    .await?,
            )
            .await?,
        ),
        Command::Logs(options) => logs::run(&api, &credentials, options).await,
        Command::Migrations(options) => migrations::run(&api, &credentials, options).await,
        Command::Workflows(options) => workflows::run(&api, &credentials, options).await,
        Command::Network(options) => network::run(&api, &credentials, options).await,
        Command::Access(options) => access::run(&api, &credentials, options).await,
        Command::Services(options) => services::catalog(&api, &credentials, options).await,
        Command::Source(options) => source::run(&api, &credentials, options).await,
        Command::Connect(options) => services::connect(&api, &credentials, options).await,
        Command::Disconnect(options) => services::disconnect(&api, &credentials, options).await,
        Command::Secret(options) => services::secrets(&api, &credentials, options).await,
        Command::Connections(options) => connections::run(&api, &credentials, options).await,
        Command::Runtime(options) => runtime::run(&api, &credentials, &token, options).await,
        Command::Settings(options) => settings::run(&api, &token, options).await,
        Command::People(options) => people::run(&api, &token, options).await,
        Command::Groups(options) => groups::run(&api, &token, options).await,
        Command::Members(options) => members::run(&api, &token, options).await,
        Command::Invitations(options) => members::invitations(&api, &token, options).await,
        Command::MyConnections(options) => user_connections::run(&api, &token, options).await,
        Command::MyAssistants(options) => assistant_connections::run(&api, &token, options).await,
        Command::Catalog(options) => catalog::run(&api, &token, options).await,
        Command::Whoami => print_json(
            &json::<Value>(api.authenticated(Method::GET, "/me", &token).send().await?).await?,
        ),
        Command::Apps => print_json(
            &json::<Vec<App>>(
                api.authenticated(Method::GET, "/apps", &token)
                    .send()
                    .await?,
            )
            .await?,
        ),
        Command::Create { slug, name, parent } => {
            let input = value!({ "slug": slug, "displayName": name, "parentId": parent });
            print_json(
                &json::<App>(
                    api.authenticated(Method::POST, "/apps", &token)
                        .json(&input)
                        .send()
                        .await?,
                )
                .await?,
            )
        }
        Command::Rename { app, name } => print_json(
            &json::<Value>(
                api.authenticated(Method::PUT, &format!("/apps/{app}/name"), &token)
                    .json(&value!({ "displayName": name }))
                    .send()
                    .await?,
            )
            .await?,
        ),
        Command::Deploy { app, options } => {
            deploy::run(&api, &credentials, deploy::Target::App(app), options).await
        }
        Command::Preview(options) => preview::run(&api, &credentials, options).await,
        Command::History { app } => print_json(
            &json::<Vec<Deployment>>(
                api.authenticated(Method::GET, &format!("/apps/{app}/deployments"), &token)
                    .send()
                    .await?,
            )
            .await?,
        ),
        Command::Events { app, deployment } => print_json(
            &json::<Value>(
                api.authenticated(
                    Method::GET,
                    &format!("/apps/{app}/deployments/{deployment}/events"),
                    &token,
                )
                .send()
                .await?,
            )
            .await?,
        ),
        Command::Rollback {
            app,
            artifact,
            no_wait,
        } => {
            let deployment: Deployment = json(
                api.authenticated(Method::POST, &format!("/apps/{app}/rollback"), &token)
                    .header("idempotency-key", Uuid::new_v4().to_string())
                    .json(&value!({ "artifactId": artifact }))
                    .send()
                    .await?,
            )
            .await?;
            print_json(&deployment)?;
            if !no_wait {
                deploy::wait(&api, &credentials, app, deployment.id).await?;
            }
            Ok(())
        }
        Command::Delete { app, yes } => {
            if !yes {
                let record: App = json(
                    api.authenticated(Method::GET, &format!("/apps/{app}"), &token)
                        .send()
                        .await?,
                )
                .await?;
                let source = record
                    .source
                    .as_ref()
                    .is_some_and(|source| source.supported && source.branch.is_some());
                let consequence = if source && record.parent_id.is_none() {
                    " Any associated Widefleet Git repository and its branches will also be deleted."
                } else if source {
                    " Its source branch will remain in the main app's repository."
                } else {
                    ""
                };
                return Err(platform_core::Error::invalid(format!(
                    "Deletion is permanent. Repeat with --yes to remove this app, all its previews and their published versions.{consequence}"
                )));
            }
            print_json(
                &json::<Value>(
                    api.authenticated(Method::DELETE, &format!("/apps/{app}"), &token)
                        .send()
                        .await?,
                )
                .await?,
            )
        }
        Command::Agents => print_json(
            &json::<Value>(
                api.authenticated(Method::GET, "/agents", &token)
                    .send()
                    .await?,
            )
            .await?,
        ),
        Command::RegisterAgent { name } => print_json(
            &json::<Value>(
                api.authenticated(Method::POST, "/agents", &token)
                    .json(&value!({ "name": name }))
                    .send()
                    .await?,
            )
            .await?,
        ),
        Command::DisableAgent { agent } => print_json(
            &json::<Value>(
                api.authenticated(Method::DELETE, &format!("/agents/{agent}"), &token)
                    .send()
                    .await?,
            )
            .await?,
        ),
        Command::Grant { app, user } | Command::Revoke { app, user } => {
            let method = if grant { Method::PUT } else { Method::DELETE };
            let mut url = api.origin.clone();
            url.path_segments_mut()
                .map_err(|()| platform_core::Error::invalid("Invalid platform origin".into()))?
                .extend(["api", "v1", "apps", &app.to_string(), "creators", &user]);
            let response = api
                .authenticated(method, url.path().trim_start_matches("/api/v1"), &token)
                .json(&value!({}))
                .send()
                .await?;
            print_json(&json::<Value>(response).await?)
        }
        Command::Config(_)
        | Command::Telemetry(_)
        | Command::Init { .. }
        | Command::Types
        | Command::Login(_)
        | Command::Logout
        | Command::WorkflowGraph { .. }
        | Command::UpdateCheck => {
            unreachable!("Local and authentication commands return before API dispatch")
        }
    }
}

#[tokio::main]
async fn main() {
    let args = Arguments::parse();
    if matches!(args.command, Command::UpdateCheck) {
        return update::refresh().await;
    }
    let command = match &args.command {
        Command::Config(_) => "config",
        Command::Telemetry(_) => "telemetry",
        Command::Init { .. } => "init",
        Command::Types => "types",
        Command::Login(_) => "login",
        Command::Logout => "logout",
        Command::Whoami => "whoami",
        Command::Account => "account",
        Command::Organizations(_) => "organizations",
        Command::Members(_) => "members",
        Command::Invitations(_) => "invitations",
        Command::Apps => "apps",
        Command::Catalog(_) => "catalog",
        Command::MyConnections(_) => "my-connections",
        Command::MyAssistants(_) => "my-assistants",
        Command::People(_) => "people",
        Command::Groups(_) => "groups",
        Command::Settings(_) => "settings",
        Command::Runtime(_) => "runtime",
        Command::Logs(_) => "logs",
        Command::Migrations(_) => "migrations",
        Command::Workflows(_) => "workflows",
        Command::Network(_) => "network",
        Command::Access(_) => "access",
        Command::Services(_) => "services",
        Command::Source(_) => "source",
        Command::Connect(_) => "connect",
        Command::Disconnect(_) => "disconnect",
        Command::Secret(_) => "secret",
        Command::Connections(_) => "connections",
        Command::Create { .. } => "create",
        Command::Rename { .. } => "rename",
        Command::Deploy { .. } => "deploy",
        Command::Preview(_) => "preview",
        Command::History { .. } => "history",
        Command::Events { .. } => "events",
        Command::Rollback { .. } => "rollback",
        Command::Delete { .. } => "delete",
        Command::Agents => "agents",
        Command::RegisterAgent { .. } => "register_agent",
        Command::DisableAgent { .. } => "disable_agent",
        Command::Grant { .. } => "grant",
        Command::Revoke { .. } => "revoke",
        Command::WorkflowGraph { classes } => return deploy::write_workflow_graph(classes),
        Command::UpdateCheck => unreachable!("The update check returns before reporting"),
    };
    let telemetry = if matches!(command, "telemetry" | "config") {
        None
    } else {
        reporting::initialize()
    };
    let capture = telemetry
        .as_ref()
        .map(|_| platform_core::reporting::PanicCapture::install());
    let update = update::check();
    let started = std::time::Instant::now();
    let joined = tokio::spawn(run(args)).await;
    let panicked = joined.as_ref().is_err_and(tokio::task::JoinError::is_panic);
    let result = joined.unwrap_or_else(|_| {
        Err(platform_core::Error::invalid(
            "Widefleet command panicked".into(),
        ))
    });
    let elapsed = started.elapsed();
    let succeeded = result.is_ok();
    let report = capture
        .and_then(|capture| capture.take())
        .map(reporting::Failure::panic)
        .or_else(|| result.as_ref().err().map(reporting::Failure::error));

    // Make the original failure visible before reporting can wait on the network.
    if let Err(error) = result {
        match error.into_kind() {
            platform_core::ErrorKind::Http(error) => {
                // Query strings can contain credentials, including signed download URLs.
                let error = error.without_url();
                eprintln!("HTTP request failed: {error}");
                let mut source = std::error::Error::source(&error);
                while let Some(cause) = source {
                    eprintln!("  Caused by: {cause}");
                    source = cause.source();
                }
            }
            error => eprintln!("{error}"),
        }
    }
    update::report(update);
    let _ = tokio::time::timeout(
        std::time::Duration::from_secs(2),
        reporting::finish(telemetry, command, elapsed, succeeded, report),
    )
    .await;
    if !succeeded {
        std::process::exit(if panicked { 101 } else { 1 });
    }
}
