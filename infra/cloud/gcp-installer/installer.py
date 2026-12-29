"""Widefleet installer running inside the user's Google Cloud Shell."""

import base64
import ipaddress
import json
import os
import re
import secrets
import socket
import ssl
import subprocess
import tempfile
import threading
import time
import uuid
from contextlib import closing
from http.client import HTTPException, HTTPSConnection
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.error import HTTPError
from urllib.parse import urlencode
from urllib.request import HTTPRedirectHandler, Request, build_opener

ROOT = Path(__file__).resolve().parent
PORT = 8080
REGIONS = {
    "europe-west3": "Frankfurt",
    "europe-west1": "Belgium",
    "europe-west4": "Netherlands",
    "europe-west2": "London",
    "europe-north1": "Finland",
    "us-central1": "Iowa",
    "us-east4": "Northern Virginia",
    "us-west1": "Oregon",
    "asia-northeast1": "Tokyo",
    "asia-southeast1": "Singapore",
    "australia-southeast1": "Sydney",
}
SERVICES = {
    name + ".googleapis.com"
    for name in (
        "config",
        "cloudbuild",
        "cloudquotas",
        "compute",
        "container",
        "servicenetworking",
        "sqladmin",
        "storage",
        "dns",
        "certificatemanager",
        "iam",
        "iamcredentials",
    )
}
CONFIG = "config.googleapis.com/v1"
PROJECTS = "cloudresourcemanager.googleapis.com/v1/projects"
IAM = "iam.googleapis.com/v1/projects"
PROJECT_ROLES = [
    "roles/config.agent",
    "roles/compute.networkAdmin",
    "roles/container.admin",
    "roles/cloudsql.admin",
    "roles/certificatemanager.editor",
    "roles/dns.admin",
    "roles/serviceusage.serviceUsageConsumer",
]
BOOTSTRAP_PERMISSIONS = {
    "iam.roles.create",
    "iam.roles.delete",
    "iam.serviceAccounts.create",
    "iam.serviceAccounts.get",
    "iam.serviceAccounts.delete",
    "iam.serviceAccounts.actAs",
    "iam.serviceAccounts.getIamPolicy",
    "iam.serviceAccounts.setIamPolicy",
    "resourcemanager.projects.getIamPolicy",
    "resourcemanager.projects.setIamPolicy",
}
GRANTS = "api.getAttribute('iam.googleapis.com/modifiedGrantsByRole', [])"
USAGE = "serviceusage.googleapis.com/v1"
PROJECT_ID = r"[a-z][a-z0-9-]{4,28}[a-z0-9]"
DOMAIN = r"(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}"


def account_roles(project, suffix):
    # Keep policy writes for Workload Identity on the control account itself.
    # Restrict project IAM changes to the node and database bindings in Terraform.
    return {
        "project": {
            "id": "widefleetProvisioner_" + suffix,
            "permissions": [
                "resourcemanager.projects.get",
                "resourcemanager.projects.getIamPolicy",
                "resourcemanager.projects.setIamPolicy",
                "iam.serviceAccounts.create",
                "iam.serviceAccounts.get",
                "iam.serviceAccounts.list",
                "storage.buckets.getIamPolicy",
                "storage.buckets.setIamPolicy",
                "serviceusage.services.enable",
            ],
            "condition": (
                f"{GRANTS}.hasOnly([]) || "
                "(resource.type == 'cloudresourcemanager.googleapis.com/Project' && "
                f"{GRANTS}.hasOnly(['roles/container.defaultNodeServiceAccount', "
                "'roles/cloudsql.client', 'roles/cloudsql.instanceUser'])) || "
                "(resource.type == 'storage.googleapis.com/Bucket' && "
                f"resource.name == 'projects/_/buckets/{project}-widefleet' && "
                f"{GRANTS}.hasOnly(['roles/storage.objectUser', 'roles/storage.legacyBucketReader']))"
            ),
        },
        "widefleet-control": {
            "id": "widefleetControl_" + suffix,
            "permissions": [
                "iam.serviceAccounts.getIamPolicy",
                "iam.serviceAccounts.setIamPolicy",
                "iam.serviceAccounts.delete",
            ],
            "condition": f"{GRANTS}.hasOnly(['roles/iam.workloadIdentityUser'])",
        },
        "widefleet-nodes": {
            "id": "widefleetNodes_" + suffix,
            "permissions": ["iam.serviceAccounts.actAs", "iam.serviceAccounts.delete"],
        },
    }


