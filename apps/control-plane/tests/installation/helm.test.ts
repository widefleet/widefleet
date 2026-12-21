import { execFileSync, spawnSync } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { parseAllDocuments } from "yaml";

const helm = spawnSync("helm", ["version", "--short"]);

const chart = new URL("../../../../infra/helm/widefleet/", import.meta.url);

it.skipIf(helm.error && !process.env["CI"]).each([
  ["s3", "", "S3_BUCKET", "FLEET_S3_BUCKET"],
  ["s3", "storage", "S3_BUCKET", "FLEET_S3_BUCKET"],
  ["azure", "storage", "AZURE_STORAGE_CONTAINER", "FLEET_AZURE_CONTAINER"],
  ["gcs", "storage", "GCS_BUCKET", "FLEET_GCS_BUCKET"],
])("renders %s with service account '%s'", (provider, account, artifact, fleet) => {
  const ca = account && provider !== "azure" ? "widefleet-database-ca" : "";

  const output = execFileSync(
    "helm",
    [
      "template",
      "wf",
      ".",
      "--kube-version",
      "1.33.0",
      "--set",
      "images.runtime=runtime,images.controlPlane=control,ingress.enabled=false",
      "--set",
      "appDomain=apps.example.test,platformHost=wf.example.test",
      "--set",
      "storage.endpoint=https://storage.example.test,storage.azureAccount=example",
      "--set",
      `storage.provider=${provider},storage.serviceAccountName=${account},database.caConfigMap=${ca}`,
    ],
    { cwd: chart, encoding: "utf8" },
  );

  const resources = parseAllDocuments(output);
  const connection = resources.find((doc) => doc.get("kind") === "Secret");
  expect(connection?.getIn(["metadata", "name"])).toBe("wf-connection");
  expect(connection?.hasIn(["data", "runtime-token"])).toBe(true);

  const pods = resources.filter((doc) => doc.hasIn(["spec", "template"]));

  expect(pods).toHaveLength(4);

  for (const pod of pods) {
    const name = pod.getIn(["metadata", "name"]);
    const template = ["spec", "template"];
    const builder = name === "wf-builder";
    const identity = !builder && account !== "";

    expect(pod.getIn([...template, "spec", "containers", 0, "image"])).toBe(
      builder || name === "wf-runtime" ? "runtime" : "control",
    );

    expect(pod.getIn([...template, "spec", "serviceAccountName"])).toBe(
      identity ? account : undefined,
    );
    expect(pod.getIn([...template, "metadata", "labels", "azure.workload.identity/use"])).toBe(
      !builder && provider === "azure" ? "true" : undefined,
    );

    const env = JSON.stringify(pod.getIn([...template, "spec", "containers", 0, "env"]) ?? []);

    const volumes = JSON.stringify(pod.getIn([...template, "spec", "volumes"]) ?? []);
    expect(volumes.includes('"secretName":"wf-connection"')).toBe(
      name === "wf-control" || name === "wf-runtime",
    );

    const mountsCa = name === "wf-control" && ca !== "";
    expect(volumes.includes('"configMap":{"name":"widefleet-database-ca"}')).toBe(mountsCa);
    expect(JSON.stringify(pod).includes("/etc/widefleet/database")).toBe(mountsCa);
    expect(env.includes('"name":"DATABASE_URL"')).toBe(name === "wf-control");

    if (builder) {
      expect(env).not.toContain("STORAGE_PROVIDER");
      continue;
    }

    expect(env).toContain(`"name":"${fleet}"`);
    expect(env.includes(`"name":"${artifact}"`)).toBe(name !== "wf-runtime");
    expect(env.includes("S3_ACCESS_KEY_ID")).toBe(!identity);
    expect(env.includes("S3_SECRET_ACCESS_KEY")).toBe(!identity);
  }
});

it.skipIf(helm.error && !process.env["CI"])(
  "rejects duplicate service accounts even with password authentication",
  () => {
    const result = spawnSync(
      "helm",
      [
        "template",
        "wf",
        ".",
        "--kube-version",
        "1.33.0",
        "--set",
        "storage.initialize=false,createServiceAccounts=true,storage.serviceAccountName=shared,controlPlane.serviceAccountName=shared",
        "--set",
        "appDomain=apps.example.test,platformHost=wf.example.test,storage.endpoint=https://storage.example.test,ingress.enabled=false,images.runtime=runtime,images.controlPlane=control",
      ],
      { cwd: chart, encoding: "utf8" },
    );

    expect(result.status).not.toBe(0);
    expect(result.stderr).toContain("Set distinct storage and control plane service account names");
  },
);

