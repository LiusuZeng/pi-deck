# Release Checklist

A version tag is a release assertion, not merely a successful build. The release
owner records the command output and links the relevant CI run before creating a
tag. The final-candidate evidence template at the end of this document is only a
template; it becomes evidence only after its commands are run on the final HEAD.

## Release entry: resolve known work before freezing

Record the request time, candidate SHA, required gates, evidence links, known
blocker and next action in one private release checklist outside the candidate.
Update it from actual command results, reviews and GitHub state—not memory or
an old preparation document. Reuse the maintained acceptance commands below;
this policy does not require a new orchestration framework.

Before final freeze:

- Fix the intended issue scope and distinguish required-gate failures from new
  follow-up findings. Explain any new blocker with its evidence and the exact
  decision needed; do not silently expand scope or infer a risk waiver.
- Run the non-mutating dependency audit early. Distinguish runtime/tooling paths,
  existing/new exposure, audit errors and advisory severity. Record remediation,
  an owner-approved disclosed deferral with tracking issue/rationale, or a hold.
  Passing tests and unchanged dependency versions are not security clearance.
- Run `npm run test:release-tooling` to prove credential-free launcher/fixture
  setup for the maintained SM-016 and Parallel entry points; see
  [acceptance tooling](release-acceptance-tooling.md). This does not execute or
  waive their separate authenticated acceptance flows. Check the pinned toolchain,
  fresh private test locations, explicit provider authority, isolated profile
  prerequisites, required model capabilities, and publication flags. Setup proof
  is not authenticated acceptance or a credential-validity claim.
- For changed recovery, ownership or timing code, use the
  [focused integration rehearsal](release-integration-rehearsal.md) before PR
  review, or retain equivalent focused CI evidence. Check adjacent contracts:
  failed-fork recovery must also cover bulk-delete protected-target accounting.
  For a new timing/recovery regression, demonstrate failure for the intended
  reason on old code and success on the correction; validate fixture/store
  integrity and source preservation so corrupt fallback cannot fake a pass.
- For UI or native-stream changes, inspect actual focused evidence before
  freezing: use the [maintained visual capture](release-visual-capture.md) and,
  with explicit provider approval, SM-016. Review live output against the actual
  native protocol rather than relying only on synthetic event assumptions.
  Resolve demonstrated layout/projection failures before another full freeze.
- Rehearsals and pre-freeze captures do not replace protected exact-head CI or
  final-candidate release acceptance. Re-run required acceptance on the exact
  final merged source/build. Do not add repeated broad local suites merely to
  duplicate CI.

## Routine execution path

Use the steps below in order, not a release-specific controller. Prepare a fresh
private output directory, private HOME/TMPDIR and an authorized isolated profile
at `$PRIVATE_HOME/.pi/agent`; never use the normal user HOME for validation.
`VALIDATION_PATH` must select the pinned Node/npm plus required system tools, and
`PI` must name the reviewed private Pi executable. Do not export
`PI_CODING_AGENT_DIR` or E2E overrides across the canonical run: fake/unit stages
must retain their own isolation. Scope the authenticated profile through the
private HOME instead, as used by the successful v0.6.6 validation.

After preflight, a clean final candidate and exact-main CI approval:

```sh
# Requires explicit authenticated-provider approval. Existing logs are not overwritten.
(
  umask 077
  set -eC
  : "${VALIDATION_PATH:?}" "${PRIVATE_HOME:?}" "${PRIVATE_TMP:?}" \
    "${PRIVATE_OUTPUT:?}" "${PI:?}"
  env -i PATH="$VALIDATION_PATH" HOME="$PRIVATE_HOME" TMPDIR="$PRIVATE_TMP" \
    LANG=en_US.UTF-8 PI_DECK_PI_BINARY="$PI" \
    PI_DECK_RELEASE_ACCEPTANCE_OUTPUT="$PRIVATE_OUTPUT" \
    npm run verify:release > "$PRIVATE_OUTPUT/verify-release.log" 2>&1
)
```

Record the exit status and stop advancement on failure. Preserve both
`playwright-report/{fake,real}/` and `test-results/{fake,real}/` outside the
candidate before any later run of those stages. Then run the maintained
`test:acceptance:sm016` and `test:acceptance:parallel` commands with the same
candidate/Pi identity and an explicitly supplied isolated profile, using the
[complete argument examples](release-acceptance-tooling.md). They validate the
existing build; do not rebuild or edit the candidate between these stages.
Complete the required visual/manual rows, using the
[maintained visual capture](release-visual-capture.md) for its selected scenarios.
Review the actual reports/captures and resolve every blocker before the
tag/draft/publication steps. Neither the
commands nor this checklist authorize publication by themselves.

## Required before every release

1. Prepare the release notes, changelog, and consistent version markers in
   `package.json`, `package-lock.json` (including its root package), and
   `site/index.html`. Keep an unpublished release clearly marked as preparation;
   finalize scope and public wording before freezing the candidate. Future source
   metadata should omit a promised publication date, or explicitly identify a
   preparation/source-freeze date. Record the actual publication timestamp from
   GitHub in external publication evidence after publication. Crossing midnight
   alone must not require a source commit. Do not backdate or rewrite historical
   release records. Run `npm run check:site`; a version bump is not publication.
2. Review and merge release preparation through an ordinary pull request with
   successful exact-head protected CI and an up-to-date base. Do not push
   directly to `main`, use an admin bypass, force-push, or change protection or
   validation workflows to obtain a release. Resolve or explicitly disposition
   any release-blocking work; the historical v0.6.6 preparation record is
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
9. Verify publication from public reads: the annotated tag target, Release ID,
   body/flags/latest status, and downloaded asset bytes against approved hashes.
   Record completion separately from validation. If a write's outcome is unknown,
   reconcile the existing tag/draft/Release read-only before doing anything else;
   never repeat a create/publish operation merely because a response was lost.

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

## Execution and status discipline

- Keep independent corrections in focused PRs, but obtain early combined feedback
  before starting final-candidate validation. After a normal merge, the next
  reviewed PR's CI may overlap the preceding main CI when safe; never merge until
  every required exact-head/current-base check is satisfied. Avoid speculative
  full runs on heads that are about to change.
- A failed required gate stops advancement. Preserve its attempt and artifacts,
  classify product/test/harness/environment/infrastructure causes using evidence,
  and report the next diagnostic action. A bounded infrastructure retry requires
  actual allocation/no-step evidence; an assertion failure is not a retry policy.
- Never report release-ready from preparation, an earlier SHA, an exit code
  without complete test evidence, or unreviewed captures. All required validation,
  evidence review and blocker dispositions must be complete. Publication is a
  separate state from an annotated tag or an unpublished draft.
- Preserve immutable validation receipts and record later reviews/publication as
  separate bound events. Resuming must reconcile known identities and uncertain
  remote writes, not duplicate tags/releases or silently repeat failed tests.
- Track request-to-publication time and note time spent in execution, CI queues,
  repair, review and decisions. Do not promise a time target until demonstrated.
  Report a real blocker promptly rather than claiming to be nearly finished.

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
