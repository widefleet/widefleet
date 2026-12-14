import { followRedirects } from "./network.ts";

// Native workerd redirects forward cookies across origins. Strip credentials
// on origin changes and check every hop through the policy gateway.
export const installFetch = () => {
  const send = globalThis.fetch;
  globalThis.fetch = (input, init) => followRedirects(new Request(input, init), send);
};
