import { execFileSync, spawnSync } from "node:child_process";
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
