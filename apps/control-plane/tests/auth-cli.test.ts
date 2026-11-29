import { execFile } from "node:child_process";
import { once } from "node:events";
import { chmod, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { z } from "zod";
import { skipCliUpdateCheck } from "./cli-process.ts";

const execute = promisify(execFile);

const failedCommand = z.object({ code: z.number(), stdout: z.string(), stderr: z.string() });

describe.runIf(process.env["RUN_CLI_TESTS"] === "1")("CLI authentication diagnostics", () => {
  let directory: string;
  let unavailableOrigin: string;

  beforeAll(async () => {
    directory = await mkdtemp(join(tmpdir(), "widefleet-auth-cli-"));
    await skipCliUpdateCheck(directory);
    const server = createServer();
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    unavailableOrigin = `http://127.0.0.1:${z.object({ port: z.number() }).parse(server.address()).port}`;
    await new Promise<void>((resolve, reject) =>
      server.close((error) => (error ? reject(error) : resolve())),
    );
  });

  afterAll(async () => {
    await rm(directory, { recursive: true, force: true });
  });

  const cliFailure = async (token?: string) => {
    try {
      await execute(
        process.env["CLI_BINARY"] ??
          fileURLToPath(
            new URL(
              `../../../target/debug/widefleet${process.platform === "win32" ? ".exe" : ""}`,
              import.meta.url,
            ),
          ),
        ["--url", unavailableOrigin, "whoami"],
        {
          timeout: 10000,
          env: {
            ...process.env,
            CI: undefined,
            WIDEFLEET_TELEMETRY_DEBUG: "1",
            WIDEFLEET_TELEMETRY_DISABLED: "0",
            PLATFORM_USAGE_REPORTING: undefined,
            PLATFORM_CRASH_REPORTING: undefined,
            PLATFORM_ACCESS_TOKEN: token,
            PLATFORM_SESSION_FILE: undefined,
            XDG_STATE_HOME: directory,
            DBUS_SESSION_BUS_ADDRESS: `unix:path=${join(directory, "missing-bus")}`,
            NO_PROXY: "127.0.0.1",
            no_proxy: "127.0.0.1",
          },
        },
      );
    } catch (error) {
      return failedCommand.parse(error);
    }

    throw new Error("Expected authentication to fail");
  };

  it.runIf(process.platform === "linux")(
    "reports a missing session without a credential service and names the alternatives",
    async () => {
      const result = await cliFailure();
      expect(result.code).toBe(1);
      expect(result.stdout).toBe("");
      expect(result.stderr).toContain("No session is stored");
      expect(result.stderr).toContain("Run widefleet login first");
      expect(result.stderr).toContain("PLATFORM_SESSION_FILE");
      expect(result.stderr).toContain("PLATFORM_ACCESS_TOKEN");
      expect(result.stderr).not.toContain("zbus");
      expect(result.stderr).not.toContain("No default store has been set");
      expect(result.stderr).toContain('"error_code":"session_unreachable"');
      expect(result.stderr).toContain('"error_category":"usage"');
      expect(result.stderr).not.toContain('"event":"$exception"');
    },
  );

  it("bypasses the credential store and prints transport causes before telemetry", async () => {
    const result = await cliFailure("synthetic-access-token-never-log");
    const diagnostic = result.stderr.split("[widefleet telemetry]")[0];

    expect(result.code).toBe(1);
    expect(result.stdout).toBe("");
    expect(result.stderr).toContain("[widefleet telemetry]");
    expect(diagnostic).toContain("HTTP request failed");
    expect(diagnostic).toContain("Caused by:");
    expect(diagnostic).toMatch(/connection refused|actively refused/i);
    expect(result.stderr).not.toContain(unavailableOrigin);
    expect(result.stderr).not.toContain("synthetic-access-token-never-log");
    expect(result.stderr).not.toContain("Credential store failed");
  });
});

describe.runIf(process.env["RUN_CLI_TESTS"] === "1" && process.platform !== "win32")(
  "CLI connection configuration with a local OAuth fixture",
  () => {
    let directory: string;
    let origin: string;
    let configFile: string;
    let sessionFile: string;
    let tokenError: string | undefined;
    let incompleteTokens = false;

    const requests: string[] = [];

    const server = createServer((request, response) => {
      request.resume();
      requests.push(request.url ?? "");
      response.setHeader("content-type", "application/json");

      switch (request.url) {
        case "/api/auth/device/code":
          response.end(
            JSON.stringify({
              device_code: "synthetic-device-code",
              user_code: "TEST-CODE",
              verification_uri: `${origin}/device`,
              expires_in: 60,
              interval: 1,
            }),
          );
          break;
        case "/api/auth/oauth2/token":
          if (tokenError) response.writeHead(400).end(JSON.stringify({ error: tokenError }));
          else
            response.end(
              JSON.stringify({
                access_token: "synthetic-access-token-never-log",
                refresh_token: incompleteTokens ? "" : "synthetic-refresh-token-never-log",
                expires_in: 300,
                token_type: "Bearer",
              }),
            );
          break;
        case "/api/v1/me":
          response.end(JSON.stringify({ email: "employee@example.test" }));
          break;
        case "/api/auth/oauth2/revoke":
          response.end("{}");
          break;
        default:
          response.writeHead(404).end("{}");
      }
    });

    beforeAll(async () => {
      directory = await mkdtemp(join(tmpdir(), "widefleet-connection-"));
      await skipCliUpdateCheck(join(directory, "state"));
      server.listen(0, "127.0.0.1");
      await once(server, "listening");
      origin = `http://127.0.0.1:${z.object({ port: z.number() }).parse(server.address()).port}`;
    });

    beforeEach(() => {
      const id = crypto.randomUUID();
      configFile = join(directory, `${id}.json`);
      sessionFile = join(directory, id, "session.json");
      tokenError = undefined;
      incompleteTokens = false;
      requests.length = 0;
    });

    afterAll(async () => {
      await new Promise<void>((resolve, reject) =>
        server.close((error) => (error ? reject(error) : resolve())),
      );
      await rm(directory, { recursive: true, force: true });
    });

    const cli = (args: string[], overrides: NodeJS.ProcessEnv = {}) =>
      execute(
        process.env["CLI_BINARY"] ??
          fileURLToPath(new URL("../../../target/debug/widefleet", import.meta.url)),
        args,
        {
          timeout: 10000,
          env: {
            ...process.env,
            PLATFORM_URL: undefined,
            PLATFORM_ACCESS_TOKEN: undefined,
            PLATFORM_CONFIG_FILE: configFile,
            PLATFORM_SESSION_FILE: sessionFile,
            XDG_STATE_HOME: join(directory, "state"),
            WIDEFLEET_TELEMETRY_DISABLED: "1",
            NO_PROXY: "127.0.0.1",
            no_proxy: "127.0.0.1",
            ...overrides,
          },
        },
      );

    it("remembers a successful login and uses the URL for API calls and logout", async () => {
      const login = await cli(["--url", origin, "login"]);
      expect(JSON.parse(await readFile(configFile, "utf8"))).toEqual({ platform_url: origin });
      expect(login.stdout + login.stderr).not.toContain("synthetic-access-token-never-log");
      expect(login.stdout + login.stderr).not.toContain("synthetic-refresh-token-never-log");
      expect(JSON.parse((await cli(["whoami"])).stdout)).toEqual({
        email: "employee@example.test",
      });
      await cli(["logout"]);
      expect(requests).toEqual([
        "/api/auth/device/code",
        "/api/auth/oauth2/token",
        "/api/v1/me",
        "/api/auth/oauth2/revoke",
      ]);
      expect(JSON.parse(await readFile(configFile, "utf8"))).toEqual({ platform_url: origin });
    });

    it.each(["flag", "environment"])(
      "keeps explicit %s login usable without a home or default configuration directory",
      async (selection) => {
        const environment = {
          HOME: undefined,
          XDG_CONFIG_HOME: undefined,
          PLATFORM_CONFIG_FILE: undefined,
          PLATFORM_URL: selection === "environment" ? origin : undefined,
        };

        const flags = selection === "flag" ? ["--url", origin] : [];
        const login = await cli([...flags, "login"], environment);
        expect(login.stderr).toContain("Platform URL will not be saved");
        expect(login.stderr).toContain("Continue supplying --url or PLATFORM_URL");
        expect(JSON.parse((await cli([...flags, "whoami"], environment)).stdout)).toEqual({
          email: "employee@example.test",
        });
        await cli([...flags, "logout"], environment);
        await expect(readFile(configFile)).rejects.toMatchObject({ code: "ENOENT" });
      },
    );

    it("keeps the previous URL when a new login is denied", async () => {
      await cli(["config", "set-url", "https://previous.example.test"]);
      tokenError = "access_denied";
      await expect(cli(["--url", origin, "login"])).rejects.toThrow("Device login was denied");
      expect(JSON.parse(await readFile(configFile, "utf8"))).toEqual({
        platform_url: "https://previous.example.test",
      });
    });

    const reportFailure = async (command: string) => {
      const result = await cli(["--url", origin, command], {
        CI: undefined,
        WIDEFLEET_TELEMETRY_DEBUG: "1",
        WIDEFLEET_TELEMETRY_DISABLED: "0",
        PLATFORM_USAGE_REPORTING: undefined,
        PLATFORM_CRASH_REPORTING: undefined,
      }).then(
        () => {
          throw new Error("Expected command to fail");
        },
        (cause: unknown) => failedCommand.parse(cause),
      );

      expect(result.code).toBe(1);

      const telemetry = result.stderr
        .split("\n")
        .filter((line) => line.startsWith("[widefleet telemetry] "))
        .join("\n");

      expect(telemetry).toContain('"event":"cli_command_completed"');
      expect(telemetry).toContain('"outcome":"failed"');

      for (const privateValue of [
        origin,
        sessionFile,
        "synthetic-access-token-never-log",
        "synthetic-refresh-token-never-log",
        "private-error-never-log",
      ]) {
        expect(telemetry).not.toContain(privateValue);
      }

      return telemetry;
    };

    it.each([
      { response: "access_denied", code: "login_denied", category: "usage", issue: false },
      { response: "expired_token", code: "login_expired", category: "usage", issue: false },
      {
        response: "private-error-never-log",
        code: "invalid_login_response",
        category: "technical",
        issue: true,
      },
    ])(
      "keeps OAuth $response visible with its concrete cause",
      async ({ response, code, category, issue }) => {
        tokenError = response;
        const telemetry = await reportFailure("login");
        expect(telemetry).toContain(`"error_code":"${code}"`);
        expect(telemetry).toContain(`"error_category":"${category}"`);
        expect(telemetry.includes('"event":"$exception"')).toBe(issue);
      },
    );

    it("reports incomplete credentials as a server defect", async () => {
      incompleteTokens = true;
      const telemetry = await reportFailure("login");
      expect(telemetry).toContain('"error_code":"incomplete_credentials"');
      expect(telemetry).toContain('"error_category":"technical"');
      expect(telemetry).toContain('"event":"$exception"');
      await expect(readFile(sessionFile)).rejects.toMatchObject({ code: "ENOENT" });
    });

    it("distinguishes missing, corrupt and unsafe session storage", async () => {
      const missing = await reportFailure("whoami");
      expect(missing).toContain('"error_code":"login_required"');
      expect(missing).toContain('"error_category":"usage"');
      expect(missing).not.toContain('"event":"$exception"');
      await writeFile(sessionFile, "private-error-never-log", { mode: 0o600 });
      const corrupt = await reportFailure("whoami");
      expect(corrupt).toContain('"error_code":"session_corrupt"');
      expect(corrupt).toContain('"error_category":"technical"');
      expect(corrupt).toContain('"event":"$exception"');
      await chmod(sessionFile, 0o644);
      const unsafe = await reportFailure("whoami");
      expect(unsafe).toContain('"error_code":"session_permissions"');
      expect(unsafe).toContain('"error_category":"usage"');
      expect(unsafe).not.toContain('"event":"$exception"');
      expect(requests).toEqual([]);
    });

    it("inspects, replaces and clears configuration without contacting an API", async () => {
      expect(JSON.parse((await cli(["config"])).stdout)).toMatchObject({ platform_url: null });
      await cli(["config", "set-url", "https://platform.example.test:443/"]);
      expect(JSON.parse((await cli(["config", "show"])).stdout)).toMatchObject({
        platform_url: "https://platform.example.test",
        source: "user",
        config_file: configFile,
      });
      expect(JSON.parse((await cli(["--url", origin, "config", "show"])).stdout)).toMatchObject({
        platform_url: origin,
        source: "override",
      });
      await cli(["config", "unset-url"]);
      expect(JSON.parse((await cli(["config"])).stdout)).toMatchObject({ platform_url: null });
      expect(requests).toEqual([]);
    });

    it("reports a broken configuration and allows an explicit override to bypass it", async () => {
      await writeFile(configFile, "{");
      await expect(cli(["whoami"])).rejects.toThrow("Invalid CLI configuration");
      expect(JSON.parse((await cli(["--url", origin, "config"])).stdout)).toMatchObject({
        platform_url: origin,
        source: "override",
      });
      expect(requests).toEqual([]);
    });

    it("does not change the selected URL when an update is invalid", async () => {
      await cli(["config", "set-url", origin]);
      await expect(cli(["config", "set-url", "http://insecure.example.test"])).rejects.toThrow(
        "Use an HTTPS platform origin",
      );
      expect(JSON.parse(await readFile(configFile, "utf8"))).toEqual({ platform_url: origin });
      expect(requests).toEqual([]);
    });
  },
);
