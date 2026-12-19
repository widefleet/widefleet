import type { LayoutServerLoad } from "./$types";

export const load: LayoutServerLoad = ({ locals, url }) => ({
  analytics: url.pathname === "/setup/passkey" ? null : (locals.analytics ?? null),
  signedIn: Boolean(locals.user),
  analyticsUser:
    locals.analytics && locals.user
      ? { id: locals.user.id, name: locals.user.name, email: locals.user.email }
      : null,
});
