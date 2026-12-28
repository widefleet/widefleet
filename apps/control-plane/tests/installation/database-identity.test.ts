import { Connector, AuthTypes, IpAddressTypes } from "@google-cloud/cloud-sql-connector";
import { afterEach, expect, it, vi } from "vitest";
import { createNodeDatabase } from "../../src/lib/server/database-node.ts";

afterEach(() => {
  vi.restoreAllMocks();
});

const cloudSql = {
  DATABASE_AUTH: "gcp",
  DATABASE_URL: "postgres://control%40example.iam@cloudsql/platform",
  CLOUD_SQL_INSTANCE: "example:europe-west1:postgres",
} as const;

it("uses the Cloud SQL IAM stream over private IP and closes it with the pool", async () => {
  const stream = () => {
    throw new Error("No live connection expected");
  };

  const get = vi.spyOn(Connector.prototype, "getOptions").mockResolvedValue({ stream });
  const close = vi.spyOn(Connector.prototype, "close");
  const database = await createNodeDatabase(cloudSql);

  try {
    expect(get).toHaveBeenCalledWith({
      authType: AuthTypes.IAM,
      ipType: IpAddressTypes.PRIVATE,
      instanceConnectionName: cloudSql.CLOUD_SQL_INSTANCE,
    });
    expect(database.db.$client.options).toMatchObject({
      user: "control@example.iam",
      database: "platform",
      stream,
    });
  } finally {
    await database.close();
  }

  expect(close).toHaveBeenCalledOnce();
});

it("closes the connector when Cloud SQL setup fails", async () => {
  vi.spyOn(Connector.prototype, "getOptions").mockRejectedValue(new Error("No access"));
  const close = vi.spyOn(Connector.prototype, "close");
  await expect(createNodeDatabase(cloudSql)).rejects.toThrow("No access");
  expect(close).toHaveBeenCalledOnce();
});

it.each([
  "postgres://me:password@db/db",
  "postgres://me@db/db?sslmode=disable",
  "postgres://me@db/db?password=override",
])("rejects password or TLS overrides in %s", async (DATABASE_URL) => {
  await expect(createNodeDatabase({ DATABASE_URL, DATABASE_AUTH: "aws" })).rejects.toThrow();
});
