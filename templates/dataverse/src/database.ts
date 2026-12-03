// Better Auth's core SQLite schema, with one provider account per Widefleet user,
// each user's approval level, and each user's access tokens for Dataverse
// environments, encrypted with the app's keys. Each app initializes its own tables on first use.
const schema = [
  `CREATE TABLE IF NOT EXISTS "user" (
    id TEXT PRIMARY KEY NOT NULL, name TEXT NOT NULL, email TEXT NOT NULL UNIQUE,
    emailVerified INTEGER NOT NULL, image TEXT, providerEmail TEXT, createdAt DATE NOT NULL, updatedAt DATE NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS session (
    id TEXT PRIMARY KEY NOT NULL, expiresAt DATE NOT NULL, token TEXT NOT NULL UNIQUE,
    createdAt DATE NOT NULL, updatedAt DATE NOT NULL, ipAddress TEXT, userAgent TEXT,
    userId TEXT NOT NULL REFERENCES "user" (id) ON DELETE CASCADE
  )`,
  `CREATE TABLE IF NOT EXISTS account (
    id TEXT PRIMARY KEY NOT NULL, accountId TEXT NOT NULL, providerId TEXT NOT NULL,
    userId TEXT NOT NULL REFERENCES "user" (id) ON DELETE CASCADE,
    accessToken TEXT, refreshToken TEXT, idToken TEXT,
    accessTokenExpiresAt DATE, refreshTokenExpiresAt DATE, scope TEXT, password TEXT,
    createdAt DATE NOT NULL, updatedAt DATE NOT NULL,
    UNIQUE (userId, providerId), UNIQUE (providerId, accountId)
  )`,
  `CREATE TABLE IF NOT EXISTS verification (
    id TEXT PRIMARY KEY NOT NULL, identifier TEXT NOT NULL, value TEXT NOT NULL,
    expiresAt DATE NOT NULL, createdAt DATE NOT NULL, updatedAt DATE NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS approval_level (userId TEXT PRIMARY KEY NOT NULL, level TEXT NOT NULL)`,
  `CREATE TABLE IF NOT EXISTS approved_app (
    userId TEXT NOT NULL, appId TEXT NOT NULL, origin TEXT NOT NULL, PRIMARY KEY (userId, appId)
  )`,
  `CREATE TABLE IF NOT EXISTS resource_token (
    userId TEXT NOT NULL REFERENCES "user" (id) ON DELETE CASCADE, resource TEXT NOT NULL,
    accessToken TEXT NOT NULL, expiresAt INTEGER NOT NULL, PRIMARY KEY (userId, resource)
  )`,
  `CREATE INDEX IF NOT EXISTS session_userId ON session (userId)`,
  `CREATE INDEX IF NOT EXISTS verification_identifier ON verification (identifier)`,
];

const initialized = new WeakSet<D1Database>();

export const initialize = async (database: D1Database) => {
  if (initialized.has(database)) return;
  // Share only completion, not an in-flight promise owned by another Worker request.
  await database.batch(schema.map((statement) => database.prepare(statement)));
  initialized.add(database);
};

export const ensureUser = async (database: D1Database, id: string, name: string) => {
  const now = Date.now();
  await database
    .prepare(
      `INSERT INTO "user" (id, name, email, emailVerified, createdAt, updatedAt)
       VALUES (?, ?, ?, 0, ?, ?) ON CONFLICT (id) DO NOTHING`,
    )
    .bind(id, name, `${id}@widefleet.invalid`, now, now)
    .run();
};
