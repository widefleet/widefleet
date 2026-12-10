import MarkdownIt from "markdown-it";
import type { serviceDocumentation, serviceSkill } from "@platform/contracts";
import type { z } from "zod";

export function presentServiceDocumentation(documentation: z.infer<typeof serviceDocumentation>) {
  const markdown = new MarkdownIt({ html: false });

  const render = (...parts: (string | undefined)[]) => {
    const source = parts.filter(Boolean).join("\n\n");

    return source ? markdown.render(source) : null;
  };

  return {
    entrypoints: documentation.entrypoints.map((entry) => ({
      name: entry.name,
      http: entry.http,
      description: render(
        entry.summary,
        entry.remarks,
        entry.deprecated && `Deprecated: ${entry.deprecated}`,
        ...entry.examples,
      ),
      methods: entry.methods.map((method) => ({
        name: method.name,
        summary: render(method.summary, method.deprecated && `Deprecated: ${method.deprecated}`),
        signatures: method.signatures.map((signature) => {
          const typeParameters = signature.typeParameters?.length
            ? `<${signature.typeParameters.join(", ")}>`
            : "";

          const parameters = signature.parameters.map(
            (param) =>
              `${param.rest ? "..." : ""}${param.name}${param.optional ? "?" : ""}: ${param.type}`,
          );

          return {
            code: `${method.name}${typeParameters}(${parameters.join(", ")}): ${signature.returns.type}`,
            parameters: signature.parameters.map((param) => ({
              name: `${param.rest ? "..." : ""}${param.name}${param.optional ? "?" : ""}`,
              type: param.type,
              description: render(param.description),
            })),
            returns: {
              type: signature.returns.type,
              description: render(signature.returns.description),
            },
          };
        }),
        remarks: render(method.remarks),
        throws: method.throws.map((error) => markdown.render(`Throws: ${error}`)),
        examples: render(...method.examples),
      })),
    })),
    types: documentation.types.map((type) => ({
      name: type.name,
      description: render(
        type.summary,
        type.remarks,
        type.deprecated && `Deprecated: ${type.deprecated}`,
      ),
      definition: type.definition,
      examples: render(...type.examples),
    })),
  };
}

// The frontmatter repeats the name and description the page shows above the skill.
const frontmatter = /^---\r?\n[\s\S]*?\r?\n---(?:\r?\n|$)/u;

/** The page anchor of a skill's file, which the page gives the file's section. */
export const skillFileAnchor = (skill: string, path: string) => `skill-${skill}-${path}`;

// Joins a relative link to the folder of the file it appears in.
const resolve = (from: string, href: string) => {
  const parts = from.split("/").slice(0, -1);

  for (const part of href.split(/[?#]/u)[0]?.split("/") ?? []) {
    if (part === "..") parts.pop();
    else if (part !== "." && part !== "") parts.push(part);
  }

  return parts.join("/");
};

/** An app's skills as its API page shows them: SKILL.md first, then its reference files. */
export function presentSkills(skills: z.infer<typeof serviceSkill>[]) {
  return skills.map((skill) => {
    // Links between a skill's files lead to the file on the page; other relative links lead nowhere here.
    const render = (path: string, source: string) => {
      const markdown = new MarkdownIt({ html: false });
      const link = markdown.renderer.rules["link_open"];

      markdown.renderer.rules["link_open"] = (tokens, index, options, environment, self) => {
        const token = tokens[index];
        const href = String(token?.attrGet("href") ?? "");

        if (token && !/^[a-z][a-z0-9+.-]*:|^[#/]/iu.test(href)) {
          const target = resolve(path, href);

          if (Object.hasOwn(skill.files, target) && target !== "SKILL.md")
            token.attrSet("href", `#${skillFileAnchor(skill.name, target)}`);
          else token.attrs = (token.attrs ?? []).filter(([name]) => name !== "href");
        }

        return link
          ? link(tokens, index, options, environment, self)
          : self.renderToken(tokens, index, options);
      };

      return markdown.render(source);
    };

    return {
      name: skill.name,
      description: skill.description,
      instructions: render("SKILL.md", (skill.files["SKILL.md"] ?? "").replace(frontmatter, "")),
      references: Object.entries(skill.files)
        .filter(([path]) => path !== "SKILL.md")
        .toSorted(([left], [right]) => left.localeCompare(right, "en"))
        .map(([path, content]) => ({
          path,
          anchor: skillFileAnchor(skill.name, path),
          // Markdown files are shown as documents, other text as it is.
          html: /\.md$/iu.test(path) ? render(path, content) : null,
          text: content,
        })),
    };
  });
}
