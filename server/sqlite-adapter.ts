import Database from "better-sqlite3";
import { linkSync, renameSync, existsSync } from "node:fs";
import type { SqliteDb, SqlRow, SqlValue } from "../src/db/sqlite-db.ts";

export interface ServerSqliteAdapter extends SqliteDb {
  backup(destinationPath: string): Promise<void>;
  replaceDatabase(sourcePath: string): Promise<void>;
  close(): void;
}

export function createSqliteAdapter(filePath: string): ServerSqliteAdapter {
  let db = openDatabase(filePath);

  function reopen() {
    db = openDatabase(filePath);
  }

  return {
    run(sql: string, bind?: SqlValue[]) {
      if (bind !== undefined && bind.length > 0) {
        db.prepare(sql).run(...bind);
      } else {
        db.exec(sql);
      }
    },

    query(sql: string, bind?: SqlValue[]): SqlRow[] {
      const stmt = db.prepare(sql);
      const rows =
        bind !== undefined && bind.length > 0
          ? stmt.all(...bind)
          : stmt.all();
      return rows as SqlRow[];
    },

    execRaw(sql: string) {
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
  return db;
}
