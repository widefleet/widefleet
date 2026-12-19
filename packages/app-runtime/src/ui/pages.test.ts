import { expect, test } from "vitest";
import { clientLogo, usableLogo } from "./pages.ts";

test("keeps only public https logos", () => {
  expect(usableLogo("https://claude.ai/logo.png")).toBe("https://claude.ai/logo.png");

  for (const uri of [
    undefined,
    "http://claude.ai/logo.png",
    "data:image/png;base64,AAAA",
    "https://localhost/logo.png",
    "https://intranet/logo.png",
    "https://10.0.0.1/logo.png",
    "https://169.254.169.254/logo.png",
    "https://[::1]/logo.png",
    "https://printer.local/logo.png",
    "https://printer.local./logo.png",
    "https://intranet./logo.png",
    "https://home.arpa/logo.png",
  ])
    expect(usableLogo(uri)).toBeUndefined();
});

test("falls back to the touch icon of a verified client domain", () => {
  expect(clientLogo("https://example.com/logo.png", "claude.ai")).toBe(
    "https://example.com/logo.png",
  );
  expect(clientLogo(undefined, "claude.ai")).toBe("https://claude.ai/apple-touch-icon.png");
  expect(clientLogo(undefined, undefined)).toBeUndefined();
});
