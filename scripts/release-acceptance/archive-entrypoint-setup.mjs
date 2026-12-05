import { createHash } from "node:crypto";
import { writeFileSync } from "node:fs";
import path from "node:path";

const sha256 = (value) => createHash("sha256").update(value).digest("hex");

/**
 * The one setup boundary shared by every acceptance entry point that installs
 * the archive-response preload. Callers own their control policy; this owns
 * the private files and the exact launch-environment binding.
 */
export function configureArchiveEntryPoint({
  launchEnv,
  evidence,
  privateRoot,
  control,
}) {
  if (!launchEnv || !evidence || !privateRoot || !control)
    throw new Error("ARCHIVE_ENTRYPOINT_SETUP_INPUT_REQUIRED");
  const controlFile = path.join(privateRoot, "archive-control.json");
  const auditFile = path.join(evidence, "archive-response-audit.jsonl");
  const releaseFile = path.join(privateRoot, "archive.release");
  const completeControl = Object.freeze({ ...control, releaseFile });
  const controlBytes = Buffer.from(JSON.stringify(completeControl));
  const auditBytes = Buffer.alloc(0);
  writeFileSync(controlFile, controlBytes, { mode: 0o600, flag: "wx" });
  writeFileSync(auditFile, auditBytes, { mode: 0o600, flag: "wx" });
  Object.assign(launchEnv, {
    PD_ACCEPT_ARCHIVE_CONTROL: controlFile,
    PD_ACCEPT_ARCHIVE_AUDIT: auditFile,
  });
  return Object.freeze({
    control: completeControl,
    controlFile,
    controlBytes,
    controlSha256: sha256(controlBytes),
    auditFile,
    auditBytes,
    auditSha256: sha256(auditBytes),
    releaseFile,
  });
}
