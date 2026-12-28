import type {
  D1Database,
  R2Bucket,
  R2MultipartOptions,
  DurableObjectNamespace,
  Fetcher,
} from "@cloudflare/workers-types";

// Interfaces exposed by the bundled workerd workers and internal D1 wrapper.
export type Query = { queries: { sql: string; params: unknown[] }[]; bookmark?: string };

type QueryResult = {
  results: {
    meta: Record<string, number | string | boolean>;
    data: { kind: "raw"; columns: string[]; rows: unknown[][] };
  }[];
  bookmark?: string;
};

type Database = {
  fetch(request: Request): Promise<Response>;
  query(input: Query): Promise<QueryResult>;
};

export type DatabaseContext = {
  exports: { SelectedDatabase(options: { props: { database: string } }): Database };
};

export type DatabaseFactory = (options: {
  fetcher: {
    fetch(url: string, init?: RequestInit): Promise<Response>;
    query(input: Query): Promise<QueryResult>;
  };
}) => D1Database;

export type Storage = {
  db: {
    fetch(request: Request): Promise<Response>;
    routedQuery(id: string, input: Query): Promise<QueryResult>;
  };
  kv: { fetch(url: URL, init: RequestInit): Promise<Response> };
  objects: R2Bucket;
};

export type BucketFrame = { method: string; prefix: string; object: string; objects?: string[] };

export type BucketService = {
  fetch(
    request: Pick<Request, "method" | "headers"> & { body?: ReadableStream | null },
    env: { BLOBS: Fetcher },
    ctx: { props: { bucket: string } },
  ): Promise<Response>;
};

export type NamespaceService = {
  fetch(
    request: Request,
    env: { SHARD: DurableObjectNamespace; BLOBS: Fetcher },
    ctx: { props: { namespace: string } },
  ): Promise<Response>;
};

export type AppBucket = Omit<R2Bucket, "createMultipartUpload"> & {
  createMultipartUpload(
    key: string,
    options?: R2MultipartOptions,
  ): Promise<{ key: string; uploadId: string }>;
};
