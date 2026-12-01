<script lang="ts">
  import { page } from "$app/state";
  import { Button } from "@ui-sdk/svelte/button";
  import { onMount } from "svelte";

  // When the error happened, taken in the browser so the copied details show the person's moment.
  let time = $state("");

  let copied = $state(false);

  onMount(() => {
    time = new Date().toISOString();
  });

  // What the person passes on: enough for the app's owner to find the report in the logs.
  const details = $derived(
    [
      `App: ${page.url.origin}`,
      `Seite: ${page.url.pathname}`,
      ...(time ? [`Zeit: ${time}`] : []),
      ...(page.error?.reference ? [`Referenz: ${page.error.reference}`] : []),
    ].join("\n"),
  );

  const copy = () => {
    copied = true;
    void navigator.clipboard.writeText(details).catch(() => {
      // The details stay visible to select and copy by hand.
      copied = false;
    });
  };
</script>

<svelte:head><title>{page.status === 404 ? "Seite nicht gefunden" : "Fehler"}</title></svelte:head>

<main>
  {#if page.status === 404}
    <header>
      <h1>Seite nicht gefunden</h1>
      <p class="muted">Diese Seite gibt es in der App nicht.</p>
    </header>
    <p><a href="/">Zur Startseite</a></p>
  {:else if page.status < 500}
    <header>
      <h1>Das hat nicht geklappt</h1>
      <p class="muted">{page.error?.message}</p>
    </header>
  {:else}
    <header>
      <h1>Etwas ist schiefgelaufen</h1>
      <p class="muted">
        Kopiere die Fehlerdetails und schick sie an die Person, die diese App betreut.
      </p>
    </header>
    <section class="panel">
      <pre>{details}</pre>
      <Button data-variant="solid" onclick={copy}>
        {copied ? "Kopiert" : "Fehlerdetails kopieren"}
      </Button>
    </section>
  {/if}
</main>

<style>
  pre {
    margin: 0;
    font-family: var(--ui-font-mono);
    font-size: calc(var(--ui-font-size) * 0.875);
    white-space: pre-wrap;
    overflow-wrap: anywhere;
  }

  section {
    justify-items: start;
  }
</style>
