# Release acceptance tooling

The reusable Parallel acceptance tooling lives in `scripts/release-acceptance/`.
It was extracted after v0.6.5 from the release's external harness. This is test
infrastructure, not an application headless mode, release publisher, or generic
agent runner. It does not change an existing release tag.

## Provider-free checks

Requirements: macOS, Node.js >=22.12, installed repository dependencies, and Xcode
Command Line Tools (Clang, libproc, and the developer-tools Python 3).
Installed tools are resolved without invoking Apple's installation-prompt shims;
missing prerequisites fail rather than opening a setup dialog.

```sh
npm run test:release-tooling:unit
npm run test:release-tooling
```

The first command runs offline contract tests and observer/process self-tests.
The second also starts a **bare Electron fixture**, never Pi Deck or Pi, without
provider/auth/profile access. It invokes the full default production
`makeFlow().configure` entry point for both Parallel and SM-016 using a
synthetic prevalidated proof context and credential-free admission profile. In
particular, Parallel creates its admitted profile, native-probe wrapper,
settings, and launch bindings before bare Electron exercises the installed
archive boundary. The runtime validates the real proof before production
configuration and again at postflight; no CLI/runtime flag or environment
bypasses it. For both controls the fixture archive bindings are cleared before
configuration; the positive control relies on the default setup boundary to
restore them, while the omitted-setup control injects only an unused-path
archive setup function and must fail the required installation assertion. It is
not a helper-only check. Both positive controls
preserve the fixture's original close/archive replies and the SM fixture records
no hold or audit. It exercises actual preload delivery, hidden and unfocused windows, trusted Chromium-delivered Enter/Space/wheel input, viewport
screenshots, original IPC response preservation, a controlled owned-main crash,
hidden relaunch, and a separate clean final close. Trusted Chromium input is not
proof of physical keyboard/mouse delivery. The live fixture checks that native
dialog guards are installed; it does not attempt a native dialog. Blocking and
audit behavior are exercised separately by the offline mock tests.

`verify:ci` includes this provider-free command in the existing **Verify desktop
app** contract. These `node:test` files are excluded only from Vitest discovery;
both test runners remain mandatory in `verify:ci`. The authenticated command below
is deliberately excluded.
CI failure artifacts retain only this provider-free fixture's diagnostics; no
provider profiles or authenticated runs enter that artifact path.

The launcher starts isolated child sessions with ignored stdin and file-backed
stdout/stderr. It does not activate the desktop or use a TTY for Electron/Pi.
It prints the private evidence directory rather than raw child logs. Use
`node scripts/release-acceptance/cli.mjs proof --evidence /absolute/private/output`,
or set `PI_DECK_RELEASE_ACCEPTANCE_OUTPUT` to select an output base. Each invocation
creates a new private run directory; it never reuses or overwrites a prior run.
An existing base must be owned by the current user, non-symlink, and mode `0700`.
One missing base leaf may be created under an existing trusted parent; missing
ancestor trees are not recursively created. Canonical ancestors must be owned by
root/current user and not group/world-writable (root-owned sticky system temp
parents are allowed). These are POSIX UID/mode checks, not an ACL audit: the
operator must provision a trusted private base without access-granting ACLs and
keep it and its ancestors stable. Same-UID processes are trusted, not sandboxed;
there is no atomic-containment claim against a hostile same-UID rename race.
Standalone proof is allowed on a dirty checkout and does **not** certify the app.

## Provider-free visual capture — explicit opt-in

Use `npm run test:release-visual -- --list --repo "$PWD"` to validate the fixed
21-scenario inventory, then `--capture --repo "$PWD" --expected-head "$SHA"
--evidence "$PRIVATE_OUTPUT"` on an existing clean, deep-validated build. See
[visual capture](release-visual-capture.md) for isolated setup, the 24-launch
trace/close audit and actual image-review requirements. It never rebuilds, calls
providers, publishes or declares readiness. Its offline contract tests run in
`test:release-tooling:unit`; the extra capture remains opt-in, not a duplicate
full GUI suite in CI.

