use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;
use uuid::Uuid;

#[derive(Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct App {
    pub id: Uuid,
    pub slug: String,
    pub display_name: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub description: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub about: Option<String>,
    #[serde(default)]
    pub catalog_listed: bool,
    pub parent_id: Option<Uuid>,
    pub organization_id: String,
    pub hostname: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub url: Option<String>,
    pub created_at: String,
    pub state: String,
    pub active_deployment_id: Option<Uuid>,
    /// Present in the list of apps: whether the app offers personal connections.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub connector: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub source: Option<AppSourceSummary>,
}

#[derive(Debug, Clone, Deserialize, Serialize)]
pub struct SourceRevision {
    pub branch: String,
    pub commit: String,
    pub directory: String,
}

#[derive(Debug, Clone, Deserialize, Serialize)]
pub struct SourceRepository {
    pub url: String,
    pub branch: String,
    pub commit: Option<String>,
}

#[derive(Debug, Clone, Deserialize, Serialize)]
pub struct AppSourceSummary {
    pub supported: bool,
    pub branch: Option<String>,
    pub deployed: Option<SourceRevision>,
}

#[derive(Debug, Clone, Deserialize, Serialize)]
pub struct AppSource {
    pub supported: bool,
    pub available: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
    pub repository: Option<SourceRepository>,
    pub deployed: Option<SourceRevision>,
}

#[derive(Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Deployment {
    pub id: Uuid,
    pub app_id: Uuid,
    pub artifact_id: Uuid,
    pub status: String,
    pub created_at: String,
    pub finished_at: Option<String>,
    pub message: Option<String>,
}

#[derive(Debug, Clone, Deserialize, Serialize)]
pub struct Asset {
    pub hash: String,
    pub size: u64,
}
pub type AssetManifest = BTreeMap<String, Asset>;

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct UploadSession {
    pub id: Uuid,
    pub url: Option<String>,
    pub expires_at: String,
    pub missing: Vec<String>,
}

#[derive(Debug, Clone, Deserialize, Serialize)]
#[serde(tag = "type", rename_all = "snake_case")]
pub enum Binding {
    Workflow {
        name: String,
        workflow_name: String,
        class_name: String,
        #[serde(default, skip_serializing_if = "Vec::is_empty")]
        schedules: Vec<String>,
    },
    PlainText {
        name: String,
        text: String,
    },
    D1 {
        name: String,
        database_name: String,
        #[serde(skip_serializing_if = "Option::is_none")]
        database_id: Option<String>,
    },
    KvNamespace {
        name: String,
        id: String,
    },
    // Retained Workflow versions and deletion history can predate queue removal.
    #[serde(rename = "queue")]
    LegacyQueue {
        name: String,
        queue: String,
    },
    R2Bucket {
        name: String,
        bucket_name: String,
    },
}

impl Binding {
    pub fn name(&self) -> &str {
        match self {
            Self::PlainText { name, .. }
            | Self::Workflow { name, .. }
            | Self::D1 { name, .. }
            | Self::KvNamespace { name, .. }
            | Self::LegacyQueue { name, .. }
            | Self::R2Bucket { name, .. } => name,
        }
    }
}

#[derive(Debug, Clone, Deserialize, Serialize)]
pub struct WorkerAssets {
    pub upload_session: Uuid,
    pub binding: String,
}

#[derive(Debug, Clone, Deserialize, Serialize)]
pub struct WorkerConfiguration {
    pub main_module: String,
    pub compatibility_date: String,
    pub compatibility_flags: Vec<String>,
    pub bindings: Vec<Binding>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub debug: Option<DebugMetadata>,
}

#[derive(Debug, Clone, Deserialize, Serialize)]
pub struct WorkerMetadata {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub web: Option<bool>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub entrypoints: Vec<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub source: Option<SourceRevision>,
    /// Origins the app declares in widefleet.jsonc. Deploying requests them;
    /// the app's owner or an administrator grants them.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub network: Option<NetworkDeclaration>,
    #[serde(flatten)]
    pub worker: WorkerConfiguration,
    #[serde(default)]
    pub crons: Vec<String>,
    /// Wrangler's `secrets.required`: app secrets each deployment of this
    /// version requires.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub required_secrets: Vec<String>,
    pub assets: WorkerAssets,
}

#[derive(Debug, Clone, Deserialize, Serialize)]
pub struct DebugMetadata {
    pub build_id: String,
    pub source_maps: BTreeMap<String, String>,
}

#[derive(Debug, Clone, Deserialize, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum ModuleType {
    Esm,
    Wasm,
    Text,
    Data,
    Sourcemap,
}

#[derive(Debug, Clone, Deserialize, Serialize)]
pub struct Module {
    pub name: String,
    #[serde(rename = "type")]
    pub kind: ModuleType,
    pub sha256: String,
    pub size: u64,
}

#[derive(Debug, Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Artifact {
    pub id: Uuid,
    pub app_id: Uuid,
    pub metadata: WorkerMetadata,
    pub manifest: AssetManifest,
    pub modules: Vec<Module>,
}

#[derive(Debug, Clone, Deserialize, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum JobKind {
    Deploy,
    Runtime,
    Delete,
    Configure,
    Migrations,
    Workflows,
}

