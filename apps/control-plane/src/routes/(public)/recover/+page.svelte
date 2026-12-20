<script lang="ts">
  import AuthLayout from "@platform/ui/auth-layout";
  import { Button } from "@platform/ui/button";
  import { goto } from "$app/navigation";
  import { onMount } from "svelte";
  import { authClient } from "#lib/auth-client";
  import type { PageProps } from "./$types";

  let { data }: PageProps = $props();

  let message = $state("Checking recovery access …");

  let ready = $state(false);

  let busy = $state(false);

  const replacePasskey = async () => {
    busy = true;

    try {
      const result = await authClient.passkey.addPasskey({ createSession: true });

      if (!result.error) {
        location.replace("/");

        return;
      }

      message =
        result.error.status === 401
          ? "Recovery access expired. Generate a new link on the server."
          : "Passkey setup did not finish. Try again.";
    } catch {
      message = "Could not reach Widefleet. Check your connection and try again.";
    } finally {
      busy = false;
    }
  };

  onMount(() => {
    const token = new URLSearchParams(window.location.hash.slice(1)).get("token");
    window.history.replaceState(null, "", window.location.pathname);

    if (!token) {
      message = "This recovery link is incomplete.";

      return;
    }

    void authClient.oneTimeToken
      .verify({ token })
      .then(async (result) => {
        if (result.error)
          message =
            "This link has expired or has already been used. Generate a new link on the server.";
        else if (data.passkey) {
          ready = true;
          message =
            "Create a new passkey to sign in. You can remove the lost passkey under Account.";
        } else await goto(data.destination, { invalidateAll: true });
      })
      .catch(() => {
        message = "Recovery access is temporarily unavailable.";
      });
  });
</script>

<svelte:head
  ><title>Recovery · Widefleet</title><meta name="referrer" content="no-referrer" /></svelte:head
>
<AuthLayout
  ><p class="text-primary mb-3 text-xs font-medium">RECOVERY</p>
  <h1 class="text-2xl font-semibold tracking-tight">Restore administrator access</h1>
  <p role="status" class="text-muted-foreground mt-4 text-sm leading-6">{message}</p>
  {#if ready}
    <Button class="mt-6 w-full" onclick={replacePasskey} disabled={busy}>
      {busy ? "Creating passkey…" : "Create new passkey"}
    </Button>
    <Button href={data.destination} variant="link" class="mt-2 w-full"
      >Company sign-in settings</Button
    >
  {:else}
    <Button href="/sign-in" variant="outline" class="mt-6">Back to sign-in</Button>
  {/if}
</AuthLayout>
