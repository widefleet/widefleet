import { toOpenAPISchema, type OpenAPIGenerator } from "@orpc/openapi";
import { ZodToJsonSchemaConverter } from "@orpc/zod/zod4";
import { deployment, workerMetadata } from "@platform/contracts";

const converter = new ZodToJsonSchemaConverter();

export const binarySchemas = {
  WorkerUploadMetadata: toOpenAPISchema(
    converter.convert(workerMetadata, { strategy: "input" })[1],
  ),
  QueuedDeployment: toOpenAPISchema(converter.convert(deployment, { strategy: "output" })[1]),
};

const workerRequestBody = (metadata: string) => ({
  required: true,
  content: {
    "multipart/form-data": {
      schema: {
        type: "object" as const,
        required: ["metadata"],
        properties: { metadata: { $ref: `#/components/schemas/${metadata}` } },
        additionalProperties: { type: "string" as const, format: "binary" },
      },
      encoding: { metadata: { contentType: "application/json" } },
    },
  },
});

const workerUploadDescription =
  "Use one metadata field containing JSON and one file part per module, named after that module. Optionally include __widefleet_workflow_graphs as a format-1 JSON file up to 128 KiB for the declared workflow classes. Source maps are private artifacts referenced by metadata.debug.source_maps, never public assets or runtime modules. Up to 32 runtime modules and 500 source maps, 20 MiB per file, 64 KiB of UTF-8 metadata and 100 MiB per request.";

