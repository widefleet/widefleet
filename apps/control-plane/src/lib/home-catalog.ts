import { z } from "zod";

export const homeCatalog = z.object({
  name: z.string(),
  apps: z.array(
    z.object({
      id: z.uuid(),
      displayName: z.string(),
      description: z.string().nullable(),
      hostname: z.string(),
      url: z.url({ protocol: /^https$/ }),
    }),
  ),
});

export const matchesApp = (
  app: { displayName: string; description: string | null; hostname: string },
  search: string,
) =>
  `${app.displayName} ${app.description ?? ""} ${app.hostname}`
    .toLocaleLowerCase("en")
    .includes(search.trim().toLocaleLowerCase("en"));

export const allowedHost = (origin: string, patterns: string[]) =>
  patterns.some((pattern) => {
    if (pattern === origin) return true;

    if (!pattern.startsWith("https://*.") || !origin.startsWith("https://")) return false;
    const suffix = pattern.slice("https://*".length);

    return (
      origin.endsWith(suffix) &&
      /^[a-z0-9-]+(?:\.[a-z0-9-]+)*$/.test(origin.slice(8, -suffix.length))
    );
  });
