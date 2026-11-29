<script lang="ts">
  import { page } from "$app/state";
  import { getAppContext } from "#lib/app-context";
  import AppAbout from "#shadcn/components/AppAbout.svelte";
  import { Button } from "@platform/ui/button";
  import CopyValue from "#shadcn/components/CopyValue.svelte";
  import AgentPromptCard from "#shadcn/components/AgentPromptCard.svelte";
  import { widefleetCli } from "#lib/cli-command";
  import ArrowRight from "@lucide/svelte/icons/arrow-right";
  import GitBranch from "@lucide/svelte/icons/git-branch";
  import CircleCheck from "@lucide/svelte/icons/circle-check";
  import { getWorkspaceContext } from "#lib/workspace-context";

  const workspace = getWorkspaceContext();

  const app = getAppContext();

  const data = $derived(app.data);

  const cli = $derived(widefleetCli(page.url.origin));

  const deployPrompt = $derived.by(() => {
    const organizationCli = widefleetCli(page.url.origin, data.app.organizationId);

    return `Deploy my project to the Widefleet app "${data.app.displayName}". Read https://widefleet.com/SKILL.md. Use ${organizationCli} for this installation and organization. If there is no Widefleet project here yet, ask me what the app should do and create one with widefleet init ${data.app.slug}. Build and test the project, then deploy it with ${organizationCli} deploy ${data.app.id} and report the app's URL.`;
  });
</script>

<div class="space-y-8">
  {#if data.app.parentId}<a
      href={workspace.path(`/apps/${data.app.parentId}`)}
      class="bg-muted/40 hover:bg-muted/70 flex items-center gap-3 rounded-lg border p-4 text-sm"
      ><GitBranch class="text-muted-foreground size-4" /><span>Back to original app</span
      ><ArrowRight class="text-muted-foreground ml-auto size-4" /></a
    >{/if}
  {#if data.app.state !== "deleting" && !data.app.activeDeploymentId}
    <section class="overflow-hidden rounded-xl border">
      <div class="bg-primary/3 border-b px-5 py-5 sm:px-6">
        <div class="mb-3 flex items-center gap-2 text-xs font-medium text-primary">
          <CircleCheck class="size-4" />App created
        </div>
        <h2 class="text-lg font-semibold tracking-tight">Ready for your first deployment.</h2>
        <p class="text-muted-foreground mt-2 max-w-xl text-sm leading-6">
          No deployments yet. Let your agent deploy your project, or run the steps below yourself.
          Its status will appear here when it's ready.
        </p>
        <AgentPromptCard
          id="deploy"
          title="Deploy with your agent"
          description="Copy the prompt into your agent. It deploys your project to this app and reports its URL."
          prompt={deployPrompt}
          class="bg-background mt-5"
        />
      </div>
      <ol class="divide-y">
        <li class="flex gap-4 p-5 sm:p-6">
          <span
            class="bg-muted text-muted-foreground grid size-6 shrink-0 place-items-center rounded-full text-xs font-medium"
            >1</span
          >
          <div class="min-w-0 flex-1">
            <h3 class="text-sm font-medium">Connect to your workspace</h3>
            <p class="text-muted-foreground mt-1 mb-3 text-xs leading-5">
              Run this command in your terminal and confirm the device code in your browser.
            </p>
            <CopyValue value={`${cli} login`} label="Copy sign-in command" />
          </div>
        </li>
        <li class="flex gap-4 p-5 sm:p-6">
          <span
            class="bg-muted text-muted-foreground grid size-6 shrink-0 place-items-center rounded-full text-xs font-medium"
            >2</span
          >
          <div class="min-w-0 flex-1">
            <h3 class="text-sm font-medium">Deploy your project</h3>
            <p class="text-muted-foreground mt-1 mb-3 text-xs leading-5">
              Run this from your Widefleet project directory. The command deploys directly to this
              app.
            </p>
            <CopyValue value={`${cli} deploy ${data.app.id}`} label="Copy deployment command" />
            <details class="mt-4">
              <summary class="text-muted-foreground text-xs">No project yet?</summary>
              <p class="text-muted-foreground mt-3 mb-2 text-xs leading-5">
                You'll need the Widefleet CLI, Node.js and pnpm installed. Create a project in an
                empty directory and install its dependencies.
              </p>
              <CopyValue
                value={`widefleet init ${data.app.slug}\ncd ${data.app.slug}\npnpm install --frozen-lockfile`}
                label="Copy project commands"
              />
            </details>
          </div>
        </li>
        <li class="flex gap-4 p-5 sm:p-6">
          <span
            class="bg-muted text-muted-foreground grid size-6 shrink-0 place-items-center rounded-full text-xs font-medium"
            >3</span
          >
          <div>
            <h3 class="text-sm font-medium">Follow progress</h3>
            <p class="text-muted-foreground mt-1 text-xs leading-5">
              The status updates automatically. Your app will be available after a successful
              deployment.
            </p>
            <Button
              href={workspace.path(`/apps/${data.app.id}/deployments`)}
              variant="link"
              class="mt-2 h-auto px-0">View deployments<ArrowRight /></Button
            >
          </div>
        </li>
      </ol>
    </section>
  {/if}
  <!-- What the people who use the app see on its page. A preview has no page of its own. -->
  <AppAbout appId={data.app.id} search={app.search} editable={!data.app.parentId} />
</div>
