variable "owner_email" {
  type = string
  validation {
    condition     = can(regex("^[^@ ]+@[^@ ]+[.][^@ ]+$", var.owner_email))
    error_message = "Enter the email of the first administrator."
  }
}

data "google_client_config" "current" {
  depends_on = [google_container_cluster.wf]
}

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

resource "kubernetes_namespace_v1" "wf" {
  metadata { name = "widefleet" }
}

resource "kubernetes_service_account_v1" "storage" {
  metadata {
    namespace = kubernetes_namespace_v1.wf.metadata[0].name
    name      = "widefleet-storage"
  }
}

resource "random_id" "token" {
  for_each    = toset(["agent", "control"])
  byte_length = 32
}

resource "kubernetes_secret_v1" "wf" {
  for_each = toset(["credentials", "runtime", "agent", "bootstrap"])
  metadata {
    namespace = kubernetes_namespace_v1.wf.metadata[0].name
    name      = "widefleet-${each.key}"
  }
  data = {
    credentials = {
      "postgres-ca.pem" = google_sql_database_instance.postgres.server_ca_cert[0].cert
      DATABASE_URL      = "postgres://${google_sql_user.wf.name}:${random_password.database.result}@${google_sql_database_instance.postgres.private_ip_address}:5432/${google_sql_database.wf.name}?sslmode=verify-ca&uselibpqcompat=true&sslrootcert=/etc/widefleet/database/postgres-ca.pem"
    }
    runtime = {
      control-token       = random_id.token["control"].hex
      "installation.json" = jsonencode({ organizationId = "widefleet", controlToken = random_id.token["control"].hex })
    }
    agent     = { PLATFORM_AGENT_TOKEN = "agent_${random_id.token["agent"].hex}" }
    bootstrap = { "bootstrap.json" = jsonencode({ owner = { email = var.owner_email, name = "Administrator" } }) }
  }[each.key]
}

resource "helm_release" "wf" {
  depends_on = [kubernetes_secret_v1.wf, google_storage_bucket_iam_member.storage]
  name       = "wf"
  namespace  = kubernetes_namespace_v1.wf.metadata[0].name
  chart      = "${path.module}/../../helm/widefleet"
  timeout    = 1200
  values = [yamlencode({
    images = {
      controlPlane = "docker.io/widefleet/control-plane:${local.version}"
      runtime      = "docker.io/widefleet/runtime:${local.version}"
    }
    platformHost    = local.host
    appDomain       = local.host
    agentSecret     = "widefleet-agent"
    bootstrapSecret = "widefleet-bootstrap"
    ingress         = { enabled = false }
    controlPlane    = { env = { LOGIN_CODE_DELIVERY = "console" } }
    storage = {
      provider           = "gcs"
      serviceAccountName = kubernetes_service_account_v1.storage.metadata[0].name
      artifacts          = google_storage_bucket.wf.name
      fleets             = google_storage_bucket.wf.name
    }
  })]
}

locals {
  version = jsondecode(file("${path.module}/../../../package.json")).version
}

resource "helm_release" "gateway" {
  depends_on = [helm_release.wf, google_certificate_manager_certificate_map_entry.host]
  name       = "wf-gateway"
  namespace  = kubernetes_namespace_v1.wf.metadata[0].name
  chart      = "${path.module}/gateway"
  values = [yamlencode({
    hosts   = local.hosts
    address = google_compute_global_address.gateway.name
    certMap = google_certificate_manager_certificate_map.https.name
  })]
}

output "platform_url" { value = "https://${local.host}" }
