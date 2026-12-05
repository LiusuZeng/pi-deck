import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import {
  configureArchiveFixture,
  validateUnarmedArchiveFixture,
} from "./sm016-archive-fixture.mjs";

test("SM-016 archive fixture is unarmed and immutable after postflight", () => {
  const root = mkdtempSync(path.join(os.tmpdir(), "sm016-archive-"));
  const evidence = path.join(root, "evidence");
  const privateRoot = path.join(evidence, "private");
  mkdirSync(privateRoot, { recursive: true });
  const env = {};
  const fixture = configureArchiveFixture({
    launchEnv: env,
    evidence,
    privateRoot,
  });
  assert.equal(fixture.control.armed, false);
  assert.equal(fixture.control.workspaceId, null);
  assert.deepEqual(fixture.control.runtimeIds, []);
  assert.equal(env.PD_ACCEPT_ARCHIVE_CONTROL, fixture.controlFile);
  assert.deepEqual(validateUnarmedArchiveFixture(fixture), {
    controlUnchanged: true,
    auditUnchanged: true,
    releaseAbsent: true,
    noArchiveHold: true,
  });
  writeFileSync(fixture.auditFile, "unexpected\n");
  assert.throws(
    () => validateUnarmedArchiveFixture(fixture),
    /SM016_ARCHIVE_AUDIT_MUTATED/,
  );
});
