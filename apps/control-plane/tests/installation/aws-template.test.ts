import { execFileSync } from "node:child_process";
import { expect, it } from "vitest";
import { parseDocument } from "yaml";
import { z } from "zod";

it("packages the versioned AWS installer with aliases for both hostnames", () => {
  const template = execFileSync("python3", ["tools/package-aws.py"], {
    cwd: new URL("../../../../", import.meta.url),
    env: { ...process.env, VERSION: "1.2.3" },
    encoding: "utf8",
  });

  const stack = parseDocument(template);
  expect(stack.errors).toEqual([]);
  expect(stack.getIn(["Resources", "Release", "Properties", "Version"])).toBe("1.2.3");

  const certificate = ["Resources", "Certificate", "Properties"];
  expect(stack.getIn([...certificate, "DomainName"])).toBe("PlatformHost");
  expect(stack.getIn([...certificate, "SubjectAlternativeNames", 0])).toBe("*.${PlatformHost}");

  // ACM uses the same validation CNAME for the hostname and its wildcard.
  const validation = [...certificate, "DomainValidationOptions"];
  expect(stack.getIn([...validation, 0, "DomainName"])).toBe("PlatformHost");
  expect(stack.getIn([...validation, 0, "HostedZoneId"])).toBe("HostedZone");
  expect(stack.hasIn([...validation, 1])).toBe(false);

  for (const resource of ["Network", "Bucket"]) {
    expect(stack.getIn(["Resources", resource, "DependsOn"])).toBe("Certificate");
  }

  for (const index of [0, 1]) {
    const record = ["Resources", "Records", "Properties", "RecordSets", index];
    expect(stack.getIn([...record, "Type"])).toBe("A");
    expect(stack.getIn([...record, "AliasTarget", "HostedZoneId"])).toBe("Release.HostedZoneId");
  }

  const source = z
    .string()
    .parse(stack.getIn(["Resources", "Installer", "Properties", "Source", "BuildSpec"]));

  const spec = parseDocument(source);
  expect(spec.errors).toEqual([]);
  const command = z.string().parse(spec.getIn(["phases", "build", "commands", 0]));
  execFileSync("bash", ["-n"], { input: command });
  const installer = command.split("bash <<'INSTALL'\n")[1]?.split("\nINSTALL\n")[0];

  if (!installer?.includes("helm upgrade --install")) throw new Error("Missing embedded installer");
  execFileSync("bash", ["-n"], { input: installer });
});
