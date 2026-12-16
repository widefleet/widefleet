## Philosophy

This codebase will outlive you. Every shortcut becomes someone else's burden. Every hack compounds into technical debt that slows the whole team down.
You are not just writing code. You are shaping the future of this project. The patterns you establish will be copied. The corners you cut will be cut again.
Fight entropy. Leave the codebase better than you found it.
Prefer correctness and predictable behavior over short-term convenience.
Every platform capability must be available through the CLI, API, and UI, with consistent behavior and authorization.
Preserve runtime behavior during lint, typing, and test-structure changes.
Use public package exports; never cross package boundaries with relative imports.
Wrangler configuration must use Cloudflare-supported keys. Do not introduce Widefleet-specific configuration blocks.
Extract shared logic only for genuinely shared behavior. Avoid generic abstractions for one-off duplication.
Share app and connector infrastructure where behavior matches. Justify lasting differences before implementing them.
Public PRs, commits, generated files, and documentation contain no private names, internal context, customer-derived data, or AI attribution.
Keep public setup instructions self-contained. Do not reference private repositories or their source files, or require access to them.
Inferred types over annotations. any is the enemy.

## Documentation scope

- `README.md` is the concise product entry point: purpose, product visual, core capabilities, minimal runnable quickstart, app workflow, architecture summary, current support and links to docs, support and licensing. Keep detailed instructions and reference material out.
- `apps/docs/docs/` is the canonical home for app creators and installation operators: tutorials, app/API references, self-hosting, configuration, upgrades, backups and troubleshooting. Keep these guides usable without repository-only documentation.
- `docs/` is for contributors changing Widefleet itself: development, tests, internal architecture, release publishing and documentation-site maintenance. Split mixed pages by audience. Retain link-only compatibility pointers when released clients require an old path.
- `AGENTS.md` holds concise contributor rules and content boundaries, not product documentation, tutorials or work logs.
- Document implemented behavior and required versions. Keep roadmaps, session notes, speculative claims, customer data and secrets out of README and public docs.
- Each topic has one canonical home; use short introductions and links elsewhere. When moving content, preserve useful details and update navigation, links and code that reads the files. README and repository guides link to public docs URLs for user topics; website pages use site routes. There is no automatic sync between the two folders.

## Internal documentation

Most code changes do not need an internal documentation change. Read the relevant code before adding an explanation.

- Internal architecture and implementation notes in `docs/` capture decisions and their reasons, constraints spanning components, and implementation traps that are hard to discover from source. Before adding text, ask what a maintainer would get wrong without it. If reading the relevant code answers the question, leave it out.
- Do not document every feature, enumerate fields or methods, narrate control flow, maintain source-file catalogs, or append PR summaries. Types, tests and code already record the implementation.
- Keep local implementation rationale in a nearby code comment. Use an internal doc when the reasoning crosses component boundaries or needs context the code cannot carry well. Link to the relevant source instead of copying it.
- When a documented decision or constraint changes, rewrite or remove the affected text instead of appending another account of the new behavior. A new internal page needs a distinct, durable reason to exist.
- Keep contributor procedures for setup, testing, release publishing and debugging in `docs/`; these remain useful even when the implementation is readable. Instructions for operating an installed Widefleet instance belong in `apps/docs/docs/`.

## Documentation quality

- Write public docs from the reader's perspective. Ask “What is this app creator, administrator or coding agent trying to do, and how will they know it worked?”
- Show the outcome early with a concrete example or screenshot. Include implementation details only when they help the reader make a decision, complete a step or fix a problem.
- Separate tutorials, task guides, explanations and reference; link related pages.
- Start with the goal and prerequisites; end with an observable result and a clear next step.
- Use plain language and small, complete, runnable examples. Verify examples against the documented version.
- Lead with supported capabilities and useful actions. Explain relevant limitations in context and avoid repetitive caveats.
- Cover common failures and recovery. Keep navigation predictable and advanced details easy to find.

## Documentation pull requests and releases

- Keep documentation for unreleased product behavior in separate PRs from implementation. Standalone corrections and improvements for released behavior target `main` and can merge without a software release.
- Prepare public documentation for unreleased product behavior alongside the feature in a separate draft PR. Link the implementation and docs PRs in both descriptions, and record which unreleased changes block publication.
- Write and review draft documentation in its intended published form; it must not need release-status edits once its dependencies are available. Track unreleased status and publication blockers in PR descriptions and draft state, not in reader-facing placeholders or publication notes.
- During development, base the docs PR on the feature branch so its diff contains only documentation changes. Do not merge it into the feature branch.
- After the feature is squash-merged, rebase only the docs commits onto `main` and verify the diff contains only documentation changes.
- Keep release-dependent docs in draft until a published release includes all documented changes and the required artifacts are available. A feature merge, tag or draft release alone does not unblock publication.
- After every release, review open docs PRs against the released code and artifacts. Update examples and version references, validate the docs, and merge eligible PRs through the normal review and production-approval process. Leave PRs for unreleased changes in draft.

## Svelte and SvelteKit

Before changing Svelte or SvelteKit code, read the [Svelte best practices](https://svelte.dev/docs/svelte/best-practices) and the complete official docs page for every Svelte or SvelteKit feature the change uses, such as remote functions or `load`. Each docs page is available as Markdown at its URL followed by `/llms.txt`.
Follow the documented patterns. Check patterns found in existing code against the docs before reusing them.

## Control-plane UI

Before changing control-plane UI, read [the design guidelines](docs/design.md) and inspect the closest existing flow and shared components.
Design around the user's context, current task, and next step. Prefer focused flows over crowded pages; reveal secondary controls when needed.
Every visible element must help users orient themselves, understand information, or act. Keep branding and context purposeful; leave unused space empty.
Use the installed shadcn-svelte components and Tailwind tokens.
Before opening or updating a UI PR, inspect the rendered result using the [visual review checklist](docs/design.md#review-the-rendered-result). Report what was checked and any verification gaps.
Prefer SvelteKit remote functions for control-plane UI data access and mutations.
Keep remote functions and HTTP API handlers thin; put business logic and resource authorization in shared server modules called directly by both.
Reuse input schemas where the contracts match.
Use optimistic updates when they improve UX, with error recovery and reconciliation with server state.
Distinguish pending operations from confirmed outcomes.

## Working agreements

Discuss new dependencies and architectural decisions with lasting consequences with the maintainer before implementing them.
Ask for explicit approval before any command that can modify production systems or production data.
Never send email or chat messages.
Keep deployment changes in versioned configuration and follow the intended deployment process.
Creating or updating a PR includes monitoring CI and review, fixing failures and actionable feedback, and verifying the latest commit before handing work back. Use a PR watcher when available. Do not hand work back while CI or review is pending unless explicitly asked.

## Checks

TypeScript extends `@tsconfig/strictest` and uses the vendored anti-slop rules, type-aware Oxlint, and Oxfmt.
Do not weaken checks or suppress diagnostics to make a change pass.
Keep `oxlint` and `@oxlint/plugins` pinned to the same version.
Use local services and synthetic fixtures for verification.