class Problem(Exception):
    """Only these messages are safe to show in Web Preview."""

    def __init__(self, message, category="setup_failed"):
        super().__init__(message)
        self.category = category


class Forbidden(Problem):
    """Google explicitly rejected the request before accepting the operation."""


class NoRedirect(HTTPRedirectHandler):
    def redirect_request(self, *args):
        return None


class Google:
    def __init__(self):
        self.opener = build_opener(NoRedirect)
        self.refresh = 0
        self.suffix = secrets.token_hex(5)

    def authorize(self):
        if time.monotonic() >= self.refresh:
            try:
                result = subprocess.run(
                    ["gcloud", "auth", "print-access-token"],
                    capture_output=True,
                    timeout=100,
                    check=True,
                    text=True,
                )
            except (OSError, subprocess.SubprocessError):
                raise Problem(
                    "Authorize Cloud Shell to use Google Cloud. If this session is "
                    "untrusted, reopen the installer and review Google's trust prompt."
                )
            self.token = result.stdout.strip()
            self.refresh = time.monotonic() + 180

    def request(self, path, body=None, *, optional=False, method=None):
        self.authorize()
        request = Request(
            "https://" + path,
            None if body is None else json.dumps(body).encode(),
            method=method,
            headers={"Authorization": "Bearer " + self.token, "Content-Type": "application/json"},
        )
        try:
            with self.opener.open(request, timeout=30) as response:
                return json.loads(response.read() or b"{}")
        except HTTPError as error:
            if optional and error.code == 404:
                return None
            if error.code == 401:
                self.refresh = 0
            service = path.split("/")[0]
            category, hint = {
                401: ("authentication", "Renew your Google authorization."),
                403: ("permission_denied", "Check API activation and your permissions."),
                409: ("conflict", "A resource may already exist."),
                429: ("rate_limit", "Check project quotas or try again later."),
            }.get(error.code, ("api_error", ""))
            failure = Forbidden if error.code == 403 else Problem
            raise failure(f"Google returned {error.code} for {service}. {hint}".strip(), category)
        except (OSError, ValueError):
            raise Problem("Could not confirm Google's response. Check your connection.", "connection")

    def items(self, path, key, **params):
        while True:
            page = self.request(path + "?" + urlencode(params))
            yield from page.get(key, [])
            if not page.get("nextPageToken"):
                break
            params["pageToken"] = page["nextPageToken"]

    def projects(self):
        return sorted(
            item["projectId"]
            for item in self.items(PROJECTS, "projects")
            if item.get("lifecycleState") == "ACTIVE"
            and re.fullmatch(PROJECT_ID, item["projectId"])
        )

    def options(self, project):
        if not project or not re.fullmatch(PROJECT_ID, project):
            raise Problem("Choose a Google Cloud project.")
        info = self.request(f"{PROJECTS}/{project}")
        if info.get("lifecycleState") != "ACTIVE":
            raise Problem("Choose an active project.")
        billing = self.request(f"cloudbilling.googleapis.com/v1/projects/{project}/billingInfo")
        if not billing.get("billingEnabled"):
            raise Problem("Link an active billing account to this project first.")
        services = {
            s["config"]["name"]
            for s in self.items(
                f"{USAGE}/projects/{info['projectNumber']}/services",
                "services",
                filter="state:ENABLED",
                pageSize=200,
            )
        }
        required = {"dns.googleapis.com", "iam.googleapis.com"} - services
        if required:
            return {"required": sorted(required)}
        zones = {}
        for zone in self.items(
            f"dns.googleapis.com/dns/v1/projects/{project}/managedZones", "managedZones"
        ):
            domain = zone["dnsName"].rstrip(".")
            if (
                zone.get("visibility") == "public"
                and re.fullmatch(DOMAIN, domain)
                and len(domain) <= 232
            ):
                zones[zone["name"]] = "apps." + domain
        accounts = list(
            self.items(f"iam.googleapis.com/v1/projects/{project}/serviceAccounts", "accounts")
        )
        if any(
            a["email"]
            in {
                f"widefleet-nodes@{project}.iam.gserviceaccount.com",
                f"widefleet-control@{project}.iam.gserviceaccount.com",
            }
            for a in accounts
        ):
            raise Problem("Widefleet service accounts already exist. Choose a clean project.")
        enabled = sorted(
            a["email"]
            for a in accounts
            if not a.get("disabled") and a["email"].endswith(f"@{project}.iam.gserviceaccount.com")
        )
        return {
            "number": info["projectNumber"],
            "zones": zones,
            "accounts": enabled,
            "missing": sorted(SERVICES - services),
        }

    def review(self, fields):
        account = fields.get("account", "auto")
        project, region, zone, email = (
            fields.get(k) for k in ("project", "region", "zone", "email")
        )
        if (
            region not in REGIONS
            or not email
            or len(email) > 254
            or not re.fullmatch(r"[^\s@]+@[^\s@.]+(?:\.[^\s@.]+)+", email)
        ):
            raise Problem("Choose a region and enter a valid administrator email.")
        options = self.options(project)
        if options.get("required"):
            raise Problem("Enable Cloud DNS and IAM in this project, then retry.")
        automatic = account == "auto"
        if (not automatic and account not in options["accounts"]) or zone not in options["zones"]:
            raise Problem(
                "Choose an enabled service account and a public DNS zone in this project."
            )
        host = options["zones"][zone]
        missing = options["missing"]
        permissions = {
            "config.locations.get",
            "config.deployments.create",
            "config.deployments.get",
            "config.operations.get",
            "config.revisions.get",
        }
        if missing:
            permissions.add("serviceusage.services.enable")
        if automatic:
            permissions.update(BOOTSTRAP_PERMISSIONS)
            account = f"widefleet-installer-{self.suffix}@{project}.iam.gserviceaccount.com"
            if account in options["accounts"]:
                raise Problem("The new deployment account already exists. Reopen the installer.")
        allowed = self.request(
            f"{PROJECTS}/{project}:testIamPermissions", {"permissions": sorted(permissions)}
        )
        denied = permissions.difference(allowed.get("permissions", []))
        if denied:
            raise Problem("Your Google account needs " + ", ".join(sorted(denied)) + ".")
        if not automatic:
            self.check_act_as(f"{IAM}/{project}/serviceAccounts/{account}")
        for name in (host, "*." + host, "_acme-challenge." + host):
            records = self.items(
                f"dns.googleapis.com/dns/v1/projects/{project}/managedZones/{zone}/rrsets",
                "rrsets",
                name=name + ".",
            )
            if any(r["name"] == name + "." for r in records):
                raise Problem(f"DNS records already exist at {name}. Choose another zone.")
        self.check_names(project, region, missing)
        return {
            "project": project,
            "region": region,
            "account": account,
            "automatic": automatic,
            "roles": PROJECT_ROLES if automatic else [],
            "customRoles": account_roles(project, self.suffix) if automatic else {},
            "email": email,
            "zone": zone,
            "host": host,
            "missing": missing,
            "number": options["number"],
        }

    def check_names(self, project, region, missing):
        location = f"projects/{project}/locations/{region}"
        if (
            "config.googleapis.com" not in missing
            and self.request(f"{CONFIG}/{location}", optional=True) is None
        ):
            raise Problem(
                "Infrastructure Manager is unavailable in this region. Choose another region."
            )
        for path, kind in [
            (f"{CONFIG}/{location}/deployments/widefleet", "deployment"),
            (
                f"compute.googleapis.com/compute/v1/projects/{project}/global/networks/widefleet",
                "network",
            ),
            (f"container.googleapis.com/v1/{location}/clusters/widefleet", "cluster"),
            (f"sqladmin.googleapis.com/v1/projects/{project}/instances/widefleet", "database"),
            (f"storage.googleapis.com/storage/v1/b/{project}-widefleet", "storage bucket"),
        ]:
            if path.split("/")[0] in missing:
                continue
            existing = self.request(path, optional=True)
            if existing is not None:
                if kind == "deployment":
                    detail = existing.get("stateDetail", "")
                    if "Service Networking Connection" in detail or (
                        existing.get("state") == "FAILED" and existing.get("deleteBuild")
                    ):
                        raise Problem(
                            "A previous uninstall is incomplete. Check Infrastructure Manager. "
                            "If Cloud SQL still holds the private connection, retry deletion "
                            "after Google releases it. This can take up to four days."
                        )
                raise Problem(f"A Widefleet {kind} already exists. Choose a clean project.")

    def check_act_as(self, path):
        act_as = "iam.serviceAccounts.actAs"
        allowed = self.request(f"{path}:testIamPermissions", {"permissions": [act_as]})
        if act_as not in allowed.get("permissions", []):
            raise Problem("You need Service Account User access to this deployment account.")

    def wait_for_account(self, path, uid):
        # IAM can return 403 or 404 until a newly created account has propagated.
        for delay in (1, 2, 4, 8, 16, 32, None):
            try:
                account = self.request(path)
            except Problem:
                if delay is None:
                    raise
                time.sleep(delay)
                continue
            if account.get("uniqueId") != uid or account.get("disabled"):
                raise Problem("A new service account changed during setup. Check project IAM.")
            return

    def updated_policy(self, path, member, bindings):
        policy = self.request(path + ":getIamPolicy", {"options": {"requestedPolicyVersion": 3}})
        if not policy.get("etag"):
            raise Problem("Google did not return an IAM policy version. Check project access.")
        policy["version"] = 3
        current = policy.setdefault("bindings", [])
        if any(member in b["members"] for b in current):
            raise Problem("The new deployment account already has access. Check project IAM.")
        for binding in bindings:
            existing = next(
                (
                    b
                    for b in current
                    if b["role"] == binding["role"]
                    and b.get("condition") == binding.get("condition")
                ),
                None,
            )
            if existing is None:
                current.append({**binding, "members": [member]})
            else:
                existing["members"].append(member)
        # Preserve unrelated grants and let Google reject concurrent edits.
        return {"policy": policy, "updateMask": "bindings,etag"}

    def check_blueprint(self, ref):
        # Only send the public release tag to GitHub. Google credentials stay on Google APIs.
        url = f"https://raw.githubusercontent.com/widefleet/widefleet/{ref}/infra/cloud/gcp/main.tf"
        try:
            with self.opener.open(url, timeout=15) as response:
                source = response.read(128 * 1024)
        except OSError:
            raise Problem(
                "Could not verify the Widefleet release. Check your connection and retry."
            )
        if not all(
            name in source
            for name in (b'variable "bootstrap_control_uid"', b'variable "bootstrap_node_uid"')
        ):
            raise Problem(
                "This release does not support automatic service accounts. Use a newer release."
            )

    def prepare_accounts(self, plan):
        project = plan["project"]
        iam = f"{IAM}/{project}"
        installer = plan["account"].split("@")[0]
        member = "serviceAccount:" + plan["account"]
        accounts = {}
        created = []
        project_write_started = False
        try:
            for name in (installer, "widefleet-control", "widefleet-nodes"):
                account = self.request(
                    iam + "/serviceAccounts", {"accountId": name, "serviceAccount": {}}
                )
                uid = account["uniqueId"]
                if not re.fullmatch(r"[0-9]+", uid) or account["email"] != (
                    f"{name}@{project}.iam.gserviceaccount.com"
                ):
                    raise Problem("Google returned an unexpected service account.")
                accounts[name] = uid
                created.append(f"{iam}/serviceAccounts/{uid}")
            for name, uid in accounts.items():
                self.wait_for_account(
                    f"{iam}/serviceAccounts/{name}@{project}.iam.gserviceaccount.com", uid
                )
            self.check_act_as(f"{iam}/serviceAccounts/{accounts[installer]}")

            project_bindings = [{"role": role} for role in plan["roles"]]
            for scope, spec in plan["customRoles"].items():
                role = self.request(
                    iam + "/roles",
                    {
                        "roleId": spec["id"],
                        "role": {
                            "title": f"Widefleet deployment ({scope})",
                            "includedPermissions": spec["permissions"],
                            "stage": "GA",
                        },
                    },
                )
                expected = f"projects/{project}/roles/{spec['id']}"
                if role["name"] != expected or set(role["includedPermissions"]) != set(
                    spec["permissions"]
                ):
                    raise Problem("Google returned unexpected deployment permissions.")
                created.append(
                    f"{IAM}/{project}/roles/{spec['id']}?" + urlencode({"etag": role["etag"]})
                )
                binding = {"role": expected}
                if "condition" in spec:
                    binding["condition"] = {
                        "title": "Widefleet resource bindings",
                        "expression": spec["condition"],
                    }
                if scope == "project":
                    project_bindings.append(binding)
                else:
                    path = f"{iam}/serviceAccounts/{accounts[scope]}"
                    policy = self.updated_policy(path, member, [binding])
                    self.request(path + ":setIamPolicy", policy)

            # Recheck the identities just before granting project-level access.
            for name, uid in accounts.items():
                self.wait_for_account(
                    f"{iam}/serviceAccounts/{name}@{project}.iam.gserviceaccount.com", uid
                )
            path = f"{PROJECTS}/{project}"
            policy = self.updated_policy(path, member, project_bindings)
            project_write_started = True
            self.request(path + ":setIamPolicy", policy)
            return {
                "bootstrap_control_uid": accounts["widefleet-control"],
                "bootstrap_node_uid": accounts["widefleet-nodes"],
            }
        except (Problem, KeyError, TypeError, ValueError) as error:
            # A lost response from setIamPolicy can mean access was already granted.
            # Only roll back resources known to have been created by this request.
            if not project_write_started or isinstance(error, Forbidden):
                for path in reversed(created):
                    try:
                        self.request(path, method="DELETE")
                    except Problem:
                        pass
            reason = str(error) if isinstance(error, Problem) else "Unexpected IAM response."
            raise Problem(
                f"Service account setup stopped. {reason} Check the listed accounts and "
                "custom roles in project IAM before trying again.",
                error.category if isinstance(error, Problem) else "unexpected_response",
            ) from None

    def create(self, plan, ref, request_id, bootstrap):
        project, region = plan["project"], plan["region"]
        location = f"projects/{project}/locations/{region}"
        inputs = {
            "project_id": project,
            "region": region,
            "dns_zone": plan["zone"],
            "owner_email": plan["email"],
            **bootstrap,
        }
        return self.request(
            f"{CONFIG}/{location}/deployments?deploymentId=widefleet&requestId={request_id}",
            {
                "serviceAccount": f"projects/{project}/serviceAccounts/{plan['account']}",
                "quotaValidation": "ENFORCED",
                "terraformBlueprint": {
                    "gitSource": {
                        "repo": "https://github.com/widefleet/widefleet.git",
                        "ref": ref,
                        "directory": "infra/cloud/gcp",
                    },
                    "inputValues": {k: {"inputValue": v} for k, v in inputs.items()},
                },
            },
        )

    def gateway_address(self, project):
        address = self.request(
            f"compute.googleapis.com/compute/v1/projects/{project}/global/addresses/widefleet"
        )["address"]
        if not ipaddress.IPv4Address(address).is_global:
            raise Problem("Check the public IP of the Widefleet gateway.")
        return address

    @staticmethod
    def healthy(host, address):
        # Use the gateway IP for the socket and the DNS name for TLS verification.
        # Never send Google credentials or the private setup token to a health endpoint.
        connection = HTTPSConnection(host, timeout=8)
        try:
            if set(socket.gethostbyname_ex(host)[2]) != {address}:
                return False
            with socket.create_connection((address, 443), timeout=8) as sock:
                connection.sock = ssl.create_default_context().wrap_socket(
                    sock, server_hostname=host
                )
                connection.request("GET", "/healthz")
                with connection.getresponse() as response:
                    return response.status == 200
        except (OSError, HTTPException):
            return False
        finally:
            connection.close()

    def setup(self, plan, deployment):
        revision = deployment.get("latestRevision", "")
        # A completed operation can return a failed deployment with no operation error.
        # Classify known failures without exposing raw Terraform logs or input values.
        if deployment.get("state") == "FAILED":
            detail = deployment.get("stateDetail", "")
            if "iam.serviceAccounts.setIamPolicy" in detail:
                raise Problem(
                    "The deployment account cannot bind the Kubernetes identity on "
                    "widefleet-control. Check its service account IAM permissions and "
                    "retry the existing deployment in Infrastructure Manager.",
                    "permission_denied",
                )
            if "SERVICE_DISABLED" in detail:
                for service in sorted(SERVICES):
                    if f"service:{service}" in detail:
                        raise Problem(
                            f"Google reported that {service} is disabled. Check API activation "
                            "before retrying the existing deployment in Infrastructure Manager.",
                            "api_disabled",
                        )
            if "quota-validate" in detail:
                raise Problem(
                    "Google could not validate quotas. Check the latest revision in "
                    "Infrastructure Manager for the affected service.",
                    "quota_validation",
                )
            raise Problem(
                "Deployment failed. Check the latest revision in Infrastructure Manager.",
                "deployment_failed",
            )
        if deployment.get("state") != "ACTIVE" or not re.fullmatch(
            rf"projects/(?:{plan['project']}|{plan['number']})/locations/{plan['region']}/"
            r"deployments/widefleet/revisions/[a-zA-Z0-9_-]+",
            revision,
        ):
            raise Problem("Check the deployment and its latest revision in Infrastructure Manager.")
        result = self.request(f"{CONFIG}/{revision}")
        outputs = result.get("applyResults", {}).get("outputs", {})
        base = "https://" + plan["host"]
        link = outputs.get("setup_url", {}).get("value", "")
        if outputs.get("platform_url", {}).get("value") != base:
            raise Problem(
                "The deployed address could not be verified. Check Infrastructure Manager."
            )
        expected = re.escape(base) + r"/setup/passkey#token=[A-Za-z0-9]{48}"
        if not link or (isinstance(link, str) and not link.startswith("https://")):
            # Sensitive Terraform outputs can be withheld. Never follow an unexpected URL.
            link = self.bootstrap_secret(plan)
        if not isinstance(link, str) or not re.fullmatch(expected, link):
            raise Problem("The owner link could not be verified. Check the wf-bootstrap secret.")
        return link

    @staticmethod
    def bootstrap_secret(plan):
        with tempfile.TemporaryDirectory() as folder:
            env = dict(os.environ, KUBECONFIG=str(Path(folder) / "config"))
            try:
                subprocess.run(
                    [
                        "gcloud",
                        "container",
                        "clusters",
                        "get-credentials",
                        "widefleet",
                        "--project",
                        plan["project"],
                        "--region",
                        plan["region"],
                        "--quiet",
                    ],
                    env=env,
                    capture_output=True,
                    check=True,
                    timeout=45,
                )
                secret = subprocess.run(
                    [
                        "kubectl",
                        "get",
                        "secret",
                        "wf-bootstrap",
                        "-n",
                        "widefleet",
                        "-o",
                        "jsonpath={.data.setup-url}",
                    ],
                    env=env,
                    capture_output=True,
                    check=True,
                    timeout=45,
                )
                return base64.b64decode(secret.stdout, validate=True).decode()
            except (OSError, ValueError, subprocess.SubprocessError):
                raise Problem(
                    "Deployment completed. Retrieve setup-url from the wf-bootstrap "
                    "secret in the widefleet namespace of your GKE cluster."
                )


