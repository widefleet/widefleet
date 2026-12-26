// Writes a project as a commit on a branch over Git's smart HTTP protocol, as
// `git push` does, with Web APIs only, so the control plane can save a
// template install's source in an app's repository without a Git client. It
// sends the commit's objects whole in one pack and never reads the
// repository's objects.
import type { z } from "zod";
import type { sourceCredential } from "@platform/contracts";

export interface GitFile {
  /** Path relative to the repository root, with `/` separators. */
  path: string;
  /** The file's content, or the path a symbolic link points to. */
  bytes: Uint8Array;
  mode: GitFileMode;
}

/** A regular file, an executable file or a symbolic link. */
export type GitFileMode = "100644" | "100755" | "120000";

export interface GitSignature {
  name: string;
  email: string;
  /** Seconds since the epoch, in UTC. */
  time: number;
}

type ObjectType = "commit" | "tree" | "blob";

interface GitObject {
  type: ObjectType;
  id: string;
  body: Uint8Array;
}

const encoder = new TextEncoder();

const decoder = new TextDecoder();

const concat = (parts: readonly Uint8Array[]) => {
  const bytes = new Uint8Array(parts.reduce((total, part) => total + part.byteLength, 0));
  let offset = 0;

  for (const part of parts) {
    bytes.set(part, offset);
    offset += part.byteLength;
  }

  return bytes;
};

const hex = (bytes: Uint8Array) =>
  Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("");

const sha1 = async (bytes: Uint8Array<ArrayBuffer>) =>
  new Uint8Array(await crypto.subtle.digest("SHA-1", bytes));

const gitObject = async (type: ObjectType, body: Uint8Array): Promise<GitObject> => ({
  type,
  body,
  id: hex(await sha1(concat([encoder.encode(`${type} ${body.byteLength}\0`), body]))),
});

interface FileEntry {
  blob: GitObject;
  mode: GitFileMode;
}

type Directory = Map<string, Directory | FileEntry>;

const compareBytes = (left: string, right: string) => {
  const a = encoder.encode(left);
  const b = encoder.encode(right);

  for (let index = 0; index < Math.min(a.length, b.length); index++)
    if (a[index] !== b[index]) return (a[index] ?? 0) - (b[index] ?? 0);

  return a.length - b.length;
};

/**
 * The objects of one commit whose tree holds exactly `files`, after `parent`
 * if given, and the commit's ID.
 */
export const gitCommit = async (
  files: readonly GitFile[],
  commit: { message: string; author: GitSignature; parent?: string | undefined },
) => {
  const objects = new Map<string, GitObject>();
  const root: Directory = new Map();

  for (const file of files) {
    const parts = file.path.split("/");
    const name = parts.pop();

    if (!name || parts.some((part) => part === "" || part === "." || part === ".."))
      throw new Error(`Invalid path in the commit: ${file.path}`);

    let directory = root;

    for (const part of parts) {
      const next = directory.get(part) ?? new Map();

      if (!(next instanceof Map)) throw new Error(`A file and a directory share ${part}`);
      directory.set(part, next);
      directory = next;
    }

    if (directory.has(name)) throw new Error(`Duplicate path in the commit: ${file.path}`);
    const blob = await gitObject("blob", file.bytes);

    objects.set(blob.id, blob);
    directory.set(name, { blob, mode: file.mode });
  }

  const writeTree = async (directory: Directory): Promise<GitObject> => {
    const entries = await Promise.all(
      [...directory].map(async ([name, entry]) => {
        // Git orders entries by name, comparing a subtree as its name with a trailing slash.
        if (entry instanceof Map)
          return { key: `${name}/`, name, mode: "40000", object: await writeTree(entry) };

        return { key: name, name, mode: entry.mode, object: entry.blob };
      }),
    );

    const body = concat(
      entries
        .toSorted((left, right) => compareBytes(left.key, right.key))
        .flatMap(({ name, mode, object }) => [
          encoder.encode(`${mode} ${name}\0`),
          Uint8Array.from(object.id.match(/../g) ?? [], (byte) => Number.parseInt(byte, 16)),
        ]),
    );

    const tree = await gitObject("tree", body);

    objects.set(tree.id, tree);

    return tree;
  };

  const tree = await writeTree(root);
  const { name, email, time } = commit.author;
  const signature = `${name} <${email}> ${time} +0000`;

  const created = await gitObject(
    "commit",
    encoder.encode(
      `tree ${tree.id}\n${commit.parent ? `parent ${commit.parent}\n` : ""}author ${signature}\ncommitter ${signature}\n\n${commit.message.trimEnd()}\n`,
    ),
  );

  objects.set(created.id, created);

  return { id: created.id, objects: [...objects.values()] };
};

