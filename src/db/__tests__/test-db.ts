import { createSqliteAdapter } from '../../../server/sqlite-adapter.ts';
import type { SqliteDb } from '../sqlite-db.ts';

/** An empty in-memory database using the same adapter as the server. */
export function createTestDb(): SqliteDb {
  return createSqliteAdapter(':memory:');
}
