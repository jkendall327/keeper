import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { mkdir, writeFile } from "node:fs/promises";
import { initializeBackup, runBackup, decryptBackup, testRecovery } from "./scheduled-backup.ts";

process.umask(0o077);
const dir = resolve(process.env["DATA_DIR"] ?? "data");
const output = resolve(process.env["KEEPER_BACKUP_DIR"] ?? join(homedir(), "Documents", "Keeper Backups"));
const keyDir = join(homedir(), ".local", "share", "keeper-backup");
const [, , command, file, destination] = process.argv;
const key = process.env["KEEPER_RECOVERY_FILE"] ?? join(keyDir, "recovery.txt");

if (command === "init") {
  await mkdir(keyDir, { recursive: true, mode: 0o700 });
  await initializeBackup(dir, key);
  console.log("Save the private recovery key in your password manager:", key);
} else if (command === "run") {
  const result = await runBackup(dir, output);
  console.log(result.created ? "Created encrypted backup" : "Verified unchanged backup", result.file);
} else if (command === "verify" && file !== undefined) {
  await testRecovery(await decryptBackup(file, key), dir);
  console.log("Decryption and isolated restore checks passed.");
} else if (command === "decrypt" && file !== undefined && destination !== undefined) {
  const archive = await decryptBackup(file, key);
  await writeFile(destination, archive, { mode: 0o600, flag: "wx" });
  console.log("Open the decrypted ZIP in Settings → Backup & Import.");
} else {
  throw new Error("Use init, run, verify FILE or decrypt FILE OUTPUT");
}
