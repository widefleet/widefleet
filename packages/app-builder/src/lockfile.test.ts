import { readdirSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { z } from "zod";
import { installPlan, readDependencies } from "./lockfile.ts";

const lockfile = (snapshots: string) =>
  [
    "lockfileVersion: '9.0'",
    "",
    "importers:",
    "",
    "  .:",
    "    dependencies:",
    "      app-library:",
    "        specifier: ^1.0.0",
    "        version: 1.2.0(peer-library@3.0.0)",
    "    devDependencies:",
    "      test-runner:",
    "        specifier: 2.0.0",
    "        version: 2.0.0",
    "",
    "packages:",
    "",
    "  app-library@1.2.0:",
    "    resolution: {integrity: sha512-app}",
    "    peerDependencies:",
    "      peer-library: '*'",
    "",
    "  peer-library@3.0.0:",
    "    resolution: {integrity: sha512-peer}",
    "",
    "  helper@1.0.0:",
    "    resolution: {integrity: sha512-helper}",
    "",
    "  helper@0.9.0:",
    "    resolution: {integrity: sha512-old-helper}",
    "",
    "  optional-helper@4.0.0:",
    "    resolution: {integrity: sha512-optional}",
    "",
    "  native-helper@4.0.0:",
    "    resolution: {integrity: sha512-native}",
    "    os: [darwin]",
    "    cpu: [arm64]",
    "",
    "  test-runner@2.0.0:",
    "    resolution: {integrity: sha512-runner}",
    "",
    "snapshots:",
    "",
    snapshots,
  ].join("\n");

const project = (
  snapshots: string,
  dependencies: Record<string, string> = { "app-library": "^1.0.0" },
) => ({
  "package.json": JSON.stringify({ dependencies, devDependencies: { "test-runner": "2.0.0" } }),
  "pnpm-lock.yaml": lockfile(snapshots),
});

const snapshots = [
  "  app-library@1.2.0(peer-library@3.0.0):",
  "    dependencies:",
  "      helper: 1.0.0",
  "      peer-library: 3.0.0",
  "    optionalDependencies:",
  "      optional-helper: 4.0.0",
  "      native-helper: 4.0.0",
  "",
  "  peer-library@3.0.0: {}",
  "",
  "  helper@1.0.0: {}",
  "",
  "  optional-helper@4.0.0: {}",
  "",
  "  native-helper@4.0.0: {}",
  "",
  "  test-runner@2.0.0:",
  "    dependencies:",
  "      helper: 0.9.0",
  "",
  "  helper@0.9.0: {}",
  "",
].join("\n");

const sorted = (plan: ReturnType<typeof installPlan>) =>
  plan.toSorted((left, right) => left.name.localeCompare(right.name));

describe("install plans", () => {
  it("follows the dependencies, peers and optional dependencies the lockfile resolves", () => {
    const files = project(snapshots);

    // The platform's native package is left out.
    expect(sorted(installPlan(files, readDependencies(files)))).toEqual([
      { name: "app-library", version: "1.2.0", integrity: "sha512-app" },
      { name: "helper", version: "1.0.0", integrity: "sha512-helper" },
      { name: "optional-helper", version: "4.0.0", integrity: "sha512-optional" },
      { name: "peer-library", version: "3.0.0", integrity: "sha512-peer" },
    ]);
  });

  it("rejects packages the builder cannot install", () => {
    const aliased = project(snapshots.replace("helper: 1.0.0", "helper: other-helper@1.0.0"));

    expect(() => installPlan(aliased, readDependencies(aliased))).toThrow(
      "helper is an aliased package",
    );

    const unverified = project(snapshots);

    unverified["pnpm-lock.yaml"] = unverified["pnpm-lock.yaml"].replace(
      "{integrity: sha512-helper}",
      "{tarball: https://example.test/helper.tgz}",
    );

    expect(() => installPlan(unverified, readDependencies(unverified))).toThrow(
      "helper@1.0.0 is not from a registry",
    );
  });

  it("rejects a graph with two versions of one package", () => {
    const files = project(snapshots);

    expect(() => installPlan(files, { "app-library": "^1.0.0", "test-runner": "2.0.0" })).toThrow(
      "pnpm-lock.yaml installs helper 0.9.0 and 1.0.0",
    );
  });

  it("reads the project's lockfile after the one of pnpm itself", () => {
    const files = project(snapshots);
    const tools = ["---", "lockfileVersion: '9.0'", "importers:", "  .: {}", "", "---", ""];

    files["pnpm-lock.yaml"] = [...tools, files["pnpm-lock.yaml"]].join("\n");

    expect(installPlan(files, readDependencies(files))).toHaveLength(4);
  });

  it("leaves out of a finished build's documentation what the builder cannot install", () => {
    const reasons: string[] = [];
    const leaveOut = (reason: string) => reasons.push(reason);
    const files = project(snapshots.replace("peer-library: 3.0.0", "peer-library: file:../peer"));

    const roots = { "app-library": "^1.0.0", "test-runner": "2.0.0", other: "1.0.0" };

    // Both roots bring a helper; the plan keeps the first.
    expect(sorted(installPlan(files, roots, leaveOut)).map(({ name }) => name)).toEqual([
      "app-library",
      "helper",
      "optional-helper",
      "test-runner",
    ]);
    expect(reasons).toEqual([
      "pnpm-lock.yaml does not match package.json. Run pnpm install and commit it",
      "peer-library is a local package, which the builder cannot install",
    ]);

    for (const lockfile of [undefined, "lockfileVersion: '10.0'\nimporters: {}\n", "[unclosed"])
      expect(installPlan(lockfile ? { "pnpm-lock.yaml": lockfile } : {}, roots, leaveOut)).toEqual(
        [],
      );
  });

  it("rejects a missing or stale lockfile", () => {
    expect(() => installPlan({ "package.json": "{}" }, { "app-library": "^1.0.0" })).toThrow(
      "The project has no pnpm-lock.yaml",
    );

    const stale = project(snapshots, { "app-library": "^1.1.0" });

    expect(() => installPlan(stale, readDependencies(stale))).toThrow(
      "pnpm-lock.yaml does not match package.json",
    );

    const added = project(snapshots, { "app-library": "^1.0.0", other: "1.0.0" });

    expect(() => installPlan(added, readDependencies(added))).toThrow(
      "pnpm-lock.yaml does not match package.json",
    );
  });

  it("needs no lockfile for a project without dependencies", () => {
    expect(installPlan({ "package.json": "{}" }, {})).toEqual([]);
  });

  it("installs a package any path requires, whatever the order of the walk", () => {
    // `wrapper` requires `native-tool`, which `cli` lists as optional.
    const files = {
      "package.json": JSON.stringify({ dependencies: { cli: "1.0.0", wrapper: "1.0.0" } }),
      "pnpm-lock.yaml": [
        "lockfileVersion: '9.0'",
        "",
        "importers:",
        "",
        "  .:",
        "    dependencies:",
        "      cli:",
        "        specifier: 1.0.0",
        "        version: 1.0.0",
        "      wrapper:",
        "        specifier: 1.0.0",
        "        version: 1.0.0",
        "",
        "packages:",
        "",
        ...["cli", "wrapper"].flatMap((name) => [
          `  ${name}@1.0.0:`,
          `    resolution: {integrity: sha512-${name}}`,
          "",
        ]),
        "  native-tool@2.0.0:",
        "    resolution: {integrity: sha512-native}",
        "    os: [linux]",
        "",
        "snapshots:",
        "",
        "  cli@1.0.0:",
        "    optionalDependencies:",
        "      native-tool: 2.0.0",
        "",
        "  wrapper@1.0.0:",
        "    dependencies:",
        "      native-tool: 2.0.0",
        "",
        "  native-tool@2.0.0: {}",
        "",
      ].join("\n"),
    };

    const expected = [
      { name: "cli", version: "1.0.0", integrity: "sha512-cli" },
      { name: "native-tool", version: "2.0.0", integrity: "sha512-native" },
      { name: "wrapper", version: "1.0.0", integrity: "sha512-wrapper" },
    ];

    expect(sorted(installPlan(files, { cli: "1.0.0", wrapper: "1.0.0" }))).toEqual(expected);
    expect(sorted(installPlan(files, { wrapper: "1.0.0", cli: "1.0.0" }))).toEqual(expected);
  });

  // Template installs build these projects; each must build with one version per package.
  it("resolves the dependencies of every template", () => {
    const templates = fileURLToPath(new URL("../../../templates/", import.meta.url).href);

    for (const template of readdirSync(templates, { withFileTypes: true })) {
      if (!template.isDirectory()) continue;

      const files = Object.fromEntries(
        ["package.json", "pnpm-lock.yaml"].map((name) => [
          name,
          readFileSync(`${templates}${template.name}/${name}`, "utf8"),
        ]),
      );

      expect(
        installPlan(files, readDependencies(files)).map(({ name }) => name),
        template.name,
      ).toContain("zod");

      // Documentation also installs the type packages among the development dependencies.
      const { devDependencies } = z
        .object({ devDependencies: z.record(z.string(), z.string()) })
        .parse(JSON.parse(files["package.json"] ?? "{}"));

      const types = Object.fromEntries(
        Object.entries(devDependencies).filter(
          ([name]) =>
            name.startsWith("@types/") ||
            name.startsWith("@tsconfig/") ||
            name === "@cloudflare/workers-types",
        ),
      );

      expect(
        installPlan(files, { ...readDependencies(files), ...types }).map(({ name }) => name),
        template.name,
      ).toContain("@types/node");
    }
  });
});
