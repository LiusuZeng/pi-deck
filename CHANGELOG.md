# Changelog

All notable changes to Pi Deck will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

## [0.6.7]

Reliability and dependency maintenance for the source-only macOS app. This entry
records source changes, not validation or publication; follow the
[release checklist](docs/release-checklist.md), and treat
[GitHub Releases](https://github.com/LiusuZeng/pi-deck/releases) as authoritative
for published tags.

### Fixed

- Settled id-less native Pi assistant turns before queued follow-ups, preventing
  live output from being merged into the previous turn and repeated.
- Wrapped long composer recovery warnings without pushing controls offscreen.
- Kept saved-output revision labels and review statuses within their buttons.
- Waited for confirmed worker settlement before completing workflow work, and
  cancelled owned siblings on stop/failure while retaining capacity and visible
  shutdown-retry state when cleanup cannot be confirmed
  ([#255](https://github.com/LiusuZeng/pi-deck/issues/255),
  [#256](https://github.com/LiusuZeng/pi-deck/issues/256)).
- Migrated supported legacy workflows without losing execution meaning; preserved
  unsupported stores instead of silently rewriting them
  ([#257](https://github.com/LiusuZeng/pi-deck/issues/257)).
- Improved workflow Save, confirmation, run-input, and destructive session-action
  reliability ([#258](https://github.com/LiusuZeng/pi-deck/issues/258),
  [#259](https://github.com/LiusuZeng/pi-deck/issues/259),
  [#260](https://github.com/LiusuZeng/pi-deck/issues/260),
  [#261](https://github.com/LiusuZeng/pi-deck/issues/261),
  [#262](https://github.com/LiusuZeng/pi-deck/issues/262),
  [#263](https://github.com/LiusuZeng/pi-deck/issues/263),
  [#264](https://github.com/LiusuZeng/pi-deck/issues/264)).
- Made retried Output saves return the original durable revision receipt even
  after newer revisions are saved
  ([#265](https://github.com/LiusuZeng/pi-deck/issues/265)).
- Kept sidebar selections bound to their workspace and saved file when discovery
  promotes a cached row to an attached runtime, instead of opening an empty draft
  ([#276](https://github.com/LiusuZeng/pi-deck/pull/276)).
- Separated multiline composer text from its controls and kept the workflow Add
  Step picker within the viewport
  ([#280](https://github.com/LiusuZeng/pi-deck/pull/280)).

### Maintenance

- Added maintained SM-016 execution and genuine SM-016/Parallel launcher setup
  proof, focused integration rehearsal, separate fake/real reports, a release
  runbook, and deterministic fake fan-out observation
  ([#272](https://github.com/LiusuZeng/pi-deck/pull/272),
  [#273](https://github.com/LiusuZeng/pi-deck/pull/273),
  [#274](https://github.com/LiusuZeng/pi-deck/pull/274),
  [#275](https://github.com/LiusuZeng/pi-deck/pull/275)).
- Validated generated archive setup proofs against their runtime consumer, waited
  for durable SM-016 evidence within the existing deadline, and synchronized
  observer/bootstrap tests with the events they verify
  ([#279](https://github.com/LiusuZeng/pi-deck/pull/279)).
- Updated dependency maintenance to Electron 43.9.1 (from end-of-life 42.x),
  Zod 4.6.7, concurrently 10.1.0, Vite 8.4.1, Vitest 4.1.12, and compatible
  transitives ([#277](https://github.com/LiusuZeng/pi-deck/pull/277)). The
  point-in-time zero-advisory audit result is not a security clearance or final
  release acceptance.

## [0.6.6] - 2026-12-04

Patch stabilization focused on workflow editing and execution, Work discovery
and failed-fork recovery, model/thinking changes, saved-session metadata, and
manual Outputs usability. This entry records the intended release date and
source changes, not publication or final-candidate certification; see the
[v0.6.6 readiness record](docs/reviews/v0.6.6-release-readiness.md).

### Added

- Added model-catalog search by display name, stable model ID, and provider
  ([#249](https://github.com/LiusuZeng/pi-deck/issues/249)).
- Added **Copy text** for the selected, integrity-verified Output revision
  ([#248](https://github.com/LiusuZeng/pi-deck/issues/248)).

### Changed

- Showed the current model and thinking level directly on compact configuration
  controls ([#245](https://github.com/LiusuZeng/pi-deck/issues/245)).
- Simplified genuinely empty All Work around the existing **New session**
  action, while keeping discovery progress, populated work and filtered-empty
  states distinct ([#246](https://github.com/LiusuZeng/pi-deck/issues/246)).
- Preserved unsent Output-review feedback during in-app navigation and protected
  newer drafts from stale review completions. These drafts are retained for the
  renderer lifetime, not across app restart
  ([#247](https://github.com/LiusuZeng/pi-deck/issues/247)).

### Fixed

- Settled Work loading when the current workspace/project scan completes,
  including after navigation supersedes bootstrap; stale or unmounted scans
  cannot overwrite or settle a newer view
  ([#254](https://github.com/LiusuZeng/pi-deck/pull/254)).
- On restart, remove stale workspace/project references left by a failed native
  session fork while retaining the target file and its durable reservation for
  explicit cleanup repair ([#267](https://github.com/LiusuZeng/pi-deck/pull/267)).
- Allowed workflow routes and explicit input bindings to be edited incrementally
  in repairable Build drafts without requiring every unrelated route to be
  complete. Saved, imported and runnable definitions remain strictly validated
  ([#236](https://github.com/LiusuZeng/pi-deck/issues/236)).
- Applied valid current workflow JSON on Save, blocked invalid drafts instead of
  saving older content, and retained unresolved Build/JSON edits across in-app
  navigation and failed saves. Save callbacks cannot overwrite a replacement
  editor ([#238](https://github.com/LiusuZeng/pi-deck/issues/238)).
- Prevented false workflow completion when an activated step cannot resolve its
  declared inputs. Explicit-binding retries retain their execution lineage;
  routing/binding and notification failures no longer leave ownerless Running
  state or invite duplicate retries of an already committed Start
  ([#237](https://github.com/LiusuZeng/pi-deck/issues/237),
  [#240](https://github.com/LiusuZeng/pi-deck/issues/240)).
- Ordered model/thinking changes and confirmed workspace defaults so stale
  completions do not replace newer choices. Unsent choices remain draft-local;
  an unconfirmed mutation stays visibly quarantined until a fresh runtime is
  attached rather than being replayed unsafely
  ([#239](https://github.com/LiusuZeng/pi-deck/issues/239)).
- Kept bounded saved-session discovery honest: fresh metadata is used where
  available, incomplete counts and filesystem-derived times are qualified, and
  stale previews/accuracy flags can be cleared
  ([#241](https://github.com/LiusuZeng/pi-deck/issues/241)).
- Kept model/thinking menus within the viewport and outside scrolling-inspector
  clipping, preserving keyboard focus and Escape behavior. Timed status messages
  no longer visually obscure workflow actions or resize the active surface when
  they dismiss ([#242](https://github.com/LiusuZeng/pi-deck/issues/242),
  [#243](https://github.com/LiusuZeng/pi-deck/issues/243)).
- Ignored stale Reveal-files success/error callbacks after Output navigation
  instead of changing the newly selected detail's error or pending state
  ([#244](https://github.com/LiusuZeng/pi-deck/issues/244)).

### Tests

- Made the fake-RPC prompt-response barrier observe its release-file condition
  independently of filesystem notification delivery, retaining normal-watch
  coverage and adding a controlled missed-notification regression
  ([#268](https://github.com/LiusuZeng/pi-deck/pull/268)).
- Made the auth-repair E2E wait for the completed UI reopen and re-enabled
  recovery control before direct IPC inspection; application behavior is unchanged
  ([#266](https://github.com/LiusuZeng/pi-deck/pull/266)).
- Added regression coverage for draft ownership/editing, workflow joins and
  exception safety, configuration ordering, capped metadata, Outputs navigation,
  menu focus/geometry, and stable status dismissal
  ([#250](https://github.com/LiusuZeng/pi-deck/pull/250)).
- Retained portable release-acceptance tooling with a provider-free proof in CI
  and separately opted-in authenticated Parallel acceptance. Tooling availability
  does not certify a release or add an application headless mode
  ([#235](https://github.com/LiusuZeng/pi-deck/pull/235)).

## [0.6.5] - 2026-11-30

Fifth pre-1.0 stabilization release after Unified Work. This release adds a manual
text Outputs MVP and several backward-compatible supervision tools while
substantially hardening session recovery, durable metadata, Pi transport,
workflow retries, usage accounting, and macOS launch behavior.

### Added

- Added a manual text-deliverables **Outputs MVP**: save a completed visible
  assistant response without another model call, search verified title/body
  text across workspaces, review immutable revisions, and start a revision
  session with the selected content and feedback already attached. Outputs
  survive restart and source-session loss; integrity failures are blocked.
  It does not provide automatic agent publication or arbitrary multi-file outputs
  ([#177](https://github.com/LiusuZeng/pi-deck/pull/177)).
- Added scoped Work search across activity titles and workspace names, with
  independently retained All Work and workspace queries, filtered counts, and
  deterministic status-aware triage ordering
  ([#86](https://github.com/LiusuZeng/pi-deck/issues/86), [#123](https://github.com/LiusuZeng/pi-deck/pull/123)).
- Added safe native Pi session forking for eligible idle sessions. Forks retain
  workspace/project ownership and provenance while protecting source sessions
  and recovering interrupted cleanup
  ([#100](https://github.com/LiusuZeng/pi-deck/issues/100), [#124](https://github.com/LiusuZeng/pi-deck/pull/124)).
- Added a workspace-scoped **New session** action directly to Workspace Work
  ([#96](https://github.com/LiusuZeng/pi-deck/issues/96), [#118](https://github.com/LiusuZeng/pi-deck/pull/118)).
- Added privacy-preserving progress for delegated Parallel workers and read-only
  activity disclosures for ordinary extension subagents, including bounded
  phase, recency, turn/token counters, and terminal outcomes without exposing
  child prompts, arguments, thinking, raw output, or controls
  ([#101](https://github.com/LiusuZeng/pi-deck/issues/101), [#120](https://github.com/LiusuZeng/pi-deck/pull/120), [#135](https://github.com/LiusuZeng/pi-deck/issues/135), [#139](https://github.com/LiusuZeng/pi-deck/pull/139)).

### Changed

- Allowed saved sessions to be renamed while working or reconnecting without
  interrupting execution, while retaining busy-state restrictions for workspace
  membership changes
  ([#95](https://github.com/LiusuZeng/pi-deck/issues/95), [#107](https://github.com/LiusuZeng/pi-deck/pull/107)).
- Animated actively running Work status icons while keeping inactive states and
  reduced-motion experiences static
  ([#97](https://github.com/LiusuZeng/pi-deck/issues/97), [#110](https://github.com/LiusuZeng/pi-deck/pull/110)).
- Reserved **Needs attention** for actionable runtime input rather than ordinary
  terminal/tool failures, while retaining failure diagnostics
  ([#106](https://github.com/LiusuZeng/pi-deck/issues/106), [#117](https://github.com/LiusuZeng/pi-deck/pull/117)).

### Fixed

- Made app shutdown, renderer reload/crash recovery, and composer drafts safer:
  active work now receives quit confirmation and orderly worker cleanup;
  attached transcript/activity, Abort, pending extension UI, workspace defaults,
  and bounded text drafts recover without duplicate workers or automatic prompt
  replay. Definitely rejected first-send drafts now remain editable across
  reload and native identity rebinding
  ([#148](https://github.com/LiusuZeng/pi-deck/issues/148), [#149](https://github.com/LiusuZeng/pi-deck/issues/149), [#150](https://github.com/LiusuZeng/pi-deck/issues/150), [#151](https://github.com/LiusuZeng/pi-deck/issues/151), [#152](https://github.com/LiusuZeng/pi-deck/issues/152), [#153](https://github.com/LiusuZeng/pi-deck/issues/153), [#155](https://github.com/LiusuZeng/pi-deck/issues/155), [#158](https://github.com/LiusuZeng/pi-deck/pull/158), [#194](https://github.com/LiusuZeng/pi-deck/issues/194), [#195](https://github.com/LiusuZeng/pi-deck/pull/195), [#204](https://github.com/LiusuZeng/pi-deck/issues/204), [#205](https://github.com/LiusuZeng/pi-deck/pull/205)).
- Preserved immutable workflow context, retry/fan-out state, and exactly-once
  terminal synthesis across retry, stop, crash, and restore; Stop intent now
  prevents a later asynchronous stage from submitting new work
  ([#74](https://github.com/LiusuZeng/pi-deck/issues/74), [#75](https://github.com/LiusuZeng/pi-deck/issues/75), [#84](https://github.com/LiusuZeng/pi-deck/issues/84), [#102](https://github.com/LiusuZeng/pi-deck/issues/102), [#103](https://github.com/LiusuZeng/pi-deck/issues/103), [#104](https://github.com/LiusuZeng/pi-deck/pull/104), [#105](https://github.com/LiusuZeng/pi-deck/pull/105), [#116](https://github.com/LiusuZeng/pi-deck/pull/116), [#119](https://github.com/LiusuZeng/pi-deck/pull/119), [#126](https://github.com/LiusuZeng/pi-deck/pull/126), [#169](https://github.com/LiusuZeng/pi-deck/issues/169), [#186](https://github.com/LiusuZeng/pi-deck/pull/186)).
- Preserved honest steering/follow-up and ordinary prompt delivery state across
  timeouts or disconnects. Unconfirmed delivery is reconciled against durable
  Pi history instead of being mislabeled as rejection or inviting an unsafe
  duplicate retry
  ([#146](https://github.com/LiusuZeng/pi-deck/issues/146), [#160](https://github.com/LiusuZeng/pi-deck/pull/160), [#172](https://github.com/LiusuZeng/pi-deck/issues/172), [#190](https://github.com/LiusuZeng/pi-deck/pull/190)).
- Added single-writer ownership and safer recovery for shared project/workspace
  metadata, rolled back mutations whose durable save failed, preserved valid
  files through transient read/backup failures, and recovered abandoned
  ownership sentinels without weakening concurrent-instance protection
  ([#161](https://github.com/LiusuZeng/pi-deck/issues/161), [#178](https://github.com/LiusuZeng/pi-deck/pull/178), [#162](https://github.com/LiusuZeng/pi-deck/issues/162), [#181](https://github.com/LiusuZeng/pi-deck/pull/181), [#196](https://github.com/LiusuZeng/pi-deck/issues/196), [#199](https://github.com/LiusuZeng/pi-deck/pull/199), [#197](https://github.com/LiusuZeng/pi-deck/issues/197), [#201](https://github.com/LiusuZeng/pi-deck/pull/201)).
- Recovered explicit workspace sessions when temporarily unavailable files return
  and prevented transient reads or malformed data from erasing previously valid
  Parallel recovery state
  ([#167](https://github.com/LiusuZeng/pi-deck/issues/167), [#184](https://github.com/LiusuZeng/pi-deck/pull/184), [#168](https://github.com/LiusuZeng/pi-deck/issues/168), [#185](https://github.com/LiusuZeng/pi-deck/pull/185)).
- Hardened Pi RPC transport and worker ownership: chunked large records now frame
  in linear work; malformed output, broken stdin, and stalled extension replies
  produce bounded isolated failures and confirmed worker cleanup instead of
  blocked capacity, uncaught main-process errors, or indefinitely disabled UI
  ([#165](https://github.com/LiusuZeng/pi-deck/issues/165), [#182](https://github.com/LiusuZeng/pi-deck/pull/182), [#166](https://github.com/LiusuZeng/pi-deck/issues/166), [#183](https://github.com/LiusuZeng/pi-deck/pull/183), [#170](https://github.com/LiusuZeng/pi-deck/issues/170), [#187](https://github.com/LiusuZeng/pi-deck/pull/187), [#171](https://github.com/LiusuZeng/pi-deck/issues/171), [#188](https://github.com/LiusuZeng/pi-deck/pull/188), [#176](https://github.com/LiusuZeng/pi-deck/issues/176), [#192](https://github.com/LiusuZeng/pi-deck/pull/192)).
- Restored honest live parent usage and structured Pi transcript projection, kept
  parent/private-worker lifecycle states distinct, prevented native fork history
  from being counted twice, and included private Parallel planner work in
  workspace totals
  ([#76](https://github.com/LiusuZeng/pi-deck/issues/76), [#77](https://github.com/LiusuZeng/pi-deck/issues/77), [#79](https://github.com/LiusuZeng/pi-deck/issues/79), [#81](https://github.com/LiusuZeng/pi-deck/issues/81), [#82](https://github.com/LiusuZeng/pi-deck/issues/82), [#83](https://github.com/LiusuZeng/pi-deck/issues/83), [#143](https://github.com/LiusuZeng/pi-deck/pull/143), [#174](https://github.com/LiusuZeng/pi-deck/issues/174), [#191](https://github.com/LiusuZeng/pi-deck/pull/191), [#175](https://github.com/LiusuZeng/pi-deck/issues/175), [#193](https://github.com/LiusuZeng/pi-deck/pull/193)).
- Serialized session discovery with native-fork ownership, canonicalized symlink
  authorization, filtered cleanup-blocked candidates, and cancelled bootstrap
  RPC/fallback model discovery cleanly during reset and quit
  ([#80](https://github.com/LiusuZeng/pi-deck/issues/80), [#109](https://github.com/LiusuZeng/pi-deck/pull/109), [#140](https://github.com/LiusuZeng/pi-deck/issues/140), [#142](https://github.com/LiusuZeng/pi-deck/pull/142), [#144](https://github.com/LiusuZeng/pi-deck/issues/144), [#145](https://github.com/LiusuZeng/pi-deck/pull/145)).
- Restored Pi-managed OpenAI Codex authentication with a narrow re-authentication
  state and same-session resume path that does not replay the failed prompt
  ([#99](https://github.com/LiusuZeng/pi-deck/issues/99), [#121](https://github.com/LiusuZeng/pi-deck/pull/121)).
- Stabilized timeline bottom-follow, detail reveal, and manual reading ownership
  for real wheel, keyboard, touch, and scrollbar navigation
  ([#136](https://github.com/LiusuZeng/pi-deck/issues/136), [#138](https://github.com/LiusuZeng/pi-deck/pull/138)).
- Moved branded macOS Electron runtime preparation to a writable application
  cache and coordinated concurrent preparation so one failed launch cannot
  remove another launch's prepared runtime
  ([#164](https://github.com/LiusuZeng/pi-deck/issues/164), [#180](https://github.com/LiusuZeng/pi-deck/pull/180), [#198](https://github.com/LiusuZeng/pi-deck/issues/198), [#200](https://github.com/LiusuZeng/pi-deck/pull/200)).
- Made diagnostic-log retention failures nonfatal to startup, avoided disabled
  session-sound audio contexts, and aligned **Add existing session** with peer
  sidebar actions
  ([#173](https://github.com/LiusuZeng/pi-deck/issues/173), [#189](https://github.com/LiusuZeng/pi-deck/pull/189), [#98](https://github.com/LiusuZeng/pi-deck/issues/98), [#122](https://github.com/LiusuZeng/pi-deck/pull/122), [#108](https://github.com/LiusuZeng/pi-deck/issues/108), [#115](https://github.com/LiusuZeng/pi-deck/pull/115)).
- Kept recovered runtime state terminal when Pi provides `agent_settled` without
  a preceding terminal event, and made concurrent stale metadata-owner recovery
  elect one safe winner without weakening live-owner protection
  ([#212](https://github.com/LiusuZeng/pi-deck/issues/212), [#227](https://github.com/LiusuZeng/pi-deck/issues/227), [#220](https://github.com/LiusuZeng/pi-deck/pull/220)).
- Prevented delayed bootstrap discovery from overwriting a newer session route,
  and coordinated concurrent recovery of an abandoned macOS Electron-runtime
  preparation lock
  ([#219](https://github.com/LiusuZeng/pi-deck/issues/219), [#224](https://github.com/LiusuZeng/pi-deck/pull/224), [#214](https://github.com/LiusuZeng/pi-deck/issues/214), [#217](https://github.com/LiusuZeng/pi-deck/pull/217)).
- Extended the existing uncertain-delivery protection to **Steer** and
  **Follow-up**, so an interrupted request is not presented as definitely
  rejected or offered an unsafe automatic retry
  ([#208](https://github.com/LiusuZeng/pi-deck/issues/208), [#222](https://github.com/LiusuZeng/pi-deck/pull/222)).
- Rejected unsupported workflow timeout settings with a clear recovery path
  rather than accepting limits that runs cannot enforce
  ([#213](https://github.com/LiusuZeng/pi-deck/issues/213), [#223](https://github.com/LiusuZeng/pi-deck/pull/223)).
- Kept Outputs review and revision sessions associated with the correct current
  revision across refresh, session initialization, and UI changes
  ([#210](https://github.com/LiusuZeng/pi-deck/issues/210), [#225](https://github.com/LiusuZeng/pi-deck/pull/225), [#211](https://github.com/LiusuZeng/pi-deck/issues/211), [#226](https://github.com/LiusuZeng/pi-deck/pull/226), [#209](https://github.com/LiusuZeng/pi-deck/issues/209), [#221](https://github.com/LiusuZeng/pi-deck/pull/221)).
- Made initial draft model/thinking defaults deterministic during asynchronous
  bootstrap. Preserved successful active-model and thinking discovery when
  sibling Pi discovery calls fail, using inventory fallback only when needed
  rather than discarding authoritative runtime state
  ([#156](https://github.com/LiusuZeng/pi-deck/issues/156), [#159](https://github.com/LiusuZeng/pi-deck/pull/159)).

### Documentation

- Recorded the shipped manual Outputs scope separately from unapproved future
  Local Output Library and Agent Workflow delivery proposals. These documents
  do not ship automatic agent publication, multi-file output packages, or
  automated GitHub/worktree delivery
  ([#229](https://github.com/LiusuZeng/pi-deck/pull/229), [#228](https://github.com/LiusuZeng/pi-deck/pull/228)).

### Tests

- Expanded deterministic unit and Electron coverage for Outputs integrity,
  session forks, workflow retry/restore, shutdown/recovery, drafts, intervention
  delivery, discovery lifecycle, delegated/subagent activity, usage accounting,
  metadata fault injection, RPC transport failures, and real-input scrolling.
- Removed fake-RPC bundle, child-shutdown, fork-completion, and synthesis-resume
  ordering races without adding retries, sleeps, or weaker assertions
  ([#128](https://github.com/LiusuZeng/pi-deck/issues/128), [#134](https://github.com/LiusuZeng/pi-deck/issues/134), [#137](https://github.com/LiusuZeng/pi-deck/pull/137), [#163](https://github.com/LiusuZeng/pi-deck/issues/163), [#179](https://github.com/LiusuZeng/pi-deck/pull/179), [#202](https://github.com/LiusuZeng/pi-deck/issues/202), [#203](https://github.com/LiusuZeng/pi-deck/pull/203), [#206](https://github.com/LiusuZeng/pi-deck/issues/206), [#207](https://github.com/LiusuZeng/pi-deck/pull/207)).

## [0.6.4] - 2026-09-12

Fourth dogfood stabilization release after Unified Work. This patch corrects a
remaining timeline scroll-follow race without changing the v0.6 product model.

### Fixed

- Preserved bottom-follow ownership through streaming layout changes so live
  Agent activity remains pinned to the latest output without bouncing, while
  deliberate wheel, touch, keyboard, and scrollbar scrolling still preserves
  the user's reading position ([#43](https://github.com/LiusuZeng/pi-deck/issues/43), [#92](https://github.com/LiusuZeng/pi-deck/pull/92)).

### Tests

- Kept the streaming trajectory assertion intact and made manual-scroll coverage
  establish explicit user intent before verifying that subsequent live activity
  does not pull the timeline back to the bottom.
- Retried transient temporary-directory cleanup races after Electron exits in
  authenticated real-Pi UI smoke tests, avoiding hosted macOS `ENOTEMPTY`
  teardown failures without changing application behavior ([#91](https://github.com/LiusuZeng/pi-deck/pull/91)).

## [0.6.3] - 2026-09-11

Third dogfood stabilization release after Unified Work. This patch closes the
remaining v0.6.2 dogfood backlog, fixes the workspace-usage scalability
regression introduced in v0.6.2, and makes long-running real-Pi sessions faster
and more predictable without changing the v0.6 product model.

### Added

- Added durable user-owned session titles that survive prompts, resume, relaunch,
  workspace moves, and archive/restore without changing Pi session identity ([#42](https://github.com/LiusuZeng/pi-deck/issues/42)).
- Added configurable audible cues for newly-entered Needs attention and Completed
  states, with transition deduplication and persisted preferences ([#44](https://github.com/LiusuZeng/pi-deck/issues/44)).

### Changed

- Made model choices unambiguous by exposing stable model id/provider identity in
  session and Parallel model pickers instead of relying on colliding friendly names ([#30](https://github.com/LiusuZeng/pi-deck/issues/30)).
- Painted the Pi Deck shell before heavyweight backend initialization and gated
  backend-dependent operations on explicit readiness ([#51](https://github.com/LiusuZeng/pi-deck/issues/51)).
- Isolated live chat streaming from unrelated App/Work renderer recomputation so
  active and background sessions update narrower UI boundaries ([#52](https://github.com/LiusuZeng/pi-deck/issues/52)).
- Made streaming Markdown and timeline derivation incremental so long responses
  reprocess the mutable tail instead of repeatedly walking finalized history ([#53](https://github.com/LiusuZeng/pi-deck/issues/53)).
- Skipped layout/paint work for offscreen transcript history while preserving
  dynamic row heights, scrolling, and expandable details ([#54](https://github.com/LiusuZeng/pi-deck/issues/54)).
- Reduced saved-session click-to-transcript latency by overlapping independent Pi
  state and message reads while preserving canonical resume validation ([#55](https://github.com/LiusuZeng/pi-deck/issues/55)).
- Made normal built-app launch validation constant-time, moving recursive source
  freshness checks to explicit deep validation/CI ([#56](https://github.com/LiusuZeng/pi-deck/issues/56)).

### Fixed

- Redesigned workspace usage accounting around compact maintained snapshots so
  reads no longer rescan full JSONL transcripts on live UI updates, eliminating
  the v0.6.2 multi-session slowdown / main-process OOM regression ([#50](https://github.com/LiusuZeng/pi-deck/issues/50)).
- Fixed real-Pi thinking capability discovery so reasoning-capable models no
  longer collapse to an Off-only Thinking menu when runtime level discovery is
  sparse; model capabilities now provide the correct fallback ([#72](https://github.com/LiusuZeng/pi-deck/issues/72)).
- Preserved and surfaced command execution results in expanded Agent activity
  details, including useful output/error/status information when Pi reports it ([#41](https://github.com/LiusuZeng/pi-deck/issues/41)).
- Stabilized live Agent activity timeline scrolling so bottom-follow remains
  pinned without fighting deliberate manual scrolling ([#43](https://github.com/LiusuZeng/pi-deck/issues/43)).
- Kept live sidebar session ordering spatially stable during same-status runtime
  updates instead of continuously re-sorting by activity recency ([#49](https://github.com/LiusuZeng/pi-deck/issues/49)).
- Fixed Agent Workflows workspace-scope controls so long labels remain contained
  instead of clipping or overlapping adjacent UI ([#35](https://github.com/LiusuZeng/pi-deck/issues/35)).
- Hid Markdown code language hints such as py, js, and bash from the rendered
  code text while retaining them as parsing/highlighting metadata ([#37](https://github.com/LiusuZeng/pi-deck/issues/37)).
- Completed macOS runtime identity so normal source/built launches present as
  Pi Deck rather than Electron in the Dock ([#48](https://github.com/LiusuZeng/pi-deck/issues/48)).

### Tests

- Made GitHub CI the authoritative routine correctness gate and removed known
  nondeterministic Electron E2E races rather than masking them with retries ([#61](https://github.com/LiusuZeng/pi-deck/issues/61)).
- Expanded deterministic regression coverage for compact usage accounting,
  startup ordering, renderer isolation, incremental streaming, long transcripts,
  saved-session resume latency, model/thinking capability discovery, session
  rename/sounds, navigation stability, and macOS runtime identity.
- Keep the final release gate as exact-main npm run verify:release, including
  the authenticated real-Pi smoke suite, before tagging.

## [0.6.2] - 2026-09-03

Second dogfood stabilization release after Unified Work. This patch focuses on
durable Work continuity, real-Pi parity, clearer session activity, and
trustworthy usage/accounting while keeping the v0.6 product model intact.

### Added

- Added durable workspace-level token and reported-cost accounting that includes
  normal sessions and private Parallel work while avoiding double counting ([#21](https://github.com/LiusuZeng/pi-deck/issues/21)).
- Added inline workspace ownership for New Session drafts so users can start
  immediately and optionally change workspace before the first prompt ([#23](https://github.com/LiusuZeng/pi-deck/issues/23)).
- Added Pi Deck's own three-card application/Dock icon instead of Electron
  branding ([#26](https://github.com/LiusuZeng/pi-deck/issues/26)).

### Changed

- Simplified Work status taxonomy by renaming Pending to Queued and removing
  Idle from the operational Work surface ([#22](https://github.com/LiusuZeng/pi-deck/issues/22)).
- Refined Agent activity into a more semantic execution narrative while keeping
  lower-level tool details available on demand ([#18](https://github.com/LiusuZeng/pi-deck/issues/18)).
- Made All Work counts use one consistent total-Work meaning across navigation,
  scope selection, and filters ([#24](https://github.com/LiusuZeng/pi-deck/issues/24)).

### Fixed

- Preserved Completed Work and its stable completion timestamp across app
  relaunch and saved-session rehydration ([#25](https://github.com/LiusuZeng/pi-deck/issues/25)).
- Allowed private Parallel task sessions to start and progress while the parent
  session is busy running a command ([#32](https://github.com/LiusuZeng/pi-deck/issues/32)).
- Fixed real-Pi session usage metering by mapping current Pi session statistics
  instead of leaving token/cache/cost fields at zero ([#27](https://github.com/LiusuZeng/pi-deck/issues/27)).
- Restored login-shell environment capture for real Pi workers so normal
  non-interactive terminal tools and PATH-dependent CLIs are available in Deck ([#38](https://github.com/LiusuZeng/pi-deck/issues/38)).
- Made bare http(s) and mailto URLs clickable in session text and tool details
  while preserving safe-scheme and code-block behavior ([#28](https://github.com/LiusuZeng/pi-deck/issues/28)).
- Accepted fire-and-forget Extension UI updates such as setWidget without
  surfacing misleading user-facing Diagnostics ([#36](https://github.com/LiusuZeng/pi-deck/issues/36)).

### Tests

- Added deterministic regression coverage for durable Completed rehydration,
  Work taxonomy/count semantics, workspace usage accounting, inline workspace
  ownership, Parallel parent-busy concurrency, semantic Agent activity, app
  identity, safe autolinking, real-Pi usage mapping, and login-shell environment
  parity.
- Kept the release gate as exact-main `npm run verify:release`, including the
  authenticated real-Pi smoke suite, before tagging.

## [0.6.1] - 2026-08-26

First dogfood stabilization release after Unified Work. This patch focuses on
making daily supervision more reliable, spatially stable, and easier to read
without changing the v0.6 product model.

### Added

- Added shell-style `ArrowUp` / `ArrowDown` prompt history for the current
  session while preserving unsent drafts, native multiline caret movement,
  modifier-key navigation, IME composition, and text-only recall semantics.
- Added a compact **Agent activity** presentation that groups consecutive
  thinking and tool execution beneath the conversational timeline while keeping
  completed activity collapsed by default and failures inspectable.

### Changed

- Ordered Completed Work as a deterministic oldest-completed-first follow-up
  queue using completion time instead of generic activity recency.
- Kept same-status Work cards spatially stable while ordinary runtime progress
  updates arrive, while still allowing meaningful status transitions to move
  work between sections.
- Made assistant responses visually primary over execution trace so tool-heavy
  sessions are easier to scan without removing diagnostic transparency.

### Fixed

- Hardened workflow-owned Pi runtime lifecycle handling so public session close,
  delete, reset, and workspace archive operations cannot race scheduler-owned
  terminal persistence or retirement.
- Kept expanded tool and subagent detail content fully scrollable above the
  fixed composer, including resize and re-expansion cases.
- Restored workspace overflow actions to a compact vertical menu with distinct,
  usable targets instead of an overlapping horizontal layout.
- Removed raw serialized tool payloads from the normal collapsed Agent activity
  surface while retaining full details on demand.

### Tests

- Added deterministic unit, renderer, scheduler, and Electron regressions for
  workflow runtime ownership, expanded-detail geometry, stable Work ordering,
  workspace menu layout, Completed queue semantics, prompt-history boundaries,
  and Agent activity grouping/failure visibility.
- Verified the integrated patch set on the merged `main` candidate before
  release preparation; final exact-main `verify:release` evidence remains
  required before tagging.

## [0.6.0] - 2026-08-24

Unified Work brings workspace navigation, cross-workspace supervision, and
per-session interaction into one Work-oriented experience. All Work and
workspace Work are renderer-derived projections of runtime and Pi session
state; Work is not a persisted entity. Sessions created from All Work still
receive the persisted default workspace internally, while workspace
organization remains optional in the user experience.

### Added

- Added **All Work**, a global overview of active and saved work across active
  workspaces, with the same surface available as workspace-scoped Work.
- Added direct workspace-to-Work navigation and exact Work-origin return paths
  from session detail.

### Changed

- Replaced the former Work inbox destination with **All Work** and scoped
  **Work**, keeping one navigation path from global overview to session detail.
- Changed workspace selection to open that workspace's Work overview instead of
  treating workspace browsing and work supervision as unrelated modes.
- Kept the persisted default workspace as an internal fallback for global
  session creation while hiding its sidebar row, scope option, and Work-row
  provenance until a named workspace exists.
- Made Work a stable primary surface rather than a closable inbox; session
  detail now requires an explicit Work row, New Session, saved-session, or
  workflow drill-in action.
- Kept **Agent Workflows** as a separate, explicit advanced orchestration
  surface rather than folding workflow runs into normal Work.

### Fixed

- Preserved canonical saved-session identity and workspace ownership while
  opening Work rows, resuming sessions, and switching workspace scope.
- Kept active runtimes attached while navigating between All Work, scoped Work,
  session detail, and Agent Workflows.
- Read Pi's durable `session_info` names during static discovery so a Parallel
  parent's synthesis turn cannot relabel the canonical parent as a top-level
  internal session after refresh or restart; identity is structural rather than
  repaired with heuristic cleanup.
- Preserved each Work scope's status filter, focus, and scroll context through
  Session drill-in and Back: a stable row restores meaningful mouse offset and
  keyboard focus, while a missing row gracefully resets and focuses the visible
  heading.
- Kept extension-input waits mutation-protected and retained fake backend mode
  when creating drafts in named workspaces.

### Tests

- Added integrated fake Electron coverage for launch at All Work, global and
  workspace-scoped navigation, Work-row session drill-in and Back origins,
  default-workspace global creation and progressive disclosure, removal of the
  legacy Work close action, retained Work filters/focus, runtime retention,
  ownership, and private task exclusion.
- Extended authenticated production Parallel coverage through synthesis and
  restart, proving one durable parent JSONL and identity/title across the
  sidebar, All Work, scoped Work, and Pi JSONL discovery.

## [0.5.5] - 2026-08-22

### Added

- Added deterministic Parallel mode routing: prompts default to one or more
  private, model-planned task sessions while a one-prompt **Work in parent**
  override keeps direct conversation available.
- Added a flat, parent-only task panel with safe brief, lifecycle, elapsed,
  attempt, progress, capacity, and queue information.
- Added persistent parallel-worker defaults and per-prompt model/thinking
  overrides, with secure task attachment materialization.

### Changed

- Replaced model-elected `deck_delegate` routing with a private structured
  planner and parent-owned task-session orchestrator.
- Limited each parent to 10 active task sessions, queued excess work in order,
  retried failed tasks three times, and automatically synthesized terminal
  results through the parent.
- Kept private planner/task workers ephemeral with `--no-session`; unfinished
  work is restored only as interrupted parent trace and never resumed.

### Fixed

- Kept task status visible when Parallel mode is switched off, preserved failed
  task prompts and settings state, anchored/focused task UI popovers correctly,
  and prevented private session files or attachment payloads from leaking into
  session navigation or durable task state.
- Made active task clocks tick continuously and surfaced payload-free major-step
  labels so long-running private work no longer appears hung.
- Rendered safe GitHub-style Markdown tables semantically with horizontal
  scrolling on narrow conversation layouts.
- Acknowledged Parallel submissions immediately while planning and prevented
  duplicate in-flight planning.
- Made worker-model option values DOM-safe and reset model-specific thinking in
  the same state update, preventing a stale callback from reverting the chosen
  worker model to **Use persistent default**.
- Disabled the model-visible legacy `deck_delegate` tool by default so ordinary
  prompts cannot bypass deterministic planning or become stranded on legacy
  task limits; compatibility use now requires explicit opt-in.
- Assigned legacy or omitted-workspace chat creation to the stable default
  workspace without changing the user's active named workspace, preventing
  unowned runtimes and misplaced session references.

### Tests

- Added deterministic 12-task fan-out, active-limit queueing, retry, synthesis,
  attachment privacy, parent-override, and restart regressions.
- Added authenticated real-Pi coverage proving ordinary Parallel prompts use
  the production planner to create multiple private task sessions without the
  bridge harness or a routing fixture, the legacy bridge is absent by default,
  and selected worker models remain selected.

## [0.5.4] - 2026-08-16

### Fixed

- Allowed parallel multitasking to be enabled in a new draft session before its
  first prompt, then applied that mode during parent-worker creation so the
  first prompt can delegate work.
- Preserved the selected draft mode as its session becomes runtime-backed and
  persisted it with the newly created Pi session.

### Tests

- Updated clean-profile Electron coverage to prove that a first prompt can
  delegate after parallel multitasking is enabled in a draft.

## [0.5.3] - 2026-08-16

### Fixed

- Kept the parallel multitasking control visible in a new draft session, with a
  clear explanation that Pi must first be started with a prompt.
- Improved the control's empty-state tooltip and accessible label so users can
  discover and enable parallel multitasking without guessing.

### Tests

- Added clean-profile Electron coverage for multitasking control visibility and
  its pre-runtime guidance.

## [0.5.2] - 2026-08-16

### Fixed

- Prevented sidebar and archived-session lists, action menus, attachment rows,
  chat messages, composer controls, and model choices from clipping, overlapping,
  or overflowing at supported window sizes.
- Made workflow input and compact inspector overlays keyboard-safe, and kept
  workflow builder, graph cards, route labels, run output, and human controls
  within their intended bounds.
- Restored initial keyboard focus for portalled menus, including Appearance.
- Enlarged Work Inbox close and filter hit targets without changing visual density.

### Tests

- Added renderer and Electron regressions for long content, responsive layout,
  menu placement and focus, workflow graph geometry, modal focus handling, and
  control hit areas.

## [0.5.1] - 2026-08-16

### Fixed

- Restored workflow-builder interactivity after editing workflow and step names.
- Prevented stale workflow refreshes from blocking newly started live-run monitoring.
- Restored visible delegated-task status snapshots when live multitask events are missed.
- Serialized concurrent fan-out occurrence completions so no child completion is lost.

### Tests

- Added real-Pi UI coverage for workflow editing, live monitoring, and delegated task status.
- Added a deterministic regression for concurrent fan-out completion.

## [0.5.0] - 2026-08-15

Major feature release adding Agent Workflows and interactive multitasking.

### Added

- Added persistent, role-based Agent Workflows with Workers, Deciders,
  Orchestrators, Human checkpoints, graph authoring, canonical JSON, scoped
  templates, live run monitoring, retries, and restart recovery.
- Added accessible static and live execution graphs with deterministic layout,
  keyboard traversal, text alternatives, workflow-state updates, input-source
  annotations, fan-out and loop progress, and Pi-session drill-in.
- Added explicit, persisted workflow input-source bindings with deterministic
  retry, loop, and fan-out lineage resolution.
- Added interactive multitasking: a parent Pi session can delegate isolated
  child tasks through an authenticated local bridge, monitor their status, and
  safely resume persisted delegated work.
- Added real-Pi, workflow, multitask, recovery, concurrency, graph
  accessibility, and restart end-to-end coverage.

### Changed

- Workflow nodes now use stable opaque UUIDs rather than mutable display names;
  existing persisted workflow data is migrated with recovery backups.
- Agent Workflow scope selection now supports every active workspace while
  preserving global and previously saved scopes.

### Fixed

- Restored persisted real-Pi message content correctly after session restart.
- Resolved managed-runtime project lookup for delegated real-Pi child workers.
- Prevented cancelled or stale workflow occurrences from being resurrected
  during restart/retry races.

## [0.4.0] - 2026-08-03

Feature release adding a unified Work inbox for parallel session management.

### Added

- Added a global Work inbox covering all workspaces and workspace-scoped views.
- Added tag-based workspace and status filtering for needs attention, failed,
  pending, in progress, completed, and idle sessions.
- Added idle saved-session rows so existing sessions remain discoverable from
  the inbox without increasing actionable counts.

### Changed

- Renamed the sidebar entry to Work inbox and compacted workspace actions into
  overflow menus to keep the workspace tree readable.

### Fixed

- Starting a new session now exits the Work inbox and immediately shows the
  new session composer.

### Tests

- Added domain, renderer, and Electron end-to-end coverage for scoped inbox
  filtering, idle sessions, draft exclusion, and new-session navigation.

## [0.3.0] - 2026-08-03

Feature release introducing grouped workspaces and a more resilient,
keyboard-accessible session management experience.

### Added

- Added directory-independent workspaces for grouping related Pi sessions by topic.
- Added sidebar workspace navigation with session browsing, workspace creation
  and renaming, session add/move/remove/delete actions, and workspace/session
  archive and restore flows.
- Added a default workspace for ungrouped sessions and managed runtime context
  under Pi Deck's metadata directory.
- Added active-workspace, keyboard-navigation, and error-announcement
  accessibility coverage.

### Changed

- Made the sidebar the primary workspace navigator and clarified the active
  workspace with a compact checkmark indicator.
- Kept workspace membership independent from Pi JSONL files and working folders, including across relaunches.
- Made runtime shutdown internal to session lifecycle management rather than a user-facing workspace action.

### Fixed

- Prevented sandboxed macOS GUI launches from surfacing avoidable Electron crash dialogs during development.
- Preserved workspace and session metadata when saved-session titles or archived state refresh.
- Made slash-command and model/thinking menus keyboard accessible with reliable focus restoration.
- Announced composer, extension, timeline, and provider errors to assistive technologies.

### Tests

- Added workspace lifecycle, relaunch, archive/restore, membership, and directory-independent E2E coverage.
- Added keyboard accessibility regressions for slash commands, menus, focus restoration, and active-workspace state.

## [0.2.0] - 2026-08-01

Feature release adding a persistent, accessible appearance system across the
Electron shell and complete Pi Deck interface.

### Added

- Added a persisted System, Light, and Dark appearance preference that applies
  through Electron before the first window paint and follows live macOS changes
  in System mode.
- Added a keyboard-accessible header appearance menu and semantic dark colors
  for the complete chat, session, composer, tool, diagnostic, attachment, and
  extension-request interface.
- Added settings migration, native-theme helper, menu-navigation, and Electron
  persistence/relaunch coverage for appearance changes.

## [0.1.1] - 2026-07-31

Patch release aligning Pi Deck with production Pi RPC lifecycle events and
hardening project, worker, attachment, and session metadata boundaries.

### Fixed

- Correctly handled production-shaped provider errors, `agent_end` retry state,
  retry completion/failure, final retry messages, and user cancellation during
  retry backoff without exposing idle controls while Pi is still busy.
- Reclaimed workers, runtime maps, locks, and capacity when initial snapshots or
  draft model/thinking setup fail, while preserving accepted prompts.
- Preserved session titles, transcripts, identity, and cached metadata when
  model or thinking changes return metadata-only snapshots, including Pi's
  `sessionName` field.
- Preserved composer text and attachment authority across failed and partial
  session deletion, including failures after an attached runtime has closed.
- Removed a full-suite race in fake worker terminal-event coverage.

### Security

- Treated renderer-supplied project IDs as opaque `ProjectStore` references and
  revalidated canonical selected roots before model discovery, scans, worker
  creation, resume, and deletion.
- Replaced unbounded attachment payload retention with a count- and byte-bounded,
  expiring store that consumes tokens only after successful delivery and
  releases them on removal, owner teardown, runtime exit, deletion, and reset.
- Separated one-use attachment owner generations from stable session IDs so
  late picker results cannot resurrect discarded authority while legitimate
  project navigation, renderer reload, and session resume remain usable.

### Tests

- Added production-shaped fake RPC fixtures and focused unit/Electron E2E
  regressions for retry/abort behavior, project authorization, worker cleanup,
  metadata refresh, attachment lifecycle, and transactional deletion failures.

## [0.1.0] - 2026-07-30

Initial source release of Pi Deck, a local macOS Electron control plane for Pi
coding-agent sessions.

### Added

- Real and deterministic fake Pi backends, with an isolated `pi --mode rpc`
  worker and event stream for each attached session.
- Project and session management: native folder selection, recent projects,
  project-scoped session discovery, lazy session drafts, resume, refresh,
  search, runtime close, and safe session deletion.
- Multi-session workflows with configurable worker capacity, background workers
  that remain attached across project navigation, attention-first ordering, and
  duplicate-resume protection.
- Streaming chat with safe Markdown, collapsible thinking, tool lifecycle cards,
  elapsed activity status, abort, steer, queued follow-up, retry, and runtime
  recovery controls.
- Per-session model and thinking controls, model capability discovery, Pi slash
  command discovery, and token, context, cache, and cost statistics when Pi
  reports them.
- Native file picking, drag and drop, pasted images, resumed image previews, and
  explicit project-relative path references for non-image files.
- PNG, JPEG, WebP, and GIF inputs with model/settings gates, content sniffing,
  20 MB and 50-megapixel safety limits, and optional resizing to a 2000 x 2000
  bounding box.
- Desktop responses for Pi extension `select`, `confirm`, `input`, and `editor`
  requests, including background attention state and stale-response rejection.
- Production-style and development launchers, stale-build detection, a fake RPC
  harness, unit/integration coverage, Electron end-to-end tests, and opt-in real
  Pi smoke tests.

### Changed

- The chat workspace and session sidebar use compact, shared controls with
  responsive layouts, per-session composer drafts, and keyboard-accessible
  session actions.
- Existing build output launches without an implicit rebuild; explicit build
  commands now produce and validate a build manifest.
- Startup creates a lightweight draft shell and defers Pi worker creation until
  the first prompt or an explicit session resume.
- Pi launch configuration, project-session persistence, runtime status polling,
  JSONL framing, and renderer stream updates are cached, bounded, batched, or
  coalesced to reduce startup and streaming overhead.

### Fixed

- Preserved the correct session state and event routing during project switches,
  background activity, asynchronous actions, stale renderer requests, and
  missed completion events.
- Surfaced startup, worker-exit, provider, usage-limit, resume, and attachment
  failures without silently falling back to a fake or idle state.
- Prevented duplicate session resumes, stale warm workers, worker-capacity races,
  and stale runtime/session locks.
- Validated recent project folders and saved Pi sessions before navigation or
  resume, and kept deletion authority scoped to canonical, indexed session
  files.
- Corrected attachment MIME detection, file-path references, image-policy
  enforcement, resumed image previews, and deletion of attached or resumed
  sessions.
- Improved icon and session-control accessibility and removed overlapping
  sidebar actions.

### Security

- Sandboxed the renderer with context isolation, Node integration disabled, a
  strict production Content Security Policy, and validated typed IPC at the
  preload/main boundary.
- Kept filesystem and subprocess authority in Electron main, using opaque
  attachment tokens instead of renderer-controlled read paths.
- Added canonical path, extension, header, project, and session-directory checks
  before session resume or deletion; deleted files are moved to Trash when
  possible.
- Restricted external links to approved protocols and added image
  signature/dimension validation before decoding or forwarding data to Pi.
- Bounded JSONL records, buffered transport data, and session-directory scans to
  limit malformed-input and resource-exhaustion risk.

### Requirements

- macOS.
- Node.js 22.12 or newer and npm.
- A working Pi executable with RPC-mode support and provider authentication for
  real prompts.

### Known limitations

- This release runs from source; it does not include a packaged, signed, or
  notarized macOS installer.
- Worker capacity is enforced, but starts are blocked rather than queued when
  capacity is reached.
- Full settings, diagnostics, project-trust, and resource-inspection screens are
  not yet available; advanced configuration remains environment- or file-driven.
- Extension interfaces beyond `select`, `confirm`, `input`, and `editor` do not
  have bespoke desktop controls.
- Tool cards do not yet provide rich diffs, output search, or advanced filtering.
- Concurrent external writes to the same Pi session are unsupported.
- Pi Deck cannot reconnect to an RPC subprocess after an Electron main-process
  crash; persisted sessions can be reopened, but unsaved partial stream text may
  be lost.

[Unreleased]: https://github.com/LiusuZeng/pi-deck/compare/v0.6.6...HEAD
[0.6.6]: https://github.com/LiusuZeng/pi-deck/compare/v0.6.5...v0.6.6
[0.6.5]: https://github.com/LiusuZeng/pi-deck/compare/v0.6.4...v0.6.5
[0.6.4]: https://github.com/LiusuZeng/pi-deck/compare/v0.6.3...v0.6.4
[0.6.3]: https://github.com/LiusuZeng/pi-deck/compare/v0.6.2...v0.6.3
[0.6.2]: https://github.com/LiusuZeng/pi-deck/compare/v0.6.1...v0.6.2
[0.6.1]: https://github.com/LiusuZeng/pi-deck/compare/v0.6.0...v0.6.1
[0.6.0]: https://github.com/LiusuZeng/pi-deck/compare/v0.5.5...v0.6.0
[0.5.5]: https://github.com/LiusuZeng/pi-deck/compare/v0.5.4...v0.5.5
[0.5.4]: https://github.com/LiusuZeng/pi-deck/compare/v0.5.3...v0.5.4
[0.5.3]: https://github.com/LiusuZeng/pi-deck/compare/v0.5.2...v0.5.3
[0.5.2]: https://github.com/LiusuZeng/pi-deck/compare/v0.5.1...v0.5.2
[0.5.1]: https://github.com/LiusuZeng/pi-deck/compare/v0.5.0...v0.5.1
[0.5.0]: https://github.com/LiusuZeng/pi-deck/compare/v0.4.0...v0.5.0
[0.4.0]: https://github.com/LiusuZeng/pi-deck/compare/v0.3.0...v0.4.0
[0.3.0]: https://github.com/LiusuZeng/pi-deck/compare/v0.2.0...v0.3.0
[0.2.0]: https://github.com/LiusuZeng/pi-deck/compare/v0.1.1...v0.2.0
[0.1.1]: https://github.com/LiusuZeng/pi-deck/compare/v0.1.0...v0.1.1
[0.1.0]: https://github.com/LiusuZeng/pi-deck/releases/tag/v0.1.0
