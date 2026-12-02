import type { AppUser } from "./lib/server/identity.ts";

declare global {
  /** A person in the organization's directory, under the ID apps receive as `user.id`. */
  interface WidefleetPerson {
    id: string;
    name: string;
    email: string | null;
    jobTitle: string | null;
    department: string | null;
    /** A path on the app's own host; it answers 404 while there is no picture to show. */
    picture: string;
  }

  /** The organization's people, injected into every deployed app. */
  interface WidefleetDirectory {
    searchPeople(input?: {
      query?: string;
      limit?: number;
      cursor?: string;
    }): Promise<{ people: WidefleetPerson[]; cursor: string | null }>;
    getPeople(input: { ids: string[] }): Promise<{ people: WidefleetPerson[] }>;
  }

  namespace App {
    interface Locals {
      user: AppUser;
      requestId: string;
      errorReported?: boolean;
    }

    interface Platform {
      env: Cloudflare.Env & {
        WIDEFLEET_DEPLOYMENT_ID?: string;
        WIDEFLEET_DIRECTORY: WidefleetDirectory;
      };
    }
  }
}
