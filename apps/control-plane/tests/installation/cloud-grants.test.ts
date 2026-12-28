import { spawnSync } from "node:child_process";
import { expect, it } from "vitest";

const grant = (scenario: string) =>
  spawnSync(
    "bash",
    [
      "-c",
      `
set -euo pipefail
curl() { :; }
sha256sum() { cat >/dev/null; }
tar() { :; }
sleep() { SECONDS=$((SECONDS + 60)); }
attempt=0
kubectl() {
  case "$*" in
    run*) echo run ;;
    wait*) echo wait ;;
    exec*" -- true")
      echo probe
      if read -r line; then echo "probe read stdin"; exit 1; fi
      attempt=$((attempt + 1))
      if [[ $scenario == timeout || $attempt == 1 ]]; then
        echo "remote error: tls: internal error" >&2
        return 1
      fi ;;
    exec*" -i "*)
      echo grant
      cat
      if [[ $scenario == sql-error ]]; then return 3; fi ;;
    delete*) echo delete ;;
    *) exit 2 ;;
  esac
}
source infra/cloud/client-tools.sh
grant_database wf_admin widefleet
`,
    ],
    {
      cwd: new URL("../../../../", import.meta.url),
      env: {
        scenario,
        VERSION: "1.2.3",
        OWNER_EMAIL: "owner@example.test",
        STORAGE_NAME: "fixture",
        PGHOST: "postgres.example.test",
      },
      input: "ca\npassword\nSELECT 1;\n",
      encoding: "utf8",
      timeout: 5000,
    },
  );

it("waits for kubelet TLS before streaming database credentials and grants once", () => {
  const result = grant("recover");
  expect(result.status).toBe(0);
  expect(result.stdout).toBe("run\nwait\nprobe\nprobe\ngrant\nca\npassword\nSELECT 1;\ndelete\n");
});

it("removes the client pod without sending credentials when TLS never becomes ready", () => {
  const result = grant("timeout");
  expect(result.status).toBe(1);
  expect(result.stderr).toContain("Timed out");
  expect(result.stdout).toMatch(/^run\nwait\n(probe\n)+delete\n$/);
});

it("preserves database errors and cleans up without replaying SQL", () => {
  const result = grant("sql-error");
  expect(result.status).toBe(3);
  expect(result.stdout.match(/SELECT 1;/g)).toHaveLength(1);
  expect(result.stdout).toMatch(/delete\n$/);
});
