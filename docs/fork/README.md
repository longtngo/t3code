# Fork registry

This checkout is a long-lived personal fork of `pingdotgg/t3code`. Upstream work is merged in
periodically; fork work never goes back upstream. This file records the things a reconcile must
not silently break — the invariants that are _invisible to the test suite_ and therefore cannot
be recovered from a green gate.

Everything here was verified against the tree, not recalled. Re-verify before trusting it: a
stale entry is a hypothesis, not evidence.

## Topology

|            |                                                           |
| ---------- | --------------------------------------------------------- |
| `origin`   | `pingdotgg/t3code` — upstream, read-only                  |
| `fork`     | `longtngo/t3code` — backup remote for `personal`          |
| `personal` | the fork trunk. Work lands here by **direct push, no PR** |

Reconcile is `git merge origin/main` into `personal`. Feature work branches off `personal`
(never `origin/main` — branching off upstream silently drops every fork feature).

`git rerere` is enabled repo-locally (`git config rerere.enabled true`; a fresh clone does not
carry it, so set it before merging) so conflict resolutions replay across reconciles.
`rerere.autoupdate` is deliberately left off: a replayed resolution still needs review, because
a resolution that was right against one upstream shape can be wrong against the next.

## Surface

As of 2026-10-03 the fork runs on upstream's orchestrator v2 (#2829, `de34391427`), ported in
units rather than merged. The server core is `apps/server/src/orchestration-v2/`;
`apps/server/src/orchestration/` and the V1 provider adapters no longer exist. Where v2 already did
what a fork feature did, upstream's version was adopted and the entry below is marked RETIRED with
what superseded it. Every probe below was re-run against the ported tree.

The 67th reconcile (2026-12-23, 2,871 commits) brought upstream migrations 150-180 (ids 160-190,
invariant 1), whose manifest now imports each migration lazily, Node 26.15.1 (invariant 46), GT v12
stable (12.0.0) and `@cursor/sdk` 1.7.0. The client-runtime state split into keyed services:
`state/environmentShells.ts` and `state/environmentThreads.ts` replace the subscription code of
`shell.ts` and `threads.ts` and carry the fork's `resubscribeOnCompletionAfter: "250 millis"` (one
site each). Chat file links open upstream's file dialog by default (invariant 11). Upstream moved
server ownership, `fixPath` and `runServer` to `serverStartup.ts` and the CLI flags to
`cli/serverFlags.ts`, so the fork's PATH cache and `--disable-auth` moved there. Background reactors
read two new hubs (invariant 18), and GitHub accounts can be chosen in Settings (invariant 78).

The 66th reconcile (2026-12-16, 2,446 commits) brought upstream migrations 134-149 (ids 144-159,
invariant 1) and replaced the root `typecheck` and `lint` scripts with upstream's `check`
(`pnpm verify` is now `fmt:check`, `check`, `test`). The orchestrator v2 files lost their `V2`
suffix (`ClaudeAdapter.ts`, `CodexAdapter.ts`, `ProviderAdapter*` types), `ProviderReplayHarness` and
the replay, story and benchmark trees moved up to `apps/server/` and `apps/server/testkit/`, and the
fork's turn-start test helpers now live in `testkit/ProviderTurnStartFixtures.ts`. Adopted, not
ported: upstream's `ws.ts` split (#56170, invariant 65), its removal of the slow-request toast
(#55140, invariant 23 retired), its auto-pull in `GitWorkflowService` (the fork's idle gate runs before
it), its test prune and mock-soup lint (invariant 72), and GT 12, which dropped `getCurrentMessages`,
so the fork's sync `m` resolver in `apps/web/src/i18n/messages.ts` is fed from `i18n/runtime.ts`
through `getMessages`. Upstream's V2 preview reconcile stays out (invariant 1).

The 65th reconcile (2026-12-09, 1,179 commits) brought upstream migrations 128-133 (ids 138-143,
invariant 1), Node 26.14.0 (invariant 46) and upstream's test prune (c4c0b716c2), which deleted
the only guard test of invariant 33 and parts of 74 and 76. The fork's sidebar is upstream's now: the
fork's custom sections, sidebar Queue block and drag/drop zones are dropped (invariants 64 and 67).

The 64th reconcile (2026-12-04, 1,132 commits) brought Effect 4.2.0 (`makeHandle` now needs
`exitStatus`), upstream migrations 122-127 (ids 132-137, invariant 1), and GT v12. GT v12 translates
only tagged templates: `` gt`Queue slots: ${{ total }}` ``, `` msg({ context })`Task` ``, and
`` gt`${plural({ count }, { one: part`...`, other: part`...` })}` `` for plurals. A `gt("...")` or
`msg("...", { vars })` call either fails typecheck or keeps a stale catalog key, so fork copy uses the
tagged form too. `pnpm run i18n:check` is not part of `pnpm verify`, so run it by hand after
converting: retired fork keys must hand their translations to the new keys. Components read settings
search rows through upstream's `useSearchableSetting()`, because `searchableSetting(id).title` is now
a `Msg`. Upstream replaced the Grok ACP adapter with Grok Build on the Cursor SDK
(`packages/provider-cursor`), and the fork's presentation fields moved with it. Upstream's os-jank CLI-dirs fallback
(#24632) is adopted after the 64th reconcile; the fork keeps only its last-good PATH cache in front of
it (`os-jank.ts`, `resolvePathCacheFile`; the startup caller is `serverStartup.ts`), which restores
nvm/mise/fnm entries a fixed dir list cannot. No test asserts that the caller passes it.

The 62nd reconcile (2026-11-28, 1,559 commits) brought Effect 4.1.6, Expo patch bumps (invariant 2),
upstream migrations 111-119 (ids 121-129, invariant 1), the per-thread checkpoint capture index
(invariant 55), and upstream's removal of the changed-files card under assistant turns. Upstream's
"Agent tasks" section in Thread details replaced the fork's task list panel and is on by default
here (`threadDetailsItems.ts`); the fork keeps its Background panel and the toggle's task fraction
(`chat/taskListToggleSummary.ts`, fed by upstream's `findLatestTaskList`).

The 57th reconcile (2026-11-09, 178 commits) brought upstream's Labs cleanup (#33131): plan mode is
gone on both send paths (the fork's queued send included), the old Labs toggles are gone, and
upstream deleted its context-window meter and `ContextWindowMeter.logic.ts` for
`chat/compaction.logic.ts` (invariant 10). Upstream #31739 persists a model pick on the thread as
soon as it is made (`useApplyThreadModelPick`, `releaseModelSelection`, mobile
`selectThreadModel`); it is adopted beside the fork's `modelSelectionBasis`, and a release also
drops the basis. Upstream #32448 removed the Cursor Keychain "Enable" feature and its setting, so
the fork's settings-write gate on that button went with it. A server-rejected pick now loses the
draft pick (the optimistic thread shows it, adopt supersedes the draft, the rollback restores the
old model), where upstream keeps it in the draft; an error is still shown.

The 55th reconcile (2026-11-04, 1,203 commits) brought Effect 4.1.2: `effect/Crypto` is gone
(fork code uses `effect/crypto/SecureRandom`, tests provide `NodeCrypto.layer`) and `pipe` takes at
most 20 arguments, so long fork test layer pipes are split in two. Upstream's managed policy and
secret providers are ported onto the fork's `serverSettings.ts` structure (raw-file cache, rescan,
queue-slot guard); a test layer now needs `ManagedPolicy.layerTest()`. Upstream's pin/archive projects
(migration id 85) sat beside the fork's `members` (retired at the 61st reconcile, invariant 42). Upstream's rm-safety deny for bypass mode in
`ClaudeAdapter.ts` is unreachable here: the fork's full-access grant (`8e23d07b0`) allows a forwarded
ask first. Upstream's event compaction is gone for pruning, and with it the fork's section-set
compaction rule. The Claude context window is the CLI's number, then the catalog's, then the window
Claude reports (no 200k fallback); see invariant 22.

The 45th reconcile (2026-10-07, 188 commits) brought effect 4.0.1 stable (`effect/unstable/*`
imports are now `effect/*`) and upstream's flattening of `Services/` and `Layers/` into one module
per service, with layers named `layer`/`layerXyz`. Fork-only services stay at their old
`Services/`/`Layers/` paths and import the flattened upstream modules. Upstream's `ws.ts` now
instruments RPCs in group middleware, so the fork's handlers were ported onto upstream's file
without wrappers, and each fork method needs an entry in `RPC_AGGREGATES`
(`observability/RpcInstrumentation.ts`) and `RPC_REQUIRED_SCOPES` (`auth/RpcAuthorization.ts`).
Upstream's `includeRemote: false` vcs status subscription replaced the fork's `localOnly` flag;
the fork keeps the `vcsLocalOnlyStatus` capability as the "this server honours it" signal.
Upstream's compact-and-send replaced the fork's resume compaction banner. The fork's `"timeout"`
and `"spawn"` git failure reasons moved into upstream's `GitCommandFailureReason`.
Startup auto-pull is upstream's (#14912): it runs after activation instead of the fork's
bounded, awaited phase, so `autoPullProjects` asks `VcsAutoPullPolicy.isIdle` per root and skips a
busy checkout. The policy is a `Context.Reference` that defaults to "idle", so `server.ts` provides
`layerVcsAutoPullPolicy` to both the broadcaster and the startup layer; a consumer it misses pulls
under running threads with nothing failing. The fork's "Undo closed tab" stack and its
`closedTabUndoLimit` setting are retired for upstream's reopen-closed-view shortcut (#15207).
Upstream #10298 bound a JS boolean in `AuthPairingLinks.consumeAvailable`, which `node:sqlite`
rejects; upstream #16730 now binds `1`/`0` itself, so that line is upstream's again.

The 46th reconcile (2026-10-09, 167 commits) moved every provider but Codex and Claude into its
own package (`packages/provider-{core,acp,acp-registry,cursor,grok,opencode,pi,muse,testing}`),
and drivers now read settings through `ProviderHost` (`host.settings.get`), not
`ServerSettingsService`. Fork-only files keep their paths and import the moved modules by package
specifier (`@t3tools/provider-core/server/IdAllocator`, `@t3tools/shared/atomicWrite`,
`@t3tools/provider-cursor/settings` for `CursorSettings`, ...); git's rename map is the lookup.
Upstream #17300 dropped the legacy per-driver `providers` settings map, so the fork's patch
mirrors for it (`configDirPath`, `outputStyle`, Codex `setupMode`) and their tests went with it;
`providerInstances.*.config` is the only Claude settings path. The fork's scoped-settings refusal
copy was retired for upstream's per-environment failure messages, and the composer's
resume-compaction menu for upstream's Compact/Full chip.

The 52nd reconcile (2026-10-23, 196 commits) brought upstream's split of `ChatView` and
`ChatComposer` into about twenty hooks (`chat/useComposerSend.ts`, `useMultipleModelSend.ts`,
`useTimelineRewind.ts`, `useComposerSelection.ts`, `useRightPanelActions.ts`, `useThreadLifecycle.tsx`,
`ComposerControlsBar.tsx`, ...). The fork's code in those blocks moved with them: the offline outbox
and the Queue slot release live in the two send hooks, `claimThreadRewind` and the discard count in
`useTimelineRewind`, the model pick's `basis` in `useComposerSelection`. The Stop ladder, the member
guard banner (retired at the 61st reconcile), the strip toggle and the task/background panels stay in `ChatView`. Upstream also
pinned Node to exactly 26.12.1 (invariant 46) and made two lint rules errors that fork code broke:
`no-em-dash-copy` (fork copy reworded) and `no-polling-loop-in-tests` (invariant 72).

The 53rd reconcile (2026-10-26, 384 commits) brought upstream's comment prune (#21514: a comment
block over four lines, or a bare `#123` reference, fails `t3code/no-low-value-comments`), new
Effect language-service diagnostics that typecheck as errors (`preferSucceedSomeOrNone`,
`effectFnOpportunity`, `preferTypedSchemaDecoder`, ...), a per-file React effect ledger
(invariant 73), and settings as a modal over the thread (`routes/_chat.settings.*`, closed by
`AppRouteModal`). The fork's three settings routes moved under `_chat`. Its "Escape inside a field keeps
settings open" guard was retired on 2026-12-09 for upstream's behaviour: Escape closes Settings, a commit-on-blur field
saves what was typed, and only fields with their own Escape handler discard their edit. Source control
moved again: forge definitions are `shared/definition.ts` (not `client/`), GitHub media is fetched in
`packages/source-control-github/src/server/gitHubMediaFetch.ts`, and the per-folder account still
flows through as `cwd` on `SourceControlMediaRequest` and in the search-coverage key of
`GitHubPullRequestProvider`. `packages/source-control-github` re-exports five server modules the
fork's tests import (`GitHubCredentials`, `GitHubRest`, `GitHubPullRequestApi`,
`GitHubPullRequestProvider`, `GitHubQuota`); upstream narrowed its exports to two.

