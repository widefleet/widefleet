import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { expect, it } from "vitest";

const execute = promisify(execFile);

const tools = fileURLToPath(new URL("../../../../tools/", import.meta.url));

const assets = [
  "widefleet-0.3.0.tgz",
  "azuredeploy.json",
  "widefleet-aws.yaml",
  "widefleet-linux-x64-gnu-0.3.0.tgz",
  "widefleet-darwin-arm64-0.3.0.tgz",
  "widefleet-darwin-x64-0.3.0.tgz",
  "widefleet-win32-x64-msvc-0.3.0.tgz",
  "widefleet-cli-0.3.0-linux-x64.tar.gz",
  "widefleet-cli-0.3.0-darwin-arm64.tar.gz",
  "widefleet-cli-0.3.0-darwin-x64.tar.gz",
  "widefleet-cli-0.3.0-win32-x64.tar.gz",
  "widefleet-images-0.3.0.env",
  "release.json",
];

const attachmentCount = assets.length * 2;

const azureLink = (version: string) =>
  `[Deploy to Azure](https://portal.azure.com/#create/Microsoft.Template/uri/${encodeURIComponent(
    `https://raw.githubusercontent.com/widefleet/widefleet/v${version}/infra/cloud/azure/azuredeploy.json`,
  )})`;

const fixture = async (version = "0.3.0") => {
  const directory = await mkdtemp(join(tmpdir(), "widefleet-release-publication-"));
  const local = join(directory, "local");
  await mkdir(local);
  await mkdir(join(directory, "remote"));

  for (const asset of assets) {
    const name = asset.replace("0.3.0", version);
    const content = name === "release.json" ? JSON.stringify({ version }) : name;
    await writeFile(join(local, name), content);
    const hash = createHash("sha256").update(content).digest("hex");
    await writeFile(join(local, `${name}.sha256`), `${hash}  ${name}\n`);
  }

  await writeFile(join(directory, "metadata.json"), "null");
  await writeFile(
    join(directory, "gh"),
    `#!/bin/bash
set -euo pipefail
printf '%s\\n' "$*" >> "$FIXTURE/gh.log"
if [[ "$1" == api ]]; then
  test "$2" = graphql
  test "\${LOOKUP_FAIL:-false}" != true
  jq '{data: {repository: {release: .}}}' "$FIXTURE/metadata.json"
  exit
fi
test "$1" = release
operation=$2
test "$3" = "$RELEASE_TAG"
shift 3
case "$operation" in
  create)
    [[ " $* " == *" --draft "* ]]
    [[ " $* " == *" --verify-tag "* ]]
    jq -e '. == null' "$FIXTURE/metadata.json" > /dev/null
    prerelease=false
    if [[ " $* " == *" --prerelease=true "* ]]; then prerelease=true; fi
    jq -n --arg tag "$RELEASE_TAG" --argjson rc "$prerelease" '{tagName: $tag, isDraft: true, isPrerelease: $rc, assets: []}' > "$FIXTURE/metadata.json"
    ;;
  view)
    if [[ " $* " == *" --jq .body "* ]]; then echo "Existing notes"; exit; fi
    if [[ " $* " == *" --jq .isDraft "* ]]; then
      jq .isDraft "$FIXTURE/metadata.json"
    else
      cat "$FIXTURE/metadata.json"
    fi
    ;;
  upload)
    jq -e '.isDraft == true' "$FIXTURE/metadata.json" > /dev/null
    name=$(basename "$1")
    test "$name" != "\${FAIL_UPLOAD:-}"
    test ! -f "$FIXTURE/remote/$name"
    cp "$1" "$FIXTURE/remote/$name"
    jq --arg name "$name" '.assets += [{name: $name}]' "$FIXTURE/metadata.json" > "$FIXTURE/updated.json"
    mv "$FIXTURE/updated.json" "$FIXTURE/metadata.json"
    ;;
  download)
    test "$3" = --pattern
    test "$5" = --dir
    cp "$FIXTURE/remote/$4" "$6/$4"
    ;;
  edit)
    if [[ " $* " == *" --notes-file "* ]]; then cp "\${!#}" "$FIXTURE/published.md"; fi
    [[ " $* " == *" --draft=false "* ]]
    [[ " $* " == *" --verify-tag "* ]]
    jq -e '.isDraft == true and (.assets | length) == ${attachmentCount}' "$FIXTURE/metadata.json" > /dev/null
    jq '.isDraft = false' "$FIXTURE/metadata.json" > "$FIXTURE/updated.json"
    mv "$FIXTURE/updated.json" "$FIXTURE/metadata.json"
    # Simulate a server-side success followed by a lost response.
    test "\${FAIL_AFTER_PUBLISH:-false}" != true
    ;;
  *) exit 1 ;;
