import assert from "node:assert/strict";
import {
  chmodSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  symlinkSync,
} from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import {
  prepareEvidenceDirectory,
  createEvidenceLeaf,
} from "./evidence-directory.mjs";

test("internal proof leaves require trusted parents, no containment, and no reuse", (t) => {
  const directory = temporaryDirectory(t);
  const repo = path.join(directory, "repo");
  const base = path.join(directory, "base");
  ownerOnly(repo, base);
  const inside = path.join(repo, "proof");
  assert.throws(
    () => createEvidenceLeaf(inside, repo),
    /EVIDENCE_INSIDE_REPOSITORY/,
  );
  assert.equal(existsSync(inside), false);
  const proof = createEvidenceLeaf(path.join(base, "proof"), repo);
  assert.equal(lstatSync(proof).mode & 0o777, 0o700);
  assert.throws(() => createEvidenceLeaf(proof, repo), /EEXIST/);
  const alias = path.join(base, "alias");
  symlinkSync(repo, alias);
  assert.throws(() => createEvidenceLeaf(alias, repo), /EEXIST/);
  assert.equal(lstatSync(alias).isSymbolicLink(), true);
  chmodSync(base, 0o755);
  const rejected = path.join(base, "untrusted-proof");
  assert.throws(
    () => createEvidenceLeaf(rejected, repo),
    /EVIDENCE_BASE_UNTRUSTED/,
  );
  assert.equal(existsSync(rejected), false);
});

function temporaryDirectory(t) {
  const directory = mkdtempSync(
    path.join(os.tmpdir(), "pi-deck-evidence-test-"),
  );
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  return directory;
}

function ownerOnly(...directories) {
  for (const directory of directories) mkdirSync(directory, { mode: 0o700 });
}

test("rejects an existing evidence-base symlink", (t) => {
  const directory = temporaryDirectory(t);
  const target = path.join(directory, "target");
  const alias = path.join(directory, "alias");
  const repo = path.join(directory, "repo");
  ownerOnly(target, repo);
  symlinkSync(target, alias);
  assert.throws(
    () => prepareEvidenceDirectory(alias, repo),
    /RELEASE_CLI_EVIDENCE_BASE_INVALID/,
  );
});

test("rejects public and foreign-owned bases without changing them", (t) => {
  const directory = temporaryDirectory(t);
  const repo = path.join(directory, "repo");
  const publicBase = path.join(directory, "public");
  const foreignBase = path.join(directory, "foreign");
  ownerOnly(repo, publicBase, foreignBase);
  chmodSync(publicBase, 0o777);
  assert.throws(
    () => prepareEvidenceDirectory(publicBase, repo),
    /RELEASE_CLI_EVIDENCE_BASE_UNTRUSTED/,
  );
  assert.equal(lstatSync(publicBase).mode & 0o777, 0o777);

  const uid = process.getuid();
  const canonicalForeignBase = realpathSync(foreignBase);
  assert.throws(
    () =>
      prepareEvidenceDirectory(foreignBase, repo, {
        lstatSync(value) {
          const stat = lstatSync(value);
          if (realpathSync(value) !== canonicalForeignBase) return stat;
          return {
            mode: stat.mode,
            uid: uid === 0 ? 1 : uid + 1,
            isDirectory: () => stat.isDirectory(),
            isSymbolicLink: () => stat.isSymbolicLink(),
          };
        },
      }),
    /RELEASE_CLI_EVIDENCE_BASE_UNTRUSTED/,
  );
  assert.equal(lstatSync(foreignBase).mode & 0o777, 0o700);
});

test("does not create missing parents and refuses checkout containment before writes", (t) => {
  const directory = temporaryDirectory(t);
  const repo = path.join(directory, "repo");
  ownerOnly(repo);
  const missingParent = path.join(directory, "missing", "base");
  assert.throws(
    () => prepareEvidenceDirectory(missingParent, repo),
    /RELEASE_CLI_EVIDENCE_BASE_INVALID/,
  );
  assert.equal(existsSync(path.dirname(missingParent)), false);

  const inside = path.join(repo, "evidence");
  assert.throws(
    () => prepareEvidenceDirectory(inside, repo),
    /RELEASE_CLI_EVIDENCE_INSIDE_REPOSITORY/,
  );
  assert.equal(existsSync(inside), false);
});

test("canonicalizes aliases, creates one private base leaf, and returns fresh 0700 roots", (t) => {
  const directory = temporaryDirectory(t);
  const repo = path.join(directory, "repo");
  const parent = path.join(directory, "parent");
  const alias = path.join(directory, "parent-alias");
  ownerOnly(repo, parent);
  symlinkSync(parent, alias);

  const requested = path.join(alias, "evidence");
  const first = prepareEvidenceDirectory(requested, repo);
  const second = prepareEvidenceDirectory(requested, repo);
  const base = realpathSync(path.join(parent, "evidence"));
  assert.equal(path.dirname(first), base);
  assert.notEqual(first, second);
  for (const value of [base, first, second])
    assert.equal(lstatSync(value).mode & 0o777, 0o700);
});
