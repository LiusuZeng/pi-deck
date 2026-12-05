# Review backlog #255–#265: implementation and integration

## Release baseline

The owner requested parallel implementation, independent review, testing and merge, with an explicit hold until the in-progress release published.

[v0.6.6](https://github.com/LiusuZeng/pi-deck/releases/tag/v0.6.6) published at `edd9f80584f452d98a3c9f5e399bfeb39be763a6`. The tag and main were fetched and checked after publication; all six implementation branches and the integration branch were rebased onto that resulting main. The original development base already matched the published SHA, so the rebases were clean/no-op. No release metadata, version, tag or release branch was modified.

## Isolated implementation lanes

| Lane | Issues | Final lane commit |
|---|---|---|
| Runtime settlement/shutdown | #255, #256 | `89430d0275444dbac5f9b6e69eba2f13d112c3d4` |
| Safe legacy migration | #257 | `f6b30fa48afce7af0731c6c0fe0ca664335cb7bb` |
| Builder Save and confirmations | #259, #260, #264 | `e9844e1f82ef3247ff751bd8b55479fc64b8e2ec` |
| Session actions | #258, #261 | `f19a5bead6a171c0b3f9c83992b460ef3d282ee4` |
| Run-input lifecycle | #262, #263 | `c4ee8297ba3342af86859668600030eb75ee6953` |
| Output receipts | #265 | `ce5bf4c3a880635d6e38c3c1b48c0a0ae09ea2c3` |

Each lane used its own Git worktree/branch. The primary integrated shared App/main/preload/schema changes in a separate worktree. The user's original checkout and pre-existing untracked files were preserved. GPT-5.5 workers were initially attempted for bounded lanes but unavailable for the account; those tasks were relaunched with GPT-5.6 Terra. More complex lifecycle corrections used a higher-capability worker.

## Review corrections worth retaining

Independent reviews required corrections rather than accepting focused test passes as sufficient:

- Strict child-exit proof, retained capacity/claims, nonblocking durable Stop, legacy persistence uncertainty and a production adapter identity fence.
- Live shutdown-status notifications and actionable cleanup-only Retry shutdown, including renderer failure/refresh coverage.
- Exact v1 compatibility analysis, durable raw backups, filesystem-fault tests, unchanged v2 identities and lossless legacy API projection for supported execution settings.
- Same-editor Save ownership across remount, accepted-baseline synchronization without overwriting newer text or advancing its local revision, and a real delayed-IPC/store regression.
- Native modal visibility/focus, overlapping inert ownership, connected focus fallback and keyboard-opened portal behavior.
- Fresh destructive-action snapshots and exact canonical result cleanup. Primary review rejected an incorrect proposal to expand bulk deletion to idle attached runtimes: **existing backend bulk guards remain unchanged**. Counts/disclosure are qualified because main may skip candidates.
- Clone-safe start outcomes with a narrowly scoped pre-persistence rejection code; zero-input uncertainty is not retry-safe. Inspect Runs suspends the uncertain input form and preserves its values/outcome for matching-context return, without resubmitting.
- Exact historical receipt responses, isolated staging/source lifecycle, real filesystem fault injection, cross-instance locking and backward-compatible hashless-attempt recovery.

No automatic uncertain execution replay, arbitrary workflow timeout, silent lossy migration, historical-file-as-commit inference, or bulk-delete permission expansion was accepted.

## Validation contract and limits

Worker lanes ran focused Vitest/typecheck/format checks and provider-free Electron journeys where relevant. The primary ran combined formatting, typecheck and unit suites after integration. Final exact counts, reviewed SHA and authoritative CI URLs belong to [PR #271](https://github.com/LiusuZeng/pi-deck/pull/271), rather than an assertion that any earlier parent SHA validates later code.

The required merge gate is protected **Verify desktop app** on the final PR commit, executing `npm run verify:ci` with repository-pinned Pi 0.85.0. Failed Playwright traces/screenshots must be inspected; retries do not explain a failure. Final integrated review and current-head CI are separate from lane reviews.

A new real IPC Save regression passed on the fixed branch. Its attempted run on an isolated release-baseline worktree failed during Electron launch, before assertions; that attempt is **not** red-before evidence. Prior audit characterization and new desired-behavior tests must not be conflated.

Authenticated-provider acceptance was not run for this backlog and is not claimed. These fixes and deterministic checks are not blanket release approval.

## CI-discovered fan-out correction

[CI 47478673084](https://github.com/LiusuZeng/pi-deck/actions/runs/47478673084) passed 1,582 unit tests and 185 Electron tests but failed the existing bounded fan-out completion test: the run remained running. The trace, screenshot and error context were downloaded and inspected; the trace establishes the stalled envelope, not a particular orphaned occurrence.

Independent source diagnosis and controlled regressions demonstrated un-serialized close/exit capacity wakeups racing a sibling terminal transition. Production revision CAS correctly rejects the stale write, but the retired runtime can then leave durable running work without a progress owner. A delayed close also lacked a serialized wake.

Corrections `9ee48ec08f0ea7f1132ba76b96e11b50fc775d6f` and `e7dfae2cf9fcaa955609419ed28f88f8ef14cb7e` queue capacity wakes behind the per-run mutation tail and preserve terminal-only wake intent through shutdown retry. The same retained wake policy gates both retry confirmation and `worker_exit`, so allocation rollback cleanup does not gain automatic replay and a stopped run remains stopped. The rollback-exit regression was also observed failing before that guard was applied. New controlled tests failed before the fixes and passed afterwards; the original failing Electron test passed locally with its original assertions and deadline unchanged. Full protected CI must pass on the resulting PR head before merge.

## Refreshed main after successful CI

[CI 47488691194](https://github.com/LiusuZeng/pi-deck/actions/runs/47488691194) passed on `8c17037fd37806ac21c97312052d18b47ef0efbe`: 1,589 unit tests and all 186 Electron tests. Main advanced during that run to `465229f` (PR #272, release-acceptance tooling). The integration branch was rebased cleanly onto that main before merge. All 20 new-main paths were preserved; independent review and Git blob comparison confirmed the already-reviewed application source and Electron tests were byte-for-byte unchanged. Main then advanced to `a917694` (PR #273, targeted rehearsal tooling); the branch was rebased again, preserving that work and verifying application source/Electron tests remained identical. Protected CI is required again on the rebased head; the earlier green run is not substituted for it.

Additional optional local checks exposed unchanged-baseline subprocess-fixture failures: the offline observer collision assertion failed under Node 26, and the existing JSONL diagnostic test missed its trailing stderr marker under Node 22.15. The release-tooling command itself passed all 96 cases and both self-tests under Node 22.15. Both affected fixtures issue pipe writes followed by immediate process exit; buffered-output loss is a likely explanation, not a captured proof of the observer ordering. These failures were retained and handed off for cross-thread coordination rather than erased by retries or weaker assertions. No other thread's release-tooling files were changed. The protected canonical CI result on the current rebased head remains the merge gate.

The #273 mandatory exact-discovery check exposed one real integration mismatch: this branch had renamed the bulk-deletion E2E case. Two rehearsal contract tests failed locally on that mismatch. Integration restores the stable original test title expected by the new tooling while retaining every strengthened idle/busy-draft and exact-returned-file assertion. The other thread's rehearsal code/selectors remain untouched.
