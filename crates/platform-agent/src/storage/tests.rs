use super::*;

fn s3() -> StorageOptions {
    StorageOptions {
        fleet_endpoint: Some("http://localhost:9000".into()),

        fleet_bucket: Some("fleet-test".into()),
        fleet_access_key: Some("test-key".into()),
        fleet_secret_key: Some("test-secret".into()),
        ..Default::default()
    }
}
fn azure() -> StorageOptions {
    StorageOptions {
        storage_provider: Provider::Azure,
        azure_account: Some("testaccount".into()),
        azure_container: Some("fleet-test".into()),
        ..Default::default()
    }
}
fn gcs() -> StorageOptions {
    StorageOptions {
        storage_provider: Provider::Gcs,
        gcs_bucket: Some("fleet-test".into()),
        ..Default::default()
    }
}

#[test]
fn preserves_s3_defaults() -> Result<()> {
    let storage = s3().resolve()?;
    let organization = "test-organization";
    assert_eq!(
        storage.bucket_url(organization),
        format!("s3://fleet-test/organizations/{organization}")
    );
    assert!(
        matches!(&storage,FleetStorage::S3{region,endpoint,..} if region=="us-east-1" && endpoint=="http://localhost:9000")
    );
    assert!(storage.object_store().is_ok());
    Ok(())
}

#[test]
fn cloud_backends_use_native_bucket_schemes_without_s3_flags_or_keys() -> Result<()> {
    for (options, scheme) in [(azure(), "az"), (gcs(), "gs")] {
        let storage = options.resolve()?;
        let expected = format!("{scheme}://fleet-test/organizations/test-organization");
        assert_eq!(storage.bucket_url("test-organization"), expected);
        assert!(
            !storage
                .environment()
                .iter()
                .any(|(key, _)| key.starts_with("AWS_"))
        );
    }
    Ok(())
}

#[test]
fn validates_provider_configuration_before_any_job() {
    assert!(StorageOptions::default().resolve().is_err());
    let mut options = azure();
    options.fleet_endpoint = Some("http://unrelated-s3:9000".into());
    assert!(options.resolve().is_err());
    let mut options = gcs();
    options.gcs_bucket = Some("bucket/another-prefix".into());
    assert!(options.resolve().is_err());
    let mut options = azure();
    options.azure_container = Some("invalid_container".into());
    assert!(options.resolve().is_err());
}

#[test]
fn azure_supports_account_keys_and_explicit_managed_identities() -> Result<()> {
    let mut options = azure();
    options.azure_access_key = Some("dGVzdC1rZXk=".into());
    let storage = options.resolve()?;
    assert!(
        storage
            .environment()
            .contains(&("AZURE_STORAGE_ACCESS_KEY".into(), "dGVzdC1rZXk=".into()))
    );
    assert!(storage.object_store().is_ok());
    options.azure_client_id = Some(Uuid::nil().to_string());
    assert!(options.resolve().is_err());
    options.azure_access_key = None;
    let storage = options.resolve()?;
    assert!(
        storage
            .environment()
            .contains(&("AZURE_CLIENT_ID".into(), Uuid::nil().to_string()))
    );
    options.azure_tenant_id = Some(Uuid::nil().to_string());
    assert!(options.resolve().is_err());
    Ok(())
}

#[test]
fn gcs_requires_a_readable_local_file() -> Result<()> {
    let file = tempfile::NamedTempFile::new()?;
    let mut options = gcs();
    options.google_credentials = Some(file.path().into());
    let storage = options.resolve()?;
    assert_eq!(
        storage.environment(),
        vec![(
            "GOOGLE_APPLICATION_CREDENTIALS".into(),
            file.path().to_string_lossy().into_owned()
        )]
    );
    drop(file);
    assert!(options.resolve().is_err());
    Ok(())
}

#[test]
fn azure_workload_identity_mounts_the_live_token_file() -> Result<()> {
    let file = tempfile::NamedTempFile::new()?;
    let mut options = azure();
    options.azure_client_id = Some(Uuid::nil().to_string());
    options.azure_tenant_id = Some(Uuid::nil().to_string());
    options.azure_token_file = Some(file.path().into());
    let storage = options.resolve()?;
    assert!(storage.environment().contains(&(
        "AZURE_FEDERATED_TOKEN_FILE".into(),
        file.path().to_string_lossy().into_owned()
    )));

    Ok(())
}
