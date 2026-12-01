import { WorkerEntrypoint } from "cloudflare:workers";
import { signAppDirectory } from "@platform/auth-proxy/app-directory";
import { decodeMcpLogin, mcpLoginKey } from "@platform/auth-proxy/mcp-login";
import { readAuthConfiguration } from "@platform/auth-proxy/worker";
import {
  groupLookup,
  groupLookupResult,
  groupMembers,
  groupSearch,
  groupSearchResult,
  peopleLookup,
  peopleLookupResult,
  peopleSearch,
  peopleSearchResult,
} from "@platform/contracts";
import {
  type AccessToken,
  createEntraDirectory,
  createGoogleDirectory,
  DirectoryError,
  unavailableReason,
} from "@platform/directory";
import { z } from "zod";
import { requireOrganizationAvailability } from "./availability.ts";
import { readApp } from "./catalog.ts";
import type { ParentEnvironment } from "./types.ts";

const failure = z.object({ message: z.string() });

// Graph and Google tokens of connected directories in this isolate, per organization and published
// configuration. Only finished tokens are shared, never a request still in flight.
const tokens = new Map<string, { revision: string; token: AccessToken }>();

type Body =
  | z.infer<typeof peopleSearch>
  | z.infer<typeof peopleLookup>
  | z.infer<typeof groupSearch>
  | z.infer<typeof groupLookup>
  | z.infer<typeof groupMembers>;

/**
 * `WIDEFLEET_DIRECTORY`: the people and groups of the app's organization. The runtime reads
 * a connected Entra or Google Workspace directory from Microsoft Graph or Google itself, with the connection the
 * organization's sign-in publication carries. Widefleet's own members and teams come from
 * the control plane, which is the identity provider of organizations signing in through
 * Widefleet; this entrypoint vouches for the app there with a statement the edge verifies.
 */
export class AppDirectory extends WorkerEntrypoint<
  ParentEnvironment,
  { appId: string; organizationId: string; hostname: string }
> {
  /** People whose name or email address matches `query`, or everyone, a page at a time. */
  async searchPeople(input: z.input<typeof peopleSearch> = {}) {
    const query = peopleSearch.parse(input);
    const connected = await this.#source();

    return peopleSearchResult.parse(
      connected
        ? await read(() => connected.people.search(query))
        : await this.#remote("/people", query),
    );
  }

  /** The people with these IDs, as apps receive them as user IDs; unknown IDs are left out. */
  async getPeople(input: z.input<typeof peopleLookup>) {
    const query = peopleLookup.parse(input);
    const connected = await this.#source();

    return peopleLookupResult.parse(
      connected
        ? await read(() => connected.people.lookup(query))
        : await this.#remote("/people/lookup", query),
    );
  }

  /** Groups whose name matches `query`, or all groups, a page at a time. */
  async searchGroups(input: z.input<typeof groupSearch> = {}) {
    const query = groupSearch.parse(input);
    const connected = await this.#source();

    return groupSearchResult.parse(
      connected
        ? await read(() => connected.groups.search(query))
        : await this.#remote("/groups", query),
    );
  }

  /** The groups with these IDs, as apps receive them in `groups`; unknown IDs are left out. */
  async getGroups(input: z.input<typeof groupLookup>) {
    const query = groupLookup.parse(input);
    const connected = await this.#source();

    return groupLookupResult.parse(
      connected
        ? await read(() => connected.groups.lookup(query))
        : await this.#remote("/groups/lookup", query),
    );
  }

  /**
   * The people in a group, a page at a time, as apps receive the group in its members' `groups`.
   * An unknown group has none.
   */
  async getGroupMembers(input: z.input<typeof groupMembers>) {
    const query = groupMembers.parse(input);
    const connected = await this.#source();

    return peopleSearchResult.parse(
      connected
        ? await read(() => connected.groups.members(query))
        : await this.#remote("/groups/members", query),
    );
  }

  // The connected directory, or null when Widefleet's members answer.
  async #source() {
    const { appId, organizationId, hostname } = this.ctx.props;
    await requireOrganizationAvailability(this.env, organizationId);

    const app = await readApp(this.env, `hosts/${hostname}.json`, { appId, organizationId });

    if (!app || app.appId !== appId || app.organizationId !== organizationId)
      throw new Error("The app is not available");

    const installed = await readAuthConfiguration(this.env, organizationId);

    if (!installed) throw new Error("The directory is not available yet");
    const { revision, configuration } = installed;
    const { directory, provider } = configuration;

    if (directory?.source === "members") return null;

    const options = {
      tokens: {
        read: () => {
          const cached = tokens.get(organizationId);

          return cached?.revision === revision ? cached.token : undefined;
        },
        write: (token: AccessToken | undefined) => {
          if (token) tokens.set(organizationId, { revision, token });
          // A token rejected under an older configuration leaves a newer one in place.
          else if (tokens.get(organizationId)?.revision === revision) tokens.delete(organizationId);
        },
      },
    };

    if (directory?.source === "entra" && provider.type === "entra")
      return createEntraDirectory(
        {
          authority: provider.authority,
          tenantId: provider.tenantId,
          label: provider.label,
          clientId: directory.clientId,
          clientSecret: directory.clientSecret,
          fields: directory.fields,
        },
        options,
      );

    if (directory?.source === "google" && provider.type === "google")
      return createGoogleDirectory(
        {
          label: provider.label,
          clientId: directory.clientId,
          clientSecret: directory.clientSecret,
          refreshToken: directory.refreshToken,
          account: directory.account,
          customerId: directory.customerId,
          fields: directory.fields,
        },
        options,
      );

    throw new Error(unavailableReason(provider.type));
  }

  async #remote(path: string, body: Body) {
    const { appId, organizationId } = this.ctx.props;

    // Every organization's sign-in publication names the control plane's address.
    const login = await this.env.AUTH_CONFIG.get(mcpLoginKey);

    if (!login) throw new Error("The directory is not available yet");
    const { platformUrl } = await decodeMcpLogin(this.env.WIDEFLEET_CONTROL_TOKEN, login);

    const response = await fetch(`${platformUrl}/api/v1/directory${path}`, {
      method: "POST",
      headers: {
        authorization: `Bearer ${await signAppDirectory(this.env.WIDEFLEET_CONTROL_TOKEN, { appId, organizationId })}`,
        "content-type": "application/json",
      },
      body: JSON.stringify(body),
      redirect: "manual",
      signal: AbortSignal.timeout(30_000),
    });

    if (!response.ok)
      throw new Error(
        failure.safeParse(await response.json().catch(() => null)).data?.message ??
          `The directory returned HTTP ${response.status}`,
      );

    return z.json().parse(await response.json());
  }
}

// Apps receive the directory's own explanation, as agents do, and never upstream details.
const read = async <T>(run: () => Promise<T>) => {
  try {
    return await run();
  } catch (cause) {
    throw new Error(
      cause instanceof DirectoryError
        ? cause.message
        : "The company directory could not be queried. Try again or ask an administrator to check the connection.",
    );
  }
};
