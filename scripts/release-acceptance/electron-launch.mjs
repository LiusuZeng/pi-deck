import { fileURLToPath } from "node:url";
import fs from "node:fs";
import path from "node:path";
import { createHash } from "node:crypto";
import { createRequire } from "node:module";

export const archiveResponsePreload = fileURLToPath(
  new URL("./archive-response-gate.cjs", import.meta.url),
);
export const headlessPreload = fileURLToPath(
  new URL("./headless-electron-policy.cjs", import.meta.url),
);

// Playwright discards NODE_OPTIONS. Electron's explicit Node preload arguments
// are also the mechanism Playwright uses for its own loader.
export function acceptanceElectronArgs(mainEntry) {
  if (typeof mainEntry !== "string" || !mainEntry.startsWith("/"))
    throw new Error("Absolute Electron entry required");
  return ["-r", headlessPreload, "-r", archiveResponsePreload, mainEntry];
}

export function launchProofInputHashes(repo) {
  const checkout = fs.realpathSync(repo);
  const here = path.dirname(fileURLToPath(import.meta.url));
  const require = createRequire(path.join(checkout, "package.json"));
  const inputs = new Map();

  // Bind the complete portable harness tree, including the runtime, native
  // helper, probe, observer, and launcher added by sibling slices. Keys are
  // logical names only: evidence must not disclose local checkout paths.
  addTree(inputs, here, "release-acceptance");
  addTree(inputs, path.join(checkout, "src"), "production-source");
  addFile(
    inputs,
    path.join(checkout, "package.json"),
    "production/package.json",
  );
  addFile(
    inputs,
    path.join(checkout, "package-lock.json"),
    "production/package-lock.json",
  );
  addFile(inputs, fs.realpathSync(process.execPath), "runtime/node");
  addFile(inputs, fs.realpathSync(require("electron")), "runtime/electron");
  addFile(
    inputs,
    fs.realpathSync(
      path.join(
        path.dirname(require.resolve("playwright-core")),
        "lib",
        "coreBundle.js",
      ),
    ),
    "runtime/playwright-core",
  );

  return Object.fromEntries(
    [...inputs].sort(([left], [right]) => left.localeCompare(right)),
  );
}

function addTree(inputs, root, prefix) {
  for (const entry of fs
    .readdirSync(root, { withFileTypes: true })
    .sort((left, right) => left.name.localeCompare(right.name))) {
    const file = path.join(root, entry.name);
    const key = `${prefix}/${entry.name}`;
    if (entry.isDirectory()) addTree(inputs, file, key);
    else if (entry.isFile()) addFile(inputs, file, key);
    else throw new Error(`Unsafe proof input: ${key}`);
  }
}

function addFile(inputs, file, key) {
  const stat = fs.lstatSync(file);
  if (!stat.isFile())
    throw new Error(`Proof input is not a regular file: ${key}`);
  inputs.set(
    key,
    createHash("sha256").update(fs.readFileSync(file)).digest("hex"),
  );
}

// Retain diagnostics privately; never print provider messages/stacks to stdout.
export function privateFailureDetails(error) {
  return {
    name: String(error?.name ?? "Error").slice(0, 128),
    code: typeof error?.code === "string" ? error.code.slice(0, 128) : null,
    message: String(error?.message ?? error).slice(0, 8192),
    stack:
      typeof error?.stack === "string" ? error.stack.slice(0, 16384) : null,
  };
}
