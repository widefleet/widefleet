import { WorkerEntrypoint } from "cloudflare:workers";
import { signAppDirectory } from "@platform/auth-proxy/app-directory";
import { decodeMcpLogin, mcpLoginKey } from "@platform/auth-proxy/mcp-login";
import {
  groupLookup,
  groupLookupResult,
  groupSearch,
  groupSearchResult,
  peopleLookup,
  peopleLookupResult,
  peopleSearch,
  peopleSearchResult,
} from "@platform/contracts";
import { z } from "zod";
import { requireOrganizationAvailability } from "./availability.ts";
import { servingApp } from "./hosts.ts";
import type { ParentEnvironment } from "./types.ts";

const failure = z.object({ message: z.string() });

/**
 * `WIDEFLEET_DIRECTORY`: the people and groups of the app's organization, from its company
 * directory, or its members and teams when apps sign in through Widefleet. The control plane answers; this
 * entrypoint vouches for the app with a statement the edge verifies.
 */
export class AppDirectory extends WorkerEntrypoint<
  ParentEnvironment,
  { appId: string; organizationId: string; hostname: string }
> {
  /** People whose name or email address matches `query`, or everyone, a page at a time. */
  async searchPeople(input: z.input<typeof peopleSearch> = {}) {
    return peopleSearchResult.parse(await this.#request("/people", peopleSearch.parse(input)));
  }

  /** The people with these IDs, as apps receive them as user IDs; unknown IDs are left out. */
  async getPeople(input: z.input<typeof peopleLookup>) {
    return peopleLookupResult.parse(
      await this.#request("/people/lookup", peopleLookup.parse(input)),
    );
  }

  /** Groups whose name matches `query`, or all groups, a page at a time. */
  async searchGroups(input: z.input<typeof groupSearch> = {}) {
    return groupSearchResult.parse(await this.#request("/groups", groupSearch.parse(input)));
  }

  /** The groups with these IDs, as apps receive them in `groups`; unknown IDs are left out. */
  async getGroups(ids: string[]) {
    return groupLookupResult.parse(
      await this.#request("/groups/lookup", groupLookup.parse({ ids })),
    ).groups;
  }

  async #request(
    path: string,
    body:
      | z.infer<typeof peopleSearch>
      | z.infer<typeof peopleLookup>
      | z.infer<typeof groupSearch>
      | z.infer<typeof groupLookup>,
  ) {
    const { appId, organizationId, hostname } = this.ctx.props;
    await requireOrganizationAvailability(this.env, organizationId);

    const app = await servingApp(this.env, hostname, { appId, organizationId });

    if (!app || app.appId !== appId || app.organizationId !== organizationId)
      throw new Error("The app is not available");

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