The 50th reconcile (2026-10-19, 861 commits) brought three cross-cutting upstream changes. A
comment prune (#19559) touched 3,139 files. Web React tests moved to a real-browser `browser`
project (`*.browser.test.tsx`, no jsdom or react-test-renderer), beside the fork's `dom` project
(invariant 36). Every web file must now compile under the React Compiler (invariant 68). Upstream
also added a workspace write guard, `KnownWorkspaces`, which here also admitted member repositories
until the 61st reconcile (invariant 69), and migrations 063/064 (ids 72/73).

The 47th reconcile (2026-10-12, 319 commits) moved source control into
`packages/source-control-*` (host settings now live under `sourceControlHosts`, edited by
`SourceControlHostSettings`, which carries the fork's `settings:write` gate) and host-process
references into `@t3tools/shared/HostProcess`. Typecheck is `tsc-rs`. Mobile's markdown renderer
is upstream's Enriched now; the fork's Jira links on native mobile markdown went with the old
module (web keeps them). Claude task lists are upstream's per-turn list with the fork's
`blockedBy` grafted on.

The 43rd reconcile (2026-10-02, 55 commits) stopped at `e0db2a5e58`, just before #2829. Upstream's
beta Working shelf (#13926) is taken alongside the fork's Queue: the Queue block renders above it,
and its resting-section rule keeps `sidebarRestingSection` with Working as the inbox's fold.
Upstream's Expo 58 upgrade dropped two native race fixes; see invariant 2.

The 41st (2026-09-25, 57 commits), against `origin/main`. Upstream turned on four
more web lint errors (invariant 59), added migration 054 (applied id 63, invariant 1), and shipped
Claude banked resets on its own config-dir rule (invariant 40). Upstream #13572's "View agents"
button on the live-work banner is not taken: the banner's subagent names already open each
subagent's thread, and the thread details card's Background section lists the rest.

The 40th (2026-09-24, 88 commits): upstream made `shadcn/no-restyle` a lint error, so the fork's
own restyles were migrated (invariant 58), and upstream's review-index fix replaced the fork's
(invariant 57). The 39th (2026-09-22, 87 commits) recorded one decision under invariant 40.

The 38th (2026-09-18, 181 commits) brought effect
rc.112 -> rc.115, Tiptap as the default composer editor, multi-model thread fan-out, provider
thinking traces and storage cleanup; the entries 52-56 below are its decisions.

Earlier: 2026-09-10 (34th reconcile, 17 commits). Concentrated in
`apps/server` and `apps/web`.

**The 34th reconcile was one feature, not seventeen commits.** Upstream's multi-pull-request
link work (#10839 + #10875 + #10870 + #11007 + #11045) touched 172 files in a single commit,
added `projection_thread_pull_requests` (a table), `ThreadPullRequestLink` (a contract), three
new `thread.pull-request-*` events, and derived the legacy `linkedPullRequest` from the new
array. Everything the fork held on a thread shell at the time — `titleRegenerationFailedAt`
(retired in the 59th reconcile for upstream's title regeneration outcome, #31418),
`hasPendingBackgroundTask` — had to be re-grafted onto upstream's rewritten builders in
`ProjectionSnapshotQuery.ts`, because upstream re-indented those blocks and git aligned the
fork's un-indented version against them, cutting each conflict marker off mid-object.

**This reconcile carried two toolchain bumps**, and both are the kind that retire fork work
silently: `effect` beta.103 -> **rc.112** (which renamed `Schema.TaggedErrorClass` to
`Schema.TaggedError` repo-wide) and `@typescript/native-preview` -> **`typescript` 7.0.2**
(which renames the binary from `tsgo` to `tsc` in every package's `typecheck` script and
deletes `scripts/clean-tsgo-backups.mjs`). It also carried ten upstream **knip
export-classification** commits, whose whole purpose is to make exports module-private -
see invariant 38.

## Invariants a merge must not break

### 1. Migration filename number ≠ applied id

`apps/server/src/persistence/Migrations.ts` maps each migration file to an **explicit applied
id**, and the two deliberately diverge. Several filename numbers appear twice (`033`, `037`,
`038`, `039`) because upstream and the fork both claimed them; the applied ids stay unique because
the manifest assigns upstream's migration the next free id rather than its filename number.

Current: 190 entries, ids 1-190, unique and monotonic. Upstream's v2 schema
`055_OrchestrationV2` is applied id **64**, `056_RemoveRedundantProjectionIndexes` is **65**,
`057_ScheduledTaskWebhooks` is **66**, `058_WebhookRelayDeliveries` is **67**,
`059_McpAppModelContext` is **68**, `060_ThreadSnapshotWindowIndexes` is **69**,
`061_PullRequestReviewGuides` is **70**, `062_ThreadFailureLookupIndex` is **71**,
`063_DropUnusedV1Projections` is **72**, `064_CanonicalizeThreadPullRequestLinks` is **73**,
`065_CodexUsageNativeTurnIndex` is **74**, `066_RepairClientSettlementTimestamps` is **75** and
`067_WebhookDedupe` is **76**, `068_ShellStopRequestIndex` is **77**,
`069_ThreadMessageSearch` is **78**, `070_PeerLinks` is **79**, `071_PeerLinkFence` is **80**,
`072_WaitingLinkRequestIndex` is **81**, and upstream's `073`-`080` are **82**-**89** (a flat +9;
`076_ProjectionProjectsPinArchive` is **85**). Id **90** is the fork's own `PushSubscriptions`
repair, so upstream's `081`-`089` are **91**-**99** (a flat +10; `081_ProjectionMessageSearchText`
is **91**, `089_ShellThreadReadIndexes` is **99**), and since the 60th reconcile its `090`-`098` are
**100**-**108** (the same +10; `098_ActiveShellIndexIndexes` is **108**), since the 61st its `099`-`110` are **109**-**120** (`110_Workflows` is **120**), and since the 62nd its `111`-`119` are **121**-**129** (`119_WorkflowRunSubject` is **129**), since the 63rd its `120`-`121` are **130**-**131** (`121_AgentFeedbackErrorCode` is **131**), since the 64th its `122`-`127` are **132**-**137** (`127_ScheduledRunPromptIndex` is **137**), since the 65th its `128`-`133` are **138**-**143** (`133_StripStoredToolOutputImageBytes` is **143**), and since the 66th its `134`-`149` are **144**-**159** (`149_HomeWidgetInlineWorkOutput` is **159**), and since the 67th its `150`-`180` are **160**-**190** (`180_ScopedMessageSearchThreadTriggers` is **190**), so its next (`181`) takes **191**. Upstream's startup check (`checkMigrations` / `checkMigrationHistory`, which `cloud/servicePreflight.ts`,
`DatabaseMaintenance.ts` and `Sqlite.ts` also call) is adopted with `FIRST_V2_MIGRATION_ID = 64`, its
`LONG_MIGRATION_IDS` and `LATEST_DEADLINE_BREAKING_MIGRATION_ID` re-keyed to fork ids by migration file
(+10 for `081` and later, so upstream's deadline id 139 is 149 here), and `Migrations.test.ts` retargeted to
fork ids. Upstream's `reconcileV2PreviewMigration` stays out (its module and test are deleted here, and
`checkMigrationHistory` returns `preview: false`): the preview ids 53/54 it moves are spent here.
Filename numbers double up on `033`, `037`, `038`, `039`, `041`, `042`, `051` and `052`. Id `34` is
`PushSubscriptions`, the fork's first Web Push migration: real databases record it, so the manifest
registers it with the same idempotent body as id `37`. Leaving it unregistered makes the v2 runner
report the database's history as divergent. Id `90` registers it a third time, for databases
whose history an upstream build started (it recorded upstream's names at 33-37, so the fork's two
were skipped and the table never existed). Upstream's "registers every migration file" test
(`Migrations.test.ts`) therefore compares distinct names here, not entries.
Upstream's `scripts/build-npm-launcher.ts` reads the head migration from file names (81, not 91);
the fork does not publish the npm launcher, so it is left alone.

The manifest is a list of **positional tuples** with a lazy import
(`[1, "OrchestrationEvents", () => import("./Migrations/001_OrchestrationEvents.ts")]`), and the
formatter spreads the long ones over several lines, so the probe joins the lines first. A probe that
reads one line at a time misses those entries.

```sh
F=apps/server/src/persistence/Migrations.ts
tr -d '\n' < $F \
  | grep -oE '\[ *[0-9]+, *"[A-Za-z0-9]+", *\(\) => *import\("\./Migrations/[^"]+"' \
  | sed -E 's/^\[ *([0-9]+),.*/\1/' \
  | awk 'NR>1 && $1<=p {bad=1} {p=$1} END {print NR, p, bad ? "NOT-MONOTONIC" : "ok"}'
grep -cE '^\s*\[(34|90), "PushSubscriptions", \(\) => import\("\./Migrations/037_' $F
```

Expect `190 190 ok` and `2`.

A migration's **test** carries this too. Upstream's migration tests run `toMigrationInclusive:` at
their **filename** numbers (`49` then `50`), which on this fork are unrelated migrations, so the
test finds nothing or the wrong table. Retarget it to the applied ids rather than deleting it, and
give it a control asserting the column or table is ABSENT at the previous id; without that control
it passes whether or not the renumbering is right. The tell: an arriving migration whose test names
an id below the fork's current maximum. Migration tests use
`NodeSqliteClient.layer({ filename: ":memory:" })`; effect removed `layerMemory()`.

**The rule: never renumber an applied id — it has already run on live databases. Give the
arriving migration the next free id and leave its filename alone.** Each divergence is explained
in a comment above its entry in `Migrations.ts`; keep that up when adding one.

A merge that "tidies" these into filename order will re-run or skip migrations on a live DB.

### 2. Two patches in `patches/` are fork-owned, for Expo 58 native races

Upstream's Expo 58 upgrade (#12045) deleted its own `expo-modules-core@57.0.14` and
`expo-notifications@57.0.15` patches (#12482, #12483) but kept their macOS-only regression tests,
`apps/mobile/scripts/permissions-service.test.ts` and `notification-center-manager.test.ts`. Upstream
CI does not run them on macOS, so they went red only here. Measured at the 43rd reconcile:

The entries are keyed `expo-modules-core@58.1.0` and `expo-notifications@58.1.9`. Since the 51st
reconcile upstream patches `expo-modules-core` itself (Android `ExpoView.kt` and `AppContextActivityResultRegistry.kt` fixes),
and pnpm takes one patch per version, so the fork's iOS hunk is the second half of
`patches/expo-modules-core@58.1.0.patch` (the 62nd reconcile followed upstream's rename from
58.0.30; the 58.1.9 iOS sources of expo-notifications are byte-identical to 58.1.8, and
`EXPermissionsService.m` is unchanged in 58.1.0). A bump that replaces that file with upstream's drops the
fork half with nothing failing except `permissions-service.test.ts`. The notifications entry still
points at `patches/expo-notifications@58.0.11.patch`.

- `expo-modules-core@58.1.0` still has the unsynchronized permissions registry (ThreadSanitizer
  race) in `EXPermissionsService.m`.
- `expo-notifications@58.0.11` added its own `Mutex` registry but still clears every pending
  response after a replay and records a response as pending only after no delegate handled it.
  Two of the four regression scenarios (`handoff`, `pending`) fail on it.
  `patches/expo-notifications@58.0.11.patch` restores both. The test's fixture now stubs the
  delegate's optional `@objc` methods, and the harness imports `Synchronization` for the `Mutex`.

Both `patchedDependencies` entries carry a `FORK-ONLY` comment. Filenames are version-pinned, so an
Expo bump rewrites that block and can drop an entry with nothing failing except these two tests.
When upstream ships its own fix, delete the patch. Re-run both tests on the new version first.

The effect `socket.on("error")` patch this entry used to describe was retired at the 32nd
reconcile. Its guard is `pnpm run check:deps` (`scripts/check-dependency-invariants.ts`). It is not
part of `pnpm verify`, so run it by hand on any effect bump.

### 3. RETIRED: the sidebar default flip

Upstream deleted `LegacySidebar.tsx`. `Sidebar.tsx` is the only sidebar file, and a stored
`legacySidebarEnabled` now lands on upstream's boring sidebar (`useSettings.ts`).

### 4. Deliberate deletions

The fork removes upstream lines on purpose (e.g. the offline-outbox send-gate). A later merge
that "restores" them looks clean and reverts the fix. After any reconcile, sweep the merged
files for fork-deleted lines that came back.

The sweep is mechanical — for every file both sides touched, the set of lines present at the
merge-base and absent in `personal` must stay absent in the merge result:

```sh
MB=$(git merge-base personal origin/main)
comm -23 <(git show "$MB:$f" | sort -u) <(git show "personal:$f" | sort -u) \
  | comm -12 - <(sort -u "$f")
```

This is what caught the ClaudeAdapter steering test below, which the conflict presented as an
ordinary upstream addition.

The fork's largest deletion: upstream's
`ContextWindowMeter.tsx` and its `ContextWindowMeter.test.tsx` are gone. The fork's composer
Vitals gauge that replaced them was itself removed on 2026-11-23 in favour of upstream's usage
surfaces (thread details usage, Limits); do not restore either. Upstream deleted both meter files itself at the 57th reconcile, so the modify/delete below no longer arises; see invariant 10. They come back only if upstream _modifies_ one of them: git then raises a
modify/delete conflict, and the resolution is a delete.

Two more in-file deletions, each with a comment where the code used to sit, both re-presented as
ordinary upstream additions by the 17th reconcile:

- **RETIRED with orchestrator v2:** the fork's `MessagesTimeline.tsx` deletion of upstream's
  in-row work-entry expansion. Upstream's v2 row expands in place into `V2ItemInspector`, which
  already shows what the fork's detail dialog did (question answers, command and exit code, the
  file with an "Open diff" to the turn diff), so the expansion is upstream's again. See
  invariant 41.

- `ComposerPendingUserInputPanel.tsx` drops upstream's `Collapsible` wrapper (fork commit
  `a02c9e405`) for a bounded, kept-mounted options list that survives a collapse with its scroll
  position and keeps `aria-controls` resolvable. Upstream keeps restyling its own version, so this
  file conflicts on every reconcile that touches it; the resolution is the fork's — **but re-graft
  genuine fixes**: the 28th reconcile's conflict here was upstream's `optionLabel` → `optionValue`
  migration, half of which had already merged outside the markers. Taking the fork's side untouched
  would have left the file half-migrated. Probe:
  `grep -cE '<Collapsible|ui/collapsible' apps/web/src/components/chat/ComposerPendingUserInputPanel.tsx`
  is `0` (upstream's copy gives 4).

- **RETIRED with orchestrator v2:** the Codex feedback bubbles. Upstream's v2 `ChatView` renders
  `/feedback` and its reply as anchored timeline messages again (`codexFeedbackMessage` in
  `client-runtime/state/threadFeedback.ts`), so that is upstream's code, not a resurrection.
  `timelineLocalMessages` beside it is the fork's offline outbox (invariant 4b) and stays.

- **RETIRED with orchestrator v2:** the `showSendWhileRunning` rejection. v2 has no such prop on
  either side; upstream's Stop-or-send model (queue or steer, invariant 5) is adopted.

- Lineage's fixed six rows and its own scroll box are removed: tasks and background work live in the thread
  details card, paged by the rows-per-section setting, and the card scrolls as one. (Upstream's composer task
  drawer, `ComposerTasksBadge.tsx`, was removed here too; upstream deleted it itself in #25401, so its probes
  are retired.) After a reconcile these probes must print 0:
  `git grep -n 'THREAD_LINEAGE_INITIAL_COUNT' -- apps/web/src | wc -l` (upstream's tree gives 2),
  `git grep -nE 'overflow-y-auto|max-h-|ScrollArea' -- apps/web/src/components/chat/ThreadRelationshipsControl.tsx apps/web/src/components/BackgroundTasksPanel.tsx apps/web/src/components/chat/ThreadDetailsRowGroup.tsx | wc -l`.
  These must print 1 or more:
  `git grep -n threadDetailsSectionRowLimit -- apps/web/src/components/chat/ThreadRelationshipsControl.tsx | wc -l`,
  `git grep -n -E '^[[:space:]]*\{threadPanelSummary\}$' -- apps/web/src/components/chat/PanelLayoutControls.tsx | wc -l`;
  and this must print 1 (upstream rewrites the panel block around the mount, so taking its side can drop the
  section with a green build):
  `git grep -n -E '<BackgroundTasksPanel( |$)' -- apps/web/src/components/chat/ThreadDetailsPanel.tsx | wc -l`.
  The task list itself is upstream's `ThreadDetailsTasks` since the 62nd reconcile.
  The fraction probe is the task fraction on the thread details toggle. Upstream deleted the toggle's attention dot in the
  same hunk, so a resolver can drop the fraction's span with a green build; the aria-label still names
  `threadPanelSummary`, which is why the probe matches the span's child line and not the bare name.

### 4b. Send-blocked and environment-unavailable are different states

`ComposerPrimaryActions` takes both `isEnvironmentUnavailable` and `isSendBlocked`. Upstream has
only the first and folds the second into it. They are not the same: unavailable means the send is
**queued** by the web offline outbox (`rpc/commandOutbox.ts`, replayed by
`OutboxFlushCoordinator`) and Send stays live ("Queue message to send on reconnect"), while
blocked (no provider, no project) is a hard stop. Both `ComposerPrimaryActions` sites in
`ChatComposer.tsx`, and the footer wrapper upstream moved to `ComposerFooterControls.tsx` at the
51st reconcile, pass `isEnvironmentUnavailable={environmentUnavailable !== null}` plus
`isSendBlocked`, and the collapsed phone button (`collapsedComposerPrimaryActionDisabled`) leaves
the disconnect out too: on a phone it is the only submit path. In the composer send
(`chat/useComposerSend.ts`) the early guard is `shouldAbortSendBeforeOfflineQueue` (defined in
`ChatView.logic.ts`), which must never abort on a disconnect alone; the
queue branch sits below it. A merge that takes upstream's combined prop, or re-adds
`activeEnvironmentUnavailable` to that guard, makes the outbox unreachable while its own tests
stay green. Mobile has upstream's own outbox (`apps/mobile/src/state/thread-outbox*`).
There is no one-message-per-thread limit on v2: replays dispatch with `queue`
(`queue_after_active`), so each becomes its own run, in order. Storage version 2 migrates v1
entries (same shape) by adding `dispatchMode: "queue"`; any other version is dropped.

Upstream's permission gating (#9786) also disables Send and returns early from `onSend` when the
environment session lacks `orchestration:operate`, and that session is an HTTP fetch revalidated
every 30 s. A refresh that fails offline would read as "no permission" and make the outbox
unreachable. `sessionResultGrantsScope` (`packages/client-runtime/src/state/sessionScope.ts`, its own module
because tests mock `state/session` whole), used by
both web and mobile `sessionHasScope`, keeps the cached scopes only for a refresh that never reached
the server (a timeout, a fetch error with no response, or a relay token renewal that could not
reach the relay); any answer revokes them.

### 5. RETIRED with orchestrator v2: a mid-turn send queues by default, upstream's way

The fork's FIFO queue replaced upstream's steer-on-send. v2 queues server-side itself
(`dispatchMode` `queue_after_active`, held/edit/cancel/reorder) and adds steer as an explicit
choice; its client setting `followUpBehavior` defaults to `"queue"`. Upstream's model is adopted
whole, including that setting and its keybindings (invariants 50 and 52 are retired with this).

**Except the default (53rd reconcile).** Upstream #24718 flipped `followUpBehavior`'s default to
`"steer"`. The fork keeps `"queue"` in `packages/contracts/src/settings.ts` and
`apps/mobile/src/lib/followUpBehavior.ts` (both carry a `FORK-ONLY` comment): a mid-turn send has
queued here since before v2, and a reconcile that takes upstream's one-line change silently makes
every unset install steer instead. Steer stays one setting away. Upstream's future client,
`apps/mobile-nitro`, is not covered: `state/preferences.logic.ts` there defaults to `"steer"`.

### 5b. The fork's footer panels live inside upstream's `SidebarUtilityMenu`

Upstream `#7153` extracted the sidebar footer into `SidebarUtilityMenu` and reused it from
`SettingsSidebarNav`. The fork panel (`SidebarResourceQueue`) lives **inside that component**,
along with its open state and the `relative` row wrapper it anchors to. `SidebarChromeFooter`
keeps only `SidebarProviderUpdatePill`, `SidebarUpdateArchitectureWarning` and upstream's
`SidebarHostPressureWarning`. Keeping the panel
out of the menu would have hidden it on the settings page, which is the one surface upstream
added. (A second panel, Local models, was removed with the local LLM feature.)

Since the 53rd reconcile settings is a modal over the thread (upstream #24847), so the settings nav
no longer renders the utility menu and the panel shows only in the thread sidebar's footer. The
old `items-end` row in `SettingsSidebarNav.tsx` went with it.

`sidebarChromeFooter.dom.test.tsx` covers this, and it mocks `@tanstack/react-router` — so a new
router hook in the utility menu breaks it with "No X export is defined on the mock" rather than
with anything about panels. Add the export; the test's subject still applies.

Probe: `grep -cE '<SidebarResourceQueue\b' apps/web/src/components/sidebar/SidebarChrome.tsx`
is `1`.

### 5c. RETIRED with orchestrator v2: boot reconciliation

`BootTurnReconciler` and `reconcileProviderSessions` are gone. v2's
`ProviderRuntimeRecoveryService` settles restart-orphaned work, and `RestartContinuation` /
`RestartBackgroundNote` resume a continuation-marked thread or tell its next turn.

### 5d. The resource queue panel covers every enabled environment

`SidebarResourceQueue` lists every enabled environment from the catalog (`useResourceQueues`),
not only the primary one. Upstream servers lack the fork's `resourceQueue.get` RPC, so they
answer with an `Unknown request tag: <tag>` Die.
`classifyQueryFailure` (`sidebarResourceQueue.logic.ts`) treats that exact string as
"unsupported" and shows it quietly. Anything else is a real failure and is shown as one. Do not
loosen the match to a prefix or a substring.

`ResourceQueue.ts` sends clients a short `unavailableReason` only; resctl's stderr and the
command path go to the server log, never to a client.

The panel shows reservations only. Machine usage (CPU, GPU, memory, disk) lives in upstream's
thread details "Machine load", fed by upstream's `HostResources` snapshot; the fork adds a GPU
row and its fullness colours there. The panel's own usage part, and the fork's
`subscribeHostMetrics` stream behind it, were removed on 2026-12-09; do not restore them. The GPU
readers they used live on in `apps/server/src/diagnostics/HostGpu.ts`, read by `HostResources`.
Stored folds may still hold `"usage"` keys; nothing reads them.

The panel reads each environment's connection state through `useEnvironmentConnectionSummaries`
(`apps/web/src/state/environments.ts`). Upstream deleted that hook with its Working-shelf revert
(56th reconcile), and the merge took the deletion cleanly; only the web typecheck named it. The hook
is a fork export now.

Probe: `grep -c "useResourceQueues" apps/web/src/components/sidebar/SidebarResourceQueue.tsx`
is `1` or more, `grep -c "export function useEnvironmentConnectionSummaries" apps/web/src/state/environments.ts`
is `1`.

### 6. RETIRED at the 61st reconcile: the workspace-repositories editor

The fork's **workspace members** (extra repositories attached to a project, each on its own
integration branch) are gone, and with them the **Workspace repositories** section of
`ProjectSettingsPanel.tsx`, `WorkspaceMembersControl`, `WorkspaceMemberEditor`, the file panel's
repository bar and the composer's member guard banner. Upstream's multi-repository projects (#35925)
replace them: `trackedFolders` on the project, edited in upstream's `ProjectRepositoriesSettings`,
with task folders and per-repository checkpoints, diffs and git actions. `ProjectSettingsPanel.tsx`
is byte-identical to upstream again.

### 7. Stop is two rungs: `run.interrupt` `mode: "cooperative"`, then `"hard"`

Upstream v2 makes every user Stop a hard runtime restart (`requestRuntimeRestart: true` in every
adapter). The fork keeps the cheap "stop to redirect": the client ladder
(`packages/client-runtime/src/state/stopLadder.ts`, `nextStopAction`) sends `run.interrupt` with
`mode: "cooperative"` on the first press and `mode: "hard"` on a deliberate second press inside
the 500 ms - 10 s band. Absent `mode` is upstream's hard Stop, so the MCP and other callers are
unchanged.

- `Orchestrator.dispatchRunInterrupt` passes `cooperative: true` on the `provider-turn.interrupt`
  effect only while the provider turn is `running`; a Stop on a settled turn's background work
  is always hard.
- `ProviderTurnControlService.interrupt` runs the cooperative rung as `interruptTurn({
  cooperative: true })` and then waits for the projected turn to leave `running`, both bounded by
  `COOPERATIVE_INTERRUPT_GRACE` (8 s, measured: 491 of 572 Claude cooperative interrupts on the
  fork's V1 log settled within 5 s, 493 within 8 s, 4 more by 15 s). A rejected or late rung
  falls through to the hard call itself, so a provider that cannot cooperate is handled
  explicitly. A turn that ended on its own first (the projection no longer shows it running, or
  the adapter says "is not active") is a finished Stop and never escalates. It returns which
  rung ended the stop. The wait is the fork's bounded `awaitProviderTurnSettled`; upstream's
  Quiescence-based `awaitSettled` sits beside it and the two are not merged.
- Effects run one at a time per thread, so a hard `run.interrupt` cancels any cooperative
  interrupt effect still waiting out its grace (`supersedeCooperativeInterrupts`, filtered to
  `cooperative: true` so an earlier hard stop mid-teardown is left alone). The cancelled fiber is
  interrupted before it can escalate: exactly one hard stop runs, at once.
- `EffectWorker` dispatches `thread.background-work.settle` only after the hard rung. The
  cooperative rung keeps the process, which still reports on its background work. A subagent
  Stop settles only when the provider confirmed an outcome (upstream #18778); the fork's
  `ProviderTurnInterruptOutcome` carries it as `{ subagent }` beside `"cooperative"` / `"hard"`.
- Adapters: an interrupt without `requestRuntimeRestart` was already soft in Codex, Cursor,
  OpenCode, OpenCode2, Pi and ACP (Grok, Antigravity), so they ignore the flag. Claude's
  restart-steer interrupt closes its query, so `ClaudeAdapter.interruptTurn` reads
  `cooperative` and only sends `query.interrupt`. A turn ended that way keeps the thread's
  background roster and wake state (the CLI still runs those tasks); only a closed process
  drops them. The hard rung skips a second interrupt request when the cooperative one already
  asked, and goes straight to the close. The fork's V1 `stopTask` sweep is not ported:
  background tasks surviving the first rung is the point, and the hard rung ends them.
- Clients: after the hard press the Stop button shows "force-stopping" until the turn settles,
  and presses in the next 10 s are no-ops (later ones re-send hard, never cooperative). The
  armed look comes from `stopRungAt`, the same clock as `nextStopAction`, so it appears at
  500 ms, not 0. Mobile shows the same rungs with an octagon icon.
- The collapsed phone composer keeps the fork's Stop beside Send, because
  it runs the ladder. Upstream's `CollapsedComposerStopAction` (#29959, 59th reconcile) has no
  rungs, so it is left unmounted (only its own browser test renders it); do not mount it. The
  61st reconcile's resolver mounted it anyway (taking upstream's held-send change around it), with
  a green build. Probe: `grep -c '<CollapsedComposerStopAction' apps/web/src/components/chat/ChatComposer.tsx`
  is `0` and `grep -c 'Stop generation' ...ChatComposer.tsx` is `1` or more.

### 8. RETIRED with V1: the interrupt reactor's live-session gate

V1's `processTurnInterruptRequested` is gone. Upstream v2 already treats an interrupt with no
live session as done (`ProviderTurnControlService` load, "treating as already stopped"), and
`dispatchRunInterrupt` settles projected background work itself when no process is left.

### 9. `entrypoint.test.ts` realpaths its temp dir (macOS)

Upstream's `matches through a symlinked entrypoint` fixture builds its paths under
`os.tmpdir()`, which on macOS is `/var/folders/...` — itself a symlink to `/private/var/...`.
`realpathSync` resolves that prefix as well as the fixture's own link, so the assertion can never
hold. It passes on upstream's Linux CI and fails on every macOS run. `makeTempDir` realpaths the
temp root here; `isEntrypoint` itself is untouched, and production is unaffected (an
npm-installed CLI symlink carries no such prefix indirection). Worth sending upstream.

Upstream's `AntigravityInstallation.test.ts`
now realpaths its own root, so the fork's copy of that fix is gone. Probe:
`grep -c 'realpathSync(NodeFS.mkdtempSync' apps/server/src/entrypoint.test.ts` is `1` (upstream's
copy gives 0).

Same prefix, second victim: Antigravity's client-file resolution realpathed the session roots but
fell back to the **unresolved** parent when a write targeted a directory that did not exist yet, so
under `/var/folders` every new nested file read as outside the workspace. Upstream's
`resolveClientFilePath` (`provider/acp/AntigravityClientFiles.ts`) now walks up to the nearest
existing ancestor itself, so the fork's `realPathNearestAncestor` is gone.

**Recurred at the 47th reconcile** in upstream's `storageCleanup.test.ts`: the sweep refuses a
root whose realpath differs, so on macOS it removed nothing. Upstream's own fixture realpaths the
base dir since the 52nd reconcile, so that line is upstream's again.

**Recurred at the 36th reconcile**, in a file byte-identical to upstream:
`apps/server/src/usage/UsageService.test.ts` makes its home with `mkdtemp` and asserts against
`source.fingerprint.resolvedHomePath`, which the service resolves. On macOS the fixture path is
`/var/...` and the reported one `/private/var/...`, so the include fails — and the NEXT test in the
file then hangs to its 120 s timeout waiting on a scan that never matches, which reads like a
second, unrelated defect. Upstream's CI is Linux, so this lands green there and red here. Fix it at
the source: `NodeFSP.realpath(await NodeFSP.mkdtemp(...))`.

**Recurred at the 54th reconcile** in upstream's new `packages/provider-fx` `skills.test.ts`: its
tests make `home` with `makeTempDirectoryScoped` while discovery returns real paths. The
fork wraps each in `fileSystem.realPath`. Upstream's test prune (c4c0b716c2, 65th reconcile) cut
the file to one test. Probe: `grep -c 'fileSystem.realPath(' packages/provider-fx/src/server/skills.test.ts` is `1`.

### 10. RETIRED at the 57th reconcile: `ContextWindowMeter.logic.ts`

Upstream deleted its meter and the `.logic.ts` sibling (#33131) and moved the compaction helpers to
`apps/web/src/components/chat/compaction.logic.ts`, which is byte-identical to upstream here.
`ChatView` imports `hasAvailableCompactionProvider` from it; `formatContextWindowCompactionMessage`
is upstream's one-argument version, used by `ThreadDetailsUsage.tsx`. The fork's carried
compaction facts (invariant 12) live in `packages/client-runtime/src/state/contextWindow.ts`.
`apps/web/src/lib/contextWindow.ts` is byte-identical to upstream again since the Vitals gauge was
removed (2026-11-23).
Probe: `git ls-files apps/web/src/components/chat/ContextWindowMeter.tsx apps/web/src/components/chat/ContextWindowMeter.logic.ts | wc -l` is `0`.

`reportsContextWindow` (upstream, a layout hint) and the fork's `reportsContextUsage` (a capability
answer, absent means yes) are still different fields. No client reads `reportsContextUsage` since
the gauge was removed; the servers still publish it.

### 12. The Claude adapter still calls `getContextUsage`; upstream deleted it

On v2 (`orchestration-v2/Adapters/ClaudeAdapter.ts`, helpers in the fork-owned
`ClaudeAdapterV2Fork.ts`) the adapter asks once per turn end, before `finalizeActiveTurn`, behind a
one-second bound, with `detail: "summary"` (answers from the last response, so none of the
token-count API calls upstream #8610 dropped the call over; it took 4-40 ms on CLI 2.1.288). It is
skipped after an interrupted turn, and a slow or failed answer keeps the previous snapshot. The answer lands on the provider
thread's `contextUsage` via `claudeContextUsageSnapshot`. It is the **only** source of
`compactsAutomatically`, `autoCompactThreshold` and `autoCompactSource`, which
`ThreadDetailsUsage.tsx` renders from; deleting it compiles, passes, and blanks that note.

Three traps:

- `autocompactSource` (lower-case `c`) is absent from the SDK's declared type and read off the raw
  object. It, not `isAutoCompactEnabled`, says whether compaction is armed.
- The snapshot's `maxTokens` is the MODEL's window (`claudeModelContextWindow`), never the
  response's own `maxTokens`, which is the compaction budget ("541k / 600k, 90%" on a 1M thread).
- The web prefers the live `providerTurn.tokenUsage` report, which has no compaction facts.
  `lib/contextWindow.ts` carries them from the provider thread onto a live report only when both
  name the same window: a threshold is an absolute count, so across a model switch it is dropped.

`getContextUsage` is optional on `ClaudeAgentSdkQuerySession`, so replay and test runners need not
answer it; only the live runner does.

`claudeQueryAutoCompactWindow` is the other half: a percentage setting resolves against the
window the CLI really runs at. A blank one hands unarmed models (`auto`: haiku-4-5, opus-4-5)
their own window and every >= 1M window 1M, because the CLI refuses to compact a >= 1M window it
has no default for (opus-4-6 at 1M on 2.1.288; every 1M model on 2.1.247). CLI 2.1.288 arms opus-5,
fable-5, opus-4-8, opus-4-7 and sonnet-5 itself (`model-default`, 967,000), and 1M yields the same
threshold there. Sending nothing for them was tried and reverted: the CLI on the user's PATH has
no minimum version, and an older one would never compact. Upstream's
`Number(autoCompactWindow)` sent `NaN` for a percentage, which the CLI drops silently.
All three helpers take the adapter's live model catalog (upstream reloads the downloaded catalog
each turn, #31717), so a downloaded Context Window default reaches opus-4-6's window; the bundled
catalog is only their default argument. Probe: `grep -c 'input.modelCatalog,' apps/server/src/orchestration-v2/Adapters/ClaudeAdapter.ts`
is `1` or more.

Since the 66th reconcile upstream also reads `autoCompactThreshold` from the same call
(`resolveAutoCompactWindow`, `adoptedCompactions`). The fork's percentage-aware
`claudeAutoCompactThreshold` feeds the snapshot first and upstream's read fires only when no
threshold is present, so a "60%" setting still reaches the fork resolver. The type
(`getContextUsage?` on `ClaudeAgentSdkQuerySession`) now lives in `ClaudeAdapterSupport.ts`.

### 13. The provider-settings re-seed is UPSTREAM's, deliberately

Fork commit `8fe3190f5` fixed a silent data loss in `ProviderInstanceCard` ("applying a
local-LLM preset appeared to do nothing, then undid itself"; that preset has since been removed) with a render-phase `seededRef` +
`environmentKey` value comparison. Upstream fixed the same class too, now as `reconcileRowsDraft`,
which keeps the draft's `lastPublished` value so the card's own round-trip cannot re-seed it.

Upstream's is the superset, so the file uses only upstream's. The fork's half-typed-row guard
survives as `if (published === null) return;` on the publish path.

**Restoring the fork's `seededRef` block is re-adding a second re-seed, not restoring a fix.**

### 14. Upstream keeps reintroducing raw NUL bytes; a guard test catches it

`apps/web/src/components/chat/composerSourceBytes.test.ts` fails if any `.ts`/`.tsx` under
`apps/web/src` contains a raw NUL byte. This is not style: a raw NUL makes the file opaque to
the tools a reconcile is audited with — BSD `sed` aborts mid-file and returns a plausible
truncated answer, `grep` prints `Binary file … matches` and nothing else. Both have already
misled a reconcile on this fork.

The fork converted all six in `ChatComposer.tsx` to `\0` escapes, which produce the identical
string. Upstream's copy used raw bytes until #7855 (2026-09-03) and is NUL-free since, so the
recurring source is gone; until then every reconcile that touched that file brought them back, and
the offending line reads as ordinary spaces in every diff, dump and grep you would use to check.
Only `cat -v` shows it. The guard is the thing that catches it; the 23rd reconcile is where it
first did. It stays: a new upstream file can carry one. Probe on the incoming side:
`git grep -l -a -P '\x00' origin/main -- 'apps/*.ts' 'apps/*.tsx' 'packages/*.ts' 'packages/*.tsx'`
prints nothing (at `5f84efa1ec2`, the last NUL-carrying upstream commit, it names `ChatComposer.tsx`).

**Closed 2026-08-29.** `apps/server/src/sourceBytes.test.ts` is the sibling guard, rooted at
`apps/server/src`. `ActivityPayloadProjection.ts` used two raw NULs the same way — as dedup-key
delimiters — and is now escaped. A repo-wide scan (`perl -ne 'print if /\x00/'` over every
`.ts`/`.tsx` in `apps` and `packages`) returns no offenders, so the two guards cover every source
tree that has ever carried one. The walker is duplicated between them on purpose: it is a dozen
lines, and a package to hold it would be more machinery than the thing it holds.

Both guards were verified by planting a raw NUL and watching them go red before being trusted
green — an absence assertion that has never been seen to fail is not evidence.

### 15. Server-owned settings stay out of client patches

The fork's patch-parity guard in `packages/contracts/src/settings.test.ts` fails when a
`ServerSettings` field has no `ServerSettingsPatch` counterpart (it exists because a field missing
from the mirror silently drops edits; that is how a since-removed fork setting was found). Each
such field must either be mirrored or listed in `deliberatelyUnpatchable`. Today that list is
`disableAuthentication`, `projectSettingsFolded`, `previousWorktreesDirectories`,
`usageModelFilter`, `providerDisplayNamesMigrated` (upstream's one-time marker for the provider
display-name rename; only the server writes it) and `codexMcpToolApprovals` (changed only through the
`rememberCodexMcpToolApproval` / `revokeCodexMcpToolApprovals` patch operations).

The theme keys left the list at the 60th reconcile. Upstream #35247/#36724 made `defaultTheme`,
`defaultThemeSetAt`, `defaultAppearance` and `defaultAppearanceSetAt` patchable server-side, and
`ClientServerSettingsPatch` (`packages/contracts/src/settings.ts`) strips all four, and upstream's
other server-written keys, from client patches. The theme service (`apps/server/src/environmentTheme.ts`) and `t3 theme set`
(`apps/server/src/cli/theme.ts`) validate and write them; clients only read them. One writer, not
two, now enforced by the client schema instead of the list.

The 36th reconcile added `projectSettingsFolded`, the one-time marker for the
legacy per-project settings fold in `apps/server/src/serverSettings.ts`. The server writes it once
and reads it on every load; a client patch would re-run or skip the migration. **The guard is
fork-only — upstream has no patch-parity test — so every `ServerSettings` field upstream adds
without a `ServerSettingsPatch` counterpart arrives as a red test in `packages/contracts`, with
nothing in the conflict markers to warn you.** Decide writer-ownership, then either mirror it or
list it here. The 45th listed upstream's `previousWorktreesDirectories`, which `applyServerSettingsPatch`
maintains when `worktreesDirectory` changes. (The `providers.*` entries this list once carried went
with upstream's legacy providers map at the 46th reconcile.)

### 11. One `environmentId` for markdown rendered without a thread

The fork's `fileEnvironmentId` prop on `ChatMarkdown` and upstream `#7140`'s `environmentId` are
the same concept. Upstream's is the superset and replaced it: besides "Open in new tab" it drives
remote-open resolution, the editor hook, server config and the workspace basename lookup — the
exact narrowness the fork's own comment recorded as a known gap. `TrustedFileView` passes the new
name; the inner `MarkdownFileLink` keeps `fileEnvironmentId` and is fed from it.

The chip itself stays the fork's superset — a `<span>` wrapping the tooltip **and** an in-DOM
`<Menu>`, a visible affordance for actions the native context menu otherwise hides behind a
right-click — with upstream's `hasPrimaryAction` / `useBrowserPrimaryAction` gating, repositioned
native context menu, and no-primary-action `<button>` fallback grafted into the tooltip trigger.
`onOpen` became optional upstream, so the menu's "Open in editor" item now follows it.

**Verified 2026-08-26.** `readLocalApi()` is gated on `typeof window`, not on Electron, and
`contextMenu.show` falls back to `showContextMenuFallback`, a real DOM menu with its own passing
suite — so the native context menu works in any browser, and right-click has always offered these
actions there. The in-DOM menu earns its place on **discoverability** and on touch, not on reach.
`apps/mobile` is a separate React Native app that never renders this component.

(Both this section and a comment in `ChatMarkdown.tsx` previously claimed the native menu was
"Electron-only" and the in-DOM menu "the only options surface reachable on web and mobile". Both
were wrong when written, and the comment is what seeded the doc. If a reconcile restores that
wording from upstream, it is still wrong.)

**Updated 2026-09-02 (27th reconcile).** Upstream #9140 renamed the chip's
`workspaceRelativePath` prop to `panelPath` and widened its meaning: workspace-relative when there
is one, otherwise the absolute host path of a non-media file. That is the fork's own "a report
under `~/reports` opens read-only" behaviour, re-implemented upstream and routed through
`openFileInPanel` rather than the fork's `openTrustedFile` detour, so the fork's two extra
branches in `handleOpenInFilePreview` are gone and `canOpenInPanel` is upstream's. The
`trustedFile` right-panel surface itself STAYS — `ChatView`, `FilePreviewPanel`'s directory
listing and `rightPanelStore.test.ts` still use it. A separate `workspaceRelativePath` prop was
added back beside `panelPath` because the fork's `onReveal` asks the workspace index for a
basename match, which only makes sense for a path inside the workspace.

Upstream's `onOpenMedia` is adopted, and its new "Preview media" item joins `sharedFileMenuItems`
rather than upstream's hand-written native menu — which is the whole point of the shared array.

The native right-click menu shows `sharedFileMenuItems` plus "Open diff" when a turn changed the file;
the in-DOM menu prepends its two web-route items ("View in side panel", "Open in new tab") and then
maps the same array. A chat file link opens upstream's file dialog by default (67th reconcile); "View
in side panel" passes `target: "panel"` to reach the panel. That
sharing is the enforcement: a shared item cannot drift between the two menus, because there is only
ever one of it. The reveal item's `onReveal && revealLabel` condition sits once, inside the array.
The chip lives in `chat/MarkdownFileLink.tsx` since the 51st reconcile; its handlers stay stable
(they take the link as an argument and resolve the host path when called), so a streaming message
does not re-render its chips. Probe:
`grep -c 'sharedFileMenuItems.map' apps/web/src/components/chat/MarkdownFileLink.tsx` is `1` (the
in-DOM menu) and `grep -c ': sharedFileMenuItems;'` on the same file is `1` (the native menu's
`menuItems` is derived from it); a hand-written menu drops one of them to 0.

Do not extract that condition into a shared `boolean` predicate. `ContextMenuItem.label` is a
required `string` on the native side, and the inline truthiness test is what narrows
`revealLabel`; a boolean-returning call is opaque to control-flow analysis and the native mapping
stops compiling. A shared _object_ would narrow correctly, if the condition ever needs reusing.

### 17. The composer branch warning replaced upstream's branch-mismatch banner

Fork commit `cfdf25504` ("warn in the composer before a turn writes to another thread's branch")
removed upstream's `shouldShowBranchMismatchBanner` from `ChatView.logic.ts` and the banner it
drove from `ChatView.tsx`. Upstream still has both and still calls the helper, since the 65th
reconcile from `chat/useThreadLifecycle.tsx`.

That makes it invariant-4 shaped, but with a twist worth its own entry: the deletion is presented
by a merge as an **upstream import addition**. The 24th reconcile's only conflict was upstream
adding two names to the `./ChatView.logic` import list —
`shouldShowBranchMismatchBanner` (a fork deletion) beside `shoulderTabReserve` (genuinely new
and genuinely used at the time; the name has since gone from both sides, 0 hits on
`origin/main` and 0 here, so do not go looking for it). Taking both compiles and passes: the import
resolves to nothing, and nothing renders the banner.

Probe: `git grep -c shouldShowBranchMismatchBanner -- apps/web/src` prints nothing (origin/main has
3 hits: the definition, the import and the call in `useThreadLifecycle.tsx`).

**The mechanical tell:** after resolving, the merged `ChatView.logic.ts` exported the name
**zero** times while the merged `ChatView.tsx` still referenced it once. When a conflict is an
import list, count exports against references rather than reading the marker.

### 19. RETIRED 2026-11-23: `contextWindowMeterEnabled`

The setting only gated the composer Vitals gauge's context ring. The gauge, the setting, its patch
mirror and its Settings → Chat switch are gone, matching upstream (#33131). Old stored values are
ignored on decode.

### 20. Two helpers upstream deleted as unused are still called here

Upstream #9150's dead-code sweep removed `newCommandId` from `apps/web/src/lib/utils.ts` and
`getProviderDisplayName` from `apps/web/src/providerModels.ts`. `newCommandId` is dead upstream and live
here: `chat/useComposerSend.ts` mints a command id for a queued follow-up turn. It carries a `FORK-ONLY`
comment.
`getProviderDisplayName` died here too with the Vitals gauge (2026-11-23) and is gone. The failure mode is
loud (typecheck), which is the good case; the point of the note is that upstream will keep
deleting them.

### 16. The socket TOS guard was load-bearing until Node >= 26.5.1; it is now removable

`apps/server/src/processGuards.ts` makes `net.Socket#setTypeOfService` non-fatal, and `bin.ts`
installs it inside the entrypoint guard so importing `cli` from a test patches nothing.

It is not defensive programming. On macOS a TCP socket whose connection was aborted at the
protocol layer - peer RST, or connect refused - keeps an open fd and still reports `AF_INET` from
`getsockname`, but `setsockopt(IP_TOS)` returns EINVAL. Node's **synchronous**
`setTypeOfService` throws on that; its own **deferred** path in `afterConnect` only _emits_ for
the identical failure. Bundled undici 8.5.0 calls it unconditionally on the first HTTP/1.1 write
to every plain-HTTP socket, from inside the socket's `connect` event - so the throw carries **zero
application frames** and nothing in the Effect error channel can catch it. It killed this server
five times, taking every in-flight turn with it. HTTPS is immune: `TLSWrap` has no such method.

Upstream fixed it: nodejs/undici#5544 -> #5547, undici 8.8.0, first shipped in **Node v26.5.1**.
The removal condition is in the file. Since the 60th reconcile the root `engines.node` pin is
past that threshold (`26.15.1` since the 67th), so **the guard is now removable**; it has not been deleted yet.
(`apps/server/package.json` still declares `^22.16 || ^23.11 || >=24.10`; check that range before
deleting.)

Two things this deliberately is NOT:

- **Not a blanket `uncaughtException` handler.** That was the obvious fix and it is wrong here.
  This server is event-sourced; resuming after an _unknown_ fatal restarts a process whose decider
  or projector may be mid-transition, trading a visible restart for silent state corruption in the
  one system that cannot tolerate it. The guard rethrows anything whose `syscall` is not
  `setTypeOfService`, and a test asserts that.
- **Not silent.** `monitorFatalExceptions` registers `uncaughtExceptionMonitor`, which records the
  fatal and does **not** prevent the exit. Registering `uncaughtException` there instead would
  silently convert this into the crash suppressor above, so the test asserts the event _name_.

Verified by building it and running it, not by reading it: against a server that accepts and then
RSTs sub-millisecond, the unpatched arm crashes with the production stack (exit 1) and the guarded
arm survives 35,615 attempts (exit 0), suppressing 1 real EINVAL while every request still fails
as `ECONNRESET`.

### 21. `/api/assets` splits on which claim resolved the asset

Upstream #8919's `assetFileResponse` was rejected once, in favour of the fork's Range parser
(`assetVideoRangeResponse` + `assetResponseByteCap`), which also serves **audio**, caps the
rangeless video branch at `ASSET_MAX_VIDEO_BYTES`, caps images, and 404s a directory named
`foo.png` before headers are flushed. Upstream #9023 then gave `assetFileResponse` something the
fork's branch structurally cannot do: serve from an **already-open descriptor**, which is how a
`media-file-exact` claim (a host file outside any workspace) is served.

So the route splits on `asset.file`: present means the host-file claim resolved it and upstream's
helper answers; absent means a workspace asset and the fork's branch answers. `assetFileResponse`
and its `assetByteRange` are live again, with upstream's own suite restored in
`http.test.ts`'s "video asset byte ranges". The fork's retargeted edge-case suite above it now
says so.

`FilePreviewPanel` took the same shape: upstream's `WorkspaceVideoPreview` (retry + actions menu)
and `WorkspaceBrowserPreview` (HTML/PDF in place) are adopted, and the fork's component is
narrowed to `WorkspaceAudioPreview` — audio has no upstream branch at all. Upstream's browsable
`FileBreadcrumbs` (#8910) replaced the fork's display-only crumb list. It takes the root label as
`projectName`. Until the 61st reconcile the fork passed the name of the workspace member a file was
opened from; with members retired it passes the project's name, as upstream does.

### 22. Claude adapter tests: real slugs with the bundled catalog where the model IS the subject

The fork's window and auto-compaction rules (`claudeCliContextWindow`,
`CLAUDE_UNARMED_COMPACTION_MODELS`, `claudeQueryAutoCompactWindow` in
`orchestration-v2/Adapters/ClaudeAdapterV2Fork.ts`) are keyed on **real slugs** (`claude-opus-4-8`,
`claude-opus-4-6`, `claude-haiku-4-5`) and resolve through `BUNDLED_CLAUDE_MODEL_CATALOG`, which is
what the v2 adapter uses in production. Their tests in `ClaudeAdapterV2Fork.test.ts` use those
slugs; a made-up model resolves no window and tests nothing. Probe:
`grep -cE '"claude-(opus-4-8|opus-4-6|haiku-4-5)"' apps/server/src/orchestration-v2/Adapters/ClaudeAdapterV2Fork.test.ts`
is non-zero (11 at the 66th reconcile).

The native-1M switch is the CLI's number, not the catalog's: `claude-opus-4-8` has no
`contextWindow` option in the catalog, so upstream's `claudeContextWindow` read it as 200,000 while
the CLI ran it at 1M. **Re-verify the switch on a CLI upgrade**; nothing fails loudly if it moves.

### 23. RETIRED at the 66th reconcile: the slow-by-design RPC leash

Upstream removed the slow-request toast (#55140), and with it the tracked and untracked ack sets.
`apps/web/src/rpc/requestLatencyState.ts` is down to one constant, `SLOW_RPC_ACK_THRESHOLD_MS`, so
`longRunningRpcAckMethods`, `untrackedRpcAckMethods` and the fork's tests for them are gone.

### 24. The strip toggle unmounts the strip; its wrapper stays

Upstream removed the resting composer and its scroll-collapse (#25869). The fork's `ed3b7263e`, an
explicit, persisted footer toggle that hides the thread-context strip, remains. Collapsing it
unmounts the strip (`renderComposerContextStrip` in `ChatView.tsx`), but the wrapper carrying
`COMPOSER_CONTEXT_STRIP_ID` always renders so the toggle's `aria-controls` resolves.

### 25. ACP cancel keeps the fork's generation guard over upstream's dispatch semaphore

In `packages/provider-acp/src/server/AcpSessionRuntime.ts` a prompt waits on
`promptSerializationSemaphore` until the one before it ends. While it waits it has run none of the
body that registers it, so it is not in upstream's `inFlightPromptsRef`, `cancel` cannot see it, and
without the fork's fix (`73ac45066`) it goes to the agent after Stop.

The fork's `promptCancelGenerationRef` closes that. `prompt` reads it before waiting. `cancel` bumps
it first and only then waits for `promptDispatchSemaphore`. Since the 67th reconcile upstream's cancel
always holds that dispatch permit, so one check is enough: inside the permit, before `getStartedState`.
A changed generation means the prompt answers `cancelled` and is never sent. A cancel that runs later
waits for the permit and finds the registered prompt. The older second check after registration and
`cancelHoldsDispatchPermit` are gone. A prompt sent after a Stop that is still waiting is not dropped,
because it reads the new generation. Guard: the parked-prompt case in `AcpJsonRpcConnection.test.ts`,
which goes red when the bump or the check is removed (re-run that mutation after the 67th's rewrite).
Probe: `grep -c 'promptCancelGenerationRef' packages/provider-acp/src/server/AcpSessionRuntime.ts` is
`4` (declaration, read, check, bump).

### 26. `isKnownFilesystemRootPath` is a FORK-ONLY export of `@t3tools/shared/markdownLinks`

Upstream #9250 (`922bd6922`) moved `apps/web`'s path helpers into
`packages/client-runtime/src/markdownLinks.ts` and kept `POSIX_FILE_ROOT_PREFIXES` module-private.
The fork's chat prose linkifier (`chatFilePathLinks.ts`) and the link gate must share one answer to
"is this a filesystem path", so the predicate is exported and re-exported by `apps/web/src/markdown-links.ts`. The 46th
reconcile followed upstream's move of that module to `packages/shared/src/markdownLinks.ts`
(`splitFilePathPosition` and friends now live in `@t3tools/shared/fileLinks`). It tests Windows **drive** paths only — an escaped backslash in
prose is not a UNC path (measured 0 true positives). Three of upstream's new helpers are the fork's
own re-implemented line for line (`fileBasename` = `basenamePathSegment`, `workspaceRelativeFilePath`
= the local `workspaceRelativePath`, `formatFilePathPosition` = `withPosition`), so the fork's copies
are aliases or gone.

### 27. The provider settings form has one dropdown, upstream's

The fork's native `<select>` (`69212ea7e`) was removed on 2026-09-03 after the premise it rested
on was measured false. `selectedOptionValue` is fork-only and feeds upstream's
`ProviderSettingsSelect`; a reconcile that brings back a `field.options !== undefined` branch is
restoring a deleted duplicate. One line of upstream's component is fork-edited: `current` reads
`selectedOptionValue(...)` rather than the raw stored string, so an off-list value shows the first
row (Antigravity's `authMethod` included) instead of a choice the driver will not use; re-picking
that row still writes the omitted key.

### 28. Claude's continuation group is the transcript store

Upstream keys Claude's continuation group on HOME only (`makeClaudeContinuationGroupKey`,
`ClaudeHome.ts`). The fork keys it on `realpath(<configDir>/projects)` instead — the directory
`claude --resume` actually reads `<cwd>/<sessionId>.jsonl` from — normalised through the deepest
existing ancestor so the key does not flip the first time Claude creates `projects`. Two config
dirs whose `projects` resolve to one directory share a key even with different HOME, because HOME
does not locate the transcript once `CLAUDE_CONFIG_DIR` is set.

v2 compares instances by that key (`continuationKey` in
`orchestration-v2/ProviderSessionTransitionPolicy.ts`), so a switch between two instances of one
store keeps the conversation. Probe: `grep -c 'claude:store:' apps/server/src/provider/Drivers/ClaudeHome.ts`
is `1` (upstream's copy gives 0).
Mobile's model picker filters to the thread's continuation group (`filterThreadProviderGroups`,
`apps/mobile/src/lib/modelOptions.ts`), ported from web's existing predicate
(`ChatView.logic.ts`).

A reconcile that restores the upstream HOME-only key, or any key built from the raw config-dir
string instead of the resolved `projects` path, silently re-refuses a switch this fork means to
allow.

### 29. Usage limits come from the Limits tab's store, not a channel of their own

The composer Vitals gauge that read `ServerProvider.usageLimits` was removed on 2026-11-23; upstream's
Limits tab and thread details usage read the same snapshot. The fork's `account.usage.updated` channel and its
OAuth/Codex/Cursor pollers are gone, so there is one normalizer per provider and one poller per
endpoint. Do not restore the fork's direct `GET /api/oauth/usage` poll: Claude's capabilities
probe already reads the claude.ai usage endpoint through the CLI's `get_usage`, and a second
poller doubles the rate-limited calls.

Fork deltas on top of upstream (written for the gauge; still feed the Limits tab):

- `usageCheckedAt` on the Claude capabilities probe. The probe is cached for 5 minutes, so the
  status check that publishes it must stamp the limits with when they were READ, or an
  age label calls cached numbers fresh. `resolveUsageLimitsAfterProbe` then keeps a newer runtime
  update over an older cached read.
- `refreshProviders({ instanceId, fresh: true })` drops the instance's probe caches before
  re-reading it. The gauge's refresh button sent it; without `fresh` a press inside the cache
  window re-serves the last probe.
- `claudeRateLimitEventToUpdate` reads `unifiedWindows`. The CLI's `rate_limit_event` carries the
  5-hour usage only there (852 of 853 real events); the typed top-level `utilization` never
  updated it.
- `ServerProviderUsageLimits.spend` carries Claude's extra usage from `get_usage`'s `spend` block
  (else `extra_usage`), and is carried across runtime updates like `resetCredits`.

Not carried: Codex credits, Cursor on-demand spend and request count.

### 30. A failed hard stop never leaves a dead spinner (upstream's Force stop since the 55th)

FORK `868ed1c02`: a provider that cannot be stopped must not leave a spinner. In v2 the hard
paths of the adapters already end the turn locally when the provider does not answer. The one
gap was Claude: `ClaudeAdapter.interruptTurn` yielded `query.interrupt` before closing, so a
rejected request (dead transport) aborted the stop, and a CLI wedged in a tool never answered
it. That call is now bounded at 8 s and its failure logged, so the close and the 10 s finalize
fallback always run.

**55th reconcile: upstream #27252 replaced the 10 s finalize fallback.** When the close is not
confirmed in 10 s, `interruptTurn` now fails with `ProviderAdapterInterruptTimeoutError`;
`EffectWorker` dispatches `thread.interrupt.unresponsive` instead of settling, and the thread shows
upstream's Force stop banner (`useForceStopThread`), which ends the agent's process scope. The turn
stays open because the CLI may still be working. The fork's goal holds by a visible action rather
than a silent finalize; the fork's 8 s bound on `query.interrupt` stays in front of it.

The V1 exception "unless a compaction was in flight" protected upstream #9293's
`restoreCompaction` session write. v2 has no compaction-owned session state: `/compact` is an
ordinary provider turn (`compactThread` = `startTurn("/compact")`), so a failed stop during it
ends like any other turn. Test: "a hard Stop whose interrupt request fails still ends the
compaction".

### 31. RETIRED with orchestrator v2: the fork's live-subscription pump

Upstream's `LiveStreamBudget` (now `orchestration-v2/LiveStreamBudget.ts`) bounds every WebSocket
reader; invariant 18 holds what must stay true.

### 33. The per-value failure-budget reset must not be a `Stream.tap`

The fork clears the expected-failure budget on every emitted value ("a value proves the
subscription works"). It used to do that with `Stream.tap(() => resetExpectedFailures)` inside
`subscribeDynamicMapped`'s inner stream.

Upstream #10120 added `subscribeDynamicWithSession`, which tags each value with the session that
produced it via a plain `Stream.map` - deliberately, so `switchMap` cannot lose a value the old
session had already buffered when the session changes (its own comment says so). A `Stream.tap`
sitting next to that tag re-introduces exactly the Effect boundary it engineers away: the
buffered value is dropped and the subscription stalls. `client.test.ts`'s "keeps the producer
session on an old value buffered across a session switch" was the only test that caught it, and
upstream's test prune (c4c0b716c2, 65th reconcile) deleted it. Nothing guards this now.

The reset is therefore recorded synchronously (`producedValue`, set in a `Stream.map`) and
flushed inside `catchCause`, where an Effect boundary is free. Anything else added to that inner
pipeline has to be synchronous for the same reason.

### 32. Claude notices: only three subtypes reach the timeline

v2 has no runtime-warning rows, so the per-turn "Runtime warning" spam the fork once removed
cannot recur: unmodelled SDK subtypes are simply ignored. Exactly three subtypes become a
`system_notice` turn item, because each tells the user something they need:

- `model_refusal_fallback` - upstream's own arm.
- `informational` with any level but `info`, so `notice` as well as `warning` - also upstream's arm
  (#21231), minus a passive Stop-hook summary (a `notice` starting `Stop says: ` without
  `prevent_continuation`, #22964). The fork's own `level === "warning"` branch below it is now
  shadowed: upstream's arm returns first.
- `model_refusal_no_fallback` - the fork's, with `api_refusal_explanation` preferred over `content`.

`notification` frames and `info`-level `informational` notes stay out of the timeline. The fork's
toast for `notification` (`apps/web/src/lib/notificationToast.ts`) has no v2 channel yet and is
unmounted. `ClaudeAdapterV2Fork.test.ts` "shows a refusal and a warning note" pins the shape.

### 34. RETIRED with orchestrator v2: ingestion command ids and receipts

v2's `ProviderEventIngestor` writes adapter events straight to the event sink, with no
per-event orchestration command and so no receipt. `singleUseCommandId` is gone with V1.

### 35. The Claude result classifier keeps the fork's rules on upstream's v2 failure path

`ClaudeAdapter.ts`'s `terminalStatusFromResult` delegates to the fork's
`claudeResultTerminalStatus` (`ClaudeAdapterV2Fork.ts`). What it adds over upstream's v2
classifier:

- A result the CLI tags `success` with `is_error: true` is **failed** even with no hint and no
  terminal reason. Upstream read it as completed and dropped the failure it had just built, so the
  user saw a turn that ended with nothing.
- `aborted_*` terminal reasons are an interruption; `CLAUDE_FAILED_TERMINAL_REASONS` (kept in step
  with `terminalResultError`) outrank the `interrupt` / `cancel` substring heuristics, which read
  diagnostics-free `errors[]` only.
- `[ede_diagnostic]` is filtered trimmed, case-insensitively and per LINE of `result`
  (`claudeResultProse`), and a non-string `result` is guarded: it reaches no string API.

The failure MESSAGE order is upstream's v2 one and is adopted, not the fork's v1 order: typed
`errors[]`, then the structured message (529, 429, or `terminal_reason` with the turn's
auth/usage-limit hint), then the hint, then the filtered prose. The fork's v1 rule ("prose before
`terminal_reason` when the CLI wrote any") is retired: on v2 the prose already reaches the user as
the synthetic assistant message, and upstream's replay fixture `claude_result_is_error` pins the
hint winning over it.

### 40. `homePath` and `configDirPath` are two settings here, and a blank one SCRUBS

Upstream's `makeClaudeEnvironment` has one path setting and maps it straight onto
`CLAUDE_CONFIG_DIR`, deliberately leaving `HOME` alone (overriding `HOME` moves the macOS login
keychain and the CLI then reports "Not logged in"). A blank `homePath` returns the base env
untouched, so an **inherited** `CLAUDE_CONFIG_DIR` survives into the spawned CLI.

The fork splits them: `homePath` sets `HOME`, the fork-only `configDirPath` sets
`CLAUDE_CONFIG_DIR`, and a blank `configDirPath` **deletes** any inherited one. The deletion is
the load-bearing part. Continuation and capabilities keys resolve a blank config dir to `""`
(invariant 28), so an instance that inherited someone else's `CLAUDE_CONFIG_DIR` would run against
a different login than its own keys encode - it would resume, and be refused resumption, on the
wrong transcript store. `ClaudeHome.test.ts` pins all three cases, including that `homePath` alone
leaves `CLAUDE_CONFIG_DIR` unset.

Probe: `grep -c 'delete env.CLAUDE_CONFIG_DIR' apps/server/src/provider/Drivers/ClaudeHome.ts` is
`1` (upstream's copy gives 0).

**39th reconcile: upstream #12624 is rejected whole.** It makes `resolveClaudeHomePath` fall back
to an inherited `CLAUDE_CONFIG_DIR`, then `~/.claude`, and threads `processEnv` into both keys.
Upstream's `homePath` IS the config dir; here it is `HOME`, and the fork's key appends `.claude`
itself, so that rewrite (which merged OUTSIDE the markers) turns a blank instance's key into
`~/.claude/.claude`. The bug it fixes (blank and explicit `~/.claude` in different groups) does not
exist here: the key is the realpath of `<configDir>/projects` and an inherited config dir is
scrubbed. `ClaudeHome.ts`, its test and `ClaudeDriver.ts` are the fork's. A future upstream edit to
`resolveClaudeHomePath` needs the same check: same name, different setting.

**41st reconcile: banked resets (#13118) are adopted, on the fork's config dir.** Upstream computes
the login dir as `resolveClaudeHomePath(config, processEnv)` and the account file from it. Here the
dir is `configDirPath` when set, else `<HOME>/.claude` with HOME from `homePath`, and the account
record is `<configDirPath>/.claude.json` or `<HOME>/.claude.json` - where the spawned CLI actually
reads them. `claudeAccountConfigPath` is unused as a result. Upstream's reset tests in
`ProviderInstanceRegistry.test.ts` (formerly `ProviderInstanceRegistryLive.test.ts`) write the login
into `homePath`; their shared `makeClaudeResetRegistry` drives `configDirPath` here. They typecheck either way and only fail at run time, so check arriving tests for this field too.

Since the 60th reconcile `ClaudeAdapter`'s default Claude store (`claudeConfigDirOf`,
`readSubagentTranscriptEffort`, `claudeTranscriptState`) falls back to the instance env's `HOME`
before the host home dir, so a `homePath`-only instance reads `<homePath>/.claude`.

Known gaps, all older than the 67th reconcile; no instance on this machine sets either path today:

- `Drivers/claudeUsage.ts` and `project/AgentSessionScanner.ts` read `homePath` as the config dir and
  never read `configDirPath`, so usage and session import look in the wrong folder. The summary cache
  key in `usage/UsageService.ts` leaves `configDirPath` out too.
- `ClaudeDriver.ts`'s `customHome` ignores `configDirPath` (the adapter's copy checks it), so model
  routes and the auto-mode limit come from the host's `~/.claude/settings.json`.
- `ClaudeAdapter.ts`'s Claude-in-Chrome default reads `<host home>/.claude.json` for a `homePath`
  instance.
- `policy/managedProviders.ts` does not list `configDirPath` among the launch fields an administrator
  owns.

### 36. Web tests run three projects; `--project dom` is fork-only

The web test command is `run.tasks.test.command` in `apps/web/vite.config.ts` since the 67th reconcile
(`apps/web/package.json` has no `test` script):
`vp test run --passWithNoTests --project unit --project dom && vp test run --passWithNoTests --project browser`.
The browser project runs after the other two, never beside them: measured on the 59th reconcile,
browser alone failed 0 of 2 full runs and beside unit + dom failed 2 of 2 (4 tests each, a
different set each time, all timing out at the 15 s budget because the jsdom/happy-dom workers
starve Chromium). Upstream ships
`unit` and `browser` (headless Chromium, `*.browser.test.{ts,tsx}`, since the 50th reconcile);
`unit` excludes both other patterns. The fork's `*.dom.test.tsx` files - real-DOM tests via
`src/testing/renderDom` - are invisible to a merge that takes upstream's command, and they fail
open: `--passWithNoTests` means a run that matches nothing still exits 0. A gate that "passed"
having never executed the dom project has happened twice; the only reliable signal is the **test
count**, not the exit code.
Upstream's `require-disposable-render` lint wants `act` and disposable mounts from
`test/render.tsx`, which only runs in browser mode, so dom tests import `act` from
`src/testing/renderDom` instead (same contract: the act flag is on only while act runs).

The fork also renamed several upstream test files to `.dom.test.tsx` (`ComposerPrimaryActions`,
`sidebarChromeFooter`; `ChatMarkdown`'s went at the 50th reconcile, when upstream moved its tests to
`*.browser.test.tsx` (#20905), and `ProviderStatusBanner`'s with upstream's test prune at the 51st).
Git is rename-blind
mid-merge, so upstream's edits to the old name arrive as a **new file** rather than a conflict.
After a merge, check that no `<name>.test.tsx` sits beside the fork's `<name>.dom.test.tsx`, and
port any tests upstream added to its copy. (`MessagesTimeline` went back to upstream's
`MessagesTimeline.test.tsx` at the v2 port; the fork's `.dom` copy is deleted.)

**A fork-ORIGINAL `.dom.test.tsx` has no upstream ancestor, so nothing carries upstream's mock
updates into it — and the sweeps cannot see the gap.** The 34th reconcile is the worked example.
`git merge` did detect nine of the renames and applied upstream's edits to the renamed copies, so
`ChatMarkdown.dom.test.tsx` (since deleted) learned upstream's new `useServerConfigs` mock automatically. But
`ChatMarkdown.remote.dom.test.tsx` is fork-written, never existed upstream, mocks the same
`../state/entities` module wholesale, and therefore went on returning a module without that export.
Four tests died at render with `No "useServerConfigs" export is defined on the mock`. Nothing in
the sweep output named the file: FORK-LOSS reported only the renamed siblings, because the fork
file lost no line — it needed a line it never had.

After a merge that adds a hook call anywhere in a widely-rendered component, grep the fork's own
`vi.mock("<module>")` factories for the newly-required export, not just the renamed test files.

**Since the 60th reconcile upstream's copy goes through gt-react.** The `dom` project in
`apps/web/vite.config.ts` also loads `./test/i18nSetup.ts` and resolves with conditions
`["browser", "module", "import", "default"]`, because gt-react's default export is its server
build, which ignores the client init. A unit-project test that renders GT components must become a
`*.dom.test.tsx` (`ThreadDetailsPanel.test.tsx` moved this run). The config also defines upstream's
`renders` project (`test/*.renders.tsx`, run only by `scripts/render-metrics.ts`); the `test` task
does not run it.

### 37. `FORCE_KILL_AFTER` on the git spawn is fork-only, and every git timeout depends on it

Since the 59th reconcile upstream (#26601) always passes a fixed 1 s grace and removed the
per-call `forceKillAfterMs`; that is not a superset of the 5 s default, so the fork keeps
`FORCE_KILL_AFTER` with no per-call override (the background status fetch lost its own 1 s
grace with upstream's plumbing).

`apps/server/src/vcs/GitVcsDriverCore.ts` passes `forceKillAfter: FORCE_KILL_AFTER` (5s)
as a spawn option on every git child. Upstream has only the per-call `forceKillAfterMs` (undefined
by default), so its git children get no grace unless a caller asks; a resolution that takes
upstream's `forceKillAfter: input.forceKillAfterMs` drops the fork's default. It is consumed by the Node spawner's release finalizer — SIGTERM, await
exit, SIGKILL after the grace — which runs on _any_ scope close, so the driver's own command
timeouts and any external interruption (the startup auto-pull bound, `serverRuntimeStartup.ts`)
all go through it. Without it the finalizer waits on a git that ignores SIGTERM forever: measured
on an upstream-main tree, a SIGTERM-proof child hung a 2s timeout past **180s**; on the fork the
same case resolves at budget + 5s. Every bound in the driver is therefore `timeout +
FORCE_KILL_AFTER`, and the retry a timeout exists to trigger can only fire because of it. The 5s
is also the accepted `index.lock` residue window (a git that ignores SIGTERM for the whole grace
is SIGKILLed holding the lock; an ordinary git releases it in ~50ms). Pinned by
`GitVcsDriver.test.ts` "a git that ignores SIGTERM is still reaped": a `git` shim on the child's
PATH that traps TERM and loops; the test hangs to its 30s ceiling with the option removed, and
passes at ~5.5s with it. A merge that drops this line reads as a clean upstream sync and
un-bounds every git command in the server.

### 38. Upstream's knip pass un-exports things; three fork-only exports live on

Ten upstream commits in the 32nd reconcile were `refactor(<area>): classify <x> exports` plus
`ci(knip): enforce <area> exports`. Their whole purpose is to narrow the public surface, so each
one is a chance to take away a symbol the fork imports. The failure is loud (typecheck) when the
importer is fork code, which is the good case. Three had to be given their `export` back:

- **`migrationEntries`** (`apps/server/src/persistence/Migrations.ts`) - read by the fork's
  `051_CrewTasks.test.ts`. **This one is the cautionary tale of the reconcile.** The fork's only
  change to that line was the `export` keyword, and it sat _outside every conflict marker_, so
  the merge silently took upstream's module-local version. The **line sweep did not report it**:
  FORK-LOSS for this file came back with two DROPPED lines and nothing else. Only the repo-wide
  typecheck caught it. Treat the sweep as a supplement to `pnpm run check`, never a
  substitute, for anything whose loss is a _visibility_ change rather than a deleted line.
- **`resolveClaudeCatalogContextWindow`** (`apps/server/src/provider/ClaudeModelCatalog.ts`) -
  still defined, still called internally, no longer exported. The fork's `claudeCliContextWindow`
  switch (invariant 22) needs the window **mode** (`"1m"`), and upstream's surviving
  `resolveClaudeCatalogContextWindowTokens` returns a token count, so it is not a substitute.
  Lost its `export` again, outside any marker, at the 46th reconcile; the invariant re-probe caught
  it before typecheck did, and the sweep reported it only as a dropped upstream line.

- **`SettingsSearchTargetProvider`** (`apps/web/src/components/settings/settingsLayout.tsx`) -
  un-exported by upstream #9917 with its only upstream test; the fork's
  `settingsLayout.dom.test.tsx` drives it directly. Restored at the 38th reconcile.
- **`ComposerServerUpdateIcon`** (`apps/web/src/components/chat/ComposerServerUpdateStatus.tsx`) -
  the inverse direction. The **fork** had deleted it as unused; upstream's new
  `useAutoBalanceUpdateBanner` imports it, so the merge arrived with a live caller and the
  deletion had to be undone. Restored verbatim.

Expect more of these. `knip` is wired as a script (`pnpm run knip`) but is **not** in
`pnpm verify`, and its CI job does not run on this fork, so nothing here will flag a fork-only
export as unused - the pressure is entirely one-way.

### 39. Two interrupts, and only one of them arms the Stop ladder

In `ChatView.tsx`, `onInterrupt` is the ladder (the Stop button and `Escape`, which
`chat/useChatEscapeKey.ts` routes through `createChatEscapeHandler` / `nextEscapeAction` in
`ChatView.logic.ts`). Upstream's `thread.stop` keybinding calls
`onInterruptRunningThread`, which sends a plain cooperative interrupt and neither reads nor arms
the ladder, so a shortcut press can never make the next Stop click a force-stop. Upstream's
version of that handler goes through the composer's `requestStop` handle (`ComposerStopHandle`);
the fork bypasses it on purpose, and a comment at the handler says so. Taking upstream's line
there lets the shortcut share the button's pending Stop state but skips the ladder. The background
work strip's Stop (`handleStopBackgroundWork`, in `chat/useThreadLifecycle.tsx`) sends no `mode`, i.e. hard: ending background work
is what it is for. v2 has no Cancel-question button; the pending-question row shows the same
ladder Stop.

### 41. RETIRED: work-entry detail is upstream's in-row inspector again

Until orchestrator v2 the fork opened a work entry's detail in `WorkEntryDetailDialog` and
rejected upstream's in-row expansion. Upstream's v2 timeline expands a row into
`V2ItemInspector`, which covers the dialog's purpose-built views: AskUserQuestion answers
(`QuestionAnswerHistory`), a command and its exit code, and a file change with "Open diff". The
dialog was not restored and upstream's expansion is taken whole. Not covered: a command's
**output**. The server strips it from the wire on purpose (`WireProjection.ts`
`projectTurnItemForWire`), so showing it needs a per-item read, which does not exist yet. The
fork's `×N` repeat count (in the row text and its accessible name) is also lost to users: it
was already gone before this unit, at the v2 merge base (`coalesceRepeatedWorkLogEntries` had
no caller), and U6 did not restore it.

### 42. RETIRED at the 61st reconcile: the fork's required `members` field

Projects no longer carry `members` (contracts, the v2 `ProjectStore`, the project mutation and its
event payload), so upstream's project fixtures merge as they are. Migrations 038/039 (ids 39/40) stay
in the manifest (invariant 1); `projection_projects.members_json` is simply no longer read or
written. Both live databases had no project with members, so nothing was migrated. Stored shells,
`project.meta-updated` events and client caches that still hold `members` decode with the key
dropped (`packages/contracts/src/project.test.ts`, "payloads written while workspace members
existed"). Upstream's `trackedFolders` is the multi-repository field now.

### 43. The fork's revert prompt-restore is RETIRED; upstream's rewind owns it

Upstream's rewind restores the message (text and attachments) to the composer, so the fork's own
restore machinery is gone. Two fork pieces sit on top of it:

- the confirm dialog states how many messages the rewind discards,
  `countRevertDiscardedMessages` (every message of a run with an ordinal above the target turn
  count that is not already `rolled_back`);
- the rewind entry point (`onRevertToTurnCount` in `useTimelineRewind`; upstream deleted the
  rollback-checkpoint one) claims the thread's slot with `claimThreadRewind`, which reads the live
  store. Upstream's guard reads the render's
  `isRevertingCheckpoint`, so a second click that lands before the re-render (a double click, or
  one queued behind the confirm await) would dispatch a second rewind and restore the prompt twice.

### 44. Composer contexts travel as RECORDS, not as prose appended to the prompt

The fork used to append terminal output, review comments, preview annotations and element
contexts into the prompt text (`appendTerminalContextsToPrompt` and friends in
`apps/web/src/lib/threadSend/composeTurnStart.ts`). Upstream #11265/#11442 replaced that with
context **records** carried beside the message (`buildOutgoingMessageContext` /
`buildMessageContext`, rendered as inline references). Upstream's model was adopted; the fork's
prose-append helpers and `elementContexts` are gone from both send paths.

**Both send paths, not one.** The composer path (`chat/useComposerSend.ts`) and the queued path
(`queuedSend.ts` / `executeQueuedSend.ts`) each build their own context, and only the composer one
is reachable from the UI in a normal test. A merge that updates one and not the other loses
contexts on whichever path it missed, silently — nothing typechecks the pairing.

What stayed fork-side: `composeTurnStart` (`lib/threadSend/composeTurnStart.ts`) still owns the
title seed, now derived from the terminal/review/preview labels rather than the appended prose;
it seeds from `assistantCitationsToPlainText(input.trimmedPrompt)`, and the prompt is trimmed
upstream of it as `stripInlineContextReferences(options.prompt).trim()` in `ChatView.logic.ts`.

Legacy prose-appended messages are upgraded on read by upstream's
`packages/shared/src/composerContextLegacy.ts`, which the fork does not touch.

The change reaches the TIMELINE, not just the composer. A legacy `<review_comment>` block now
renders as a reference chip naming the file and range (`contextWindow.test.ts L47 to L58`, a
`lucide-message-circle`), not as a card with the comment body and its diff; a `@terminal-…`
mention is substituted in place, inside the prompt's own paragraph, instead of being appended
after it with a spacing span. This is upstream's intended rendering, not a merge defect. The whole
render path (`apps/web/src/reviewCommentContext.ts`, `lib/composerContextRecords.ts`,
`components/composerContextPresentation.tsx`, `packages/shared/src/composerContextLegacy.ts`) is
byte-identical to upstream; keep it that way. The inline reference helpers live in
`packages/client-runtime` (`composer-editor/inline-context-references`) since the 67th reconcile.
The queue must not send a draft whose pasted keys or pasted content are still being processed:
`ThreadQueueCoordinator.tsx` passes `draftWorkPending` to the picker, which skips the entry without
pausing, and `queuedSend.ts` refuses it if a paste starts after the claim. A new composer command or
a new kind of draft context upstream also has to reach `queuedSend.ts` and the restore in
`executeQueuedSend.ts` (67th reconcile: `/fork` went out as text, and replies and environment links
were dropped). Probe: `grep -c 'draftWorkPending' apps/web/src/lib/threadSend/queuedSend.ts` is `2`.

Two fork DOM test files went with the components upstream deleted:
`ComposerPendingReviewComments.dom.test.tsx` and `ComposerPreviewAnnotationCards.dom.test.tsx`.
They are the fork's own `renderDom` conversions, so they show on the sweep as 113 lines of
FORK-LOSS. That is correct: the components they drove no longer exist.

### 47. Thread notifications: the fork's stack and upstream's both ship

Upstream #11481/#11569/#11570 added its own thread-completion notifications, sounds and unread
badges. The fork already had a notification stack (web push, desktop badge, completion hooks) and
the two are not the same feature: upstream's is in-app and per-thread, the fork's survives a
closed tab and a screen-off phone. **Both were kept**, deliberately, rather than picking a winner.

Consequence for a future merge: an upstream commit that "fixes duplicate notifications" is
reasoning about one stack. Read which one before taking it, and check the fork's settings surface
still exposes both toggles.

### 50. RETIRED with orchestrator v2: upstream's client-side message queue

v2 deleted `queuedMessageStore` itself; mid-turn sends queue server-side on both sides now
(invariant 5).

### 51. The compact sidebar is gone upstream, and the fork's copies of its code went with it

Upstream #11685 reverted its own compact (icon-collapsed) sidebar. The fork had built on it in
`Sidebar.tsx` (a compact draft row, a snoozed-footer portal and its drag overlay, a compact
sorting strategy), `SidebarChrome.tsx`, `SettingsSidebarNav.tsx` and `useSettings.ts`. None of
that is a fork feature; it is removed with upstream's. The fork's Queue drag-out (`fromQueue`,
`leavingSection`, `pushQueue`) went with the sidebar at the 65th reconcile (invariant 64). The
footer panels' `items-end` row went with the settings nav's utility menu (5b), and
`formatRelativeTime`'s `nowMs` parameter is upstream's own now.

### 52. RETIRED with orchestrator v2: upstream's queue-or-steer setting and keybindings

`followUpBehavior` (default `"queue"`), `thread.steerQueuedMessage` and `composer.sendAlternate`
are upstream's v2 model and are adopted (invariant 5).

### 53. RETIRED at the 61st reconcile: member states on the v2 checkpoint

`OrchestrationV2Checkpoint` no longer has `memberStates`, and `WorkspaceMemberHooks` (capture,
post-run branch sweep, the `workspace-members-moved` rollback refusal in `Orchestrator` and
`CheckpointRollbackService`) is deleted along with the member branch service and its three
`workspace.member*` RPCs. Upstream's per-repository checkpoint scopes cover a project's tracked
folders instead. A stored checkpoint that still has `memberStates` decodes with it dropped (same test
as invariant 42).

### 54. A folder opened from chat shows the fork's listing, not upstream's revealed tree

Upstream #10909 answers "a chat link to a folder" by hiding the preview pane and revealing the
folder in the workspace tree (`file.isNotFile`, `previewPath`). The fork's `1d1b15f84` answers the
same failure with a browsable listing in the preview pane (`useDirectoryListingQuery`), which also
works for a host path outside the workspace - upstream's leaves those on a read error. That case
needs `workspaceListingPath` to return an absolute path as given: since #9140 chat chips outside
the project reach this panel absolute, and grafting them under cwd broke it from the reconcile of
2026-09-02 until 2026-10-07 (probe: `directoryListing.logic.test.ts`, "lists an absolute path
where it is"). The 38th
reconcile kept `FilePreviewPanel.tsx` byte-identical to `personal`. The 42nd grafted #12449's
`resolveFilePreviewPath` into it: a link to the workspace root opens the explorer. The rest of #10909
(`projectFilesQueryState.isNotFile`, `FileBrowserPanel` reveal, `rightPanelStore` trailing-slash
trim) merged and is harmless.

### 55. Checkpoint capture is upstream's index reuse plus the fork's size bound and whole-op retry

Upstream's #10792/#12154/#12181/#10944 rewrote `captureCheckpoint` in `vcs/GitVcsDriver.ts`:
copy the real index, `read-tree --reset HEAD`, restore a racy timestamp, fall back on any
assume-unchanged / non-sparse skip-worktree flag, sparse-checkout support, empty-nested-repo
recovery, and fsync'd writes. That is a superset of the fork's own seeding (`resolveGitIndexPath`,
`realIndexHasSkipBits`), which the 38th reconcile removed. Two fork pieces stay on top and must
survive: `enumerateOversizedUntracked` (its `:(exclude,literal)` pathspecs are prepended to every
`stageFiles` call, including the nested-repo retry) and the whole-operation `captureRetryPolicy`
(on `resolveCaptureRepository`, which calls `resolveGitCommonDir`, and around the body). Upstream's per-command transient retry in
`VcsProcess.run` (#11665) is complementary and kept. Upstream's racy stamp now calls the fork's
`copiedIndexStampSeconds`, which keeps its unit test pinned to the production path.

The 60th reconcile added three upstream pieces, and none escapes the fork's bound or retry:
`readHeadMoves` (a reflog read before the retried body; it needs neither, as it fails open to no
moves),
and per-submodule capture through a recursive `captureCheckpoint`, so each submodule gets its own
size bound and retry. The 62nd reconcile took upstream's per-thread capture index
(`vcs/checkpointCaptureIndex.ts`), which replaced untracked-blob reuse; it runs inside the retried
body, and the fork's exclusions are still spread into every `stageFiles` call.

### 56. The fork's arraybuffer WebSocket constructor must accept effect's options argument

`apps/web/src/lib/runtime.ts` and `apps/mobile/src/lib/runtime.ts` replace effect's
`layerWebSocketConstructorGlobal` to force `binaryType = "arraybuffer"` (Blob frames decode
asynchronously and reordered under load). effect rc.115 widened the constructor's second argument from
protocols to `string | string[] | WebSocketClientOptions`; both wrappers now carry effect's own
guard (throw on client options, pass protocols through). A future effect bump that changes the
signature again shows up as a typecheck error in exactly these two files.

Since the 57th reconcile mobile prefers upstream's native iOS socket (`native/nativeWebSocket`,
#32288) and falls back to the fork's arraybuffer constructor when that module resolves to effect's
global one (Android, older dev clients): `layerSocket` in `apps/mobile/src/lib/runtime.ts`.

### 57. Every copied git index is re-stamped below its source, not only the checkpoint one

A copy of `.git/index` is stamped "now", so an entry rewritten in the source index's own second
stops looking racy and a same-size edit reads as unchanged. Capture re-stamps its copy
(`copiedIndexStampSeconds`), and so does the review diff's `prepareReviewIndex` in
`GitVcsDriverCore.ts`. The fork fixed the review copy first (38th reconcile, stamping after git
rewrote it); upstream #12613 shipped its own fix, stamping right after the copy so git sees the
racy entries and smudges them when it rewrites. The 40th reconcile adopted upstream's and its
four-arm test (split index, fractional mtime, real index untouched), which covers the fork's case.
Any new `copyFile` of an index needs the same stamp.

The copies in the tree at the 67th reconcile, all stamped: capture, `prepareCheckpoint` (built ahead of
a capture) and `saveIndex` (its copy becomes the real index again after a rewind) in `GitVcsDriver.ts`,
all through `copiedIndexStampSeconds`; `checkpointCaptureIndex.ts` (same formula inline);
`peer/handoff/HandoffGit.ts` (stamped after its `read-tree`); and in `GitVcsDriverCore.ts` the status
refresh, the worktree refresh, `refreshCheckedOutBranch`, `prepareCommitContext` and `copyIndexFile`
(commit snapshot and review copies). The last two round down without the `- 1` ms, so a source stamped on
an exact second gets an equal stamp, not a lower one; upstream's, unchanged.

Also from the 38th: capture's oversized-untracked scan (invariant 55) runs on the REAL index, so a
corrupt user index fails it. Capture now logs and captures without the bound on a git exit;
restore must keep failing there, since an empty set would let `git clean` delete the large files.
For the same reason a listing too large to size (truncated at 16 MiB) comes back `null`, not
empty: capture adds everything, and restore skips `git clean` entirely with a warning.

### 58. `shadcn/no-restyle` is a lint error here too, so fork UI uses variants

Upstream #13210 turned the rule into an error and deleted its CI-only restyle ceiling. The 40th
reconcile migrated the fork's 40 findings the way upstream migrated its own: a variant or size
(`ghost-destructive`, `font="mono"`, `padding="none"`), spacing moved to a wrapper, or a plain
element where the look belongs to one feature (the sidebar footer controls share
`SIDEBAR_FOOTER_CONTROL_CLASS` in `sidebarFooterBadge.ts`). A new className on a `components/ui`
export now fails `pnpm verify` at `check`, which cancels the test step.

### 59. Web classes come from theme tokens and scales, so fork UI does too

Upstream #13366/#13371/#13397 made `shadcn/no-unknown-classes`, `shadcn/no-raw-colors`,
`shadcn/no-arbitrary-values` and `shadcn/require-static-classes` errors for `apps/web/src`. The 41st
reconcile migrated the fork's 149 findings with upstream's own mapping: `text-[10px]`/`[11px]`/`[12px]`
to `text-3xs`/`2xs`/`xs`, smaller sizes to `text-3xs`, `13px` to `text-sm`, and amber / emerald /
red / blue to `warning` / `success` / `destructive` / `info` (a `dark:` pair collapses to one
`-foreground` token). Layout arbitrary values (`w-[calc(...)]`) stay legal. Class strings in `.ts`
data (`Sidebar.logic.ts`, `vitals.ts`) are not linted, and upstream keeps raw colors there too.

### 60. RETIRED with orchestrator v2: the unaliased V1 thread-list query

`ProjectionSnapshotQuery.ts` is gone.

### 61. The watch re-scan backstop is forked at startup and keeps all three steps

macOS fseventsd drops directory events under load and sets no drop flag, so the settings,
keybindings and theme watchers can miss an edit indefinitely. `watchRescanBackstop.ts` re-checks
each source every 30 s. It is forked in `serverRuntimeStartup.ts` beside the hub gauge, never inside
a layer, for the TestClock reason under invariant 18. A reconcile must keep its three steps wired:
`serverSettings.rescan`, `keybindings.rescan` and `environmentTheme.current`. No test asserts the
wiring: the integration test that checked the startup line went with V1. The formatter keeps the
three steps on one line, so the probe strips whitespace first:
`tr -d '\n ' < apps/server/src/serverRuntimeStartup.ts | grep -oE 'runWatchRescanBackstop\(\[serverSettings\.rescan,keybindings\.rescan,environmentTheme\.current,?\]' | wc -l`
is `1`.

### 63. RETIRED: the subagent dispatch instruction is fixed per conversation

The Cursor subagent backend (the Subagents toggle, its per-thread flag files and the dispatch
instruction in the Claude system prompt) was removed from the fork, so nothing is left to hold.

### 64. RETIRED at the 65th reconcile: the sidebar drop fallback

At the 65th reconcile the user chose to adopt upstream's sidebar wholesale (`Sidebar.tsx`,
`Sidebar.logic.ts`, `Sidebar.drag.ts`, the sidebar row components and the thread action menu are
upstream's), dropping the fork's sidebar custom sections, sidebar Queue block and drag/drop zones,
`planReorderAroundFixedRows` included. Do not re-port them.

### 45. RETIRED with orchestrator v2: the manual-Effect-runner debt ceilings

Upstream deleted its per-file `maxOccurrences` ledger with the V1 tests it listed. The fork's
copy of the block is gone from `vite.config.ts` too (0 `maxOccurrences`). What still applies: `check`
(types and lint) runs before tests in `pnpm verify`, and one error cancels the whole test step, so
run `pnpm run check` right after the last merge edit.

### 46. Run the gate on the PINNED Node (`26.15.1`), not whatever `node` resolves to

Since the 52nd reconcile `engines.node` is upstream's exact version (#23165; `26.15.1` since the 67th
reconcile), which is also what upstream CI installs (`setup-ci-deps` reads `engines.node`); the
fork-only `.nvmrc` follows it and must be bumped by hand with it. Install it with
`fnm install 26.15.1` and put its `bin` first on `PATH` for the gate. A plain `bash -c` shell can
still resolve an older default (measured at the 65th: nvm's `26.13.1`), so the gate shell must put
`26.15.1` first. Every `pnpm` line in a gate
log opens with `[WARN] Unsupported engine` when it is not. That warning is the only tell, and it is
easy to read past. The history below is why the runtime matters.

Measured at the 36th reconcile on Node v26.2.0: `/[\p{L}]$/u.test("\u{10400}")` returns **false**,
while `/\p{L}$/u` on the same string returns true — a V8 regression on a unicode property escape
inside a character class matched against a non-BMP code point at an end anchor. It reds exactly one
test, upstream's `composerContextLegacy.test.ts` "does not replace terminal labels embedded in
𐐀@build:7", in a file byte-identical to `origin/main`. Node 22 and 24 both return true.

A red test in a file with a **zero-line diff against upstream** is the signature: baseline it
against the pinned runtime before believing the merge caused it.

**The floor moved at the 48th reconcile: run the gate on Node >= 24.21.** Upstream CI resolves the
`^24.13.1` range to the newest 24.x, and upstream #19305's `nodeSqliteClient.test.ts` binds a raw
`ArrayBuffer`, which `node:sqlite` stores as a blob on 24.21.0 and as NULL on 24.13.1, 24.16.0 and
26.2.0 (measured with `SELECT length(?)`). The red is the runtime, in a file byte-identical to
upstream.

### 48. RETIRED with orchestrator v2: the `activitiesInOrder` identity memo

The V1 activity list and its `WeakMap` memo are gone. The lesson stays: when a fork-added identity
cache meets an upstream test that mutates one array and re-derives, the red assertion's "received"
value matches an EARLIER state of the fixture. Give each call its own copy; do not weaken the memo.

### 49. The General-panel catalog coverage check reads source, so a child mount looks missing

`settingsSearch.test.ts` asserts every `/settings/general` catalog entry has a mounted anchor by
grepping `SettingsPanels.tsx` for `searchableSetting("<id>")`. Upstream mounts some anchors from a
CHILD component with a computed `SettingsSection id` — `project-defaults` in
`ProjectDefaultsSettings.tsx`, `thread-notifications` in `NotificationSettings.tsx`. Both render in
the General panel and both read as missing.

The check now also scans the sibling components the panel imports, one level deep, and carries a
negative control (`not-a-real-settings-anchor`) so a substring search over several whole files
cannot silently start matching everything.

### 65. Fork WebSocket RPCs get their own handler layer

Upstream #56170 (66th reconcile) split `ws.ts` into extracted per-area layers (config, lifecycle,
auth, orchestration read and dispatch, vcs and workspace, terminal) and one remaining `layerWsRpc`
(module-private, no longer exported), which registers the rest in two disjoint groups by tag prefix
(`SplitWsRpcGroup` / `OtherWsRpcGroup`, `SPLIT_WS_RPC_PREFIXES`) and merges them with
`Context.mergeAll`. The fork omits its own RPCs from the upstream group (`UpstreamServerWsRpcGroup`;
`serverWsRpcs` derives from it) and adds `ForkServerWsRpcGroup.toHandlers(forkHandlers)` as a third
context in that same `Context.mergeAll`. None of the extracted layers holds a fork handler.
Registering ~246 RPCs with one `toLayer` exceeds the checker's instantiation budget (TS2589,
measured at the 47th reconcile); `tsc-rs` splits files across checkers, so the TS2589 is dropped and
only its `any` surfaces, as `TS377030 any in the requirements channel` in whichever file first needs
`Ws.layer` (`cli/app.test.ts`, `theme.test.ts`, `server.ts` - it moves). `--checkers 1` shows the
real error. Runtime is unaffected: `RpcServer` reads each RPC and its middleware from
`ServerWsRpcGroup` and looks the handler up by tag. A new fork RPC goes in both the fork group and
the `omit` list. Probe: `grep -c 'yield\* ForkServerWsRpcGroup.toHandlers' apps/server/src/ws.ts` is `1`.
Upstream's rewritten `ws.test.ts` no longer exercises the fork handlers (`CreditSpendGuard`,
`ThreadQueue`, `ResourceQueue`, `MarkdownHtmlRenderer`, `PushSubscriptionRepository`), so the probe
and the typecheck are the guard.

### 66. Recreating a missing thread worktree never runs `git worktree prune`

`git worktree prune` is repo-global: it drops every registration whose directory is absent right
now (an unmounted volume, a worktree mid-move), and `repair` cannot restore them. The fork
recreates a deleted thread worktree with `createWorktree({ ..., reuseRegisteredPath: true })`,
which takes over that one stale entry. Five calls: three in `workspace/restoreMissingWorktree.ts` (local branch, pushed branch, base ref;
upstream's #24156 moved turn start's recreation there, with a prune, in the 59th reconcile; turn
start and terminals share it) and two in
`CheckpointRollbackService.ts` (single worktree, and upstream's task-folder recreate from the 61st, which
also arrived with a prune). Upstream's #15208 (49th reconcile) added the rollback site with a
prune in front, which merged without a conflict. Probe, expect `0` and `5`:

```sh
git grep -n 'pruneWorktrees' -- apps/server/src/orchestration-v2 apps/server/src/workspace ':!apps/server/src/workspace/TaskFolders.ts' | grep -v -e '\.test\.' -e testkit | wc -l
git grep -n 'reuseRegisteredPath: true' -- apps/server/src/orchestration-v2 apps/server/src/workspace | grep -v '\.test\.' | wc -l
```

The recreation runs inside the turn start's (or rollback's) `withWorkspaceLease` on the same
resolved path, so the lease is re-entrant for the holder while its hold is active
(`workspace/workspaceLease.ts`). Before the 55th reconcile it was a plain semaphore and every
recreation on Linux deadlocked (macOS hid it: `/var` vs `/private/var` made the keys differ; since the
67th reconcile the lease keys are canonical paths).
`workspaceLease.test.ts` pins it. Upstream's test prune (66th reconcile) deleted the tests that
pinned the rollback and turn-start recreate sites ("`reuseRegisteredPath: true`, no prune"), so the
two probes above are the only guard for those sites.

The takeover treats an EMPTY folder as missing too: since upstream #38163 (60th reconcile) a
leftover worktree folder is emptied rather than deleted (Windows cannot delete one in use), and
`git worktree add` itself accepts an empty directory. A non-empty or unreadable folder is still
refused. `GitVcsDriverCore.test.ts` "takes over a stale registration whose folder is left empty".

`GitVcsDriverCore.removeWorktree` still prunes after a remove finds the worktree already gone,
and upstream's `workspace/TaskFolders.ts` prunes twice on task-folder REMOVAL (a checkout whose
folder is gone, and cleanup after a failed create); those are upstream's and outside this rule
for now (the probe excludes TaskFolders.ts).

### 67. RETIRED at the 65th reconcile: sidebar section header counts

The fork's `active/total` header counts went with the fork's sidebar when the user chose to adopt
upstream's sidebar wholesale (invariant 64); upstream's inline `wokeAtDate` row is back. Do not
re-port them.

### 68. Fork web files the React Compiler rejects sit on a shrinking allowlist

Upstream (#20114, #20797) requires every `apps/web/src` file to compile under the React Compiler:
compiler bailout rules and `t3code/no-manual-memo` are lint errors, and
`src/reactCompilerCoverage.test.ts` fails any file the compiler skips. Fork-original files that
predate the rule are listed in `apps/web/src/forkReactCompiler.ts`: `FORK_REACT_COMPILER_LINT_EXEMPT`
feeds an override block in the root `vite.config.ts`, and `FORK_REACT_COMPILER_BAILOUTS` makes the
coverage test expect a bailout instead of skipping the file, so a listed file that starts compiling turns
the test red until its entry is deleted. Upstream-owned files (`Sidebar.tsx`, `SettingsPanels.tsx`,
`ChatView.tsx`) are never listed: fork code inside them was made compliant. Fix a listed file, then
delete its entry; never add an upstream file.

### 69. RETIRED at the 61st reconcile: the write guard's member loop

`workspace/KnownWorkspaces.ts` is byte-identical to upstream again. Its tracked-folder check already
admits every folder of a multi-repository project, which is what the fork's member loop did for
members. The fork-only `KnownWorkspaces.test.ts` went with the loop.

**Still rejected:** upstream's review folder check from the same commit (#20449). Review reads are not
bound to known workspaces, because the server's cwd is often no project's and every diff failed;
`filesystem:read`, which the review RPCs require, is what authorizes them (`ReviewService.ts` module
doc, `server.ts` `layerReview`).

### 70. Three upstream features from the 51st reconcile stay rejected

Each competes with a fork feature that already covers it, and each lands mostly outside the
markers, so a later merge can bring it back with nothing failing.

- Draft model reconciliation (#20886, `subscribeComposerDraftModelReconciliation`, mounted in web
  `appInit.tsx` and mobile `App.tsx`, helper `draftModelPickMatchesThread`). It clears a draft pick
  once the thread matches it; the fork's `adoptThreadModelSelection` overwrites the pick instead,
  because a cleared pick falls back to the session's previous instance for the whole switch.
  Probe: `grep -rc subscribeComposerDraftModelReconciliation apps/web/src apps/mobile/src | grep -v ':0'`
  prints nothing. Upstream #31739 (57th reconcile) is a different mechanism and is adopted: it
  writes the pick to the thread at once and releases the draft on success. Only its edits to this
  subscriber (`pendingThreadIdsAtom` checks, the mount's new argument, the subscriber's tests) are
  rejected.
- Claude's `monthly_spend` limit window (#19433). The fork's `spend` field carries the same percent
  plus the money amounts, and Vitals drew it; both would show spend twice. Vitals is gone
  (2026-11-23), so adopting upstream's window is now an open question. Probe:
  `grep -c monthly_spend apps/server/src/provider/claudeUsageLimits.ts` is `0`.
- RETIRED: inline table expand (`data-expanded` CSS, #20878). Upstream removed it itself in #26449,
  so nothing is left to reject. The risk now runs the other way: the fork's expand dialog sits in
  upstream's `chat/MarkdownTable.tsx`, which upstream keeps editing, so taking its side drops the
  dialog with a green build. Probe:
  `grep -cE 'setExpandedOpen\(true\)|<Dialog open=\{expandedOpen\}' apps/web/src/components/chat/MarkdownTable.tsx`
  is `2` (upstream's copy gives 0).

### 71. A stored `offerThreadCompaction: false` loads as idle compaction "off"

The fork's **Offer to compact threads** setting is retired onto upstream's idle-compaction mode
(#23037, `resolveIdleCompaction`). `serverSettings.ts` reads the retired key through
`LegacyProviderSettingsJson`: `false` sets the global `idleCompaction` to `"off"`, and any stored
value makes the load rewrite the file without it. Keep that read until no install can still hold the
key; dropping it turns the offer back on for a user who had switched it off. Probe:
`grep -c offerThreadCompaction apps/server/src/serverSettings.ts` is non-zero.

### 72. Fork tests sit on two burn-down lists, like upstream's

Upstream #23983 made `t3code/no-polling-loop-in-tests` an error; upstream has since converted and
deleted its own list. Two fork test files still poll (`ClaudeAdapterV2Fork.test.ts`,
`GitVcsDriver.test.ts` waiting on a real git's `index.lock`); they sit in a separate FORK block
beside upstream's list in the root `vite.config.ts` (`"warn"`). Convert a file, then delete its
entry; never add one. `ClaudeAdapter.test.ts` (Stop-ladder tests) and `ThreadLaunchService.test.ts`
were converted at the 66th reconcile and left the list.

Upstream's `t3code/no-mock-soup-in-tests` (error) has a legacy allowlist,
`oxlint-plugin-t3code/legacy-mock-soup-allowlist.json` (479 entries at the 67th). At the 66th reconcile 52
files that carry fork-owned mocks (41 fork-only test files, 11 upstream files with fork-added mocks)
were added to it. That is a burn-down, not a fix: move a test onto a real layer, then delete its
entry; never add one for new code.

### 73. RETIRED: the React effect ledger

Upstream deleted `scripts/effect-budget.json` for the lint rule `t3code/no-unreasoned-state-sync`:
every effect carries `// oxlint-disable-next-line t3code/no-unreasoned-state-sync -- <why>`, and
fork effects do too.

### 74. An upstream browser test is fixed for the full-suite load

Upstream-identical tests that pass alone and time out or race in the full web suite, where the
suite's own projects keep the machine near full load and every `userEvent` round trip slows 5-20x.
`useInlineActionConfirm.browser.test.tsx` imports `PullRequestDetailActions` statically (upstream
imports it inside the test, which spent 13 s of the 15 s budget loading it). The fork's fixes to
`AddEnvironmentDialog.browser.test.tsx` "clears the form" and `ThemeImportDialog.browser.test.tsx`
"searches Open VSX under StrictMode" went with those tests, which upstream's test prune
(c4c0b716c2, 65th reconcile) deleted. If a reconcile brings upstream's lines back, re-apply. Probes:
`grep -c 'await import("./PullRequestDetailActions")' apps/web/src/components/pullRequest/useInlineActionConfirm.browser.test.tsx`
is `0` and `grep -c 'from "./PullRequestDetailActions"' apps/web/src/components/pullRequest/useInlineActionConfirm.browser.test.tsx`
is `1`.

### 75. The fork's Notifications and Queue pages are in upstream's explicit settings nav

Reconcile 54 replaced the nav built from every `SETTINGS_SECTION_LABELS` key with upstream's
hand-written `SETTINGS_NAV_GROUPS` (since the 61st, the module-private `ALL_SETTINGS_NAV_GROUPS`). The fork's `/settings/notifications` (Web Push switch,
notification categories) and `/settings/queue` kept their routes but lost their menu entries, so
the Web Push switch looked like a lost feature. Both are back in the groups, and
`settingsSearch.test.ts` "lists every labelled settings page in the nav" fails when a labelled
page is missing (Diagnostics and Secrets are the only deliberate exceptions). Notifications is also
in `SETTINGS_DEVICE_ONLY_PATHS` (`SettingsScopeSentence.tsx`), like Queue: without it the page
shows a scope picker, and an unavailable scope replaces the page, Web Push switch included. A fork page added
later needs a label and a group entry. Probe:
`awk '/const ALL_SETTINGS_NAV_GROUPS/,/^];/' apps/web/src/components/settings/settingsSearch.ts | grep -cE '"/settings/(notifications|queue)"'`
is `2`.

### 76. Upstream tests that fail on macOS: re-fixtured, fixed, or platform-gated

The gate runs on macOS; upstream CI runs Linux. Each of these failed on a clean `origin/main`
checkout here (63rd reconcile, measured), each for a platform reason, not a code defect:

- `packages/shared/src/Net.ts` `isPortAvailableOnWildcard`: macOS lets `0.0.0.0` bind beside a
  listener on the LAN address, so a wildcard bind probe cannot see it. Fixed in product code, not
  skipped: it also binds each local interface address and treats `EADDRINUSE` on any as held.
  Upstream's test prune (c4c0b716c2, 65th reconcile) deleted the "skips a port a LAN listener
  holds" cases, so the fix has no test now.

The same prune deleted the other upstream tests this entry fixed (`tunnel.test.ts` "names missing
gzip", `shell.test.ts` "DEBUG trap"), and their fixes with them.

Re-fixtured in the 67th reconcile, test files only: temp dirs resolved with `realPath`
(`sharedCheckoutGuard`, `WorkflowRuntime`, `antigravityUsageReader`), case-insensitive names
(`install`, the café branch in `GitVcsDriverCore`), the deep-folder case in `AssetAccess`, and
`ClaudeAgentSdkQueryRunner`, whose marked job runs `node` because `ps -E` hides the environment of
system binaries.

The desktop `test` task in `apps/desktop/vite.config.ts` is `cache: false`: on macOS the task
runner's file tracer makes a spawn of a relative path with `cwd` fail with ENOENT, so two CLI tests
fail under `vp run` and pass under `vp test run`. When a test fails only in the gate, compare those.

Skips use `HostProcess.Platform.defaultValue()`; lint rejects `process.platform` in tests.
Probe: `grep -c 'isPortAvailableOnWildcard' packages/shared/src/Net.ts` is `3`.

### 77. The thread details card's Background block is fork-only

Upstream's reorderable details blocks (`THREAD_DETAILS_BLOCKS` in
`apps/web/src/components/chat/threadDetailsItems.ts`, 63rd reconcile) have no slot for the fork's
`BackgroundTasksPanel`, so the fork adds a `backgroundTasks` block after `repositories`, where the
panel sat before blocks could move. `ThreadDetailsPanel.dom.test.tsx` mocks `ThreadDetailsBlocks`:
its drag overlay portals, which `renderToStaticMarkup` rejects. Probe:
`grep -c 'id: "backgroundTasks"' apps/web/src/components/chat/threadDetailsItems.ts` is `1`.

### 78. GitHub accounts: Settings choices first, then the folder's account

Upstream #21581-#21583 (67th reconcile) let the user choose a `gh` login in Settings per repository, per
owner or per host. The fork keeps two things of its own: the account git's credential config names for
the project folder (`includeIf` setups), and routing a request to the signed-in login that can see the
repository. `GitHubCredentials.get` picks the first that applies: saved token, environment token,
repository rule, owner rule, host account, folder account, active `gh` login. A token or a login chosen
in Settings is `explicit`: it is never rerouted, and `others` returns `[]`.

`get` and `others` take three required arguments, `(host, cwd, repository)`, with `null` for none.
Upstream's second argument is the repository and the fork's was the folder, both strings, so an
optional third would let a repository be passed as a folder and still compile. Keep all three required.
Every repository read in `GitHubPullRequestProvider.ts`'s `scoped` map goes through `inRepository`
(or `owned`); one left out silently uses the folder's account. Upstream omits
`getChangeRequestArtifacts`, so compare the map with `PullRequestProviderApi` when it grows.
Guard tests: `GitHubPullRequestApi.test.ts` "a folder pin that cannot resolve fails the read instead of
sending it unpinned", and `GitHubCredentials.test.ts` "lets an account pinned in Settings outrank the
folder's" and "lets an owner rule outrank the folder's account, for that owner alone".

### 18. The event hubs are unbounded; every WebSocket reader of them must not be

On orchestrator v2 the hubs are `EventSink`'s `liveEvents` plus one `PubSub.unbounded` per
filtered event type (`apps/server/src/orchestration-v2/EventSink.ts`), and
`OrchestrationEventStore`'s `committedEvents`, which feeds the shell. Unbounded is deliberate:
a write must never backpressure on a reader. Two OOM crash-loops on the old engine came from a
reader that stopped taking, so each reader needs its own bound.

- **WebSocket readers go through `LiveStreamBudget`.** `EventSink.stream({ bounded: true })` and
  `streamProjectedApplicationEvents` subscribe, drain eagerly, and charge every retained event to
  a 1,000-item / 8 MiB budget that fails the stream on overflow; the client resubscribes from its
  last sequence. `subscribeThread` and `subscribeArchivedShell` reach the sink
  through `OrchestratorV2.streamStoredEventsFrom`, which is the one place that passes
  `bounded: true`; `subscribeShell` takes `streamProjectedApplicationEvents`. What must not come
  back is a WS path on the plain `stream()` form, `streamStoredEventsFrom` without `bounded`, or
  an offer into the thread coalescer that skips `budget.retain`. Probe:
  `grep -c 'eventSink.stream({ ...input, bounded: true })' apps/server/src/orchestration-v2/Orchestrator.ts`
  is `1`. Tests, each seen red under its mutant:
  - `EventSink.test.ts` "drops a bounded subscriber that stops taking live events":
    the sink's bounded form on a live hub, a subscriber that takes one event and never pulls again.
  - `Orchestrator.control-reads.test.ts` "fails a streamStoredEventsFrom reader that stops taking
    live events": the same stall through the orchestrator. Removing `bounded: true` fails it on an
    assertion ("hub still holds 1001 events") rather than the test timeout.
  - `LiveStreamBudget.test.ts`: the budget alone - a slow subscriber whose unacknowledged tail
    fills, and replay batches counted toward the item and byte limits.
- **Internal workers use the unbounded form on purpose** (`streamDomainEvents`, or
  `stream({ eventType })`). A worker must not lose events, so it is not budgeted; instead its
  handler must take promptly and hand work to a `DrainableWorker` carrying ids, never event
  bodies. Since the 67th reconcile (upstream #61292) most of them read `streamReactorEvents`, two
  unbounded hubs in `EventSink.ts` (`liveReactorEvents`: `withTurnItems` and `lifecycle`) that skip
  streaming progress. The readers: PullRequestSyncReactor, PullRequestWatchReactor,
  ThreadPullRequestService, ThreadSettlementService, DelegatedTaskQuestionReactor,
  IdleCompactionService, BackgroundCompactionService, UsageLimitRecoveryWorker, AgentAwarenessRelay, RemoteDelegation,
  DelegatedTaskAnalytics, StorageCleanup, WebPushRelay, OrchestrationMilestones, ThreadHandoff. Open follow-up: upstream's
  `orchestration-v2/PullRequestWatchReactor.ts` runs its pass inline in the subscriber handler
  (a projection read plus host fingerprint reads on `thread.pull-request-synced`), not on a worker.
  WebPushRelay's handler classifies the event
  and enqueues a run or request id; its reads and sends (up to 15 s each) run on the worker,
  except a final-looking finish, which waits out its grace in its own fiber (a `FiberSet`)
  outside the worker; `drain` waits for those too. Test:
  `push/WebPushRelay.test.ts` "keeps draining the domain-event hub while every push send is
  stuck". ThreadHandoff (upstream, 63rd reconcile) settled inline on every ended run, and `settle` can
  `depart`: git pack (120 s timeout), upload, peer call. Since the 65th reconcile (upstream #50652) its
  subscriber forks one settle fiber per thread, so one stalled move holds up no other thread. A
  `settlingAgain` map coalesces per thread: a thread never settles twice at once, and one that ends
  again mid-settle settles once more after. Test:
  `peer/handoff/ThreadHandoff.test.ts` "keeps draining the event hub while a move's packaging is
  stuck" (inline: 1022 events left on the hub). The one inline-blocking reader is the Orchestrator's
  terminal-run handler, which subscribes to `run.updated` only, so a wait backs up only those.
  A new worker with a slow inline handler pins every event from its position on.
- **`groupedWithin` is banned in new code** (`no-unsafe-stream-aggregate`). On the leaking
  effect build its idle schedule loop pins continuation frames until the next element arrives
  (beta.102: +3.5 MB in 4 s at 1,000 idle ticks/s; ~79 MB/h per idle 50 ms subscription). Two
  upstream sites in `ws.ts` and one in web `files/fullFileText.ts` (61st) keep a suppression: measured
  flat on 4.0.0-rc.115 (+0.03 MB idle probe; a 50 ms window plateaus) and again on effect 4.1.5
  (0.000 MB, 61st reconcile). Re-measure with `scripts/idle-aggregate-probe.ts`
  on any effect bump. Use the idle probe: a bursty source hides the leak, because each element
  releases the frames.
- **The health gauge belongs to the running server, not the layer.** `EventSinkV2.liveBacklog`
  sums `PubSub.size` over the main hub, every per-type hub and every per-thread channel (what the
  slowest unbounded reader has not taken), including both `liveReactorEvents` hubs. Upstream added
  those hubs without counting them (fixed in the 67th merge); uncounted, the gauge is blind to most
  workers and the ThreadHandoff test above passes with an inline settle. Probe: `grep -c 'liveReactorEvents' apps/server/src/orchestration-v2/EventSink.ts`
  is `5` or more (`4` means the gauge does not read them). It reaches startup as `liveEventBacklog` on the orchestrator, passed through
  `ThreadManagementService`, because
  `EventSinkV2` is provided only inside `runtimeLayer.ts` and a second instance would gauge an
  empty hub. `serverRuntimeStartup.ts` logs it with heap and RSS as `orchestration.hub.gauge`
  (`T3CODE_HUB_GAUGE_MS`, default 60 s, `0` disables). An interval fiber built inside a layer
  starts at the test clock's epoch and replays once per interval when a test warps the clock;
  that wedged an auto-settle test for 120 s on the old engine. Test: `EventSink.test.ts`
  "reports live events an unbounded subscriber has not taken yet", with a thread reader on the
  main hub and an `eventType` reader on its own hub.

Known gap: WebSocket terminal events (`subscribeTerminalEvents`) use `Stream.callback`'s default
unbounded buffer, so a socket that stops acknowledging pins terminal output. Upstream code, not
a hub reader; unaddressed.

## Rejecting an upstream feature: its own lines land outside the markers too

Several entries above say the fork has no surface for some upstream feature, so the answer is to
reject it. Rejecting the **marked hunks** is not rejecting the feature. Git puts a conflict marker
only where both sides edited the same region; the rest of the same commit merges clean and stays.

Three reconciles have now hit this, in both directions:

- 20th — a resolution's own _removals_ landed outside the markers.
- 33rd — #10768's meter reservation had four pieces; two merged clean (a render site, a width
  class, a whole `describe` block in an auto-merged test). Rejecting only the marked declarations
  left the tree red, and the repo-wide typecheck named all four.
- 35th — #11014/#11017's row expansion left three pieces behind. Detail in invariant 41.

**What the gate catches is only the subset that references something the rejection deleted.**
Measured on the 35th reconcile, on the real tree:

| Leftover shape                                                        | Caught by                        |
| --------------------------------------------------------------------- | -------------------------------- |
| references a variable the rejection removed (`accessiblePreview`)     | repo-wide typecheck, as an error |
| self-contained dead helper (`stopRowToggleWhileSelectingText`)        | **nothing** — see below          |
| a test asserting the rejected behaviour, in a rename-paired test file | that test, red                   |

The middle row is the one to plan around. A dead module-local helper was re-introduced
deliberately as a probe: `typecheck` exited **0** with it in, and `lint` named it exactly
(`warning eslint(no-unused-vars): Variable … is declared but never used`) but still exited **0**,
because it is a warning among ~744 of them. The gate is green with it in the tree.

**The sweeps do not see it either**, and the reason is structural rather than a gap worth fixing:
the line was added by upstream and kept by the merge, which is the ordinary case no direction
flags. RESURRECTED needs a fork deletion, FORK-LOSS a fork addition, DROPPED an upstream line the
merge lacks. A leftover from a rejection is none of those.

So after rejecting a feature, **grep the file and its paired test file for the feature's own
vocabulary** — the identifiers named in the entry that told you to reject it — rather than
trusting the conflict list, the gate, or the sweep. Renamed test files matter here: upstream edits
a `*.test.tsx` the fork has migrated to `*.dom.test.tsx`, git's rename detection merges them, and
the new test lands under the fork's filename.

## Probing an invariant that asserts ABSENCE

Half the entries above say a thing must **not** be there. Three of them were probed with
`grep -c` on the 22nd reconcile and every one came back non-zero against a correct tree: each
hit was the **FORK comment recording the deletion**, sitting exactly where the deleted code used
to be. That is by design — the comments are what stop a later reconcile restoring the code — and
it makes a bare count useless in the one direction it is most often reached for.

Read the matched **lines**, never the count. A count of 0 is also not proof: it can mean the
comment is gone too, which is its own finding.

The same sitting also produced a probe that matched nothing because it assumed the wrong file
shape (see invariant 1). Both failures are the same mistake — trusting a grep's number without
looking at what it matched.

## Checking a gate's test-count delta without re-running the baseline

A merge changes the total, and the cheap instinct is to net additions against deletions and see
if the number looks right. That is precisely what let four destroyed tests through a green gate
earlier this month: removed and added cancelled out.

Re-running the full gate on the pre-merge tree costs ~20 minutes. A **per-file test-declaration
diff** costs seconds, needs no worktree and no install, and answers the question that actually
matters — _did any file lose tests?_

```python
# for every test file at <trunk>, count `it(` / `test(` declarations at the trunk ref and in
# the merged worktree; print every file whose count DROPPED
```

On the 22nd reconcile: 18,268 -> 18,297 declarations over 2,526 files, and every file that lost
any was upstream's own deletion plus one deduplicated case. No fork test file lost a declaration.
The residual gap against the executed-test delta is `.each` expansion, which the regex cannot
see — so treat the totals as approximate and the **per-file drop list** as the real result.

## The sweep's fourth and fifth directions

The sweep script lives in the `reconcile-upstream-drift` **skill**, not in this repo — the path
`scripts/sweep-merge.py` written here previously was wrong. It checked three directions:
fork-deleted lines resurrected, upstream-added lines dropped, fork-added lines lost. The 21st
reconcile prompted two more, both shipped on 2026-08-26.

**BOTH-KEPT — a line the base, the fork and upstream all still have, that the merge lost.** Nobody
deleted it; the hand resolution dropped it. All three older directions are blind: it was not
fork-added, not fork-deleted, and not upstream-added. Demonstrated on a synthetic merge where the
old script prints `Both directions clean.` and exits **0** while a shared line is missing. Runs by
default — measured 0 hits against 186 real candidates, so it costs nothing to leave armed.

**UPSTREAM-DELETED (`--upstream-deleted`, opt-in) — base-and-fork lines upstream removed, with the
merge honouring the removal.** Usually correct; a defect only when the fork still references the
removed thing.

```python
upstream_deleted = ((base_lines & fork_lines) - result_lines) - upstream_lines
both_kept        = (base_lines & fork_lines & upstream_lines) - result_lines
```

Opt-in because it is loud and its precision is unproven: **186 lines over 28 files on reconcile
21, against 61 for the other four combined, and zero true positives.** Its exhibit was three CSS
rules in `index.css` that upstream had _widened_ (`a.chat-markdown-file-link` ->
`.chat-markdown-file-link`, so its new `<button>` chip picks them up), not dropped.

Two cautions, both learned the expensive way:

- **Do not dismiss its `.ts`/`.tsx` bulk as "typecheck covers that."** Typecheck catches dangling
  _references_, not dropped _behaviour_. A lost `if (guard) {` or a lost `.filter(...)` is exactly
  as invisible to the compiler as a lost CSS rule.
- The two reconcile-21 breakages often cited for this direction — `composerHasDraftContent` and
  `ChatComposer`'s `activeThreadActivities` prop — were **caught by typecheck**, and neither is
  reproducible from any tree that can be rebuilt: they were transient states of a hand resolution,
  not output of the merge algorithm. Re-running the naive resolve-toward-HEAD merge scores zero on
  both from all directions. Treat this direction as an enumeration aid, not a proven net.

All the directions are set differences over stripped lines, so they share one blind spot: a line
whose count drops N -> N-1 is invisible, and a moved line reads as present.

### Which files get swept, and which merges get refused

The directions above are only as good as the file list they run over, and that list had three holes
— each one a confident `All directions clean.` at exit 0. Fixed 2026-08-26, every one first
reproduced on a scratch repo that scored a false green before the change:

- **Only files BOTH sides changed were opened.** A file one side touched is exactly where a
  wholesale clobber hides: `git checkout --ours`/`--theirs`, or a hand-revert. The sweep now runs
  over the **union**. One-sided findings print `[one-sided]`, because that wider net is far more
  often a reword than a real loss — on the 21st reconcile it added 4 files and 52 lines with zero
  true positives, 41 of them from `ContextWindowMeter.test.tsx`, a file this fork deletes on
  purpose and whose three siblings were already being reported.
- **An octopus merge was swept as if it had two parents.** Parents 3 and beyond were read by
  nothing. Now refused outright rather than half-swept.
- **`--trunk`/`--upstream` were ignored entirely once the merge was committed.** A typo'd ref
  swept whatever `HEAD` happened to be and called it clean. They are now checked against `HEAD`'s
  parents: an explicit ref that does not resolve is an error, and a merge committed from the
  **upstream** side has its sides swapped with a note — left unswapped every direction reads
  mirrored, so a lost fork line is reported as a dropped upstream one, pointing at the wrong half
  of the merge.

Four pre-existing defects in the sweep were fixed at the same time, each of which made it report
clean while something was genuinely missing:

- **Renames erased the collision.** `git diff --name-only` reports a detected rename as the
  destination path only, so when upstream moved a file the fork had edited, the two path sets never
  intersected and the file was never swept — "files touched by BOTH sides: 0 / All directions clean
  / exit 0" with a fork-added line provably gone. That is the ask-question Cancel button scenario
  the FORK-LOSS direction exists for. Now read with `--no-renames`.
- **An unresolved index guaranteed a green.** Mid-merge, conflict markers keep BOTH sides' text, so
  every direction is empty — at exactly the moment the tool tells you to run it. Now exits 2.
- **Files absent from the merge result** were flagged but their lost lines were never named. Now
  swept against an empty merged side. This is why reconcile 21's `dropped` reads **37**, not the
  19 originally recorded: the extra 18 are all `ContextWindowMeter.tsx`, the fork's deliberate
  deletion under invariant 4, and are expected.
- **A path with invalid UTF-8** killed the text report mid-loop under any strict locale while the
  exit code still said "findings", silently losing every finding after it.

And a zero-intersection sweep no longer prints "All directions clean" — it exits 2 and says nothing
was examined. That is the reconcile-15 failure, where a merge whose two sides touched no file in
common reported all-green having checked nothing.

**The 186 above corrects a "167" previously recorded here.** That figure does not reproduce under
any of twelve formula variants (they give 147/149/186/188); it was a mid-merge number quoted in a
post-merge document. The same reconcile's `fork-loss` was recorded as 16 and is **18**. Re-measure
before quoting a sweep number — the tool is one command.

## Sweep numbers from the 36th reconcile

93 upstream commits, 61 conflicted files, merge-base `211618fd9`. Sweep totals: **resurrected 13,
dropped 331, fork-loss 320, both-kept 2**, every file accounted for in
`~/reports/t3code/2026-09/2026-09-13/`. The numbers are the largest yet and almost entirely
explained by three deliberate adoptions and one rejection: upstream's rewind replacing the fork's
revert prompt-restore (§43), context records replacing the prose-append path (§44), the scoped
project-settings rewrite (§6), and the rejected spawn-row expansion (§41, 112 dropped lines on its
own). One real miss surfaced: `git apply -3` of `b1e223e2b` had errored during a reset-and-replay
and the sweep caught 27 dropped lines in `ProjectionSnapshotQuery.test.ts`.

The lesson this reconcile added: **a big DROPPED number is not the signal; an unexplained one is.**
Triage cost here was per-file, and 36 of 37 flagged files were rewordings, rename pairs or decisions
already made. The single real finding came from a step that had reported an error hours earlier and
been read past.

## Sweep numbers from the 28th reconcile

73 upstream commits, 40 conflicted files (one modify/delete). Sweep totals: **resurrected 16,
dropped 47, fork-loss 120, both-kept 1**, all named in `~/reports/t3code/2026-09/2026-09-03/`.
The resurrected 10 in `ProviderCommandReactor.test.ts` are one test restored on purpose (see the
report); the rest of the fork-loss is relocation into upstream helpers (§26) and comment reshaping.

Two things only this reconcile taught:

- **Typecheck is a structural false green while any file still carries conflict markers.** Both
  `tsgo` and `tsc` report only TS1185 and suppress every semantic diagnostic program-wide.
  Falsified twice with deliberate type errors that were reported clean. Typecheck a group's files
  with a throwaway per-file tsconfig, or only after the LAST marker is gone.
- **Upstream deletions in unconflicted files reach fork files that are also unconflicted.**
  `terminal-links.ts` lost `splitPathAndPosition` with no conflict; `chatFilePathLinks.ts` (fork
  only, untouched by the merge) still imported it and 27 tests threw at runtime. Only typecheck
  after the last marker, or a test run, sees it — and only because the export vanished rather than
  changing meaning.

## Sweep numbers from the 27th reconcile

112 upstream commits, 53 conflicted files, the largest reconcile on this fork so far. Sweep
totals: **resurrected 343, dropped 121, fork-loss 193, both-kept 1**. Every one is named in
`~/reports/t3code/2026-09/2026-09-02/`. The bulk is three deliberate adoptions
(`serverRuntimeStartup.reconcile.test.ts` restored whole, `assetFileResponse` back, the
`commandProgramName` block relocated to `client-runtime`), so a large non-zero here is not by
itself a defect — but each file still needs a sentence.

The one finding the sweep caught that nothing else would have: `packages/contracts/src/ipc.ts`.
Resolving its import conflict as "union of both sides" resurrected 18 type imports the fork had
deliberately deleted along with 219 lines of Electron IPC surface. They referenced nothing,
typecheck was green, and only the RESURRECTED direction saw them.

## CI does not run here — the pre-push hook is the gate

`.github/workflows/ci.yml` correctly triggers on `personal`, but every job requests
`blacksmith-*` runners, provisioned for the upstream org. Jobs queue until GitHub's 24h timeout
and are cancelled: **429 runs on this fork, zero successes and zero failures.**

The compensating control is `.githooks/pre-push`, activated via `core.hooksPath` by the root
`package.json` `prepare` script. On every push it runs the full `pnpm run verify`, which is three
steps and starts with formatting: `fmt:check`, `check` (types, lint and Effect rules), `test`. A gate
you assembled by hand from the last two is not this gate — it will pass and the hook will still reject the
push. It runs because nothing else executes the ~7.5k-test suite automatically. Read the
comment at the top of that hook before weakening it — an earlier version ran only typecheck and
lint on the false belief that CI covered the unit suite.

Bypass is `git push --no-verify`. Don't, unless you have just run the gate by hand.

Remaining gap: every gate run is macOS, so a Linux-only failure still has no way to surface.
Pointing the fork at runners that exist would close it, and would let the hook go back to a fast
static gate.

## Where the detail lives

Per-change reports (root cause, alternatives rejected, measurements) are outside the repo, under
`~/reports/t3code/<yyyy-mm>/<yyyy-mm-dd>/`. Design docs for fork features are in `docs/design/`.
This file is only the durable index of what a merge can silently break.
