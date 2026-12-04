import { EncryptJWT, base64url, jwtDecrypt } from "jose";
import { z } from "zod";
import { sessionVersion, type AuthConfiguration } from "./configuration.ts";
import { proxyIdentity } from "./identity.ts";

// An identity the proxy verified once, sealed into cookies the browser returns until the
// identity expires. Embedded and browser-login sessions use it; regular sign-ins keep
// Better Auth's session and refresh credential instead.

// Like regular sessions, a value above Safari's ~4 KB per-cookie floor spans
// numbered cookies, so identities with many groups still fit.
const maxCookieValue = 3_800;

const maxCookieChunks = 20;

const sealed = z.object({ identity: proxyIdentity, version: z.string() });

export class SessionTooLarge extends Error {}

const sessionKey = async (configuration: AuthConfiguration, purpose: string) => {
  const secret = await crypto.subtle.importKey(
    "raw",
    new Uint8Array(base64url.decode(configuration.cookieSecret)),
    "HKDF",
    false,
    ["deriveBits"],
  );

  return new Uint8Array(
    await crypto.subtle.deriveBits(
      {
        name: "HKDF",
        hash: "SHA-256",
        salt: new Uint8Array(),
        info: new TextEncoder().encode(purpose),
      },
      secret,
      256,
    ),
  );
};

const requestCookies = (headers: Headers) =>
  (headers.get("cookie") ?? "").split(";").map((cookie) => {
    const separator = cookie.indexOf("=");

    return separator < 0
      ? { name: cookie.trim(), value: "" }
      : { name: cookie.slice(0, separator).trim(), value: cookie.slice(separator + 1).trim() };
  });

const sessionPart = (name: string, candidate: string) =>
  candidate === name ||
  (candidate.startsWith(`${name}.`) &&
    /^(?:0|[1-9][0-9]?)$/.test(candidate.slice(name.length + 1)));

const sessionValue = (headers: Headers, name: string) => {
  const cookies = requestCookies(headers);

  const single = (candidate: string) => {
    const matches = cookies.filter((cookie) => cookie.name === candidate);

    return matches.length === 1 ? matches[0]?.value : undefined;
  };

  const whole = single(name);

  if (whole) return whole;
  const parts: string[] = [];

  for (let index = 0; index < maxCookieChunks; index++) {
    const part = single(`${name}.${index}`);

    if (!part) break;
    parts.push(part);
  }

  return parts.length ? parts.join("") : undefined;
};

/** Where a sealed session lives: its cookie name, key purpose, binding and attributes. */
export interface SessionCookie {
  name: string;
  purpose: string;
  issuer: string;
  audience: string;
  attributes: (maxAge: number) => string;
}

/** Expires every part of the session the request carries, and the unnumbered name. */
export const clearSession = (cookie: SessionCookie, headers: Headers) =>
  [
    ...new Set([
      cookie.name,
      ...requestCookies(headers)
        .map((candidate) => candidate.name)
        .filter((candidate) => sessionPart(cookie.name, candidate)),
    ]),
  ].map((part) => `${part}=; ${cookie.attributes(0)}`);

/** The cookies that carry the identity until it expires. */
export const sealSession = async (
  configuration: AuthConfiguration,
  cookie: SessionCookie,
  identity: z.infer<typeof proxyIdentity>,
  expiresAt: number,
  headers: Headers,
) => {
  const value = await new EncryptJWT({
    identity,
    version: await sessionVersion(configuration),
  })
    .setProtectedHeader({ alg: "dir", enc: "A256GCM" })
    .setIssuer(cookie.issuer)
    .setAudience(cookie.audience)
    .setIssuedAt()
    .setExpirationTime(Math.floor(expiresAt / 1000))
    .encrypt(await sessionKey(configuration, cookie.purpose));

  const count = Math.ceil(value.length / maxCookieValue);

  if (count > maxCookieChunks) throw new SessionTooLarge();

  const parts =
    count === 1
      ? [{ name: cookie.name, value }]
      : Array.from({ length: count }, (_, index) => ({
          name: `${cookie.name}.${index}`,
          value: value.slice(index * maxCookieValue, (index + 1) * maxCookieValue),
        }));

  const attributes = cookie.attributes(Math.floor((expiresAt - Date.now()) / 1000));
  const written = new Set(parts.map((part) => part.name));

  return [
    ...parts.map((part) => `${part.name}=${part.value}; ${attributes}`),
    // A shorter session must not leave chunks of the previous one behind.
    ...requestCookies(headers)
      .map((candidate) => candidate.name)
      .filter((candidate) => sessionPart(cookie.name, candidate) && !written.has(candidate))
      .map((stale) => `${stale}=; ${cookie.attributes(0)}`),
  ];
};

/** The identity the request's session carries, while it is current. */
export const openSession = async (
  configuration: AuthConfiguration,
  cookie: SessionCookie,
  headers: Headers,
) => {
  const value = sessionValue(headers, cookie.name);

  if (!value) return null;

  try {
    const { payload } = await jwtDecrypt(value, await sessionKey(configuration, cookie.purpose), {
      issuer: cookie.issuer,
      audience: cookie.audience,
      keyManagementAlgorithms: ["dir"],
      contentEncryptionAlgorithms: ["A256GCM"],
    });

    const session = sealed.parse(payload);

    // Changing the identity provider or client invalidates these sessions too.
    return session.version === (await sessionVersion(configuration)) ? session.identity : null;
  } catch {
    return null;
  }
};
