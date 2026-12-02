declare const __WIDEFLEET_BUILD_ID__: string;

declare namespace Cloudflare {
  /** A person in the organization's directory, under the ID apps receive as `user.id`. */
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

  /** A group of the organization, under the ID apps receive in `user.groups`. */
  interface WidefleetGroup {
    id: string;
    name: string;
    description: string | null;
    source: string;
  }

  /** The organization's people and groups, injected into every deployed app. */
  interface WidefleetDirectory {
    searchPeople(input?: {
      query?: string;
      limit?: number;
      cursor?: string;
    }): Promise<{ people: WidefleetPerson[]; cursor: string | null }>;
    getPeople(input: { ids: string[] }): Promise<{ people: WidefleetPerson[] }>;
    searchGroups(input?: {
      query?: string;
      limit?: number;
      cursor?: string;
    }): Promise<{ groups: WidefleetGroup[]; cursor: string | null }>;
    getGroups(input: { ids: string[] }): Promise<{ groups: WidefleetGroup[] }>;
    /** The people in a group, a page at a time. An unknown group has none. */
    getGroupMembers(input: {
      id: string;
      limit?: number;
      cursor?: string;
    }): Promise<{ people: WidefleetPerson[]; cursor: string | null }>;
  }

  interface Env {
    WIDEFLEET_DEPLOYMENT_ID?: string;
    WIDEFLEET_DIRECTORY: WidefleetDirectory;
  }
}
