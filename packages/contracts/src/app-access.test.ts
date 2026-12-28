import { describe, expect, it } from "vitest";
import {
  appAccessChange,
  appAccessSnapshot,
  appAccessUpdate,
  hasAppAccess,
  publishedAppAccess,
} from "./app-access.ts";

describe("app access group restrictions", () => {
  it.each([
    ["finance,engineering"],
    ["finance\nengineering"],
    ["finance\u0000"],
    [""],
    ["finance", " finance "],
  ])("rejects ambiguous or duplicate group IDs %j", (...groups) => {
    expect(appAccessChange.safeParse({ revision: 0, groups }).success).toBe(false);
  });

  it("allows an explicit empty restriction and preserves IDs that require URL encoding", () => {
    expect(appAccessChange.parse({ revision: 3, groups: [] }).groups).toEqual([]);
    expect(
      appAccessChange.parse({ revision: 3, groups: ["team&allowed_groups=other"] }).groups,
    ).toEqual(["team&allowed_groups=other"]);
  });
});

describe("people in app access rules", () => {
  const issuer = "https://login.example.test/tenant/v2.0";
  const caller = { issuer, subject: "person-1", groups: ["engineering"] };

  it("admits a named person, a member of a listed group, or everyone when the rule names none", () => {
    expect(hasAppAccess({ groups: [], people: [] }, caller)).toBe(true);
    expect(
      hasAppAccess({ groups: ["finance"], people: [{ issuer, subject: "person-1" }] }, caller),
    ).toBe(true);
    expect(
      hasAppAccess({ groups: ["engineering"], people: [{ issuer, subject: "person-2" }] }, caller),
    ).toBe(true);
    expect(
      hasAppAccess({ groups: ["finance"], people: [{ issuer, subject: "person-2" }] }, caller),
    ).toBe(false);
    expect(hasAppAccess({ groups: [], people: [{ issuer, subject: "person-2" }] }, caller)).toBe(
      false,
    );
  });

  it("names a person only under the issuer the grant was made for", () => {
    const people = [{ issuer: "https://accounts.example.test", subject: "person-1" }];

    expect(hasAppAccess({ groups: [], people }, caller)).toBe(false);
  });

  it("reads a rule published before people could be named as naming none", () => {
    expect(appAccessSnapshot.parse({ revision: 2, groups: ["engineering"] })).toEqual({
      revision: 2,
      groups: ["engineering"],
    });
    expect(hasAppAccess({ groups: [] }, caller)).toBe(true);
  });

  it("publishes a rule without people as before people could be named", () => {
    expect(publishedAppAccess({ revision: 1, groups: ["engineering"], people: [] })).toEqual({
      revision: 1,
      groups: ["engineering"],
    });
    expect(
      publishedAppAccess({ revision: 1, groups: [], people: [{ issuer, subject: "person-1" }] }),
    ).toEqual({ revision: 1, groups: [], people: [{ issuer, subject: "person-1" }] });
  });

  it("rejects duplicate or ambiguous people and keeps people out of a change that leaves them out", () => {
    expect(
      appAccessUpdate.safeParse({
        revision: 0,
        groups: [],
        people: [
          { issuer, subject: "person-1" },
          { issuer, subject: "person-1" },
        ],
      }).success,
    ).toBe(false);
    expect(
      appAccessChange.safeParse({ revision: 0, groups: [], people: [{ subject: " person-1" }] })
        .success,
    ).toBe(false);
    expect(appAccessChange.parse({ revision: 0, groups: [] }).people).toBeUndefined();
  });
});
