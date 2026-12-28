import { appCaller, organizationIdentifier } from "@platform/contracts";
import { z } from "zod";

const assertion = z.strictObject({
  purpose: z.literal("widefleet-app-caller/v1"),
  appId: z.uuid(),
  organizationId: organizationIdentifier,
  caller: appCaller,
  expiresAt: z.number().int(),
  // The agent's MCP run that started the call, which receives its questions. Absent for
  // calls a person makes from an app's page, whose questions appear on that page.
  run: z.uuid().optional(),
  // Set for the steps of a Workflow instance a person started: they act for that person for a
  // day, and once that ends their calls run without a person, like other background work.
  workflow: z.literal(true).optional(),
});

type Delegation = Pick<z.infer<typeof assertion>, "run" | "workflow">;

// What app code receives as `ctx.props.caller`: the verified caller with `id`, the person's ID
// as the app's pages and the directory name it. `subject` keeps the same value for older apps.
export const callerProps = (caller: z.infer<typeof appCaller>) => ({
  ...caller,
  id: caller.subject,
});

export type CallerProps = ReturnType<typeof callerProps>;

// What a provider receives as `ctx.props.callerApp`: the app whose binding made the call.
export const callerAppProps = (id: string, origin: string) => ({ id, origin });

export type CallerAppProps = ReturnType<typeof callerAppProps>;

const encode = (bytes: Uint8Array) =>
  btoa(String.fromCharCode(...bytes))
    .replaceAll("+", "-")
    .replaceAll("/", "_")
    .replace(/=+$/, "");

const decode = (value: string) =>
  Uint8Array.from(atob(value.replaceAll("-", "+").replaceAll("_", "/")), (character) =>
    character.charCodeAt(0),
  );

const key = (secret: string) =>
  crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(z.string().min(32).parse(secret)),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign", "verify"],
  );

// The child isolate can carry this short-lived assertion but cannot change its
// principal or use it through another app's service grant. SSO cookies never enter it.
export const signAppCaller = async (
  secret: string,
  appId: string,
  organizationId: string,
  caller: z.infer<typeof appCaller>,
  expiresAt = Date.now() + 300_000,
  { run, workflow }: Delegation = {},
) => {
  const value = new TextEncoder().encode(
    JSON.stringify(
      assertion.parse({
        purpose: "widefleet-app-caller/v1",
        appId,
        organizationId,
        caller,
        expiresAt,
        ...(run && { run }),
        ...(workflow && { workflow }),
      }),
    ),
  );

  const signature = await crypto.subtle.sign("HMAC", await key(secret), value);

  return `${encode(value)}.${encode(new Uint8Array(signature))}`;
};

/** The verified assertion, including an expired one; `verifyAppCaller` also requires it current. */
export const readAppCaller = async (
  secret: string,
  appId: string,
  organizationId: string,
  proof: string,
) => {
  const [payload, signature] = z
    .tuple([z.string().min(1), z.string().min(1)])
    .parse(proof.split("."));

  const value = decode(payload);

  if (!(await crypto.subtle.verify("HMAC", await key(secret), decode(signature), value)))
    throw new Error("Invalid app caller");
  const result = assertion.parse(JSON.parse(new TextDecoder().decode(value)));

  if (result.appId !== appId || result.organizationId !== organizationId)
    throw new Error("App caller is expired or belongs to another app");

  return result;
};

export const verifyAppCaller = async (
  secret: string,
  appId: string,
  organizationId: string,
  proof: string,
) => {
  const result = await readAppCaller(secret, appId, organizationId, proof);

  if (result.expiresAt <= Date.now())
    throw new Error("App caller is expired or belongs to another app");

  return result;
};
