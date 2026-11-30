// The install plan of a project's pnpm-lock.yaml: every package, its exact
// version and integrity, so the builder installs the dependency graph that
// `pnpm install --frozen-lockfile` installs before `widefleet deploy`. The
// lockfile format stays here; the installer takes a plain plan. The builder
// lays packages out flat, one version per name, so a lockfile that needs two
// versions of a package fails the build.
import { parse } from "yaml";
import { z } from "zod";
import { BuildError, parseJson } from "./configuration.ts";

const dependencies = z.record(z.string(), z.string()).default({});

const importerDependencies = z
  .record(z.string(), z.object({ specifier: z.string(), version: z.string() }))
  .default({});

const lockfile = z.looseObject({
  lockfileVersion: z.union([z.string(), z.number()]),
  importers: z.record(
    z.string(),
    z.looseObject({ dependencies: importerDependencies, devDependencies: importerDependencies }),
  ),
  packages: z
    .record(
      z.string(),
      z.looseObject({
        resolution: z.looseObject({ integrity: z.string().optional() }),
        os: z.array(z.string()).optional(),
        cpu: z.array(z.string()).optional(),
        libc: z.array(z.string()).optional(),
      }),
    )
    .default({}),
  snapshots: z
    .record(
      z.string(),
      z
        .looseObject({ dependencies, optionalDependencies: dependencies })
        .nullable()
        .transform((snapshot) => snapshot ?? { dependencies: {}, optionalDependencies: {} }),
    )
    .default({}),
});

// A resolved version, such as `1.7.27(patch_hash=…)(zod@4.6.5)`, without the
// patch and peer suffixes that tell pnpm's variants of one version apart.
const baseVersion = (version: string) => version.replace(/\(.*$/, "");

/** The dependencies a bundle installs: package.json `dependencies`. */
export const readDependencies = (files: Readonly<Record<string, string>>) => {
  const text = files["package.json"];

  if (text === undefined) return {};

  return (
    z.looseObject({ dependencies }).safeParse(parseJson(text, "package.json")).data?.dependencies ??
    {}
  );
};

// An aliased dependency, such as `string-width@4.2.3` under another name.
const alias = /^@?[^@(]+@/;

/**
 * Every package the lockfile installs for the dependencies in `roots`,
 * following the dependencies, peer dependencies and optional dependencies it
 * resolved, with the integrity of its archive. Optional packages for a
 * particular platform, such as native binaries, are left out: a Worker bundle
 * cannot load them.
 */
export const installPlan = (
  files: Readonly<Record<string, string>>,
  roots: Readonly<Record<string, string>>,
) => {
  if (Object.keys(roots).length === 0) return [];

  const text = files["pnpm-lock.yaml"];

  if (text === undefined)
    throw new BuildError(
      "The project has no pnpm-lock.yaml. Run pnpm install and commit the lockfile",
    );

  let parsed: z.infer<typeof lockfile>;

  try {
    parsed = lockfile.parse(parse(text));
  } catch {
    throw new BuildError("pnpm-lock.yaml is invalid");
  }

  if (!String(parsed.lockfileVersion).startsWith("9."))
    throw new BuildError(`pnpm-lock.yaml version ${parsed.lockfileVersion} is not supported`);

  const importer = parsed.importers["."];

  const stale = () =>
    new BuildError("pnpm-lock.yaml does not match package.json. Run pnpm install and commit it");

  if (!importer) throw stale();

  const versions = new Map<string, string>();
  const integrities = new Map<string, string>();
  const visited = new Set<string>();
  const pending: [name: string, version: string, optional: boolean][] = [];

  for (const [name, range] of Object.entries(roots)) {
    const locked = importer.dependencies[name] ?? importer.devDependencies[name];

    if (!locked || locked.specifier !== range) throw stale();
    pending.push([name, locked.version, false]);
  }

  for (let next = pending.pop(); next; next = pending.pop()) {
    const [name, version, optional] = next;
    const key = `${name}@${version}`;

    if (visited.has(key)) continue;

    if (version.startsWith("link:") || version.startsWith("file:"))
      throw new BuildError(`${name} is a local package, which the builder cannot install`);

    if (alias.test(version))
      throw new BuildError(`${name} is an aliased package, which the builder cannot install`);

    const base = baseVersion(version);
    const entry = parsed.packages[`${name}@${base}`];

    if (!entry) throw new BuildError(`pnpm-lock.yaml has no entry for ${name}@${base}`);

    // Only the optional edge is skipped, not the package: another path may
    // require it, so the plan does not depend on the order of the walk.
    if (optional && (entry.os || entry.cpu || entry.libc)) continue;

    visited.add(key);

    const installed = versions.get(name);

    if (installed !== undefined && installed !== base)
      throw new BuildError(
        `pnpm-lock.yaml installs ${name} ${[installed, base].sort().join(" and ")}; the builder installs one version of each package`,
      );
    versions.set(name, base);

    if (!entry.resolution.integrity)
      throw new BuildError(`${name}@${base} is not from a registry, which the builder requires`);

    integrities.set(name, entry.resolution.integrity);
    const snapshot = parsed.snapshots[key];

    if (!snapshot) throw new BuildError(`pnpm-lock.yaml has no entry for ${name}@${base}`);

    // Snapshot dependencies include the peer dependencies pnpm resolved.
    for (const [dependency, resolved] of Object.entries(snapshot.dependencies))
      pending.push([dependency, resolved, false]);

    for (const [dependency, resolved] of Object.entries(snapshot.optionalDependencies))
      pending.push([dependency, resolved, true]);
  }

  return [...versions].map(([name, version]) => ({
    name,
    version,
    integrity: integrities.get(name) ?? "",
  }));
};