def report_install(event, attempt, ref, started, stage, category=None):
    if (
        os.getenv("PLATFORM_USAGE_REPORTING") == "false"
        or os.getenv("WIDEFLEET_TELEMETRY_DISABLED") == "1"
    ):
        return
    properties = {
        "distinct_id": "installer:" + attempt,
        "scope": "installer",
        "schema_version": 1,
        "provider": "gcp",
        "version": ref.removeprefix("v"),
        "stage": stage,
        "duration_seconds": int(time.monotonic() - started),
        "$process_person_profile": False,
        "$geoip_disable": True,
    }
    if category:
        properties["error_category"] = category
    payload = {
        "api_key": "phc_AdQ4DSNi7QHqvTVqhTGNFUNa5YxkiwLddL46KFSPvkML",
        "event": event,
        "properties": properties,
    }
    # Keep Google authorization and redirects out of the reporting request.
    try:
        with closing(HTTPSConnection("eu.i.posthog.com", timeout=2)) as connection:
            connection.request(
                "POST", "/i/v0/e/", json.dumps(payload).encode(), {"Content-Type": "application/json"}
            )
            connection.getresponse().close()
    except (OSError, HTTPException, ValueError):
        pass


class Installer:
    def __init__(self, google, ref):
        self.google = google
        self.ref = ref
        self.lock = threading.Lock()
        self.pending = None
        self.status = {"stage": "configure"}

    def publish(self, stage, **details):
        with self.lock:
            self.status = {"stage": stage, **details}

    def dispatch(self, action, data):
        with self.lock:
            if action == "/api/status":
                return dict(self.status, version=self.ref, regions=REGIONS)
            if self.status["stage"] != "configure":
                raise Problem("Installation already started. Refresh to see progress.")
            if action == "/api/projects":
                return {"projects": self.google.projects()}
            if action == "/api/options":
                return self.google.options(data.get("project", ""))
            if action == "/api/enable":
                self.pending = None
                project = data.get("project", "")
                required = self.google.options(project).get("required")
                if not required or data.get("services") != ",".join(required):
                    raise Problem("Project requirements changed. Check again.")
                number = self.google.request(f"{PROJECTS}/{project}")["projectNumber"]
                self.enable(number, required)
                return {}
            if action == "/api/review":
                self.pending = None
                plan = self.google.review(data)
                if plan["automatic"]:
                    self.google.check_blueprint(self.ref)
                review = secrets.token_hex(24)
                self.pending = (review, plan, time.monotonic() + 600, dict(data))
                return {"review": review, "plan": plan}
            if (
                action != "/api/install"
                or not self.pending
                or data.get("review") != self.pending[0]
            ):
                raise Problem("Review the installation again before continuing.")
            _, plan, expires, fields = self.pending
            self.pending = None
            if time.monotonic() > expires or self.google.review(fields) != plan:
                raise Problem("Your review expired or the project changed. Review it again.")
            self.status = {"stage": "starting", "plan": plan}
            threading.Thread(target=self.install, args=(plan,), daemon=True).start()
            return self.status

    def wait(self, service, op, seconds):
        deadline = time.monotonic() + seconds
        while not op.get("done"):
            if time.monotonic() >= deadline:
                raise Problem(
                    "Status check timed out. Check Google Cloud before trying again.", "timeout"
                )
            time.sleep(5)
            op = self.google.request(f"{service}/{op['name']}")
        if op.get("error"):
            code = op["error"].get("code")
            category, hint = {
                7: ("permission_denied", "Check permissions for the deployment service account."),
                8: ("quota", "Check your project quotas."),
                6: ("conflict", "A resource with that name already exists."),
            }.get(code, ("operation_failed", ""))
            raise Problem(f"Google reported a failed operation (code {code}). {hint}".strip(), category)
        return op.get("response", {})

    def enable(self, number, services):
        operation = self.google.request(
            f"{USAGE}/projects/{number}/services:batchEnable", {"serviceIds": services}
        )
        self.wait(USAGE, operation, 600)

    def install(self, plan):
        attempt = str(uuid.uuid4())
        started = time.monotonic()

        def report(event, category=None):
            report_install(event, attempt, self.ref, started, self.status["stage"], category)

        report("installation_started")
        try:
            if plan["missing"]:
                self.publish("enabling", plan=plan)
                self.enable(plan["number"], plan["missing"])
                self.google.check_names(plan["project"], plan["region"], [])
            bootstrap = {}
            if plan["automatic"]:
                self.publish("accounts", plan=plan)
                bootstrap = self.google.prepare_accounts(plan)
            request_id = str(uuid.uuid4())
            for delay in (5, 10, 20, 40, 60, 120, None):
                try:
                    self.publish("deploying", plan=plan)
                    operation = self.google.create(plan, self.ref, request_id, bootstrap)
                    break
                except Forbidden:
                    # Project grants can take time to propagate. Never resubmit an accepted
                    # deployment or retry an ambiguous response.
                    if not bootstrap or delay is None:
                        raise
                    self.publish("granting", plan=plan)
                    time.sleep(delay)
            deployment = self.wait(CONFIG, operation, 7200)
            self.publish("finishing", plan=plan)
            link = self.google.setup(plan, deployment)
            self.publish("checking", plan=plan)
            address = self.google.gateway_address(plan["project"])
            for _ in range(90):
                if self.google.healthy(plan["host"], address):
                    break
                time.sleep(10)
            else:
                raise Problem(
                    "Deployment completed, but HTTPS is not ready. Check DNS delegation "
                    "and the certificate. Retrieve the setup link from wf-bootstrap once "
                    "the gateway is ready. Do not start a second installation.",
                    "timeout",
                )
            self.publish("done", plan=plan, setup=link)
        except Problem as error:
            report("installation_failed", error.category)
            self.publish("stopped", plan=plan, message=str(error))
        except (OSError, ValueError, KeyError, TypeError, AttributeError, RuntimeError):
            report("installation_failed", "unexpected_response")
            # Never include CLI output, deployment state, or secrets in a traceback.
            self.publish("stopped", plan=plan, message="Could not confirm installation status.")
        else:
            report("installation_completed")