it.skipIf(helm.error && !process.env["CI"])(
  "uses the chart app version for all cloud images",
  async () => {
    const directory = await mkdtemp(join(tmpdir(), "widefleet-chart-"));
    const version = "1.2.3";
    const archive = join(directory, "widefleet-1.2.3.tgz");

    try {
      execFileSync(
        "helm",
        [
          "package",
          ".",
          "--version",
          version,
          "--app-version",
          version,
          "--destination",
          directory,
        ],
        { cwd: chart },
      );

      for (const [provider, auth, route] of [
        ["s3", "aws", "ingress.className=widefleet,ingress.useTlsSecret=false"],
        [
          "azure",
          "azure",
          "ingress.enabled=false,gateway.className=approuting-istio,gateway.tlsSecret=widefleet-tls",
        ],
        [
          "gcs",
          "gcp",
          "ingress.enabled=false,gateway.className=gke-l7-global-external-managed,gateway.certificateMap=test,gateway.address=test",
        ],
      ] as const) {
        const output = execFileSync(
          "helm",
          [
            "template",
            "wf",
            archive,
            "--kube-version",
            "1.33.0",
            "--set",
            route,
            "--set",
            "ownerEmail=owner@example.test,appDomain=example.test,platformHost=apps.example.test",
            "--set",
            "storage.initialize=false,createServiceAccounts=true,storage.serviceAccountName=storage,controlPlane.serviceAccountName=control",
            "--set",
            "database.url=postgres://wf@cloudsql/widefleet,database.instance=test,storage.endpoint=https://storage.example.test,storage.azureAccount=example",
            "--set",
            `database.auth=${auth},storage.provider=${provider}`,
          ],
          { encoding: "utf8" },
        );

        const docs = parseAllDocuments(output);
        expect(docs.flatMap((doc) => doc.errors)).toEqual([]);
        const kinds = docs.map((doc) => doc.get("kind"));
        expect(kinds).not.toContain("Job");
        expect(kinds.filter((kind) => kind === "ServiceAccount")).toHaveLength(2);
        expect(kinds.filter((kind) => kind === "HTTPRoute")).toHaveLength(auth === "aws" ? 0 : 2);
        expect(kinds.includes("Ingress")).toBe(auth === "aws");
        expect(output).toContain("setup-url:");
        expect(output).not.toContain("widefleet-credentials");

        for (const doc of docs.filter((doc) => doc.get("kind") === "Deployment")) {
          const control = doc.getIn(["metadata", "name"]) === "wf-control";
          expect(JSON.stringify(doc).includes("DATABASE_URL")).toBe(control);
          expect(doc.getIn(["spec", "template", "spec", "containers", 0, "image"])).toBe(
            `docker.io/widefleet/${control ? "control-plane" : "runtime"}:${version}`,
          );

          if (doc.getIn(["metadata", "name"]) !== "wf-builder")
            expect(doc.getIn(["spec", "template", "spec", "serviceAccountName"])).toBe(
              control ? "control" : "storage",
            );
        }
      }
    } finally {
      await rm(directory, { force: true, recursive: true });
    }
  },
);

it.skipIf(helm.error && !process.env["CI"])(
  "checks published charts without replacing an existing version",
  async () => {
    const directory = await mkdtemp(join(tmpdir(), "widefleet-chart-publish-"));

    try {
      const publish = (status: string) =>
        execFileSync(
          "bash",
          [
            "-ec",
            `
      curl() { printf %s "$STATUS"; }
      helm() {
        case "$1" in
          package) command helm "$@" ;;
          registry) test "$(cat)" = fixture ;;
          push)
            test "$3" = oci://registry-1.docker.io/widefleet
            mkdir "$REPOSITORY/widefleet"
            tar -xmzf "$2" -C "$REPOSITORY"
            ;;
          pull)
            test "$2" = oci://registry-1.docker.io/widefleet/widefleet
            test "$3 $4" = "--version 1.2.3"
            cp -R "$REPOSITORY" "\${!#}"
            ;;
          *) exit 1 ;;
        esac
      }
      source tools/publish-release-chart.sh
    `,
          ],
          {
            cwd: new URL("../../../", chart),
            env: {
              PATH: process.env["PATH"],
              REPOSITORY: directory,
              GITHUB_REPOSITORY: "widefleet/widefleet",
              VERSION: "1.2.3",
              RELEASE_TAG: "v1.2.3",
              STATUS: status,
              DOCKERHUB_USERNAME: "fixture",
              DOCKERHUB_TOKEN: "fixture",
            },
            stdio: "pipe",
          },
        );

      expect(() => publish("503")).toThrow();
      publish("404");
      publish("200");
      await rm(join(directory, "widefleet", "values.yaml"));
      expect(() => publish("200")).toThrow();
    } finally {
      await rm(directory, { force: true, recursive: true });
    }
  },
);
