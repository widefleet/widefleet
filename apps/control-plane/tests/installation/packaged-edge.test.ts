import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { describe, expect, it } from "vitest";
import { z } from "zod";

const execute = promisify(execFile);

describe.runIf(process.env["RUN_PACKAGED_EDGE_TESTS"] === "1")(
  "Packaged edge configuration",
  () => {
    it("imports the packaged workspace packages and renders static routes in the production image", async () => {
      const result = await execute("docker", [
        "run",
        "--rm",
        "--network=none",
        "--env=PLATFORM_URL=https://platform.example.test",
        "--env=APP_DOMAIN=apps.example.test",
        "--env=PLATFORM_CONFIG_DIRECTORY=/tmp/installation/config",
        process.env["PLATFORM_CONTROL_PLANE_IMAGE"] ?? "widefleet-control-plane:sso-check",
        "node",
        "--input-type=module",
        "--eval",
        `
        // Tools in the image import these through the exports prepare-deploy.ts rewrites.
        await import("@platform/auth-proxy");
        await import("@platform/contracts");
        await import("./tools/configure-edge.ts");
        const { readFile } = await import("node:fs/promises");
        console.log(await readFile("/tmp/installation/config/routes/platform.yaml", "utf8"));
      `,
      ]);

      const routes = z
        .object({ http: z.object({ services: z.object({ "app-sso": z.unknown() }) }) })
        .parse(JSON.parse(result.stdout));

      expect(routes.http.services["app-sso"]).toBeDefined();
    }, 30_000);
  },
);
