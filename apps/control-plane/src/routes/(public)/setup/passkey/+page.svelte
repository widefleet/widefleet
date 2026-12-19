<script lang="ts">
  import { passkeyClient } from "@better-auth/passkey/client";
  import { createAuthClient } from "better-auth/client";
  import AuthLayout from "@platform/ui/auth-layout";
  import { Button } from "@platform/ui/button";
  import { onMount } from "svelte";
  import { replaceState } from "$app/navigation";

  let token = $state<string | null>(null);

  let busy = $state(false);

  let message = $state("");

  onMount(() => {
    token = new URLSearchParams(location.hash.slice(1)).get("token");
    replaceState(location.pathname, {});

    if (!token) message = "Open the full setup link from your installation.";
  });

  async function register() {
    if (!token || busy) return;
    busy = true;
    message = "Passkey setup did not finish. Try again.";

    try {
      const client = createAuthClient({
        plugins: [passkeyClient()],
        fetchOptions: { headers: { "x-widefleet-setup": token } },
      });

      const result = await client.passkey.addPasskey({ createSession: true });

      if (!result.error) {
        location.replace("/");

        return;
      }

      if (result.error.status === 401)
        message = "This setup link is invalid, expired or already used.";

      if (result.error.status === 403) message = "Sign out before using the setup link.";
    } catch {
      message = "Could not reach Widefleet. Check your connection and try again.";
    } finally {
      busy = false;
    }
  }
</script>

<svelte:head>
  <title>Set up Widefleet</title>
  <meta name="referrer" content="no-referrer" />
</svelte:head>
<AuthLayout>
  <h1 class="text-2xl font-semibold tracking-tight">Set up your owner account</h1>
  <p class="text-muted-foreground mt-4 text-sm leading-6">
    Create a passkey to sign in to Widefleet with your fingerprint, face or device PIN.
  </p>
  <Button class="mt-6 w-full" disabled={!token || busy} onclick={register}>
    {busy ? "Creating passkey…" : "Create passkey"}
  </Button>
  {#if message && !busy}<p role="alert" class="text-destructive mt-4 text-sm">{message}</p>{/if}
  <Button href="/sign-in" variant="link" class="mt-2 w-full">Back to sign-in</Button>
</AuthLayout>
