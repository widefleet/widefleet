// Builds and deploys commits from Widefleet Git in a Linux container, as on a
// computer: install the locked dependencies, then run `widefleet deploy`.
// Credentials stay in this Worker. The container reaches only the npm registry,
// reads of its app's repository and the control plane calls of `widefleet
// deploy` for its app, which the Outbound entrypoint authorizes. Only the
// control plane reaches the CI, through a service binding to `AppCi`.
//
// It also adds packages to a project's package.json and lockfile with the pnpm
// of the build image, for agents that edit a project without a computer. That
// container reaches only the npm registry and receives no credentials.
import { DurableObject, WorkerEntrypoint } from "cloudflare:workers";
import { gitUrlHeader, sourceCredential } from "@platform/contracts";
import { dependencyFileLimits, type dependencyFiles } from "@platform/contracts";
import { inJurisdiction } from "@platform/contracts/jurisdiction";
import {
  ciBuildRequest,
  ciBuildResult,
  ciLockRequest,
  ciLockResult,
} from "@platform/contracts/builds";
import { z } from "zod";

const registry = "registry.npmjs.org";

const source = "/build/source";

// Where a resolution writes the project files it was given.
const project = "/build/project";

// Intercepted HTTPS is signed with the Containers CA. Commands do not inherit
// the environment of start(), so each command receives it.
const certificates = "/etc/cloudflare/certs/cloudflare-containers-ca.crt";

// The log keeps the end of the output, where failures are reported.
const logLimit = 256 * 1024;

// Keeps a container running for a while after its build call was lost, so the
// workflow's retry can join the run while this object still holds it. The
// deadline alarm still stops it.
const inactivityTimeout = 15 * 60 * 1000;

// The log of an outcome nobody released is dropped after this.
const logLifetime = 24 * 60 * 60 * 1000;

const instant = z.number().nonnegative();

interface Env {
  BUILDS: DurableObjectNamespace<BuildSandbox>;
  // The installation's jurisdiction, where builds run.
  WIDEFLEET_JURISDICTION?: string;
}

interface OutboundProps {
  appId: string;
  build: string;
  repository: string;
  platform: { origin: string; organizationId: string; authorization: string };
}

interface BuildSandboxState extends DurableObjectState {
  readonly exports: {
    Outbound: (options: { props: OutboundProps }) => Fetcher;
    RegistryOutbound: (options: { props: Record<string, never> }) => Fetcher;
  };
}

const denied = (request: Request) =>
  new Response(`Builds cannot reach ${request.method} ${new URL(request.url).origin}\n`, {
    status: 403,
  });

/**
 * The repository requests of a clone, a fetch and the up-to-date check of the
 * source push of `widefleet deploy`. Builds cannot write to the repository.
 */
const repositoryRead = (method: string, path: string, query: string) =>
  [
    "GET /info/refs?service=git-upload-pack",
    "POST /git-upload-pack",
    "GET /info/refs?service=git-receive-pack",
  ].includes(`${method} ${path}${query}`);

/** The control plane requests of `widefleet deploy APP` for the build's app. */
const deployment = (method: string, path: string, appId: string) => {
  const app = `/api/v1/apps/${appId}`;

  const calls = new Map([
    [
      "POST",
      ["/api/v1/apps/source-target", `${app}/source/prepare`, `${app}/assets-upload-session`],
    ],
    ["PUT", [`${app}/assets/[^/]+/[^/]+`, `${app}/worker`]],
    ["GET", [`${app}/network`]],
  ]);

  return (calls.get(method) ?? []).some((pattern) => new RegExp(`^${pattern}$`).test(path));
};

