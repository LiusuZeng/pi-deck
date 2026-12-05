# Repository Agent Instructions

## Keep changes small

- Solve the demonstrated problem with the smallest effective change. Reuse
  existing tooling; avoid speculative frameworks, redesigns and redundant gates.
- Land independently useful changes separately. Do not hold small fixes behind
  an unfinished larger system; explain necessary scope increases first.

## Parallel delegation

- Use subagents whenever independent workstreams can materially reduce elapsed
  time or improve review quality. Do not delegate trivial tasks where
  coordination would cost more than doing the work directly.
- Prefer the lowest-cost available subagent model at version 5.5 or newer that
  is capable of the assigned task. If the requested model is unavailable, use
  the closest qualifying model and state the substitution.
- Give each subagent a concrete, bounded task with explicit file ownership,
  validation expectations, and a required handoff summary.
- Use separate Git worktrees and branches for subagents making concurrent code
  changes. Read-only review agents may inspect the primary worktree but must not
  edit it.
- The primary agent owns integration: review every subagent diff, resolve shared
  contracts centrally, run the combined verification suite, and report any
  checks that could not be executed.

## Authoritative validation

- GitHub CI is the authoritative pull-request correctness gate. Do not require
  local test execution when the same deterministic validation is available in
  CI; local runs are optional for debugging.
- `npm run verify:ci` is the canonical CI contract. When adding a deterministic
  test or validation command that should gate merges, wire it into that script
  so GitHub CI picks it up automatically.
- Before integration or merge handoff, require the protected **Verify desktop
  app** check to pass on the current PR commit. Inspect uploaded Playwright
  diagnostics rather than accepting a retry as evidence when E2E fails.
- Authenticated provider/model smoke tests remain release-only unless CI is
  explicitly given a safe credentialed environment.

## Release engineering

- Use maintained acceptance commands and one private checklist following
  `docs/release-checklist.md`. Do not invent release-specific launch adapters
  or a new runner for routine releases. Preserve existing tags and evidence.
- Complete preflight, gate inventory and known dependency/scope dispositions
  before final freeze. Explain new risks and the decision needed; prior scope
  approval is not a blanket risk waiver. Do not copy normal user credentials.
- For recovery/ownership/timing changes, review neighboring contracts and retain
  focused integration evidence before final-candidate validation. New regression
  fixtures must be valid and fail on old code for the intended reason, not setup
  corruption or unrelated timing. GitHub CI remains the authoritative merge gate.
- Bind readiness to the exact source and complete reviewed evidence. Preparation,
  a green earlier SHA, a started process, or captured but unreviewed images are
  not release certification. A tag/draft is not publication.
- Freeze version/scope/wording once; record actual publication timestamps outside
  the tested source. Midnight alone must not force a new candidate. Any actual
  candidate edit still requires fresh validation; never relabel old evidence.
- Keep independent PRs separate and overlap independent checks where safe. Do
  not weaken protection, assertions, deadlines, isolation or failure retention
  to shorten a release. Track time from the user's request, not only the final
  successful test run, and report genuine blockers promptly.
