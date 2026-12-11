<script lang="ts">
  import { page } from "$app/state";
  import { toast } from "@platform/ui/sonner";
  import { Button } from "@platform/ui/button";
  import { getWorkspace } from "#lib/workspace.remote";
  import { changeOrganizationLogo } from "#lib/organization-logo.remote";
  import { squareLogo } from "#lib/organization-logo";
  import { failureMessage } from "#lib/sso-setup.svelte";
  import PageHeading from "#shadcn/components/PageHeading.svelte";
  import OrganizationLogo from "#shadcn/components/OrganizationLogo.svelte";

  const workspace = $derived(getWorkspace({ organization: page.params.organization ?? "" }));

  const organization = $derived((await workspace).organization);

  let input = $state<HTMLInputElement | null>(null);

  // The new logo shows at once in the page and the organization menu and is its own
  // confirmation. A rejected change drops its override, and the toast explains why.
  const change = async (file: File | null) => {
    const { id: organizationId } = organization;
    const preview = file && URL.createObjectURL(file);

    const override = workspace.withOverride((current) => ({
      ...current,
      organization: { ...current.organization, logo: preview },
      organizations: current.organizations.map((entry) =>
        entry.id === organizationId ? { ...entry, logo: preview } : entry,
      ),
    }));

    try {
      await changeOrganizationLogo({ organizationId, logo: file }).updates(override);
    } catch (cause) {
      toast.error(file ? "Could not change the logo." : "Could not remove the logo.", {
        description: failureMessage(cause, "Try again."),
      });
    } finally {
      if (preview) URL.revokeObjectURL(preview);
    }
  };

  const choose = async (event: Event & { currentTarget: HTMLInputElement }) => {
    const [file] = event.currentTarget.files ?? [];
    event.currentTarget.value = "";

    if (!file) return;
    const logo = await squareLogo(file);

    if (logo) await change(logo);
    else
      toast.error("Could not use this image.", { description: "Choose a PNG, JPEG or SVG image." });
  };
</script>

<svelte:head><title>General · Widefleet</title></svelte:head>
<PageHeading title="General" />
<div class="mt-8 max-w-2xl">
  <section class="border-t py-5" aria-labelledby="logo-heading">
    <div class="flex flex-wrap items-center justify-between gap-x-4 gap-y-3">
      <div>
        <h2 id="logo-heading" class="text-base font-semibold">Logo</h2>
        <p class="text-muted-foreground mt-1 text-sm leading-6">Shown in the organization menu.</p>
      </div>
      <div class="flex shrink-0 items-center gap-2">
        <input
          bind:this={input}
          type="file"
          accept="image/*"
          class="sr-only"
          tabindex="-1"
          aria-hidden="true"
          onchange={choose}
        />
        {#if organization.logo}
          <Button
            variant="ghost"
            size="sm"
            class="text-muted-foreground"
            aria-label="Remove logo"
            onclick={() => change(null)}>Remove</Button
          >
        {/if}
        <Button
          variant="outline"
          size="sm"
          aria-label={organization.logo ? "Change logo" : "Upload logo"}
          onclick={() => input?.click()}>{organization.logo ? "Change" : "Upload"}</Button
        >
        <OrganizationLogo
          name={organization.name}
          logo={organization.logo}
          class="ms-1 size-9 rounded-lg"
          fallbackClass="bg-primary text-primary-foreground text-sm"
        />
      </div>
    </div>
  </section>
</div>
