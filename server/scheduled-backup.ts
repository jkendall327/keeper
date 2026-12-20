import { Encrypter, Decrypter, generateX25519Identity, identityToRecipient } from "age-encryption";
import Database from "better-sqlite3";
import { existsSync } from "node:fs";
import { createHash, randomUUID } from "node:crypto";
import { mkdir, mkdtemp, readFile, readdir, rename, rm, unlink, writeFile } from "node:fs/promises";
import { basename, join, resolve } from "node:path";
import { createBackupArchive, stageRestore } from "./backup-service.ts";
import { readKeeperArchive } from "./keeper-archive.ts";
import { readBackupState, recipientPath, statePath, type BackupState } from "./backup-health.ts";

const digest = (data: Uint8Array | string) => createHash("sha256").update(data).digest("hex");
const privateFile = { mode: 0o600, flag: "wx", flush: true } as const;

export async function initializeBackup(dir: string, key: string) {
  if (existsSync(recipientPath(dir)) || existsSync(statePath(dir))) {
    throw new Error("Backups are already configured. Use the existing recovery key.");
  }
  const identity = await generateX25519Identity();
  const recipient = await identityToRecipient(identity);
  await writeFile(key, identity + "\n", privateFile);
  await writeFile(recipientPath(dir), recipient + "\n", privateFile);
}

export async function decryptBackup(file: string, key: string) {
  const decrypter = new Decrypter();
  decrypter.addIdentity((await readFile(key, "utf8")).trim());
  return Buffer.from(await decrypter.decrypt(await readFile(file)));
}

// Names include the recipient fingerprint. Never rotate another key's files,
// manual exports or unrelated files in the same directory.
export function expiredBackups(names: string[], prefix: string, now: Date): string[] {
  const groups = [new Set<string>(), new Set<string>(), new Set<string>()];
  const limits = [14, 8, 12];
  const expired: string[] = [];
  for (const name of [...names].sort().reverse()) {
    if (!name.startsWith(prefix)) continue;
    const suffix = name.slice(prefix.length);
    if (!/^\d{4}-\d\d-\d\dT\d\d-\d\d-\d\d-\d{3}Z-[a-f0-9]{12}\.keeper\.zip\.age$/.test(suffix)) continue;
    const day = suffix.slice(0, 10);
    const stamp = Date.parse(day);
    if (!Number.isFinite(stamp) || stamp > now.getTime()) continue;
    // Monday weeks. A single archive can satisfy more than one retention tier.
    const keys = [day, String(Math.floor((stamp / 86400000 + 3) / 7)), day.slice(0, 7)];
    let keep = false;
    for (const [i, seen] of groups.entries()) {
      const bucket = keys[i] ?? "";
      if (seen.size < (limits[i] ?? 0) && !seen.has(bucket)) {
        seen.add(bucket);
        keep = true;
      }
    }
    if (!keep) expired.push(name);
  }
  return expired;
}

async function record(dir: string, state: BackupState) {
  const temp = statePath(dir) + "." + randomUUID();
  await writeFile(temp, JSON.stringify(state), privateFile);
  await rename(temp, statePath(dir));
}

export async function testRecovery(archive: Buffer, dir: string) {
  const scratch = await mkdtemp(join(dir, ".keeper-drill-"));
  try {
    const restored = await stageRestore(archive, scratch);
    if (!restored.full) throw new Error("Scheduled backups must include media");
  } finally {
    await rm(scratch, { recursive: true, force: true });
  }
}

export async function runBackup(dir: string, output: string, now = new Date()) {
  const previous = await readBackupState(dir);
  let latest = previous;
  const checkedAt = now.toISOString();
  try {
    const recipient = (await readFile(recipientPath(dir), "utf8")).trim();
    if (previous !== null && previous.recipient !== recipient) throw new Error("Backup recipient changed. Check the recovery key.");
    const prefix = "keeper-" + digest(recipient).slice(0, 12) + "-";
    const archive = await createBackupArchive({
      db: { async backup(path) {
        const db = new Database(join(dir, "keeper.sqlite3"), { readonly: true, fileMustExist: true });
        try { await db.backup(path); } finally { db.close(); }
      } },
      dataDir: dir, mediaDir: join(dir, "media"), includeMedia: true, createdAt: checkedAt,
    });
    await testRecovery(archive, dir);
    // Ignore the manifest's clock. Include the SQLite snapshot and every media byte.
    const hash = createHash("sha256");
    for (const [name, data] of readKeeperArchive(archive)) {
      if (name !== "manifest.json") hash.update(JSON.stringify([name, data.length])).update(data);
    }
    const fingerprint = hash.digest("hex");
    await mkdir(output, { recursive: true, mode: 0o700 });
    if (previous?.digest === fingerprint && previous.file === resolve(output, basename(previous.file)) &&
        await readFile(previous.file).then(data => digest(data) === previous.encryptedDigest, () => false)) {
      const { failedAt: _failedAt, ...good } = previous;
      await record(dir, { ...good, checkedAt });
      return { file: previous.file, created: false };
    }
    const encrypter = new Encrypter();
    encrypter.addRecipient(recipient);
    const encrypted = await encrypter.encrypt(archive);
    const encryptedDigest = digest(encrypted);
    const filename = prefix + checkedAt.replace(/[:.]/g, "-") + "-" + encryptedDigest.slice(0, 12) + ".keeper.zip.age";
    const file = resolve(output, filename);
    const temp = file + ".partial";
    await writeFile(temp, encrypted, privateFile);
    try {
      if (digest(await readFile(temp)) !== encryptedDigest) throw new Error("Backup write verification failed");
      await rename(temp, file);
    } finally {
      await rm(temp, { force: true });
    }
    latest = { checkedAt, createdAt: checkedAt, file, digest: fingerprint, encryptedDigest, recipient };
    await record(dir, latest);
    for (const name of expiredBackups(await readdir(output), prefix, now)) {
      if (name !== filename) await unlink(join(output, name));
    }
    return { file, created: true };
  } catch (error) {
    if (latest !== null) await record(dir, { ...latest, failedAt: checkedAt });
    throw error;
  }
}