/** Every HTTP and HTTPS request of a build reaches this entrypoint. */
export class Outbound extends WorkerEntrypoint<Env, OutboundProps> {
  override async fetch(request: Request) {
    const url = new URL(request.url);
    const { appId, build, platform } = this.ctx.props;

    if (url.protocol === "https:" && url.hostname === registry)
      return fetch(request, { redirect: "manual" });

    const repository = new URL(this.ctx.props.repository);

    if (url.origin === repository.origin && url.pathname.startsWith(repository.pathname)) {
      if (
        !repositoryRead(request.method, url.pathname.slice(repository.pathname.length), url.search)
      )
        return denied(request);

      const headers = new Headers(request.headers);
      headers.set("authorization", await this.#repositoryAuthorization());

      return fetch(new Request(request, { headers }), { redirect: "manual" });
    }

    if (url.origin === platform.origin && deployment(request.method, url.pathname, appId)) {
      const headers = new Headers(request.headers);
      headers.set("authorization", platform.authorization);
      headers.set("x-widefleet-organization", platform.organizationId);

      // The build publishes once, however often it runs.
      if (request.method === "PUT" && url.pathname.endsWith("/worker"))
        headers.set("idempotency-key", build);

      const response = await fetch(new Request(request, { headers }), { redirect: "manual" });

      if (response.ok && url.pathname.endsWith("/source/prepare"))
        return this.#preparedAtBuildAddress(response);

      return response;
    }

    return denied(request);
  }

  /**
   * `widefleet deploy` saves source to the address the build cloned from, which
   * it keeps when the installation changes its Git address during the build.
   */
  async #preparedAtBuildAddress(response: Response) {
    const { repository } = this.ctx.props;

    // Only the address changes; other fields pass as the control plane sent them.
    const prepared = z
      .looseObject({ repository: z.looseObject({ url: z.url() }).nullable() })
      .parse(await response.json());

    if (
      prepared.repository &&
      new URL(prepared.repository.url).pathname === new URL(repository).pathname
    )
      prepared.repository.url = repository;

    const headers = new Headers(response.headers);
    headers.delete("content-length");
    headers.delete("content-encoding");

    return new Response(JSON.stringify(prepared), { status: response.status, headers });
  }

  /**
   * Repository tokens are short-lived, so each request gets one from the
   * control plane. As with `widefleet deploy`, it is the starter's write
   * credential; the Git requests above only read.
   */
  async #repositoryAuthorization() {
    const { appId, platform, repository } = this.ctx.props;

    const response = await fetch(
      `${platform.origin}/api/v1/apps/${appId}/source/write-credential`,
      {
        method: "POST",
        headers: {
          authorization: platform.authorization,
          "x-widefleet-organization": platform.organizationId,
          "content-type": "application/json",
          // The credential is for exactly the address this build clones from.
          [gitUrlHeader]: repository,
        },
        body: "{}",
      },
    );

    if (!response.ok) throw new Error(`The repository credential was refused: ${response.status}`);

    const credential = sourceCredential.parse(await response.json());

    // A rolled back control plane may name another address of the repository;
    // repository credentials work at every origin serving its path.
    if (new URL(credential.url).pathname !== new URL(repository).pathname)
      throw new Error("The repository credential is for another repository");

    return `Basic ${btoa(`${credential.username}:${credential.password}`)}`;
  }
}

/** The HTTP and HTTPS requests of a resolution: the npm registry only. */
export class RegistryOutbound extends WorkerEntrypoint<Env, Record<string, never>> {
  override async fetch(request: Request) {
    const url = new URL(request.url);

    if (url.protocol === "https:" && url.hostname === registry)
      return fetch(request, { redirect: "manual" });

    return denied(request);
  }
}

/** One build or resolution, named by its ID, and the container it runs in. */
export class BuildSandbox extends DurableObject<Env> {
  readonly #container: Container;

  readonly #exports: BuildSandboxState["exports"];

  constructor(ctx: BuildSandboxState, env: Env) {
    super(ctx, env);
    const container = ctx.container;

    if (!container) throw new Error("The build container is not configured");
    this.#container = container;
    this.#exports = ctx.exports;
  }

  #current: Promise<z.infer<typeof ciBuildResult>> | undefined;

