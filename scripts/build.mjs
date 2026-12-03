import { build as viteBuild } from "vite";
import { build } from "esbuild";
import { readdir, readFile, mkdir } from "node:fs/promises";
import { extname, join } from "node:path";

await viteBuild();
const types = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".svg": "image/svg+xml",
  ".woff2": "font/woff2",
  ".png": "image/png",
  ".ico": "image/x-icon",
  ".txt": "text/plain; charset=utf-8",
};
const assets = {};
async function walk(directory, prefix = "") {
  for (const entry of await readdir(directory, { withFileTypes: true })) {
    const path = join(directory, entry.name),
      relative = prefix + "/" + entry.name;
    if (entry.isDirectory()) await walk(path, relative);
    else
      assets[relative] = {
        body: (await readFile(path)).toString("base64"),
        type: types[extname(path)] ?? "application/octet-stream",
      };
  }
}
await walk("dist");
await mkdir(".neon-build", { recursive: true });
await build({
  entryPoints: ["server/index.ts"],
  outfile: ".neon-build/index.mjs",
  bundle: true,
  platform: "node",
  format: "esm",
  target: "node24",
  minify: true,
  external: ["pg-native", "bufferutil", "utf-8-validate"],
  banner: {
    js: 'import {createRequire as __createRequire} from "node:module"; const require=__createRequire(import.meta.url);',
  },
  plugins: [
    {
      name: "web-assets",
      setup(build) {
        build.onLoad({ filter: /server\/web-assets\.ts$/ }, () => ({
          contents: `export default ${JSON.stringify(assets)}`,
          loader: "js",
        }));
      },
    },
  ],
});
console.log(
  `Bundled ${Object.keys(assets).length} static assets with the Neon Function.`,
);
