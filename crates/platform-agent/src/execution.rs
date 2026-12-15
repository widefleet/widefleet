use crate::config::Configuration;
use crate::workerd;
use futures_util::TryStreamExt;
use object_store::{ObjectStore, ObjectStoreExt, PutMode, PutOptions, path::Path as ObjectPath};
use platform_core::{
    Error, Result,
    model::{
        Artifact, Binding, Job, JobKind, Module, ModuleType, PublishedApp, PublishedAppSkills,
        PublishedCapability, PublishedServiceDocumentation, RuntimePackages,
    },
    sha256,
};
use serde_json::{Value, json};
use std::{
    collections::{BTreeMap, BTreeSet},
    path::Path,
    sync::Arc,
};

fn storage_error(error: object_store::Error) -> Error {
    Error::invalid(format!("Fleet storage operation failed: {error}"))
}
fn prefix(job: &Job) -> String {
    format!("organizations/{}", job.organization_id)
}
fn package_key(job: &Job, key: &str) -> String {
    format!("{}/{}/{key}", prefix(job), workerd::PACKAGES)
}

// One-time storage cutover: retired grants must not prevent reading another
// app's publication when preparing the first app-only runtime configuration.
async fn migrate_app_services(store: &Arc<dyn ObjectStore>, root: &str) -> Result<()> {
    let marker = format!("{root}/migrations/app-services-v3.json");
    if read(store, &marker).await?.is_some() {
        return Ok(());
    }
    for prefix in ["hosts/", "versions/"] {
        let objects = store
            .list(Some(&ObjectPath::from(format!("{root}/{prefix}"))))
            .try_collect::<Vec<_>>()
            .await
            .map_err(storage_error)?;
        for object in objects {
            let entry = store.get(&object.location).await.map_err(storage_error)?;
            let version = object_store::UpdateVersion {
                e_tag: entry.meta.e_tag.clone(),
                version: entry.meta.version.clone(),
            };
            let attributes = entry.attributes.clone();
            let mut snapshot: Value =
                serde_json::from_slice(&entry.bytes().await.map_err(storage_error)?)?;
            let legacy = snapshot
                .get("capabilities")
                .and_then(Value::as_object)
                .is_some_and(|grants| {
                    grants
                        .values()
                        .any(|grant| grant.get("connector").is_some())
                });
            if legacy {
                snapshot["capabilities"] = json!({});
                store
                    .put_opts(
                        &object.location,
                        serde_json::to_vec(&snapshot)?.into(),
                        PutOptions {
                            mode: PutMode::Update(version),
                            attributes,
                            ..Default::default()
                        },
                    )
                    .await
                    .map_err(storage_error)?;
            }
        }
    }
    put(store, &marker, b"{}".to_vec()).await
}
fn resource(owner: &str, kind: &str, name: &str) -> String {
    format!(
        "r{}",
        &sha256(format!("{owner}/{kind}/{name}").as_bytes())[..40]
    )
}

fn resource_id(owner: &str, binding: &Binding) -> Option<String> {
    let (kind, logical) = match binding {
        Binding::PlainText { .. } | Binding::Workflow { .. } | Binding::LegacyQueue { .. } => {
            return None;
        }
        Binding::D1 {
            database_name,
            database_id,
            ..
        } => ("d1", database_id.as_ref().unwrap_or(database_name)),
        Binding::R2Bucket { bucket_name, .. } => ("r2", bucket_name),
        Binding::KvNamespace { id, .. } => ("kv", id),
    };
    Some(resource(owner, kind, logical))
}

