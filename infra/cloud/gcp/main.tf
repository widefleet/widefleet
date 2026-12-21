variable "project_id" { type = string }
variable "region" { type = string }
variable "deletion_protection" {
  type        = bool
  default     = true
  description = "Protect GKE and Cloud SQL from deletion. Apply false before destroying the deployment."
}
variable "name" {
  type    = string
  default = "widefleet"
  validation {
    condition     = can(regex("^[a-z][a-z0-9-]{1,18}[a-z0-9]$", var.name))
    error_message = "Use 3 to 20 lowercase letters, digits or hyphens, starting with a letter and ending with a letter or digit."
  }
}

provider "google" {
  project = var.project_id
  region  = var.region
}

data "google_project" "current" {
  project_id = var.project_id
}

resource "google_project_service" "api" {
  for_each           = toset(["compute", "container", "servicenetworking", "sqladmin", "storage", "dns", "certificatemanager", "iam", "iamcredentials"])
  service            = "${each.key}.googleapis.com"
  disable_on_destroy = false
}

resource "google_compute_network" "private" {
  depends_on              = [google_project_service.api]
  name                    = var.name
  auto_create_subnetworks = false
}

resource "google_compute_subnetwork" "nodes" {
  name                     = var.name
  network                  = google_compute_network.private.id
  ip_cidr_range            = "10.0.0.0/20"
  private_ip_google_access = true
  secondary_ip_range {
    range_name    = "pods"
    ip_cidr_range = "10.4.0.0/14"
  }
  secondary_ip_range {
    range_name    = "services"
    ip_cidr_range = "10.8.0.0/20"
  }
}

resource "google_compute_router" "router" {
  name    = var.name
  network = google_compute_network.private.id
}

resource "google_compute_router_nat" "egress" {
  name                               = var.name
  router                             = google_compute_router.router.name
  nat_ip_allocate_option             = "AUTO_ONLY"
  source_subnetwork_ip_ranges_to_nat = "ALL_SUBNETWORKS_ALL_IP_RANGES"
}

resource "google_service_account" "node" {
  depends_on = [google_project_service.api]
  account_id = "${var.name}-nodes"
}

resource "google_project_iam_member" "node" {
  project = var.project_id
  role    = "roles/container.defaultNodeServiceAccount"
  member  = "serviceAccount:${google_service_account.node.email}"
}

resource "google_container_cluster" "wf" {
  depends_on          = [google_compute_router_nat.egress, google_project_iam_member.node]
  name                = var.name
  location            = var.region
  network             = google_compute_network.private.id
  subnetwork          = google_compute_subnetwork.nodes.id
  enable_autopilot    = true
  deletion_protection = var.deletion_protection
  networking_mode     = "VPC_NATIVE"
  ip_allocation_policy {
    cluster_secondary_range_name  = "pods"
    services_secondary_range_name = "services"
  }
  private_cluster_config {
    enable_private_nodes    = true
    enable_private_endpoint = false
    master_ipv4_cidr_block  = "172.16.0.0/28"
  }
  cluster_autoscaling {
    auto_provisioning_defaults {
      service_account = google_service_account.node.email
      oauth_scopes    = ["https://www.googleapis.com/auth/cloud-platform"]
    }
  }
  gateway_api_config { channel = "CHANNEL_STANDARD" }
}

resource "google_storage_bucket" "wf" {
  depends_on                  = [google_project_service.api]
  name                        = "${var.project_id}-${var.name}"
  location                    = var.region
  uniform_bucket_level_access = true
  public_access_prevention    = "enforced"
}

resource "google_storage_bucket_iam_member" "storage" {
  depends_on = [google_container_cluster.wf]
  for_each   = toset(["roles/storage.objectUser", "roles/storage.legacyBucketReader"])
  bucket     = google_storage_bucket.wf.name
  role       = each.key
  member     = "principal://iam.googleapis.com/projects/${data.google_project.current.number}/locations/global/workloadIdentityPools/${var.project_id}.svc.id.goog/subject/ns/widefleet/sa/widefleet-storage"
}

resource "google_storage_bucket_iam_member" "control" {
  for_each = google_storage_bucket_iam_member.storage
  bucket   = google_storage_bucket.wf.name
  role     = each.key
  member   = "serviceAccount:${google_service_account.control.email}"
}
