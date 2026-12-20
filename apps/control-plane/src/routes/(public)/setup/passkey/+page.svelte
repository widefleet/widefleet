<script lang="ts">
  import CreatePasskey from "#shadcn/components/CreatePasskey.svelte";
  import AuthLayout from "@platform/ui/auth-layout";
  import { Button } from "@platform/ui/button";
  import { onMount } from "svelte";
  import { replaceState } from "$app/navigation";

  let token = $state<string | null>();

  function readSetupLink() {
    token = new URLSearchParams(location.hash.slice(1)).get("token");
    replaceState(location.pathname, {});
  }

  onMount(readSetupLink);
</script>

<svelte:window onhashchange={readSetupLink} />

<svelte:head>
  <title>Set up Widefleet</title>
  <meta name="referrer" content="no-referrer" />
</svelte:head>
<AuthLayout>
  <h1 class="text-2xl font-semibold tracking-tight">Set up your owner account</h1>
  <p class="text-muted-foreground mt-4 text-sm leading-6">
    Create a passkey to sign in to Widefleet with your fingerprint, face or device PIN.
  </p>
  {#if token}
    <CreatePasskey setupToken={token} />
  {:else if token !== undefined}
    <p role="alert" class="text-destructive mt-4 text-sm">
      Open the full setup link from your installation.
    </p>
  {/if}
  <Button href="/sign-in" variant="link" class="mt-2 w-full">Back to sign-in</Button>
</AuthLayout>