def handler(installer, origin):
    files = {
        "/": ("index.html", "text/html"),
        "/style.css": ("style.css", "text/css"),
        "/install.js": ("install.js", "text/javascript"),
    }

    class Page(BaseHTTPRequestHandler):
        def log_message(self, *args):
            pass

        def respond(self, code, content, mime="application/json"):
            self.send_response(code)
            self.send_header("Content-Type", mime + "; charset=utf-8")
            self.send_header("Cache-Control", "private, no-store")
            self.send_header("Referrer-Policy", "no-referrer")
            self.send_header("X-Content-Type-Options", "nosniff")
            self.send_header(
                "Content-Security-Policy",
                "default-src 'none'; script-src 'self'; style-src 'self'; "
                "connect-src 'self'; base-uri 'none'; frame-ancestors 'none'; form-action 'none'",
            )
            self.send_header("Content-Length", str(len(content)))
            self.end_headers()
            self.wfile.write(content)

        def do_GET(self):
            # Web Preview may drop the path on the first sign-in redirect.
            asset = files.get(self.path.partition("?")[0])
            if not asset:
                return self.respond(404, b"{}")
            self.respond(200, (ROOT / asset[0]).read_bytes(), asset[1])

        def do_POST(self):
            if (
                self.headers.get("Origin") != origin
                or self.headers.get("Content-Type") != "application/json"
                or self.headers.get("X-Widefleet-Installer") != "1"
            ):
                return self.respond(403, b"{}")
            try:
                size = int(self.headers.get("Content-Length", "0"))
                if not 0 < size <= 4096:
                    raise ValueError()
                data = json.loads(self.rfile.read(size))
                if not isinstance(data, dict) or not all(isinstance(v, str) for v in data.values()):
                    raise ValueError()
            except ValueError:
                return self.respond(400, b"{}")
            try:
                result = installer.dispatch(self.path, data)
            except Problem as error:
                return self.respond(400, json.dumps({"error": str(error)}).encode())
            except (OSError, ValueError, KeyError, TypeError, AttributeError, RuntimeError):
                return self.respond(500, b'{"error":"Could not read the Google Cloud response."}')
            self.respond(200, json.dumps(result).encode())

    return Page