async fn publish_modules(
    store: &Arc<dyn ObjectStore>,
    job: &Job,
    scope: &str,
    modules: &[Module],
    directory: &Path,
) -> Result<()> {
    for module in modules {
        if matches!(module.kind, ModuleType::Sourcemap) {
            continue;
        }
        let bytes = tokio::fs::read(directory.join(&module.name)).await?;
        if bytes.len() as u64 != module.size || sha256(&bytes) != module.sha256 {
            return Err(Error::invalid(
                "Worker module checksum or size mismatch".into(),
            ));
        }
        let key = ObjectPath::from(package_key(
            job,
            &format!("{scope}/modules/{}", module.sha256),
        ));
        match store
            .put_opts(
                &key,
                bytes.into(),
                PutOptions {
                    mode: PutMode::Create,
                    ..Default::default()
                },
            )
            .await
        {
            Ok(_) | Err(object_store::Error::AlreadyExists { .. }) => {}
            Err(error) => return Err(storage_error(error)),
        }
    }
    Ok(())
}

async fn read(store: &Arc<dyn ObjectStore>, key: &str) -> Result<Option<Vec<u8>>> {
    match store.get(&ObjectPath::from(key)).await {
        Ok(object) => Ok(Some(object.bytes().await.map_err(storage_error)?.to_vec())),
        Err(object_store::Error::NotFound { .. }) => Ok(None),
        Err(error) => Err(storage_error(error)),
    }
}
async fn put(store: &Arc<dyn ObjectStore>, key: &str, bytes: Vec<u8>) -> Result<()> {
    store
        .put(&ObjectPath::from(key), bytes.into())
        .await
        .map_err(storage_error)?;
    Ok(())
}
async fn publish_service_documentation(
    store: &Arc<dyn ObjectStore>,
    root: &str,
    app_id: uuid::Uuid,
    artifact_id: uuid::Uuid,
    documentation: &PublishedServiceDocumentation,
) -> Result<()> {
    if documentation.artifact_id != artifact_id {
        return Err(Error::invalid(
            "Service documentation does not match the app artifact".into(),
        ));
    }
    publish_immutable(
        store,
        &format!("{root}apps/{app_id}/service-documentation/{artifact_id}.json"),
        serde_json::to_vec(&documentation.documentation)?,
        "The immutable service documentation contains different data",
    )
    .await
}

async fn publish_app_skills(
    store: &Arc<dyn ObjectStore>,
    root: &str,
    app_id: uuid::Uuid,
    artifact_id: uuid::Uuid,
    skills: &PublishedAppSkills,
) -> Result<()> {
    if skills.artifact_id != artifact_id {
        return Err(Error::invalid(
            "App skills do not match the app artifact".into(),
        ));
    }
    publish_immutable(
        store,
        &format!("{root}apps/{app_id}/skills/{artifact_id}.json"),
        serde_json::to_vec(&skills.skills)?,
        "The immutable app skills contain different data",
    )
    .await
}

/// Writes an artifact's object once; a retry must carry the same bytes.
async fn publish_immutable(
    store: &Arc<dyn ObjectStore>,
    key: &str,
    bytes: Vec<u8>,
    conflict: &str,
) -> Result<()> {
    let path = ObjectPath::from(key);
    match store
        .put_opts(
            &path,
            bytes.clone().into(),
            PutOptions {
                mode: PutMode::Create,
                ..Default::default()
            },
        )
        .await
    {
        Ok(_) => Ok(()),
        Err(object_store::Error::AlreadyExists { .. }) => {
            if read(store, path.as_ref()).await?.as_deref() == Some(bytes.as_slice()) {
                Ok(())
            } else {
                Err(Error::invalid(conflict.into()))
            }
        }
        Err(error) => Err(storage_error(error)),
    }
}

async fn remove_key(store: &Arc<dyn ObjectStore>, key: &str) -> Result<()> {
    match store.delete(&ObjectPath::from(key)).await {
        Ok(()) | Err(object_store::Error::NotFound { .. }) => Ok(()),
        Err(error) => Err(storage_error(error)),
    }
}

