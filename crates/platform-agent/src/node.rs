use crate::{config::Configuration, workerd};
use platform_core::{
    Error, Result,
    model::{Job, PublishedApp},
};
use serde::Deserialize;
use serde_json::{Value, json as value};
use std::{
    path::{Path, PathBuf},
    time::Duration,
};
use tokio::{
    io::{AsyncReadExt, AsyncWriteExt},
    net::UnixStream,
};

pub struct Node {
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

impl Node {
    pub fn new(state: &Path) -> Result<Self> {
        Ok(Self {
            state: state.into(),
            client: local_client(state.join("management.sock"))?,
        })
    }

    pub async fn verify(&self, configuration: &Configuration, job: &Job) -> Result<()> {
        #[derive(Deserialize)]
        #[serde(rename_all = "camelCase")]
        struct Installed {
            version: String,
            organization_id: String,
            arguments: Vec<String>,
            azure_account: Option<String>,
        }
        let installed: Installed =
            serde_json::from_slice(&tokio::fs::read(self.state.join("runtime.json")).await?)?;
        if installed.version != workerd::VERSION {
            return Err(Error::invalid(format!(
                "Installed runtime requires workerd {}, but reported {}",
                workerd::VERSION,
                installed.version
            )));
        }
        if installed.organization_id != job.organization_id {
            return Err(Error::invalid(
                "The runtime belongs to a different organization".into(),
            ));
        }
        let environment = installed
            .azure_account
            .map(|account| format!("AZURE_STORAGE_ACCOUNT_NAME={account}"))
            .into_iter()
            .collect::<Vec<_>>();
        configuration.storage.resolve()?.verify_runtime(
            &job.organization_id,
            &installed.arguments,
            &environment,
        )
    }

    pub async fn ready(&self) -> Result<()> {
        for _ in 0..60 {
            if self
                .client
                .get("http://runtime/.well-known/widefleet/runtime")
                .timeout(Duration::from_secs(2))
                .send()
                .await
                .is_ok()
            {
                return Ok(());
            }
            tokio::time::sleep(Duration::from_millis(500)).await;
        }
        Err(Error::invalid(
            "Runtime management socket unavailable".into(),
        ))
    }

    async fn command(&self, deployment: Option<&workerd::Deployment>) -> Result<UnixStream> {
        let mut stream = UnixStream::connect(self.state.join("reload.sock")).await?;
        let mut message = serde_json::to_vec(&deployment)?;
        message.push(b'\n');
        stream.write_all(&message).await?;
        acknowledge(&mut stream).await?;
        Ok(stream)
    }

    pub async fn reload(&self) -> Result<()> {
        self.command(None).await?;
        Ok(())
    }

