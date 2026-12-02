# Release Checklist

A version tag is a release assertion, not merely a successful build. The release
owner records the command output and links the relevant CI run before creating a
tag. The final-candidate evidence template at the end of this document is only a
template; it becomes evidence only after its commands are run on the final HEAD.

## Required before every release

1. Prepare the release notes, changelog, and consistent version markers in
   `package.json`, `package-lock.json` (including its root package), and
   `site/index.html`. Keep an unpublished release clearly marked as preparation;
   finalize its intended date and public wording before freezing the candidate.
   Run `npm run check:site`. Do not treat an existing version bump as publication.
2. Review and merge release preparation through an ordinary pull request with
   successful exact-head protected CI and an up-to-date base. Do not push
   directly to `main`, use an admin bypass, force-push, or change protection or
   validation workflows to obtain a release. Resolve or explicitly disposition
   any release-blocking work; the current v0.6.6 preparation record is
   [`reviews/v0.6.6-release-readiness.md`](reviews/v0.6.6-release-readiness.md).
3. Pin the final merged `main` SHA, require a clean isolated checkout, and require
   successful **Verify desktop app** on the exact resulting-main commit. Verify
   workflow/event/check identity, not merely a green check on the PR or an older
   commit. A moved base or any candidate edit requires fresh validation.
4. With explicit approval for app launches and authenticated provider use, run
   `npm run verify:release` on that exact candidate on macOS. It includes
   `verify:ci` and `test:e2e:real-smoke`. A skipped authenticated test is not
   release evidence; an exception must be explicitly approved and recorded,
   never silently reported as a pass. Do not reuse historical real-Pi results.
5. Complete the candidate-specific acceptance criteria below and the required
   real-provider checks in
   [`real-pi-smoke-test-matrix.md`](real-pi-smoke-test-matrix.md), including the
   release-only SM-016 steering/follow-up evidence. The automated suite alone
   does not establish every manual acceptance row. Review screenshots, traces,
   and the HTML report for any failed or retried test. Do not treat a DOM-only
   assertion as visual acceptance, or retry an unchanged failure into success
   without diagnosis and an explicitly reviewed disposition.
6. Confirm All Work → scoped Work → session detail remains the v0.6 narrative,
   Work stays renderer-derived, and the persisted default workspace remains an
   internal fallback. Future design documents must not be advertised as shipped
   functionality. Distribution and GitHub prerelease/latest flags are separate
   decisions; source-only/pre-1.0 does not automatically mean `prerelease: true`.
7. Record exact-SHA validation with timestamps, commands, exit status, toolchain,
   sanitized logs/artifact URLs and SHA-256 hashes. Store final evidence outside
   the frozen candidate and attach the sanitized record to the release. Do not
   commit a result into the tested checkout and then tag the now-different HEAD.
   A later documentation PR may archive evidence while retaining its original
   tested/tagged SHA. A preparation checklist with pending fields is not evidence.
8. Only after approval and all gates pass, create an annotated SemVer tag at the
   explicit tested SHA, verify its peeled target, and push only that tag. Confirm
   no conflicting tag/release exists; never overwrite one. Review a draft GitHub
   Release before publication. Confirm the Pages deployment separately: the
   current Pages workflow is path-filtered on `main` pushes and is not triggered
   by a tag. Publishing a source release does not create an installer.

## Parallel task-session acceptance criteria

The release owner must confirm the complete contract in
[`parallel-task-sessions-design.md`](parallel-task-sessions-design.md) in both
the fake E2E run and authenticated real-Pi smoke run:

- A new parent visibly presents **Parallel: Off** and **Work in parent**.
- Selecting **Parallel: On** visibly changes the default prompt destination to
  **New task session** and sets `aria-pressed`.
- The first default parallel prompt enters mandatory planning and creates one or
  more private task sessions through the production routing path without model
  tool election or a second approval.