// Only static loaders and releases missing a Workflow capability need to
// inspect pinned versions. Current loaders resolve storage from each snapshot.
async fn retained_workflows<'a>(
    store: &Arc<dyn ObjectStore>,
    job: &Job,
    apps: impl Iterator<Item = &'a PublishedApp>,
) -> Result<Vec<PublishedApp>> {
    let mut retained = Vec::new();
    for app_id in apps.map(|app| app.artifact.app_id).collect::<BTreeSet<_>>() {
        let versions = ObjectPath::from(package_key(job, &format!("workflow-versions/{app_id}/")));
        for object in store
            .list(Some(&versions))
            .try_collect::<Vec<_>>()
            .await
            .map_err(storage_error)?
        {
            if let Some(bytes) = read(store, object.location.as_ref()).await? {
                let version: uuid::Uuid = serde_json::from_slice(&bytes)?;
                let snapshot = read(
                    store,
                    &package_key(job, &format!("versions/{app_id}/{version}.json")),
                )
                .await?
                .ok_or_else(|| Error::invalid("Retained Workflow version is missing".into()))?;
                let app: PublishedApp = serde_json::from_slice(&snapshot)?;
                if app.artifact.app_id != app_id || app.version != version {
                    return Err(Error::invalid(
                        "Retained Workflow version does not match its app".into(),
                    ));
                }
                retained.push(app);
            }
        }
    }
    Ok(retained)
}

pub struct Prepared {
    pub runtime_change: Option<workerd::Deployment>,
    pub token: String,
    pub app: Option<PublishedApp>,
    pub probes: Vec<PublishedApp>,
    packages: RuntimePackages,
}

