# Focused release visual capture

The opt-in command reuses 21 existing provider-free Electron scenarios, including
24 launches for restart/persistence cases. It produces private raw evidence for
review, **not visual approval or release readiness**. It does not publish, call
providers, rebuild the app, or replace canonical/authenticated acceptance.

## Prepare and inspect

Use macOS, Node.js 22.12+, installed dependencies, a trusted private HOME and
explicitly provisioned Electron. Resolve a pinned Node/npm PATH as described in
[the release checklist](release-checklist.md). Do not use the normal user HOME.
Provision Electron explicitly under that private environment before discovery;
the capture command rejects a missing executable without running its installer.

```sh
# In the checkout, with private HOME and pinned PATH already selected:
npm ci
node -p 'require("electron")'
npm run test:release-visual -- --list --repo "$PWD"
```

Listing validates exact file/title discovery without launching Electron or Pi.
The fixed inventory is `scripts/release-acceptance/visual-cases.cjs`; missing,
extra or duplicate cases fail instead of silently changing coverage.

## Capture and review

Commit the candidate changes and build once before the diagnostic. After a final
canonical release build, reuse that build instead: never rebuild between release
gates. The checkout must be clean and the supplied SHA must be its exact HEAD.

```sh
npm run test:release-visual -- --capture --repo "$PWD" \
  --expected-head "$(git rev-parse HEAD)" \
  --evidence "$PRIVATE_OUTPUT"
```

The tool must run from the same repository it inspects. The evidence base must be
outside the checkout, current-user-owned, mode 0700 and have trusted ancestors;
the existing acceptance evidence helper creates a fresh private child every time.
The child processes receive a provider-free environment with run-owned HOME and
temporary storage. Caller credentials and provider/test-routing overrides are
not inherited. This uses ordinary maintained fake E2Es, not authenticated Pi.

Capture validates discovery first, then runs the unchanged test assertions and
deadlines with zero retries. It retains the Playwright JSON/HTML reports,
screenshots, trace archives, discovery/execution logs and a diagnostic manifest.
Each launch has a report-ID-bound trace/close audit. Missing captures, extra
launches, skipped/flaky tests, report errors and swallowed trace/close failures
fail the command. Source identity and all built-file hashes must remain unchanged.
A failed run remains private evidence; diagnose it rather than retry unchanged.

Open the retained HTML report and trace attachments with the installed Playwright
tools. Review actual images, especially composer text/footer and recovery
warnings, workflow model/step menus, revision labels/statuses and Work navigation
at 900×600 and 1200×800. Existing 560/320px cases are diagnostic shared-CSS checks,
not new supported physical-window sizes. Capture success and DOM assertions are
not image review or human physical-input certification. Record review/disposition
separately against the exact manifest/source/build. Never upload the raw evidence
as release assets.

Run this focused capture and, when authorized, maintained SM-016 early enough to
review native/visual changes **before freezing** the release candidate. These
diagnostics do not replace final acceptance on the exact normally merged main
commit; see [the release checklist](release-checklist.md).
