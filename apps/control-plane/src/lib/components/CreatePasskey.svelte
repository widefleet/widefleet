<script lang="ts">
  import { passkeyClient } from "@better-auth/passkey/client";
  import { createAuthClient } from "better-auth/client";
  import { authClient } from "#lib/auth-client";
  import { Button } from "@platform/ui/button";

  let { setupToken }: { setupToken?: string } = $props();

  let busy = $state(false);

  let message = $state("");

  async function register() {
    busy = true;
    message = "";

    try {
      // Only first setup needs a credential on both registration requests.
      // Recovery already has a short-lived session.
      const client = setupToken
        ? createAuthClient({
            plugins: [passkeyClient()],
            fetchOptions: { headers: { "x-widefleet-setup": setupToken } },
          })
        : authClient;

      const { error } = await client.passkey.addPasskey({ createSession: true });

      if (!error) location.replace("/");
      else if (error.status === 401)
        message = setupToken
          ? "This setup link is invalid or already used."
          : "Recovery access expired. Generate a new link on the server.";
      else if (setupToken && error.status === 403)
        message = "Sign out before using the setup link.";
      else message = "Passkey setup did not finish. Try again.";
    } catch {
      message = "Could not reach Widefleet. Check your connection and try again.";
    } finally {
      busy = false;
    }
  }
</script>

<Button class="mt-6 w-full" disabled={busy} onclick={register}>
  {busy ? "Creating passkey…" : setupToken ? "Create passkey" : "Create new passkey"}
</Button>
{#if message}<p role="alert" class="text-destructive mt-4 text-sm">{message}</p>{/if}
