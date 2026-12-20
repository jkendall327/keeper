import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";

// Hash the final signed bytes. Publish the metadata only after moving the APK.
const [, , metadata, apk] = process.argv;
const { applicationId, elements } = JSON.parse(await readFile(metadata, "utf8"));
const [{ versionCode, versionName }] = elements;
if (applicationId !== "dev.keeper.mobile" || elements.length !== 1 ||
    !Number.isSafeInteger(versionCode) || !versionName) throw new Error("Unexpected Android build metadata");
const bytes = await readFile(apk);
const notes = JSON.parse(await readFile(new URL("./releases.json", import.meta.url), "utf8"));
console.log(JSON.stringify({
  versionCode, versionName, bytes: bytes.length, sha256: createHash("sha256").update(bytes).digest("hex"),
  history: Object.entries(notes).slice(0, 5).map(([version, text]) => ({ version, text })),
}));
