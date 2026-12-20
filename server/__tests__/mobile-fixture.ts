// Used by the Android integration test. Only listen on loopback and use a disposable database.
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { createFileBackedTestApp } from "./test-app.ts";
import { createMobileServer, registerMobileRoutes } from "../mobile.ts";

const test = await createFileBackedTestApp();
if (test.mediaDir === undefined) throw new Error("Expected disposable media directory");
const file = join(test.mediaDir, "fixture.key");
await writeFile(file, "android-integration-test-key");
const mobile = await createMobileServer(file);
registerMobileRoutes(mobile, test.db, test.media, () => undefined);
const address = await mobile.listen({ host: "127.0.0.1", port: 0 });
console.log(address);
process.stdin.resume();
process.stdin.on("end", () => {
  void (async () => {
    await mobile.close();
    await test.app.close();
    await test.cleanup?.();
  })();
});
