import {
  CLIENT_CAPABILITIES_META_KEY,
  createMcpHandler,
  inputRequired,
  McpServer,
  type ServerContext,
} from "@modelcontextprotocol/server";
import {
  EXTENSION_ID,
  RESOURCE_MIME_TYPE,
  registerAppResource,
  registerAppTool,
} from "@modelcontextprotocol/ext-apps/server";
import {
  inputResponse,
  mcpServiceCall,
  mcpScopes,
  serviceDescriptionBudget,
  serviceDescriptionMaxMethods,
  serviceDescriptionMaxTypes,
  serviceTypeName,
} from "@platform/contracts";
import { inputFormHtml } from "#mcp-input-form";
import { z } from "zod";
import type { ParentEnvironment } from "./types.ts";
import { mcpAnalytics } from "./mcp-analytics.ts";
import { mcpCredential } from "./mcp-authorization.ts";
import {
  findResourceOrganization,
  mcpResourcePath,
  readMcpConfiguration,
} from "./mcp-organization.ts";
import { describeMcpMethods, searchMcpMethods } from "./mcp-services.ts";
import {
  answerMcpRun,
  mcpRunQuestion,
  nextMcpEvent,
  openQuestion,
  sealQuestion,
  startMcpRun,
  type McpRunTool,
  type QuestionChannel,
  type RunEvent,
} from "./mcp-runs.ts";
import { inputFormMeta, inputFormUri } from "./mcp-input-form.ts";
import { mcpResult } from "./mcp-media.ts";
import { createMcpCliLogin } from "./mcp-cli-login.ts";
import { createMcpBrowserLogin } from "./mcp-browser-login.ts";
import { mcpInstructions, platformSkills } from "./mcp-skills.ts";
import { mcpSkills } from "./mcp-app-skills.ts";

const resultSchema = z.json().transform(mcpResult);

const result = resultSchema.parse.bind(resultSchema);

const envelope = z
  .looseObject({
    [CLIENT_CAPABILITIES_META_KEY]: z
      .looseObject({
        elicitation: z.looseObject({ form: z.unknown(), url: z.unknown() }).partial().optional(),
        extensions: z.record(z.string(), z.unknown()).optional(),
      })
      .catch({}),
  })
  .catch({ [CLIENT_CAPABILITIES_META_KEY]: {} });

// The person's answers, one per question the service asked.
const answers = z.record(z.string(), inputResponse);

let platform: ReturnType<typeof platformSkills> | undefined;

// The build embeds the skills about app code, which the docs site publishes as well.
const ownSkills = () => (platform ??= platformSkills(WIDEFLEET_SKILLS));

