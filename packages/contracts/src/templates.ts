import { z } from "zod";
import { networkPolicy } from "./network.ts";
import { recipientKey } from "./recipient-key.ts";

export const templateId = z
  .string()
  .min(1)
  .max(64)
  .regex(/^[a-z][a-z0-9-]*$/);

export const templatePath = z.strictObject({ templateId });

export const templateSearch = z.strictObject({ search: z.string().trim().max(200).default("") });

export const appTemplateSummary = z.strictObject({
  id: templateId,
  name: z.string(),
  description: z.string(),
  /** The newest app the caller manages that was installed from this template. */
  installedAppId: z.uuid().nullable(),
});

export const appTemplate = appTemplateSummary.extend({
  source: z.url(),
  markdown: z.string(),
  prompt: z.string(),
  /** Whether this installation builds templates for one-click installs. */
  installable: z.boolean(),
  /** Origins the template declares in widefleet.jsonc; installing from its page grants them. */
  network: networkPolicy.optional(),
  /** Secrets its wrangler.jsonc requires; an install provides their values. */
  requiredSecrets: z.array(z.string()),
  /** Markdown help keyed by the secret name in Wrangler. */
  secretHelp: z.record(z.string(), z.string()).optional(),
  /**
   * The key of the runtime that would run the app. While it is set, an install
   * provides the required secrets sealed to it, as `sealedSecrets`.
   */
  sealingKey: recipientKey.nullable().default(null),
  /**
   * The host `markdown` and `secretHelp` name for the app: the installed app's,
   * or the one an install under the template's ID gets. When that name is taken,
   * it starts with `<app-name>` instead.
   */
  appHost: z.string(),
  /**
   * An app with the template's ID as its name exists, so an install needs
   * another name. Replace `<app-name>` in the instructions with that name and
   * install under it.
   */
  nameTaken: z.boolean(),
});

/** Stands for the app's name in a template's instructions while the template's own name is taken. */
export const appNamePlaceholder = "<app-name>";

export const appTemplateCatalog = z.strictObject({
  templates: z.array(appTemplateSummary),
  createPrompt: z.string(),
});
