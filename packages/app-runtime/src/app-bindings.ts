import { env } from "cloudflare:workers";
import { config } from "./config.ts";
import { appProxy } from "./app-rpc.ts";
import { currentAppCaller, currentAppService } from "./app-context.ts";
import type { AppOAuth } from "./app-oauth.ts";
import type { OAuthRequest } from "./oauth-protocol.ts";
import { platformBindings } from "./platform-bindings.ts";

platformBindings.define(
  "WIDEFLEET_OAUTH",
  {
    async request(input: OAuthRequest) {
      // SAFETY: The trusted loader binds this service to the current app and organization.
      const binding = (env as Record<string, AppOAuth>)["WIDEFLEET_OAUTH_SERVICE"];

      if (!binding) {
        if (input.action === "configuration") return null;
        throw new Error("Managed OAuth is not configured");
      }

      return binding.request(input, currentAppCaller());
    },
  },
  "WIDEFLEET_OAUTH_SERVICE",
);

for (const name of config.capabilities ?? [])
  platformBindings.define(
    name,
    appProxy(
      (method, args) => currentAppService(name).invoke(method, args, currentAppCaller()),
      (request) => {
        const headers = new Headers(request.headers);
        const proof = currentAppCaller();
        headers.delete("x-widefleet-app-caller");

        if (proof) headers.set("x-widefleet-app-caller", proof);

        return currentAppService(name).fetch(new Request(request, { headers }));
      },
    ),
  );
