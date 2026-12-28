// Types `.svelte` imports wherever TypeScript doesn't run the Svelte content mapper: in the
// worker's program, where the mapper would bring the DOM types of Svelte's templates in, and in
// the type-aware linter, which can't run content mappers yet. svelte-check removes Svelte's own
// declaration of this module. Where the mapper runs, an import resolves to its component file.
declare module "*.svelte" {
  const component: import("svelte").Component;
  export default component;
}
