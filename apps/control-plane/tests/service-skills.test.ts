import { describe, expect, it } from "vitest";
import { presentSkills } from "../src/lib/server/service-documentation.ts";

describe("Skills on the API page", () => {
  const [stock, stockCheck] = presentSkills([
    {
      name: "stock",
      description: "Stock.",
      files: {
        "SKILL.md":
          "---\nname: stock\ndescription: Stock.\n--- \nRead [fields](check-fields.md), [docs](/docs/fields.md) and [the API](https://api.example.test).\n\n---\n\nAfter the rule.\n",
        "check-fields.md":
          "Back to [the skill](../stock/SKILL.md) and [itself](./check-fields.md).",
      },
    },
    {
      name: "stock-check",
      description: "Stock check.",
      files: {
        "SKILL.md": "---\nname: stock-check\ndescription: Stock check.\n---\nCheck.",
        "fields.md": "Fields",
      },
    },
  ]);

  it("gives every skill and file its own anchor", () => {
    expect([stock?.anchor, ...(stock?.references.map((file) => file.anchor) ?? [])]).toEqual([
      "skill-stock",
      "skill-stock/check-fields.md",
    ]);
    expect(stockCheck?.references.map((file) => file.anchor)).toEqual([
      "skill-stock-check/fields.md",
    ]);
  });

  it("links a skill's files to their sections and keeps other links off this host", () => {
    expect(stock?.instructions).toContain('<a href="#skill-stock/check-fields.md">fields</a>');
    expect(stock?.instructions).toContain("<a>docs</a>");
    expect(stock?.instructions).toContain('<a href="https://api.example.test">the API</a>');
    expect(stock?.references[0]?.html).toContain(
      '<a href="#skill-stock/check-fields.md">itself</a>',
    );
    expect(stock?.references[0]?.html).toContain('<a href="#skill-stock">the skill</a>');
  });

  it("drops the frontmatter but keeps everything after it", () => {
    expect(stock?.instructions).not.toContain("description");
    expect(stock?.instructions).toContain("After the rule.");
  });
});
