import { readFile } from "node:fs/promises";
import type { Configuration } from "./config.ts";
import { createDatabase, createPoolDatabase } from "./database.ts";

type Connection = Pick<Configuration, "DATABASE_URL" | "DATABASE_AUTH" | "CLOUD_SQL_INSTANCE">;

// Keep the provider SDKs out of the Worker and use the same credentials for migrations and queries.
export const createNodeDatabase = async (configuration: Connection, max = 10) => {
  const provider = configuration.DATABASE_AUTH;

  if (!provider) return createDatabase(configuration, max);

  const url = new URL(configuration.DATABASE_URL);
  const user = decodeURIComponent(url.username);
  const database = decodeURIComponent(url.pathname.slice(1));

  if (
    !["postgres:", "postgresql:"].includes(url.protocol) ||
    !user ||
    !database ||
    !url.hostname ||
    url.password ||
    url.hash ||
    database.includes("/")
  )
    throw new Error("Use a passwordless PostgreSQL URL with a user, host and database");

  // pg parses a connectionString last, which could override the password callback or TLS settings.
  if (provider === "gcp") {
    const instanceConnectionName = configuration.CLOUD_SQL_INSTANCE;

    if (!instanceConnectionName || url.hostname !== "cloudsql" || url.port || url.search)
      throw new Error("Set CLOUD_SQL_INSTANCE and use postgres://USER@cloudsql/DATABASE");

    const { Connector, AuthTypes, IpAddressTypes } =
      await import("@google-cloud/cloud-sql-connector");

    const connector = new Connector();

    try {
      const options = await connector.getOptions({
        instanceConnectionName,
        authType: AuthTypes.IAM,
        ipType: IpAddressTypes.PRIVATE,
      });

      const pool = createPoolDatabase({ ...options, user, database, ssl: false }, max);

      return {
        db: pool.db,
        close: async () => {
          try {
            await pool.close();
          } finally {
            connector.close();
          }
        },
      };
    } catch (cause) {
      connector.close();
      throw cause;
    }
  }

  for (const [key, value] of url.searchParams) {
    if (key !== "sslrootcert" && !(key === "sslmode" && value === "verify-full"))
      throw new Error(
        "Only sslmode=verify-full and sslrootcert are supported for database identities",
      );
  }

  const root = url.searchParams.get("sslrootcert");

  const ssl = root
    ? { ca: await readFile(root, "utf8"), rejectUnauthorized: true }
    : { rejectUnauthorized: true };

  const host = url.hostname;
  const port = Number(url.port || 5432);
  const connection = { user, database, host, port, ssl };

  if (provider === "aws") {
    const { Signer } = await import("@aws-sdk/rds-signer");
    const signer = new Signer({ username: user, hostname: host, port });

    return createPoolDatabase({ ...connection, password: () => signer.getAuthToken() }, max);
  }

  const { WorkloadIdentityCredential } = await import("@azure/identity");
  const identity = new WorkloadIdentityCredential();

  return createPoolDatabase(
    {
      ...connection,
      password: async () =>
        (await identity.getToken("https://ossrdbms-aad.database.windows.net/.default")).token,
    },
    max,
  );
};
