import { describe, expect, it } from "vitest";
import {
  assetManifest,
  assetPath,
  appSecretValue,
  appSecretPreparation,
  capabilityGrant,
  executionWorkerMetadata,
  nodeCompatibility,
  runtimeVersion,
  workerMetadata,
} from "./index.ts";

describe("runtime versions", () => {
  it.each([
    { value: "0.7.20", accepted: true },
    { value: "0.7.20+5f67a8c3d2e1", accepted: true },
    { value: "0.7.20+build.12", accepted: true },
    { value: "0.7.20-rc.1", accepted: true },
    { value: "0.7.20-rc.12+build.3", accepted: true },
    { value: "0.7.20-rc.0", accepted: false },
    { value: "0.7.20-rc.01", accepted: false },
    { value: "0.7.20-beta.1", accepted: false },
    { value: "0.7.20+", accepted: false },
    { value: "0.7.20+a..b", accepted: false },
    { value: "0.7.20+a/b", accepted: false },
    { value: `0.7.20+${"a".repeat(58)}`, accepted: false },
  ])("$value: $accepted", ({ value, accepted }) => {
    expect(runtimeVersion.safeParse(value).success).toBe(accepted);
  });
});

describe("app secret contracts", () => {
  it.each([
    { label: "empty", value: "", accepted: false },
    { label: "5000 ASCII bytes", value: "x".repeat(5000), accepted: true },
    { label: "5001 ASCII bytes", value: "x".repeat(5001), accepted: false },
    { label: "5000 UTF-8 bytes", value: "é".repeat(2500), accepted: true },
    { label: "5002 UTF-8 bytes", value: "é".repeat(2501), accepted: false },
    { label: "previous 64 KiB limit", value: "x".repeat(65536), accepted: false },
  ])("applies the same limit to input and runtime packages: $label", ({ value, accepted }) => {
    expect(appSecretValue.safeParse(value).success).toBe(accepted);
    expect(appSecretPreparation.shape.values.safeParse({ API_KEY: value }).success).toBe(accepted);
  });
});

describe("worker variables", () => {
  const metadata = { main_module: "worker.js", compatibility_date: "2026-10-01" };

  const parse = (bindings: { type: "plain_text"; name: string; text: string }[]) =>
    workerMetadata.safeParse({
      ...metadata,
      bindings,
      assets: { upload_session: "93d8fffd-d0ed-48cf-8fb7-570219c62a70" },
    }).success;

  it("reads legacy metadata and hosted cron triggers but rejects queues", () => {
    const app = { ...metadata, assets: { upload_session: crypto.randomUUID() } };

    expect(workerMetadata.safeParse({ ...app, crons: [], queue_consumers: [] }).success).toBe(true);

    expect(workerMetadata.safeParse({ ...app, crons: ["* * * * *"] }).success).toBe(true);

    for (const declaration of [
      { queue_consumers: [{ queue: "jobs" }] },
      { bindings: [{ type: "queue", name: "JOBS", queue: "jobs" }] },
    ]) {
      expect(workerMetadata.safeParse({ ...app, ...declaration }).success).toBe(false);
    }
  });

  it.each([
    { value: "", accepted: true },
    { value: "é".repeat(16384), accepted: true },
    { value: "x".repeat(16385), accepted: false },
  ])("validates variable text length", ({ value, accepted }) => {
    expect(parse([{ type: "plain_text", name: "LABEL", text: value }])).toBe(accepted);
  });
  it.each([
    { count: 32, accepted: true },
    { count: 33, accepted: false },
  ])("validates $count bindings", ({ count, accepted }) => {
    expect(
      parse(
        Array.from({ length: count }, (_, i) => ({
          type: "plain_text",
          name: `VAR_${i}`,
          text: "",
        })),
      ),
    ).toBe(accepted);
  });
});