pub async fn prepare(
    configuration: &Configuration,
    job: &Job,
    artifact: Option<Artifact>,
    packages: &RuntimePackages,
    directory: &Path,
    telemetry: Option<platform_core::model::TelemetryDestination>,
) -> Result<Prepared> {
    if packages.runtime.protocol != 3
        || packages.runtime.auth != 1
        || !crate::runtime::supports(&packages.runtime)
    {
        return Err(Error::invalid(
            "Unsupported runtime installation protocol or engine version".into(),
        ));
    }
    let store = configuration.storage.resolve()?.object_store()?;
    let token = control_token(&store, job).await?;
    migrate_app_services(&store, package_key(job, "").trim_end_matches('/')).await?;
    let mut current = Vec::new();
    let hosts = ObjectPath::from(package_key(job, "hosts/"));
    let objects = store
        .list(Some(&hosts))
        .try_collect::<Vec<_>>()
        .await
        .map_err(storage_error)?;
    for object in objects {
        if let Some(bytes) = read(&store, object.location.as_ref()).await? {
            current.push(serde_json::from_slice::<PublishedApp>(&bytes)?);
        }
    }
    // Each activation attempt gets an immutable snapshot and a fresh worker key.
    let mut candidate = match artifact {
        Some(artifact) => Some(PublishedApp {
            origin: job.origin.clone(),
            display_name: job.display_name.clone(),
            secret_revision: packages
                .app_secrets
                .as_ref()
                .and_then(|value| value["revision"].as_u64())
                .unwrap_or(0),
            organization_id: Some(job.organization_id.clone()),
            artifact,
            version: uuid::Uuid::new_v4(),
            deployment_id: job.deployment_id.unwrap_or(job.id),
            hostname: job.hostname()?.to_owned(),
            native_bindings: BTreeMap::new(),
            capabilities: BTreeMap::new(),
            capability_revision: job
                .capabilities
                .as_ref()
                .map_or(0, |snapshot| snapshot.revision),
            network: job.network.clone().ok_or_else(|| {
                Error::invalid("An app deployment requires a network snapshot".into())
            })?,
            telemetry,
        }),
        None => None,
    };
    if let Some(app) = &mut candidate {
        let owner = app.artifact.app_id.to_string();
        for binding in &app.artifact.metadata.worker.bindings {
            if let Some(id) = resource_id(&owner, binding) {
                app.native_bindings
                    .insert(binding.name().into(), format!("B_{id}"));
            }
        }
        for consumer in &current {
            if consumer.capabilities.values().any(|binding| {
                binding.grant.app == app.artifact.app_id
                    && !app
                        .artifact
                        .metadata
                        .entrypoints
                        .contains(&binding.grant.entrypoint)
            }) {
                return Err(Error::invalid(
                    "Disconnect app services before removing their entrypoints".into(),
                ));
            }
        }
        if let Some(snapshot) = &job.capabilities {
            for (name, grant) in &snapshot.grants {
                let target = current
                    .iter()
                    .find(|target| {
                        target.artifact.app_id == grant.app
                            && target.organization_id.as_deref()
                                == Some(job.organization_id.as_str())
                            && target
                                .artifact
                                .metadata
                                .entrypoints
                                .contains(&grant.entrypoint)
                    })
                    .ok_or_else(|| {
                        Error::invalid(format!("App binding {name} target is unavailable"))
                    })?;
                if name.starts_with("WIDEFLEET_")
                    || name == &app.artifact.metadata.assets.binding
                    || app
                        .artifact
                        .metadata
                        .worker
                        .bindings
                        .iter()
                        .any(|binding| binding.name() == name)
                {
                    return Err(Error::invalid(format!(
                        "App binding {name} is unavailable or collides with another binding"
                    )));
                }
                app.capabilities.insert(
                    name.clone(),
                    PublishedCapability {
                        hostname: target.hostname.clone(),
                        organization_id: job.organization_id.clone(),
                        grant: grant.clone(),
                    },
                );
            }
        }
        publish_modules(
            &store,
            job,
            &format!("apps/{}", app.artifact.app_id),
            &app.artifact.modules,
            directory,
        )
        .await?;
        for (path, entry) in &app.artifact.manifest {
            put(
                &store,
                &package_key(
                    job,
                    &format!("apps/{}/assets/{}", job.app_id()?, entry.hash),
                ),
                tokio::fs::read(directory.join("public").join(path.trim_start_matches('/')))
                    .await?,
            )
            .await?;
        }
    }
    let runtime = &packages.runtime;
    let mut legacy = BTreeMap::<&str, BTreeMap<String, Value>>::new();
    if runtime.celld.is_some() || runtime.workflows != Some(1) || runtime.schedules != Some(1) {
        let retained = retained_workflows(&store, job, current.iter().chain(&candidate)).await?;
        for app in current.iter().chain(&candidate).chain(&retained) {
            let owner = app.artifact.app_id.to_string();
            for binding in &app.artifact.metadata.worker.bindings {
                if let Binding::Workflow { schedules, .. } = binding {
                    if runtime.workflows != Some(1) {
                        return Err(Error::invalid(
                            "This organization requires an app runtime with Workflow protocol 1"
                                .into(),
                        ));
                    }
                    if runtime.schedules != Some(1) && !schedules.is_empty() {
                        return Err(Error::invalid(
                            "Update the app runtime before deploying Workflow schedules".into(),
                        ));
                    }
                }
                if runtime.celld.is_none() {
                    continue;
                }
                let Some(id) = resource_id(&owner, binding) else {
                    continue;
                };
                let native = format!("B_{id}");
                // Stored celld-era loaders still look up each binding directly on env.
                let (field, key) = match binding {
                    Binding::D1 { .. } => ("d1_databases", "database_id"),
                    Binding::R2Bucket { .. } => ("r2_buckets", "bucket_name"),
                    Binding::KvNamespace { .. } => ("kv_namespaces", "id"),
                    _ => continue,
                };
                legacy
                    .entry(field)
                    .or_default()
                    .insert(native.clone(), json!({"binding":native, (key):id}));
            }
        }
    }
    let loader = crate::runtime::loader(&packages.runtime)?;
    let secrets_keys = crate::runtime::secrets_keys(store.as_ref(), &job.organization_id).await?;
    let mut config = crate::runtime::configuration(
        &packages.runtime,
        &token,
        &secrets_keys,
        configuration.app_domain.as_deref(),
        configuration.app_https_port,
    )?;
    for (field, bindings) in legacy {
        config
            .as_object_mut()
            .ok_or_else(|| Error::invalid("Invalid runtime configuration".into()))?
            .entry(field)
            .or_insert_with(|| json!([]))
            .as_array_mut()
            .ok_or_else(|| Error::invalid("Invalid runtime bindings".into()))?
            .extend(bindings.into_values());
    }
    // Bootstrap and migration also publish this pointer. Compare the inputs
    // workerd actually loads, even on the first job after either operation.
    let installed = read(&store, &format!("{}/{}", prefix(job), workerd::CURRENT))
        .await?
        .ok_or_else(|| Error::invalid("Runtime has not been initialized".into()))?;
    let installed: workerd::Deployment = serde_json::from_slice(&installed)?;
    let runtime_change =
        if installed.config != config || installed.loader != sha256(loader.as_bytes()) {
            Some(
                workerd::Deployment::stage(
                    store.as_ref(),
                    &prefix(job),
                    config,
                    loader.as_bytes().to_vec(),
                )
                .await?,
            )
        } else {
            None
        };
    if let Some(app) = &candidate {
        if let Some(documentation) = &packages.service_documentation {
            publish_service_documentation(
                &store,
                &package_key(job, ""),
                app.artifact.app_id,
                app.artifact.id,
                documentation,
            )
            .await?;
        }
        if let Some(skills) = &packages.app_skills {
            publish_app_skills(
                &store,
                &package_key(job, ""),
                app.artifact.app_id,
                app.artifact.id,
                skills,
            )
            .await?;
        }
        put(
            &store,
            &package_key(
                job,
                &format!("versions/{}/{}.json", job.app_id()?, app.version),
            ),
            serde_json::to_vec(app)?,
        )
        .await?;
    }
    // Runtime changes affect every published snapshot, including serving hosts
    // whose management acknowledgment has not arrived yet.
    let probes = match job.kind {
        JobKind::Runtime => current,
        JobKind::Delete | JobKind::Migrations | JobKind::Workflows => Vec::new(),
        JobKind::Deploy | JobKind::Configure => candidate.iter().cloned().collect(),
    };
    Ok(Prepared {
        runtime_change,
        probes,
        token,
        app: candidate,
        packages: RuntimePackages {
            app_secrets: None,
            service_documentation: None,
            app_skills: None,
            ..packages.clone()
        },
    })
}

