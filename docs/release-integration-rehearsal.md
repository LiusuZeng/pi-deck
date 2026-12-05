# Focused release-integration rehearsal

`scripts/release-integration/rehearsal.mjs` is a provider-free **diagnostic rehearsal only**. It is not release evidence, does not establish readiness, and does not replace exact-head CI, release acceptance, or authenticated release-only checks.

```sh
node scripts/release-integration/rehearsal.mjs plan --base origin/main --candidate HEAD --risk fork-recovery
node scripts/release-integration/rehearsal.mjs list --base origin/main --candidate HEAD
node scripts/release-integration/rehearsal.mjs execute --base origin/main --candidate HEAD --evidence /absolute/private/rehearsals
```

`plan` and `list` inspect only Git and test discovery; they do not build or launch Electron/Pi. `execute` accepts only a candidate resolving to current `HEAD`. It uses the maintained trusted evidence-directory and provider-free environment helpers: evidence is outside the checkout, private and same-UID owned, has trusted non-symlink ancestors, and records are mode 0600. The environment is an allowlist with a run-owned home/config/cache/data/temp tree; it does not inherit provider credentials, profile routing, or ambient Node options.

The fixed runner accepts no command, profile, provider, retry, or timeout option. It rejects option-like refs and uses `git rev-parse --end-of-options`. It captures candidate `HEAD` and tree identities plus the tracked dirty diff, untracked/dirty paths, and hashes of all relevant source files. Working-tree paths participate in risk mapping, so a dirty or new relevant source file cannot evade selection. That identity is checked before and after discovery, build/check, and each test group.

## Fixed selection and discovery

Paths select narrow fixed risk groups; unmapped paths are reported and are not silently covered. Fork recovery includes **all** tests in `src/main/forkCleanupJournal.test.ts`, plus actual neighboring E2E contracts for bulk deletion, recovered source/target retention, crash/restart reservations, and normal successful fork cleanup. It maps `src/main/main.ts`, the journal test file, and `src/main/pi/fakeRpc/fakeRpcServer.ts` (not a `.cjs` path).

Before execution, the runner validates every selector with machine-readable discovery:

- `vitest list --json` must return exactly the expected file/title identities.
- `playwright test --list --reporter=json` must return exactly the expected file/title identities.

Playwright grep is deliberately not an anchored bare title: Playwright matches a composed title that can include file/project context. The JSON discovery identity comparison is the proof that the selector is nonempty and exact. Execution uses JSON reports too, never a console `N passed` pattern.

Each E2E group has its own JSON report. Every command gets a distinct append-only numbered receipt/log, written before its status is evaluated; spawn errors and nonzero exits therefore retain diagnostics. There are no retries or fallback-success paths. E2E groups run sequentially. The parent owns combined execution and CI wiring; this diagnostic must not be added as a duplicate full application suite.

## Review controls

For timing/recovery changes, review meaningful negative controls: old code should fail against the selected contract and fixed code should pass without retries or relaxed deadlines. Confirm valid fixtures and protected source/target setup before interpreting a pass. A focused rehearsal is useful for diagnosis only and must not be copied into final-candidate release evidence.
