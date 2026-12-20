<script lang="ts">
  import CreatePasskey from "#shadcn/components/CreatePasskey.svelte";
  import AuthLayout from "@platform/ui/auth-layout";
  import { Button } from "@platform/ui/button";
  import { goto, replaceState } from "$app/navigation";
  import { onMount } from "svelte";
  import { authClient } from "#lib/auth-client";
  import type { PageProps } from "./$types";

  let { data }: PageProps = $props();

  let message = $state("Checking recovery access …");

  let ready = $state(false);

  onMount(() => {
    const token = new URLSearchParams(window.location.hash.slice(1)).get("token");
    replaceState(location.pathname, {});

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
    <CreatePasskey />
    <Button href={data.destination} variant="link" class="mt-2 w-full"
      >Company sign-in settings</Button
    >
  {:else}
    <Button href="/sign-in" variant="outline" class="mt-6">Back to sign-in</Button>
  {/if}
</AuthLayout>