const deflate = async (bytes: Uint8Array<ArrayBuffer>) =>
  new Uint8Array(
    await new Response(
      new Blob([bytes]).stream().pipeThrough(new CompressionStream("deflate")),
    ).arrayBuffer(),
  );

const typeCodes = { commit: 1, tree: 2, blob: 3 } as const;

// A version 2 pack with every object whole (no deltas).
const pack = async (objects: readonly GitObject[]) => {
  const header = new Uint8Array(12);
  header.set(encoder.encode("PACK"));
  new DataView(header.buffer).setUint32(4, 2);
  new DataView(header.buffer).setUint32(8, objects.length);
  const parts: Uint8Array[] = [header];

  for (const object of objects) {
    // The type and size header: 3 type bits and the size in 7-bit groups, low first.
    let size = object.body.byteLength;
    const bytes = [(typeCodes[object.type] << 4) | (size & 0x0f)];
    size = Math.floor(size / 16);

    while (size > 0) {
      bytes[bytes.length - 1] = (bytes.at(-1) ?? 0) | 0x80;
      bytes.push(size & 0x7f);
      size = Math.floor(size / 128);
    }

    parts.push(Uint8Array.from(bytes), await deflate(new Uint8Array(object.body)));
  }

  const body = concat(parts);

  return concat([body, await sha1(body)]);
};

const packetLine = (text: string) => {
  const bytes = encoder.encode(text);

  return concat([encoder.encode((bytes.byteLength + 4).toString(16).padStart(4, "0")), bytes]);
};

const flush = encoder.encode("0000");

// The payloads of a pkt-line stream, with `null` for flush packets.
const packetLines = (bytes: Uint8Array) => {
  const lines: (string | null)[] = [];
  let offset = 0;

  while (offset + 4 <= bytes.byteLength) {
    const length = Number.parseInt(decoder.decode(bytes.subarray(offset, offset + 4)), 16);

    if (Number.isNaN(length)) throw new Error("The Git server sent an invalid response");

    if (length < 4) {
      lines.push(null);
      offset += 4;
      continue;
    }

    lines.push(decoder.decode(bytes.subarray(offset + 4, offset + length)));
    offset += length;
  }

  return lines;
};

const zero = "0".repeat(40);

/**
 * Commits `files` on `branch`, after its current commit if it has one, and
 * returns the commit's ID. The update names the commit the branch was read at,
 * so the server refuses it if the branch moved meanwhile. Refusals and
 * failures to reach the server or store the objects throw.
 */
export const pushCommit = async (
  remote: z.infer<typeof sourceCredential>,
  branch: string,
  files: readonly GitFile[],
  commit: { message: string; author: GitSignature },
) => {
  const authorization = `Basic ${btoa(`${remote.username}:${remote.password}`)}`;
  const reference = `refs/heads/${branch}`;
  const url = remote.url.replace(/\/+$/, "");

  const advertised = await fetch(`${url}/info/refs?service=git-receive-pack`, {
    headers: { authorization },
    redirect: "manual",
    signal: AbortSignal.timeout(30_000),
  });

  if (!advertised.ok)
    throw new Error(`The Git server refused the push with HTTP ${advertised.status}`);

  const lines = packetLines(new Uint8Array(await advertised.arrayBuffer())).filter(
    (line): line is string => line !== null && !line.startsWith("# service="),
  );

  const [first = "", ...rest] = lines;
  const [firstReference = "", capabilities = ""] = first.split("\0");

  const parent = [firstReference, ...rest]
    .map((line) => line.trim().split(" "))
    .find(([, name]) => name === reference)?.[0];

  const created = await gitCommit(files, { ...commit, parent });

  const requested = ["report-status", "quiet"].filter((capability) =>
    capabilities.trim().split(" ").includes(capability),
  );

  const response = await fetch(`${url}/git-receive-pack`, {
    method: "POST",
    headers: {
      authorization,
      "content-type": "application/x-git-receive-pack-request",
      accept: "application/x-git-receive-pack-result",
    },
    body: concat([
      packetLine(`${parent ?? zero} ${created.id} ${reference}\0${requested.join(" ")}\n`),
      flush,
      await pack(created.objects),
    ]),
    redirect: "manual",
    signal: AbortSignal.timeout(120_000),
  });

  if (!response.ok) throw new Error(`The Git server refused the push with HTTP ${response.status}`);
  const report = packetLines(new Uint8Array(await response.arrayBuffer()));

  const unpacked = report.find((line) => line?.startsWith("unpack "));

  if (unpacked && unpacked.trim() !== "unpack ok")
    throw new Error(`The Git server could not store the commit: ${unpacked.trim().slice(7)}`);

  const refused = report.find((line) => line?.startsWith(`ng ${reference} `));

  if (refused)
    throw new Error(
      `The Git server refused the commit: ${refused.trim().slice(`ng ${reference} `.length)}`,
    );

  return created.id;
};