## Authenticated Parallel acceptance — explicit opt-in

This command uses a real, preauthenticated Pi 0.85.x installation and can incur
provider charges. It requires a clean, caller-pinned checkout and a current build.
The profile must be separately provisioned, private, outside the checkout, and
**not** the normal user agent directory. The command does not log in, install Pi,
copy from the default user profile, or edit global tools/settings.

```sh
npm run build
npm run check:built

# PI and AGENT_DIR are explicitly chosen isolated operator inputs.
# Pin the actual executable entry (resolve symlinks before hashing it).
npm run test:acceptance:parallel -- \
  --allow-provider \
  --pi "$PI" \
  --agent-dir "$AGENT_DIR" \
  --expected-head "$REVIEWED_SHA" \
  --expected-pi-version 0.85.0 \
  --expected-pi-sha256 "$PI_ENTRY_SHA256" \
  --evidence "$PRIVATE_OUTPUT"
```

The launcher validates the existing build, runs a fresh provider-free proof, then
starts authenticated acceptance. The proof must match the current source inputs,
expected HEAD, full distribution hashes, and headless/session contract. Changing
those inputs invalidates the proof. A successful provider-free proof is not an
authenticated acceptance pass.

Only `auth.json`, `settings.json`, and optional `models.json` from the **explicitly
supplied isolated profile** are copied into a private per-run profile. Auth and
settings must be regular, non-symlink files. Settings that configure external
packages/extensions are rejected. Native children receive an allowlisted
environment with run-owned HOME/config/cache/tmp roots, not ambient provider
credentials or the caller's home/search path. This avoids mutating the caller's
settings and excludes installed packages/extensions. The native probe extension
is an explicit test fixture. Credentials are never printed
or added to the repository. A temporary project/data directory is isolation of
test data, **not an operating-system security sandbox**.

The full flow retains:

- Work-in-parent defaults and one-prompt override/reset behavior.
- Production planning of twelve tasks: ten active/tool-phase, two queued.
- Parent usability, private/inert rows, parent-only public listings, model/thinking
  overrides, persistent defaults, and summarized rather than full seed context.
- Durable interrupted restart: twelve interrupted, zero active, no automatic
  private-input or prompt replay.
- Four intentional native exit-42 attempts and terminal retry reporting.
- Genuine native `ctx.ui.confirm` waiting-parent behavior.
- Archive guards during planning, starting/queued, running, retrying, waiting,
  and the real post-await recheck after a successful idle close is held/released.
- First/last task-row camera checks, screenshots, process cleanup, and postflight
  source/input/build invariants.

The caller needs a model catalog/configuration supporting the tested reasoning
levels and an alternate reasoning model for persistent-worker-default assertions.
Unavailable capabilities fail acceptance; they are not silently skipped.

## Authenticated SM-016 — explicit opt-in

SM-016 is a separate release-only acceptance flow. It uses the same clean
candidate, explicit provider opt-in, private profile admission, build validation,
and fresh provider-free proof as Parallel acceptance, but it does not substitute
for Parallel acceptance or visual sign-off.

```sh
node scripts/release-acceptance/cli.mjs sm016 \
  --allow-provider \
  --pi "$PI" \
  --agent-dir "$AGENT_DIR" \
  --expected-head "$REVIEWED_SHA" \
  --expected-pi-version 0.85.0 \
  --expected-pi-sha256 "$PI_ENTRY_SHA256" \
  --evidence "$PRIVATE_OUTPUT"
```

