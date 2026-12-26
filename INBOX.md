# Flake inbox

Rendered by `.github/workflows/flake-ledger.yml` from `ledger.json` and the `quarantine.json` files on `main`, 2026-12-26T10:09:28.147Z. Do not edit: the next run rewrites it.

## Quarantined (17 of 20)

| Test | File | Owner issue | Class | Owner | Expires |
| --- | --- | --- | --- | --- | --- |
| `e2e/viewer-page.hosts.test.ts > the viewer page from a text host > should carry Share, Export and the workbench toggle in the header of a narrow tab, and no host actions in the bar` | `packages/agent-plugin/quarantine.json` | [taucad/tau-brain#371](https://github.com/taucad/tau-brain/issues/371) | unreproduced | rifont | 2026-12-28 (2 d) |
| `src/acp/run.integration.test.ts > the external agent run kind > cancels a turn through the run signal and records it, leaving the session up` | `packages/host/quarantine.json` | [taucad/tau-brain#374](https://github.com/taucad/tau-brain/issues/374) | timing-budget | rifont | 2026-12-28 (2 d) |
| `src/revisions.release.test.ts > should refuse release when the pending queue cannot be written and keep the root usable` | `packages/host/quarantine.json` | [taucad/tau-brain#356](https://github.com/taucad/tau-brain/issues/356) | timing-budget | rifont | 2026-12-29 (3 d) |
| `src/revisions.feed.test.ts > the disk host’s change feed (E1) > should call an in-place write dirty after the file was replaced by rename` | `packages/host/quarantine.json` | [taucad/tau-brain#357](https://github.com/taucad/tau-brain/issues/357) | unreproduced | rifont | 2026-12-30 (4 d) |
| `src/revision-effects.test.ts > opening before large objects arrive > fills a placeholder an ignored attributes file would untrack, as the capture and the look read it` | `packages/revisions/quarantine.json` | [taucad/tau-brain#385](https://github.com/taucad/tau-brain/issues/385) | unreproduced | rifont | 2026-12-31 (5 d) |
| `src/runtime-child-render.integration.test.ts > daemon runtime child per agent root (from source) > renders an export and a project STEP on send on its image runtime, beside the root runtime child (R9)` | `packages/host/quarantine.json` | [taucad/tau-brain#383](https://github.com/taucad/tau-brain/issues/383) | unreproduced | rifont | 2026-12-31 (5 d) |
| `src/project-open-first-paint.spec.ts > opens a project without a page-wide editor splash, a blank workspace, or CDN editor assets` | `apps/ui-e2e/quarantine.json` | [taucad/tau-brain#349](https://github.com/taucad/tau-brain/issues/349) | timing-budget | rifont | 2027-01-05 (10 d) |
| `src/apply-tree.test.ts > a cold open written from its listing (STO-25) > should keep a same-size edit someone made to a landed file when the store cannot be read to roll back (I5)` | `packages/revisions/quarantine.json` | [taucad/tau-brain#394](https://github.com/taucad/tau-brain/issues/394) | timing-budget | rifont | 2027-01-06 (11 d) |
| `src/apply-tree.test.ts > a deferred tree write (STO-25) > should replace a deferred file the checkout holds at another size, or at the same size with other bytes` | `packages/revisions/quarantine.json` | [taucad/tau-brain#391](https://github.com/taucad/tau-brain/issues/391) | timing-budget | rifont | 2027-01-06 (11 d) |
| `src/backend/node/provider.confinement.test.ts > NodeFsProvider confined to one child > should settle a watch whose served folder was deleted even when the kernel already dropped its native watch` | `packages/filesystem/quarantine.json` | [taucad/tau-brain#355](https://github.com/taucad/tau-brain/issues/355) | unreproduced | rifont | 2027-01-06 (11 d) |
| `src/daemon-agent-host.spec.ts > the served folder as the project (served-folder TS-3 to TS-5) > reattaches the read by itself after the daemon restarts, with no reload and the transcript kept` | `apps/ui-e2e/quarantine.json` | [taucad/tau-brain#351](https://github.com/taucad/tau-brain/issues/351) | unreproduced | rifont | 2027-01-06 (11 d) |
| `src/geometry-cache.key-hygiene.test.ts > geometry cache key hygiene > parameters keyed after the record resolves them > should serve an editor revert and the export after it with no build, on the ope…` | `packages/plugins/middleware/quarantine.json` | [taucad/tau-brain#360](https://github.com/taucad/tau-brain/issues/360) | unreproduced | rifont | 2027-01-06 (11 d) |
| `src/ops-undo.integration.test.ts > Undo through the tree (D15) > row 1b: an undo reads and writes by oid diff` | `packages/revisions/quarantine.json` | [taucad/tau-brain#392](https://github.com/taucad/tau-brain/issues/392) | unreproduced | rifont | 2027-01-06 (11 d) |
| `src/revisions.engine-gate.test.ts > engine gate on a disk host (I8) > should wait out an engine that cannot start, raise one state at the cap and clear it when git starts` | `packages/host/quarantine.json` | [taucad/tau-brain#359](https://github.com/taucad/tau-brain/issues/359) | unreproduced | rifont | 2027-01-06 (11 d) |
| `src/revisions.sync-telemetry.test.ts > the disk host sync attempt reporter follows the Node host consent (runtime observability PR-7) > should send no sync attempt while the host consent is unknown (…` | `packages/host/quarantine.json` | [taucad/tau-brain#393](https://github.com/taucad/tau-brain/issues/393) | unreproduced | rifont | 2027-01-06 (11 d) |
| `src/commands/mcp.integration.test.ts > tau mcp with one thread per project > should stop every thread within the shutdown grace, even one running a model that never returns` | `apps/cli-e2e/quarantine.json` | [taucad/tau-brain#346](https://github.com/taucad/tau-brain/issues/346) | unreproduced | rifont | 2027-01-08 (13 d) |
| `src/revision-effects.working-copy.test.ts > the person chooses for a held copy (OQ1, OQ19, W9) > should converge when two clients with separate locks take the first-open step at once (W9)` | `packages/revisions/quarantine.json` | [taucad/tau-brain#402](https://github.com/taucad/tau-brain/issues/402) | timing-budget | rifont | 2027-01-08 (13 d) |

## Not quarantined, waiting on a person

| Test | Why | Owner issue |
| --- | --- | --- |
| `revisions › src/object-store/object-store.integrity.test.ts > a pack whose index is whole but whose bytes are not (W2 PR review) > heals a pack refused for a bad index when the same pack arrives agai…` | in the never-quarantine set (data integrity): it keeps gating (testing policy § 16.4) | none yet |

## Broken, not flaky

A test whose first attempt failed in its last 20 executions running fails; the retry or a quarantine entry hides it. Fix it or delete it by the deadline (7 days); it is never quarantined as a flake.

| Test | First attempts failed running | Broken since | Deadline |
| --- | ---: | --- | --- |
| `ui-e2e › src/page-shell-consistency.spec.ts > mobile Preview at 320×720 (HDR-12) > should put a 52px bar with Back to the project over the stage, with Export in the Workbench` | 166 | 2026-12-09 | 2026-12-16 (overdue) |
| `ui-e2e › src/page-shell-consistency.spec.ts > mobile Preview at 390×844 (HDR-12) > should put a 52px bar with Back to the project over the stage, with Export in the Workbench` | 166 | 2026-12-09 | 2026-12-16 (overdue) |

<details>
<summary>59 more fail only in non-gating shadow rows: they block nothing, and keep their row from promotion</summary>

| Test | First attempts failed running | Broken since | Deadline |
| --- | ---: | --- | --- |
| `ui-e2e › src/chat-questions.spec.ts > adopts the recommendation when nobody answers and delivers a late answer as a message` | 238 | 2026-12-09 | 2026-12-16 (overdue) |
| `ui-e2e › src/arrange-workbench.spec.ts > accepts a current basedOn digest and exposes refused debug intent to the next turn` | 101 | 2026-12-09 | 2026-12-16 (overdue) |
| `ui-e2e › src/dockview-tabs.spec.ts > keeps fixed fading tabs usable across visual and interaction states` | 191 | 2026-12-09 | 2026-12-16 (overdue) |
| `ui-e2e › src/home-storage.spec.ts > Home storage when the handle database cannot be opened > says Update Tau, and offers no reset, while a newer Tau holds the database (D3)` | 131 | 2026-12-09 | 2026-12-16 (overdue) |
| `ui-e2e › src/image-markup.spec.ts > image mark up > should dock the card under the picture on a phone and hide the zoom buttons` | 306 | 2026-12-09 | 2026-12-16 (overdue) |
| `ui-e2e › src/image-markup.spec.ts > image mark up > should pin a comment, draw an arrow and move its tip, all in the record` | 254 | 2026-12-09 | 2026-12-16 (overdue) |
| `ui-e2e › src/mobile-keyboard.spec.ts > keeps a picker drawer search above the keyboard` | 153 | 2026-12-09 | 2026-12-16 (overdue) |
| `ui-e2e › src/project-creation-location.spec.ts > project creation locations > mobile Location selection restores focus to the editor and creates on disk` | 322 | 2026-12-09 | 2026-12-16 (overdue) |
| `ui-e2e › src/project-navigation.spec.ts > project and chat rows reveal their actions over a dissolving name` | 113 | 2026-12-09 | 2026-12-16 (overdue) |
| `ui-e2e › src/sessions-liveness.spec.ts > a closed project keeps the app shell and reopens from its notice (W2, W3, W8) > closes the focused project to a notice inside the shell, and reopens from it` | 108 | 2026-12-09 | 2026-12-16 (overdue) |
| `ui-e2e › src/sessions-liveness.spec.ts > liveness across navigation (S48(16), V21) > keeps two running projects live, settles one, and releases the other on manual Close` | 108 | 2026-12-09 | 2026-12-16 (overdue) |
| `ui-e2e › src/sessions-liveness.spec.ts > the budget closes a project, and the row says why (S48(16), S48(18), P47) > names the memory-budget reason on the project the policy closed` | 108 | 2026-12-09 | 2026-12-16 (overdue) |
| `ui-e2e › src/sessions-liveness.spec.ts > the budget closes a project, and the row says why (S48(16), S48(18), P47) > never adds more project kernels than the live-project budget` | 108 | 2026-12-09 | 2026-12-16 (overdue) |
| `ui-e2e › src/workbench-pane-files.spec.ts > should share modern command search chrome across command, model, and mobile drawers, beside the + kernel view` | 202 | 2026-12-09 | 2026-12-16 (overdue) |
| `ui-e2e › src/workbench-records.spec.ts > reloads authored records and preserves invalid and newer bytes` | 180 | 2026-12-09 | 2026-12-16 (overdue) |
| `desktop-e2e › src/desktop-chat-reattach.spec.ts > host attachment regression harness, desktop rows > row 12: keeps a live tau serve run when the composer is switched to this computer` | 155 | 2026-12-09 | 2026-12-16 (overdue) |
| `desktop-e2e › src/desktop-chat-reattach.spec.ts > host attachment regression harness, desktop rows > row 17: settles a run to R5 when its tau serve is killed, with no reload` | 155 | 2026-12-09 | 2026-12-16 (overdue) |
| `desktop-e2e › src/desktop-mcp-fixture.spec.ts > serves the utility MCP endpoint to an agent it spawned` | 70 | 2026-12-09 | 2026-12-16 (overdue) |
| `desktop-e2e › src/two-client.spec.ts > close and continue > should continue a desktop quit on a fresh browser with the same file, close revision and chat` | 119 | 2026-12-09 | 2026-12-16 (overdue) |
| `desktop-e2e › src/two-client.spec.ts > close and continue > should continue a hidden browser tab on a desktop shell with the same file, close revision and chat` | 119 | 2026-12-09 | 2026-12-16 (overdue) |
| `desktop-e2e › src/two-client.spec.ts > a git remote > should accept a local git http-backend address in Connect` | 55 | 2026-12-09 | 2026-12-16 (overdue) |
| `desktop-e2e › src/two-client.spec.ts > backup by default and one library > should keep an opted-out project on this device across a reload` | 55 | 2026-12-09 | 2026-12-16 (overdue) |
| `desktop-e2e › src/two-client.spec.ts > a project on the browser client > should open a system skill link as read-only on desktop` | 53 | 2026-12-09 | 2026-12-16 (overdue) |
| `ui-e2e › src/mobile-shell.spec.ts > gives the sheet grabber a 44px target that covers no header control nor the viewer bar at 390×844` | 75 | 2026-12-11 | 2026-12-18 (overdue) |
| `desktop-e2e › src/two-client-shared-folder.spec.ts > two clients on one shared folder > should converge Make a separate project chosen in one client in the other, with no second hold` | 248 | 2026-12-14 | 2026-12-21 (overdue) |
| `desktop-e2e › src/two-client-shared-folder.spec.ts > two clients on one shared folder > should hold the copy in both clients when each opens it, and sync it from neither` | 248 | 2026-12-14 | 2026-12-21 (overdue) |
| `desktop-e2e › src/two-client-shared-folder.spec.ts > two clients on one shared folder > should honour Keep in sync chosen in one client in the other` | 248 | 2026-12-14 | 2026-12-21 (overdue) |
| `ui-e2e › src/usage-offline.spec.ts > Offline usage contract > should keep the session and the usage payload out of CacheStorage` | 221 | 2026-12-15 | 2026-12-22 (overdue) |
| `ui-e2e › src/remote-host.spec.ts > remote host browser transport > renders through the production runtime host and both relayed WebSocket routes` | 45 | 2026-12-16 | 2026-12-23 (overdue) |
| `desktop-e2e › src/sync-refusals.spec.ts > a free-tier owner (W8) > should include 1 GB of Tau Cloud, connect, and read the figure on both clients after a reopen` | 30 | 2026-12-20 | 2026-12-27 |
| `desktop-e2e › src/sync-refusals.spec.ts > a free-tier owner (W8) > should refuse a non-LFS push over the allowance on the wire and on the desktop as quota` | 30 | 2026-12-20 | 2026-12-27 |
| `ui-e2e › src/chat-file-delivery.spec.ts > hands exported files over on a card that downloads, opens the model and opens the picture` | 30 | 2026-12-20 | 2026-12-27 |
| `ui-e2e › src/editor-restyle-scope.spec.ts > should restyle only the subtree each editor interaction changes` | 30 | 2026-12-20 | 2026-12-27 |
| `ui-e2e › src/mobile-shell.spec.ts > gives the sheet grabber a 44px target that covers no header control nor the viewer bar at 320×640` | 30 | 2026-12-20 | 2026-12-27 |
| `ui-e2e › src/mobile-shell.spec.ts > keeps the chat drawer below a 59px top inset at every detent at 390×844` | 30 | 2026-12-20 | 2026-12-27 |
| `ui-e2e › src/revision-ux-visual-matrix.spec.ts > keeps every revision surface usable across the closeout UX matrix` | 30 | 2026-12-20 | 2026-12-27 |
| `viewer › src/graphics/three/empty-viewer.browser.test.tsx > should retain the webgpu empty scene through model transitions in dark mode` | 24 | 2026-12-21 | 2026-12-28 |
| `viewer › src/graphics/three/empty-viewer.browser.test.tsx > should retain the webgpu empty scene through model transitions in light mode` | 24 | 2026-12-21 | 2026-12-28 |
| `viewer › src/graphics/three/post-processing-antialias.browser.test.tsx > should isolate two 640 px node views through sibling resize and remount on node-webgl2` | 24 | 2026-12-21 | 2026-12-28 |
| `viewer › src/graphics/three/post-processing-antialias.browser.test.tsx > should occlude grid and hidden outlines through actual stencil caps: node-webgl2 side -1 tone neutral width 128` | 24 | 2026-12-21 | 2026-12-28 |
| `viewer › src/graphics/three/post-processing-antialias.browser.test.tsx > should occlude grid and hidden outlines through actual stencil caps: node-webgl2 side -1 tone none width 128` | 24 | 2026-12-21 | 2026-12-28 |
| `viewer › src/graphics/three/post-processing-antialias.browser.test.tsx > should preserve nominal unlit stroke coverage across phases at DPR 1 color 0 width 256 line 0.5` | 24 | 2026-12-21 | 2026-12-28 |
| `viewer › src/graphics/three/post-processing-antialias.browser.test.tsx > should preserve nominal unlit stroke coverage across phases at DPR 1 color 0 width 256 line 1` | 24 | 2026-12-21 | 2026-12-28 |
| `viewer › src/graphics/three/post-processing-antialias.browser.test.tsx > should preserve nominal unlit stroke coverage across phases at DPR 1 color 0 width 256 line 1.5` | 24 | 2026-12-21 | 2026-12-28 |
| `viewer › src/graphics/three/post-processing-antialias.browser.test.tsx > should preserve nominal unlit stroke coverage across phases at DPR 1 color 16766282 width 256 line 0.5` | 24 | 2026-12-21 | 2026-12-28 |
| `viewer › src/graphics/three/post-processing-antialias.browser.test.tsx > should preserve nominal unlit stroke coverage across phases at DPR 1 color 16766282 width 256 line 1` | 24 | 2026-12-21 | 2026-12-28 |
| `viewer › src/graphics/three/post-processing-antialias.browser.test.tsx > should preserve nominal unlit stroke coverage across phases at DPR 1 color 16766282 width 256 line 1.5` | 24 | 2026-12-21 | 2026-12-28 |
| `viewer › src/graphics/three/post-processing-antialias.browser.test.tsx > should preserve nominal unlit stroke coverage across phases at DPR 1.5 color 0 width 256 line 1` | 24 | 2026-12-21 | 2026-12-28 |
| `viewer › src/graphics/three/post-processing-antialias.browser.test.tsx > should preserve nominal unlit stroke coverage across phases at DPR 1.5 color 16766282 width 256 line 1` | 24 | 2026-12-21 | 2026-12-28 |
| `viewer › src/graphics/three/post-processing-antialias.browser.test.tsx > should preserve nominal unlit stroke coverage across phases at DPR 2 color 0 width 256 line 1` | 24 | 2026-12-21 | 2026-12-28 |
| `viewer › src/graphics/three/post-processing-antialias.browser.test.tsx > should preserve nominal unlit stroke coverage across phases at DPR 2 color 16766282 width 256 line 1` | 24 | 2026-12-21 | 2026-12-28 |
| `viewer › src/graphics/three/transparent-surface-ao.browser.test.tsx > should leave blended surfaces out of ambient occlusion: node-webgl2` | 24 | 2026-12-21 | 2026-12-28 |
| `ui-e2e › src/page-shell-consistency.spec.ts > mobile Preview at 320×720 (HDR-12) > should put a 52px bar with Back to the project over the stage, and the phone shell's bar below it` | 26 | 2026-12-22 | 2026-12-29 |
| `ui-e2e › src/page-shell-consistency.spec.ts > mobile Preview at 390×844 (HDR-12) > should put a 52px bar with Back to the project over the stage, and the phone shell's bar below it` | 26 | 2026-12-22 | 2026-12-29 |
| `viewer › src/parameters/parameter-marks.browser.test.tsx > parameter marks > should show an instant row its marker on hover and on focus, and a rebuilt row always` | 41 | 2026-12-25 | 2027-01-01 |
| `desktop-e2e › src/desktop-arrange-workbench.spec.ts > opens a named view through the desktop utility MCP endpoint and renders its native card` | 20 | 2026-12-25 | 2027-01-01 |
| `ui-e2e › src/editor-squircle-theme.spec.ts > should apply the shared squircle curve while preserving semantic circles` | 20 | 2026-12-25 | 2027-01-01 |
| `ui-e2e › src/service-worker-deploy.test.ts > the web app’s service worker across a deploy (PL7) > F7: should show WP4’s words for a chunk the update did not store, tag it not whole, and fill it once …` | 21 | 2026-12-26 | 2027-01-02 |
| `ui-e2e › src/service-worker.test.ts > the web app’s service worker on a built app (PL7) > F3: should store the rest of a batch the server cut in later batches, fetching no stored file again` | 21 | 2026-12-26 | 2027-01-02 |

</details>