esac
`,
    { mode: 0o755 },
  );

  const run = (script: string, environment = {}) =>
    execute("bash", [join(tools, script)], {
      cwd: directory,
      env: {
        PATH: `${directory}:${process.env["PATH"] ?? "/usr/bin:/bin"}`,
        FIXTURE: directory,
        GITHUB_REPOSITORY: "widefleet/widefleet",
        RELEASE_TAG: `v${version}`,
        VERSION: version,
        REVISION: "a".repeat(40),
        CLI_RELEASE_DIRECTORY: local,
        RELEASE_IMAGES: local,
        RELEASE_RUNTIME: local,
        GITHUB_STEP_SUMMARY: join(directory, "summary"),
        ...environment,
      },
    });

  return { directory, local, run };
};

it("creates a draft and publishes only after every platform's verified assets are attached", async () => {
  const { directory, run } = await fixture();

  try {
    await run("prepare-release.sh");
    expect(JSON.parse(await readFile(join(directory, "metadata.json"), "utf8"))).toMatchObject({
      isDraft: true,
      assets: [],
    });
    await run("publish-github-release.sh");
    expect(JSON.parse(await readFile(join(directory, "metadata.json"), "utf8"))).toMatchObject({
      isDraft: false,
    });
    expect(await readdir(join(directory, "remote"))).toHaveLength(attachmentCount);
    expect(await readFile(join(directory, "published.md"), "utf8")).toBe(
      `${azureLink("0.3.0")}\n\nExisting notes\n`,
    );
    const commands = await readFile(join(directory, "gh.log"), "utf8");
    expect(commands.lastIndexOf("release download")).toBeLessThan(commands.indexOf("release edit"));
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

it("preserves an existing draft and its release notes", async () => {
  const { directory, run } = await fixture();

  try {
    const metadata = JSON.stringify({
      tagName: "v0.3.0",
      isDraft: true,
      isPrerelease: false,
      body: "Release notes",
    });

    await writeFile(join(directory, "metadata.json"), metadata);
    await run("prepare-release.sh");
    expect(await readFile(join(directory, "metadata.json"), "utf8")).toBe(metadata);
    expect(await readFile(join(directory, "gh.log"), "utf8")).not.toContain("release create");
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

it.each([{ isDraft: false }, { isPrerelease: true }, { tagName: "v0.2.0" }])(
  "rejects an existing release that cannot be prepared: %j",
  async (override) => {
    const { directory, run } = await fixture();

    try {
      await writeFile(
        join(directory, "metadata.json"),
        JSON.stringify({
          tagName: "v0.3.0",
          isDraft: true,
          isPrerelease: false,
          ...override,
        }),
      );
      await expect(run("prepare-release.sh")).rejects.toThrow();
      expect(await readFile(join(directory, "gh.log"), "utf8")).not.toContain("release create");
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  },
);

it("does not create a release when GitHub lookup fails", async () => {
  const { directory, run } = await fixture();

  try {
    await expect(run("prepare-release.sh", { LOOKUP_FAIL: "true" })).rejects.toThrow();
    expect(await readFile(join(directory, "gh.log"), "utf8")).not.toContain("release create");
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

it.each(["azuredeploy.json", "widefleet-images-0.3.0.env", "release.json", "widefleet-aws.yaml"])(
  "resumes a failed upload of %s without publishing an incomplete release",
  async (asset) => {
    const { directory, run } = await fixture();

    try {
      await run("prepare-release.sh");
      await expect(run("publish-github-release.sh", { FAIL_UPLOAD: asset })).rejects.toThrow();
      expect(JSON.parse(await readFile(join(directory, "metadata.json"), "utf8"))).toMatchObject({
        isDraft: true,
      });
      expect(await readdir(join(directory, "remote"))).toHaveLength(assets.indexOf(asset) * 2);
      expect(await readFile(join(directory, "gh.log"), "utf8")).not.toContain("release edit");
      await run("publish-github-release.sh");
      expect(JSON.parse(await readFile(join(directory, "metadata.json"), "utf8"))).toMatchObject({
        isDraft: false,
      });
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  },
);

it("recovers after a lost publication response without modifying a published release", async () => {
  const { directory, run } = await fixture();

  try {
    await run("prepare-release.sh");
    await expect(
      run("publish-github-release.sh", { FAIL_AFTER_PUBLISH: "true" }),
    ).rejects.toThrow();
    await writeFile(join(directory, "gh.log"), "");
    await run("publish-github-release.sh");
    const commands = await readFile(join(directory, "gh.log"), "utf8");
    expect(commands).not.toContain("release upload");
    expect(commands).not.toContain("release edit");
    expect(commands.match(/release download/g)).toHaveLength(attachmentCount);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

it.each([
  "widefleet-images-0.3.0.env",
  "widefleet-darwin-arm64-0.3.0.tgz",
  "widefleet-cli-0.3.0-win32-x64.tar.gz",
  "release.json",
  "widefleet-aws.yaml",
  "azuredeploy.json",
])("keeps the release in draft if %s has an invalid checksum", async (asset) => {
  const { directory, local, run } = await fixture();

  try {
    await run("prepare-release.sh");
    await writeFile(join(local, asset), "corrupt");
    await expect(run("publish-github-release.sh")).rejects.toThrow();
    expect(await readdir(join(directory, "remote"))).toEqual([]);
    expect(await readFile(join(directory, "gh.log"), "utf8")).not.toContain("release edit");
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

it("keeps the release in draft when the runtime download is missing", async () => {
  const { directory, local, run } = await fixture();

  try {
    await run("prepare-release.sh");
    await rm(join(local, "release.json"));
    await expect(run("publish-github-release.sh")).rejects.toThrow();
    expect(await readdir(join(directory, "remote"))).toEqual([]);
    expect(await readFile(join(directory, "gh.log"), "utf8")).not.toContain("release edit");
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

it("rejects a runtime from another version even with a valid checksum", async () => {
  const { directory, local, run } = await fixture();

  try {
    await run("prepare-release.sh");
    const content = JSON.stringify({ version: "0.2.0" });
    await writeFile(join(local, "release.json"), content);
    await writeFile(
      join(local, "release.json.sha256"),
      `${createHash("sha256").update(content).digest("hex")}  release.json\n`,
    );
    await expect(run("publish-github-release.sh")).rejects.toThrow();
    expect(await readdir(join(directory, "remote"))).toEqual([]);
    expect(await readFile(join(directory, "gh.log"), "utf8")).not.toContain("release edit");
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

it.each(["0.3.0", "0.3.0-rc.1"])("publishes %s to AWS and GitHub", async (version) => {
  const { directory, run } = await fixture(version);

  const environment = {
    AWS_TEMPLATE_REGION: "eu-west-1",
    AWS_TEMPLATE_ROLE_ARN: "arn:aws:iam::123456789012:role/release",
    AWS_TEMPLATE_BUCKET: "example-templates",
    ACTIONS_ID_TOKEN_REQUEST_TOKEN: "fixture",
    ACTIONS_ID_TOKEN_REQUEST_URL: "https://example.test/oidc?job=release",
  };

  const upload = join(directory, "object");

  const url = `https://s3.eu-west-1.amazonaws.com/example-templates/cloudformation/v${version}/widefleet-aws.yaml`;

  try {
    await writeFile(
      join(directory, "curl"),
      `#!/bin/bash
test "\${!#}" = 'https://example.test/oidc?job=release&audience=sts.amazonaws.com' || exit 1
echo '{"value":"identity"}'
`,
      { mode: 0o755 },
    );
    await writeFile(
      join(directory, "aws"),
      `#!/bin/bash
set -eu
test "$(cat "$AWS_WEB_IDENTITY_TOKEN_FILE")" = identity
test "$AWS_ROLE_ARN" = "$AWS_TEMPLATE_ROLE_ARN"
if [[ "$2" == get-object ]]; then
  test "$*" = "s3api get-object --bucket example-templates --key cloudformation/v${version}/widefleet-aws.yaml $7"
  cp "$FIXTURE/object" "$7"
  exit
fi
test "$*" = "s3api put-object --bucket example-templates --key cloudformation/v${version}/widefleet-aws.yaml --body $CLI_RELEASE_DIRECTORY/widefleet-aws.yaml --if-none-match *"
test ! -f "$FIXTURE/object"
cp "$CLI_RELEASE_DIRECTORY/widefleet-aws.yaml" "$FIXTURE/object"
`,
      { mode: 0o755 },
    );
    await run("prepare-release.sh");
    await writeFile(upload, "other template");
    await expect(run("publish-github-release.sh", environment)).rejects.toThrow();
    expect(await readFile(upload, "utf8")).toBe("other template");
    expect(await readFile(join(directory, "gh.log"), "utf8")).not.toContain("release edit");
    await rm(upload);
    await run("publish-aws-template.sh", environment);
    expect(await readFile(upload, "utf8")).toBe("widefleet-aws.yaml");
    await run("publish-github-release.sh", environment);
    const candidate = version.endsWith("-rc.1");
    expect(JSON.parse(await readFile(join(directory, "metadata.json"), "utf8"))).toMatchObject({
      tagName: `v${version}`,
      isPrerelease: candidate,
      isDraft: false,
    });
    const commands = await readFile(join(directory, "gh.log"), "utf8");
    expect(commands.includes("--prerelease --latest=false")).toBe(candidate);
    expect(await readFile(join(directory, "published.md"), "utf8")).toBe(
      `[Launch on AWS](https://eu-west-1.console.aws.amazon.com/cloudformation/home?region=eu-west-1#/stacks/create/review?stackName=Widefleet&templateURL=${encodeURIComponent(url)})\n\n${azureLink(version)}\n\nExisting notes\n`,
    );
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

const googleInstaller = async (version: string) => {
  const { directory, run } = await fixture(version);
  const manifest = '{"schemaVersion":2}';
  const digest = "sha256:" + createHash("sha256").update(manifest).digest("hex");
  const repository = "europe-west3-docker.pkg.dev/example-project/cloud-shell";
  const provider = "projects/123/locations/global/workloadIdentityPools/releases/providers/github";
  const tag = `${repository}/installer:v${version}`;
  const link = `[Install on Google Cloud](https://shell.cloud.google.com/cloudshell/editor?cloudshell_image=${encodeURIComponent(tag)})`;

  const environment = {
    GCP_INSTALLER_REPOSITORY: repository,
    GCP_INSTALLER_PROVIDER: provider,
    GITHUB_REF: `refs/tags/v${version}`,
    ACTIONS_ID_TOKEN_REQUEST_TOKEN: "fixture",
    ACTIONS_ID_TOKEN_REQUEST_URL: "https://example.test/oidc?job=release",
    EXPECTED_TAG: tag,
    EXPECTED_DIGEST: digest,
    MANIFEST: manifest,
    HOME: directory,
  };

  await writeFile(
    join(directory, "curl"),
    `#!/bin/bash
set -euo pipefail
case "\${!#}" in
  https://example.test/oidc*)
    [[ "$*" == *"audience=https://iam.googleapis.com/$GCP_INSTALLER_PROVIDER"* ]]
    echo '{"value":"fixture-subject"}' ;;
  https://sts.googleapis.com/v1/token)
    jq -e '.subjectToken == "fixture-subject" and .audience == ("//iam.googleapis.com/" + env.GCP_INSTALLER_PROVIDER)' >/dev/null
    echo '{"access_token":"fixture-token"}' ;;
  https://artifactregistry.googleapis.com/v1/projects/example-project/locations/europe-west3/repositories/cloud-shell)
    echo '{"format":"DOCKER","dockerConfig":{"immutableTags":'"\${IMMUTABLE:-true}"'}}' ;;
  */packages/installer/tags/"$RELEASE_TAG")
    while [[ "$1" != -o ]]; do shift; done
    echo '{"version":"versions/'"$EXPECTED_DIGEST"'"}' > "$2"
    echo "\${TAG_STATUS:-404}" ;;
  *) exit 1 ;;
esac
`,
    { mode: 0o755 },
  );
  await writeFile(
    join(directory, "docker"),
    `#!/bin/bash
set -euo pipefail
echo "$*" >> "$FIXTURE/docker.log"
case "$1 $2" in
  "login europe-west3-docker.pkg.dev") test "$(cat)" = fixture-token ;;
  "buildx build")
    [[ "$*" == *"--tag $EXPECTED_TAG --push -f infra/cloud/gcp-installer/Dockerfile ." ]]
    [[ "$*" == *"org.opencontainers.image.revision=$REVISION"* ]]
    while [[ "$1" != --metadata-file ]]; do shift; done
    echo '{"containerimage.digest":"'"$EXPECTED_DIGEST"'"}' > "$2" ;;
  "buildx imagetools")
    if [[ "$4" == --raw ]]; then
      test "$5" = "$EXPECTED_TAG"
      printf '%s' "$MANIFEST"
    else
      test "\${!#}" = "\${GCP_INSTALLER_REPOSITORY}/installer@$EXPECTED_DIGEST"
      jq -n '{os:"linux", architecture:"amd64", config:{Labels:{
        "org.opencontainers.image.revision":(env.IMAGE_REVISION // env.REVISION),
        "org.opencontainers.image.version":env.VERSION,
        "org.opencontainers.image.source":"https://github.com/widefleet/widefleet"
      }}}'
    fi ;;
  *) exit 1 ;;
esac
`,
    { mode: 0o755 },
  );

  return { directory, run, environment, link };
};

it.each([
  { version: "0.3.0-rc.1", publish: false, existing: false },
  { version: "0.3.0", publish: true, existing: true },
  { version: "0.3.0", publish: false, existing: false },
])(
  "verifies the Cloud Shell image before publishing $version",
  async ({ version, publish, existing }) => {
    const { directory, run, environment, link } = await googleInstaller(version);

    try {
      await run("prepare-release.sh");
      await run("publish-github-release.sh", {
        ...environment,
        GCP_INSTALLER_PUBLISH_LINK: publish ? "true" : "",
        TAG_STATUS: existing ? "200" : "404",
      });

      if (!publish && !version.includes("-rc.")) {
        expect(await readdir(directory)).not.toContain("docker.log");
        expect(await readFile(join(directory, "published.md"), "utf8")).not.toContain("cloudshell");

        return;
      }

      const commands = await readFile(join(directory, "docker.log"), "utf8");
      expect(commands.includes("buildx build")).toBe(!existing);
      expect(commands).toContain("imagetools inspect");
      expect(await readFile(join(directory, "published.md"), "utf8")).toBe(
        `${azureLink(version)}\n\n${publish ? link + "\n\n" : ""}Existing notes\n`,
      );
      await run("publish-github-release.sh", environment);
      expect(await readFile(join(directory, "docker.log"), "utf8")).toBe(commands);
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  },
);

it("rejects unsafe Cloud Shell destinations and mismatched releases", async () => {
  const { directory, run, environment } = await googleInstaller("0.3.0");

  try {
    for (const override of [
      { GCP_INSTALLER_PROVIDER: "" },
      { GCP_INSTALLER_REPOSITORY: "registry.example.test/other/installer" },
      { GITHUB_REF: "refs/heads/main" },
      { IMMUTABLE: "false" },
      { TAG_STATUS: "403" },
      { TAG_STATUS: "200", IMAGE_REVISION: "b".repeat(40) },
      { TAG_STATUS: "200", MANIFEST: "unexpected" },
    ]) {
      await expect(
        run("publish-gcp-installer.sh", { ...environment, ...override }),
      ).rejects.toThrow();
    }

    expect(await readFile(join(directory, "docker.log"), "utf8")).not.toContain("buildx build");
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});
