import { describe, expect, it } from "vitest";
import { applyPatches } from "./patches.ts";

// A description in the shape sevdesk publishes: a schema that requires two
// alternative fields and an upload whose media type is misspelled.
const description = {
  paths: {
    "/Voucher/Factory/uploadTempFile": {
      post: {
        requestBody: {
          content: { "form-data": { schema: { properties: { file: { type: "string" } } } } },
        },
      },
    },
  },
  components: {
    schemas: {
      Voucher: {
        required: ["taxType", "taxRule", "status"],
        properties: { taxRule: { properties: { id: { enum: ["1", "2"] } } } },
      },
    },
  },
};

const upload = "/paths/~1Voucher~1Factory~1uploadTempFile/post/requestBody/content";

const formData = `${upload}/form-data`;

const multipart = `${upload}/multipart~1form-data`;

describe("description patches", () => {
  it("corrects the description it is given a copy of", () => {
    const corrected = applyPatches(description, [
      {
        op: "test",
        path: "/components/schemas/Voucher/required",
        value: ["taxType", "taxRule", "status"],
      },
      { op: "replace", path: "/components/schemas/Voucher/required", value: ["status"] },
      {
        op: "add",
        path: "/components/schemas/Voucher/properties/taxRule/properties/id/enum/-",
        value: "9",
      },
      {
        op: "move",
        from: formData,
        path: multipart,
      },
      {
        op: "copy",
        from: "/components/schemas/Voucher",
        path: "/components/schemas/VoucherUpdate",
      },
      { op: "remove", path: "/components/schemas/VoucherUpdate/required" },
    ]);

    expect(corrected).toEqual({
      paths: {
        "/Voucher/Factory/uploadTempFile": {
          post: {
            requestBody: {
              content: {
                "multipart/form-data": { schema: { properties: { file: { type: "string" } } } },
              },
            },
          },
        },
      },
      components: {
        schemas: {
          Voucher: {
            required: ["status"],
            properties: { taxRule: { properties: { id: { enum: ["1", "2", "9"] } } } },
          },
          VoucherUpdate: {
            properties: { taxRule: { properties: { id: { enum: ["1", "2", "9"] } } } },
          },
        },
      },
    });
    expect(description.components.schemas.Voucher.required).toEqual([
      "taxType",
      "taxRule",
      "status",
    ]);
  });

  it("reads escaped keys, tilde last", () => {
    expect(applyPatches({ "~1": 1 }, [{ op: "test", path: "/~01", value: 1 }])).toEqual({
      "~1": 1,
    });
  });

  it("fails once the provider changes what a correction tests", () => {
    expect(() =>
      applyPatches(description, [
        { op: "test", path: "/components/schemas/Voucher/required", value: ["status"] },
      ]),
    ).toThrow(
      "Correction 1 (test /components/schemas/Voucher/required): the description no longer holds the tested value",
    );
  });

  it("never overwrites what the provider describes", () => {
    expect(() =>
      applyPatches(description, [{ op: "add", path: "/components/schemas/Voucher", value: {} }]),
    ).toThrow("/components/schemas/Voucher is already described");

    const both = applyPatches(description, [
      {
        op: "copy",
        from: formData,
        path: multipart,
      },
    ]);

    expect(() =>
      applyPatches(both, [
        {
          op: "move",
          from: formData,
          path: multipart,
        },
      ]),
    ).toThrow("is already described");
  });

  it("names what is not described", () => {
    expect(() =>
      applyPatches(description, [
        { op: "replace", path: "/components/schemas/Order/required", value: [] },
      ]),
    ).toThrow(
      "Correction 1 (replace /components/schemas/Order/required): /components/schemas/Order/required is not described",
    );
    expect(() =>
      applyPatches(description, [{ op: "remove", path: "/components/schemas/Voucher/required/3" }]),
    ).toThrow("the list has no position 3");
  });
});
