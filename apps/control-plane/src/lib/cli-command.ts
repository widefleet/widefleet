/** The installation the Widefleet CLI signs in to when no other is selected. */
export const cloudPlatformUrl = "https://app.widefleet.com";

const shellQuote = (value: string) => `'${value.replaceAll("'", "'\\''")}'`;

/** The CLI invocation for an installation. The CLI reaches its default installation without --url. */
export const widefleetCli = (platformUrl: string, organizationId?: string) =>
  [
    "widefleet",
    ...(platformUrl === cloudPlatformUrl ? [] : [`--url ${shellQuote(platformUrl)}`]),
    ...(organizationId ? [`--organization ${shellQuote(organizationId)}`] : []),
  ].join(" ");
