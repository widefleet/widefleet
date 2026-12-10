// The bindings Widefleet adds to every deployed app, which wrangler.jsonc never declares.
// Generated from the Widefleet app runtime; refresh it with `widefleet types`.

declare global {
  /** A person in the organization's directory, under the ID apps receive as the user's `id`. */
  interface WidefleetPerson {
    id: string;
    name: string;
    email: string | null;
    jobTitle: string | null;
    department: string | null;
    /** A path on the app's own host; it answers 404 while there is no picture to show. */
    picture: string;
    /** The person fields administrators set up, by their names. */
    fields: Record<string, string | null>;
  }

  /** A group of the organization, under the ID apps receive in the user's `groups`. */
  interface WidefleetGroup {
    id: string;
    name: string;
    description: string | null;
    source: string;
  }

  /** The organization's people and groups. Unknown IDs are left out of lookups. */
  interface WidefleetDirectory {
    /** People whose name or email address matches `query`, or everyone, a page at a time. */
    searchPeople(input?: {
      query?: string;
      limit?: number;
      /** The `cursor` of the previous page, with the same query. */
      cursor?: string;
    }): Promise<{ people: WidefleetPerson[]; cursor: string | null }>;
    getPeople(input: { ids: string[] }): Promise<{ people: WidefleetPerson[] }>;
    /** Groups whose name matches `query`, or all groups, a page at a time. */
    searchGroups(input?: {
      query?: string;
      limit?: number;
      /** The `cursor` of the previous page, with the same query. */
      cursor?: string;
    }): Promise<{ groups: WidefleetGroup[]; cursor: string | null }>;
    getGroups(input: { ids: string[] }): Promise<{ groups: WidefleetGroup[] }>;
    /** The people in a group, a page at a time. An unknown group has none. */
    getGroupMembers(input: {
      id: string;
      limit?: number;
      /** The `cursor` of the previous page of the same group. */
      cursor?: string;
    }): Promise<{ people: WidefleetPerson[]; cursor: string | null }>;
  }

  /** Short-lived tokens that prove to another API which app is calling. */
  interface WidefleetIdentity {
    getToken(audience: string): Promise<{ token: string; expiresAt: number }>;
  }

  /** The app's secrets, set with `widefleet secret`. A missing secret rejects. */
  interface WidefleetSecrets {
    get(name: string): Promise<string>;
  }

  type WidefleetKeyData = string | Uint8Array<ArrayBuffer>;

  /** Keys that only this app can use, named by the app. */
  interface WidefleetKeys {
    encrypt(
      name: string,
      data: WidefleetKeyData,
      additionalData?: WidefleetKeyData,
    ): Promise<string>;
    decrypt(
      name: string,
      ciphertext: string,
      additionalData?: WidefleetKeyData,
    ): Promise<Uint8Array<ArrayBuffer>>;
    sign(name: string, data: WidefleetKeyData): Promise<string>;
    verify(name: string, data: WidefleetKeyData, signature: string): Promise<boolean>;
  }

  type WidefleetOAuthRequest =
    | { action: "configuration"; client: string }
    | {
        action: "authorize";
        client: string;
        scopes: string[];
        state: string;
        codeVerifier: string;
      }
    | { action: "exchange"; client: string; ticket: string; code: string; codeVerifier: string }
    | { action: "refresh"; client: string; refreshToken: string }
    | { action: "revoke"; client: string; token: string };

  interface WidefleetOAuthTokens {
    accessToken: string;
    refreshToken: string | undefined;
    idToken: string | undefined;
    accessTokenExpiresAt: Date | undefined;
    refreshTokenExpiresAt: Date | undefined;
    scopes: string[];
    tokenType: string;
  }

  /** The installation's managed OAuth clients, for connecting people's own accounts. */
  interface WidefleetOAuth {
    request(
      input: WidefleetOAuthRequest,
    ): Promise<
      | { clientId: string; scopes: string[] }
      | { url: string }
      | WidefleetOAuthTokens
      | { revoked: boolean }
      | null
    >;
  }

  /** The signed-in person behind a request or a call to the app's API. */
  interface WidefleetCaller {
    /** The person's ID, as the user's `id` in the app's pages and in WIDEFLEET_DIRECTORY. */
    id: string;
    name: string;
    /** The sign-in that verified the person. */
    issuer: string;
    /** The same value as `id`, kept for apps that read it. */
    subject: string;
  }

  /** The app whose binding called the app's API. */
  interface WidefleetCallerApp {
    /** The app's ID, which stays the same across deployments. */
    id: string;
    /** The app's origin, such as https://app.example.com. */
    origin: string;
  }

  /** A JSON value, such as the `requestState` a method returns with its questions. */
  type WidefleetJson =
    | string
    | number
    | boolean
    | null
    | WidefleetJson[]
    | { [key: string]: WidefleetJson };

  /** The person's answer to one of a method's questions. */
  type WidefleetInputResponse =
    | { action: "accept"; content: Record<string, string | number | boolean> }
    | { action: "decline" }
    | { action: "cancel" };

  /**
   * `this.ctx.props` of the app's WorkerEntrypoint classes and handlers. `caller` is null
   * without a person, such as in scheduled and queue events. `callerApp` is the app whose
   * binding made the call, and null for page requests, MCP calls and background events.
   * `input` is set when Widefleet calls a method again with the answers to the questions it
   * returned, together with its `requestState`.
   */
  interface WidefleetProps<State = WidefleetJson> {
    caller: WidefleetCaller | null;
    callerApp: WidefleetCallerApp | null;
    input?: { inputResponses: Record<string, WidefleetInputResponse>; requestState: State };
  }

  /** A schedule app code created; `person` is who it works for, if anyone. */
  interface WidefleetSchedule<PARAMS = unknown> {
    id: string;
    cron: string;
    params?: PARAMS;
    person: { id: string; name: string } | null;
    /** The next occurrence, as an ISO timestamp. */
    next: string;
  }

  /**
   * Widefleet adds schedules app code creates to every Workflow binding. A schedule a person's
   * call creates works for that person; Widefleet asks them first. `approval_required` means
   * nobody could be asked.
   */
  interface Workflow<PARAMS = unknown> {
    schedule(
      cron: string,
      options?: { id?: string; params?: PARAMS },
    ): Promise<
      | { status: "scheduled"; schedule: WidefleetSchedule<PARAMS> }
      | { status: "declined" }
      | { status: "approval_required" }
    >;
    listSchedules(): Promise<WidefleetSchedule<PARAMS>[]>;
    cancelSchedule(id: string): Promise<{ cancelled: boolean }>;
  }

  /** The bindings an app's `env` receives from Widefleet, on top of those in wrangler.jsonc. */
  interface WidefleetEnv {
    WIDEFLEET_DIRECTORY: WidefleetDirectory;
    WIDEFLEET_IDENTITY: WidefleetIdentity;
    WIDEFLEET_SECRETS: WidefleetSecrets;
    WIDEFLEET_KEYS: WidefleetKeys;
    /** Present when the installation offers managed OAuth. */
    WIDEFLEET_OAUTH?: WidefleetOAuth;
    /** The deployment serving this request. */
    WIDEFLEET_DEPLOYMENT_ID: string;
    /** The app's origin, such as https://app.example.com. */
    WIDEFLEET_ORIGIN: string;
  }
}

export {};

// `env` from cloudflare:workers, and every Worker typed with Cloudflare.Env, gets them.
declare global {
  namespace Cloudflare {
    interface Env extends WidefleetEnv {}
  }
}

export {};