#[derive(Debug, Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Job {
    pub organization_id: String,
    pub id: Uuid,
    pub kind: JobKind,
    pub migration: Option<crate::migrations::ArtifactReference>,
    pub access: Option<AppAccessSnapshot>,
    pub workflow: Option<serde_json::Value>,
    pub network: Option<NetworkSnapshot>,
    pub capabilities: Option<CapabilitySnapshot>,
    pub app_id: Option<Uuid>,
    pub hostname: Option<String>,
    pub origin: Option<String>,
    #[serde(default)]
    pub display_name: Option<String>,
    pub deployment_id: Option<Uuid>,
    pub artifact_id: Option<Uuid>,
    pub attempt: u32,
    pub lease_token: Uuid,
    pub lease_until: String,
}

impl Job {
    pub fn app_id(&self) -> crate::Result<Uuid> {
        self.app_id
            .ok_or_else(|| crate::Error::invalid("This job has no app".into()))
    }

    pub fn hostname(&self) -> crate::Result<&str> {
        self.hostname
            .as_deref()
            .ok_or_else(|| crate::Error::invalid("This job has no hostname".into()))
    }
}

#[derive(Debug, Clone, Deserialize, Serialize)]
pub struct AppAccessSnapshot {
    pub revision: u64,
    pub groups: Vec<String>,
    /// People the rule admits by their sign-in identity, besides members of its groups.
    #[serde(default)]
    pub people: Vec<AppAccessPerson>,
}

#[derive(Debug, Clone, PartialEq, Eq, Deserialize, Serialize)]
pub struct AppAccessPerson {
    pub issuer: String,
    pub subject: String,
}

#[derive(Debug, Clone, Deserialize, Serialize)]
pub struct NetworkPolicy {
    pub backend: Vec<String>,
    pub browser: Vec<String>,
}

#[derive(Debug, Clone, Default, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub struct NetworkDeclaration {
    #[serde(default)]
    pub backend: Vec<String>,
    #[serde(default)]
    pub browser: Vec<String>,
}

#[derive(Debug, Clone, Deserialize, Serialize)]
pub struct NetworkSnapshot {
    pub revision: u64,
    pub policy: NetworkPolicy,
}

#[derive(Debug, Clone, Deserialize, Serialize)]
pub struct CapabilityGrant {
    pub app: Uuid,
    pub entrypoint: String,
}

#[derive(Debug, Clone, Deserialize, Serialize)]
pub struct CapabilitySnapshot {
    pub revision: u64,
    pub grants: BTreeMap<String, CapabilityGrant>,
}

#[derive(Debug, Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PublishedApp {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub origin: Option<String>,
    // Installed apps show this name.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub display_name: Option<String>,
    #[serde(default)]
    pub secret_revision: u64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub organization_id: Option<String>,
    #[serde(flatten)]
    pub artifact: Artifact,
    pub version: Uuid,
    pub deployment_id: Uuid,
    pub hostname: String,
    pub native_bindings: BTreeMap<String, String>,
    pub network: NetworkSnapshot,
    #[serde(default)]
    pub capabilities: BTreeMap<String, PublishedCapability>,
    #[serde(default)]
    pub capability_revision: u64,
    pub telemetry: Option<TelemetryDestination>,
}

#[derive(Debug, Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PublishedCapability {
    pub hostname: String,
    pub organization_id: String,
    #[serde(flatten)]
    pub grant: CapabilityGrant,
}

#[derive(Debug, Clone, Deserialize, Serialize)]
pub struct TelemetryDestination {
    pub url: String,
    pub token: String,
}

#[derive(Debug, Clone, Deserialize, Serialize)]
pub struct ReleaseModule {
    pub name: String,
    pub source: String,
    pub sha256: String,
}

#[derive(Debug, Clone, Deserialize, Serialize)]
pub struct RuntimeRelease {
    pub auth: u32,
    pub protocol: u32,
    pub version: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub celld: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub workerd: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub workflows: Option<u32>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub cloudflare: Option<u32>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub search: Option<u32>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub schedules: Option<u32>,
    pub main: String,
    pub modules: Vec<ReleaseModule>,
}

#[derive(Debug, Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PublishedServiceDocumentation {
    pub artifact_id: Uuid,
    pub documentation: serde_json::Value,
}

#[derive(Debug, Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PublishedAppSkills {
    pub artifact_id: Uuid,
    pub skills: serde_json::Value,
}

#[derive(Debug, Clone, Deserialize, Serialize)]
pub struct RuntimePackages {
    #[serde(
        default,
        rename = "appSecrets",
        skip_serializing_if = "Option::is_none"
    )]
    pub app_secrets: Option<serde_json::Value>,
    /// The app's secrets as a change that only the runtime opens. The
    /// control plane sends it instead of `app_secrets` to a runtime that
    /// published its app secret key.
    #[serde(
        default,
        rename = "appSecretChange",
        skip_serializing_if = "Option::is_none"
    )]
    pub app_secret_change: Option<serde_json::Value>,
    #[serde(
        default,
        rename = "serviceDocumentation",
        skip_serializing_if = "Option::is_none"
    )]
    pub service_documentation: Option<PublishedServiceDocumentation>,
    #[serde(default, rename = "appSkills", skip_serializing_if = "Option::is_none")]
    pub app_skills: Option<PublishedAppSkills>,
}

impl RuntimePackages {
    /// The secret revision the delivered secrets give the app; 0 without secrets.
    pub fn secret_revision(&self) -> u64 {
        self.app_secret_change
            .as_ref()
            .or(self.app_secrets.as_ref())
            .and_then(|secrets| secrets["revision"].as_u64())
            .unwrap_or(0)
    }
}
