# Flake inbox

Rendered by `.github/workflows/flake-ledger.yml` from `ledger.json` and the `quarantine.json` files on `main`, 2026-12-10T23:30:44.441Z. Do not edit: the next run rewrites it.

## Quarantined (16 of 20)

| Test | File | Owner issue | Class | Owner | Expires |
| --- | --- | --- | --- | --- | --- |
| `app/workers/seam.browser.test.ts > the seam on the browser leg > SC-S7: should forward a keyed command to the leader, and answer its re-send replayed` | `apps/ui/quarantine.json` | [taucad/tau-brain#353](https://github.com/taucad/tau-brain/issues/353) | unreproduced | rifont | 2026-12-14 (4 d) |
| `specs/framework-development.spec.ts > should render non-empty geometry through the framework development server` | `apps/react-e2e/quarantine.json` | [taucad/tau-brain#347](https://github.com/taucad/tau-brain/issues/347) | unreproduced | rifont | 2026-12-15 (5 d) |
| `src/revisions.release.test.ts > should refuse release when the pending queue cannot be written and keep the root usable` | `packages/host/quarantine.json` | [taucad/tau-brain#356](https://github.com/taucad/tau-brain/issues/356) | unreproduced | rifont | 2026-12-15 (5 d) |
| `src/revisions.feed.test.ts > the disk host’s change feed (E1) > should call an in-place write dirty after the file was replaced by rename` | `packages/host/quarantine.json` | [taucad/tau-brain#357](https://github.com/taucad/tau-brain/issues/357) | unreproduced | rifont | 2026-12-16 (6 d) |
| `src/commands/mcp.integration.test.ts > tau mcp with one thread per project > should stop every thread within the shutdown grace, even one running a model that never returns` | `apps/cli-e2e/quarantine.json` | [taucad/tau-brain#346](https://github.com/taucad/tau-brain/issues/346) | unreproduced | rifont | 2026-12-17 (7 d) |
| `src/service-worker-deploy.test.ts > the web app’s service worker across a deploy (PL7) > should render a route of a replaced build from the live deploy, then load the next page from it once named` | `apps/ui-e2e/quarantine.json` | [taucad/tau-brain#348](https://github.com/taucad/tau-brain/issues/348) | timing-budget | rifont | 2026-12-20 (10 d) |
| `src/project-open-first-paint.spec.ts > opens a project without a page-wide editor splash, a blank workspace, or CDN editor assets` | `apps/ui-e2e/quarantine.json` | [taucad/tau-brain#349](https://github.com/taucad/tau-brain/issues/349) | timing-budget | rifont | 2026-12-22 (12 d) |
| `e2e/viewer-page.hosts.test.ts > Add to chat on each route (VUI-3) > should hand model context every part added, in order, on a host that takes it` | `packages/agent-plugin/quarantine.json` | [taucad/tau-brain#354](https://github.com/taucad/tau-brain/issues/354) | timing-budget | rifont | 2026-12-23 (13 d) |
| `src/backend/node/provider.confinement.test.ts > NodeFsProvider confined to one child > should settle a watch whose served folder was deleted even when the kernel already dropped its native watch` | `packages/filesystem/quarantine.json` | [taucad/tau-brain#355](https://github.com/taucad/tau-brain/issues/355) | unreproduced | rifont | 2026-12-23 (13 d) |
| `src/daemon-agent-host.spec.ts > the served folder as the project (served-folder TS-3 to TS-5) > reattaches the read by itself after the daemon restarts, with no reload and the transcript kept` | `apps/ui-e2e/quarantine.json` | [taucad/tau-brain#351](https://github.com/taucad/tau-brain/issues/351) | unreproduced | rifont | 2026-12-23 (13 d) |
| `src/geometry-cache.key-hygiene.test.ts > geometry cache key hygiene > parameters keyed after the record resolves them > should serve an editor revert and the export after it with no build, on the ope…` | `packages/plugins/middleware/quarantine.json` | [taucad/tau-brain#360](https://github.com/taucad/tau-brain/issues/360) | unreproduced | rifont | 2026-12-23 (13 d) |
| `src/picovoxel-multi.spec.ts > renders PicoVoxel on the variant its isolation allows and exports the pinned exact STL and GLB` | `apps/ui-e2e/quarantine.json` | [taucad/tau-brain#350](https://github.com/taucad/tau-brain/issues/350) | unreproduced | rifont | 2026-12-23 (13 d) |
| `src/revisions.engine-gate.test.ts > engine gate on a disk host (I8) > should wait out an engine that cannot start, raise one state at the cap and clear it when git starts` | `packages/host/quarantine.json` | [taucad/tau-brain#359](https://github.com/taucad/tau-brain/issues/359) | unreproduced | rifont | 2026-12-23 (13 d) |
| `src/runtime-child-supervisor.test.ts > native workers brokered for a runtime child (D37, North Star S2) > launches from a store reached through a symbolic link, and still refuses a closure whose real…` | `packages/host/quarantine.json` | [taucad/tau-brain#358](https://github.com/taucad/tau-brain/issues/358) | unreproduced | rifont | 2026-12-23 (13 d) |
| `src/service-worker-deploy.test.ts > the web app’s service worker across a deploy (PL7) > should retire an installed worker with one deploy of the kill switch` | `apps/ui-e2e/quarantine.json` | [taucad/tau-brain#352](https://github.com/taucad/tau-brain/issues/352) | unreproduced | rifont | 2026-12-23 (13 d) |
| `src/native-git-port.transfer.test.ts > native LFS operation bounds > should cancel fetch without continuing the transfer or publishing a push ref` | `packages/revisions/quarantine.json` | [taucad/tau-brain#363](https://github.com/taucad/tau-brain/issues/363) | unreproduced | rifont | 2026-12-24 (14 d) |

## Not quarantined, waiting on a person

| Test | Why | Owner issue |
| --- | --- | --- |
| `desktop-services-host › src/services-host.terminal.conformance.test.ts > desktop terminal conformance > T04: Ctrl-Z stops the foreground job and fg resumes it (job control)` | in the never-quarantine set (formal model): it keeps gating (testing policy § 16.4) | none yet |
| `revisions › src/object-store/object-store.integrity.test.ts > a pack whose index is whole but whose bytes are not (W2 PR review) > heals a pack refused for a bad index when the same pack arrives agai…` | in the never-quarantine set (data integrity): it keeps gating (testing policy § 16.4) | none yet |
| `ui-e2e › src/browser-agent-host.spec.ts > opfs browser agent host > rewinds a durable history through an edit and publishes the fresh workspace` | the workspace holds 20 entries, the most it may: the quarantine debt is full | none yet |
| `ui-e2e › src/chat-reattach.spec.ts > host attachment regression harness, e2e > row 9: keeps a message pinned to the daemon queued through its restart, and sends it once on Resume` | the workspace holds 20 entries, the most it may: the quarantine debt is full | none yet |

## Broken, not flaky

A test whose first attempt failed in its last 20 executions running fails; the retry or a quarantine entry hides it. Fix it or delete it by the deadline (7 days); it is never quarantined as a flake.

| Test | First attempts failed running | Broken since | Deadline |
| --- | ---: | --- | --- |
| `cli-e2e › src/commands/mcp.integration.test.ts > tau mcp with one thread per project > should stop every thread within the shutdown grace, even one running a model that never returns` | 144 | 2026-12-09 | 2026-12-16 |

<details>
<summary>75 more fail only in non-gating shadow rows: they block nothing, and keep their row from promotion</summary>

| Test | First attempts failed running | Broken since | Deadline |
| --- | ---: | --- | --- |
| `ui-e2e › src/workbench-pane-files.spec.ts > should share modern command search chrome across command, model, kernel, and mobile drawers` | 43 | 2026-12-01 | 2026-12-08 (overdue) |
| `ui-e2e › src/mobile-composer.spec.ts > rests as + / microphone / Send and unfolds to the model selector → microphone → Send` | 131 | 2026-12-05 | 2026-12-12 |
| `ui-e2e › src/chat-todo-list.spec.ts > keeps the task list above the composer in step with update_todos` | 88 | 2026-12-07 | 2026-12-14 |
| `ui-e2e › src/mobile-shell.spec.ts > docks the chat drawer over the hidden nav with its composer on screen at every detent at 320×640` | 50 | 2026-12-08 | 2026-12-15 |
| `ui-e2e › src/mobile-shell.spec.ts > docks the chat drawer over the hidden nav with its composer on screen at every detent at 390×844` | 50 | 2026-12-08 | 2026-12-15 |
| `ui-e2e › src/mobile-shell.spec.ts > gives the sheet grabber a 44px target that covers no header control nor the viewer bar at 390×844` | 45 | 2026-12-08 | 2026-12-15 |
| `ui-e2e › src/mobile-sidebar.spec.ts > starts a new chat with the composer focused and renames in place from the chat’s Options (OP53)` | 68 | 2026-12-08 | 2026-12-15 |
| `ui-e2e › src/chat-questions.spec.ts > adopts the recommendation when nobody answers and delivers a late answer as a message` | 208 | 2026-12-09 | 2026-12-16 |
| `ui-e2e › src/page-shell-consistency.spec.ts > mobile Preview at 320×720 (HDR-12) > should put a 52px bar with Back to the project over the stage, with Export in the Workbench` | 162 | 2026-12-09 | 2026-12-16 |
| `ui-e2e › src/page-shell-consistency.spec.ts > mobile Preview at 390×844 (HDR-12) > should put a 52px bar with Back to the project over the stage, with Export in the Workbench` | 162 | 2026-12-09 | 2026-12-16 |
| `ui-e2e › src/arrange-workbench.spec.ts > accepts a current basedOn digest and exposes refused debug intent to the next turn` | 71 | 2026-12-09 | 2026-12-16 |
| `ui-e2e › src/dockview-tabs.spec.ts > keeps fixed fading tabs usable across visual and interaction states` | 161 | 2026-12-09 | 2026-12-16 |
| `ui-e2e › src/home-storage.spec.ts > Home storage when the handle database cannot be opened > says Update Tau, and offers no reset, while a newer Tau holds the database (D3)` | 101 | 2026-12-09 | 2026-12-16 |
| `ui-e2e › src/image-markup.spec.ts > image mark up > should dock the card under the picture on a phone and hide the zoom buttons` | 276 | 2026-12-09 | 2026-12-16 |
| `ui-e2e › src/image-markup.spec.ts > image mark up > should pin a comment, draw an arrow and move its tip, all in the record` | 224 | 2026-12-09 | 2026-12-16 |
| `ui-e2e › src/mobile-accessibility.spec.ts > phone project route accessibility (T6) > meets WCAG 2.2 AA in every interactive state at 320×640` | 137 | 2026-12-09 | 2026-12-16 |
| `ui-e2e › src/mobile-accessibility.spec.ts > phone project route accessibility (T6) > meets WCAG 2.2 AA in every interactive state at 390×844` | 137 | 2026-12-09 | 2026-12-16 |
| `ui-e2e › src/mobile-accessibility.spec.ts > phone project route keyboard-only completion (T6) > reaches and operates the grabber, All, a pane and the project sheet by keyboard at 320×640` | 137 | 2026-12-09 | 2026-12-16 |
| `ui-e2e › src/mobile-accessibility.spec.ts > phone project route keyboard-only completion (T6) > reaches and operates the grabber, All, a pane and the project sheet by keyboard at 390×844` | 137 | 2026-12-09 | 2026-12-16 |
| `ui-e2e › src/mobile-composer.spec.ts > rests as + / microphone / Send and unfolds to + → model pill → microphone → Send` | 102 | 2026-12-09 | 2026-12-16 |
| `ui-e2e › src/mobile-keyboard.spec.ts > keeps a picker drawer search above the keyboard` | 123 | 2026-12-09 | 2026-12-16 |
| `ui-e2e › src/mobile-keyboard.spec.ts > keeps the chat composer whole above the keyboard (Safari pans: false)` | 123 | 2026-12-09 | 2026-12-16 |
| `ui-e2e › src/mobile-keyboard.spec.ts > keeps the chat composer whole above the keyboard (Safari pans: true)` | 123 | 2026-12-09 | 2026-12-16 |
| `ui-e2e › src/mobile-keyboard.spec.ts > keeps the details fields above the keyboard, scrolling a low one into view` | 123 | 2026-12-09 | 2026-12-16 |
| `ui-e2e › src/mobile-keyboard.spec.ts > keeps the file filter above the keyboard` | 123 | 2026-12-09 | 2026-12-16 |
| `ui-e2e › src/mobile-panes.spec.ts > holds Parameters, Files, History and Kinematics at half at 320×640, their header strips dragging the sheet` | 122 | 2026-12-09 | 2026-12-16 |
| `ui-e2e › src/mobile-panes.spec.ts > opens every changed pane at 320×640 with no horizontal overflow and no target under 24px` | 127 | 2026-12-09 | 2026-12-16 |
| `ui-e2e › src/mobile-project-top-bar.spec.ts > names the branch only off main and says Switch to the branch as a fact, with the verb in the sheet at 320×640 (HDR-06)` | 158 | 2026-12-09 | 2026-12-16 |
| `ui-e2e › src/mobile-project-top-bar.spec.ts > names the branch only off main and says Switch to the branch as a fact, with the verb in the sheet at 390×844 (HDR-06)` | 158 | 2026-12-09 | 2026-12-16 |
| `ui-e2e › src/mobile-project-top-bar.spec.ts > says Conflict for a merge that waits on a decision, keeps three controls, and the sheet offers it at 320×640 (HDR-05, S7)` | 158 | 2026-12-09 | 2026-12-16 |
| `ui-e2e › src/mobile-project-top-bar.spec.ts > says Conflict for a merge that waits on a decision, keeps three controls, and the sheet offers it at 390×844 (HDR-05, S7)` | 158 | 2026-12-09 | 2026-12-16 |
| `ui-e2e › src/mobile-project-top-bar.spec.ts > says Couldn’t confirm the save when the store refuses a revision, and keeps where you are at 320×640 (HDR-05, S19)` | 123 | 2026-12-09 | 2026-12-16 |
| `ui-e2e › src/mobile-project-top-bar.spec.ts > says Couldn’t confirm the save when the store refuses a revision, and keeps where you are at 390×844 (HDR-05, S19)` | 123 | 2026-12-09 | 2026-12-16 |
| `ui-e2e › src/project-creation-location.spec.ts > project creation locations > mobile Location selection restores focus to the editor and creates on disk` | 293 | 2026-12-09 | 2026-12-16 |
| `ui-e2e › src/project-navigation.spec.ts > project and chat rows reveal their actions over a dissolving name` | 83 | 2026-12-09 | 2026-12-16 |
| `ui-e2e › src/sessions-liveness.spec.ts > a closed project keeps the app shell and reopens from its notice (W2, W3, W8) > closes the focused project to a notice inside the shell, and reopens from it` | 78 | 2026-12-09 | 2026-12-16 |
| `ui-e2e › src/sessions-liveness.spec.ts > liveness across navigation (S48(16), V21) > keeps two running projects live, settles one, and releases the other on manual Close` | 78 | 2026-12-09 | 2026-12-16 |
| `ui-e2e › src/sessions-liveness.spec.ts > the budget closes a project, and the row says why (S48(16), S48(18), P47) > names the memory-budget reason on the project the policy closed` | 78 | 2026-12-09 | 2026-12-16 |
| `ui-e2e › src/sessions-liveness.spec.ts > the budget closes a project, and the row says why (S48(16), S48(18), P47) > never adds more project kernels than the live-project budget` | 78 | 2026-12-09 | 2026-12-16 |
| `ui-e2e › src/workbench-pane-files.spec.ts > should share modern command search chrome across command, model, and mobile drawers, beside the + kernel view` | 172 | 2026-12-09 | 2026-12-16 |
| `ui-e2e › src/workbench-records.spec.ts > reloads authored records and preserves invalid and newer bytes` | 150 | 2026-12-09 | 2026-12-16 |
| `desktop-e2e › src/desktop-chat-reattach.spec.ts > host attachment regression harness, desktop rows > row 12: keeps a live tau serve run when the composer is switched to this computer` | 125 | 2026-12-09 | 2026-12-16 |
| `desktop-e2e › src/desktop-chat-reattach.spec.ts > host attachment regression harness, desktop rows > row 17: settles a run to R5 when its tau serve is killed, with no reload` | 125 | 2026-12-09 | 2026-12-16 |
| `desktop-e2e › src/desktop-mcp-fixture.spec.ts > serves the utility MCP endpoint to an agent it spawned` | 40 | 2026-12-09 | 2026-12-16 |
| `desktop-e2e › src/desktop-print-dry-run.spec.ts > prints the chat pyramid on the simulated X1C only after Start in the pane` | 42 | 2026-12-09 | 2026-12-16 |
| `desktop-e2e › src/desktop-print-dry-run.spec.ts > slices, previews and starts a person-initiated print on the simulated X1C` | 42 | 2026-12-09 | 2026-12-16 |
| `desktop-e2e › src/two-client.spec.ts > close and continue > should continue a desktop quit on a fresh browser with the same file, close revision and chat` | 89 | 2026-12-09 | 2026-12-16 |
| `desktop-e2e › src/two-client.spec.ts > close and continue > should continue a hidden browser tab on a desktop shell with the same file, close revision and chat` | 89 | 2026-12-09 | 2026-12-16 |
| `desktop-e2e › src/desktop-share-link-copy.spec.ts > desktop share links > should put a web-origin invitation link on the system clipboard` | 26 | 2026-12-09 | 2026-12-16 |
| `desktop-e2e › src/two-client.spec.ts > live and automatic > should apply nothing while a turn holds the files, and merge once the turn settles` | 26 | 2026-12-09 | 2026-12-16 |
| `desktop-e2e › src/two-client.spec.ts > live and automatic > should back up one project from the browser and open it live on the desktop` | 26 | 2026-12-09 | 2026-12-16 |
| `desktop-e2e › src/two-client.spec.ts > live and automatic > should converge two devices that changed different files` | 26 | 2026-12-09 | 2026-12-16 |
| `desktop-e2e › src/two-client.spec.ts > live and automatic > should merge disjoint keys of one parameter record cleanly` | 26 | 2026-12-09 | 2026-12-16 |
| `desktop-e2e › src/two-client.spec.ts > live and automatic > should refuse to undo past a decision with the merge sentence, writing nothing (D15)` | 26 | 2026-12-09 | 2026-12-16 |
| `desktop-e2e › src/two-client.spec.ts > live and automatic > should settle the desktop on the browser’s pushed head within 5 s, without a reload` | 26 | 2026-12-09 | 2026-12-16 |
| `desktop-e2e › src/two-client.spec.ts > live and automatic > should show a travelling decision on both devices and settle both when either decides (D14)` | 26 | 2026-12-09 | 2026-12-16 |
| `desktop-e2e › src/two-client.spec.ts > live and automatic > should undo only its own change after the other device minted on top (D15)` | 26 | 2026-12-09 | 2026-12-16 |
| `desktop-e2e › src/two-client.spec.ts > a git remote > should accept a local git http-backend address in Connect` | 25 | 2026-12-09 | 2026-12-16 |
| `desktop-e2e › src/two-client.spec.ts > a project on the browser client > should back up a project that was never published` | 25 | 2026-12-09 | 2026-12-16 |
| `desktop-e2e › src/two-client.spec.ts > a project on the browser client > should carry a restore on the browser to the desktop by fast-forward` | 25 | 2026-12-09 | 2026-12-16 |
| `desktop-e2e › src/two-client.spec.ts > a project on the browser client > should merge and render ordered replies from two divergent device logs` | 25 | 2026-12-09 | 2026-12-16 |
| `desktop-e2e › src/two-client.spec.ts > a project on the browser client > should name the refused files in the Sync region when a push is over the plan` | 25 | 2026-12-09 | 2026-12-16 |
| `desktop-e2e › src/two-client.spec.ts > a project on the browser client > should report a sync state in the Sync region once a remote is connected` | 25 | 2026-12-09 | 2026-12-16 |
| `desktop-e2e › src/two-client.spec.ts > a project on the browser client > should resolve a divergent branch with Keep mine` | 25 | 2026-12-09 | 2026-12-16 |
| `desktop-e2e › src/two-client.spec.ts > a project on the browser client > should resolve a divergent branch with Keep theirs` | 25 | 2026-12-09 | 2026-12-16 |
| `desktop-e2e › src/two-client.spec.ts > a project on the browser client > should round-trip 5 MiB STEP files on both clients without publishing exports or re-uploading LFS` | 25 | 2026-12-09 | 2026-12-16 |
| `desktop-e2e › src/two-client.spec.ts > a project on the browser client > should show a connected Tau Cloud remote in the Sync region` | 25 | 2026-12-09 | 2026-12-16 |
| `desktop-e2e › src/two-client.spec.ts > a terminal as the third client > should open the browser’s backed-up project in a terminal with tau clone` | 25 | 2026-12-09 | 2026-12-16 |
| `desktop-e2e › src/two-client.spec.ts > a terminal as the third client > should show a revision the terminal saved as arrived while a turn holds the browser’s files` | 25 | 2026-12-09 | 2026-12-16 |
| `desktop-e2e › src/two-client.spec.ts > backup by default and one library > should keep an opted-out project on this device across a reload` | 25 | 2026-12-09 | 2026-12-16 |
| `desktop-e2e › src/two-client.spec.ts > backup by default and one library > should list the browser’s project in the desktop library and open it under the same id` | 25 | 2026-12-09 | 2026-12-16 |
| `desktop-e2e › src/two-client.spec.ts > chat attachments across two clients > should carry an image and a PDF once and render them on the second device` | 25 | 2026-12-09 | 2026-12-16 |
| `desktop-e2e › src/two-client.spec.ts > close and continue > should say Not backed up while the API is unreachable and push the queued close head on reconnect` | 25 | 2026-12-09 | 2026-12-16 |
| `desktop-e2e › src/two-client.spec.ts > a project on the browser client > should open a system skill link as read-only on desktop` | 24 | 2026-12-09 | 2026-12-16 |
| `ui-e2e › src/pointer-cursor-preference.spec.ts > defaults actions to arrows and persists the pointer-cursor opt-in` | 21 | 2026-12-09 | 2026-12-16 |

</details>