  build(request: z.infer<typeof ciBuildRequest>) {
    // A repeated call joins the run in progress or returns the recorded outcome,
    // which stays after the build is released.
    if (this.#current) return this.#current;

    const recorded = this.#recorded();

    if (recorded) return recorded;

    this.#current = this.#build(request).finally(() => {
      this.#current = undefined;
    });

    return this.#current;
  }

  /** The outcome of a build that ran, waiting for one that is running. */
  result() {
    return this.#current ?? this.#recorded();
  }

  #locking: Promise<z.infer<typeof ciLockResult>> | undefined;

  /** Adds packages to a project's dependency files; a repeated call joins the run in progress. */
  lock(request: z.infer<typeof ciLockRequest>) {
    this.#locking ??= this.#lock(request).finally(() => {
      this.#locking = undefined;
    });

    return this.#locking;
  }

  /**
   * Runs a command in the container. Only the end of its output is kept, however
   * much it prints; `output` receives all of it.
   */
  async #exec(
    argv: string[],
    options: {
      cwd: string;
      env: Record<string, string>;
      signal: AbortSignal;
      stdin?: ReadableStream | undefined;
      limit?: number;
      output?: ((chunk: string) => void) | undefined;
    },
  ) {
    const { cwd, env, signal, stdin, limit = logLimit, output } = options;

    const execution: ContainerExecOptions = {
      cwd,
      env,
      stdout: "pipe",
      stderr: "combined",
      signal,
    };

    if (stdin) execution.stdin = stdin;

    const process = await this.#container.exec(argv, execution);

    let text = "";

    if (process.stdout)
      for await (const chunk of process.stdout.pipeThrough(new TextDecoderStream())) {
        text = `${text}${chunk}`.slice(-limit);
        output?.(chunk);
      }

    return { text, exitCode: await process.exitCode };
  }

  // The container gets the project's dependency files and nothing else. pnpm adds
  // the packages to package.json and resolves the lockfile without installing
  // them, so no package code runs.
  async #lock(request: z.infer<typeof ciLockRequest>) {
    if (this.#container.running) await this.#container.destroy();

    const image = this.#container.images["build"];

    if (!image) throw new Error("The build image is not configured");

    const environment = {
      CI: "true",
      NODE_EXTRA_CA_CERTS: certificates,
      SSL_CERT_FILE: certificates,
    };

    let log = "";

    const deadlineAt = request.deadline;

    // The alarm stops the container at the deadline even if this object restarts.
    this.ctx.storage.kv.put("deadline", deadlineAt);
    await this.ctx.storage.setAlarm(deadlineAt);

    const deadline = new AbortController();

    const timer = setTimeout(
      () => {
        deadline.abort();
        void this.#container.destroy();
      },
      Math.max(0, deadlineAt - Date.now()),
    );

    let started: number | undefined;

    const run = (argv: string[]) => {
      log += `$ ${argv.join(" ")}\n`;

      return this.#exec(argv, {
        cwd: project,
        env: environment,
        signal: deadline.signal,
        output: (chunk) => {
          log = `${log}${chunk}`.slice(-logLimit);
        },
      });
    };

    // A file pnpm wrote, whole, within the size the result allows for it; a larger
    // one is refused rather than cut.
    const read = async (name: keyof typeof dependencyFileLimits) => {
      const limit = dependencyFileLimits[name];

      const { text, exitCode } = await this.#exec(["cat", `${project}/${name}`], {
        cwd: project,
        env: environment,
        signal: deadline.signal,
        limit: limit + 1,
      });

      if (exitCode !== 0) throw new Error(`pnpm did not write ${name}`);

      if (text.length > limit) throw new Error(`${name} exceeds ${limit} characters`);

      return text;
    };

    const failed = (message: string) => ({
      status: "failed" as const,
      message:
        deadline.signal.aborted || Date.now() >= deadlineAt
          ? "The resolution did not finish in time"
          : message,
      log,
    });

    const result = await (async () => {
      try {
        if (Date.now() >= deadlineAt) return failed("");

        const outbound = this.#exports.RegistryOutbound({ props: {} });

        await this.#container.interceptOutboundHttps("*", outbound);
        await this.#container.interceptAllOutboundHttp(outbound);

        started = Date.now();
        this.#container.start({ image, instance: "standard-2", enableInternet: false });

        if (
          (
            await this.#exec(["mkdir", "-p", project], {
              cwd: "/build",
              env: environment,
              signal: deadline.signal,
            })
          ).exitCode !== 0
        )
          return failed("The project directory could not be created");

        for (const [name, content] of Object.entries(request.files)) {
          if (content === undefined) continue;

          const written = await this.#exec(["dd", `of=${project}/${name}`, "status=none"], {
            cwd: project,
            env: environment,
            signal: deadline.signal,
            stdin: new Blob([content]).stream(),
          });

          if (written.exitCode !== 0) return failed(`${name} could not be written`);
        }

        const add = await run([
          "pnpm",
          "add",
          "--save-exact",
          "--lockfile-only",
          "--ignore-scripts",
          "--",
          ...request.packages,
        ]);

        // pnpm can write the lockfile before it fails, so only a success returns files.
        if (add.exitCode !== 0) return failed(`pnpm add failed with exit code ${add.exitCode}`);

        const files: z.infer<typeof dependencyFiles> = {
          "package.json": await read("package.json"),
          "pnpm-lock.yaml": await read("pnpm-lock.yaml"),
        };

        // Settings such as lockfileDir can make pnpm write its lockfile elsewhere.
        if (files["pnpm-lock.yaml"] === request.files["pnpm-lock.yaml"])
          return failed("pnpm did not update pnpm-lock.yaml in the project directory");

        // With a catalog mode, pnpm records the added versions in the workspace settings.
        if (request.files["pnpm-workspace.yaml"] !== undefined)
          files["pnpm-workspace.yaml"] = await read("pnpm-workspace.yaml");

        return { status: "succeeded" as const, files, log };
      } catch (error) {
        return failed(
          `The resolution stopped: ${error instanceof Error ? error.message : String(error)}`,
        );
      } finally {
        clearTimeout(timer);

        if (this.#container.running) await this.#container.destroy();
      }
    })();

    await this.ctx.storage.deleteAlarm();
    this.ctx.storage.kv.delete("deadline");

    return ciLockResult.parse({
      ...result,
      seconds: started === undefined ? 0 : (Date.now() - started) / 1000,
    });
  }

  // Intercepts last as long as the container, so each run registers them.
  async #intercept(request: z.infer<typeof ciBuildRequest>) {
    const outbound = this.#exports.Outbound({
      props: {
        appId: request.appId,
        build: request.id,
        repository: request.repository.url,
        platform: {
          origin: new URL(request.platform.url).origin,
          organizationId: request.platform.organizationId,
          authorization: `Bearer ${request.platform.token}`,
        },
      },
    });

    // "*" covers HTTPS on port 443 only; a control plane can use another port.
    const platform = new URL(request.platform.url);

    if (platform.protocol === "https:" && platform.port)
      await this.#container.interceptOutboundHttps(platform.host, outbound);

    await this.#container.interceptOutboundHttps("*", outbound);
    await this.#container.interceptAllOutboundHttp(outbound);
  }

  #recorded() {
    const recorded = ciBuildResult.safeParse(this.ctx.storage.kv.get("result"));

    return recorded.success ? recorded.data : null;
  }

  async #build(request: z.infer<typeof ciBuildRequest>) {
    if (this.#container.running) await this.#container.destroy();

    const image = this.#container.images["build"];

    if (!image) throw new Error("The build image is not configured");

    const { commit, branch, directory } = request.source;
    const project = directory === "." ? source : `${source}/${directory}`;

    const environment = {
      CI: "true",
      GIT_TERMINAL_PROMPT: "0",
      GIT_SSL_CAINFO: certificates,
      NODE_EXTRA_CA_CERTS: certificates,
      SSL_CERT_FILE: certificates,
      PLATFORM_URL: request.platform.url,
      PLATFORM_ORGANIZATION: request.platform.organizationId,
      // The CLI sends it; the Outbound entrypoint replaces it with the build's token.
      PLATFORM_ACCESS_TOKEN: "replaced-by-the-ci",
    };

    let log = "";

    // No run goes past the build's deadline. The alarm stops the container then
    // even if this object restarts in between.
    const deadlineAt = request.deadline;

    this.ctx.storage.kv.put("deadline", deadlineAt);
    await this.ctx.storage.setAlarm(deadlineAt);

    // The build's container time counts over all of its runs.
    let seconds = this.#seconds();

    let started: number | undefined;

    const deadline = new AbortController();

    // Stopping the container also ends processes that outlive their command.
    const timer = setTimeout(
      () => {
        deadline.abort();
        void this.#container.destroy();
      },
      Math.max(0, deadlineAt - Date.now()),
    );

    const run = async (argv: string[], cwd: string, logged = true) => {
      if (logged) log += `$ ${argv.join(" ")}\n`;

      return this.#exec(argv, {
        cwd,
        env: environment,
        signal: deadline.signal,
        output: logged
          ? (chunk) => {
              log = `${log}${chunk}`.slice(-logLimit);
            }
          : undefined,
      });
    };

    // A command ended by the deadline fails like any other.
    const failed = (message: string) => ({
      status: "failed" as const,
      message:
        deadline.signal.aborted || Date.now() >= deadlineAt
          ? "The build did not finish in time"
          : message,
      log,
    });

    const result = await (async (): Promise<Omit<z.infer<typeof ciBuildResult>, "seconds">> => {
      try {
        if (Date.now() >= deadlineAt) return failed("");

        // HTTPS intercepts are registered before start(), so the CA exists when it runs.
        await this.#intercept(request);

        if (Date.now() >= deadlineAt) return failed("");

        // A release while intercepts were registered ends the build before it starts.
        if (this.ctx.storage.kv.get("released")) return failed("The build was released");

        started = Date.now();
        this.ctx.storage.kv.put("started", started);
        this.#container.start({ image, instance: "standard-2", enableInternet: false });
        await this.#container.setInactivityTimeout(inactivityTimeout);

        // The checkout is on the app's branch, as `widefleet deploy` expects.
        const checkout = [
          ["git", "clone", "--no-checkout", "--quiet", request.repository.url, source],
          ["git", "-C", source, "checkout", "--quiet", "-B", branch, commit],
        ];

        for (const argv of checkout)
          if ((await run(argv, "/build")).exitCode !== 0)
            return failed(`${argv.slice(0, 2).join(" ")} failed`);

        // As `widefleet deploy`, a project without package.json has nothing to install.
        if ((await run(["test", "-f", "package.json"], project, false)).exitCode === 0) {
          const install = await run(["pnpm", "install", "--frozen-lockfile"], project);

          if (install.exitCode !== 0)
            return failed(`pnpm install failed with exit code ${install.exitCode}`);
        }

        // `widefleet deploy` would commit changed files, but builds cannot push.
        const changed = await run(["git", "-C", source, "status", "--porcelain"], "/build");

        if (changed.exitCode !== 0 || changed.text.trim())
          return failed(
            "pnpm install changed files of the repository. Commit them or ignore them in Git",
          );

        const deploy = await run(["widefleet", "deploy", "--no-wait", request.appId], project);

        if (deploy.exitCode !== 0)
          return failed(`widefleet deploy failed with exit code ${deploy.exitCode}`);

        return { status: "succeeded", log };
      } catch (error) {
        return failed(
          `The build stopped: ${error instanceof Error ? error.message : String(error)}`,
        );
      } finally {
        clearTimeout(timer);

        if (this.#container.running) await this.#container.destroy();

        if (started !== undefined) {
          seconds += (Date.now() - started) / 1000;
          this.ctx.storage.kv.put("seconds", seconds);
          this.ctx.storage.kv.delete("started");
        }
      }
    })();

    // The log is kept until the control plane releases the build, at most for a day.
    const expiresAt = Date.now() + logLifetime;

    const outcome = ciBuildResult.parse({ ...result, seconds });

    this.ctx.storage.kv.put("result", outcome);
    this.ctx.storage.kv.put("expires", expiresAt);
    await this.ctx.storage.setAlarm(expiresAt);

    return outcome;
  }

  // Stops a container past the build's deadline and drops the log of an outcome
  // nobody released. A failed alarm is retried, so it must not delete itself.
  override async alarm() {
    const now = Date.now();
    const deadlineAt = instant.safeParse(this.ctx.storage.kv.get("deadline")).data ?? 0;

    if (this.#container.running && now >= deadlineAt) {
      await this.#container.destroy();

      // A run this object lost ends here, so a later run charges no more for it.
      // A run in progress counts its own time when it ends.
      if (!this.#current) this.#seconds(now);
    }

    const expiresAt = instant.safeParse(this.ctx.storage.kv.get("expires")).data;

    if (expiresAt !== undefined && now >= expiresAt) this.#dropLog("The log expired.\n");
  }

  // A run that reaches this object after the release finds the outcome and
  // does not build again, so the outcome stays. A run in progress does not start
  // its container, records its own outcome and keeps the deadline alarm.
  async release() {
    this.ctx.storage.kv.put("released", true);

    if (this.#container.running) await this.#container.destroy();

    if (this.#current) return;

    if (!this.#recorded())
      this.ctx.storage.kv.put("result", {
        status: "failed",
        message: "The build was released before it finished",
        log: "",
        seconds: this.#seconds(),
      } satisfies z.infer<typeof ciBuildResult>);

    this.#dropLog("");
    await this.ctx.storage.deleteAlarm();
  }

  /**
   * The container time of all runs until `now`. A run this object lost when it
   * restarted counts until then and ends. Its container may have stopped
   * earlier without being seen, so it counts at most until the deadline, as
   * long as it could have run.
   */
  #seconds(now = Date.now()) {
    const seconds = instant.safeParse(this.ctx.storage.kv.get("seconds")).data ?? 0;
    const lost = instant.safeParse(this.ctx.storage.kv.get("started")).data;

    if (lost === undefined) return seconds;

    const deadlineAt = instant.safeParse(this.ctx.storage.kv.get("deadline")).data ?? now;
    const total = seconds + Math.max(0, Math.min(now, deadlineAt) - lost) / 1000;

    this.ctx.storage.kv.put("seconds", total);
    this.ctx.storage.kv.delete("started");

    return total;
  }

  #dropLog(log: string) {
    const recorded = this.#recorded();

    if (recorded) this.ctx.storage.kv.put("result", { ...recorded, log });

    this.ctx.storage.kv.delete("expires");
  }
}

/** The control plane's interface to the CI, by build ID. */
export class AppCi extends WorkerEntrypoint<Env> {
  // A build's container runs where its Durable Object runs.
  #build(id: string) {
    return inJurisdiction(this.env.BUILDS, this.env.WIDEFLEET_JURISDICTION).getByName(id);
  }

  build(input: z.input<typeof ciBuildRequest>) {
    const request = ciBuildRequest.parse(input);

    return this.#build(request.id).build(request);
  }

  result(id: string) {
    return this.#build(id).result();
  }

  lock(input: z.input<typeof ciLockRequest>) {
    const request = ciLockRequest.parse(input);

    return this.#build(request.id).lock(request);
  }

  release(id: string) {
    return this.#build(id).release();
  }
}

export default {
  fetch: () => new Response("Not found", { status: 404 }),
} satisfies ExportedHandler<Env>;
