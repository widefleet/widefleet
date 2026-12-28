import base64
import json
import subprocess
import threading
import unittest
from copy import deepcopy
from http.client import HTTPConnection
from pathlib import Path
from unittest.mock import patch
from urllib.parse import parse_qs, urlsplit

from installer import (
    CONFIG,
    IAM,
    PROJECTS,
    SERVICES,
    USAGE,
    Forbidden,
    Google,
    Installer,
    Problem,
    ThreadingHTTPServer,
    handler,
)

PROJECT = "example-test"
ACCOUNT = "installer@example-test.iam.gserviceaccount.com"
FIELDS = {
    "project": PROJECT,
    "email": "owner@example.test",
    "account": ACCOUNT,
    "region": "europe-west3",
    "zone": "public",
}
DEPLOYMENT = "projects/123/locations/europe-west3/deployments/widefleet"
BASE = "https://apps.example.test"
LINK = BASE + "/setup/passkey#token=" + "a" * 48


class FakeGoogle(Google):
    def __init__(self):
        super().__init__()
        self.billing = True
        self.services = SERVICES - {"config.googleapis.com"}
        self.writes = []
        self.denied = set()
        self.conflict = ""
        self.link = LINK
        self.failure = None
        self.failed_deployment = None
        self.ready = True
        self.accounts = {}
        self.existing = [
            {"email": ACCOUNT},
            {"email": "other@outside.test"},
            {"email": "off@" + PROJECT + ".iam.gserviceaccount.com", "disabled": True},
        ]
        self.policy = {
            "version": 3,
            "etag": "original",
            "bindings": [
                {"role": "roles/dns.admin", "members": ["user:admin@example.test"]},
                {
                    "role": "roles/container.admin",
                    "members": ["user:other@example.test"],
                    "condition": {"title": "existing", "expression": "false"},
                },
            ],
        }

    def healthy(self, host, address):
        return self.ready

    def check_blueprint(self, ref):
        pass

    def bootstrap_secret(self, plan):
        return self.link

    def request(self, path, body=None, *, optional=False, method=None):
        url = urlsplit("https://" + path)
        query = parse_qs(url.query)
        if method == "DELETE":
            self.writes.append((path, method))
            return {}
        if path.endswith(":getIamPolicy"):
            if body != {"options": {"requestedPolicyVersion": 3}}:
                raise AssertionError(body)
            if path.startswith(PROJECTS):
                return deepcopy(self.policy)
            return {"etag": "fresh"}
        if path.endswith(":setIamPolicy"):
            self.writes.append((path, body))
            return body["policy"]
        if path == f"{IAM}/{PROJECT}/roles":
            self.writes.append((path, body))
            return {
                **body["role"],
                "name": f"projects/{PROJECT}/roles/{body['roleId']}",
                "etag": "test",
            }
        if path.startswith(PROJECTS + "?"):
            if query.get("pageToken") == ["more"]:
                return {"projects": [{"projectId": PROJECT, "lifecycleState": "ACTIVE"}]}
            return {
                "projects": [{"projectId": "deleted", "lifecycleState": "DELETE_REQUESTED"}],
                "nextPageToken": "more",
            }
        if path == f"{PROJECTS}/{PROJECT}":
            return {"projectNumber": "123", "lifecycleState": "ACTIVE"}
        if path.endswith("/billingInfo"):
            return {"billingEnabled": self.billing}
        if path.endswith(":testIamPermissions"):
            return {"permissions": list(set(body["permissions"]) - self.denied)}
        if url.path.endswith("/services"):
            return {"services": [{"config": {"name": s}} for s in self.services]}
        if url.path.endswith("/managedZones"):
            return {
                "managedZones": [
                    {"name": v, "visibility": v, "dnsName": "example.test."}
                    for v in ("public", "private")
                ]
            }
        if url.path.endswith("/serviceAccounts"):
            if body is None:
                return {"accounts": self.existing + list(self.accounts.values())}
            email = f"{body['accountId']}@{PROJECT}.iam.gserviceaccount.com"
            if email in self.accounts or body["accountId"] == self.conflict:
                raise Problem("Already exists")
            self.writes.append((path, body))
            self.accounts[email] = {"email": email, "uniqueId": str(1000 + len(self.accounts))}
            return self.accounts[email]
        if path.startswith(f"{IAM}/{PROJECT}/serviceAccounts/"):
            return self.accounts[path.split("/")[-1]]
        if url.path.endswith("/rrsets"):
            name = query["name"][0]
            return {"rrsets": [{"name": name}] if name == self.conflict else []}
        if path == f"{CONFIG}/projects/{PROJECT}/locations/europe-west3":
            return None if self.conflict == "location" else {"locationId": "europe-west3"}
        if path.endswith("/global/addresses/widefleet"):
            return {"address": "8.8.8.8"}
        if optional and body is None:
            return {} if self.conflict in path and self.conflict else None
        if path.endswith("/services:batchEnable"):
            self.writes.append((path, body))
            self.services = self.services.union(body["serviceIds"])
            return {"done": True}
        if url.path.endswith("/deployments") and body:
            self.writes.append((path, body))
            return {"name": "projects/123/locations/europe-west3/operations/op-1"}
        if path.endswith("/operations/op-1"):
            if self.failed_deployment:
                return {"done": True, "response": self.failed_deployment}
            if self.failure:
                return {"done": True, "error": self.failure}
            return {
                "done": True,
                "response": {"state": "ACTIVE", "latestRevision": DEPLOYMENT + "/revisions/abc-1"},
            }
        if path == CONFIG + "/" + DEPLOYMENT + "/revisions/abc-1":
            return {
                "applyResults": {
                    "outputs": {
                        "platform_url": {"value": BASE},
                        "setup_url": {"sensitive": True, "value": self.link},
                    }
                }
            }
        raise AssertionError(path)


