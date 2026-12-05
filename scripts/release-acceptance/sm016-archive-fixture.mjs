import { createHash, randomUUID } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { configureArchiveEntryPoint } from "./archive-entrypoint-setup.mjs";

const sha256 = (value) => createHash("sha256").update(value).digest("hex");

/**
 * Configure the maintained archive-response preload with an inert SM-016
 * fixture. SM-016 never arms or redirects this fixture: it proves installation
 * without turning intervention acceptance into archive-hold acceptance.
 */
export function configureArchiveFixture({ launchEnv, evidence, privateRoot }) {
  const fixture = configureArchiveEntryPoint({
    launchEnv,
    evidence,
    privateRoot,
    control: {
      runId: `sm016-${randomUUID()}`,
      armed: false,
      workspaceId: null,
      runtimeIds: [],
    },
  });
  return Object.freeze({
    ...fixture,
    controlSha256: sha256(fixture.controlBytes),
    auditSha256: sha256(fixture.auditBytes),
  });
}

/** Reject any postflight mutation, audit, release, or accidental archive hold. */
export function validateUnarmedArchiveFixture(fixture) {
  if (
    !fixture ||
    fixture.control.armed !== false ||
    fixture.control.workspaceId !== null ||
    fixture.control.runtimeIds.length !== 0
  )
    throw new Error("SM016_ARCHIVE_FIXTURE_NOT_UNARMED");
  const controlBytes = readFileSync(fixture.controlFile);
  const auditBytes = readFileSync(fixture.auditFile);
  if (
    !controlBytes.equals(fixture.controlBytes) ||
    sha256(controlBytes) !== fixture.controlSha256
  )
    throw new Error("SM016_ARCHIVE_CONTROL_MUTATED");
  if (
    !auditBytes.equals(fixture.auditBytes) ||
    sha256(auditBytes) !== fixture.auditSha256
  )
    throw new Error("SM016_ARCHIVE_AUDIT_MUTATED");
  if (existsSync(fixture.releaseFile))
    throw new Error("SM016_ARCHIVE_FIXTURE_ACTIVATED");
  return {
    controlUnchanged: true,
    auditUnchanged: true,
    releaseAbsent: true,
    noArchiveHold: true,
  };
}
