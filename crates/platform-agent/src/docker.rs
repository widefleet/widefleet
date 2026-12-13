use crate::config::Configuration;
use bollard::{Docker, container::LogOutput, exec::StartExecResults, models::ExecConfig};
use futures_util::StreamExt;
use platform_core::{
    Error, Result,
    model::{Job, PublishedApp},
};
use serde::Deserialize;
use serde_json::{Value, json as value};
use std::time::Duration;
use tokio::io::AsyncWriteExt;

fn docker_error(error: bollard::errors::Error) -> Error {
    Error::invalid(format!("Docker operation failed: {error}"))
}

pub async fn verify_native(docker: &Docker, configuration: &Configuration) -> Result<()> {
    let output = execute_output(
        docker,
        &configuration.runtime_container,
        vec!["workerd".into(), "--version".into()],
    )
    .await?;
    crate::native::verify(&output, "Installed runtime")
}

pub async fn verify_storage(
    docker: &Docker,
    configuration: &Configuration,
    job: &Job,
) -> Result<()> {
    #[derive(Deserialize)]
    #[serde(rename_all = "camelCase")]
    struct Installed {
        organization_id: String,
        arguments: Vec<String>,
        azure_account: Option<String>,
    }
    let installed: Installed = serde_json::from_slice(
        &execute_output(
            docker,
            &configuration.runtime_container,
            vec!["cat".into(), "/state/runtime.json".into()],
        )
        .await?,
    )?;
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

pub async fn ensure(docker: &Docker, configuration: &Configuration) -> Result<String> {
    let address = "127.0.0.1";
    activate(docker, &configuration.runtime_container).await?;
    Ok(address.into())
}

async fn operator_headers(
    docker: &Docker,
    container: &str,
    address: &str,
    port: u16,
    path: &str,
    method: &str,
    headers: &[String],
) -> Result<Value> {
    let mut command = vec![
        "curl".into(),
        "--silent".into(),
        "--show-error".into(),
        "--fail-with-body".into(),
        "--max-time".into(),
        "60".into(),
        "-X".into(),
        method.into(),
        format!("http://{address}:{port}{path}"),
    ];
    for header in headers {
        command.extend(["-H".into(), header.clone()]);
    }
    execute_json(docker, container, command).await
}

async fn execute_json(docker: &Docker, container: &str, command: Vec<String>) -> Result<Value> {
    Ok(serde_json::from_slice(
        &execute_output(docker, container, command).await?,
    )?)
}

pub async fn execute_output(
    docker: &Docker,
    container: &str,
    command: Vec<String>,
) -> Result<Vec<u8>> {
    execute_with_environment(docker, container, command, Vec::new(), None).await
}

pub async fn query(docker: &Docker, container: &str, database: &str, sql: &str) -> Result<Vec<u8>> {
    let output = execute_with_environment(
        docker,
        container,
        vec![
            "curl".into(),
            "--fail-with-body".into(),
            "--silent".into(),
            "--show-error".into(),
            "--unix-socket".into(),
            platform_agent::workerd::OPERATOR.into(),
            "--json".into(),
            "@-".into(),
            format!("http://operator/{database}"),
        ],
        Vec::new(),
        Some(serde_json::to_vec(&value!({"sql":sql}))?),
    )
    .await?;
    let result: Value = serde_json::from_slice(&output)?;
    let responses = result
        .as_array()
        .ok_or_else(|| Error::invalid(format!("D1 query failed: {}", result["error"])))?;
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
        if let Some(results) = response["results"].as_array() {
            for row in results {
                serde_json::to_writer(&mut rows, row)?;
                rows.push(b'\n');
            }
        }
    }
    Ok(rows)
}

