<script lang="ts">
  import type { Passkey } from "@better-auth/passkey";
  import { page } from "$app/state";
  import { authClient } from "#lib/auth-client";
  import { Button } from "@platform/ui/button";
  import { Input } from "@platform/ui/input";
  import { toast } from "@platform/ui/sonner";
  import Plus from "@lucide/svelte/icons/plus";
  import Fingerprint from "@lucide/svelte/icons/fingerprint-pattern";

  const passkeys = authClient.useListPasskeys();

  const dates = new Intl.DateTimeFormat(undefined, { dateStyle: "medium" });

  let busy = $state(false);

  let editing = $state<string | null>(null);

  let removing = $state<string | null>(null);

  let name = $state("");

  const change = async (
    action: () => Promise<{ error: { code?: string | undefined; status: number } | null }>,
  ) => {
    if (busy) return;
    busy = true;

    try {
      const { error } = await action();

      if (error) {
        if (error.code === "ERROR_AUTHENTICATOR_PREVIOUSLY_REGISTERED")
          toast.error("This device already has a passkey for your account.");
        else if (error.code === "LAST_PASSKEY")
          toast.error("Add another passkey before removing your only personal sign-in method.");
        else if (error.status === 401 || error.status === 403)
          toast.error("Sign in again before changing your passkeys.");
        else toast.error("Passkey change did not finish. Try again.");

        return;
      }

      editing = null;
      removing = null;
    } catch {
      toast.error("Could not save your passkeys. Check your connection.");
    } finally {
      busy = false;
    }
  };

  const hostname = (key: Passkey & { rpId?: string }) => key.rpId;

  const remove = async (id: string) => {
    const current = $passkeys.data?.filter((key) => hostname(key) === page.url.hostname);
    const lastKey = current?.length === 1 && current[0]?.id === id;
    const result = await authClient.passkey.deletePasskey({ id });

    if (!result.error && lastKey && authClient.isLastUsedLoginMethod("passkey"))
      authClient.clearLastUsedLoginMethod();

    return result;
  };
</script>

<section aria-labelledby="passkeys-heading" class="space-y-4 rounded-xl border p-5">
  <div class="flex items-center justify-between gap-4">
    <h2 id="passkeys-heading" class="font-medium">Passkeys</h2>
    <Button
      variant="outline"
      size="sm"
      disabled={busy}
      onclick={() => change(() => authClient.passkey.addPasskey())}
    >
      <Plus />Add passkey
    </Button>
  </div>
  <p class="text-muted-foreground text-sm">
    Sign in to Widefleet with your fingerprint, face, device PIN or security key.
  </p>
  {#if $passkeys.error}
    <Button variant="outline" size="sm" onclick={() => $passkeys.refetch()}
      >Retry loading passkeys</Button
    >
  {:else if $passkeys.data?.length}
    <ul class="divide-y">
      {#each $passkeys.data as key (key.id)}
        {@const label = key.name || "Passkey"}
        {@const site = hostname(key)}
        <li class="flex flex-wrap items-center gap-2 py-3 last:pb-0">
          {#if editing === key.id}
            <form
              class="flex w-full items-center gap-2"
              onsubmit={(event) => {
                event.preventDefault();
                if (name.trim())
                  void change(() =>
                    authClient.passkey.updatePasskey({ id: key.id, name: name.trim() }),
                  );
              }}
            >
              <Input aria-label="Passkey name" bind:value={name} maxlength={80} required />
              <Button size="sm" type="submit" disabled={busy || !name.trim()}>Save</Button>
              <Button size="sm" variant="ghost" disabled={busy} onclick={() => (editing = null)}
                >Cancel</Button
              >
            </form>
          {:else}
            <Fingerprint class="text-muted-foreground size-4" />
            <div class="min-w-0 flex-1">
              <p class="text-sm break-words">{label}</p>
              <p class="text-muted-foreground text-xs">
                {#if site && site !== page.url.hostname}
                  For {site} only
                {:else}
                  Added {dates.format(new Date(key.createdAt))}
                {/if}
              </p>
            </div>
            {#if removing === key.id}
              <Button
                size="sm"
                variant="destructive"
                disabled={busy}
                onclick={() => change(() => remove(key.id))}>Confirm removal</Button
              >
              <Button size="sm" variant="ghost" disabled={busy} onclick={() => (removing = null)}
                >Cancel</Button
              >
            {:else}
              <Button
                size="sm"
                variant="ghost"
                disabled={busy}
                onclick={() => {
                  name = label;
                  editing = key.id;
                  removing = null;
                }}>Rename</Button
              >
              <Button
                size="sm"
                variant="ghost"
                disabled={busy}
                onclick={() => {
                  removing = key.id;
                  editing = null;
                }}>Remove</Button
              >
            {/if}
          {/if}
        </li>
      {/each}
    </ul>
  {/if}
</section>