export const mcpRequest = async (request: Request, environment: ParentEnvironment) => {
  const url = new URL(request.url);
  const configuration = readMcpConfiguration(environment);
  const addressed = configuration ? mcpResourcePath(configuration, url) : null;

  if (!configuration || !addressed) return null;
  const { resource } = addressed;
  // An organization's own address exists only while the organization does.
  const bound = await findResourceOrganization(environment, resource);

  if (bound === null) return new Response("Not found", { status: 404 });
  const metadata = `${url.origin}/.well-known/oauth-protected-resource${new URL(resource).pathname}`;

  if (addressed.metadata) {
    if (!["GET", "HEAD"].includes(request.method)) return new Response(null, { status: 405 });

    return new Response(
      request.method === "HEAD"
        ? null
        : JSON.stringify({
            resource,
            authorization_servers: [configuration.issuer],
            bearer_methods_supported: ["header"],
            scopes_supported: mcpScopes,
          }),
      { headers: { "content-type": "application/json", "cache-control": "public, max-age=60" } },
    );
  }

  const credential = mcpCredential(environment, request, resource);
  let claims;

  try {
    claims = await credential.verify();

    // A company token names its organization in a header; the address must agree.
    if (bound && claims.mcp.organizationId !== bound.organizationId)
      throw new Error("The credential belongs to another organization");
  } catch {
    return new Response("Authentication required", {
      status: 401,
      headers: {
        "www-authenticate": `Bearer resource_metadata="${metadata}"`,
        "cache-control": "no-store",
      },
    });
  }

  const principal = claims;
  const instrumentAnalytics = mcpAnalytics(environment, principal.mcp.organizationId);
  // Apps' skills are read per caller, only when a request asks for skills.
  const skills = mcpSkills(environment, principal, ownSkills());

  return createMcpHandler(
    ({ era }) => {
      const server = new McpServer(
        { name: "Widefleet", version: WIDEFLEET_RUNTIME_VERSION },
        { instructions: mcpInstructions },
      );

      skills.extension().attach(server);
      server.registerTool(
        "skills",
        {
          description:
            "List skills, or read one. Widefleet's own skills explain how to write the code of Widefleet apps, such as using the organization's people and groups or connecting other systems; read them by name. " +
            "Apps publish skills about using their methods together; search finds them by the task, and you read one by its uri. " +
            "A skill's files lists its reference files, which you read by uri as well.",
          inputSchema: {
            name: z.string().min(1).max(64).optional().describe("Name of a Widefleet skill."),
            uri: z
              .string()
              .startsWith("skill://")
              .max(1024)
              .optional()
              .describe("URI of a skill or one of its files, as listed or searched."),
            cursor: z
              .string()
              .max(253)
              .optional()
              .describe("The cursor a listing returned, to list the following apps' skills."),
          },
          annotations: { readOnlyHint: true },
        },
        async (input) => result(await skills.tool(input)),
      );
      server.registerTool(
        "search",
        {
          description:
            "Find methods of permitted app services by words in their names, parameters and documentation. Returns each method's hostname, entrypoint, name and summary, best matches first, and on the first page the apps' skills that match, each with the uri to read it by with the skills tool. Read a matching skill before calling the app's methods. Pass hostname and entrypoint without query to list every method of a service; with hostname, the first page lists all its skills. To read the following page, call search again with the returned next object as the whole input; next is null on the last page. complete is false while the service list is being rebuilt; search again to include the remaining services.",
          inputSchema: {
            query: z
              .string()
              .max(200)
              .default("")
              .describe("Words matched against method names, parameters and documentation."),
            hostname: mcpServiceCall.shape.hostname
              .optional()
              .describe("Only methods of the service at this hostname."),
            entrypoint: mcpServiceCall.shape.entrypoint
              .optional()
              .describe("Only methods of this entrypoint."),
            limit: z
              .number()
              .int()
              .min(1)
              .max(50)
              .default(10)
              .describe("Most methods to return, 10 by default."),
            offset: z.number().int().min(0).default(0),
          },
          annotations: { readOnlyHint: true },
        },
        async (input) => result(await searchMcpMethods(environment, principal, input)),
      );
      server.registerTool(
        "describe",
        {
          description:
            "Read the documentation, signatures and types of methods found with search before calling them. " +
            `Types the methods use directly are always included, further types up to about ${serviceDescriptionBudget / 1024} KB. ` +
            "omittedTypes names the types left out; describe them with types.",
          inputSchema: {
            hostname: mcpServiceCall.shape.hostname,
            entrypoint: mcpServiceCall.shape.entrypoint,
            methods: z
              .array(mcpServiceCall.shape.method)
              .max(serviceDescriptionMaxMethods)
              .default([])
              .describe("Names of the methods to describe."),
            types: z
              .array(serviceTypeName)
              .max(serviceDescriptionMaxTypes)
              .default([])
              .describe(
                "Names of documented types, as types, uses and omittedTypes list them, such as Page<T>.",
              ),
          },
          annotations: { readOnlyHint: true },
        },
        async ({ hostname, entrypoint, methods, types }) => {
          if (!methods.length && !types.length)
            throw new Error("Name at least one method or type to describe.");

          return result(
            await describeMcpMethods(environment, principal, hostname, entrypoint, {
              methods,
              types,
            }),
          );
        },
      );

      // Answers to a run's question come from the person who started it.
      const person = {
        organizationId: principal.mcp.organizationId,
        issuer: principal.mcp.identity.issuer,
        subject: principal.mcp.identity.subject,
      };

      const secret = environment.WIDEFLEET_CONTROL_TOKEN;

      // A run either ends, or asks the person a question through the client's dialog or the form.
      const respond = async (
        tool: McpRunTool["tool"],
        id: string,
        event: RunEvent,
        declared:
          | ReturnType<typeof envelope.parse>[typeof CLIENT_CAPABILITIES_META_KEY]
          | undefined,
      ) => {
        if (event.type === "result") return result(event.value);

        if (event.type === "error")
          return { isError: true, content: [{ type: "text" as const, text: event.message }] };

        const token = (channel: QuestionChannel) =>
          sealQuestion(secret, { run: id, question: event.id, tool, channel, ...person });

        // An empty elicitation capability means form elicitation.
        const elicitation = declared?.elicitation;

        if (elicitation && (elicitation.form !== undefined || elicitation.url === undefined))
          return inputRequired({
            inputRequests: Object.fromEntries(
              Object.entries(event.inputRequests).map(([name, request]) => [
                name,
                inputRequired.elicit(request),
              ]),
            ),
            requestState: await token("client"),
          });

        // 2025-era clients get the form unchecked: some render MCP Apps without
        // declaring them on any request the gateway sees.
        if (declared && declared.extensions?.[EXTENSION_ID] === undefined)
          return {
            isError: true,
            content: [
              {
                type: "text" as const,
                text: "A service asks the user for input, and this MCP client can show neither input dialogs nor MCP Apps forms.",
              },
            ],
          };

        return {
          content: [
            {
              type: "text" as const,
              text: `A service asks the user for input. Call the ask tool with requestState ${JSON.stringify(await token("relay"))}. It shows the user a form; their answer completes this ${tool === "call" ? "call" : "program"}. Do not answer it yourself. If no form appears, this MCP client cannot show it.`,
            },
          ],
        };
      };

      // A client retries the tool call with the answers to its question.
      const run = async (tool: McpRunTool, call: ServerContext) => {
        const state = call.mcpReq.requestState();

        // 2026 clients declare capabilities per request. Stateless 2025-era serving
        // sees none and has no way back to the client for a dialog.
        const declared =
          era === "modern"
            ? envelope.parse(call.mcpReq.envelope)[CLIENT_CAPABILITIES_META_KEY]
            : undefined;

        if (state === undefined) {
          const id = await startMcpRun(environment, tool, credential, principal);

          return respond(tool.tool, id, await nextMcpEvent(environment, id), declared);
        }

        const question = await openQuestion(secret, z.string().parse(state), {
          channel: "client",
          ...person,
        });

        if (question.tool !== tool.tool) throw new Error("Invalid or expired input request state");

        return respond(
          tool.tool,
          question.run,
          await answerMcpRun(
            environment,
            question.run,
            question.question,
            answers.parse(call.mcpReq.inputResponses ?? {}),
          ),
          declared,
        );
      };

      server.registerTool(
        "call",
        {
          description:
            "Invoke a permitted app service with positional JSON arguments. An image a template method downloads arrives as an image block, which contentIndex in the JSON names; if you do not see that image, tell the user this client does not show images instead of guessing what it shows.",
          inputSchema: mcpServiceCall.shape,
        },
        (service, call) => run({ tool: "call", input: service }, call),
      );
      registerAppResource(
        server,
        "input-form",
        inputFormUri,
        { description: "Form for questions from app services" },
        async () => ({
          contents: [{ uri: inputFormUri, mimeType: RESOURCE_MIME_TYPE, text: inputFormHtml }],
        }),
      );
      registerAppTool(
        server,
        "ask",
        {
          description:
            "Show the user a form for a question from a call or program. Use it only when call or execute says so; the user's answer completes it.",
          inputSchema: { requestState: z.string().min(1).max(4096) },
          _meta: { ui: { resourceUri: inputFormUri } },
        },
        async ({ requestState }) => {
          const question = await openQuestion(secret, requestState, {
            channel: "relay",
            ...person,
          });

          const inputRequests = await mcpRunQuestion(environment, question.run, question.question);

          if (!inputRequests) throw new Error("This question no longer waits for an answer");

          return {
            content: [
              {
                type: "text" as const,
                text: "The form is shown to the user. Wait for their answer.",
              },
            ],
            _meta: inputFormMeta({
              inputRequests,
              requestState: await sealQuestion(secret, {
                ...question,
                channel: "form",
              }),
            }),
          };
        },
      );
      registerAppTool(
        server,
        "answer",
        {
          description: "Submit the user's answer from the input form. Only the form calls it.",
          inputSchema: { requestState: z.string().min(1).max(4096), inputResponses: answers },
          _meta: { ui: { resourceUri: inputFormUri, visibility: ["app"] } },
        },
        async ({ requestState, inputResponses }) => {
          const question = await openQuestion(secret, requestState, {
            channel: "form",
            ...person,
          });

          const event = await answerMcpRun(
            environment,
            question.run,
            question.question,
            inputResponses,
          );

          // A follow-up question stays in the form.
          if (event.type === "question")
            return {
              content: [{ type: "text" as const, text: "A service asks the user again." }],
              _meta: inputFormMeta({
                inputRequests: event.inputRequests,
                requestState: await sealQuestion(secret, {
                  run: question.run,
                  question: event.id,
                  tool: question.tool,
                  channel: "form",
                  ...person,
                }),
              }),
            };

          return respond(question.tool, question.run, event, undefined);
        },
      );
      server.registerTool(
        "execute",
        {
          description:
            "Run a supported JavaScript subset in a confined interpreter. Use await tools.call({hostname,entrypoint,method,arguments}) and return JSON. To show an image or hand over a file, return it as an MCP block anywhere in the result, with base64 data: {type:'image',mimeType,data} or {type:'resource',resource:{uri,mimeType,blob}}; return text files as text. No network or credentials. Limits: 32 calls, 30 seconds elapsed, 1 MiB JSON plus 5 MiB media. Completed calls survive errors; never replay blindly.",
          inputSchema: { code: z.string().min(1).max(32768) },
        },
        ({ code }, call) => run({ tool: "execute", code }, call),
      );
      server.registerTool(
        "cli_login",
        {
          description:
            "Sign in the Widefleet CLI as the current user. Use it when the CLI reports that no session is stored, for example in a new sandbox. Returns a shell command with a one-time code that expires after two minutes.",
          inputSchema: {},
          annotations: {
            readOnlyHint: false,
            destructiveHint: false,
            idempotentHint: false,
            openWorldHint: false,
          },
        },
        async () =>
          result(await createMcpCliLogin(environment, credential.token, credential.resource)),
      );
      server.registerTool(
        "browser_login",
        {
          description:
            "Sign in a browser you control to one app or preview as the current user, to check its pages and behavior. Pass the address to open. Returns a link that works once and expires after two minutes; open it in that browser. The session covers only that app and ends with the user's company sign-in; when the app shows its sign-in page again, call browser_login for a new link.",
          inputSchema: { url: z.url().max(4096) },
          annotations: {
            readOnlyHint: false,
            destructiveHint: false,
            idempotentHint: false,
            openWorldHint: false,
          },
        },
        async ({ url }) =>
          result(
            await createMcpBrowserLogin(environment, credential.token, credential.resource, url),
          ),
      );

      instrumentAnalytics?.(server);

      return server;
    },
    { maxRequestBodySize: 1024 * 1024 },
  ).fetch(request);
};
