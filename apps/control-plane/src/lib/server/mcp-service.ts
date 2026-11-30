import type { AnyProcedure } from "@orpc/server";
import { mcpStatementOrganization } from "@platform/auth-proxy/mcp-cli-login";
import type { mcpManagement } from "@platform/auth-proxy/mcp-management";
import { serviceDocumentation } from "@platform/contracts";
import { z } from "zod";
import type { Authentication } from "./auth.ts";
import { apiResource } from "./auth-options.ts";
import { authenticationReference } from "./authentication-context.ts";
import type { Configuration } from "./config.ts";
import type { DatabaseExecutor } from "./database.ts";
import { mcpAccount, type CliLoginSettings } from "./mcp-cli-login.ts";

/** How a management route appears to MCP clients, as a method of the management service. */
export interface McpMethod {
  /** The method name, after the CLI command where one exists. */
  name: string;
  summary: string;
  /** Input fields MCP clients may not send, such as secret values. */
  omit?: readonly string[];
  /**
   * What the person confirms before the call runs, or null when this input needs no
   * confirmation. Set for changes that delete, take away or open access, switch what is
   * live, or change how the organization signs in or joins.
   */
  confirm?: (input: McpInput) => string | null;
  /** Set for a method that changes network access, which it may do only once confirmed. */
  network?: boolean;
}

export type McpInput = z.infer<ReturnType<typeof z.json>>;

export type McpMeta = { mcp?: McpMethod };

/** The entrypoint MCP clients call management methods on. */
export const mcpEntrypoint = "default";

type JsonSchema = z.core.JSONSchema.JSONSchema;

// Routes are declared with Zod schemas and this metadata; oRPC types a procedure's definition loosely.
const definition = z.object({
  meta: z.object({ mcp: z.custom<McpMethod>().optional() }),
  inputSchema: z.instanceof(z.ZodType).optional(),
  outputSchema: z.instanceof(z.ZodType).optional(),
});

/** The routes exposed to MCP clients, by method name. */
export const mcpProcedures = (router: Readonly<Record<string, AnyProcedure>>) =>
  new Map(
    Object.values(router).flatMap((procedure) => {
      const { meta, inputSchema, outputSchema } = definition.parse(procedure["~orpc"]);

      return meta.mcp
        ? [[meta.mcp.name, { procedure, method: meta.mcp, inputSchema, outputSchema }] as const]
        : [];
    }),
  );

const identifier = /^[A-Za-z_$][A-Za-z0-9_$]*$/;

// Whether a type has a union or intersection outside braces, brackets and strings.
const compound = (type: string) => {
  let depth = 0;
  let quoted = false;
  let escaped = false;

  for (const character of type) {
    if (escaped) escaped = false;
    else if (quoted) {
      if (character === "\\") escaped = true;
      else if (character === '"') quoted = false;
    } else if (character === '"') quoted = true;
    else if ("{[(<".includes(character)) depth += 1;
    else if ("}])>".includes(character)) depth -= 1;
    else if (depth === 0 && "|&".includes(character)) return true;
  }

  return false;
};

const comment = (lines: string[], indent: string) =>
  lines.length ? `${indent}/** ${lines.join(` `).replaceAll("*/", "*\\/")} */\n` : "";

// TypeScript for the JSON Schema of a route's input or output, as service
// documentation writes parameter and return types.
const typeScript = (schema: JsonSchema | boolean, indent = ""): string => {
  if (schema === true) return "unknown";

  if (schema === false) return "never";

  if (schema.const !== undefined) return JSON.stringify(schema.const);

  if (schema.enum) return schema.enum.map((value) => JSON.stringify(value)).join(" | ");

  const union = schema.anyOf ?? schema.oneOf;

  if (union) return [...new Set(union.map((member) => typeScript(member, indent)))].join(" | ");

  if (schema.allOf)
    return schema.allOf.map((member) => `(${typeScript(member, indent)})`).join(" & ");

  const types = Array.isArray(schema.type) ? schema.type : schema.type ? [schema.type] : [];

  if (types.length > 1)
    return [...new Set(types.map((type) => typeScript({ ...schema, type }, indent)))].join(" | ");

  switch (types[0]) {
    case "string":
      return "string";
    case "number":
    case "integer":
      return "number";
    case "boolean":
      return "boolean";
    case "null":
      return "null";
    case "array": {
      if (schema.prefixItems)
        return `[${schema.prefixItems.map((item) => typeScript(item, indent)).join(", ")}]`;

      const item = typeScript(Array.isArray(schema.items) ? true : (schema.items ?? true), indent);

      return compound(item) ? `(${item})[]` : `${item}[]`;
    }

    case "object": {
      const inner = `${indent}  `;
      const required = new Set(schema.required);

      const fields = Object.entries(schema.properties ?? {}).map(([name, property]) => {
        const notes =
          property === true || property === false
            ? []
            : [property.description, property.format && `Format: ${property.format}.`].filter(
                (note): note is string => Boolean(note),
              );

        const key = identifier.test(name) ? name : JSON.stringify(name);

        return `${comment(notes, inner)}${inner}${key}${required.has(name) ? "" : "?"}: ${typeScript(property, inner)};\n`;
      });

      const rest =
        schema.additionalProperties === undefined || schema.additionalProperties === false
          ? ""
          : `${inner}[key: string]: ${typeScript(schema.additionalProperties, inner)};\n`;

      if (!fields.length && !rest) return "Record<string, never>";

      return `{\n${fields.join("")}${rest}${indent}}`;
    }

    default:
      return "unknown";
  }
};

