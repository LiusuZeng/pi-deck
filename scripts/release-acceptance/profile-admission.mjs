import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";

const profileFiles = [
  { name: "auth.json", required: true },
  { name: "settings.json", required: true },
  { name: "models.json", required: false },
];
const hash = (bytes) => createHash("sha256").update(bytes).digest("hex");
const profileError = (name, reason) =>
  new Error(
    `PARALLEL_PROFILE_${name.replace(/\.json$/, "").toUpperCase()}_${reason}`,
  );

function readRegularProfileFile(root, { name, required }) {
  const source = path.join(root, name);
  let entry;
  try {
    entry = fs.lstatSync(source);
  } catch (error) {
    if (error.code === "ENOENT" && !required) return undefined;
    throw profileError(name, required ? "REQUIRED" : "NOT_REGULAR");
  }
  if (entry.isSymbolicLink() || !entry.isFile())
    throw profileError(name, "NOT_REGULAR");

  let descriptor;
  try {
    // lstat above gives a useful diagnostic; O_NOFOLLOW keeps a replacement
    // symlink from being opened between that check and the byte snapshot.
    descriptor = fs.openSync(
      source,
      fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW,
    );
    if (!fs.fstatSync(descriptor).isFile())
      throw profileError(name, "NOT_REGULAR");
    return fs.readFileSync(descriptor);
  } catch (error) {
    if (error.message?.startsWith("PARALLEL_PROFILE_")) throw error;
    throw profileError(name, "NOT_REGULAR");
  } finally {
    if (descriptor !== undefined) fs.closeSync(descriptor);
  }
}

function assertNoExternalCodeSettings(settingsBytes) {
  let settings;
  try {
    settings = JSON.parse(settingsBytes.toString("utf8"));
  } catch {
    throw profileError("settings.json", "INVALID_JSON");
  }
  if (!settings || typeof settings !== "object" || Array.isArray(settings))
    throw profileError("settings.json", "INVALID_JSON");

  const inspect = (value) => {
    if (!value || typeof value !== "object") return;
    for (const [key, nested] of Object.entries(value)) {
      // The run copies neither extension nor package trees. A setting capable
      // of loading either would escape the run-owned profile, so reject it.
      if (/extensions?|packages?/i.test(key))
        throw profileError("settings.json", "EXTERNAL_CODE_CONFIGURATION");
      inspect(nested);
    }
  };
  inspect(settings);
}

function readAdmittedProfile(root) {
  const files = new Map();
  for (const profileFile of profileFiles) {
    const bytes = readRegularProfileFile(root, profileFile);
    if (bytes) files.set(profileFile.name, bytes);
  }
  assertNoExternalCodeSettings(files.get("settings.json"));
  return files;
}

const hashes = (files) =>
  Object.fromEntries([...files].map(([name, bytes]) => [name, hash(bytes)]));

export function profileHashes(root) {
  return hashes(readAdmittedProfile(root));
}

export function admitProfile(sourceRoot, targetRoot) {
  const files = readAdmittedProfile(sourceRoot);
  for (const [name, bytes] of files) {
    const target = path.join(targetRoot, name);
    fs.writeFileSync(target, bytes, { mode: 0o600, flag: "wx" });
    fs.chmodSync(target, 0o600);
  }
  const sourceHashes = hashes(files);
  const runHashes = hashes(readAdmittedProfile(targetRoot));
  return {
    sourceHashes,
    runHashes,
    settingsBytes: files.get("settings.json"),
  };
}
