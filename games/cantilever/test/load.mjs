// Loads the shared scripts the way Tango does: plain scripts in one global scope.
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import vm from "node:vm";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");

export function loadScripts(paths) {
  const context = vm.createContext({
    Math,
    JSON,
    Object,
    Array,
    Number,
    String,
    Infinity,
    console,
  });
  for (const path of paths) {
    vm.runInContext(readFileSync(join(root, path), "utf8"), context, {
      filename: path,
    });
  }
  return context;
}
