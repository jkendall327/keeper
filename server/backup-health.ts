import { access, readFile } from "node:fs/promises";
import { join } from "node:path";
import type { BackupHealth } from "../src/system-status.ts";

export interface BackupState {
  checkedAt: string;
  createdAt: string;
  file: string;
  digest: string;
  encryptedDigest: string;
  recipient: string;
  failedAt?: string;
}

export const statePath = (dir: string) => join(dir, "backup-state.json");
export const recipientPath = (dir: string) => join(dir, "backup-recipient.txt");

export async function readBackupState(dir: string): Promise<BackupState | null> {
  try {
    const state = JSON.parse(await readFile(statePath(dir), "utf8")) as BackupState;
    if (!Number.isFinite(Date.parse(state.checkedAt)) || !Number.isFinite(Date.parse(state.createdAt)) ||
        typeof state.file !== "string" || typeof state.recipient !== "string") throw new Error("Invalid backup state");
    return state;
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw err;
  }
}

export async function backupHealth(dir: string, now = Date.now()): Promise<BackupHealth | null> {
  try {
    const state = await readBackupState(dir);
    if (state === null) {
      try { await access(recipientPath(dir)); }
      catch (err) {
        if ((err as NodeJS.ErrnoException).code === "ENOENT") return null;
        throw err;
      }
      return { warning: "No successful encrypted backup yet." };
    }
    const details = { checkedAt: state.checkedAt, createdAt: state.createdAt, file: state.file };
    if (state.failedAt !== undefined) return { ...details, warning: "The last encrypted backup check failed." };
    if (now - Date.parse(state.checkedAt) > 72 * 3600_000) {
      return { ...details, warning: "No successful backup check in the past three days." };
    }
    await access(state.file);
    if ((await readFile(recipientPath(dir), "utf8")).trim() !== state.recipient) {
      return { ...details, warning: "The backup recipient has changed." };
    }
    return { ...details, warning: null };
  } catch {
    return { warning: "The latest encrypted backup or its configuration is unavailable." };
  }
}
