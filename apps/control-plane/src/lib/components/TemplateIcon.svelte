<script lang="ts">
  import { catalogTemplateId } from "@platform/contracts";
  import LayoutTemplate from "@lucide/svelte/icons/layout-template";
  import IconImage from "./IconImage.svelte";

  let { templateId }: { templateId: string } = $props();

  // Only the catalog's templates have an icon before they are installed.
  const source = $derived(
    catalogTemplateId.safeParse(templateId).success
      ? `/api/v1/catalog/templates/${templateId}/icon`
      : null,
  );
</script>

<IconImage {source}><LayoutTemplate class="size-4" /></IconImage>
