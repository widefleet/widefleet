import type { AppUser } from "./lib/server/identity.ts";

declare global {
  namespace App {
    interface Error {
      /** Finds the error's report with `widefleet logs --query`. */
      reference?: string;
    }

    interface Locals {
      user: AppUser;
      requestId: string;
      errorReported?: boolean;
    }

    interface Platform {
      env: Cloudflare.Env & { WIDEFLEET_DEPLOYMENT_ID?: string };
    }
  }
}
