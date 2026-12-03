import { readdir, readFile } from "node:fs/promises";
import { createHash } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";
export async function waitForDeployment(base) {
  const hash = (bytes) => createHash("sha256").update(bytes).digest("hex");
  const files = [];
  async function walk(directory, prefix = "") {
    for (const entry of await readdir(directory, { withFileTypes: true })) {
      const path = `${directory}/${entry.name}`,
        relative = `${prefix}/${entry.name}`;
      if (entry.isDirectory()) await walk(path, relative);
      else
        files.push({
          path: relative === "/index.html" ? "/" : relative,
          hash: hash(await readFile(path)),
        });
    }
  }
  await walk("dist");
  let stable = 0;
  for (let attempt = 0; attempt < 60; attempt++) {
    const results = await Promise.all(
      files.map(async (file) => {
        try {
          const response = await fetch(base + file.path, {
            cache: "no-store",
            signal: AbortSignal.timeout(10000),
          });
          return (
            response.ok &&
            hash(Buffer.from(await response.arrayBuffer())) === file.hash
          );
        } catch {
          return false;
        }
      }),
    );
    const health = await fetch(base + "/api/health", {
      signal: AbortSignal.timeout(15000),
    })
      .then((r) => r.ok)
      .catch(() => false);
    stable = results.every(Boolean) && health ? stable + 1 : 0;
    if (stable >= 3) {
      console.log("Deployment HTML, assets, and health verified.");
      return;
    }
    await delay(3000);
  }
  throw new Error("Deployment did not become consistent");
}
if (import.meta.url === new URL(process.argv[1], "file://").href)
  await waitForDeployment(process.argv[2]);
