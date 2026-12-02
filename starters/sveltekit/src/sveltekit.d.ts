// The Worker that adapter-cloudflare builds from the app; see tools/sveltekit.wrangler.jsonc.
declare module "#sveltekit" {
  const worker: ExportedHandler<Env>;
  export default worker;
}