#[derive(serde::Deserialize)]
struct Pending {
    previous: Option<workerd::Deployment>,
    deployment: Option<workerd::Deployment>,
    validated: bool,
    app: Option<PublishedApp>,
    packages: Option<RuntimePackages>,
}

pub struct Recovery {
    pub reload: bool,
    /// The app whose activation the runtime still has to schedule.
    pub schedule: Option<(uuid::Uuid, String)>,
}

// Leave the journal durable until the caller has reloaded the running node.
// A failure or process exit at any point must repeat this recovery next time.
pub async fn recover(configuration: &Configuration, job: &Job) -> Result<Option<Recovery>> {
    let store = configuration.storage.resolve()?.object_store()?;
    let Some(bytes) = read(&store, &format!("{}/pending.json", prefix(job))).await? else {
        return Ok(None);
    };
    let pending: Pending = serde_json::from_slice(&bytes)?;
    let reload = !pending.validated || pending.deployment.is_some();
    let schedule = pending
        .app
        .as_ref()
        .filter(|_| pending.validated)
        .map(|app| (app.artifact.app_id, app.hostname.clone()));
    let primary = format!("{}/{}", prefix(job), workerd::CURRENT);
    if pending.validated {
        if let Some(deployment) = pending.deployment {
            put(&store, &primary, serde_json::to_vec(&deployment)?).await?;
        }
        if let Some(app) = pending.app {
            if app
                .artifact
                .metadata
                .worker
                .bindings
                .iter()
                .any(|binding| matches!(binding, Binding::Workflow { .. }))
            {
                put(
                    &store,
                    &package_key(
                        job,
                        &format!(
                            "workflow-versions/{}/{}.json",
                            app.artifact.app_id, app.version
                        ),
                    ),
                    serde_json::to_vec(&app.version)?,
                )
                .await?;
            }
            put(
                &store,
                &package_key(job, &format!("hosts/{}.json", app.hostname)),
                serde_json::to_vec(&app)?,
            )
            .await?;
        }
        if let Some(packages) = pending.packages {
            put(
                &store,
                &format!("{}/installed-packages.json", prefix(job)),
                serde_json::to_vec(&packages)?,
            )
            .await?;
        }
    } else if let Some(previous) = pending.previous {
        let bytes = serde_json::to_vec(&previous)?;
        if let Some(name) = &configuration.kubernetes_deployment {
            rollout(&store, job, name, bytes.clone()).await?;
        }
        put(&store, &primary, bytes).await?;
    }
    Ok(Some(Recovery { reload, schedule }))
}

