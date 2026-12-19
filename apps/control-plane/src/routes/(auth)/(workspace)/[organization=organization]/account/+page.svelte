<script lang="ts">
  import { page } from "$app/state";
  import {
    disconnectAssistantConnection,
    getAssistantConnections,
    getCompanyAccount,
  } from "#lib/account.remote";
  import { failureMessage } from "#lib/sso-setup.svelte";
  import { toast } from "@platform/ui/sonner";
  import Plus from "@lucide/svelte/icons/plus";
  import { authClient } from "#lib/auth-client";
  import Passkeys from "#shadcn/components/Passkeys.svelte";
  import PageHeading from "#shadcn/components/PageHeading.svelte";
  import Feedback from "#shadcn/components/Feedback.svelte";
  import { Button } from "@platform/ui/button";
  import { getWorkspaceContext } from "#lib/workspace-context";

  const workspace = getWorkspaceContext();

  const account = $derived(await getCompanyAccount({ organizationId: workspace.organizationId }));

  const connections = $derived(
    getAssistantConnections({ organizationId: workspace.organizationId }),
  );

  // Assistants name themselves when they register, possibly with nothing but spaces.
  const assistantName = (client: string | null) => client?.trim() || "Unnamed assistant";

  const dates = new Intl.DateTimeFormat("en-GB", { dateStyle: "medium", timeStyle: "short" });

  let disconnecting = $state<string | null>(null);

  const disconnect = async (connection: { id: string; client: string | null }) => {
    disconnecting = connection.id;

    try {
      await disconnectAssistantConnection({
        organizationId: workspace.organizationId,
        id: connection.id,
      });
    } catch (cause) {
      toast.error(`Could not disconnect ${connection.client ?? "the assistant"}.`, {
        description: failureMessage(cause, "Try again."),
      });
    } finally {
      disconnecting = null;
    }
  };

  let busy = $state(false);

  let message = $state("");

  const signIn = async () => {
    if (!account.provider) return;
    busy = true;
    message = "";

    try {
      const input = {
        providerId: account.provider,
        callbackURL: workspace.path("/account"),
        errorCallbackURL: workspace.path("/account?error=sso"),
      };

      const result = await authClient.signIn.sso(input);

      if (result.error) {
        message = "Could not start company sign-in.";
        busy = false;
      }
    } catch {
      message = "Could not start company sign-in. Check your connection.";
      busy = false;
    }
  };
</script>

<svelte:head><title>Your account · Widefleet</title></svelte:head>
<div class="max-w-xl space-y-6">
  <PageHeading
    title="Your account"
    description="Manage your sign-in for the selected organization."
  />
  {#if message || page.url.searchParams.has("error")}
    <Feedback kind="error"
      >{message ||
        "Company sign-in failed. Try again or contact your organization administrator."}</Feedback
    >
  {/if}
  <section class="space-y-4 rounded-xl border p-5">
    <h2 class="font-medium">Company account</h2>
    {#if account.provider}
      <p class="text-muted-foreground text-sm">{account.label}</p>
      {#if account.tested}
        <Feedback kind="success">You are signed in with your company account.</Feedback>
      {:else if account.linked}
        <p class="text-muted-foreground text-sm">
          Your company account is linked. You can use it to sign in to this organization.
        </p>
        <Button disabled={busy} onclick={() => signIn()}>Use company sign-in</Button>
      {:else}
        <p class="text-muted-foreground text-sm">
          Sign in with your company account. Verified company email addresses keep their existing
          memberships.
        </p>
        <Button disabled={busy} onclick={() => signIn()}>Use company sign-in</Button>
      {/if}
    {:else}
      <p class="text-muted-foreground text-sm">
        Your organization has not configured company sign-in.
      </p>
    {/if}
  </section>
  {#if account.personalSignIn}<Passkeys />{/if}
  <section aria-labelledby="assistants-heading" class="space-y-4 rounded-xl border p-5">
    <div class="flex items-center justify-between gap-4">
      <h2 id="assistants-heading" class="font-medium">AI assistants</h2>
      <Button href={workspace.path("/assistant")} variant="outline" size="sm"
        ><Plus />Connect</Button
      >
    </div>
    <svelte:boundary>
      {@const listed = await connections}
      {#if listed.length}
        <ul class="divide-y">
          {#each listed as connection (connection.id)}
            {@const name = assistantName(connection.client)}
            <!-- Same-named assistants differ by the ID the CLI lists. -->
            {@const shared = listed.some(
              (other) => other.id !== connection.id && assistantName(other.client) === name,
            )}
            <li class="flex items-center justify-between gap-4 py-3 first:pt-0 last:pb-0">
              <div class="min-w-0">
                <p class="text-sm font-medium wrap-anywhere">{name}</p>
                <p class="text-muted-foreground text-xs">
                  Connected {dates.format(new Date(connection.connectedAt))}{#if shared}{" "}· ID
                    <span class="font-mono">{connection.id}</span>{/if}
                </p>
              </div>
              <Button
                variant="outline"
                size="sm"
                disabled={disconnecting !== null}
                onclick={() => disconnect(connection)}
                >Disconnect<span class="sr-only">
                  {name}{shared ? ` ${connection.id}` : ""}</span
                ></Button
              >
            </li>
          {/each}
        </ul>
      {:else}
        <p class="text-muted-foreground text-sm">
          Connect the AI assistant you use, so it can work with the apps of this organization.
        </p>
      {/if}
      {#snippet failed(_, reset)}
        <div class="flex items-center justify-between gap-4">
          <p class="text-muted-foreground text-sm">Your AI assistants could not be loaded.</p>
          <Button
            variant="outline"
            size="sm"
            onclick={async () => {
              await connections.refresh();
              reset();
            }}>Try again</Button
          >
        </div>
      {/snippet}
    </svelte:boundary>
  </section>
</div>
