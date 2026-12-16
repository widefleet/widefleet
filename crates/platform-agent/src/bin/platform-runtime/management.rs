use platform_core::{Error, Result, http::Api};
use reqwest::{Client, Method, StatusCode};
use serde::Deserialize;
use serde_json::json;
use std::time::Duration;

#[derive(Deserialize)]
struct Call {
    id: String,
    path: String,
    method: String,
    body: Option<String>,
}

fn allowed(method: &str, path: &str, organization: &str) -> bool {
    if path == format!("/.well-known/widefleet/auth/organizations/{organization}/configuration") {
        return matches!(method, "GET" | "PUT" | "DELETE");
    }
    matches!(
        (method, path),
        ("PUT", "/.well-known/widefleet/auth/mcp/login")
            | (
                "POST",
                "/.well-known/widefleet/auth/mcp/cli-login"
                    | "/.well-known/widefleet/auth/mcp/management"
                    | "/.well-known/widefleet/auth/mcp/connections"
                    | "/.well-known/widefleet/auth/mcp/connections/disconnect"
                    | "/.well-known/widefleet/auth/apps/directory"
                    | "/.well-known/widefleet/user-connections"
            )
    )
}

async fn forward(
    client: &Client,
    call: &Call,
    installation: &super::Installation,
) -> Result<(u16, String)> {
    if !allowed(&call.method, &call.path, &installation.organization_id) {
        return Ok((403, String::new()));
    }
    let method = Method::from_bytes(call.method.as_bytes())
        .map_err(|_| Error::invalid("Invalid management method".into()))?;
    let mut request = client
        .request(method, format!("http://runtime{}", call.path))
        .bearer_auth(&installation.control_token)
        .header("content-type", "application/json")
        .timeout(Duration::from_secs(15));
    if let Some(body) = &call.body {
        request = request.body(body.clone());
    }
    let response = request.send().await?;
    Ok((response.status().as_u16(), response.text().await?))
}

// Sign-in is configured before the first deployment agent is registered. Keep
// management available independently of job leases and long-running rollouts.
pub async fn run(api: Api, installation: super::Installation, client: Client, version: String) {
    let credential = platform_core::sha256(
        format!("widefleet-executor:{}", installation.control_token).as_bytes(),
    );
    let exchange = |method| api.authenticated(method, "/agent/management", &credential);
    // Keep a slow connector from serializing all other users' sign-ins.
    let mut replies = tokio::task::JoinSet::new();
    loop {
        while replies.try_join_next().is_some() {}
        if replies.len() >= 16 {
            replies.join_next().await;
        }
        let poll: Result<Option<Call>> = async {
            let response = exchange(Method::POST)
                .header("X-Widefleet-Runtime-Version", &version)
                .send()
                .await?
                .error_for_status()?;
            if response.status() == StatusCode::NO_CONTENT {
                return Ok(None);
            }
            Ok(Some(response.json().await?))
        }
        .await;
        let call = match poll {
            Ok(Some(call)) => call,
            Ok(None) => continue,
            Err(error) => {
                eprintln!("Runtime management connection: {error}");
                tokio::time::sleep(Duration::from_secs(2)).await;
                continue;
            }
        };
        let reply = exchange(Method::PUT);
        let client = client.clone();
        let installation = installation.clone();
        replies.spawn(async move {
            let (status, body) = forward(&client, &call, &installation)
                .await
                .unwrap_or_else(|_| (503, String::new()));
            let response = reply
                .json(&json!({"id":call.id,"status":status,"body":body}))
                .send()
                .await;
            if let Err(error) = response.and_then(|r| {
                if r.status() == StatusCode::NOT_FOUND {
                    Ok(r)
                } else {
                    r.error_for_status()
                }
            }) {
                eprintln!("Runtime management reply: {error}");
            }
        });
    }
}

#[cfg(test)]
mod tests {
    use super::allowed;

    #[test]
    fn management_is_scoped_to_the_installed_organization_and_operations() {
        let config = "/.well-known/widefleet/auth/organizations/widefleet/configuration";
        assert!(allowed("PUT", config, "widefleet"));
        assert!(!allowed("PUT", config, "other"));
        assert!(!allowed("POST", config, "widefleet"));
        assert!(!allowed(
            "PUT",
            "/.well-known/widefleet/runtime",
            "widefleet"
        ));
        assert!(!allowed(
            "POST",
            "/.well-known/widefleet/auth/mcp/../login",
            "widefleet"
        ));
    }
}