pub async fn finish_recovery(configuration: &Configuration, job: &Job) -> Result<()> {
    remove_key(
        &configuration.storage.resolve()?.object_store()?,
        &format!("{}/pending.json", prefix(job)),
    )
    .await
}

pub async fn migration_database(
    configuration: &Configuration,
    job: &Job,
    request: &platform_core::migrations::Request,
) -> Result<String> {
    let store = configuration.storage.resolve()?.object_store()?;
    let bytes = read(
        &store,
        &package_key(job, &format!("hosts/{}.json", job.hostname()?)),
    )
    .await?
    .ok_or_else(|| Error::invalid("The app has no active runtime deployment".into()))?;
    let app: PublishedApp = serde_json::from_slice(&bytes)?;
    if app.artifact.app_id != job.app_id()? {
        return Err(Error::invalid(
            "The active runtime belongs to another app".into(),
        ));
    }
    let identity = app
        .artifact
        .metadata
        .worker
        .bindings
        .iter()
        .find_map(|binding| match binding {
            Binding::D1 {
                name,
                database_name,
                database_id,
            } if name == &request.database => Some(database_id.as_ref().unwrap_or(database_name)),
            _ => None,
        });
    if identity != Some(&request.database_id) {
        return Err(Error::invalid(
            "The D1 binding changed before the migration ran; check the deployed configuration"
                .into(),
        ));
    }
    Ok(resource(
        &app.artifact.app_id.to_string(),
        "d1",
        &request.database_id,
    ))
}

async fn rollout(
    store: &Arc<dyn ObjectStore>,
    job: &Job,
    name: &str,
    bytes: Vec<u8>,
) -> Result<()> {
    let digest = sha256(&bytes);
    put(
        store,
        &format!("{}/workerd/deployments/{digest}", prefix(job)),
        bytes,
    )
    .await?;
    crate::kubernetes::rollout(name, &digest).await
}

pub async fn commit(configuration: &Configuration, job: &Job, prepared: &Prepared) -> Result<()> {
    let store = configuration.storage.resolve()?.object_store()?;
    let journal = format!("{}/pending.json", prefix(job));
    if let (Some(name), Some(change)) = (
        &configuration.kubernetes_deployment,
        &prepared.runtime_change,
    ) {
        let previous = read(&store, &format!("{}/{}", prefix(job), workerd::CURRENT))
            .await?
            .ok_or_else(|| Error::invalid("Missing active runtime deployment".into()))?;
        let previous: workerd::Deployment = serde_json::from_slice(&previous)?;
        // An interrupted rollout must restore the old ReplicaSet before the next job.
        put(
            &store,
            &journal,
            serde_json::to_vec(&json!({"validated":false,"previous":previous}))?,
        )
        .await?;
        rollout(&store, job, name, serde_json::to_vec(change)?).await?;
    }
    put(
        &store,
        &journal,
        serde_json::to_vec(
            &json!({ "validated": true, "deployment": prepared.runtime_change, "app": prepared.app, "packages": prepared.packages }),
        )?,
    )
    .await
}

pub async fn detach(configuration: &Configuration, job: &Job) -> Result<Option<RuntimePackages>> {
    let store = configuration.storage.resolve()?.object_store()?;
    remove_key(
        &store,
        &package_key(job, &format!("hosts/{}.json", job.hostname()?)),
    )
    .await?;
    // Delete using the installed release, even if a newer requested release failed.
    read(&store, &format!("{}/installed-packages.json", prefix(job)))
        .await?
        .map(|bytes| serde_json::from_slice(&bytes).map_err(Error::from))
        .transpose()
}