class InstallerTests(unittest.TestCase):
    def setUp(self):
        self.google = FakeGoogle()
        self.app = Installer(self.google, "v1.2.3")
        self.capture = self.enterContext(patch("installer.HTTPSConnection"))
        self.enterContext(
            patch.dict("os.environ", PLATFORM_USAGE_REPORTING="true", WIDEFLEET_TELEMETRY_DISABLED="0")
        )

    def events(self):
        requests = self.capture.return_value.request.call_args_list
        events = []
        for call in requests:
            method, path, body, headers = call.args
            self.assertEqual((method, path), ("POST", "/i/v0/e/"))
            self.assertEqual(headers, {"Content-Type": "application/json"})
            events.append(json.loads(body))
        return events

    def test_installer_reports_only_the_confirmed_attempt(self):
        self.review()
        self.capture.assert_not_called()
        self.assertEqual(self.deploy()["stage"], "done")
        self.capture.assert_called_with("eu.i.posthog.com", timeout=2)
        start, end = self.events()
        self.assertEqual(start["event"], "installation_started")
        self.assertEqual(end["event"], "installation_completed")
        props = start["properties"]
        self.assertRegex(props["distinct_id"], r"^installer:[a-f0-9-]{36}$")
        self.assertEqual(
            props,
            {
                "distinct_id": props["distinct_id"],
                "scope": "installer",
                "schema_version": 1,
                "provider": "gcp",
                "version": "1.2.3",
                "stage": "starting",
                "duration_seconds": 0,
                "$process_person_profile": False,
                "$geoip_disable": True,
            },
        )
        self.assertGreaterEqual(end["properties"].pop("duration_seconds"), 0)
        del props["duration_seconds"]
        self.assertEqual(end["properties"], dict(props, stage="done"))

    def test_installation_reporting_is_optional(self):
        with patch.dict("os.environ", PLATFORM_USAGE_REPORTING="false"):
            self.assertEqual(self.deploy()["stage"], "done")
        self.capture.assert_not_called()

    def test_unreachable_posthog_preserves_installation_result(self):
        self.capture.side_effect = TimeoutError()
        self.assertEqual(self.deploy()["setup"], LINK)
        self.assertEqual(self.capture.call_count, 2)

    def review(self):
        return self.app.dispatch("/api/review", FIELDS)

    def deploy(self, fields=FIELDS):
        review = self.app.dispatch("/api/review", fields)
        done = threading.Event()

        def install(plan):
            Installer.install(self.app, plan)
            done.set()

        with patch("installer.time.sleep"), patch.object(self.app, "install", install):
            self.app.dispatch("/api/install", {"review": review["review"]})
            self.assertTrue(done.wait(2))
        return self.app.dispatch("/api/status", {})

    def test_project_list_and_read_only_review(self):
        self.assertEqual(self.google.projects(), [PROJECT])
        options = self.google.options(PROJECT)
        self.assertEqual(options["accounts"], [ACCOUNT])
        self.assertEqual(options["zones"], {"public": "apps.example.test"})
        review = self.review()
        self.assertEqual(review["plan"]["missing"], ["config.googleapis.com"])
        self.assertEqual(self.google.writes, [])

    def test_invalid_or_injected_values(self):
        for key, value in {
            "project": "../bad",
            "zone": "private",
            "account": "other@outside.test",
            "email": "missing",
            "region": "unsupported",
        }.items():
            with self.subTest(key), self.assertRaises(Problem):
                self.google.review(dict(FIELDS, **{key: value}))
        self.assertFalse(self.google.writes)

    def test_auto_account_in_empty_project(self):
        self.google.existing = []
        fields = dict(FIELDS, account="auto")
        plan = self.app.dispatch("/api/review", fields)["plan"]
        self.assertFalse(self.google.writes)
        self.assertTrue(plan["automatic"])
        self.assertTrue(plan["account"].startswith("widefleet-installer-"))
        self.assertNotIn("roles/owner", plan["roles"])
        self.assertNotIn("roles/editor", plan["roles"])
        status = self.deploy(fields)
        self.assertEqual(status["stage"], "done")
        writes = self.google.writes
        created = [body["accountId"] for path, body in writes if path.endswith("/serviceAccounts")]
        self.assertEqual(
            created, [plan["account"].split("@")[0], "widefleet-control", "widefleet-nodes"]
        )
        roles = [body for path, body in writes if path.endswith("/roles")]
        self.assertEqual(len(roles), 3)
        for role, spec in zip(roles, plan["customRoles"].values()):
            self.assertEqual(role["roleId"], spec["id"])
            self.assertEqual(role["role"]["includedPermissions"], spec["permissions"])
        permissions = plan["customRoles"]["project"]["permissions"]
        for operation in ("setIamPolicy", "actAs", "delete"):
            self.assertNotIn("iam.serviceAccounts." + operation, permissions)
        policies = {path: body["policy"] for path, body in writes if path.endswith(":setIamPolicy")}
        self.assertEqual(len(policies), 3)
        project = policies[f"{PROJECTS}/{PROJECT}:setIamPolicy"]
        self.assertEqual(project["etag"], "original")
        self.assertEqual(project["version"], 3)
        self.assertEqual(project["bindings"][1], self.google.policy["bindings"][1])
        member = "serviceAccount:" + plan["account"]
        self.assertEqual(project["bindings"][0]["members"], ["user:admin@example.test", member])
        granted = {b["role"] for b in project["bindings"] if member in b["members"]}
        self.assertEqual(
            granted,
            set(plan["roles"])
            | {f"projects/{PROJECT}/roles/" + plan["customRoles"]["project"]["id"]},
        )
        control = policies[f"{IAM}/{PROJECT}/serviceAccounts/1001:setIamPolicy"]
        self.assertIn(
            "roles/iam.workloadIdentityUser", control["bindings"][0]["condition"]["expression"]
        )
        self.assertEqual(control["bindings"][0]["members"], [member])
        node = policies[f"{IAM}/{PROJECT}/serviceAccounts/1002:setIamPolicy"]
        self.assertNotEqual(control["bindings"][0]["role"], node["bindings"][0]["role"])
        deployment = writes[-1][1]
        self.assertEqual(
            deployment["serviceAccount"], f"projects/{PROJECT}/serviceAccounts/" + plan["account"]
        )
        inputs = deployment["terraformBlueprint"]["inputValues"]
        self.assertEqual(inputs["bootstrap_control_uid"], {"inputValue": "1001"})
        self.assertEqual(inputs["bootstrap_node_uid"], {"inputValue": "1002"})

    def test_auto_requires_permission_but_existing_account_remains_usable(self):
        for permission in ("iam.roles.create", "resourcemanager.projects.setIamPolicy"):
            self.google.denied = {permission}
            with self.assertRaisesRegex(Problem, permission):
                self.google.review(dict(FIELDS, account="auto"))
        self.assertFalse(self.google.writes)
        self.assertFalse(self.review()["plan"]["automatic"])
        self.assertEqual(self.deploy()["stage"], "done")
        self.assertFalse(
            any("IamPolicy" in path or path.startswith(IAM) for path, _ in self.google.writes)
        )

    def test_release_must_support_automatic_accounts_before_review(self):
        fields = {k: v for k, v in FIELDS.items() if k != "account"}
        with (
            patch.object(
                self.google, "check_blueprint", Google.check_blueprint.__get__(self.google)
            ),
            patch.object(self.google.opener, "open") as fetch,
        ):
            response = fetch.return_value.__enter__.return_value
            response.read.return_value = b'variable "name" {}'
            with self.assertRaisesRegex(Problem, "newer release"):
                self.app.dispatch("/api/review", fields)
            self.assertFalse(self.google.writes)
            self.assertIsNone(self.app.pending)
            fetch.assert_called_once_with(
                "https://raw.githubusercontent.com/widefleet/widefleet/v1.2.3/infra/cloud/gcp/main.tf",
                timeout=15,
            )
            response.read.return_value = (Path(__file__).parents[1] / "gcp/main.tf").read_bytes()
            plan = self.app.dispatch("/api/review", fields)["plan"]
            self.assertTrue(plan["automatic"])

    def test_wait_for_new_grants_only_on_explicit_rejection(self):
        create = self.google.create
        ids = []

        def delayed(plan, ref, request_id, bootstrap):
            ids.append(request_id)
            if len(ids) == 1:
                raise Forbidden("not ready")
            return create(plan, ref, request_id, bootstrap)

        with patch.object(self.google, "create", delayed):
            self.assertEqual(self.deploy(dict(FIELDS, account="auto"))["stage"], "done")
        self.assertEqual(len(self.events()), 2)
        self.assertEqual(len(ids), 2)
        self.assertEqual(ids[0], ids[1])
        self.assertEqual(len(self.google.accounts), 3)

    def test_ambiguous_deployment_response_never_retried(self):
        with patch.object(self.google, "create", side_effect=Problem("connection lost")) as create:
            self.assertEqual(self.deploy(dict(FIELDS, account="auto"))["stage"], "stopped")
        create.assert_called_once()
        self.assertFalse(any(body == "DELETE" for _, body in self.google.writes))

    def test_existing_accounts_are_never_adopted_on_conflict(self):
        self.google.conflict = "widefleet-control"
        status = self.deploy(dict(FIELDS, account="auto"))
        self.assertEqual(status["stage"], "stopped")
        self.assertEqual(
            self.google.writes[-1], (f"{IAM}/{PROJECT}/serviceAccounts/1000", "DELETE")
        )
        self.assertFalse(
            any("setIamPolicy" in path or "deployments?" in path for path, _ in self.google.writes)
        )

    def test_auto_review_revalidated_before_account_creation(self):
        review = self.app.dispatch("/api/review", dict(FIELDS, account="auto"))
        self.google.existing.append({"email": review["plan"]["account"]})
        with self.assertRaises(Problem):
            self.app.dispatch("/api/install", {"review": review["review"]})
        self.assertEqual(self.google.writes, [])

    def test_no_overwriting_iam_without_etag(self):
        del self.google.policy["etag"]
        self.assertEqual(self.deploy(dict(FIELDS, account="auto"))["stage"], "stopped")
        self.assertFalse(
            any(
                path.startswith(PROJECTS) or "deployments?" in path
                for path, _ in self.google.writes
            )
        )
        removed = [path for path, body in self.google.writes if body == "DELETE"]
        self.assertEqual(len(removed), 6)
        self.assertTrue(all(path.startswith(IAM + "/" + PROJECT + "/") for path in removed))

    def test_uncertain_project_write_is_not_replayed_or_rolled_back(self):
        original = self.google.request

        def lost_reply(path, *args, **kwargs):
            result = original(path, *args, **kwargs)
            if path == f"{PROJECTS}/{PROJECT}:setIamPolicy":
                raise Problem("Check project access.")
            return result

        with patch.object(self.google, "request", lost_reply):
            status = self.deploy(dict(FIELDS, account="auto"))
        self.assertEqual(status["stage"], "stopped")
        self.assertEqual(self.google.writes[-1][0], f"{PROJECTS}/{PROJECT}:setIamPolicy")
        self.assertFalse(any(body == "DELETE" for _, body in self.google.writes))

    def test_failed_delete_does_not_create_new_accounts(self):
        original = self.google.request
        self.google.services = SERVICES

        def partial(path, *args, **kwargs):
            if path.endswith("deployments/widefleet"):
                return {"state": "FAILED", "deleteBuild": "previous"}
            return original(path, *args, **kwargs)

        with (
            patch.object(self.google, "request", partial),
            self.assertRaisesRegex(Problem, "uninstall"),
        ):
            self.google.review(dict(FIELDS, account="auto"))
        self.assertEqual(self.google.writes, [])

    def test_no_billing_or_permission(self):
        self.google.billing = False
        with self.assertRaisesRegex(Problem, "billing"):
            self.review()
        self.google.billing = True
        for permission in [
            "config.deployments.create",
            "iam.serviceAccounts.actAs",
            "serviceusage.services.enable",
        ]:
            self.google.denied = {permission}
            with self.assertRaises(Problem):
                self.review()
        self.assertFalse(self.google.writes)

    def test_name_conflicts(self):
        for conflict in [
            "_acme-challenge.apps.example.test.",
            "*.apps.example.test.",
            "apps.example.test.",
            "networks/widefleet",
            "clusters/widefleet",
            "instances/widefleet",
            "example-test-widefleet",
        ]:
            self.google.conflict = conflict
            with self.subTest(conflict), self.assertRaisesRegex(Problem, "already exist"):
                self.review()
        self.assertFalse(self.google.writes)

    def test_disabled_apis_show_only_the_missing_prerequisites(self):
        self.google.services = SERVICES - {"dns.googleapis.com"}
        self.assertEqual(self.google.options(PROJECT), {"required": ["dns.googleapis.com"]})
        with self.assertRaisesRegex(Problem, "Enable Cloud DNS"):
            self.review()
        self.assertFalse(self.google.writes)

    def test_enforced_quota_validation_requires_cloud_quotas(self):
        self.google.services = SERVICES - {"cloudquotas.googleapis.com"}
        self.assertEqual(self.review()["plan"]["missing"], ["cloudquotas.googleapis.com"])
        self.assertFalse(self.google.writes)
        self.assertEqual(self.deploy()["stage"], "done")
        enable, create = self.google.writes
        self.assertEqual(enable[1]["serviceIds"], ["cloudquotas.googleapis.com"])
        self.assertEqual(create[1]["quotaValidation"], "ENFORCED")

    def test_enable_only_confirmed_prerequisites(self):
        self.google.services = SERVICES - {"dns.googleapis.com", "config.googleapis.com"}
        for invalid in ("", "config.googleapis.com", "dns.googleapis.com,iam.googleapis.com"):
            with self.assertRaises(Problem):
                self.app.dispatch("/api/enable", {"project": PROJECT, "services": invalid})
        self.assertEqual(self.google.writes, [])
        enable = {"project": PROJECT, "services": "dns.googleapis.com"}
        self.app.dispatch("/api/enable", enable)
        with self.assertRaises(Problem):
            self.app.dispatch("/api/enable", enable)
        self.assertEqual(
            self.google.writes,
            [
                (
                    f"{USAGE}/projects/123/services:batchEnable",
                    {"serviceIds": ["dns.googleapis.com"]},
                )
            ],
        )

    def test_wait_for_verified_gateway_before_publishing_link(self):
        with patch.object(self.google, "healthy", side_effect=[False, True]) as healthy:
            self.assertEqual(self.deploy()["setup"], LINK)
        self.assertEqual(healthy.call_count, 2)
        healthy.assert_called_with("apps.example.test", "8.8.8.8")

    def test_https_timeout_keeps_setup_private(self):
        self.google.ready = False
        status = self.deploy()
        self.assertEqual(status["stage"], "stopped")
        self.assertIn("HTTPS", status["message"])
        self.assertNotIn(LINK, json.dumps(status))
        self.assertEqual(self.events()[-1]["properties"]["error_category"], "timeout")

    def test_health_request_is_pinned_and_has_no_credentials(self):
        host, ip = "apps.example.test", "8.8.8.8"
        with (
            patch("installer.socket.gethostbyname_ex") as resolve,
            patch("installer.socket.create_connection") as connect,
            patch("installer.ssl.create_default_context") as context,
            patch("installer.HTTPSConnection") as https,
        ):
            resolve.return_value = (host, [], ["127.0.0.1"])
            self.assertFalse(Google.healthy(host, ip))
            connect.assert_not_called()
            resolve.return_value = (host, [], [ip])
            response = https.return_value.getresponse.return_value.__enter__.return_value
            response.status = 302
            self.assertFalse(Google.healthy(host, ip))
            connect.assert_called_once_with((ip, 443), timeout=8)
            self.assertEqual(
                context.return_value.wrap_socket.call_args.kwargs["server_hostname"], host
            )
            https.return_value.request.assert_called_once_with("GET", "/healthz")
            response.status = 200
            self.assertTrue(Google.healthy(host, ip))

    def test_iam_failure_is_actionable(self):
        self.google.failed_deployment = {
            "state": "FAILED",
            "stateDetail": "denied iam.serviceAccounts.setIamPolicy private",
        }
        status = self.deploy()
        self.assertIn("widefleet-control", status["message"])
        self.assertNotIn("private", status["message"])

    def test_failed_deployment_in_successful_operation(self):
        self.google.failed_deployment = {
            "state": "FAILED",
            "errorCode": "REVISION_FAILED",
            "stateDetail": (
                "quota-validate. reason = SERVICE_DISABLED metadata = "
                "map[service:cloudquotas.googleapis.com serviceTitle:Cloud Quotas API] private"
            ),
        }
        status = self.deploy()
        self.assertEqual(status["stage"], "stopped")
        self.assertIn("cloudquotas.googleapis.com", status["message"])
        self.assertNotIn("private", json.dumps(status))

    def test_unavailable_region(self):
        self.google.services = SERVICES
        self.google.conflict = "location"
        with self.assertRaisesRegex(Problem, "unavailable"):
            self.review()
        self.assertFalse(self.google.writes)

    def test_stale_review_and_change_before_install(self):
        with patch("installer.time.monotonic", return_value=0):
            old = self.review()
        with patch("installer.time.monotonic", return_value=601), self.assertRaises(Problem):
            self.app.dispatch("/api/install", {"review": old["review"]})
        fresh = self.review()
        self.google.services = SERVICES
        for token in ["wrong", fresh["review"], fresh["review"]]:
            with self.assertRaises(Problem):
                self.app.dispatch("/api/install", {"review": token})
        self.assertFalse(self.google.writes)

    def test_create_once_and_recover_status(self):
        status = self.deploy()
        self.assertEqual(status["stage"], "done")
        self.assertEqual(status["setup"], LINK)
        self.assertEqual(self.app.dispatch("/api/status", {}), status)
        with self.assertRaises(Problem):
            self.app.dispatch("/api/install", {})
        enable, create = self.google.writes
        self.assertEqual(
            enable,
            (
                f"{USAGE}/projects/123/services:batchEnable",
                {"serviceIds": ["config.googleapis.com"]},
            ),
        )
        path, body = create
        self.assertTrue(
            path.startswith(
                f"{CONFIG}/projects/{PROJECT}/locations/europe-west3/"
                "deployments?deploymentId=widefleet&requestId="
            )
        )
        self.assertEqual(body["quotaValidation"], "ENFORCED")
        source = body["terraformBlueprint"]
        self.assertEqual(source["gitSource"]["ref"], "v1.2.3")
        self.assertEqual(
            source["inputValues"],
            {
                key: {"inputValue": value}
                for key, value in {
                    "dns_zone": "public",
                    "owner_email": FIELDS["email"],
                    "project_id": PROJECT,
                    "region": "europe-west3",
                }.items()
            },
        )

    def test_terminal_failure_does_not_expose_raw_details(self):
        self.google.services = SERVICES
        self.google.failure = {"code": 7, "message": "secret message"}
        status = self.deploy()
        self.assertEqual(len(self.google.writes), 1)
        self.assertEqual(status["stage"], "stopped")
        self.assertNotIn("secret message", json.dumps(status))
        start, failure = self.events()
        self.assertEqual(failure["event"], "installation_failed")
        self.assertNotIn("secret message", json.dumps(failure))
        self.assertGreaterEqual(failure["properties"].pop("duration_seconds"), 0)
        del start["properties"]["duration_seconds"]
        self.assertEqual(
            failure["properties"],
            dict(start["properties"], stage="deploying", error_category="permission_denied"),
        )

    def test_rejects_wrong_owner_link(self):
        self.google.link = LINK.replace("apps.", "other.")
        status = self.deploy()
        self.assertEqual(status["stage"], "stopped")
        self.assertNotIn("token", json.dumps(status))

    def test_redacted_output_uses_isolated_cluster_context(self):
        self.google.link = ""
        with (
            patch.object(self.google, "bootstrap_secret", Google.bootstrap_secret),
            patch("installer.subprocess.run") as run,
        ):
            run.return_value = subprocess.CompletedProcess(
                [], 0, stdout=base64.b64encode(LINK.encode())
            )
            self.assertEqual(self.deploy()["setup"], LINK)
            credentials, secret = run.call_args_list
            self.assertIn(PROJECT, credentials.args[0])
            self.assertIn("wf-bootstrap", secret.args[0])
            self.assertEqual(
                credentials.kwargs["env"]["KUBECONFIG"], secret.kwargs["env"]["KUBECONFIG"]
            )

    def test_web_preview_and_origin(self):
        origin = "https://8080-example.cloudshell.dev"
        with ThreadingHTTPServer(("127.0.0.1", 0), handler(self.app, origin)) as server:
            threading.Thread(target=server.serve_forever, daemon=True).start()
            try:
                connection = HTTPConnection(*server.server_address, timeout=3)
                for path, code in [
                    ("/?redirect", 200),
                    ("/api/status", 404),
                    ("/installer.py", 404),
                ]:
                    connection.request("GET", path)
                    response = connection.getresponse()
                    self.assertEqual(response.status, code)
                    self.assertIn("no-store", response.headers["Cache-Control"])
                    response.read()
                for source, code in [("https://invalid.test", 403), (origin, 200)]:
                    connection.request(
                        "POST",
                        "/api/projects",
                        "{}",
                        {
                            "Origin": source,
                            "X-Widefleet-Installer": "1",
                            "Content-Type": "application/json",
                        },
                    )
                    response = connection.getresponse()
                    self.assertEqual(response.status, code)
                    response.read()
            finally:
                server.shutdown()
