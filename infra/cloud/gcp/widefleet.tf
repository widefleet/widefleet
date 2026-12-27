variable "owner_email" {
  type = string
  validation {
    condition     = can(regex("^[^@ ]+@[^@ ]+[.][^@ ]+$", var.owner_email))
    error_message = "Enter the email of the first administrator."
  }
}

# Helm needs a token during refresh, even when changing cluster deletion protection.
# The endpoint and CA already provide the dependency on the cluster.
data "google_client_config" "current" {}

provider "kubernetes" {
  host                   = "https://${google_container_cluster.wf.endpoint}"
  cluster_ca_certificate = base64decode(google_container_cluster.wf.master_auth[0].cluster_ca_certificate)
  token                  = data.google_client_config.current.access_token
}

provider "helm" {
  kubernetes {
    host                   = "https://${google_container_cluster.wf.endpoint}"
    cluster_ca_certificate = base64decode(google_container_cluster.wf.master_auth[0].cluster_ca_certificate)
    token                  = data.google_client_config.current.access_token
  }
}

locals {
  version = jsondecode(file("${path.module}/../../../package.json")).version
}

resource "helm_release" "wf" {
  depends_on = [
    google_storage_bucket_iam_member.control, google_service_account_iam_member.control,
    google_project_iam_member.database, google_sql_provision_script.grants,
    google_certificate_manager_certificate_map_entry.host
  ]
  name             = "wf"
  namespace        = "widefleet"
  create_namespace = true
  repository       = "oci://registry-1.docker.io/widefleet"
  chart            = "widefleet"
  version          = local.version
  timeout          = 1200
  values = [yamlencode({
    platformHost          = local.host
    appDomain             = local.host
    ownerEmail            = var.owner_email
    createServiceAccounts = true
    database = {
      auth     = "gcp"
      instance = google_sql_database_instance.postgres.connection_name
      url      = "postgres://${urlencode(google_sql_user.wf.name)}@cloudsql/${google_sql_database.wf.name}"
    }
    ingress = { enabled = false }
    gateway = {
      className      = "gke-l7-global-external-managed"
      address        = google_compute_global_address.gateway.name
      certificateMap = google_certificate_manager_certificate_map.https.name
    }
    controlPlane = {
      retainClaim               = var.deletion_protection
      serviceAccountName        = "widefleet-control"
      serviceAccountAnnotations = { "iam.gke.io/gcp-service-account" = google_service_account.control.email }
    }
    storage = {
      initialize         = false
      provider           = "gcs"
      serviceAccountName = "widefleet-storage"
      artifacts          = google_storage_bucket.wf.name
      fleets             = google_storage_bucket.wf.name
    }
  })]
}

data "kubernetes_secret_v1" "bootstrap" {
  depends_on = [helm_release.wf]
  metadata {
    name      = "wf-bootstrap"
    namespace = "widefleet"
  }
}

output "platform_url" { value = "https://${local.host}" }
output "setup_url" {
  description = "One-time owner link. Limit access to the deployment until claimed."
  value       = data.kubernetes_secret_v1.bootstrap.data["setup-url"]
  sensitive   = true
}