const jsonSchema = (schema: z.ZodType, io: "input" | "output", omit: readonly string[] = []) => {
  const value = z.toJSONSchema(schema, {
    io,
    unrepresentable: "any",
    reused: "inline",
  });

  for (const field of omit) {
    delete value.properties?.[field];

    if (value.required) value.required = value.required.filter((name) => name !== field);
  }

  return value;
};

/** The management routes as service documentation, as `search` and `describe` read app services. */
export const mcpDocumentation = (procedures: ReturnType<typeof mcpProcedures>) =>
  serviceDocumentation.parse({
    format: 3,
    entrypoints: [
      {
        name: mcpEntrypoint,
        summary:
          "Manage this Widefleet organization as the signed-in person: apps, deployments, logs, access, members and the template catalog. Your Widefleet role decides what succeeds, as in the CLI.",
        remarks: "",
        examples: [],
        http: false,
        methods: [...procedures.values()].map(({ method, inputSchema, outputSchema }) => ({
          name: method.name,
          summary: method.summary,
          // The MCP client shows the question to the person; the call completes with their answer.
          remarks: method.confirm
            ? "Asks the person to confirm changes that need it before they run; the call then returns once they answer."
            : "",
          examples: [],
          throws: [],
          signatures: [
            {
              parameters: inputSchema
                ? [
                    {
                      name: "input",
                      type: typeScript(jsonSchema(inputSchema, "input", method.omit)),
                      description: "",
                      optional: false,
                      rest: false,
                    },
                  ]
                : [],
              returns: {
                type: outputSchema ? typeScript(jsonSchema(outputSchema, "output")) : "unknown",
                description: "",
              },
              uses: [],
            },
          ],
        })),
      },
    ],
    types: [],
  });

// Declared rather than derived from the settings service, as for CLI logins.
export interface McpManagementSettings extends Pick<CliLoginSettings, "resolve"> {
  verifyManagement(
    organizationId: string,
    statement: string,
  ): Promise<z.infer<typeof mcpManagement> | null>;
}

/**
 * Lets the MCP server act for the person behind its authorization. The server
 * signs a statement for each call; the edge verifies it, and the control plane
 * maps it to the account as for `cli_login`. The call then runs with a
 * credential like the one the person's CLI holds, limited to the statement's
 * organization and lifetime, so roles, memberships and app rights apply as for
 * the CLI.
 */
export const createMcpManagement = (
  database: DatabaseExecutor,
  configuration: Configuration,
  settings: McpManagementSettings,
  auth: Pick<Authentication, "api">,
) => ({
  /** How to act as the statement's person and the call they answered, or why it cannot. */
  async credential(statement: string) {
    const organizationId = mcpStatementOrganization(statement);
    const verified = organizationId && (await settings.verifyManagement(organizationId, statement));

    if (!verified || verified.organizationId !== organizationId) return "invalid" as const;
    const userId = await mcpAccount(database, configuration, settings, verified);

    if (!userId) return "unknown" as const;

    return {
      answered: verified.answered,
      /**
       * Headers like the person's CLI credential. `network` adds `network:manage`, which
       * the dispatcher grants only to a network change the person confirmed, as the CLI
       * grants it only to an explicit network login.
       */
      async headers(network: boolean) {
        const issuedAt = Math.floor(Date.now() / 1000);

        const { token } = await auth.api.signJWT({
          body: {
            payload: {
              sub: userId,
              aud: apiResource(configuration),
              scope: network
                ? "platform:read platform:write network:manage"
                : "platform:read platform:write",
              // Like an MCP CLI login, the organization is the sign-in's authority.
              reference_id: authenticationReference(userId, organizationId),
              iat: issuedAt,
              exp: Math.floor(verified.expiresAt / 1000),
              jti: crypto.randomUUID(),
            },
          },
        });

        return new Headers({
          authorization: `Bearer ${token}`,
          "x-widefleet-organization": organizationId,
        });
      },
    };
  },
});