pub async fn remove(configuration: &Configuration, job: &Job) -> Result<()> {
    let store = configuration.storage.resolve()?.object_store()?;
    let versions = store
        .list(Some(&ObjectPath::from(package_key(
            job,
            &format!("versions/{}/", job.app_id()?),
        ))))
        .try_collect::<Vec<_>>()
        .await
        .map_err(storage_error)?;
    let mut owned_versions = Vec::new();
    let mut prefixes = BTreeSet::from([
        package_key(job, &format!("apps/{}/", job.app_id()?)),
        package_key(job, &format!("app-secrets/{}/", job.app_id()?)),
        package_key(job, &format!("app-keys/{}/", job.app_id()?)),
        package_key(job, &format!("workflow-versions/{}/", job.app_id()?)),
    ]);
    for object in versions {
        let Some(bytes) = read(&store, object.location.as_ref()).await? else {
            continue;
        };
        let app: PublishedApp = serde_json::from_slice(&bytes)?;
        if app.artifact.app_id != job.app_id()? {
            continue;
        }
        for binding in app.artifact.metadata.worker.bindings {
            if let Binding::R2Bucket { bucket_name, .. } = binding {
                let owner = app.artifact.app_id.to_string();
                let id = resource(&owner, "r2", &bucket_name);
                prefixes.insert(format!("{}/workerd/v1/services/r2/{id}/", prefix(job)));
            }
        }
        owned_versions.push(object.location);
    }
    for prefix in prefixes {
        let objects = store
            .list(Some(&ObjectPath::from(prefix)))
            .try_collect::<Vec<_>>()
            .await
            .map_err(storage_error)?;
        for object in objects {
            remove_key(&store, object.location.as_ref()).await?;
        }
    }
    // Keep the resource inventory until cleanup succeeds, so retries can finish it.
    for version in owned_versions {
        remove_key(&store, version.as_ref()).await?;
    }
    // Drop live bindings without deleting persistent storage shared by prior versions.
    Ok(())
}

pub async fn workflow_control(configuration: &Configuration, job: &Job) -> Result<Option<String>> {
    runtime_control(configuration, job, |release| release.workflows == Some(1)).await
}

/// The control token when the installed runtime starts Workflow schedules.
pub async fn schedule_control(configuration: &Configuration, job: &Job) -> Result<Option<String>> {
    runtime_control(configuration, job, |release| release.schedules == Some(1)).await
}

async fn runtime_control(
    configuration: &Configuration,
    job: &Job,
    supported: impl Fn(&platform_core::model::RuntimeRelease) -> bool,
) -> Result<Option<String>> {
    let store = configuration.storage.resolve()?.object_store()?;
    let Some(bytes) = read(&store, &format!("{}/installed-packages.json", prefix(job))).await?
    else {
        return Ok(None);
    };
    let installed: RuntimePackages = serde_json::from_slice(&bytes)?;
    if !supported(&installed.runtime) {
        return Ok(None);
    }
    control_token(&store, job).await.map(Some)
}

