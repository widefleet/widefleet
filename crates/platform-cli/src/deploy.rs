use crate::{auth, installation, preview, source, upload};
use clap::Args;
use ignore::gitignore::{Gitignore, GitignoreBuilder};
use platform_core::{
    Error, FailureReason, Result, asset_hash,
    http::{Api, json},
    model::{
        App, Asset, AssetManifest, Binding, DebugMetadata, Deployment, ModuleType, QueueConsumer,
        UploadSession, WorkerAssets, WorkerMetadata,
    },
};
use reqwest::Method;
use serde::Deserialize;
use serde_json::json as value;
use std::{
    collections::{BTreeMap, BTreeSet},
    path::{Path, PathBuf},
    process::Stdio,
    time::Duration,
};
use tokio::process::Command;
use uuid::Uuid;

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Configuration {
    #[serde(rename = "$schema")]
    _schema: Option<String>,
    name: Option<String>,
    #[serde(flatten)]
    worker: crate::worker::Configuration,
    assets: Option<Assets>,
    #[serde(default)]
    triggers: Triggers,
    #[serde(default)]
    queues: Queues,
    #[serde(default)]
    workflows: Vec<Workflow>,
    #[serde(rename = "no_bundle")]
    _no_bundle: Option<bool>,
    #[serde(default)]
    secrets: Secrets,
}

