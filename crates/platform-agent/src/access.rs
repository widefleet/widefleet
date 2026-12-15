use crate::config::Configuration;
use platform_core::{Error, Result, model::Job};
use reqwest::Url;
use serde_json::{Value, json};
use std::time::Duration;

pub fn publication(job: &Job) -> Result<Value> {
    let access = job
        .access
        .as_ref()
        .ok_or_else(|| Error::invalid("App job has no access rules".into()))?;
    let mut published = serde_json::to_value(access)?;
    // A runtime that reads only groups accepts a rule that names no people.
    if access.people.is_empty()
        && let Some(rule) = published.as_object_mut()
    {
        rule.remove("people");
    }
    Ok(
        json!({ "organizationId": job.organization_id, "appId": job.app_id()?, "access": published }),
    )
}

pub fn origin(configuration: &Configuration) -> Result<Url> {
    let address = Url::parse(&configuration.app_runtime_url)
        .map_err(|error| Error::invalid(error.to_string()))?;
    if !matches!(address.scheme(), "http" | "https")
        || !address.username().is_empty()
        || address.password().is_some()
        || address.query().is_some()
        || address.fragment().is_some()
        || address.path() != "/"
    {
        return Err(Error::invalid(
            "PLATFORM_APP_RUNTIME_URL must be the private auth proxy HTTP(S) origin".into(),
        ));
    }
    Ok(address)
}

