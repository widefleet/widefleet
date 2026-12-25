import { blake3 } from "@noble/hashes/blake3.js";
import { posix } from "node:path";

// Whole groups of three bytes, so the parts' encodings join to the file's.
const encodedBytes = 3 * 64 * 1024;

// Wrangler hashes base64-encoded bytes followed by the case-sensitive extension.
// Reference: cloudflare/workers-sdk f025bbfddcdab0193bffffc9fe5a9bf143f2fa65,
// packages/deploy-helpers/src/deploy/helpers/hash.ts.
export const hashAsset = (path: string, bytes: Uint8Array) => {
  const hash = blake3.create();

  // In parts, as a large file's encoding would take several times its memory.
  for (let offset = 0; offset < bytes.length; offset += encodedBytes) {
    const part = bytes.subarray(offset, offset + encodedBytes);

    hash.update(
      Buffer.from(
        Buffer.from(part.buffer, part.byteOffset, part.byteLength).toString("base64"),
        "latin1",
      ),
    );
  }

  hash.update(Buffer.from(posix.extname(path).slice(1)));

  return Buffer.from(hash.digest()).toString("hex").slice(0, 32);
};
