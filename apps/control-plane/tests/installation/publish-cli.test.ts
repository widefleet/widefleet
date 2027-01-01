import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { expect, it } from "vitest";
import { cliDistTag } from "../../../../tools/cli-tools.ts";
import { cliPlatforms } from "../../../../tools/cli-platforms.ts";

const execute = promisify(execFile);

const script = fileURLToPath(new URL("../../../../tools/publish-cli.sh", import.meta.url));

const packages = [...cliPlatforms.map((platform) => `widefleet-${platform.name}`), "widefleet"];

const fixture = async (registry = "https://registry.npmjs.org", version = "0.3.0") => {
  const directory = await mkdtemp(join(tmpdir(), "widefleet-npm-publication-"));
  await mkdir(join(directory, "package"));

  for (const name of packages) {
    const platform = cliPlatforms.find((entry) => name === `widefleet-${entry.name}`);

    const manifest = {
      name,
      version,
      repository: { url: "git+https://github.com/widefleet/widefleet.git" },
      publishConfig: {
        registry,
        access: "public",
        tag: cliDistTag(version),
      },
      ...(platform && {
        os: [platform.os],
        cpu: [platform.cpu],
        exports: { "./widefleet": `./widefleet${platform.extension}` },
        ...(platform.os === "linux" && { libc: ["glibc"] }),
      }),
      ...(name === "widefleet" && {
        bin: { widefleet: "./bin/widefleet.mjs" },
        optionalDependencies: Object.fromEntries(
          cliPlatforms.map((platform) => [`widefleet-${platform.name}`, version]),
        ),
      }),
    };

    await writeFile(join(directory, "package/package.json"), JSON.stringify(manifest));
    const archive = `${name}-${version}.tgz`;
    await execute("tar", ["-czf", archive, "package"], { cwd: directory });
    const bytes = await readFile(join(directory, archive));
    await writeFile(
      join(directory, `${archive}.sha256`),
      `${createHash("sha256").update(bytes).digest("hex")}  ${archive}\n`,
    );
    await writeFile(
      join(directory, `${name}.remote.json`),
      JSON.stringify({
        ...manifest,
        dist: {
          integrity: `sha512-${createHash("sha512").update(bytes).digest("base64")}`,
          tarball: `https://registry.npmjs.org/${name}/-/${name}-${version}.tgz`,
        },
      }),
    );
  }

  await Promise.all(
    Object.entries({
      curl: `#!/bin/bash
set -euo pipefail
url=\${!#}
output=
accept=
while [[ $# -gt 0 ]]; do
  if [[ "$1" == --output ]]; then output=$2; fi
  if [[ "$1" == --header ]]; then accept=$2; fi
  shift
done
if [[ "$url" == */canary ]]; then
  if [[ -n "\${CURRENT_CANARY:-}" ]]; then
    printf '{"version":"%s"}' "$CURRENT_CANARY" > "$output"
    printf 200
  else
    printf '%s' "\${CANARY_STATUS:-404}"
  fi
  exit
elif [[ "$url" == */${version} ]]; then
  name=\${url%/*}
  name=\${name##*/}
  kind=version
elif [[ "$url" == */-/*.tgz ]]; then
  name=\${url##*/}
  name=\${name%-${version}.tgz}
  kind=tarball
else
  name=\${url##*/}
  kind=full
  if [[ "$accept" == *application/vnd.npm.install-v1+json ]]; then kind=install; fi
fi
cp "$FIXTURE/$name.remote.json" "$output"
if [[ "\${MISMATCH_PACKAGE:-}" == "$name" ]]; then
  jq '.dist.integrity = "sha512-other"' "$output" > "$output.tmp"
  mv "$output.tmp" "$output"
fi
if [[ "$kind" == version ]]; then
  if [[ " \${EXISTING_PACKAGES:-} " == *" $name "* ]]; then
    printf 200
  else
    printf '%s' "$HTTP_STATUS"
  fi
  exit
fi
count=0
if [[ -f "$FIXTURE/$name.$kind.count" ]]; then count=$(cat "$FIXTURE/$name.$kind.count"); fi
count=$((count + 1))
printf '%s' "$count" > "$FIXTURE/$name.$kind.count"
printf 'check %s %s\\n' "$name" "$kind" >> "$FIXTURE/events.log"
if [[ "\${CONCURRENT_NATIVE:-false}" == true && "$name" != widefleet && "$kind" == full ]]; then
  touch "$FIXTURE/$name.waiting"
  for native in ${packages.slice(0, -1).join(" ")}; do
    for attempt in {1..100}; do
      if [[ -f "$FIXTURE/$native.waiting" ]]; then break; fi
      /bin/sleep 0.01
    done
    test -f "$FIXTURE/$native.waiting"
  done
fi
if [[ "$name" == widefleet-linux-x64-gnu ]]; then
  if [[ "$kind" == full ]]; then
    if [[ -n "\${AVAILABILITY_HTTP_STATUS:-}" ]]; then printf '%s' "$AVAILABILITY_HTTP_STATUS"; exit; fi
    if [[ -n "\${TRANSIENT_STATUS:-}" && "$count" == 1 ]]; then
      if [[ "$TRANSIENT_STATUS" == 000 ]]; then exit 7; fi
      printf '%s' "$TRANSIENT_STATUS"; exit
    fi
    if ((count <= \${REGISTRY_404_POLLS:-0})); then printf 404; exit; fi
  fi
  if [[ "$kind" == install ]] && ((count <= \${INSTALL_METADATA_POLLS:-0})); then
    echo '{"versions":{}}' > "$output"; printf 200; exit
  fi
  if [[ "$kind" == tarball ]] && ((count <= \${TARBALL_404_POLLS:-0})); then printf 404; exit; fi
  if [[ "\${WRONG_INTEGRITY:-}" == "$kind" ]]; then
    jq '.dist.integrity = "sha512-other"' "$output" > "$output.tmp"
    mv "$output.tmp" "$output"
  fi
  if [[ "\${WRONG_REPOSITORY:-false}" == true ]]; then
    jq '.repository.url = "git+https://example.test/other.git"' "$output" > "$output.tmp"
    mv "$output.tmp" "$output"
  fi
fi
if [[ "$kind" == tarball ]]; then
  printf 'available %s\\n' "$name" >> "$FIXTURE/events.log"
else
  jq '{versions: {"${version}": .}}' "$output" > "$output.tmp"
  mv "$output.tmp" "$output"
fi
printf 200
`,
      npm: `#!/bin/bash
set -euo pipefail
printf '%s\\n' "$*" >> "$FIXTURE/npm.log"
case "$1" in
  publish)
    name=\${2##*/}
    name=\${name%-${version}.tgz}
    printf 'publish %s\\n' "$name" >> "$FIXTURE/events.log"
    test "\${PUBLISH_FAIL:-false}" != true
    test "\${PUBLISH_FAIL_PACKAGE:-}" != "$name"
    ;;
  *) exit 1 ;;
esac
`,
      pnpm: '#!/bin/sh\nprintf "install\\n" >> "$FIXTURE/events.log"\n',
      sleep: '#!/bin/sh\nprintf "%s\\n" "$*" >> "$FIXTURE/sleep.log"\n/bin/sleep 0.01\n',
      widefleet: `#!/bin/bash
set -euo pipefail
if [[ "$1" == --version ]]; then
  echo 'widefleet ${version}'
else
  mkdir -p "$2"
  touch "$2/.gitignore" "$2/pnpm-lock.yaml"
fi
`,
    }).map(([name, source]) => writeFile(join(directory, name), source, { mode: 0o755 })),
  );

  const run = (environment = {}) =>
    execute("bash", [script], {
      cwd: directory,
      timeout: 10_000,
      env: {
        PATH: `${directory}:${process.env["PATH"] ?? "/usr/bin:/bin"}`,
        FIXTURE: directory,
        CLI_RELEASE_DIRECTORY: directory,
        GITHUB_STEP_SUMMARY: join(directory, "summary"),
        VERSION: version,
        HTTP_STATUS: "404",
        NPM_PROPAGATION_TIMEOUT_SECONDS: "2",
        ...environment,
      },
    });

  return { directory, run };
};