- A clearly decomposable prompt produces multiple concurrent or queued task
  sessions automatically.
- **Work in parent** is a one-prompt override, after which the destination
  returns to **New task session**.
- The in-conversation task panel shows a flat, informational list with task
  brief, status, elapsed time, attempt count, and concise progress while the
  parent remains usable; it exposes no direct intervention.
- At 10 active task sessions, excess planned tasks queue automatically and do
  not fall back to the parent.
- Worker settings follow per-prompt override, persistent parallel default, then
  parent model/thinking settings; task context is summarized rather than copied
  as a full parent transcript.
- Failures retry up to three times after the initial attempt. The parent then
  synthesizes and reports results and clears the associated task rows.
- Private sessions, transcripts, and raw output remain inaccessible.
- Reopening a saved parent never resumes unfinished task sessions; it preserves
  enough plan/context trace to mark them interrupted and let the user decide
  what to do next.
- Workspace archive is denied when a workspace contains a parent with a pending
  Parallel planning submission or a nonterminal private task in `queued`,
  `starting`, `running`, `retrying`, or `waiting-parent`. The parent may be
  idle; closing it cancels children silently. The archive dialog explains the
  blocking reason, and the archive action rechecks eligibility.

A harness that invokes `deck_delegate` directly validates the bridge only. It
is not sufficient release evidence for deterministic prompt routing.

The maintained [release acceptance tooling](release-acceptance-tooling.md)
provides a provider-free headless proof and an explicitly opted-in authenticated
Parallel flow for these criteria. Its native hold/exit/confirmation/crash fixtures
are qualified evidence, not proof of graceful active-work quit or completion of
interrupted workers. Preserve failed runs and independently review screenshots;
SM-016 and other acceptance requirements remain separate.

## Enforcement

The `Verify desktop app` GitHub Actions check from `.github/workflows/ci.yml`
must be required by branch protection for `main`. The authenticated real-Pi
smoke remains a release-only gate because it needs local provider credentials;
its command output is mandatory release evidence. The v0.6 candidate evidence is recorded in
[`reviews/v0.6-unified-work-release-validation.md`](reviews/v0.6-unified-work-release-validation.md).
The older [`reviews/parallel-task-sessions-release-validation.md`](reviews/parallel-task-sessions-release-validation.md)
is historical context only and does not authorize a release by itself.

## Final-candidate evidence template

> Template only. Do not treat this section as a validation record or fill in
> results until the commands have run on the final candidate HEAD.

````md
# v<VERSION> Final-Candidate Validation

Status: PENDING until every required result below is recorded
Date:
Candidate commit SHA (paste the output of `git rev-parse HEAD`):
Branch:
Working tree before validation (paste `git status --short` output):
Node/npm:
macOS:
Pi version and authenticated configuration: record with secrets redacted

## CI-equivalent gate

Command actually run:

```bash
npm run verify:ci
```

Result:
Verbatim stdout/stderr or immutable log artifact URL/hash:

## Authenticated real-Pi gate

Command actually run:

```bash
npm run test:e2e:real-smoke
```

Result:
Verbatim stdout/stderr or immutable log artifact URL/hash:
Artifacts, screenshots, traces, or report:
Exceptions approved: none / describe explicitly

## Additional real-provider and visual acceptance

SM-016 Steer and Follow-up evidence (both actions):
RPC, queue, durable-message and visible-transcript evidence:
Screenshots/traces/HTML report reviewed (with hashes or immutable URLs):
Failures/retries and their disposition:
Candidate-specific release-blocker dispositions (include or explicitly defer, with rationale):

## Candidate-specific task-session checks

- Production routing used instead of direct `deck_delegate`:
- Private task sessions absent from the sidebar, All Work, and scoped Work:
- Workspace archive blocked for pending planning and each nonterminal state
  (`queued`, `starting`, `running`, `retrying`, `waiting-parent`):
- Archive dialog named the blocker and archive action rechecked eligibility:
````
