// Each user's sevdesk API token, whether sevdesk refused it, each user's
// approval level, and the single-use tickets of connections started from
// Widefleet. Each app initializes its own tables on first use.
const schema = [
  `CREATE TABLE IF NOT EXISTS api_token (
    userId TEXT PRIMARY KEY NOT NULL, apiToken TEXT NOT NULL, rejected INTEGER NOT NULL,
    savedAt INTEGER NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS verification (
    id TEXT PRIMARY KEY NOT NULL, identifier TEXT NOT NULL, value TEXT NOT NULL,
    expiresAt DATE NOT NULL, createdAt DATE NOT NULL, updatedAt DATE NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS approval_level (userId TEXT PRIMARY KEY NOT NULL, level TEXT NOT NULL)`,
  `CREATE INDEX IF NOT EXISTS verification_identifier ON verification (identifier)`,
];

const initialized = new WeakSet<D1Database>();

export const initialize = async (database: D1Database) => {
  if (initialized.has(database)) return;
  // Share only completion, not an in-flight promise owned by another Worker request.
  await database.batch(schema.map((statement) => database.prepare(statement)));
  initialized.add(database);
};
