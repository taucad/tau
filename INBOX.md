# Flake inbox

Rendered by `.github/workflows/flake-ledger.yml` from `ledger.json` and the `quarantine.json` files on `main`, 2026-12-11T01:12:48.120Z. Do not edit: the next run rewrites it.

## Quarantined (16 of 20)

| Test | File | Owner issue | Class | Owner | Expires |
| --- | --- | --- | --- | --- | --- |
| `app/workers/seam.browser.test.ts > the seam on the browser leg > SC-S7: should forward a keyed command to the leader, and answer its re-send replayed` | `apps/ui/quarantine.json` | [taucad/tau-brain#353](https://github.com/taucad/tau-brain/issues/353) | unreproduced | rifont | 2026-12-14 (3 d) |
| `specs/framework-development.spec.ts > should render non-empty geometry through the framework development server` | `apps/react-e2e/quarantine.json` | [taucad/tau-brain#347](https://github.com/taucad/tau-brain/issues/347) | unreproduced | rifont | 2026-12-15 (4 d) |
| `src/revisions.release.test.ts > should refuse release when the pending queue cannot be written and keep the root usable` | `packages/host/quarantine.json` | [taucad/tau-brain#356](https://github.com/taucad/tau-brain/issues/356) | unreproduced | rifont | 2026-12-15 (4 d) |
| `src/revisions.feed.test.ts > the disk host’s change feed (E1) > should call an in-place write dirty after the file was replaced by rename` | `packages/host/quarantine.json` | [taucad/tau-brain#357](https://github.com/taucad/tau-brain/issues/357) | unreproduced | rifont | 2026-12-16 (5 d) |
| `src/commands/mcp.integration.test.ts > tau mcp with one thread per project > should stop every thread within the shutdown grace, even one running a model that never returns` | `apps/cli-e2e/quarantine.json` | [taucad/tau-brain#346](https://github.com/taucad/tau-brain/issues/346) | unreproduced | rifont | 2026-12-17 (6 d) |
| `src/service-worker-deploy.test.ts > the web app’s service worker across a deploy (PL7) > should render a route of a replaced build from the live deploy, then load the next page from it once named` | `apps/ui-e2e/quarantine.json` | [taucad/tau-brain#348](https://github.com/taucad/tau-brain/issues/348) | timing-budget | rifont | 2026-12-20 (9 d) |
| `src/project-open-first-paint.spec.ts > opens a project without a page-wide editor splash, a blank workspace, or CDN editor assets` | `apps/ui-e2e/quarantine.json` | [taucad/tau-brain#349](https://github.com/taucad/tau-brain/issues/349) | timing-budget | rifont | 2026-12-22 (11 d) |
| `e2e/viewer-page.hosts.test.ts > Add to chat on each route (VUI-3) > should hand model context every part added, in order, on a host that takes it` | `packages/agent-plugin/quarantine.json` | [taucad/tau-brain#354](https://github.com/taucad/tau-brain/issues/354) | timing-budget | rifont | 2026-12-23 (12 d) |
| `src/backend/node/provider.confinement.test.ts > NodeFsProvider confined to one child > should settle a watch whose served folder was deleted even when the kernel already dropped its native watch` | `packages/filesystem/quarantine.json` | [taucad/tau-brain#355](https://github.com/taucad/tau-brain/issues/355) | unreproduced | rifont | 2026-12-23 (12 d) |
| `src/daemon-agent-host.spec.ts > the served folder as the project (served-folder TS-3 to TS-5) > reattaches the read by itself after the daemon restarts, with no reload and the transcript kept` | `apps/ui-e2e/quarantine.json` | [taucad/tau-brain#351](https://github.com/taucad/tau-brain/issues/351) | unreproduced | rifont | 2026-12-23 (12 d) |
| `src/geometry-cache.key-hygiene.test.ts > geometry cache key hygiene > parameters keyed after the record resolves them > should serve an editor revert and the export after it with no build, on the ope…` | `packages/plugins/middleware/quarantine.json` | [taucad/tau-brain#360](https://github.com/taucad/tau-brain/issues/360) | unreproduced | rifont | 2026-12-23 (12 d) |
| `src/picovoxel-multi.spec.ts > renders PicoVoxel on the variant its isolation allows and exports the pinned exact STL and GLB` | `apps/ui-e2e/quarantine.json` | [taucad/tau-brain#350](https://github.com/taucad/tau-brain/issues/350) | unreproduced | rifont | 2026-12-23 (12 d) |
| `src/revisions.engine-gate.test.ts > engine gate on a disk host (I8) > should wait out an engine that cannot start, raise one state at the cap and clear it when git starts` | `packages/host/quarantine.json` | [taucad/tau-brain#359](https://github.com/taucad/tau-brain/issues/359) | unreproduced | rifont | 2026-12-23 (12 d) |
| `src/runtime-child-supervisor.test.ts > native workers brokered for a runtime child (D37, North Star S2) > launches from a store reached through a symbolic link, and still refuses a closure whose real…` | `packages/host/quarantine.json` | [taucad/tau-brain#358](https://github.com/taucad/tau-brain/issues/358) | unreproduced | rifont | 2026-12-23 (12 d) |
| `src/service-worker-deploy.test.ts > the web app’s service worker across a deploy (PL7) > should retire an installed worker with one deploy of the kill switch` | `apps/ui-e2e/quarantine.json` | [taucad/tau-brain#352](https://github.com/taucad/tau-brain/issues/352) | unreproduced | rifont | 2026-12-23 (12 d) |
| `src/native-git-port.transfer.test.ts > native LFS operation bounds > should cancel fetch without continuing the transfer or publishing a push ref` | `packages/revisions/quarantine.json` | [taucad/tau-brain#363](https://github.com/taucad/tau-brain/issues/363) | unreproduced | rifont | 2026-12-24 (13 d) |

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
| `cli-e2e › src/commands/mcp.integration.test.ts > tau mcp with one thread per project > should stop every thread within the shutdown grace, even one running a model that never returns` | 145 | 2026-12-09 | 2026-12-16 |

<details>
<summary>34 more fail only in non-gating shadow rows: they block nothing, and keep their row from promotion</summary>

| Test | First attempts failed running | Broken since | Deadline |
| --- | ---: | --- | --- |
| `ui-e2e › src/workbench-pane-files.spec.ts > should share modern command search chrome across command, model, kernel, and mobile drawers` | 43 | 2026-12-01 | 2026-12-08 (overdue) |
| `ui-e2e › src/mobile-composer.spec.ts > rests as + / microphone / Send and unfolds to the model selector → microphone → Send` | 131 | 2026-12-05 | 2026-12-12 |
| `ui-e2e › src/chat-todo-list.spec.ts > keeps the task list above the composer in step with update_todos` | 88 | 2026-12-07 | 2026-12-14 |
| `ui-e2e › src/chat-questions.spec.ts > adopts the recommendation when nobody answers and delivers a late answer as a message` | 210 | 2026-12-09 | 2026-12-16 |
| `ui-e2e › src/page-shell-consistency.spec.ts > mobile Preview at 320×720 (HDR-12) > should put a 52px bar with Back to the project over the stage, with Export in the Workbench` | 164 | 2026-12-09 | 2026-12-16 |
| `ui-e2e › src/page-shell-consistency.spec.ts > mobile Preview at 390×844 (HDR-12) > should put a 52px bar with Back to the project over the stage, with Export in the Workbench` | 164 | 2026-12-09 | 2026-12-16 |
| `ui-e2e › src/arrange-workbench.spec.ts > accepts a current basedOn digest and exposes refused debug intent to the next turn` | 73 | 2026-12-09 | 2026-12-16 |
| `ui-e2e › src/dockview-tabs.spec.ts > keeps fixed fading tabs usable across visual and interaction states` | 163 | 2026-12-09 | 2026-12-16 |
| `ui-e2e › src/home-storage.spec.ts > Home storage when the handle database cannot be opened > says Update Tau, and offers no reset, while a newer Tau holds the database (D3)` | 103 | 2026-12-09 | 2026-12-16 |
| `ui-e2e › src/image-markup.spec.ts > image mark up > should dock the card under the picture on a phone and hide the zoom buttons` | 278 | 2026-12-09 | 2026-12-16 |
| `ui-e2e › src/image-markup.spec.ts > image mark up > should pin a comment, draw an arrow and move its tip, all in the record` | 226 | 2026-12-09 | 2026-12-16 |
| `ui-e2e › src/mobile-keyboard.spec.ts > keeps a picker drawer search above the keyboard` | 125 | 2026-12-09 | 2026-12-16 |
| `ui-e2e › src/mobile-panes.spec.ts > opens every changed pane at 320×640 with no horizontal overflow and no target under 24px` | 129 | 2026-12-09 | 2026-12-16 |
| `ui-e2e › src/project-creation-location.spec.ts > project creation locations > mobile Location selection restores focus to the editor and creates on disk` | 295 | 2026-12-09 | 2026-12-16 |
| `ui-e2e › src/project-navigation.spec.ts > project and chat rows reveal their actions over a dissolving name` | 85 | 2026-12-09 | 2026-12-16 |
| `ui-e2e › src/sessions-liveness.spec.ts > a closed project keeps the app shell and reopens from its notice (W2, W3, W8) > closes the focused project to a notice inside the shell, and reopens from it` | 80 | 2026-12-09 | 2026-12-16 |
| `ui-e2e › src/sessions-liveness.spec.ts > liveness across navigation (S48(16), V21) > keeps two running projects live, settles one, and releases the other on manual Close` | 80 | 2026-12-09 | 2026-12-16 |
| `ui-e2e › src/sessions-liveness.spec.ts > the budget closes a project, and the row says why (S48(16), S48(18), P47) > names the memory-budget reason on the project the policy closed` | 80 | 2026-12-09 | 2026-12-16 |
| `ui-e2e › src/sessions-liveness.spec.ts > the budget closes a project, and the row says why (S48(16), S48(18), P47) > never adds more project kernels than the live-project budget` | 80 | 2026-12-09 | 2026-12-16 |
| `ui-e2e › src/workbench-pane-files.spec.ts > should share modern command search chrome across command, model, and mobile drawers, beside the + kernel view` | 174 | 2026-12-09 | 2026-12-16 |
| `ui-e2e › src/workbench-records.spec.ts > reloads authored records and preserves invalid and newer bytes` | 152 | 2026-12-09 | 2026-12-16 |
| `desktop-e2e › src/desktop-chat-reattach.spec.ts > host attachment regression harness, desktop rows > row 12: keeps a live tau serve run when the composer is switched to this computer` | 127 | 2026-12-09 | 2026-12-16 |
| `desktop-e2e › src/desktop-chat-reattach.spec.ts > host attachment regression harness, desktop rows > row 17: settles a run to R5 when its tau serve is killed, with no reload` | 127 | 2026-12-09 | 2026-12-16 |
| `desktop-e2e › src/desktop-mcp-fixture.spec.ts > serves the utility MCP endpoint to an agent it spawned` | 42 | 2026-12-09 | 2026-12-16 |
| `desktop-e2e › src/desktop-print-dry-run.spec.ts > prints the chat pyramid on the simulated X1C only after Start in the pane` | 44 | 2026-12-09 | 2026-12-16 |
| `desktop-e2e › src/desktop-print-dry-run.spec.ts > slices, previews and starts a person-initiated print on the simulated X1C` | 44 | 2026-12-09 | 2026-12-16 |
| `desktop-e2e › src/two-client.spec.ts > close and continue > should continue a desktop quit on a fresh browser with the same file, close revision and chat` | 91 | 2026-12-09 | 2026-12-16 |
| `desktop-e2e › src/two-client.spec.ts > close and continue > should continue a hidden browser tab on a desktop shell with the same file, close revision and chat` | 91 | 2026-12-09 | 2026-12-16 |
| `desktop-e2e › src/two-client.spec.ts > a git remote > should accept a local git http-backend address in Connect` | 27 | 2026-12-09 | 2026-12-16 |
| `desktop-e2e › src/two-client.spec.ts > backup by default and one library > should keep an opted-out project on this device across a reload` | 27 | 2026-12-09 | 2026-12-16 |
| `desktop-e2e › src/two-client.spec.ts > a project on the browser client > should open a system skill link as read-only on desktop` | 26 | 2026-12-09 | 2026-12-16 |
| `ui-e2e › src/mobile-shell.spec.ts > docks the chat drawer over the hidden nav with its composer on screen at every detent at 320×640` | 52 | 2026-12-11 | 2026-12-18 |
| `ui-e2e › src/mobile-shell.spec.ts > docks the chat drawer over the hidden nav with its composer on screen at every detent at 390×844` | 52 | 2026-12-11 | 2026-12-18 |
| `ui-e2e › src/mobile-shell.spec.ts > gives the sheet grabber a 44px target that covers no header control nor the viewer bar at 390×844` | 47 | 2026-12-11 | 2026-12-18 |

</details>
