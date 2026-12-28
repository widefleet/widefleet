use platform_core::{Error, Result, model::Job};
use serde_json::{Value, json};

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
}
