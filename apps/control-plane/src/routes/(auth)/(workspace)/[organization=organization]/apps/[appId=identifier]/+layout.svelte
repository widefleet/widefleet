<script lang="ts">
  import { page } from "$app/state";
  import { getAppDetails, getApps, getAppSource, watchApp } from "#lib/apps.remote";
  import { getAppConnections } from "#lib/connections.remote";
  import { getAppNetwork } from "#lib/network.remote";
  import { getAppSecrets, getAppServices, getServiceDescription } from "#lib/services.remote";
  import { getWorkflows, type manageWorkflow } from "#lib/workflows.remote";
  import { Button } from "@platform/ui/button";
  import ArrowLeft from "@lucide/svelte/icons/arrow-left";
  import ArrowUpRight from "@lucide/svelte/icons/arrow-up-right";
  import RefreshCw from "@lucide/svelte/icons/refresh-cw";
  import InlineText from "#shadcn/components/InlineText.svelte";
  import { getAppListing, renameApp, setAppDescription } from "#lib/catalog.remote";
  import { appDescriptionLength, appNameLength } from "@platform/contracts";
  import AppStatus from "#shadcn/components/AppStatus.svelte";
  import Feedback from "#shadcn/components/Feedback.svelte";
  import { onMount, untrack } from "svelte";
  import { setAppContext } from "#lib/app-context";
  import type { LayoutProps } from "./$types";
  import { getWorkspaceContext } from "#lib/workspace-context";

  const workspace = getWorkspaceContext();

  let { params, children }: LayoutProps = $props();

  const route = $derived({
    appId: params.appId,
    search: (page.url.searchParams.get("q") ?? "").trim().slice(0, 200),
  });

  const details = $derived(
    getAppDetails({
      organizationId: workspace.organizationId,
      appId: route.appId,
      search: route.search,
    }),
  );

  // The tab is the route segment after the app, such as `deployments` or `access`.
  const activeTab = $derived.by(() => {
    const segments = page.route.id?.split("/") ?? [];

    return segments[segments.indexOf("[appId=identifier]") + 1] ?? "overview";
  });

  let refreshing = $state(false);

  // A change that arrives during a refresh may come after the refresh read it.
  let changedDuringRefresh = false;

  const rollbackRequests = $state<Record<string, { requestId: string; pending: boolean }>>({});

  const workflowOperations = $state<Record<string, Awaited<ReturnType<typeof manageWorkflow>>>>({});

  const submitRollback = async ({ submit }: { submit: () => Promise<boolean> }) => {
    // Keep the submitted key until the rollback succeeds, so a retry is recognized as the same request.
    rollbackRequests[route.appId] ??= {
      requestId: data.requestId,
      pending: false,
    };

    const operation = rollbackRequests[route.appId];

    if (!operation || operation.pending) return;
    operation.pending = true;

    try {
      if (await submit()) operation.requestId = crypto.randomUUID();
    } finally {
      operation.pending = false;
    }
  };

  const refreshFailed = $derived(
    Boolean(details.error) ||
      (activeTab === "deployments" &&
        Boolean(getApps({ organizationId: workspace.organizationId }).error)),
  );

  const refreshShown = async () => {
    await details.refresh();

    // A deployment can change the apps this one calls, which its page shows.
    if (activeTab === "overview")
      await getAppListing({
        organizationId: workspace.organizationId,
        appId: route.appId,
      }).refresh();

    // Previews appear, change state and disappear beside the app's own history.
    if (activeTab === "deployments")
      await getApps({ organizationId: workspace.organizationId }).refresh();

    if (activeTab === "source")
      await getAppSource({
        organizationId: workspace.organizationId,
        appId: route.appId,
      }).refresh();

    // A deployment can add the app to the organization's APIs or change what it exposes.
    if (activeTab === "api")
      await Promise.all([
        getAppServices({ organizationId: workspace.organizationId }).refresh(),
        getServiceDescription({
          organizationId: workspace.organizationId,
          service: route.appId,
        }).refresh(),
      ]);

    // Secret changes redeploy the app, and a deployment can require other secrets.
    if (activeTab === "secrets")
      await getAppSecrets({
        organizationId: workspace.organizationId,
        appId: route.appId,
      }).refresh();

    // A deployment can add or remove the app's Workflows.
    if (activeTab === "workflows")
      await getWorkflows({
        organizationId: workspace.organizationId,
        appId: route.appId,
      }).refresh();

    // Activation and new deployments change both the bindings and the network permissions.
    if (activeTab === "connections")
      await Promise.all([
        getAppConnections({
          organizationId: workspace.organizationId,
          appId: route.appId,
        }).refresh(),
        getAppNetwork({
          organizationId: workspace.organizationId,
          appId: route.appId,
        }).refresh(),
      ]);
  };

  const refresh = async () => {
    if (refreshing) {
      changedDuringRefresh = true;

      return;
    }

    refreshing = true;

    try {
      do {
        changedDuringRefresh = false;
        await refreshShown();
      } while (changedDuringRefresh);
    } catch {
      // The query exposes the failure without replacing the last confirmed result.
    } finally {
      refreshing = false;
    }
  };

  // The server tells the open page when the app changes, such as when a deployment started
  // elsewhere finishes. The page listens once it runs in the browser.
  let listening = $state(false);

  onMount(() => {
    listening = true;
  });

  // A string, so that moving between the app's sections keeps its stream.
  const watchedApp = $derived(params.appId);

  const changes = $derived(
    listening
      ? watchApp({ organizationId: workspace.organizationId, appId: watchedApp })
      : undefined,
  );

  // Server failures in a row, after which the page waits longer before it listens again.
  let failedStreams = 0;

  // Sections that read their own data follow this count.
  let changeCount = $state(0);

  const showChanges = () => {
    changeCount += 1;
    void refresh();
  };

  $effect(() => {
    // Each value is a change, or a new connection, which may have missed one.
    if (changes?.current === undefined) return;

    untrack(() => {
      failedStreams = 0;
      showChanges();
    });
  });

  // A hidden tab closes its stream, since a browser opens only a few connections to one server
  // over HTTP/1.1. On return, the new stream's first value refreshes the page, which also shows
  // changes that send no signal, such as a push to the app's repository.
  const listenWhileVisible = () => {
    const stream = changes;

    if (!stream) return;

    if (document.visibilityState === "visible") void stream.resume().catch(() => {});
    else void stream.disconnect();
  };

  $effect(() => {
    const stream = changes;

    if (!stream) return;

    untrack(() => {
      // A page opened in a background tab waits for its tab to show; an app opened again resumes
      // the stream it closed when the page left it.
      if (document.visibilityState === "hidden") void stream.disconnect();
      else void stream.resume().catch(() => {});
    });

    // Another app, or leaving the app, closes this stream at once rather than when the browser
    // collects it.
    return () => void stream.disconnect();
  });

  $effect(() => {
    const stream = changes;

    if (!stream?.done) return;

    const failure = stream.error;

    // The server ends each stream after a while; the next one checks access again.
    if (!failure) {
      untrack(() => void stream.reconnect().catch(() => {}));

      return;
    }

    // The page's queries show why the stream stopped. Without access it stays stopped.
    untrack(showChanges);

    if (failure.status < 500) return;

    const delay = Math.min(60_000, 1000 * 2 ** untrack(() => failedStreams++));

    // A hidden tab listens again once it returns.
    const timer = setTimeout(
      () => {
        if (document.visibilityState === "visible") void stream.reconnect().catch(() => {});
      },
      delay * (0.8 + Math.random() * 0.4),
    );

    return () => clearTimeout(timer);
  });

  setAppContext({
    get data() {
      return data;
    },
    get search() {
      return route.search;
    },
    get requestId() {
      return rollbackRequests[route.appId]?.requestId ?? data.requestId;
    },
    get rollbackPending() {
      return rollbackRequests[route.appId]?.pending ?? false;
    },
    get changes() {
      return changeCount;
    },
    workflowOperations,
    rememberWorkflowOperation(appId, operation) {
      workflowOperations[appId] = operation;
    },
    submitRollback,
  });

  // Keep confirmed data during transient failures; permission and resource errors still surface.
  const data = $derived(
    await details.catch((cause: unknown) => {
      if (details.error && details.error.status >= 500 && details.current) return details.current;
      throw cause;
    }),
  );

  const tabs = $derived([
    { id: "overview", label: "Overview" },
    { id: "status", label: "Status" },
    { id: "deployments", label: "Deployments" },
    ...(data.source.supported ? [{ id: "source", label: "Source" }] : []),
    { id: "api", label: "API" },
    { id: "connections", label: "Connections" },
    { id: "workflows", label: "Workflows" },
    { id: "secrets", label: "Secrets" },
    { id: "access", label: "Access" },
    { id: "settings", label: "App settings" },
  ]);
