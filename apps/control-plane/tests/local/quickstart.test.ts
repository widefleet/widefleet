import { chromium } from "@playwright/test";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

describe.runIf(process.env["RUN_LOCAL_TESTS"] === "1")("local quickstart", () => {
  let browser: Awaited<ReturnType<typeof chromium.launch>>;
  beforeAll(async () => {
    browser = await chromium.launch();
  });
  afterAll(async () => {
    await browser?.close();
  });

  it("signs in to management and the deployed app, then saves and retrieves a private photo", async () => {
    const context = await browser.newContext({ ignoreHTTPSErrors: true });

    try {
      const page = await context.newPage();
      await page.goto("http://localhost:25450");
      await page.getByRole("button", { name: "Sign in with Company SSO" }).click();
      await page.getByRole("button", { name: /admin@example.test/ }).click();
      await page
        .getByRole("heading", { level: 1, name: /^(Home|Welcome to Widefleet)$/ })
        .waitFor();
      await page
        .getByRole("navigation", { name: "Main navigation" })
        .getByRole("link", { name: "Manage", exact: true })
        .click();
      await page.getByRole("link", { name: "Team Notes", exact: true }).click();
      const appLink = page.getByRole("link", { name: "Open app", exact: true });
      expect(await appLink.getAttribute("href")).toBe("https://team-notes.apps.localhost:25453/");

      const origin = "https://team-notes.apps.localhost:25453";

      const anonymous = await context.request.get(origin, {
        maxRedirects: 0,
        headers: { accept: "text/html", "x-auth-request-user": "forged" },
      });

      expect(anonymous.status()).toBe(302);
      await page.goto(origin);
      await page.getByRole("button", { name: /admin@example.test/ }).click();
      await page.getByRole("heading", { name: "Team-Notizen", exact: true }).waitFor();
      const note = `Quickstart verification ${crypto.randomUUID()}`;

      const photo = Buffer.from(
        "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+ip1sAAAAASUVORK5CYII=",
        "base64",
      );

      if (process.env["LOCAL_EXPECT_EXISTING_DATA"] === "1") {
        expect(await page.getByRole("article").count()).toBeGreaterThan(0);

        const previousPhoto = await page
          .getByRole("article")
          .first()
          .getByRole("img")
          .getAttribute("src");

        if (!previousPhoto) throw new Error("The restored note has no photo");
        expect(await (await context.request.get(`${origin}${previousPhoto}`)).body()).toEqual(
          photo,
        );
      }

      // The label opens the photo picker once the page has hydrated.
      const chooser = page.waitForEvent("filechooser");
      await expect
        .poll(
          async () => {
            await page.getByLabel("Ein Foto dazu", { exact: true }).click();

            return Promise.race([
              chooser.then(() => true),
              new Promise<boolean>((resolve) => setTimeout(resolve, 500, false)),
            ]);
          },
          { timeout: 10_000 },
        )
        .toBe(true);
      await (await chooser).setFiles({ name: "test.png", mimeType: "image/png", buffer: photo });
      await page.getByText("test.png", { exact: true }).waitFor();
      await page.getByLabel("Deine Notiz", { exact: true }).fill(note);
      await page.getByRole("button", { name: "Notiz teilen", exact: true }).click();
      const article = page.getByRole("article").filter({ hasText: note });

      // The note appears at once and shows its date once the server has saved it.
      await article.locator("time").waitFor();
      // The photo is shown from the device until the uploaded copy has loaded.
      await article.locator('img[src^="/photos/"]').waitFor();
      const imagePath = await article.getByRole("img").getAttribute("src");

      if (!imagePath) throw new Error("Saved note did not reference its photo");
      const image = await context.request.get(`${origin}${imagePath}`);
      expect(image.status()).toBe(200);
      expect(await image.body()).toEqual(photo);
      await page.reload();
      await page.getByText(note, { exact: true }).waitFor();
    } finally {
      await context.close();
    }
  }, 45_000);
});
