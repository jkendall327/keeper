import Database from "better-sqlite3";
import { linkSync, renameSync, existsSync } from "node:fs";
import type { SqliteDb, SqlRow, SqlValue } from "../src/db/sqlite-db.ts";

export interface ServerSqliteAdapter extends SqliteDb {
  backup(destinationPath: string): Promise<void>;
  replaceDatabase(sourcePath: string): Promise<void>;
  close(): void;
}

// Search builds a few statements per combination of filters. Everything else is fixed.
const MAX_STATEMENTS = 200;

export function createSqliteAdapter(filePath: string): ServerSqliteAdapter {
  let db = openDatabase(filePath);
  const statements = new Map<string, Database.Statement<SqlValue[], SqlRow>>();

  function reopen() {
    statements.clear();
    db = openDatabase(filePath);
  }

  function prepare(sql: string) {
    let statement = statements.get(sql);
    if (statement === undefined) {
      if (statements.size >= MAX_STATEMENTS) statements.clear();
      statement = db.prepare<SqlValue[], SqlRow>(sql);
      statements.set(sql, statement);
    }
    return statement;
  }

  return {
    run(sql: string, bind: SqlValue[] = []) {
      prepare(sql).run(...bind);
    },

    query(sql: string, bind: SqlValue[] = []): SqlRow[] {
      return prepare(sql).all(...bind);
    },

    execRaw(sql: string) {
      // This may change the schema under a prepared SELECT *.
      statements.clear();
      db.exec(sql);
    },

    transaction<T>(fn: () => T): T {
      return db.transaction(fn)();
    },

    async backup(destinationPath: string) {
      await db.backup(destinationPath);
    },

    replaceDatabase(sourcePath: string) {
      // Both paths are on the same filesystem. Never copy into a live DB or
      // discard a WAL that another process may still have open.
      const previous = sourcePath + ".previous";
      db.close();
      try {
        if (existsSync(filePath + "-wal") || existsSync(filePath + "-shm")) {
          throw new Error("Close other connections to Keeper before restoring");
        }
        linkSync(filePath, previous);
        renameSync(sourcePath, filePath);
        try {
          reopen();
        } catch (error) {
          renameSync(previous, filePath);
          throw error;
        }
      } catch (error) {
        reopen();
        throw error;
      }
      return Promise.resolve();
    },

    close() {
      db.close();
    },
  };
}

function openDatabase(filePath: string): Database.Database {
  const db = new Database(filePath);
  db.pragma("journal_mode = WAL");
  db.pragma("foreign_keys = ON");
  // In WAL mode better-sqlite3 defaults to NORMAL, where losing power can undo
  // a commit. The phone drops its copy of a note as soon as we acknowledge it.
  db.pragma("synchronous = FULL");
  return db;
}