async fn execute_with_environment(
    docker: &Docker,
    container: &str,
    command: Vec<String>,
    environment: Vec<String>,
    stdin: Option<Vec<u8>>,
) -> Result<Vec<u8>> {
    let exec = docker
        .create_exec(
            container,
            ExecConfig {
                user: Some("0".into()),
                attach_stdin: Some(stdin.is_some()),
                attach_stdout: Some(true),
                attach_stderr: Some(true),
                cmd: Some(command),
                env: Some(environment),
                ..Default::default()
            },
        )
        .await
        .map_err(docker_error)?;
    let mut bytes = Vec::new();
    let mut errors = Vec::new();
    if let StartExecResults::Attached {
        mut output,
        mut input,
    } = docker
        .start_exec(&exec.id, None)
        .await
        .map_err(docker_error)?
    {
        if let Some(body) = stdin {
            input.write_all(&body).await?;
            input.shutdown().await?;
        }
        while let Some(message) = output.next().await {
            match message.map_err(docker_error)? {
                LogOutput::StdErr { message } => errors.extend_from_slice(&message),
                message => bytes.extend_from_slice(message.as_ref()),
            }
        }
    }
    let result = docker.inspect_exec(&exec.id).await.map_err(docker_error)?;
    if result.exit_code != Some(0) {
        return Err(Error::invalid(format!(
            "Runtime operator request failed: {}{}",
            String::from_utf8_lossy(&bytes),
            String::from_utf8_lossy(&errors)
        )));
    }
    Ok(bytes)
}

async fn activate(docker: &Docker, container: &str) -> Result<()> {
    for _ in 0..30 {
        let command = vec![
            "curl".into(),
            "--fail".into(),
            "--silent".into(),
            "--max-time".into(),
            "2".into(),
            "http://127.0.0.1:8081/ready".into(),
        ];
        // The socket can accept requests before this node holds its cluster lease.
        if execute_output(docker, container, command).await.is_ok() {
            return Ok(());
        }
        tokio::time::sleep(Duration::from_secs(2)).await;
    }
    Err(Error::invalid(
        "App runtime did not become ready; inspect its container logs".into(),
    ))
}

pub async fn reload(docker: &Docker, container: &str) -> Result<()> {
    docker
        .restart_container(container, None)
        .await
        .map_err(docker_error)?;
    activate(docker, container).await?;
    execute_json(
        docker,
        container,
        vec![
            "curl".into(),
            "--silent".into(),
            "--fail-with-body".into(),
            "--max-time".into(),
            "60".into(),
            "--unix-socket".into(),
            platform_agent::workerd::OPERATOR.into(),
            "-X".into(),
            "POST".into(),
            "http://operator/activate".into(),
        ],
    )
    .await?;
    Ok(())
}

pub async fn check_runtime(
    docker: &Docker,
    container: &str,
    address: &str,
    token: &str,
    version: &str,
) -> Result<()> {
    let ready = operator_headers(
        docker,
        container,
        address,
        8080,
        "/.well-known/widefleet/runtime",
        "GET",
        &[format!("Authorization: Bearer {token}")],
    )
    .await?;
    if ready.get("runtimeVersion").and_then(Value::as_str) != Some(version) {
        return Err(Error::invalid(
            "The requested runtime version is not active".into(),
        ));
    }
    Ok(())
}

pub async fn check_candidate(
    docker: &Docker,
    container: &str,
    address: &str,
    token: &str,
    app: &PublishedApp,
) -> Result<()> {
    let headers = [
        format!("Host: {}", app.hostname),
        format!("Authorization: Bearer {token}"),
        format!(
            "X-Widefleet-Candidate: {}/{}",
            app.artifact.app_id, app.version
        ),
    ];
    let ready = operator_headers(
        docker,
        container,
        address,
        8080,
        "/.well-known/widefleet/ready",
        "GET",
        &headers,
    )
    .await?;
    if ready.get("version").and_then(Value::as_str) != Some(app.version.to_string().as_str())
        || ready.get("deploymentId").and_then(Value::as_str)
            != Some(app.deployment_id.to_string().as_str())
        || ready.get("networkRevision").and_then(Value::as_u64) != Some(app.network.revision)
        || ready.get("capabilityRevision").and_then(Value::as_u64) != Some(app.capability_revision)
    {
        return Err(Error::invalid(
            "The candidate has not loaded the requested code and permissions".into(),
        ));
    }
    Ok(())
}

