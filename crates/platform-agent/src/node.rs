use platform_core::{
    Error, Result,
    model::{Job, PublishedApp},
};

use serde_json::{Value, json as value};
use std::{
    path::{Path, PathBuf},
    time::Duration,
};
pub struct Node {
    token: String,
    organization_id: String,
    state: PathBuf,
    client: reqwest::Client,
}

fn local_client(socket: PathBuf) -> Result<reqwest::Client> {
    Ok(reqwest::Client::builder()
        .unix_socket(socket)
        .no_proxy()
        .redirect(reqwest::redirect::Policy::none())
        .timeout(Duration::from_secs(60))
        .build()?)
}

pub fn management_client(state: &Path) -> Result<reqwest::Client> {
    local_client(state.join("management.sock"))
}

impl Node {
    pub fn new(state: &Path, organization_id: String, token: String) -> Result<Self> {
        Ok(Self {
            organization_id,
            token,
            state: state.into(),
            client: management_client(state)?,
        })
    }

    pub fn verify(&self, job: &Job) -> Result<()> {
        if self.organization_id != job.organization_id {
            return Err(Error::invalid(
                "The runtime belongs to a different organization".into(),
            ));
        }
        Ok(())
    }

    pub async fn ready(&self) -> Result<()> {
        for _ in 0..60 {
            if self
                .client
                .get("http://runtime/.well-known/widefleet/runtime")
                .bearer_auth(&self.token)
                .timeout(Duration::from_secs(2))
                .send()
                .await
                .is_ok_and(|response| response.status().is_success())
            {
                return Ok(());
            }
            tokio::time::sleep(Duration::from_millis(500)).await;
        }
        Err(Error::invalid(
            "Runtime management socket unavailable".into(),
        ))
    }

    pub async fn query(&self, database: &str, sql: &str) -> Result<Vec<Value>> {
        let mut result: Value = local_client(self.state.join("operator.sock"))?
            .post(format!("http://operator/{database}"))
            .json(&value!({"sql":sql}))
            .send()
            .await?
            .json()
            .await?;
        let Some(responses) = result.as_array_mut() else {
            return Err(Error::invalid(format!(
                "D1 query failed: {}",
                result["error"]
            )));
        };
        let mut rows = Vec::new();
        if responses.is_empty() {
            return Err(Error::invalid("Missing D1 result".into()));
        }
        for response in responses {
            if response["success"] != true {
                return Err(Error::invalid(format!(
                    "D1 query failed: {}",
                    response["error"]
                )));
            }
            if let Some(results) = response.get_mut("results").and_then(Value::as_array_mut) {
                rows.append(results);
            }
        }
        Ok(rows)
    }

    async fn request(&self, request: reqwest::RequestBuilder) -> Result<Value> {
        let response = request.send().await?;
        if !response.status().is_success() {
            let status = response.status();
            let body = response.text().await?;
            return Err(Error::invalid(format!(
                "Runtime request failed (HTTP {status}): {body}"
            )));
        }
        Ok(response.json().await?)
    }

    pub async fn update_access(&self, hostname: &str, body: Option<Value>) -> Result<()> {
        let url = format!("http://runtime/.well-known/widefleet/auth/apps/{hostname}");
        // Immediately after losing a node, workerd can serve HTTP before auth KV
        // accepts writes. Only retry this idempotent PUT/DELETE on a transient 503.
        let deadline = tokio::time::Instant::now() + Duration::from_secs(30);
        loop {
            let request = match &body {
                Some(body) => self.client.put(&url).json(body),
                None => self.client.delete(&url),
            };
            let status = request
                .bearer_auth(&self.token)
                .timeout(Duration::from_secs(30))
                .send()
                .await?
                .status();
            if status == reqwest::StatusCode::NO_CONTENT {
                return Ok(());
            }
            if status != reqwest::StatusCode::SERVICE_UNAVAILABLE
                || tokio::time::Instant::now() >= deadline
            {
                return Err(Error::invalid(format!(
                    "Auth proxy configuration failed (HTTP {status})"
                )));
            }
            tokio::time::sleep(Duration::from_secs(1)).await;
        }
    }

    pub async fn check_candidate(&self, app: &PublishedApp) -> Result<()> {
        let ready = self
            .request(
                self.client
                    .get("http://runtime/.well-known/widefleet/ready")
                    .header("Host", &app.hostname)
                    .header(
                        "X-Widefleet-Candidate",
                        format!("{}/{}", app.artifact.app_id, app.version),
                    )
                    .bearer_auth(&self.token),
            )
            .await?;
        if ready.get("version").and_then(Value::as_str) != Some(app.version.to_string().as_str())
            || ready.get("deploymentId").and_then(Value::as_str)
                != Some(app.deployment_id.to_string().as_str())
            || ready.get("networkRevision").and_then(Value::as_u64) != Some(app.network.revision)
            || ready.get("capabilityRevision").and_then(Value::as_u64)
                != Some(app.capability_revision)
        {
            return Err(Error::invalid(
                "The candidate has not loaded the requested code and permissions".into(),
            ));
        }
        Ok(())
    }

    /// The public key the runtime published for app secret values. A runtime
    /// from before sealed app secrets publishes none.
    pub async fn app_secret_key(&self) -> Result<Option<Value>> {
        let status = self
            .request(
                self.client
                    .get("http://runtime/.well-known/widefleet/runtime")
                    .bearer_auth(&self.token),
            )
            .await?;
        Ok(status.get("appSecretKey").cloned())
    }

    pub async fn runtime_request(&self, path: &str, request: &Value) -> Result<Value> {
        let response = self
            .request(
                self.client
                    .post(format!("http://runtime/.well-known/widefleet/{path}"))
                    .bearer_auth(&self.token)
                    .json(request),
            )
            .await?;
        response
            .get("result")
            .cloned()
            .ok_or_else(|| Error::invalid("App runtime returned no result".into()))
    }

    pub async fn workflow_request(&self, job: &Job, request: Value) -> Result<Value> {
        self.app_workflow_request(&job.app_id()?, job.hostname()?, &job.id, request)
            .await
    }

    pub async fn app_workflow_request(
        &self,
        app_id: &uuid::Uuid,
        hostname: &str,
        request_id: &uuid::Uuid,
        request: Value,
    ) -> Result<Value> {
        let body = value!({ "appId": app_id, "hostname": hostname, "requestId": request_id, "request": request });
        // Preserve the request ID while the previous node's catalog lease expires.
        let mut retries = 45;
        loop {
            let response: Value = self
                .client
                .post("http://runtime/.well-known/widefleet/workflows")
                .bearer_auth(&self.token)
                .json(&body)
                .send()
                .await?
                .json()
                .await?;
            if let Some(result) = response.get("result") {
                return Ok(result.clone());
            }
            let message = response["error"]
                .as_str()
                .unwrap_or("Workflow runtime returned no result");
            if message != "Network connection lost." || retries == 0 {
                return Err(Error::invalid(message.into()));
            }
            retries -= 1;
            tokio::time::sleep(Duration::from_secs(1)).await;
        }
    }
}