async fn control_token(store: &Arc<dyn ObjectStore>, job: &Job) -> Result<String> {
    let token = read(store, &format!("{}/control-token", prefix(job)))
        .await?
        .ok_or_else(|| Error::invalid("Runtime control token is missing".into()))?;
    String::from_utf8(token).map_err(|error| Error::invalid(error.to_string()))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn service_documentation_is_bound_to_immutable_app_artifacts() -> Result<()> {
        let store: Arc<dyn ObjectStore> = Arc::new(object_store::memory::InMemory::new());
        let root = "organizations/fixture/r2/widefleet-packages/";
        let app = uuid::Uuid::new_v4();
        let first = PublishedServiceDocumentation {
            artifact_id: uuid::Uuid::new_v4(),
            documentation: json!({"format":1,"entrypoints":[],"types":[]}),
        };
        let mut next = PublishedServiceDocumentation {
            artifact_id: uuid::Uuid::new_v4(),
            documentation: json!({"format":1,"entrypoints":[],"types":[{"name":"Changed"}]}),
        };
        for document in [&first, &next, &first] {
            publish_service_documentation(&store, root, app, document.artifact_id, document)
                .await?;
            let bytes = read(
                &store,
                &format!(
                    "{root}apps/{app}/service-documentation/{}.json",
                    document.artifact_id
                ),
            )
            .await?
            .ok_or_else(|| Error::invalid("Missing service documentation".into()))?;
            assert_eq!(
                serde_json::from_slice::<Value>(&bytes)?,
                document.documentation
            );
        }
        assert!(
            publish_service_documentation(&store, root, app, first.artifact_id, &next)
                .await
                .is_err()
        );
        next.documentation = json!({"changed":true});
        assert!(
            publish_service_documentation(&store, root, app, next.artifact_id, &next)
                .await
                .is_err()
        );
        Ok(())
    }

    #[tokio::test]
    async fn app_skills_are_bound_to_immutable_app_artifacts() -> Result<()> {
        let store: Arc<dyn ObjectStore> = Arc::new(object_store::memory::InMemory::new());
        let root = "organizations/fixture/r2/widefleet-packages/";
        let app = uuid::Uuid::new_v4();
        let mut skills = PublishedAppSkills {
            artifact_id: uuid::Uuid::new_v4(),
            skills: json!({"format":1,"skills":[],"files":{}}),
        };
        publish_app_skills(&store, root, app, skills.artifact_id, &skills).await?;
        publish_app_skills(&store, root, app, skills.artifact_id, &skills).await?;
        let bytes = read(
            &store,
            &format!("{root}apps/{app}/skills/{}.json", skills.artifact_id),
        )
        .await?
        .ok_or_else(|| Error::invalid("Missing app skills".into()))?;
        assert_eq!(serde_json::from_slice::<Value>(&bytes)?, skills.skills);
        assert!(
            publish_app_skills(&store, root, app, uuid::Uuid::new_v4(), &skills)
                .await
                .is_err()
        );
        skills.skills = json!({"changed":true});
        assert!(
            publish_app_skills(&store, root, app, skills.artifact_id, &skills)
                .await
                .is_err()
        );
        Ok(())
    }

    #[tokio::test]
    async fn cuts_over_legacy_publications_once_without_changing_app_grants() -> Result<()> {
        let store: Arc<dyn ObjectStore> = Arc::new(object_store::memory::InMemory::new());
        let root = "organizations/fixture/r2/widefleet-packages";
        let legacy = json!({"version":"old", "capabilities":{"API":{"connector":"retired"}}});
        let current = json!({"version":"current", "capabilities":{"API":{"app":"current-app", "entrypoint":"Reader"}}});
        for suffix in ["hosts/legacy.json", "versions/legacy/old.json"] {
            put(
                &store,
                &format!("{root}/{suffix}"),
                serde_json::to_vec(&legacy)?,
            )
            .await?;
        }
        put(
            &store,
            &format!("{root}/hosts/current.json"),
            serde_json::to_vec(&current)?,
        )
        .await?;
        migrate_app_services(&store, root).await?;
        migrate_app_services(&store, root).await?;
        for suffix in ["hosts/legacy.json", "versions/legacy/old.json"] {
            let bytes = read(&store, &format!("{root}/{suffix}"))
                .await?
                .ok_or_else(|| Error::invalid("Missing published snapshot".into()))?;
            assert_eq!(
                serde_json::from_slice::<Value>(&bytes)?,
                json!({"version":"old", "capabilities":{}})
            );
        }
        let bytes = read(&store, &format!("{root}/hosts/current.json"))
            .await?
            .ok_or_else(|| Error::invalid("Missing app snapshot".into()))?;
        assert_eq!(serde_json::from_slice::<Value>(&bytes)?, current);
        Ok(())
    }
}