pub async fn route(configuration: &Configuration, job: &Job) -> Result<()> {
    let name = format!("platform-app-{}", job.app_id()?);
    route_host(configuration, &name, job.hostname()?).await
}

async fn route_host(configuration: &Configuration, name: &str, hostname: &str) -> Result<()> {
    tokio::fs::create_dir_all(&configuration.routing_directory).await?;
    let tls = route_tls(configuration, hostname)?;
    let upstream = format!("http://{}:8080", configuration.runtime_container);
    let route = value!({ "http": {
        "routers": { name: { "rule": format!("Host(`{hostname}`) && !PathPrefix(`/.well-known/widefleet/`) && !HeaderRegexp(`X-Widefleet-Candidate`, `.*`)") , "entryPoints": ["websecure"], "tls": tls, "service": &name } },
        "services": { name: { "loadBalancer": { "servers": [{ "url": upstream }] } } },
    } });
    let temporary = configuration.routing_directory.join(format!(".{name}.tmp"));
    // JSON is valid YAML; Traefik's file provider discovers .yaml, not .json.
    tokio::fs::write(&temporary, serde_json::to_vec_pretty(&route)?).await?;
    tokio::fs::rename(
        temporary,
        configuration.routing_directory.join(format!("{name}.yaml")),
    )
    .await?;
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
    let route = configuration
        .routing_directory
        .join(format!("platform-app-{}.yaml", job.app_id()?));
    match tokio::fs::remove_file(route).await {
        Ok(()) => Ok(()),
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(()),
        Err(error) => Err(error.into()),
    }
}

pub async fn runtime_request(
    docker: &Docker,
    container: &str,
    token: &str,
    path: &str,
    request: &Value,
) -> Result<Value> {
    let bytes = execute_with_environment(
        docker,
        container,
        vec![
            "curl".into(),
            "--silent".into(),
            "--show-error".into(),
            "--fail-with-body".into(),
            "--max-time".into(),
            "60".into(),
            "-H".into(),
            format!("Authorization: Bearer {token}"),
            "-H".into(),
            "Content-Type: application/json".into(),
            "--data-binary".into(),
            "@-".into(),
            format!("http://127.0.0.1:8080/.well-known/widefleet/{path}"),
        ],
        Vec::new(),
        Some(serde_json::to_vec(request)?),
    )
    .await?;
    let response: Value = serde_json::from_slice(&bytes)?;
    let result = response
        .get("result")
        .cloned()
        .ok_or_else(|| Error::invalid("App runtime returned no result".into()))?;
    Ok(result)
}

pub async fn workflow_request(
    docker: &Docker,
    container: &str,
    job: &Job,
    token: &str,
    request: Value,
) -> Result<Value> {
    app_workflow_request(
        docker,
        container,
        &job.app_id()?,
        job.hostname()?,
        &job.id,
        token,
        request,
    )
    .await
}

/// A Workflow request for an app other than the job's, such as one whose
/// activation an interrupted job left to recovery.
pub async fn app_workflow_request(
    docker: &Docker,
    container: &str,
    app_id: &uuid::Uuid,
    hostname: &str,
    request_id: &uuid::Uuid,
    token: &str,
    request: Value,
) -> Result<Value> {
    // Argument-vector execution: request text is never interpreted by a shell.
    let body = serde_json::to_string(
        &value!({ "appId": app_id, "hostname": hostname, "requestId": request_id, "request": request }),
    )?;
    let command = vec![
        "curl".into(),
        "--silent".into(),
        "--show-error".into(),
        "--max-time".into(),
        "60".into(),
        "-H".into(),
        format!("Authorization: Bearer {token}"),
        "-H".into(),
        "Content-Type: application/json".into(),
        "--data-binary".into(),
        body,
        "http://127.0.0.1:8080/.well-known/widefleet/workflows".into(),
    ];
    // After an abrupt node loss the catalog can still be leased to the
    // previous process. Keep the same request ID for catalog deduplication.
    let mut retries = 45;
    loop {
        let response = execute_json(docker, container, command.clone()).await?;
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
