mock_provider "google" {
  mock_resource "google_compute_network" { defaults = { id = "projects/example/global/networks/widefleet" } }
  mock_resource "google_service_account" { defaults = { name = "projects/example/serviceAccounts/control@example.iam.gserviceaccount.com", email = "control@example.iam.gserviceaccount.com" } }
  mock_data "google_dns_managed_zone" { defaults = { dns_name = "example.test." } }
  mock_resource "google_container_cluster" { defaults = { master_auth = [{ cluster_ca_certificate = "Y2E=" }] } }
  mock_resource "google_certificate_manager_dns_authorization" { defaults = { dns_resource_record = [{ name = "_acme.example.test.", type = "CNAME", data = "example.test." }] } }
  mock_resource "google_storage_bucket" { defaults = { project_number = 123456789 } }
  mock_data "google_client_openid_userinfo" { defaults = { email = "installer@example.iam.gserviceaccount.com" } }
}
mock_provider "helm" {}
mock_provider "kubernetes" {
  mock_data "kubernetes_secret_v1" { defaults = { data = { "setup-url" = "https://apps.example.test/setup/passkey#token=test" } } }
}
variables {
  project_id  = "widefleet-demo-project"
  region      = "us-central1"
  dns_zone    = "example"
  owner_email = "owner@example.test"
}
run "install" {
  command = apply
  assert {
    condition     = !google_service_account.control.create_ignore_already_exists && !google_service_account.node.create_ignore_already_exists
    error_message = "Never take over existing accounts by default."
  }
  assert {
    condition     = helm_release.wf.repository == "oci://registry-1.docker.io/widefleet" && helm_release.wf.chart == "widefleet" && helm_release.wf.version == local.version
    error_message = "Install the matching Helm chart from Docker Hub."
  }
  assert {
    condition     = output.setup_url == "https://apps.example.test/setup/passkey#token=test" && yamldecode(helm_release.wf.values[0]).database.url == "postgres://control%40example.iam@cloudsql/widefleet"
    error_message = "Use the chart's setup link and the control identity for Cloud SQL."
  }
  assert {
    condition     = length(google_dns_record_set.gateway) == 2 && output.platform_url == "https://apps.example.test"
    error_message = "The portal and app wildcard must point at the gateway."
  }
  assert {
    condition     = google_sql_user.wf.type == "CLOUD_IAM_SERVICE_ACCOUNT" && google_sql_user.installer.name == "installer@example.iam"
    error_message = "Use IAM database authentication."
  }
  assert {
    condition     = startswith(google_storage_bucket_iam_member.storage["roles/storage.objectUser"].member, "principal://iam.googleapis.com/projects/123456789/")
    error_message = "Grant bucket access to the runtime identity in the deployment project."
  }
  assert {
    condition     = google_container_cluster.wf.deletion_protection && google_sql_database_instance.postgres.deletion_protection
    error_message = "Protect the cluster and database by default."
  }
  assert {
    condition     = !google_storage_bucket.wf.force_destroy && yamldecode(helm_release.wf.values[0]).controlPlane.retainClaim
    error_message = "Keep the control disk and refuse to empty the app bucket by default."
  }
}

run "prepare_for_deletion" {
  command = apply
  variables { deletion_protection = false }
  assert {
    condition     = !google_container_cluster.wf.deletion_protection && !google_sql_database_instance.postgres.deletion_protection
    error_message = "Allow the operator to remove both resources after an explicit update."
  }
  assert {
    condition     = google_storage_bucket.wf.force_destroy && !yamldecode(helm_release.wf.values[0]).controlPlane.retainClaim
    error_message = "On destroy, remove the control disk before GKE and empty the app bucket."
  }
}

run "installer_accounts" {
  state_key = "installer"
  command   = apply
  variables {
    bootstrap_node_uid    = "1001"
    bootstrap_control_uid = "1002"
  }
  override_data {
    target = data.google_service_account.bootstrap["nodes"]
    values = { unique_id = "1001", disabled = false }
  }
  override_data {
    target = data.google_service_account.bootstrap["control"]
    values = { unique_id = "1002", disabled = false }
  }
  override_resource {
    target = google_service_account.node
    values = { unique_id = "1001", email = "nodes@example.iam.gserviceaccount.com" }
  }
  override_resource {
    target = google_service_account.control
    values = { name = "projects/example/serviceAccounts/control@example.iam.gserviceaccount.com", unique_id = "1002", email = "control@example.iam.gserviceaccount.com" }
  }
  assert {
    condition     = google_service_account.node.create_ignore_already_exists && google_service_account.control.create_ignore_already_exists
    error_message = "Manage the accounts created by the installer."
  }
}

run "reject_replaced_account" {
  command = plan
  variables { bootstrap_control_uid = "1002" }
  override_data {
    target = data.google_service_account.bootstrap["control"]
    values = { unique_id = "9999", disabled = false }
  }
  expect_failures = [data.google_service_account.bootstrap["control"]]
}
