use platform_core::{Error, Result};
use reqwest::{Certificate, Client, redirect::Policy};
use serde_json::{Value, json};
use std::time::Duration;

const REVISION: &str = "widefleet.com/deployment";

fn ready(deployment: &Value, digest: &str) -> Result<bool> {
    if deployment["spec"]["template"]["metadata"]["annotations"][REVISION] != digest {
        return Err(Error::invalid(
            "Another deployment replaced the requested runtime".into(),
        ));
    }
    let status = &deployment["status"];
    let replicas = deployment["spec"]["replicas"].as_u64().unwrap_or(1);
    Ok(replicas > 0
        && status["observedGeneration"]
            .as_u64()
            .is_some_and(|generation| generation == deployment["metadata"]["generation"])
        && status["updatedReplicas"] == replicas
        && status["replicas"] == replicas
        && status["availableReplicas"] == replicas)
}

pub async fn rollout(name: &str, digest: &str) -> Result<()> {
    let dir = std::path::Path::new("/var/run/secrets/kubernetes.io/serviceaccount");
    let ca = Certificate::from_pem_bundle(&tokio::fs::read(dir.join("ca.crt")).await?)?;
    let token = tokio::fs::read_to_string(dir.join("token")).await?;
    let namespace = tokio::fs::read_to_string(dir.join("namespace")).await?;
    let url = format!(
        "https://kubernetes.default.svc/apis/apps/v1/namespaces/{}/deployments/{name}",
        namespace.trim()
    );
    let client = Client::builder()
        .no_proxy()
        .redirect(Policy::none())
        .tls_certs_only(ca)
        .timeout(Duration::from_secs(10))
        .build()?;
    // Only the digest enters the Pod template. The configuration contains secrets.
    let patch = json!({"spec":{"template":{"metadata":{"annotations":{(REVISION):digest}}}}});
    client
        .patch(&url)
        .bearer_auth(token.trim())
        .header("content-type", "application/merge-patch+json")
        .json(&patch)
        .send()
        .await?
        .error_for_status()?;
    let status = format!("{url}/status");
    tokio::time::timeout(Duration::from_secs(300), async {
        loop {
            let deployment = client
                .get(&status)
                .bearer_auth(token.trim())
                .send()
                .await?
                .error_for_status()?
                .json::<Value>()
                .await?;
            if ready(&deployment, digest)? {
                return Ok(());
            }
            tokio::time::sleep(Duration::from_secs(2)).await;
        }
    })
    .await
    .map_err(|_| Error::invalid("Timed out waiting for the Kubernetes runtime rollout".into()))?
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn waits_for_the_requested_generation_and_all_replicas() -> Result<()> {
        let mut state = json!({
            "metadata":{"generation":2},
            "spec":{"replicas":2,"template":{"metadata":{"annotations":{(REVISION):"new"}}}},
            "status":{"observedGeneration":1,"updatedReplicas":2,"replicas":2,"availableReplicas":2}
        });
        assert!(!ready(&state, "new")?);
        state["status"]["observedGeneration"] = json!(2);
        state["status"]["replicas"] = json!(3);
        assert!(!ready(&state, "new")?);
        state["status"]["replicas"] = json!(2);
        assert!(ready(&state, "new")?);
        assert!(ready(&state, "old").is_err());
        Ok(())
    }
}
