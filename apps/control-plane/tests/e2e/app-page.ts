import type { Page } from "@playwright/test";

/**
 * Opens an app page and waits until it runs in the browser. The page then listens for the app's
 * changes and refreshes its data once, so later steps see neither server-rendered data that is
 * about to change nor a refresh that is still to come.
 */
export const openAppPage = async (page: Page, path: string) => {
  const refreshed = page.waitForResponse((response) =>
    new URL(response.url()).pathname.endsWith("/getAppDetails"),
  );

  await page.goto(path);
  await refreshed;
};