describe("deployment contracts", () => {
  it.each([
    { flags: [], accepted: true },
    { flags: ["nodejs_als"], accepted: true },
    { flags: ["nodejs_compat"], accepted: true },
    { flags: ["nodejs_als", "nodejs_compat"], accepted: true },
    { flags: ["nodejs_compat", "nodejs_compat"], accepted: false },
    { flags: ["unsupported_flag"], accepted: false },
  ])("validates compatibility flags $flags", ({ flags, accepted }) => {
    expect(
      workerMetadata.safeParse({
        main_module: "worker.js",
        compatibility_date: "2026-10-01",
        compatibility_flags: flags,
        assets: { upload_session: "93d8fffd-d0ed-48cf-8fb7-570219c62a70" },
      }).success,
    ).toBe(accepted);
  });

  it.each([
    { date: "2026-08-03", flags: ["nodejs_compat"], enabled: true },
    { date: "2026-08-03", flags: ["nodejs_als"], enabled: false },
    { date: "2026-08-03", flags: [], enabled: false },
    { date: "2026-08-04", flags: [], enabled: true },
    { date: "2026-10-01", flags: ["nodejs_als"], enabled: true },
  ])("enables Node.js compatibility on $date with $flags: $enabled", ({ date, flags, enabled }) => {
    expect(nodeCompatibility({ compatibility_date: date, compatibility_flags: flags })).toBe(
      enabled,
    );
  });

  it.each(["/../secret", "/a/../secret", "/a//file", "/a\\file", "/a\u0000file", "relative"])(
    "rejects unsafe asset path %s",
    (path) => {
      expect(assetPath.safeParse(path).success).toBe(false);
    },
  );

  it("rejects conflicting lengths for a content hash", () => {
    const hash = "a".repeat(32);

    expect(
      assetManifest.safeParse({
        "/one.txt": { hash, size: 1 },
        "/two.txt": { hash, size: 2 },
      }).success,
    ).toBe(false);
  });

  it("rejects resource bindings that shadow the assets binding", () => {
    expect(
      workerMetadata.safeParse({
        main_module: "worker.js",
        compatibility_date: "2026-10-01",
        bindings: [{ type: "d1", name: "ASSETS", database_name: "notes" }],
        assets: { upload_session: "93d8fffd-d0ed-48cf-8fb7-570219c62a70" },
      }).success,
    ).toBe(false);
  });

  it("carries required secrets for the control plane, apart from bindings", () => {
    const parse = (required_secrets: string[]) =>
      workerMetadata.safeParse({
        main_module: "worker.js",
        compatibility_date: "2026-10-01",
        bindings: [{ type: "plain_text", name: "GREETING", text: "hi" }],
        required_secrets,
        assets: { upload_session: "93d8fffd-d0ed-48cf-8fb7-570219c62a70" },
      });

    const parsed = parse(["API_KEY"]);

    expect(parsed.data?.required_secrets).toEqual(["API_KEY"]);
    // Runtimes do not know the field; the control plane checks it.
    expect(parsed.data && executionWorkerMetadata(parsed.data)).not.toHaveProperty(
      "required_secrets",
    );

    for (const names of [["API_KEY", "API_KEY"], ["GREETING"], ["ASSETS"], ["WIDEFLEET_KEY"]])
      expect(parse(names).success).toBe(false);
  });

  it("rejects undeclared binding types", () => {
    expect(
      workerMetadata.safeParse({
        main_module: "worker.js",
        compatibility_date: "2026-10-01",
        bindings: [{ type: "service", name: "OTHER_APP", service: "another-app" }],
        assets: { upload_session: "93d8fffd-d0ed-48cf-8fb7-570219c62a70" },
      }).success,
    ).toBe(false);
  });
});

it("requires an app target and rejects legacy connector grants", () => {
  expect(capabilityGrant.safeParse({ connector: "mail", entrypoint: "default" }).success).toBe(
    false,
  );
  expect(capabilityGrant.safeParse({ entrypoint: "default" }).success).toBe(false);
  expect(
    capabilityGrant.safeParse({
      app: "93d8fffd-d0ed-48cf-8fb7-570219c62a70",
      entrypoint: "default",
    }).success,
  ).toBe(true);
});