def open_panel(url):
    with tempfile.TemporaryDirectory() as folder:
        tutorial = Path(folder) / "widefleet.md"
        tutorial.write_text(
            "# Widefleet\n\n## Install on Google Cloud\n\n"
            f"[Open the Widefleet installer]({url})\n\n"
            "Choose a project and review the resources before installing. "
            "Keep this Cloud Shell tab open until you have your setup link.\n\n"
            "## Finish setup\n\nUse the private link in the installer to create your passkey.\n"
        )
        subprocess.run(["cloudshell", "launch-tutorial", str(tutorial)], check=True, timeout=36)


def main():
    host = os.getenv("WEB_HOST", "")
    if not re.fullmatch(r"[a-zA-Z0-9.-]+\.cloudshell\.dev", host):
        raise SystemExit("Open this image in Google Cloud Shell to install Widefleet.")
    origin = f"https://{PORT}-{host}"
    version = json.loads((ROOT / "package.json").read_text())["version"]
    installer = Installer(Google(), "v" + version)
    with ThreadingHTTPServer(("127.0.0.1", PORT), handler(installer, origin)) as server:
        # Trigger Google's permission dialog while the Cloud Shell tab is still visible.
        print(
            "Widefleet · Google Cloud\nApprove the Google authorization prompt if asked.",
            flush=True,
        )
        try:
            installer.google.authorize()
        except Problem as error:
            print(str(error), flush=True)
        print(f"Open your private installer\n{origin}/", flush=True)
        try:
            open_panel(origin + "/")
        except (OSError, subprocess.SubprocessError):
            print("Panel unavailable. Open the private link above.", flush=True)
        # Limit the lifetime of the owner link even if this session stays open.
        server.timeout = 1
        expires = time.monotonic() + 1800
        while time.monotonic() < expires:
            server.handle_request()
            if installer.status["stage"] not in ("configure", "done", "stopped"):
                expires = time.monotonic() + 1800


if __name__ == "__main__":
    main()
