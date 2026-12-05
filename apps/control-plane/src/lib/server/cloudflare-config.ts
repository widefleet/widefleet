import type {
  Artifacts,
  DurableObjectNamespace,
  SendEmail,
  Fetcher,
  Hyperdrive,
  R2Bucket,
  KVNamespace,
  Workflow,
  RateLimit,
} from "@cloudflare/workers-types";
import { z } from "zod";
import { runtimeConfigurationSchema } from "./config.ts";
import { parseKeyring } from "@platform/contracts/keyring";
import type { cloudflareAppOperation } from "./cloudflare-app-operation-command.ts";
import type { deploymentWorkflowCommand } from "./deployment-workflow-command.ts";
import type { CloudflareAuthRateLimitBindings } from "./auth-rate-limit-cloudflare.ts";
import type { AppCi } from "./builds.ts";
import type { ChangeTopic } from "../../change-topic.ts";

export interface CloudflareBindings extends CloudflareAuthRateLimitBindings {
  [binding: string]:
    | string
    | Artifacts
    | Fetcher
    | Hyperdrive
    | R2Bucket
    | KVNamespace
    | SendEmail
    | RateLimit
    | Workflow<z.infer<typeof cloudflareAppOperation>>
    | Workflow<z.infer<typeof deploymentWorkflowCommand>>
    | Workflow<{ id: string }>
    | AppCi
    | DurableObjectNamespace<ChangeTopic>
    | undefined;
  HYPERDRIVE: Hyperdrive;
  EMAIL?: SendEmail;
  EMAIL_FROM?: string;
  ARTIFACTS: R2Bucket;
  PLATFORM_URL: string;
  LOGIN_CODE_DELIVERY?: string;
  APP_DOMAIN: string;
  BETTER_AUTH_SECRET: string;
  BETTER_AUTH_SECRETS?: string;
  GITHUB_TOKEN?: string;
  /** The keyring, active version first. */
  PLATFORM_ENCRYPTION_KEYS: string;
  DEPLOYMENTS?: Workflow<z.infer<typeof deploymentWorkflowCommand>>;
  APP_OPERATIONS?: Workflow<z.infer<typeof cloudflareAppOperation>>;
  APP_RUNTIME?: Fetcher;
  /** App builder Workers for one-click template installs, one per build phase. */
  APP_BUILDER?: Fetcher;
  APP_DOCUMENTER?: Fetcher;
  /** The app CI, which builds commits from Widefleet Git, and the Workflow that publishes them. */
  APP_CI?: AppCi;
  BUILDS?: Workflow<{ id: string }>;
  /** One object per topic, such as an app, that signals its open pages when it changes. */
  CHANGE_TOPICS?: DurableObjectNamespace<ChangeTopic>;
  APP_COOKIE_SECRET?: string;
  CLOUDFLARE_ACCOUNT_ID?: string;
  CLOUDFLARE_API_TOKEN?: string;
  APP_RUNTIME_NAME?: string;
  /** The jurisdiction where the installation creates app resources. */
  CLOUDFLARE_JURISDICTION?: string;
  WIDEFLEET_QUEUES?: string;
  PLATFORM_USAGE_REPORTING?: string;
  PLATFORM_CRASH_REPORTING?: string;
}

export const cloudflareConfigurationSchema = runtimeConfigurationSchema.extend({
  ARTIFACT_STORAGE_PROVIDER: z.literal("r2").default("r2"),
  BETTER_AUTH_SECRET: z.string().min(32),
  // Workers keep no generated keyring, so a hosted installation must configure one.
  PLATFORM_ENCRYPTION_KEYS: z
    .string({ error: "Set PLATFORM_ENCRYPTION_KEYS, the encryption keyring" })
    .superRefine((value, context) => {
      try {
        parseKeyring(value, "PLATFORM_ENCRYPTION_KEYS");
      } catch (cause) {
        context.addIssue({
          code: "custom",
          message: cause instanceof Error ? cause.message : "PLATFORM_ENCRYPTION_KEYS is invalid",
        });
      }
    }),
});

export const readCloudflareConfiguration = (bindings: CloudflareBindings) =>
  cloudflareConfigurationSchema.parse({
    ...bindings,
    DATABASE_URL: bindings.HYPERDRIVE.connectionString,
  });