#[derive(Default, Deserialize)]
#[serde(deny_unknown_fields)]
struct Secrets {
    #[serde(default)]
    required: Vec<String>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Assets {
    directory: PathBuf,
    binding: String,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Workflow {
    binding: String,
    name: String,
    class_name: String,
    schedules: Option<Schedules>,
}

/// Wrangler accepts one cron expression or a list.
#[derive(Deserialize)]
#[serde(untagged)]
enum Schedules {
    One(String),
    Many(Vec<String>),
}

fn workflow_binding(workflow: Workflow) -> Binding {
    Binding::Workflow {
        name: workflow.binding,
        workflow_name: workflow.name,
        class_name: workflow.class_name,
        schedules: match workflow.schedules {
            None => Vec::new(),
            Some(Schedules::One(schedule)) => vec![schedule],
            Some(Schedules::Many(schedules)) => schedules,
        },
    }
}

#[derive(Default, Deserialize)]
#[serde(deny_unknown_fields)]
struct Triggers {
    #[serde(default)]
    crons: Vec<String>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Producer {
    binding: String,
    queue: String,
}

#[derive(Default, Deserialize)]
#[serde(deny_unknown_fields)]
struct Queues {
    #[serde(default)]
    producers: Vec<Producer>,
    #[serde(default)]
    consumers: Vec<QueueConsumer>,
}

struct AssetFiles {
    source_maps: BTreeMap<String, PathBuf>,
    manifest: AssetManifest,
    files: BTreeMap<String, PathBuf>,
    /// Rendered app icons by hash, uploaded like files.
    generated: BTreeMap<String, Vec<u8>>,
}

#[derive(Args)]
#[group(id = "deployment")]
pub struct Options {
    #[arg(long, default_value = "wrangler.jsonc")]
    pub config: PathBuf,
    /// Deploy without saving source to Widefleet Git.
    #[arg(long, conflicts_with_all = ["source_branch", "allow_branch_mismatch"])]
    pub(crate) no_source: bool,
    /// Identify a Git preview branch in a detached CI checkout.
    #[arg(long)]
    pub(crate) source_branch: Option<String>,
    /// Confirm deploying the main app from a different local Git branch (or detached HEAD).
    #[arg(long)]
    allow_branch_mismatch: bool,
    #[arg(long)]
    no_wait: bool,
    /// Print the deployment result as JSON, with build and progress logs on stderr.
    #[arg(long)]
    json: bool,
}

pub enum Target {
    App(Option<Uuid>),
    Preview(preview::Target),
}

pub async fn run(
    api: &Api,
    credentials: &auth::Credentials,
    target: Target,
    options: Options,
) -> Result<()> {
    let mut result = publish(api, credentials, target, &options).await?;
    eprintln!("Deployment ID: {}", result.deployment.id);
    if !options.no_wait {
        result.deployment = wait(
            api,
            credentials,
            result.deployment.app_id,
            result.deployment.id,
        )
        .await?;
    }
    if options.json {
        crate::print_json(&result)?;
    } else {
        println!("Deployment {}", result.deployment.status);
        if result.deployment.status == "succeeded"
            && let Some(url) = &result.url
        {
            println!("{url}");
        }
        if let Some(requested) = &result.requested_network {
            crate::network::print_requested(api, result.deployment.app_id, requested);
        }
    }
    Ok(())
}

fn collect_assets(root: &Path) -> Result<AssetFiles> {
    let ignore = AssetIgnore::new(root)?;
    let mut pending = vec![root.to_owned()];
    let mut manifest = AssetManifest::new();
    let mut source_maps = BTreeMap::new();
    let mut files = BTreeMap::new();
    let mut total = 0;
    while let Some(directory) = pending.pop() {
        for item in std::fs::read_dir(directory)? {
            let item = item?;
            let kind = item.file_type()?;
            let path = item.path();
            let relative = path
                .strip_prefix(root)
                .map_err(|error| Error::invalid(error.to_string()))?;
            let name = relative
                .to_str()
                .ok_or_else(|| Error::invalid("Asset paths must be UTF-8".into()))?
                .replace('\\', "/");
            if ignore.excludes(&name, kind.is_dir()) {
                continue;
            }
            if kind.is_symlink() {
                return Err(Error::invalid(format!(
                    "Asset symlinks are not supported: {}",
                    path.display()
                )));
            }
            if kind.is_dir() {
                pending.push(path);
                continue;
            }
            if !kind.is_file() {
                return Err(Error::invalid(format!(
                    "Asset is not a regular file: {}",
                    path.display()
                )));
            }
            ignore.check_worker(&name)?;
            let name = format!("/{name}");
            if let Some(generated) = name.strip_suffix(".map") {
                if item.metadata()?.len() > 20 * 1024 * 1024 || source_maps.len() >= 499 {
                    return Err(Error::invalid(
                        "Source maps exceed the deployment limit".into(),
                    ));
                }
                source_maps.insert(generated.to_owned(), path);
                continue;
            }
            if item.metadata()?.len() > 25 * 1024 * 1024 {
                return Err(Error::invalid(format!("Asset exceeds 25 MiB: {name}")));
            }
            let bytes = std::fs::read(&path)?;
            let hash = asset_hash(&name, &bytes);
            if files.insert(hash.clone(), path).is_none() {
                total += bytes.len();
            }
            manifest.insert(
                name,
                Asset {
                    hash,
                    size: bytes.len() as u64,
                },
            );
            if manifest.len() > 10_000 || total > 250 * 1024 * 1024 {
                return Err(Error::invalid(
                    "Asset manifest exceeds the platform limit".into(),
                ));
            }
        }
    }
    let mut assets = AssetFiles {
        manifest,
        files,
        source_maps,
        generated: BTreeMap::new(),
    };
    add_app_icons(&mut assets, |name| {
        !ignore.excludes(name.trim_start_matches('/'), false)
    })?;
    Ok(assets)
}

/// Wrangler's asset upload rules. Framework adapters write `.assetsignore` for them, and
/// developers add their own lines in gitignore syntax.
struct AssetIgnore {
    rules: Gitignore,
    file: bool,
}

impl AssetIgnore {
    fn new(root: &Path) -> Result<Self> {
        let invalid = |error: ignore::Error| Error::invalid(format!(".assetsignore: {error}"));
        let mut builder = GitignoreBuilder::new(root);
        // Wrangler's matcher ignores case.
        builder.case_insensitive(true).map_err(invalid)?;
        for line in ["/.assetsignore", "/_headers", "/_redirects"] {
            builder.add_line(None, line).map_err(invalid)?;
        }
        let path = root.join(".assetsignore");
        let file = match std::fs::symlink_metadata(&path) {
            Ok(metadata) if metadata.is_file() => true,
            Ok(_) => {
                return Err(Error::invalid(
                    ".assetsignore must be a regular file".into(),
                ));
            }
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => false,
            Err(error) => return Err(error.into()),
        };
        if file && let Some(error) = builder.add(&path) {
            return Err(invalid(error));
        }
        Ok(Self {
            rules: builder.build().map_err(invalid)?,
            file,
        })
    }

    /// Whether the upload leaves out this path relative to the asset directory. The
    /// runtime reads the root `_headers` and `_redirects` from the manifest as rules and
    /// never serves them, as Wrangler reads them as configuration.
    fn excludes(&self, name: &str, directory: bool) -> bool {
        (directory || !matches!(name, "_headers" | "_redirects"))
            && self.rules.matched(name, directory).is_ignore()
    }

    /// Like Wrangler, refuse to publish a Pages worker, or a copy such as `_worker.js.bak`,
    /// unless `.assetsignore` exists and therefore states which files are meant to be public.
    fn check_worker(&self, name: &str) -> Result<()> {
        if !self.file && name.starts_with("_worker.js") {
            return Err(Error::invalid(
                "Refusing to publish _worker.js as a static asset because it could expose server code. Remove it, or add a .assetsignore file that lists _worker.js; an empty .assetsignore publishes it".into(),
            ));
        }
        Ok(())
    }
}

/// Home screens need PNG icons; an app that ships only its SVG icon gets them rendered.
fn add_app_icons(assets: &mut AssetFiles, allowed: impl Fn(&str) -> bool) -> Result<()> {
    let Some(path) = assets
        .manifest
        .get(platform_app_icons::SOURCE)
        .and_then(|source| assets.files.get(&source.hash))
    else {
        return Ok(());
    };
    if !platform_app_icons::wanted(|name| assets.manifest.contains_key(name)) {
        return Ok(());
    }
    let svg = std::fs::read(path)?;
    let mut rendered = Vec::new();
    for (name, size, opaque) in platform_app_icons::ICONS {
        match platform_app_icons::render(&svg, size, opaque) {
            Ok(png) => rendered.push((name, png)),
            Err(error) => {
                eprintln!("App icons were not generated: {error}");
                return Ok(());
            }
        }
    }
    for (name, png) in rendered {
        if !allowed(name) {
            continue;
        }
        let hash = asset_hash(name, &png);
        assets.manifest.insert(
            name.to_owned(),
            Asset {
                hash: hash.clone(),
                size: png.len() as u64,
            },
        );
        assets.generated.insert(hash, png);
    }
    Ok(())
}

/// Whether package.json declares a `build` script, or `None` without package.json.
fn declares_build_script(project: &Path) -> Result<Option<bool>> {
    let bytes = match std::fs::read(project.join("package.json")) {
        Ok(bytes) => bytes,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok(None),
        Err(error) => return Err(error.into()),
    };
    // pnpm accepts a byte order mark, so the CLI does as well.
    let text = bytes.strip_prefix(b"\xEF\xBB\xBF").unwrap_or(&bytes);
    let manifest: serde_json::Value = serde_json::from_slice(text)
        .map_err(|error| Error::invalid(format!("Invalid package.json: {error}")))?;
    // Only the presence of `build` matters; pnpm validates the scripts themselves.
    Ok(Some(manifest.pointer("/scripts/build").is_some()))
}

async fn local_command(project: &Path, arguments: &[&str]) -> Result<()> {
    let status = Command::new(if cfg!(windows) { "pnpm.cmd" } else { "pnpm" })
        .args(arguments)
        .current_dir(project)
        .stdout(Stdio::from(std::io::stderr()))
        .status()
        .await?;
    if !status.success() {
        return Err(Error::invalid(format!(
            "Local command failed: pnpm {}",
            arguments.join(" ")
        )));
    }
    Ok(())
}

#[derive(serde::Serialize)]
pub struct DeploymentResult {
    #[serde(flatten)]
    pub deployment: Deployment,
    pub url: Option<String>,
    pub source: Option<platform_core::model::SourceRevision>,
    /// Declared origins the app is not allowed to reach yet.
    #[serde(rename = "requestedNetwork", skip_serializing_if = "Option::is_none")]
    pub requested_network: Option<platform_core::model::NetworkPolicy>,
}

async fn publish(
    api: &Api,
    credentials: &auth::Credentials,
    target: Target,
    options: &Options,
) -> Result<DeploymentResult> {
    let config_path = options.config.canonicalize()?;
    let project = config_path
        .parent()
        .ok_or_else(|| Error::invalid("Configuration has no parent directory".into()))?;
    let configuration_text = std::fs::read_to_string(&config_path)?;
    let configuration: Configuration = jsonc_parser::parse_to_serde_value(
        &configuration_text,
        &jsonc_parser::ParseOptions {
            allow_comments: true,
            allow_trailing_commas: true,
            allow_loose_object_property_names: false,
            allow_missing_commas: false,
            allow_single_quoted_strings: false,
            allow_hexadecimal_numbers: false,
            allow_unary_plus_numbers: false,
            allow_bare_decimal_point_numbers: false,
            allow_non_finite_numbers: false,
            allow_extended_string_escapes: false,
        },
    )
    .map_err(|error| {
        Error::invalid(format!(
            "Invalid or unsupported Wrangler configuration: {error}"
        ))
    })?;
    if configuration
        .worker
        .compatibility_flags
        .iter()
        .any(|flag| !matches!(flag.as_str(), "nodejs_als" | "nodejs_compat"))
    {
        return Err(Error::invalid(
            "Supported compatibility flags are nodejs_als and nodejs_compat".into(),
        ));
    }
    if configuration
        .worker
        .compatibility_flags
        .iter()
        .collect::<BTreeSet<_>>()
        .len()
        != configuration.worker.compatibility_flags.len()
    {
        return Err(Error::invalid("Compatibility flags must be unique".into()));
    }
    check_required_secrets(&configuration)?;
    if matches!(target, Target::App(None)) {
        let name = configuration.name.as_deref().unwrap_or_default();
        if name.is_empty()
            || name.len() > 48
            || matches!(name, "auth" | "mcp")
            || !name.starts_with(|character: char| character.is_ascii_lowercase())
            || !name.ends_with(|character: char| character.is_ascii_alphanumeric())
            || !name.chars().all(|character| {
                character.is_ascii_lowercase() || character.is_ascii_digit() || character == '-'
            })
        {
            return Err(Error::invalid("Set a valid name in the Wrangler configuration: 1-48 lowercase letters, digits or hyphens, starting with a letter and ending with a letter or digit; auth and mcp are reserved".into()).with_reason(FailureReason::InvalidAppName));
        }
        eprintln!("Target: {} on {}", name, api.origin_text());
    }
    let bundler = installation::bundler().await?;
    let source_supported = if options.no_source {
        false
    } else {
        match &target {
            Target::App(app) => {
                let target = app.map_or_else(
                    || value!({ "slug": configuration.name }),
                    |app| value!({ "appId": app }),
                );
                source::confirm_deployment_branch(
                    api,
                    credentials,
                    project,
                    &target,
                    options.source_branch.as_deref(),
                    options.allow_branch_mismatch,
                )
                .await?
            }
            Target::Preview(preview) => preview.source_branch.is_some(),
        }
    };
    let source_tree = if source_supported {
        let tree = source::snapshot(project).await?;
        // The target lookup needs the app name before snapshotting. Ensure the
        // configuration used by the build is still the one included in that snapshot.
        if std::fs::read_to_string(&config_path)? != configuration_text {
            return Err(Error::invalid(
                "Project files changed before the build. Retry the deployment".into(),
            ));
        }
        Some(tree)
    } else {
        None
    };
    match declares_build_script(project)? {
        Some(true) => local_command(project, &["run", "build"]).await?,
        Some(false) => {
            eprintln!("No build script in package.json; bundling the Worker entry as is.")
        }
        None => {}
    }
    let temporary = tempfile::tempdir_in(project)?;
    let entry = project.join(&configuration.worker.main).canonicalize()?;
    if !entry.starts_with(project) {
        return Err(Error::invalid(
            "Worker entry must be inside the app project".into(),
        ));
    }
    let node_compat = node_compatibility(
        &configuration.worker.compatibility_date,
        &configuration.worker.compatibility_flags,
    );
    let bundled = bundle(&bundler, project, &entry, temporary.path(), node_compat).await?;
    // Service entrypoints are module exports, as in Cloudflare Workers. Workflow
    // classes use their standard declarations and are not RPC service entrypoints.
    let web =
        configuration.assets.is_some() || bundled.exports.iter().any(|name| name == "default");
    let entrypoints: Vec<String> = bundled
        .exports
        .into_iter()
        .filter(|name| {
            !configuration
                .workflows
                .iter()
                .any(|workflow| workflow.class_name == *name)
        })
        .collect();
    let service_documentation =
        crate::service_docs::extract(project, temporary.path(), &entrypoints).await?;
    let worker = bundled.source;
    if worker.len() > 20 * 1024 * 1024 {
        return Err(Error::invalid("Worker exceeds 20 MiB".into()));
    }
    let assets_root = configuration
        .assets
        .as_ref()
        .map(|assets| project.join(&assets.directory).canonicalize())
        .transpose()?;
    if assets_root
        .as_ref()
        .is_some_and(|root| !root.starts_with(project))
    {
        return Err(Error::invalid(
            "Assets must be inside the app project".into(),
        ));
    }
    let assets = match &assets_root {
        // Rendering app icons takes CPU time that HTTP progress must not wait for.
        Some(root) => {
            let root = root.clone();
            tokio::task::spawn_blocking(move || collect_assets(&root))
                .await
                .unwrap_or_else(|error| std::panic::resume_unwind(error.into_panic()))?
        }
        None => AssetFiles {
            source_maps: BTreeMap::new(),
            manifest: BTreeMap::new(),
            files: BTreeMap::new(),
            generated: BTreeMap::new(),
        },
    };
    let mut map_files = assets.source_maps.clone();
    map_files.insert("worker.js".into(), temporary.path().join("worker.js.map"));
    let SourceMaps {
        source_maps,
        uploads: map_uploads,
    } = collect_source_maps(worker.len(), map_files)?;
    let build_id = match &assets_root {
        Some(root) => build_version(root)?,
        None => platform_core::sha256(&serde_json::to_vec(&(
            platform_core::sha256(&worker),
            &source_maps,
        ))?),
    };
    temporary.close()?;
    let app = match target {
        Target::Preview(preview) => preview.resolve(api, credentials).await?,
        Target::App(Some(app)) => app,
        Target::App(None) => {
            let name = configuration.name.as_deref().ok_or_else(|| {
                Error::invalid("Set name in the Wrangler configuration before deploying".into())
                    .with_reason(FailureReason::AppNameMissing)
            })?;
            let token = auth::access_token(api, credentials).await?;
            let mut url = api.origin.clone();
            url.path_segments_mut()
                .map_err(|()| Error::invalid("Invalid platform origin".into()))?
                .extend(["api", "v1", "apps", "by-name", name]);
            let response = api
                .authenticated(
                    Method::PUT,
                    url.path().trim_start_matches("/api/v1"),
                    &token,
                )
                .json(&value!({}))
                .send()
                .await?;
            if response.status() == reqwest::StatusCode::NOT_FOUND {
                return Err(Error::invalid("The app is not accessible, or the management server does not support deployment by name. Check your app permissions and update the server to 0.1.5 or newer".into()));
            }
            let resolved: App = json(response).await?;
            eprintln!(
                "Deploying {} ({}) on {}",
                resolved.slug,
                resolved.id,
                api.origin_text()
            );
            resolved.id
        }
    };
    let saved = if let Some(source_tree) = source_tree {
        source::save(
            api,
            credentials,
            app,
            project,
            options.source_branch.as_deref(),
            &source_tree,
        )
        .await?
    } else {
        None
    };
    let token = auth::access_token(api, credentials).await?;
    let session: UploadSession = json(
        api.authenticated(
            Method::POST,
            &format!("/apps/{app}/assets-upload-session"),
            &token,
        )
        .json(&value!({ "manifest": assets.manifest }))
        .send()
        .await?,
    )
    .await?;
    let app_url = session.url.ok_or_else(|| {
        Error::invalid("The management server does not provide app URLs in upload sessions. Upgrade the server before deploying with this CLI".into())
    })?;
    for hash in &session.missing {
        let bytes = match (assets.files.get(hash), assets.generated.get(hash)) {
            (Some(path), _) => std::fs::read(path)?,
            (None, Some(bytes)) => bytes.clone(),
            (None, None) => {
                return Err(Error::invalid(
                    "Server requested an asset outside the manifest".into(),
                )
                .with_reason(FailureReason::AssetManifestMismatch));
            }
        };
        let token = auth::access_token(api, credentials).await?;
        let _: serde_json::Value = json(
            api.authenticated(
                Method::PUT,
                &format!("/apps/{app}/assets/{}/{hash}", session.id),
                &token,
            )
            .header("content-type", "application/octet-stream")
            .body(bytes)
            .send()
            .await?,
        )
        .await?;
    }
    let mut worker_metadata = configuration.worker.metadata(
        "worker.js".into(),
        DebugMetadata {
            build_id,
            source_maps,
        },
    );
    let bindings = &mut worker_metadata.bindings;
    bindings.extend(
        configuration
            .queues
            .producers
            .into_iter()
            .map(|producer| Binding::Queue {
                name: producer.binding,
                queue: producer.queue,
            }),
    );
    bindings.extend(configuration.workflows.into_iter().map(workflow_binding));
    let metadata = WorkerMetadata {
        web: Some(web),
        entrypoints,
        source: saved,
        network: declaration(project)?.network,
        crons: configuration.triggers.crons,
        queue_consumers: configuration.queues.consumers,
        required_secrets: configuration.secrets.required,
        worker: worker_metadata,
        assets: WorkerAssets {
            upload_session: session.id,
            binding: configuration
                .assets
                .map_or_else(|| "ASSETS".into(), |assets| assets.binding),
        },
    };
    let mut modules = vec![("worker.js".into(), ModuleType::Esm, worker)];
    modules.extend(
        map_uploads
            .into_iter()
            .map(|(name, bytes)| (name, ModuleType::Sourcemap, bytes)),
    );
    let deployment = upload::publish(
        api,
        credentials,
        &format!("/apps/{app}/worker"),
        &metadata,
        Some(&service_documentation),
        &modules,
    )
    .await?;
    let requested_network = match metadata.network {
        Some(_) => crate::network::requested(api, credentials, app).await,
        None => None,
    };
    Ok(DeploymentResult {
        deployment,
        url: (metadata.web != Some(false)).then_some(app_url),
        source: metadata.source,
        requested_network,
    })
}

// The control plane validates the deployment again; these checks report a
// mistake before the build.
fn check_required_secrets(configuration: &Configuration) -> Result<()> {
    let required = &configuration.secrets.required;
    // The contract's requiredSecrets in packages/contracts: app secret names
    // and at most appEnvironmentMaxBindings of them.
    if required.len() > 128 {
        return Err(Error::invalid("List at most 128 required secrets".into()));
    }
    if let Some(name) = required.iter().find(|name| {
        name.len() > 64
            || name.starts_with("WIDEFLEET_")
            || name.as_str() == "__proto__"
            || !name
                .starts_with(|character: char| character.is_ascii_alphabetic() || character == '_')
            || !name
                .chars()
                .all(|character| character.is_ascii_alphanumeric() || character == '_')
    }) {
        return Err(Error::invalid(format!(
            "Invalid required secret {name:?}: use up to 64 letters, digits and underscores, starting with a letter or underscore; WIDEFLEET_ names and __proto__ are reserved"
        )));
    }
    if required.iter().collect::<BTreeSet<_>>().len() != required.len() {
        return Err(Error::invalid("Required secrets must be unique".into()));
    }
    let worker = &configuration.worker;
    let bindings: BTreeSet<&str> = worker
        .vars
        .keys()
        .map(String::as_str)
        .chain(worker.binding_names())
        .chain(
            configuration
                .queues
                .producers
                .iter()
                .map(|producer| producer.binding.as_str()),
        )
        .chain(
            configuration
                .workflows
                .iter()
                .map(|workflow| workflow.binding.as_str()),
        )
        // Every deployment has an assets binding, ASSETS by default.
        .chain(std::iter::once(
            configuration
                .assets
                .as_ref()
                .map_or("ASSETS", |assets| assets.binding.as_str()),
        ))
        .collect();
    let taken: Vec<&str> = required
        .iter()
        .map(String::as_str)
        .filter(|name| bindings.contains(name))
        .collect();
    if !taken.is_empty() {
        return Err(Error::invalid(format!(
            "Required secrets cannot use the name of a binding or variable: {}",
            taken.join(", ")
        )));
    }
    Ok(())
}

#[derive(serde::Deserialize)]
#[serde(deny_unknown_fields)]
struct Declaration {
    #[serde(rename = "$schema")]
    _schema: Option<String>,
    network: Option<platform_core::model::NetworkDeclaration>,
}

// widefleet.jsonc beside wrangler.jsonc declares what the app needs from
// Widefleet; Wrangler's configuration stays Cloudflare's format.
fn declaration(project: &Path) -> Result<Declaration> {
    let path = project.join("widefleet.jsonc");
    if !path.exists() {
        return Ok(Declaration {
            _schema: None,
            network: None,
        });
    }
    jsonc_parser::parse_to_serde_value(
        &std::fs::read_to_string(&path)?,
        &jsonc_parser::ParseOptions {
            allow_comments: true,
            allow_trailing_commas: true,
            ..Default::default()
        },
    )
    .map_err(|error| Error::invalid(format!("Invalid widefleet.jsonc: {error}")))
}

pub(crate) struct SourceMaps {
    pub source_maps: BTreeMap<String, String>,
    pub uploads: BTreeMap<String, Vec<u8>>,
}

pub(crate) fn collect_source_maps(
    worker_size: usize,
    map_files: impl IntoIterator<Item = (String, PathBuf)>,
) -> Result<SourceMaps> {
    let mut source_maps = BTreeMap::new();
    let mut map_uploads = BTreeMap::new();
    let mut upload_size = worker_size;
    for (generated, path) in map_files {
        let bytes = std::fs::read(path)?;
        upload_size += bytes.len();
        if bytes.len() > 20 * 1024 * 1024 || upload_size > 95 * 1024 * 1024 {
            return Err(Error::invalid(
                "Worker and source maps exceed the deployment limit".into(),
            ));
        }
        let name = format!("map-{}.map", platform_core::sha256(&bytes));
        source_maps.insert(generated, name.clone());
        map_uploads.insert(name, bytes);
    }
    Ok(SourceMaps {
        source_maps,
        uploads: map_uploads,
    })
}

/// Whether the Worker runs with Node.js compatibility. As in Cloudflare Workers, the
/// `nodejs_compat` flag enables it, and compatibility dates from 2026-08-04 enable it
/// by default: https://developers.cloudflare.com/workers/configuration/compatibility-flags/#nodejs-compatibility-flag
fn node_compatibility(date: &str, flags: &[String]) -> bool {
    flags.iter().any(|flag| flag == "nodejs_compat") || date >= "2026-08-04"
}

pub(crate) struct Bundle {
    pub source: Vec<u8>,
    pub exports: Vec<String>,
}

pub(crate) async fn bundle(
    executable: &Path,
    project: &Path,
    entry: &Path,
    output: &Path,
    node_compat: bool,
) -> Result<Bundle> {
    // Canonical Windows paths use the verbatim \\?\ prefix. Mixing those with
    // esbuild's working directory makes source maps contain absolute file URLs.
    let entry = Path::new(".").join(
        entry
            .strip_prefix(project)
            .map_err(|_| Error::invalid("Worker entry must be inside its project".into()))?,
    );
    let relative_output = output
        .strip_prefix(project)
        .map_err(|_| Error::invalid("Worker output must be inside its project".into()))?;
    let mut command = Command::new(executable);
    command
        .arg(entry)
        .args([
            "--bundle",
            "--format=esm",
            "--platform=browser",
            "--target=es2022",
            "--external:cloudflare:workers",
            "--external:cloudflare:workflows",
            "--external:cloudflare:sockets",
            "--external:node:async_hooks",
            "--legal-comments=eof",
            "--log-level=warning",
            "--sourcemap=external",
        ])
        .arg(format!(
            "--outfile={}",
            relative_output.join("worker.js").display()
        ))
        .arg(format!(
            "--metafile={}",
            relative_output.join("metadata.json").display()
        ))
        .current_dir(project)
        .kill_on_drop(true);
    if node_compat {
        // Match celld 0.6.1's builtin resolution, including package subpaths.
        // https://github.com/denoland/celld/blob/v0.6.1/crates/celld/engine_api.rs
        let builtins = [
            "assert",
            "async_hooks",
            "buffer",
            "child_process",
            "cluster",
            "constants",
            "crypto",
            "dgram",
            "diagnostics_channel",
            "dns",
            "events",
            "fs",
            "http",
            "http2",
            "https",
            "inspector",
            "module",
            "net",
            "os",
            "path",
            "perf_hooks",
            "process",
            "punycode",
            "querystring",
            "readline",
            "sqlite",
            "stream",
            "string_decoder",
            "timers",
            "tls",
            "tty",
            "url",
            "util",
            "v8",
            "vm",
            "worker_threads",
            "zlib",
        ];
        // The agent uses no_bundle, so supply the builtin-only CommonJS bridge
        // that celld's own bundler would normally provide. npm code stays bundled.
        let require_builtin = r#"var require = (specifier) => {
  const builtin = globalThis.process.getBuiltinModule(specifier);
  if (builtin !== undefined) return builtin;
  throw Object.assign(new Error(`Cannot find module '${specifier}'`), { code: "MODULE_NOT_FOUND" });
};"#;
        command
            .args(["--external:node:*", "--conditions=workerd,worker,browser"])
            .args(builtins.map(|name| format!("--external:{name}")))
            .arg(format!("--banner:js={require_builtin}"));
    }
    let status = command.status().await?;
    if !status.success() {
        return Err(Error::invalid(
            "Worker bundling failed; see esbuild diagnostics above".into(),
        ));
    }
    // The source map is uploaded privately, separate from runtime code and public assets.
    if std::fs::read_dir(output)?.count() != 3 || !output.join("worker.js.map").is_file() {
        return Err(Error::invalid(
            "Expected one bundled Worker module and its source map; additional output files are unsupported"
                .into(),
        ));
    }
    #[derive(Deserialize)]
    struct Output {
        exports: Option<Vec<String>>,
    }
    #[derive(Deserialize)]
    struct Metadata {
        outputs: BTreeMap<String, Output>,
    }
    let metadata: Metadata = serde_json::from_slice(&std::fs::read(output.join("metadata.json"))?)?;
    let exports = metadata
        .outputs
        .into_iter()
        .find(|(path, _)| path.ends_with("/worker.js") || path == "worker.js")
        .and_then(|(_, output)| output.exports)
        .ok_or_else(|| Error::invalid("Bundled Worker exports are missing".into()))?;
    Ok(Bundle {
        source: std::fs::read(output.join("worker.js"))?,
        exports,
    })
}

pub async fn wait(
    api: &Api,
    credentials: &auth::Credentials,
    app: Uuid,
    deployment: Uuid,
) -> Result<Deployment> {
    tokio::select! {
        // Register the handler before starting the first status request.
        biased;
        signal = tokio::signal::ctrl_c() => {
            signal?;
            Err(Error::invalid("Stopped waiting; the queued deployment continues on the agent".into()).with_reason(FailureReason::DeploymentWaitCancelled))
        }
        result = poll_deployment(api, credentials, app, deployment) => result,
    }
}

async fn poll_deployment(
    api: &Api,
    credentials: &auth::Credentials,
    app: Uuid,
    deployment: Uuid,
) -> Result<Deployment> {
    let mut displayed = BTreeSet::new();
    loop {
        let token = auth::access_token(api, credentials).await?;
        #[derive(Deserialize)]
        struct Event {
            id: u64,
            message: String,
        }
        let events: Vec<Event> = json(
            api.authenticated(
                Method::GET,
                &format!("/apps/{app}/deployments/{deployment}/events"),
                &token,
            )
            .send()
            .await?,
        )
        .await?;
        for event in events {
            if displayed.insert(event.id) {
                eprintln!("{}", event.message);
            }
        }
        let history: Vec<Deployment> = json(
            api.authenticated(Method::GET, &format!("/apps/{app}/deployments"), &token)
                .send()
                .await?,
        )
        .await?;
        let current = history
            .into_iter()
            .find(|item| item.id == deployment)
            .ok_or_else(|| {
                Error::invalid("Deployment no longer appears in history".into())
                    .with_reason(FailureReason::DeploymentMissing)
            })?;
        match current.status.as_str() {
            "succeeded" => return Ok(current),
            "failed" => {
                return Err(Error::invalid(
                    current
                        .message
                        .unwrap_or_else(|| "Deployment failed".into()),
                )
                .with_reason(FailureReason::DeploymentFailed));
            }
            "queued" | "running" => {}
            status => {
                return Err(
                    Error::invalid(format!("Unknown deployment status: {status}"))
                        .with_reason(FailureReason::DeploymentStatusInvalid),
                );
            }
        }
        tokio::time::sleep(Duration::from_secs(2)).await;
    }
}

fn build_version(assets_root: &Path) -> Result<String> {
    // Keep the browser's embedded version across deployments, including old tabs.
    // Existing SvelteKit projects use the framework's original version manifest.
    for name in ["_widefleet/version.json", "_app/version.json"] {
        let path = assets_root.join(name);
        let bytes = match std::fs::read(path) {
            Ok(bytes) => bytes,
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => continue,
            Err(error) => return Err(error.into()),
        };
        #[derive(Deserialize)]
        struct Version {
            version: String,
        }
        let version = serde_json::from_slice::<Version>(&bytes)?.version;
        if version.is_empty() || version.len() > 128 {
            return Err(Error::invalid(
                "Build version must contain 1–128 bytes".into(),
            ));
        }
        return Ok(version);
    }
    Ok(Uuid::new_v4().to_string())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn node_compatibility_follows_the_flag_or_the_compatibility_date() {
        let flag = ["nodejs_compat".to_owned()];
        let als = ["nodejs_als".to_owned()];
        assert!(node_compatibility("2026-08-03", &flag));
        assert!(!node_compatibility("2026-08-03", &als));
        assert!(!node_compatibility("2026-08-03", &[]));
        assert!(node_compatibility("2026-08-04", &[]));
        assert!(node_compatibility("2026-10-01", &als));
    }

    #[test]
    fn widefleet_declarations_are_optional_jsonc_without_unknown_keys() -> Result<()> {
        let directory = tempfile::tempdir()?;
        let root = directory.path();
        assert!(declaration(root)?.network.is_none());
        std::fs::write(
            root.join("widefleet.jsonc"),
            "{\n  // Requested origins\n  \"network\": { \"backend\": [\"https://api.example.test\"], },\n}\n",
        )?;
        let network = declaration(root)?
            .network
            .ok_or_else(|| Error::invalid("Missing network declaration".into()))?;
        assert_eq!(network.backend, ["https://api.example.test"]);
        assert!(network.browser.is_empty());
        std::fs::write(root.join("widefleet.jsonc"), r#"{"networks":{}}"#)?;
        assert!(declaration(root).is_err());
        Ok(())
    }

    #[test]
    fn required_secrets_are_wrangler_names_apart_from_bindings() -> Result<()> {
        let configuration = |secrets: serde_json::Value| -> Result<Configuration> {
            Ok(serde_json::from_value(value!({
                "main": "src/app.ts",
                "compatibility_date": "2026-10-01",
                "vars": { "GREETING": "hi" },
                "d1_databases": [{ "binding": "DB", "database_name": "accounts" }],
                "assets": { "directory": "public", "binding": "ASSETS" },
                "secrets": secrets,
            }))?)
        };
        let declared = configuration(value!({ "required": ["API_KEY", "_TOKEN"] }))?;
        check_required_secrets(&declared)?;
        assert_eq!(declared.secrets.required, ["API_KEY", "_TOKEN"]);
        let empty = configuration(value!({}))?;
        check_required_secrets(&empty)?;
        assert!(empty.secrets.required.is_empty());
        assert!(configuration(value!({ "optional": ["API_KEY"] })).is_err());
        let too_many: Vec<String> = (0..129).map(|index| format!("SECRET_{index}")).collect();
        let at_limit = configuration(value!({ "required": too_many[..128] }))?;
        check_required_secrets(&at_limit)?;
        // Without an assets key, deployments still bind ASSETS.
        let without_assets: Configuration = serde_json::from_value(value!({
            "main": "src/app.ts",
            "compatibility_date": "2026-10-01",
            "secrets": { "required": ["ASSETS"] },
        }))?;
        assert!(check_required_secrets(&without_assets).is_err());
        for (required, message) in [
            (value!(["API_KEY", "API_KEY"]), "unique"),
            (value!(["GREETING", "ASSETS", "DB"]), "GREETING, ASSETS, DB"),
            (value!(["WIDEFLEET_TOKEN"]), "Invalid required secret"),
            (value!(["api-key"]), "Invalid required secret"),
            (value!(["1KEY"]), "Invalid required secret"),
            (value!(["__proto__"]), "Invalid required secret"),
            (value!(too_many), "at most 128"),
        ] {
            let invalid = configuration(value!({ "required": required }))?;
            let error = check_required_secrets(&invalid)
                .err()
                .ok_or_else(|| Error::invalid("Expected an invalid configuration".into()))?;
            assert!(error.to_string().contains(message), "{error}");
        }
        Ok(())
    }

    #[test]
    fn workflow_schedules_accept_one_expression_or_a_list() -> Result<()> {
        let schedules = |schedules: serde_json::Value| -> Result<serde_json::Value> {
            let mut workflow =
                value!({ "binding": "REPORT", "name": "report", "class_name": "Report" });
            if !schedules.is_null() {
                workflow["schedules"] = schedules;
            }
            let workflow: Workflow = serde_json::from_value(workflow)?;
            Ok(serde_json::to_value(workflow_binding(workflow))?)
        };
        assert_eq!(
            schedules(value!("0 7 * * MON"))?["schedules"],
            value!(["0 7 * * MON"])
        );
        assert_eq!(
            schedules(value!(["0 5 * * *", "30 17 * * FRI"]))?["schedules"],
            value!(["0 5 * * *", "30 17 * * FRI"])
        );
        // Without schedules, the metadata stays as before.
        assert!(schedules(value!([]))?.get("schedules").is_none());
        assert!(
            schedules(serde_json::Value::Null)?
                .get("schedules")
                .is_none()
        );
        Ok(())
    }

    #[test]
    fn only_a_declared_build_script_runs_before_bundling() -> Result<()> {
        let directory = tempfile::tempdir()?;
        let root = directory.path();
        assert_eq!(declares_build_script(root)?, None);
        for (manifest, declared) in [
            ("{}", false),
            (r#"{"scripts":null}"#, false),
            (r#"{"scripts":{"check":"tsc"}}"#, false),
            (r#"{"name":"app","scripts":{"build":"vite build"}}"#, true),
            ("\u{feff}{\"scripts\":{\"build\":\"vite build\"}}", true),
            (r#"{"scripts":{"build":"echo hello","other":false}}"#, true),
            (r#"{"scripts":[]}"#, false),
            (r#"{"scripts":false}"#, false),
            (r#"{"scripts":{},"scripts":{"build":"vite build"}}"#, true),
        ] {
            std::fs::write(root.join("package.json"), manifest)?;
            assert_eq!(declares_build_script(root)?, Some(declared), "{manifest}");
        }
        std::fs::write(root.join("package.json"), "{")?;
        let error = declares_build_script(root)
            .err()
            .ok_or_else(|| Error::invalid("Expected an invalid package.json".into()))?;
        assert!(
            error.to_string().contains("Invalid package.json"),
            "{error}"
        );
        Ok(())
    }

    #[test]
    fn build_versions_preserve_framework_metadata_and_reject_invalid_manifests() -> Result<()> {
        let directory = tempfile::tempdir()?;
        let root = directory.path();
        assert!(Uuid::parse_str(&build_version(root)?).is_ok());
        std::fs::create_dir(root.join("_app"))?;
        std::fs::write(
            root.join("_app/version.json"),
            br#"{"version":"svelte-build"}"#,
        )?;
        assert_eq!(build_version(root)?, "svelte-build");
        std::fs::create_dir(root.join("_widefleet"))?;
        let manifest = root.join("_widefleet/version.json");
        std::fs::write(&manifest, br#"{"version":"react-build"}"#)?;
        assert_eq!(build_version(root)?, "react-build");
        for invalid in ["broken", r#"{"version":""}"#, r#"{"version":123}"#] {
            std::fs::write(&manifest, invalid)?;
            assert!(build_version(root).is_err());
        }
        Ok(())
    }

    #[test]
    fn asset_inventory_uses_url_paths_and_deduplicates_by_hash() -> Result<()> {
        let directory = tempfile::tempdir()?;
        std::fs::create_dir(directory.path().join("nested"))?;
        std::fs::write(directory.path().join("one.txt"), b"hello")?;
        std::fs::write(directory.path().join("nested/two.txt"), b"hello")?;
        let assets = collect_assets(directory.path())?;
        assert_eq!(assets.manifest.len(), 2);
        assert_eq!(assets.files.len(), 1);
        assert!(assets.manifest.contains_key("/nested/two.txt"));
        Ok(())
    }

    #[test]
    fn source_maps_never_enter_the_public_asset_manifest() -> Result<()> {
        let directory = tempfile::tempdir()?;
        std::fs::create_dir(directory.path().join("chunks"))?;
        std::fs::write(
            directory.path().join("chunks/app.js"),
            b"throw new Error('fixture');",
        )?;
        std::fs::write(
            directory.path().join("chunks/app.js.map"),
            b"private source content",
        )?;
        let assets = collect_assets(directory.path())?;
        assert_eq!(assets.manifest.len(), 1);
        assert_eq!(assets.files.len(), 1);
        assert!(assets.manifest.contains_key("/chunks/app.js"));
        assert_eq!(assets.source_maps.len(), 1);
        assert!(assets.source_maps.contains_key("/chunks/app.js"));
        Ok(())
    }

    const SVG: &[u8] = br#"<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 4 4"><rect width="4" height="4"/></svg>"#;

    #[test]
    fn asset_inventory_renders_png_icons_from_an_svg_icon() -> Result<()> {
        let directory = tempfile::tempdir()?;
        std::fs::write(directory.path().join("favicon.svg"), SVG)?;
        let assets = collect_assets(directory.path())?;
        for (name, _, _) in platform_app_icons::ICONS {
            let asset = assets
                .manifest
                .get(name)
                .ok_or_else(|| Error::invalid(format!("{name} is missing")))?;
            assert!(assets.generated.contains_key(&asset.hash));
        }

        // An app with a PNG icon of its own keeps it.
        std::fs::write(directory.path().join("favicon.png"), b"png")?;
        let assets = collect_assets(directory.path())?;
        assert!(assets.generated.is_empty());
        assert!(!assets.manifest.contains_key("/apple-touch-icon.png"));
        Ok(())
    }

    fn manifest_names(root: &Path) -> Result<Vec<String>> {
        Ok(collect_assets(root)?.manifest.into_keys().collect())
    }

    #[test]
    fn asset_inventory_applies_the_adapter_ignore_file() -> Result<()> {
        let directory = tempfile::tempdir()?;
        let root = directory.path();
        std::fs::write(root.join("app.js"), b"app")?;
        std::fs::write(root.join("_headers"), b"/app.js\n  X-Fixture: kept")?;
        std::fs::write(root.join("_worker.js"), b"server")?;
        std::fs::write(
            root.join(".assetsignore"),
            b"\n_worker.js\n_routes.json\n_headers\n_redirects",
        )?;
        assert_eq!(manifest_names(root)?, ["/_headers", "/app.js"]);

        // Only the root rule files are kept, not directories of the same name.
        std::fs::remove_file(root.join("_headers"))?;
        std::fs::create_dir(root.join("_headers"))?;
        std::fs::write(root.join("_headers/private.txt"), b"private")?;
        assert_eq!(manifest_names(root)?, ["/app.js"]);
        Ok(())
    }

    #[test]
    fn asset_inventory_leaves_out_what_ignore_rules_name() -> Result<()> {
        let directory = tempfile::tempdir()?;
        let root = directory.path();
        for name in [
            "drafts/keep.txt",
            "drafts/notes.txt",
            "docs/guide.txt",
            "docs/keep.txt",
        ] {
            std::fs::create_dir_all(root.join(name).parent().unwrap_or(root))?;
            std::fs::write(root.join(name), name)?;
        }
        std::fs::write(root.join("app.js"), b"app")?;
        // Ignored source maps never count against the deployment limit.
        for index in 0..600 {
            std::fs::write(root.join(format!("chunk-{index}.js.map")), b"{}")?;
        }
        #[cfg(unix)]
        std::os::unix::fs::symlink("/etc/hosts", root.join("drafts/link"))?;
        std::fs::write(
            root.join(".assetsignore"),
            "\u{feff}DRAFTS/\n!drafts/keep.txt\n*.MAP\ndocs/*.txt\n!docs/keep.txt\n",
        )?;
        let assets = collect_assets(root)?;
        assert!(assets.source_maps.is_empty());
        assert_eq!(
            assets.manifest.into_keys().collect::<Vec<_>>(),
            ["/app.js", "/docs/keep.txt"]
        );
        Ok(())
    }

    #[test]
    fn asset_inventory_generates_no_icons_that_ignore_rules_exclude() -> Result<()> {
        let directory = tempfile::tempdir()?;
        let root = directory.path();
        std::fs::write(root.join("favicon.svg"), SVG)?;
        std::fs::write(root.join(".assetsignore"), b"/apple-touch-icon.png")?;
        let names = manifest_names(root)?;
        assert!(!names.contains(&"/apple-touch-icon.png".to_owned()));
        assert!(names.len() > 1);
        Ok(())
    }

    #[test]
    fn asset_inventory_publishes_a_pages_worker_only_with_an_ignore_file() -> Result<()> {
        let directory = tempfile::tempdir()?;
        let root = directory.path();
        std::fs::create_dir(root.join("_worker.js"))?;
        std::fs::write(root.join("_worker.js/index.js"), b"server")?;
        assert!(collect_assets(root).is_err());
        std::fs::write(root.join(".assetsignore"), b"")?;
        assert_eq!(manifest_names(root)?, ["/_worker.js/index.js"]);
        std::fs::remove_file(root.join(".assetsignore"))?;
        std::fs::remove_dir_all(root.join("_worker.js"))?;
        std::fs::write(root.join("_worker.js.bak"), b"server")?;
        assert!(collect_assets(root).is_err());
        Ok(())
    }

    #[test]
    #[cfg(unix)]
    fn asset_inventory_rejects_symlinks() -> Result<()> {
        let directory = tempfile::tempdir()?;
        std::os::unix::fs::symlink("/etc/hosts", directory.path().join("file.txt"))?;
        assert!(collect_assets(directory.path()).is_err());
        Ok(())
    }
}
