// Reads the gzipped tar archives GitHub serves: a repository's source, which
// Git writes, and release files, which their publishers write with any tar.
import { Result } from "better-result";
import { InvalidOperation } from "./errors.ts";
import { readBody } from "./upload-body.ts";

export interface TarEntry {
  path: string;
  /** A regular file, a symbolic link or what an app cannot hold, such as a device. */
  type: "file" | "link" | "other";
  executable: boolean;
  /** The file's content, or the path the link points to. */
  bytes: Uint8Array;
}

const block = 512;

const decoder = new TextDecoder();

const encoder = new TextEncoder();

const text = (bytes: Uint8Array) => {
  const end = bytes.indexOf(0);

  return decoder.decode(end === -1 ? bytes : bytes.subarray(0, end));
};

const octal = (bytes: Uint8Array) => {
  const value = text(bytes).trim();

  if (!/^[0-7]*$/.test(value)) throw new Error("Invalid number in a tar header");

  return Number.parseInt(value || "0", 8);
};

// Extended headers are records of `<length> <key>=<value>\n`, whose length
// counts the whole record in bytes.
const extendedHeader = (bytes: Uint8Array) => {
  const values = new Map<string, string>();

  for (let offset = 0; offset < bytes.length;) {
    const space = bytes.indexOf(0x20, offset);
    const length = Number.parseInt(decoder.decode(bytes.subarray(offset, space)), 10);

    if (space === -1 || !(length > space - offset)) throw new Error("Invalid tar extended header");
    const record = decoder.decode(bytes.subarray(space + 1, offset + length - 1));

    values.set(record.slice(0, record.indexOf("=")), record.slice(record.indexOf("=") + 1));
    offset += length;
  }

  return values;
};

const entryType = (flag: string): TarEntry["type"] => {
  if (flag === "0" || flag === "") return "file";

  return flag === "2" ? "link" : "other";
};

const readEntries = (archive: Uint8Array) => {
  const entries: TarEntry[] = [];
  // What is too long for the next entry's header, from an entry of its own.
  let extended = new Map<string, string>();

  for (let offset = 0; offset + block <= archive.length;) {
    const header = archive.subarray(offset, offset + block);

    if (header.every((byte) => byte === 0)) break;
    const size = octal(header.subarray(124, 136));
    const bytes = archive.subarray(offset + block, offset + block + size);

    if (bytes.length < size) throw new Error("The tar archive ends early");
    offset += block + Math.ceil(size / block) * block;
    const flag = text(header.subarray(156, 157));

    // Global headers describe the archive, such as the commit Git exported.
    if (flag === "g") continue;

    if (flag === "x" || flag === "L") {
      extended = flag === "x" ? extendedHeader(bytes) : new Map([["path", text(bytes)]]);
      continue;
    }

    // Directories follow from the paths of their files.
    if (flag === "5") {
      extended = new Map();
      continue;
    }

    const posix = decoder.decode(header.subarray(257, 263)) === "ustar\0";
    const prefix = posix ? text(header.subarray(345, 500)) : "";
    const name = text(header.subarray(0, 100));
    const path = extended.get("path") ?? (prefix ? `${prefix}/${name}` : name);
    const type = entryType(flag);

    entries.push({
      path: path.replace(/^(?:\.\/)+/, ""),
      type,
      executable: (octal(header.subarray(100, 108)) & 0o100) !== 0,
      bytes:
        type === "link"
          ? encoder.encode(extended.get("linkpath") ?? text(header.subarray(157, 257)))
          : bytes,
    });
    extended = new Map();
  }

  return entries;
};

/** The entries of a gzipped tar archive that unpacks to at most `limit` bytes, and its size. */
export const readTarGz = (response: Response, limit: number, name: string) =>
  Result.gen(async function* () {
    const unreadable = () =>
      new InvalidOperation({
        code: "BAD_REQUEST",
        message: `${name} is not a gzipped tar archive or is too large`,
      });

    const unpacked = await readBody(
      new Response(response.body?.pipeThrough(new DecompressionStream("gzip"))),
      limit,
    );

    if (unpacked.isErr()) return yield* unreadable();
    const entries = Result.try(() => readEntries(unpacked.value));

    return entries.isErr()
      ? yield* unreadable()
      : Result.ok({ entries: entries.value, size: unpacked.value.byteLength });
  });