The flow requires an active real Bash tool, then submits distinct **Steer** and
**Follow-up** instructions. It retains screenshots for active/queued/consumed
states and requires visible queue state, paired observer RPC success and queue
insert/remove evidence, real-runtime durable JSONL evidence, and both visible
assistant acknowledgements. At the visible acknowledgement boundary it freezes
visible assistant-row marker counts and boundaries, and captures the image before
polling durable JSONL. Unique consumed instruction receipts and selected-parent
identity checks associate the observation with the target session. Native history
returned by `getSnapshot` is not treated as renderer state. The frozen observation
must match literal marker occurrences and message boundaries in native text;
renderer-added repetition, merged/split messages and reordered acknowledgements
fail. Repetition actually present in native output is allowed. A later corrected
DOM cannot erase a bad observation; there is no fuzzy text deduplication.
Sanitized counts/boundaries are retained in the summary, while the raw image and
session remain private. Actual image review is still required.

Its 240-second flow and 15-second durable-status limits are failure bounds, not
retries. The supplied profile is copied to a
run-owned directory; only `auth.json`, `settings.json`, and optional
`models.json` are admitted. `admitProfile` requires the run-owned target
directory to exist; SM-016 creates that private directory before admission. The
configured archive fixture remains strictly unarmed and byte-identical at
postflight.

Authenticated SM-016 can incur provider charges and is excluded from CI. A
provider-free Electron proof validates its launcher/fixture contract only; it
never validates real provider consumption, credentials, or human visual review.

## Canonical report retention

`npm run verify:release` retains its fake-Electron report in
`playwright-report/fake/` and its authenticated report in
`playwright-report/real/`, with corresponding `test-results/fake/` and
`test-results/real/` directories. The second stage does not overwrite the first;
no archive watcher is required. Copy both stages' evidence to the private release
record before a later invocation of the same stage can replace its output. A
browser-free regression exercises both actual HTML reporter runs and checks that
all first-stage report/result bytes survive the second run unchanged.

## Lifecycle and evidence boundaries

- No `PI_DECK_E2E_HIDE_WINDOWS` or configured fake-dialog responses. That product
  test flag also supplies dialog outcomes; it is not merely a presentation flag.
  Inherited test-routing overrides are rejected.
- Electron receives explicit `-r` preloads. Do not rely on `NODE_OPTIONS`:
  Playwright strips it from Electron launch environments.
- Native window activation/dialog attempts are blocked **and audited**, even if
  the application catches the exception. A violation cannot become a pass.
- The restart fixture is a freshly kernel-verified, owned-main-PID **SIGKILL**,
  with an exact crash receipt. It does not prove graceful quitting with active
  work. Normal final cleanup independently requires `app.close()` and exit 0;
  fallback cleanup never converts failure into success.
- Preserve native input-hold 15s / safety-release 10s, archive-response 15s,
  launch 45s, screenshot/version/close 15s, and the existing 240s flow budget.
  Capacity stages share the original 120s readiness budget. No retry-until-green
  or timeout inflation is built in.
- Kernel PID/start-time/process-group identity and helper provenance guard process
  cleanup. No global process-name kill or unverified PID reuse is acceptable.
- Fixture exits, confirmations, and deliberate interruptions test orchestration;
  they do not prove successful provider completion of interrupted work.
- Inspect failures and screenshots. A DOM pass or completed screenshot call is
  not independent visual sign-off. SM-016 Steer/Follow-up and other release
  checklist requirements remain separate; this command does not waive them.

Outputs are private: screenshots, native session files, copied credentials,
provider diagnostics, and operator metadata must not be committed or uploaded as
release assets. Preserve failed runs for diagnosis. Publish only separately
reviewed, sanitized evidence. This repository contains tooling and synthetic
fixtures—not the historical operator profiles, raw transcripts, receipts, or
release-specific machine paths.

## Operational lessons retained

Keep validation evidence immutable; record later publication separately. Bind an
annotated tag's **object ID and peeled commit**, and bind Release ID, exact body,
and asset IDs/hashes before publication. GitHub's public release-by-tag endpoint
can return 404 for an unpublished draft: identify the unique authenticated draft
through the release collection, then use its numeric ID. A failed lookup is not
permission to create another release. Propagate child/shell failures; never print
success unconditionally after a failed subshell. Publication automation and
credentials are intentionally not part of this tooling.