</script>

<svelte:head><title>{data.app.displayName} · Widefleet</title></svelte:head>
<svelte:document onvisibilitychange={listenWhileVisible} />
<a
  href={workspace.path("/apps")}
  class="text-muted-foreground hover:text-foreground mb-6 inline-flex items-center gap-2 text-xs"
  ><ArrowLeft class="size-3.5" />Manage</a
>
<div class="flex flex-wrap items-center justify-between gap-4">
  <div class="flex items-center gap-2">
    <span class="text-muted-foreground text-[11px] font-medium tracking-wider uppercase"
      >{data.app.parentId ? "Preview" : "App"}</span
    ><AppStatus state={data.app.state} />
  </div>
  <div class="flex items-center gap-2">
    <Button
      variant="outline"
      size="icon"
      aria-label="Refresh app"
      title="Refresh"
      disabled={refreshing}
      onclick={showChanges}
      ><RefreshCw class={refreshing ? "animate-spin motion-reduce:animate-none" : ""} /></Button
    >{#if data.app.state === "active" && data.app.web}<Button
        href={data.app.url}
        target="_blank"
        rel="noreferrer">Open app<ArrowUpRight /></Button
      >{/if}
  </div>
</div>
<!-- Below the actions, so editing the name or the description does not move them. -->
<!-- Keyed by app, so an unfinished edit does not carry over to the next app. -->
{#key data.app.id}<div class="mt-1">
    <InlineText
      form={renameApp}
      appId={data.app.id}
      search={route.search}
      value={data.app.displayName}
      label="Name"
      maxlength={appNameLength}
      heading
    />
  </div>
  {#if !data.app.parentId}<InlineText
      form={setAppDescription}
      appId={data.app.id}
      search={route.search}
      value={data.app.description ?? ""}
      label="Description"
      maxlength={appDescriptionLength}
      empty="Add a description"
    />{/if}{/key}
<p class="text-muted-foreground mt-2 text-sm wrap-anywhere">{data.app.hostname}</p>
<nav class="mt-7 mb-8 flex gap-5 overflow-x-auto border-b sm:gap-7" aria-label="App sections">
  {#each tabs as tab (tab.id)}<a
      href={workspace.path(`/apps/${data.app.id}${tab.id === "overview" ? "" : `/${tab.id}`}`)}
      aria-current={activeTab === tab.id ? "page" : undefined}
      class={`whitespace-nowrap border-b-2 pb-3 text-xs font-medium ${activeTab === tab.id ? "border-primary text-foreground" : "border-transparent text-muted-foreground hover:text-foreground"}`}
      >{tab.label}{#if tab.id === "deployments" && data.history.length}<span
          class="text-muted-foreground ml-1.5 tabular-nums">{data.history.length}</span
        >{/if}</a
    >{/each}
</nav>
{#if refreshFailed}<div class="mb-5">
    <Feedback kind="error"
      >Could not refresh the status. The last loaded data remains visible. Check your connection or
      choose Refresh app.</Feedback
    >
  </div>{/if}
{#if data.app.state === "deleting"}<Feedback
    >This app and its previews are being deleted. Cleanup continues in the background.</Feedback
  >{/if}

<!-- Children read the context, so wait for the current app's details during SSR too. -->
{#if data.app.id === route.appId}
  {#key route.appId}
    {@render children()}
  {/key}
{/if}