it("publishes and checks native packages concurrently before the launcher with provenance", async () => {
  const { directory, run } = await fixture();

  try {
    await run({ CONCURRENT_NATIVE: "true" });

    const publications = (await readFile(join(directory, "npm.log"), "utf8"))
      .split("\n")
      .filter((line) => line.startsWith("publish "));

    expect(publications.toSorted()).toEqual(
      packages
        .map(
          (name) =>
            `publish ${directory}/${name}-0.3.0.tgz --registry=https://registry.npmjs.org --access=public --provenance --ignore-scripts --tag=latest`,
        )
        .toSorted(),
    );
    expect(publications.at(-1)).toContain(`/widefleet-0.3.0.tgz `);
    expect(await readFile(join(directory, "summary"), "utf8")).toContain(
      "Verified widefleet@0.3.0",
    );
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

it("accepts an identical existing version without publishing again", async () => {
  const { directory, run } = await fixture();

  try {
    await run({ HTTP_STATUS: "200" });
    await expect(readFile(join(directory, "npm.log"))).rejects.toThrow();
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

it("finishes a partial publication without replacing existing native packages", async () => {
  const { directory, run } = await fixture();

  try {
    await run({ EXISTING_PACKAGES: "widefleet-linux-x64-gnu widefleet-darwin-arm64" });

    const publications = (await readFile(join(directory, "npm.log"), "utf8"))
      .split("\n")
      .filter((line) => line.startsWith("publish "));

    expect(publications).toHaveLength(4);
    const native = publications.slice(0, -1).toSorted();
    expect(native[0]).toContain("widefleet-darwin-x64-0.3.0.tgz");
    expect(native[1]).toContain("widefleet-linux-arm64-gnu-0.3.0.tgz");
    expect(native[2]).toContain("widefleet-win32-x64-msvc-0.3.0.tgz");
    expect(publications.at(-1)).toContain("/widefleet-0.3.0.tgz");
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

it("rejects a corrupt native archive before publishing any package", async () => {
  const { directory, run } = await fixture();

  try {
    await writeFile(join(directory, "widefleet-win32-x64-msvc-0.3.0.tgz"), "corrupt");
    await expect(run()).rejects.toThrow();
    await expect(readFile(join(directory, "npm.log"))).rejects.toThrow();
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

it("rejects different existing bytes without attempting a replacement", async () => {
  const { directory, run } = await fixture();

  try {
    await expect(
      run({ EXISTING_PACKAGES: "widefleet", MISMATCH_PACKAGE: "widefleet" }),
    ).rejects.toThrow();
    await expect(readFile(join(directory, "npm.log"))).rejects.toThrow();
    await expect(readFile(join(directory, "summary"))).rejects.toThrow();
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

it("does not treat registry failures as missing versions", async () => {
  const { directory, run } = await fixture();

  try {
    await expect(run({ HTTP_STATUS: "503" })).rejects.toThrow("npm version lookup failed");
    await expect(readFile(join(directory, "npm.log"))).rejects.toThrow();
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

it("rejects an archive targeting another registry before publication", async () => {
  const { directory, run } = await fixture("https://registry.example.test");

  try {
    await expect(run()).rejects.toThrow();
    await expect(readFile(join(directory, "npm.log"))).rejects.toThrow();
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

it("waits for metadata and tarballs before publishing the launcher without repeating uploads", async () => {
  const { directory, run } = await fixture();

  try {
    await run({ REGISTRY_404_POLLS: "2", INSTALL_METADATA_POLLS: "2", TARBALL_404_POLLS: "2" });
    const events = (await readFile(join(directory, "events.log"), "utf8")).trim().split("\n");

    expect(events.filter((event) => event.startsWith("publish ")).toSorted()).toEqual(
      packages.map((name) => `publish ${name}`).toSorted(),
    );

    for (const name of packages.slice(0, -1)) {
      expect(events).toContain(`available ${name}`);
      expect(events.indexOf(`available ${name}`)).toBeLessThan(events.indexOf("publish widefleet"));
    }

    expect(events.at(-1)).toBe("install");
    expect(await readFile(join(directory, "widefleet-linux-x64-gnu.full.count"), "utf8")).toBe("7");
    expect(await readFile(join(directory, "widefleet-linux-x64-gnu.install.count"), "utf8")).toBe(
      "5",
    );
    expect(await readFile(join(directory, "widefleet-linux-x64-gnu.tarball.count"), "utf8")).toBe(
      "3",
    );
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

it.each(["000", "408", "429", "503"])(
  "recovers from transient availability failure %s",
  async (status) => {
    const { directory, run } = await fixture();

    try {
      await run({ TRANSIENT_STATUS: status });
      const events = (await readFile(join(directory, "events.log"), "utf8")).trim().split("\n");

      expect(events.filter((event) => event === "publish widefleet-linux-x64-gnu")).toHaveLength(1);
      expect(events.at(-1)).toBe("install");
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  },
);

it("times out without republishing or publishing a launcher with unavailable dependencies", async () => {
  const { directory, run } = await fixture();

  try {
    await expect(
      run({ AVAILABILITY_HTTP_STATUS: "404", NPM_PROPAGATION_TIMEOUT_SECONDS: "1" }),
    ).rejects.toThrow(
      "Timed out after 1s waiting for npm availability: widefleet-linux-x64-gnu@0.3.0",
    );
    const events = (await readFile(join(directory, "events.log"), "utf8")).trim().split("\n");

    expect(events.filter((event) => event.startsWith("publish ")).toSorted()).toEqual(
      packages
        .slice(0, -1)
        .map((name) => `publish ${name}`)
        .toSorted(),
    );
    expect(events).not.toContain("install");
    await expect(readFile(join(directory, "summary"))).rejects.toThrow();
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

it.each([
  { environment: { AVAILABILITY_HTTP_STATUS: "401" }, error: "HTTP 401" },
  { environment: { AVAILABILITY_HTTP_STATUS: "403" }, error: "HTTP 403" },
  { environment: { WRONG_INTEGRITY: "full" }, error: "npm integrity mismatch" },
  { environment: { WRONG_INTEGRITY: "install" }, error: "npm integrity mismatch" },
  { environment: { WRONG_REPOSITORY: "true" }, error: "npm repository mismatch" },
])("fails immediately on $error during availability checks", async ({ environment, error }) => {
  const { directory, run } = await fixture();

  try {
    await expect(run(environment)).rejects.toThrow(error);
    await expect(readFile(join(directory, "sleep.log"))).rejects.toThrow();
    const events = (await readFile(join(directory, "events.log"), "utf8")).trim().split("\n");

    expect(events.filter((event) => event.startsWith("publish ")).toSorted()).toEqual(
      packages
        .slice(0, -1)
        .map((name) => `publish ${name}`)
        .toSorted(),
    );
    expect(events).not.toContain("install");
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

it("stops on a publication failure instead of waiting or retrying the upload", async () => {
  const { directory, run } = await fixture();

  try {
    await expect(run({ PUBLISH_FAIL: "true" })).rejects.toThrow();
    expect(
      (await readFile(join(directory, "events.log"), "utf8")).trim().split("\n").toSorted(),
    ).toEqual(
      packages
        .slice(0, -1)
        .map((name) => `publish ${name}`)
        .toSorted(),
    );
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

it.each(packages.slice(0, -1))(
  "blocks the launcher if %s fails while other workers finish",
  async (name) => {
    const { directory, run } = await fixture();

    try {
      await expect(run({ PUBLISH_FAIL_PACKAGE: name })).rejects.toThrow(
        `Native package publication failed: ${name}@0.3.0`,
      );
      const events = (await readFile(join(directory, "events.log"), "utf8")).trim().split("\n");

      expect(events.filter((event) => event === `publish ${name}`)).toHaveLength(1);
      expect(events).not.toContain(`check ${name} full`);
      expect(events).not.toContain("publish widefleet");
      expect(events).not.toContain("install");

      for (const native of packages.slice(0, -1)) {
        if (native !== name) expect(events).toContain(`available ${native}`);
      }
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  },
);

it.each([
  { version: "0.3.0-rc.1", tag: "rc", current: undefined },
  { version: "0.3.0-canary.42.gabcdef012345", tag: "canary", current: undefined },
  {
    version: "0.3.0-canary.42.gabcdef012345",
    tag: "canary",
    current: "0.3.0-canary.41.g0123456789ab",
  },
])(
  "publishes $version exclusively to $tag (previous: $current)",
  async ({ version, tag, current }) => {
    const { directory, run } = await fixture(undefined, version);

    try {
      await run({ NPM_DIST_TAG: tag, ...(current && { CURRENT_CANARY: current }) });
      const publications = (await readFile(join(directory, "npm.log"), "utf8")).trim().split("\n");
      expect(publications).toHaveLength(packages.length);
      expect(publications.every((line) => line.endsWith(`--tag=${tag}`))).toBe(true);
      expect(publications.at(-1)).toContain(`/widefleet-${version}.tgz `);
      expect(await readFile(join(directory, "summary"), "utf8")).toContain(`widefleet@${version}`);
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  },
);

it.each([
  { version: "0.3.0-canary.42.gabcdef012345", tag: "latest" },
  { version: "0.3.0", tag: "canary" },
  { version: "0.3.0-rc.1", tag: "latest" },
  { version: "0.3.0", tag: "rc" },
  { version: "0.3.0-canary.42.gabcdef012345", tag: "next" },
])("rejects $version on $tag before any upload", async ({ version, tag }) => {
  const { directory, run } = await fixture(undefined, version);

  try {
    await expect(run({ NPM_DIST_TAG: tag })).rejects.toThrow();
    await expect(readFile(join(directory, "npm.log"))).rejects.toThrow();
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

it("rejects a stale canary retry and a failed channel lookup before any upload", async () => {
  const { directory, run } = await fixture(undefined, "0.3.0-canary.42.gabcdef012345");

  try {
    await expect(
      run({ NPM_DIST_TAG: "canary", CURRENT_CANARY: "0.4.0-canary.43.g0123456789ab" }),
    ).rejects.toThrow("Refusing to move");
    await expect(run({ NPM_DIST_TAG: "canary", CANARY_STATUS: "503" })).rejects.toThrow(
      "npm canary lookup failed",
    );
    await expect(readFile(join(directory, "npm.log"))).rejects.toThrow();
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

it("resumes a partially published canary without uploading existing packages", async () => {
  const version = "0.3.0-canary.42.gabcdef012345";
  const { directory, run } = await fixture(undefined, version);

  try {
    await run({
      NPM_DIST_TAG: "canary",
      CURRENT_CANARY: version,
      EXISTING_PACKAGES: packages.slice(0, -1).join(" "),
    });
    const publications = (await readFile(join(directory, "npm.log"), "utf8")).trim().split("\n");
    expect(publications).toHaveLength(1);
    expect(publications[0]).toContain(`/widefleet-${version}.tgz `);
    expect(publications[0]).toContain("--tag=canary");
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});
