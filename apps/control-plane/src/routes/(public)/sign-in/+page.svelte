<script lang="ts">
  import { authClient, oauthRedirect } from "#lib/auth-client";
  import { resetClientContext } from "#lib/analytics-client";
  import EmailCodeForm from "#shadcn/components/EmailCodeForm.svelte";
  import AuthLayout from "@platform/ui/auth-layout";
  import Feedback from "#shadcn/components/Feedback.svelte";
  import { Button } from "@platform/ui/button";
  import Fingerprint from "@lucide/svelte/icons/fingerprint-pattern";
  import ArrowRight from "@lucide/svelte/icons/arrow-right";
  import type { PageData } from "./$types";
  import { replaceState } from "$app/navigation";
  import { onMount } from "svelte";
  import SocialSignIn from "#shadcn/components/SocialSignIn.svelte";

  let { data }: { data: PageData } = $props();

  $effect(() => {
    if (data.signedOut) resetClientContext();
  });

  let busy = $state<"passkey" | "sso" | null>(null);

  let message = $state("");

  const offerAutofill = $derived(
    data.passkeySignIn && data.emailSignIn && data.signedOut && !data.autoStart,
  );

  const passkeyOnly = $derived(
    data.passkeySignIn && !data.emailSignIn && !data.provider && !data.socialProviders.length,
  );

  let manualPasskey = $state(false);

  let lastUsed = $state<string | null>(null);

  let sentTo = $state<string | null>(null);

  // Fall back to the button if the company sign-in returned here right away.
  const automaticStart = $derived(`widefleet.company-sign-in:${data.organizationSlug ?? ""}`);

  const recentlyStarted = () => {
    try {
      return Date.now() - Number(sessionStorage.getItem(automaticStart) ?? 0) < 60_000;
    } catch {
      return true;
    }
  };

  onMount(() => {
    lastUsed = authClient.getLastUsedLoginMethod();

    const justSignedOut = location.hash === "#signed-out";

    if (justSignedOut) replaceState(location.pathname + location.search, {});

    if (offerAutofill) void usePasskey("autofill");
    else if (passkeyOnly && data.signedOut && !data.error && !justSignedOut) {
      void usePasskey("prompt");

      return;
    } else manualPasskey = true;

    // Without an email form, a device request's address continues to company sign-in.
    if ((data.continueAs || (data.autoStart && !data.emailSignIn)) && !recentlyStarted()) {
      try {
        sessionStorage.setItem(automaticStart, String(Date.now()));
      } catch {
        return;
      }

      void signIn();
    }
  });

  const usePasskey = async (mode: "autofill" | "prompt" | "manual" = "manual") => {
    if (busy) return;
    const autoFill = mode === "autofill";

    try {
      if (autoFill) {
        if (
          typeof PublicKeyCredential === "undefined" ||
          !(await PublicKeyCredential.isConditionalMediationAvailable?.())
        ) {
          manualPasskey = true;

          return;
        }

        if (document.activeElement === document.body)
          document.getElementById("code-email")?.focus();
      } else {
        busy = "passkey";
        message = "";
      }

      const result = await authClient.signIn.passkey({ autoFill });

      if (!result.error) {
        if (!oauthRedirect.safeParse(result.data).success) window.location.assign(data.next);

        return;
      }

      if ("code" in result.error && result.error.code === "COMPANY_SSO_REQUIRED") {
        message = "Your organization requires company sign-in.";
      } else if (mode === "manual" || result.error.status === 403) {
        message = "Passkey sign-in did not finish. Try again or choose another sign-in method.";
      }
    } catch {
      if (mode === "manual") message = "Could not sign in. Check your connection.";
    } finally {
      if (!autoFill) busy = null;
    }

    manualPasskey = true;
  };

  const signIn = async () => {
    if (!data.provider || busy) return;
    busy = "sso";
    message = "";

    try {
      const input: Parameters<typeof authClient.signIn.sso>[0] = {
        providerId: data.provider,
        callbackURL: data.next,
      };

      const hint = data.continueAs ?? (data.email || null);

      if (hint) input.loginHint = hint;

      const result = await authClient.signIn.sso(input);

      if (result.error) {
        message = "Could not start sign-in. Please try again.";
        busy = null;
      }
    } catch {
      message = "Sign-in is temporarily unavailable. Check your connection.";
      busy = null;
    }
  };
</script>

<svelte:head><title>Sign in · Widefleet</title></svelte:head>
<AuthLayout class="rounded-xl p-0 sm:p-0">
  <div class="p-6 sm:p-8">
    {#if sentTo === null}
      <h1 class="break-words text-2xl font-semibold leading-tight tracking-tight">
        Sign in to {data.organizationName ?? "Widefleet"}
      </h1>
      <p class="text-muted-foreground mt-2 text-sm leading-6">
        {data.next.startsWith("/device")
          ? "Sign in to continue."
          : data.fromSetup
            ? "Sign in with a one-time code to finish setup."
            : "Welcome back."}
      </p>
      {#if data.provider && (data.organizationSlug || !data.emailSignIn)}<Button
          onclick={signIn}
          disabled={busy !== null}
          class="bg-foreground text-background hover:bg-foreground/90 mt-6 h-auto min-h-11 w-full whitespace-normal py-2"
          ><span class="min-w-0 break-words"
            >{busy === "sso" ? "Opening sign-in …" : `Sign in with ${data.label}`}</span
          >{#if lastUsed === "sso"}<span class="ml-auto text-xs font-normal">Last used</span
            >{/if}<ArrowRight /></Button
        >{/if}
      <SocialSignIn
        providers={data.socialProviders}
        next={data.next}
        emailSignIn={data.emailSignIn}
        compact
      />
      {#if data.error}<div class="mt-5">
          <Feedback kind="error">Sign-in could not be completed. Please try again.</Feedback>
        </div>{/if}
      {#if !data.passkeySignIn && !data.provider && !data.emailSignIn && !data.socialProviders.length}<div
          class="mt-5"
        >
          <Feedback kind="error"
            >Company sign-in is temporarily unavailable. Contact your administrator.</Feedback
          >
        </div>{/if}
      {#if message}<div class="mt-5"><Feedback kind="error">{message}</Feedback></div>{/if}
    {/if}
    {#if data.emailSignIn}
      <EmailCodeForm
        next={data.next}
        initialEmail={data.email}
        organizationSlug={data.organizationSlug}
        codeDelivery={data.codeDelivery}
        publicSignup={data.publicSignup}
        autoStart={data.autoStart}
        passkeySignIn={data.passkeySignIn}
        focused
        bind:sentTo
      />
    {/if}
    {#if data.passkeySignIn && sentTo === null && manualPasskey}
      <Button
        class={data.emailSignIn ? "mt-3 w-full" : "mt-5 min-h-11 w-full"}
        variant={data.emailSignIn ? "link" : "default"}
        onclick={() => usePasskey()}
        disabled={busy !== null}
      >
        <Fingerprint />Use a passkey
      </Button>
    {/if}
  </div>
  {#if data.publicSignup && sentTo === null}<p
      class="bg-muted/20 text-muted-foreground rounded-b-xl border-t px-6 py-4 text-center text-sm sm:px-8"
    >
      New to Widefleet? <a
        class="text-foreground font-medium underline-offset-4 hover:underline"
        href={`/sign-up?${new URLSearchParams({ next: data.next })}`}>Create an account</a
      >
    </p>{/if}
</AuthLayout>
