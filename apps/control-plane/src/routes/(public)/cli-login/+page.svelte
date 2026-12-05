<script lang="ts">
  import { onMount, untrack } from "svelte";
  import { isHttpError } from "@sveltejs/kit";
  import { chooseCliPlatform, inspectCliLogin, watchCliLogin } from "#lib/cli-login.remote";
  import AuthLayout from "@platform/ui/auth-layout";
  import Feedback from "#shadcn/components/Feedback.svelte";
  import type { PageData } from "./$types";

  let { data }: { data: PageData } = $props();

  let message = $state("");

  const failure = (cause: unknown) =>
    isHttpError(cause)
      ? cause.body.message
      : "Could not continue sign-in. Check your connection and reload this page.";

  // A check that answers after the person left this page must not take them away again.
  let left = false;

  // The company's own sign-in keeps the address the person already entered.
  const continueToDevice = (uri: string) => {
    if (left) return;

    const url = new URL(uri);

    if (data.email) url.searchParams.set("email", data.email);
    window.location.assign(url.href);
  };

  // The CLI tells the server once the person can continue at their installation, and the server
  // tells this page. The page listens once it runs in the browser.
  let listening = $state(false);

  const changes = $derived(
    listening ? watchCliLogin({ request: data.request, ticket: data.ticket }) : undefined,
  );

  $effect(() => {
    const stream = changes;

    // Coming back to the same sign-in resumes the stream the page closed when it left.
    untrack(() => void stream?.resume().catch(() => {}));

    // Leaving the page, or a sign-in that no longer waits, closes the stream at once rather than
    // when the browser collects it.
    return () => void stream?.disconnect();
  });

  let checking = false;

  // A change that arrives during a check may come after the check read the sign-in.
  let changedDuringCheck = false;

  const check = async () => {
    if (checking) {
      changedDuringCheck = true;

      return;
    }

    checking = true;
    const status = inspectCliLogin({ request: data.request, ticket: data.ticket });

    try {
      do {
        changedDuringCheck = false;
        await status.refresh();
        const login = await status;

        if (login.verificationUri) {
          listening = false;
          continueToDevice(login.verificationUri);

          return;
        }
      } while (changedDuringCheck);
    } catch (cause) {
      message = failure(cause);
      listening = false;
    } finally {
      checking = false;
    }
  };

  $effect(() => {
    // Each value is a change, or a new connection, which may have missed one.
    if (changes?.current === undefined) return;
    untrack(() => void check());
  });

  $effect(() => {
    const stream = changes;

    if (!stream?.done) return;

    const failure = stream.error;

    // The server ends each stream after a while; the next one checks the link again. A failed
    // stream, such as for an expired link, stays stopped and says why.
    untrack(() => {
      if (failure) message = failure.message;
      else void stream.reconnect().catch(() => {});
    });
  });

  onMount(() => {
    if (data.verificationUri) {
      continueToDevice(data.verificationUri);

      return;
    }

    listening = true;

    if (!data.platformUrl)
      chooseCliPlatform({ request: data.request, ticket: data.ticket }).catch((cause: unknown) => {
        message = failure(cause);
        listening = false;
      });

    return () => {
      left = true;
    };
  });
</script>

<svelte:head><title>Sign in · Widefleet</title></svelte:head>
<AuthLayout>
  <h1 class="text-2xl font-semibold tracking-tight">Sign in to Widefleet</h1>
  {#if message}<div class="mt-5"><Feedback kind="error">{message}</Feedback></div>
  {:else}<p class="text-muted-foreground mt-3 text-sm leading-6">One moment …</p>{/if}
</AuthLayout>
