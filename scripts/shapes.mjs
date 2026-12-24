#!/usr/bin/env node
// The Shape Reader on a folder: what its routes, calls, queues and events send and expect, and whether two repositories' handoffs match.
//   node scripts/shapes.mjs scan <dir>
//   node scripts/shapes.mjs pair <dirA> <dirB> [--test] [--json] [--proposals file.json] [--fail-on-mismatch]
// Bundles src/lib/shapes/cli.ts with esbuild into .cache/ and runs it from this repository, so it works on any folder.
// Reads files inside the folders only; runs nothing, sends nothing, writes only its own build output under .cache/.
import { build } from "esbuild";
import { mkdirSync } from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
mkdirSync(path.join(root, ".cache"), { recursive: true });
const outfile = path.join(root, ".cache", "shapes-cli.mjs");
await build({
  stdin: { contents: 'export { runCli } from "./src/lib/shapes/cli.ts";', resolveDir: root, loader: "ts" },
  outfile, bundle: true, platform: "node", format: "esm", target: "node22", logLevel: "error",
  alias: { "@": path.join(root, "src") }, external: ["web-tree-sitter", "tree-sitter-wasms"],
  banner: { js: 'import { createRequire as __cr } from "node:module"; const require = __cr(import.meta.url);' },
});
process.env.TWIN_ROOT = root;
const { runCli } = await import(pathToFileURL(outfile).href);
const r = await runCli(process.argv.slice(2));
if (r.out) process.stdout.write(r.out + "\n");
if (r.err) process.stderr.write(r.err + "\n");
process.exitCode = r.code;
