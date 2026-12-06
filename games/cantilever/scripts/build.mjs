// Writes Cantilever.tango/document.json from src/ (scripts/document.mjs makes it).
// Run with `node scripts/build.mjs`; `--check` fails if the committed document differs
// from what would be written, or if the document folder holds anything else.

import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { counts, documentJSON, outputCount } from "./document.mjs";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const outputs = new Map([["Cantilever.tango/document.json", documentJSON]]);

function listFiles(dir) {
  if (!existsSync(dir)) return [];
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    return statSync(path).isDirectory() ? listFiles(path) : [path];
  });
}

if (process.argv.includes("--check")) {
  const stale = [];
  for (const [path, contents] of outputs) {
    const full = join(root, path);
    if (!existsSync(full) || readFileSync(full, "utf8") !== contents)
      stale.push(path);
  }
  for (const file of listFiles(join(root, "Cantilever.tango"))) {
    const path = relative(root, file);
    if (!outputs.has(path)) stale.push(`${path} (not generated)`);
  }
  if (stale.length) {
    console.error(
      `Out of date; run node scripts/build.mjs:\n  ${stale.join("\n  ")}`,
    );
    process.exit(1);
  }
  console.log("Cantilever build is up to date.");
} else {
  rmSync(join(root, "Cantilever.tango"), { recursive: true, force: true });
  for (const [path, contents] of outputs) {
    const full = join(root, path);
    mkdirSync(dirname(full), { recursive: true });
    writeFileSync(full, contents);
  }
  for (const c of counts)
    console.log(
      `Chapter ${c.chapter}: ${c.objects} objects, ${c.moving} moving, ${c.cables} cables into its scene`,
    );
  console.log(`Engine outputs: ${outputCount}. Wrote ${outputs.size} file.`);
}