export const binaryPaths = {
  "/apps/{appId}/icon": {
    get: {
      operationId: "getAppIcon",
      summary: "Read an app's favicon from its active deployment",
      description:
        "Returns a conventional SVG, ICO or PNG favicon from uploaded assets, up to 256 KiB. Requires app management access, or membership in the app's organization for apps in the catalog and apps with personal connections. Missing icons return 404. With the active deployment ID as `deployment`, the response, including a 404 for a deployment without an icon, may be cached until the app is deployed again.",
      parameters: [
        { name: "appId", in: "path", required: true, schema: { type: "string", format: "uuid" } },
        {
          name: "deployment",
          in: "query",
          required: false,
          schema: { type: "string", format: "uuid" },
        },
      ],
      responses: {
        "200": {
          description: "App icon",
          content: {
            "image/svg+xml": { schema: { type: "string", format: "binary" } },
            "image/x-icon": { schema: { type: "string", format: "binary" } },
            "image/png": { schema: { type: "string", format: "binary" } },
          },
        },
        "404": { description: "No accessible active app icon" },
      },
    },
  },
  "/apps/{appId}/screenshots/{number}": {
    get: {
      operationId: "getAppScreenshot",
      summary: "Read one of an app's screenshots from its active deployment",
      description:
        "Returns the PNG, JPEG or WebP image an app carries among its static assets at `/screenshots/1` to `/screenshots/10` with the extension `.png`, `.jpg` or `.webp`, up to 2 MiB. The app's page lists the numbers that exist. Access and caching follow the app's icon.",
      parameters: [
        { name: "appId", in: "path", required: true, schema: { type: "string", format: "uuid" } },
        {
          name: "number",
          in: "path",
          required: true,
          schema: { type: "integer", minimum: 1, maximum: 10 },
        },
        {
          name: "deployment",
          in: "query",
          required: false,
          schema: { type: "string", format: "uuid" },
        },
      ],
      responses: {
        "200": {
          description: "Screenshot",
          content: {
            "image/png": { schema: { type: "string", format: "binary" } },
            "image/jpeg": { schema: { type: "string", format: "binary" } },
            "image/webp": { schema: { type: "string", format: "binary" } },
          },
        },
        "404": { description: "No accessible active app or no such screenshot" },
      },
    },
  },
  "/catalog/templates/{templateId}/icon": {
    get: {
      operationId: "getTemplateIcon",
      summary: "Read an app template's favicon",
      description:
        "Returns the SVG, ICO or PNG favicon from the template's static assets on the main branch, up to 256 KiB, as an install would deploy it. Missing icons return 404.",
      parameters: [
        {
          name: "templateId",
          in: "path",
          required: true,
          schema: { type: "string", pattern: "^[a-z][a-z0-9-]*$" },
        },
      ],
      responses: {
        "200": {
          description: "Template icon",
          content: {
            "image/svg+xml": { schema: { type: "string", format: "binary" } },
            "image/x-icon": { schema: { type: "string", format: "binary" } },
            "image/png": { schema: { type: "string", format: "binary" } },
          },
        },
        "404": { description: "No template icon" },
      },
    },
  },
  "/apps/{appId}/assets/{sessionId}/{hash}": {
    put: {
      operationId: "uploadAsset",
      summary: "Upload a missing asset with its Wrangler-compatible BLAKE3 hash",
      parameters: [
        { name: "appId", in: "path", required: true, schema: { type: "string", format: "uuid" } },
        {
          name: "sessionId",
          in: "path",
          required: true,
          schema: { type: "string", format: "uuid" },
        },
        {
          name: "hash",
          in: "path",
          required: true,
          schema: { type: "string", pattern: "^[a-f0-9]{32}$" },
        },
      ],
      requestBody: {
        required: true,
        content: {
          "application/octet-stream": {
            schema: {
              type: "string",
              format: "binary",
              description: "At most 25 MiB. The bytes must match the manifest's hash and size.",
            },
          },
        },
      },
      responses: {
        "200": {
          description: "Asset uploaded or already present",
          content: {
            "application/json": {
              schema: {
                type: "object",
                required: ["uploaded"],
                properties: { uploaded: { type: "boolean" } },
              },
            },
          },
        },
      },
    },
  },
  "/apps/{appId}/worker": {
    put: {
      operationId: "publishWorker",
      summary: "Publish immutable worker modules after uploading all missing assets",
      description: `${workerUploadDescription} Supported MIME types: application/javascript+module, application/wasm, text/plain, application/octet-stream, application/source-map+json. Repeating the same Idempotency-Key and upload session returns the original deployment; changed content conflicts.`,
      parameters: [
        { name: "appId", in: "path", required: true, schema: { type: "string", format: "uuid" } },
        {
          name: "Idempotency-Key",
          in: "header",
          required: true,
          schema: { type: "string", format: "uuid" },
        },
      ],
      requestBody: workerRequestBody("WorkerUploadMetadata"),
      responses: {
        "200": {
          description: "Deployment queued",
          content: {
            "application/json": {
              schema: { $ref: "#/components/schemas/QueuedDeployment" },
            },
          },
        },
      },
    },
  },
  "/agent/jobs/{jobId}/assets/{hash}": {
    get: {
      operationId: "downloadAsset",
      summary: "Download an asset belonging to the job's artifact with an active runtime lease",
      parameters: [
        { name: "jobId", in: "path", required: true, schema: { type: "string", format: "uuid" } },
        {
          name: "hash",
          in: "path",
          required: true,
          schema: { type: "string", pattern: "^[a-f0-9]{32}$" },
        },
        {
          name: "leaseToken",
          in: "query",
          required: true,
          schema: { type: "string", format: "uuid" },
        },
      ],
      responses: {
        "200": {
          description: "Asset bytes",
          content: { "application/octet-stream": { schema: { type: "string", format: "binary" } } },
        },
      },
    },
  },
  "/agent/jobs/{jobId}/modules/{sha256}": {
    get: {
      operationId: "downloadModule",
      summary: "Download a module belonging to the job's artifact with an active runtime lease",
      parameters: [
        { name: "jobId", in: "path", required: true, schema: { type: "string", format: "uuid" } },
        {
          name: "sha256",
          in: "path",
          required: true,
          schema: { type: "string", pattern: "^[a-f0-9]{64}$" },
        },
        {
          name: "leaseToken",
          in: "query",
          required: true,
          schema: { type: "string", format: "uuid" },
        },
      ],
      responses: {
        "200": {
          description: "Module bytes",
          content: { "application/octet-stream": { schema: { type: "string", format: "binary" } } },
        },
      },
    },
  },
  "/agent/jobs/{jobId}/migrations/{sha256}": {
    get: {
      operationId: "downloadMigrationArtifact",
      summary: "Download the migration artifact belonging to the job with an active runtime lease",
      parameters: [
        { name: "jobId", in: "path", required: true, schema: { type: "string", format: "uuid" } },
        {
          name: "sha256",
          in: "path",
          required: true,
          schema: { type: "string", pattern: "^[a-f0-9]{64}$" },
        },
        {
          name: "leaseToken",
          in: "query",
          required: true,
          schema: { type: "string", format: "uuid" },
        },
      ],
      responses: {
        "200": {
          description: "Immutable JSON migration request; verify its size and SHA-256 before use",
          content: { "application/octet-stream": { schema: { type: "string", format: "binary" } } },
        },
      },
    },
  },
} satisfies NonNullable<Awaited<ReturnType<OpenAPIGenerator["generate"]>>["paths"]>;
