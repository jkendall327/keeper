export type SqlValue = string | number | null | Uint8Array;

/** A row returned by SQLite in object mode */
export type SqlRow = Record<string, SqlValue>;

/**
 * Minimal database adapter matching the three db.exec() call patterns
 * used throughout the codebase. Implemented by
 * server/sqlite-adapter.ts, which tests also use in memory.
 */
export interface SqliteDb {
  /** Execute SQL with no result (INSERT, UPDATE, DELETE, DDL) */
  run(sql: string, bind?: SqlValue[]): void;

  /** Execute SQL, return all matching rows as objects */
  query(sql: string, bind?: SqlValue[]): SqlRow[];

  /** Execute raw SQL string (for multi-statement schema init) */
  execRaw(sql: string): void;

  /** Execute a synchronous callback inside a database transaction. */
  transaction<T>(fn: () => T): T;

  /** Release any native resources held by the adapter. */
  close?(): void;
}
