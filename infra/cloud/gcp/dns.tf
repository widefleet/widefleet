variable "dns_zone" {
  description = "Name of the existing Cloud DNS public managed zone."
  type        = string
}

data "google_dns_managed_zone" "zone" {
  depends_on = [google_project_service.api]
  name       = var.dns_zone
}

locals {
  host    = "${var.name}.${trimsuffix(data.google_dns_managed_zone.zone.dns_name, ".")}"
  apps    = "apps.${local.host}"
  domains = { control = local.host, runtime = local.apps }
  hosts   = { control = local.host, runtime = "*.${local.apps}" }
}

resource "google_compute_global_address" "gateway" {
  depends_on = [google_project_service.api]
  name       = var.name
}

resource "google_dns_record_set" "gateway" {
  for_each     = local.hosts
  name         = "${each.value}."
  managed_zone = data.google_dns_managed_zone.zone.name
  type         = "A"
  ttl          = 300
  rrdatas      = [google_compute_global_address.gateway.address]
}

resource "google_certificate_manager_dns_authorization" "host" {
  for_each = local.domains
  name     = "${var.name}-${each.key}"
  domain   = each.value
}

resource "google_dns_record_set" "proof" {
  for_each     = google_certificate_manager_dns_authorization.host
  managed_zone = data.google_dns_managed_zone.zone.name
  name         = each.value.dns_resource_record[0].name
  type         = each.value.dns_resource_record[0].type
  ttl          = 300
  rrdatas      = [each.value.dns_resource_record[0].data]
}

resource "google_certificate_manager_certificate" "https" {
  depends_on = [google_dns_record_set.proof]
  name       = var.name
  managed {
    domains            = values(local.hosts)
    dns_authorizations = [for auth in google_certificate_manager_dns_authorization.host : auth.id]
  }
}

resource "google_certificate_manager_certificate_map" "https" {
  depends_on = [google_project_service.api]
  name       = var.name
}

resource "google_certificate_manager_certificate_map_entry" "host" {
  for_each     = local.hosts
  name         = "${var.name}-${each.key}"
  map          = google_certificate_manager_certificate_map.https.name
  certificates = [google_certificate_manager_certificate.https.id]
  hostname     = each.value
}
