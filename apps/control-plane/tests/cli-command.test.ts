import { expect, it } from "vitest";
import { cloudPlatformUrl, widefleetCli } from "../src/lib/cli-command.ts";

it("names the installation only when the CLI does not reach it by default", () => {
  expect(widefleetCli(cloudPlatformUrl)).toBe("widefleet");
  expect(widefleetCli(cloudPlatformUrl, "org_1")).toBe("widefleet --organization 'org_1'");
  expect(widefleetCli("https://widefleet.example.com", "org_1")).toBe(
    "widefleet --url 'https://widefleet.example.com' --organization 'org_1'",
  );
  expect(widefleetCli("https://it's.example")).toBe("widefleet --url 'https://it'\\''s.example'");
});
