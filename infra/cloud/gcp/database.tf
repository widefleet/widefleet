resource "google_compute_global_address" "database" {
  name          = "${var.name}-database"
  purpose       = "VPC_PEERING"
  address_type  = "INTERNAL"
  prefix_length = 16
  network       = google_compute_network.private.id
}

resource "google_service_networking_connection" "database" {
  network                 = google_compute_network.private.id
  service                 = "servicenetworking.googleapis.com"
  reserved_peering_ranges = [google_compute_global_address.database.name]
}

resource "google_sql_database_instance" "postgres" {
  depends_on          = [google_service_networking_connection.database]
  name                = var.name
  region              = var.region
  database_version    = "POSTGRES_17"
  deletion_protection = var.deletion_protection
  settings {
    edition         = "ENTERPRISE"
    tier            = "db-custom-2-7680"
    data_api_access = "ALLOW_DATA_API"
    database_flags {
      name  = "cloudsql.iam_authentication"
      value = "on"
    }
    ip_configuration {
      ipv4_enabled    = false
      private_network = google_compute_network.private.id
      ssl_mode        = "ENCRYPTED_ONLY"
      server_ca_mode  = "GOOGLE_MANAGED_INTERNAL_CA"
    }
    backup_configuration {
      enabled                        = true
      point_in_time_recovery_enabled = true
    }
  }
}

resource "google_sql_database" "wf" {
  # PostgreSQL cannot drop the role while this database still grants it privileges.
  depends_on = [google_sql_user.wf]
  name       = "widefleet"
  instance   = google_sql_database_instance.postgres.name
}

resource "google_service_account" "control" {
  depends_on                   = [google_project_service.api, data.google_service_account.bootstrap]
  account_id                   = "${var.name}-control"
  create_ignore_already_exists = var.bootstrap_control_uid != ""
  lifecycle {
    postcondition {
      condition     = var.bootstrap_control_uid == "" || self.unique_id == var.bootstrap_control_uid
      error_message = "The control account changed during installation."
    }
  }
}

resource "google_service_account_iam_member" "control" {
  depends_on         = [google_container_cluster.wf]
  service_account_id = google_service_account.control.name
  role               = "roles/iam.workloadIdentityUser"
  member             = "serviceAccount:${var.project_id}.svc.id.goog[widefleet/widefleet-control]"
}

resource "google_project_iam_member" "database" {
  for_each = toset(["roles/cloudsql.client", "roles/cloudsql.instanceUser"])
  project  = var.project_id
  role     = each.key
  member   = "serviceAccount:${google_service_account.control.email}"
  condition {
    title      = "widefleet-database"
    expression = "resource.type == 'sqladmin.googleapis.com/Instance' && resource.name == 'projects/${var.project_id}/instances/${google_sql_database_instance.postgres.name}'"
  }
}

resource "google_sql_user" "wf" {
  name     = trimsuffix(google_service_account.control.email, ".gserviceaccount.com")
  instance = google_sql_database_instance.postgres.name
  type     = "CLOUD_IAM_SERVICE_ACCOUNT"
}

# Infrastructure Manager runs the grants as its own deployment service account.
data "google_client_openid_userinfo" "installer" {}

resource "google_sql_user" "installer" {
  name           = trimsuffix(data.google_client_openid_userinfo.installer.email, ".gserviceaccount.com")
  instance       = google_sql_database_instance.postgres.name
  type           = "CLOUD_IAM_SERVICE_ACCOUNT"
  database_roles = ["cloudsqlsuperuser"]
}

resource "google_sql_provision_script" "grants" {
  depends_on = [google_sql_user.installer]
  instance   = google_sql_database_instance.postgres.name
  database   = google_sql_database.wf.name
  script     = <<-SQL
    GRANT CREATE ON DATABASE widefleet TO "${google_sql_user.wf.name}";
    GRANT USAGE, CREATE ON SCHEMA public TO "${google_sql_user.wf.name}";
  SQL
}