async fn update(configuration: &Configuration, job: &Job, body: Option<Value>) -> Result<()> {
    let mut url = origin(configuration)?;
    url.set_path(&format!(
        "/.well-known/widefleet/auth/apps/{}",
        job.hostname()?
    ));
    let key = tokio::fs::read_to_string(&configuration.runtime_key_file).await?;
    if key.trim().len() < 32 {
        return Err(Error::invalid("Auth proxy key is invalid".into()));
    }
    let client = reqwest::Client::builder()
        .redirect(reqwest::redirect::Policy::none())
        .timeout(Duration::from_secs(30))
        .build()?;
    // Immediately after losing a node, workerd can serve HTTP before auth KV
    // accepts writes. Only retry this idempotent PUT/DELETE on a transient 503.
    let deadline = tokio::time::Instant::now() + Duration::from_secs(30);
    loop {
        let request = match &body {
            Some(body) => client.put(url.clone()).json(body),
            None => client.delete(url.clone()),
        };
        let status = request.bearer_auth(key.trim()).send().await?.status();
        if status.is_success() {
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

pub async fn publish(configuration: &Configuration, job: &Job) -> Result<()> {
    update(configuration, job, Some(publication(job)?)).await
}

pub async fn remove(configuration: &Configuration, job: &Job) -> Result<()> {
    update(configuration, job, None).await
}

pub fn marker(job: &Job) -> Result<String> {
    let access = job
        .access
        .as_ref()
        .ok_or_else(|| Error::invalid("App job has no access rules".into()))?;
    Ok(format!("{}:{}", job.app_id()?, access.revision))
}

fn confirmed(status: u16, revision: &str, expected: &str) -> bool {
    matches!(status, 302 | 401) && revision == expected
}

fn observation(status: u16, revision: &str) -> String {
    let revision = Some(revision)
        .filter(|value| {
            !value.is_empty()
                && value.len() <= 96
                && value
                    .bytes()
                    .all(|byte| byte.is_ascii_alphanumeric() || matches!(byte, b'-' | b':'))
        })
        .unwrap_or("missing or invalid");
    format!("HTTP status {status}; observed access revision {revision}")
}

pub async fn verify(configuration: &Configuration, job: &Job) -> Result<()> {
    let expected = marker(job)?;
    if job.access.as_ref().is_some_and(|access| {
        access.revision == 0 && access.groups.is_empty() && access.people.is_empty()
    }) {
        // KV publication confirms the initial unrestricted rule. Later access
        // changes additionally verify that ingress serves the requested revision.
        return Ok(());
    }
    let url = if configuration.external_routing {
        format!(
            "https://{}:{}",
            job.hostname()?,
            configuration.app_https_port
        )
    } else {
        configuration.proxy_url.clone()
    };
    let origin = Url::parse(&url).map_err(|error| Error::invalid(error.to_string()))?;
    if origin.scheme() != "https"
        || !origin.username().is_empty()
        || origin.password().is_some()
        || origin.path() != "/"
        || origin.query().is_some()
        || origin.fragment().is_some()
    {
        return Err(Error::invalid(
            "PLATFORM_PROXY_URL must be a private HTTPS origin".into(),
        ));
    }
    // Only private Traefik has an internal DNS name outside the certificate.
    // Probe external ingress with the public hostname and never follow SSO.
    let client = reqwest::Client::builder()
        .danger_accept_invalid_certs(!configuration.external_routing)
        // HTTP/2 derives :authority from the private URL instead of the app Host.
        .http1_only()
        .redirect(reqwest::redirect::Policy::none())
        .no_proxy()
        .timeout(Duration::from_secs(2))
        .build()?;
    let host = match configuration.app_https_port {
        443 => job.hostname()?.to_owned(),
        port => format!("{}:{port}", job.hostname()?),
    };
    let mut last_observation = String::from("no probe response");
    for _ in 0..30 {
        match client
            .get(origin.clone())
            .header("host", &host)
            .send()
            .await
        {
            Ok(response) => {
                let revision = response
                    .headers()
                    .get("x-widefleet-access-revision")
                    .and_then(|v| v.to_str().ok())
                    .unwrap_or_default();
                let status = response.status().as_u16();
                if confirmed(status, revision, &expected) {
                    return Ok(());
                }
                last_observation = observation(status, revision);
            }
            Err(error) => last_observation = error.to_string(),
        }
        tokio::time::sleep(Duration::from_millis(500)).await;
    }
    Err(Error::invalid(format!(
        "The auth proxy has not confirmed the requested app access rules ({expected}): {last_observation}; retry after checking the private proxy connection"
    )))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn publishes_exact_group_names() -> Result<()> {
        let mut job: Job = serde_json::from_value(json!({
            "id": uuid::Uuid::new_v4(), "organizationId": uuid::Uuid::new_v4(), "appId": uuid::Uuid::new_v4(),
            "kind": "configure", "hostname": "review.notes.apps.example.test", "attempt": 1,
            "leaseToken": uuid::Uuid::new_v4(), "leaseUntil": "2099-01-01T00:00:00Z",
            "access": { "revision": 7, "groups": ["team&allowed_groups=other", "engineering"] }
        }))?;
        let published = publication(&job)?;
        assert_eq!(
            published["access"]["groups"],
            json!(["team&allowed_groups=other", "engineering"])
        );
        assert!(published.get("upstream").is_none());
        job.access = None;
        assert!(publication(&job).is_err());
        Ok(())
    }

    #[test]
    fn publishes_the_people_a_rule_names() -> Result<()> {
        let job: Job = serde_json::from_value(json!({
            "id": uuid::Uuid::new_v4(), "organizationId": uuid::Uuid::new_v4(), "appId": uuid::Uuid::new_v4(),
            "kind": "configure", "hostname": "notes.apps.example.test", "attempt": 1,
            "leaseToken": uuid::Uuid::new_v4(), "leaseUntil": "2099-01-01T00:00:00Z",
            "access": {
                "revision": 3, "groups": [],
                "people": [{ "issuer": "https://login.example.test/tenant/v2.0", "subject": "person-1" }]
            }
        }))?;
        assert_eq!(
            publication(&job)?["access"]["people"],
            json!([{ "issuer": "https://login.example.test/tenant/v2.0", "subject": "person-1" }])
        );
        Ok(())
    }

    #[test]
    fn reads_and_publishes_rules_without_people_as_before() -> Result<()> {
        let rule = json!({ "revision": 2, "groups": ["engineering"] });
        let job: Job = serde_json::from_value(json!({
            "id": uuid::Uuid::new_v4(), "organizationId": uuid::Uuid::new_v4(), "appId": uuid::Uuid::new_v4(),
            "kind": "configure", "hostname": "notes.apps.example.test", "attempt": 1,
            "leaseToken": uuid::Uuid::new_v4(), "leaseUntil": "2099-01-01T00:00:00Z",
            "access": rule
        }))?;
        assert!(
            job.access
                .as_ref()
                .is_some_and(|access| access.people.is_empty())
        );
        // A runtime that reads only groups accepts the rule.
        assert_eq!(publication(&job)?["access"], rule);
        Ok(())
    }

    #[test]
    fn accepts_only_an_unauthenticated_response_from_the_expected_route() {
        assert!(confirmed(302, "app:2", "app:2"));
        assert!(confirmed(401, "app:2", "app:2"));
        assert!(!confirmed(302, "app:1", "app:2"));
        assert!(!confirmed(200, "app:2", "app:2"));
        assert!(!confirmed(500, "app:2", "app:2"));
    }

    #[test]
    fn reports_only_valid_revisions() {
        assert_eq!(
            observation(503, "app:1"),
            "HTTP status 503; observed access revision app:1"
        );
        assert_eq!(
            observation(302, "secret=session"),
            "HTTP status 302; observed access revision missing or invalid"
        );
    }
}