    pub async fn trial(&self, deployment: &workerd::Deployment) -> Result<UnixStream> {
        self.command(Some(deployment)).await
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
    pub async fn check_runtime(&self, token: &str, version: &str) -> Result<()> {
        let ready = self
            .request(
                self.client
                    .get("http://runtime/.well-known/widefleet/runtime")
                    .bearer_auth(token),
            )
            .await?;
        if ready["runtimeVersion"] != version {
            return Err(Error::invalid(
                "The requested runtime version is not active".into(),
            ));
        }
        Ok(())
    }

    pub async fn check_candidate(&self, token: &str, app: &PublishedApp) -> Result<()> {
        let ready = self
            .request(
                self.client
                    .get("http://runtime/.well-known/widefleet/ready")
                    .header("Host", &app.hostname)
                    .header(
                        "X-Widefleet-Candidate",
                        format!("{}/{}", app.artifact.app_id, app.version),
                    )
                    .bearer_auth(token),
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

    pub async fn runtime_request(&self, token: &str, path: &str, request: &Value) -> Result<Value> {
        let response = self
            .request(
                self.client
                    .post(format!("http://runtime/.well-known/widefleet/{path}"))
                    .bearer_auth(token)
                    .json(request),
            )
            .await?;
        response
            .get("result")
            .cloned()
            .ok_or_else(|| Error::invalid("App runtime returned no result".into()))
    }

    pub async fn workflow_request(&self, job: &Job, token: &str, request: Value) -> Result<Value> {
        self.app_workflow_request(&job.app_id()?, job.hostname()?, &job.id, token, request)
            .await
    }

    pub async fn app_workflow_request(
        &self,
        app_id: &uuid::Uuid,
        hostname: &str,
        request_id: &uuid::Uuid,
        token: &str,
        request: Value,
    ) -> Result<Value> {
        let body = value!({ "appId": app_id, "hostname": hostname, "requestId": request_id, "request": request });
        // Preserve the request ID while the previous node's catalog lease expires.
        let mut retries = 45;
        loop {
            let response: Value = self
                .client
                .post("http://runtime/.well-known/widefleet/workflows")
                .bearer_auth(token)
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

async fn acknowledge(stream: &mut UnixStream) -> Result<()> {
    let result = tokio::time::timeout(Duration::from_secs(90), stream.read_u8())
        .await
        .map_err(|_| Error::invalid("Runtime reload timed out".into()))??;
    if result != 1 {
        return Err(Error::invalid("Runtime did not start".into()));
    }
    Ok(())
}

pub async fn finish_trial(mut stream: UnixStream, commit: bool) -> Result<()> {
    stream.write_u8(u8::from(commit)).await?;
    acknowledge(&mut stream).await
}

pub async fn route(configuration: &Configuration, job: &Job) -> Result<()> {
    let name = format!("platform-app-{}", job.app_id()?);
    route_host(configuration, &name, job.hostname()?).await
}

async fn route_host(configuration: &Configuration, name: &str, hostname: &str) -> Result<()> {
    let Some(directory) = &configuration.routing_directory else {
        return Ok(());
    };
    tokio::fs::create_dir_all(directory).await?;
    let tls = route_tls(configuration, hostname)?;
    let upstream = format!("http://{}:8080", configuration.runtime_container);
    let route = value!({ "http": {
        "routers": { name: { "rule": format!("Host(`{hostname}`) && !PathPrefix(`/.well-known/widefleet/`) && !HeaderRegexp(`X-Widefleet-Candidate`, `.*`)") , "entryPoints": ["websecure"], "tls": tls, "service": &name } },
        "services": { name: { "loadBalancer": { "servers": [{ "url": upstream }] } } },
    } });
    let temporary = directory.join(format!(".{name}.tmp"));
    // JSON is valid YAML; Traefik's file provider discovers .yaml, not .json.
    tokio::fs::write(&temporary, serde_json::to_vec_pretty(&route)?).await?;
    tokio::fs::rename(temporary, directory.join(format!("{name}.yaml"))).await?;
    Ok(())
}

fn route_tls(configuration: &Configuration, hostname: &str) -> Result<Value> {
    if configuration.tls_mode == crate::config::TlsMode::Provided {
        return Ok(value!({}));
    }
    let domain = configuration
        .app_domain
        .as_deref()
        .ok_or_else(|| Error::invalid("Set APP_DOMAIN when TLS_MODE is cloudflare".into()))?;
    let prefix = hostname
        .strip_suffix(&format!(".{domain}"))
        .ok_or_else(|| Error::invalid("App hostname is outside APP_DOMAIN".into()))?;
    let Some((preview, parent)) = prefix.split_once('.') else {
        return Ok(value!({}));
    };
    if preview.is_empty() || parent.is_empty() || parent.contains('.') {
        return Err(Error::invalid(
            "Expected one preview label below the parent app hostname".into(),
        ));
    }
    // All previews of this app share one certificate. Traefik owns issuance, reuse and renewal.
    Ok(
        value!({ "certResolver": "letsencrypt", "domains": [{ "main": format!("*.{parent}.{domain}") }] }),
    )
}

pub async fn remove(configuration: &Configuration, job: &Job) -> Result<()> {
    let Some(directory) = &configuration.routing_directory else {
        return Ok(());
    };
    let route = directory.join(format!("platform-app-{}.yaml", job.app_id()?));
    match tokio::fs::remove_file(route).await {
        Ok(()) => Ok(()),
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(()),
        Err(error) => Err(error.into()),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use clap::Parser;
    #[test]
    fn requests_one_wildcard_per_parent_and_reuses_the_app_certificate() -> Result<()> {
        let mut configuration = Configuration::try_parse_from([
            "platform-agent",
            "--url",
            "https://platform.example.test",
            "--token",
            "fixture-only",
            "--routing-directory",
            "/tmp/preview-routing",
            "--tls-mode",
            "cloudflare",
            "--app-domain",
            "apps.example.test",
        ])
        .map_err(|error| Error::invalid(error.to_string()))?;
        assert_eq!(
            route_tls(&configuration, "notes.apps.example.test")?,
            value!({})
        );
        let expected = value!({ "certResolver": "letsencrypt", "domains": [{ "main": "*.notes.apps.example.test" }] });
        assert_eq!(
            route_tls(&configuration, "review.notes.apps.example.test")?,
            expected
        );
        assert_eq!(
            route_tls(&configuration, "other.notes.apps.example.test")?,
            expected
        );
        assert!(route_tls(&configuration, "review.notes.attacker.test").is_err());
        assert!(route_tls(&configuration, "deep.review.notes.apps.example.test").is_err());
        configuration.tls_mode = crate::config::TlsMode::Provided;
        assert_eq!(
            route_tls(&configuration, "review.notes.apps.example.test")?,
            value!({})
        );
        Ok(())
    }
}
