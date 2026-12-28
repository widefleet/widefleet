<script lang="ts">
  import { onMount, tick } from "svelte";
  import { z } from "zod";
  import { Button } from "@platform/ui/button";
  import { Input } from "@platform/ui/input";
  import ArrowLeft from "@lucide/svelte/icons/arrow-left";
  import Search from "@lucide/svelte/icons/search";
  import HomeCard from "#shadcn/components/HomeCard.svelte";
  import PageHeading from "#shadcn/components/PageHeading.svelte";
  import { allowedHost, homeCatalog, matchesApp } from "#lib/home-catalog";
  import type { PageProps } from "./$types";

  let { data, params }: PageProps = $props();

  const base = $derived(`/organizations/${params.organizationId}/embed`);

  type Catalog = z.infer<typeof homeCatalog>;

  let catalog = $state<Catalog>();

  let selected = $state<Catalog["apps"][number]>();

  let frame = $state<HTMLIFrameElement>();

  let search = $state("");

  let failure = $state("");

  let waiting = false;

  let timeout: ReturnType<typeof setTimeout>;

  const matches = $derived(catalog?.apps.filter((app) => matchesApp(app, search)) ?? []);

  const request = z.object({
    type: z.literal("widefleet:host-token-request"),
    version: z.literal(1),
  });

  const reply = z.object({
    type: z.literal("widefleet:host-token"),
    version: z.literal(1),
    token: z.string().optional(),
    error: z.string().optional(),
  });

  function askHost() {
    if (waiting) return;
    waiting = true;
    timeout = setTimeout(() => {
      waiting = false;

      if (selected)
        frame?.contentWindow?.postMessage(
          { type: "widefleet:host-token", version: 1, error: "unavailable" },
          data.authOrigin,
        );
      else failure = "Your host did not respond. Open this page from your company portal.";
    }, 15000);
    window.parent.postMessage({ type: "widefleet:host-token-request", version: 1 }, "*");
  }

  async function receive(event: MessageEvent) {
    if (
      selected &&
      event.source === frame?.contentWindow &&
      event.origin === data.authOrigin &&
      request.safeParse(event.data).success
    ) {
      askHost();

      return;
    }

    if (!waiting || event.source !== window.parent || !allowedHost(event.origin, data.origins))
      return;
    const message = reply.safeParse(event.data);

    if (!message.success) return;
    clearTimeout(timeout);
    waiting = false;

    if (selected) {
      frame?.contentWindow?.postMessage(message.data, data.authOrigin);

      return;
    }

    if (!message.data.token) {
      failure = "Could not sign in with your company account.";

      return;
    }

    try {
      const signedIn = await fetch(base + "/catalog", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ token: message.data.token }),
      });

      if (!signedIn.ok) {
        failure =
          signedIn.status === 403
            ? "Sign in to your Widefleet workspace to check your access."
            : "Could not sign in with your company account.";

        return;
      }

      const result = await fetch(base + "/catalog");

      if (!result.ok) {
        failure =
          result.status === 401
            ? "Your browser could not save the embedded session."
            : "Could not load your apps.";

        return;
      }

      catalog = homeCatalog.parse(await result.json());
    } catch {
      failure = "Could not load your apps.";
    }
  }

  onMount(() => {
    if (window.parent === window) {
      failure = "Open this page from your company portal.";

      return;
    }

    window.addEventListener("message", receive);
    askHost();

    return () => {
      clearTimeout(timeout);
      window.removeEventListener("message", receive);
    };
  });

  async function back() {
    const id = selected?.id;
    clearTimeout(timeout);
    waiting = false;
    selected = undefined;
    await tick();
    document
      .getElementById("app-" + id)
      ?.querySelector("button")
      ?.focus();
  }
</script>

<svelte:head><title>{selected?.displayName ?? "Apps"} · Widefleet</title></svelte:head>
{#if selected}
  <div class="flex h-dvh flex-col">
    <div class="flex items-center gap-3 border-b px-3 py-2">
      <Button size="sm" variant="ghost" onclick={back}><ArrowLeft />Apps</Button>
      <span class="truncate text-sm font-medium">{selected.displayName}</span>
    </div>
    <iframe
      title={selected.displayName}
      class="min-h-0 w-full flex-1 border-0"
      bind:this={frame}
      src={selected.url}
    ></iframe>
  </div>
{:else}
  <main class="mx-auto max-w-6xl p-4 sm:p-8">
    {#if failure}
      <p role="alert" class="mb-4 text-sm">{failure}</p>
      {#if window.parent !== window}<Button variant="outline" onclick={() => location.reload()}
          >Try again</Button
        >{/if}
    {:else if catalog}
      <PageHeading title={catalog.name}>
        <div class="relative w-full sm:w-64">
          <Search
            class="text-muted-foreground pointer-events-none absolute top-2.5 left-2.5 size-4"
          />
          <Input
            type="search"
            aria-label="Search apps"
            placeholder="Search apps …"
            maxlength={200}
            bind:value={search}
            class="pl-8"
          />
        </div>
      </PageHeading>
      {#if matches.length}
        <ul class="mt-6 grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
          {#each matches as app (app.id)}
            <HomeCard {app} icon={base + "/icons/" + app.id} open={() => (selected = app)} />
          {/each}
        </ul>
      {:else}
        <p class="text-muted-foreground mt-8 text-sm">
          {search.trim() ? "No matching apps" : "No apps are available for your account."}
        </p>
      {/if}
    {:else}
      <p role="status" class="text-muted-foreground text-sm">Loading apps…</p>
    {/if}
  </main>
{/if}
