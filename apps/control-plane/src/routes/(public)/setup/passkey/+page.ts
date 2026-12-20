import type { PageLoad } from "./$types";

// The first URL contains the owner credential in its fragment.
export const load: PageLoad = () => ({ analytics: null, analyticsUser: null });
