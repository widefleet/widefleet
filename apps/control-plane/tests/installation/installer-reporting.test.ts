import { spawnSync } from "node:child_process";
import { expect, it } from "vitest";
import { z } from "zod";

const event = z.strictObject({
  api_key: z.string().startsWith("phc_"),
  event: z.string(),
  properties: z.strictObject({
    distinct_id: z.string().regex(/^installer:[a-f0-9-]{36}$/),
    provider: z.enum(["aws", "azure"]),
    version: z.literal("1.2.3"),
    scope: z.literal("installer"),
    schema_version: z.literal(1),
    stage: z.string(),
    duration_seconds: z.number().nonnegative(),
    error_category: z.string().optional(),
    $process_person_profile: z.literal(false),
    $geoip_disable: z.literal(true),
  }),
});

function install(env: Record<string, string>, status = 0) {
  const result = spawnSync(
    "bash",
    [
      "-c",
      `
curl() {
  if [[ $* == *https://eu.i.posthog.com/i/v0/e/ ]]; then
    cat
    return 28
  fi
}
sha256sum() { cat >/dev/null; }
tar() { :; }
source infra/cloud/client-tools.sh
stage=database_permissions
echo "private error text" >&2
exit "$STATUS"
`,
    ],
    {
      cwd: new URL("../../../../", import.meta.url),
      env: {
        ...env,
        STATUS: String(status),
        VERSION: "1.2.3",
        OWNER_EMAIL: "owner@example.test",
        STORAGE_NAME: "fixture",
        CALLBACK: "private callback URL",
      },
      encoding: "utf8",
      timeout: 5000,
    },
  );

  expect(result.status).toBe(status);
  expect(result.stderr).toBe("private error text\n");

  return result.stdout
    .trim()
    .split("\n")
    .filter(Boolean)
    .map((line) => event.parse(JSON.parse(line)));
}

it("reports one AWS attempt despite delivery failures and preserves the SQL exit code", () => {
  const [start, failure, ...extra] = install({ OPERATION: "Create" }, 3);
  expect(extra).toEqual([]);
  expect(start?.event).toBe("installation_started");
  expect(start?.properties).toMatchObject({ provider: "aws", stage: "tools" });
  expect(failure?.event).toBe("installation_failed");
  expect(failure?.properties).toMatchObject({
    distinct_id: start?.properties.distinct_id,
    stage: "database_permissions",
    error_category: "sql_error",
  });
});

it("uses fresh Azure attempt IDs and keeps a successful exit if reporting fails", () => {
  const env = { AZ_SCRIPTS_OUTPUT_PATH: "/tmp/example" };
  const events = install(env);
  expect(events.map((item) => item.event)).toEqual([
    "installation_started",
    "installation_completed",
  ]);
  expect(events[1]?.properties).toMatchObject({
    provider: "azure",
    stage: "done",
    distinct_id: events[0]?.properties.distinct_id,
  });
  expect(events[1]?.properties.error_category).toBeUndefined();
  expect(install(env)[0]?.properties.distinct_id).not.toBe(events[0]?.properties.distinct_id);
});

it("ignores AWS updates, deletes and opted-out attempts", () => {
  expect(install({ OPERATION: "Update" })).toEqual([]);
  expect(install({ OPERATION: "Delete" })).toEqual([]);
  expect(install({ OPERATION: "Create", PLATFORM_USAGE_REPORTING: "false" })).toEqual([]);
  expect(
    install({ AZ_SCRIPTS_OUTPUT_PATH: "/tmp/example", WIDEFLEET_TELEMETRY_DISABLED: "1" }),
  ).toEqual([]);
});
