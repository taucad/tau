# Flake inbox

Rendered by `.github/workflows/flake-ledger.yml` from `ledger.json` and the `quarantine.json` files on `main`, 2026-12-22T01:01:11.719Z. Do not edit: the next run rewrites it.

## Quarantined (17 of 20)

| Test | File | Owner issue | Class | Owner | Expires |
| --- | --- | --- | --- | --- | --- |
| `e2e/viewer-page.hosts.test.ts > Add to chat on each route (VUI-3) > should hand model context every part added, in order, on a host that takes it` | `packages/agent-plugin/quarantine.json` | [taucad/tau-brain#354](https://github.com/taucad/tau-brain/issues/354) | timing-budget | rifont | 2026-12-23 (1 d) |
| `src/backend/node/provider.confinement.test.ts > NodeFsProvider confined to one child > should settle a watch whose served folder was deleted even when the kernel already dropped its native watch` | `packages/filesystem/quarantine.json` | [taucad/tau-brain#355](https://github.com/taucad/tau-brain/issues/355) | unreproduced | rifont | 2026-12-23 (1 d) |
| `src/daemon-agent-host.spec.ts > the served folder as the project (served-folder TS-3 to TS-5) > reattaches the read by itself after the daemon restarts, with no reload and the transcript kept` | `apps/ui-e2e/quarantine.json` | [taucad/tau-brain#351](https://github.com/taucad/tau-brain/issues/351) | unreproduced | rifont | 2026-12-23 (1 d) |
| `src/geometry-cache.key-hygiene.test.ts > geometry cache key hygiene > parameters keyed after the record resolves them > should serve an editor revert and the export after it with no build, on the ope…` | `packages/plugins/middleware/quarantine.json` | [taucad/tau-brain#360](https://github.com/taucad/tau-brain/issues/360) | unreproduced | rifont | 2026-12-23 (1 d) |
| `src/picovoxel-multi.spec.ts > renders PicoVoxel on the variant its isolation allows and exports the pinned exact STL and GLB` | `apps/ui-e2e/quarantine.json` | [taucad/tau-brain#350](https://github.com/taucad/tau-brain/issues/350) | unreproduced | rifont | 2026-12-23 (1 d) |
| `src/revisions.engine-gate.test.ts > engine gate on a disk host (I8) > should wait out an engine that cannot start, raise one state at the cap and clear it when git starts` | `packages/host/quarantine.json` | [taucad/tau-brain#359](https://github.com/taucad/tau-brain/issues/359) | unreproduced | rifont | 2026-12-23 (1 d) |
| `src/runtime-child-supervisor.test.ts > native workers brokered for a runtime child (D37, North Star S2) > launches from a store reached through a symbolic link, and still refuses a closure whose real…` | `packages/host/quarantine.json` | [taucad/tau-brain#358](https://github.com/taucad/tau-brain/issues/358) | unreproduced | rifont | 2026-12-23 (1 d) |
| `src/service-worker-deploy.test.ts > the web app’s service worker across a deploy (PL7) > should retire an installed worker with one deploy of the kill switch` | `apps/ui-e2e/quarantine.json` | [taucad/tau-brain#352](https://github.com/taucad/tau-brain/issues/352) | unreproduced | rifont | 2026-12-23 (1 d) |
| `src/native-git-port.transfer.test.ts > native LFS operation bounds > should cancel fetch without continuing the transfer or publishing a push ref` | `packages/revisions/quarantine.json` | [taucad/tau-brain#363](https://github.com/taucad/tau-brain/issues/363) | unreproduced | rifont | 2026-12-24 (2 d) |
| `app/workers/seam.browser.test.ts > the seam on the browser leg > SC-S7: should forward a keyed command to the leader, and answer its re-send replayed` | `apps/ui/quarantine.json` | [taucad/tau-brain#353](https://github.com/taucad/tau-brain/issues/353) | unreproduced | rifont | 2026-12-25 (3 d) |
| `e2e/viewer-page.hosts.test.ts > the viewer page from a text host > should carry Share, Export and the workbench toggle in the header of a narrow tab, and no host actions in the bar` | `packages/agent-plugin/quarantine.json` | [taucad/tau-brain#371](https://github.com/taucad/tau-brain/issues/371) | unreproduced | rifont | 2026-12-28 (6 d) |
| `src/acp/run.integration.test.ts > the external agent run kind > cancels a turn through the run signal and records it, leaving the session up` | `packages/host/quarantine.json` | [taucad/tau-brain#374](https://github.com/taucad/tau-brain/issues/374) | timing-budget | rifont | 2026-12-28 (6 d) |
| `src/revisions.release.test.ts > should refuse release when the pending queue cannot be written and keep the root usable` | `packages/host/quarantine.json` | [taucad/tau-brain#356](https://github.com/taucad/tau-brain/issues/356) | timing-budget | rifont | 2026-12-29 (7 d) |
| `src/revisions.feed.test.ts > the disk host’s change feed (E1) > should call an in-place write dirty after the file was replaced by rename` | `packages/host/quarantine.json` | [taucad/tau-brain#357](https://github.com/taucad/tau-brain/issues/357) | unreproduced | rifont | 2026-12-30 (8 d) |
| `src/revision-effects.test.ts > opening before large objects arrive > fills a placeholder an ignored attributes file would untrack, as the capture and the look read it` | `packages/revisions/quarantine.json` | [taucad/tau-brain#385](https://github.com/taucad/tau-brain/issues/385) | unreproduced | rifont | 2026-12-31 (9 d) |
| `src/runtime-child-render.integration.test.ts > daemon runtime child per agent root (from source) > renders an export and a project STEP on send on its image runtime, beside the root runtime child (R9)` | `packages/host/quarantine.json` | [taucad/tau-brain#383](https://github.com/taucad/tau-brain/issues/383) | unreproduced | rifont | 2026-12-31 (9 d) |
| `src/project-open-first-paint.spec.ts > opens a project without a page-wide editor splash, a blank workspace, or CDN editor assets` | `apps/ui-e2e/quarantine.json` | [taucad/tau-brain#349](https://github.com/taucad/tau-brain/issues/349) | timing-budget | rifont | 2027-01-05 (14 d) |

## Not quarantined, waiting on a person

| Test | Why | Owner issue |
| --- | --- | --- |
| `host › src/revisions.privacy.test.ts > no machine identity enters a commit > keeps the OS login name and environment addresses out of every object a native host writes` | in the never-quarantine set (security boundary): it keeps gating (testing policy § 16.4) | none yet |
| `revisions › src/apply-tree.test.ts > a deferred tree write (STO-25) > should replace a deferred file the checkout holds at another size, or at the same size with other bytes` | the workspace holds 20 entries, the most it may: the quarantine debt is full | none yet |
| `revisions › src/object-store/object-store.integrity.test.ts > a pack whose index is whole but whose bytes are not (W2 PR review) > heals a pack refused for a bad index when the same pack arrives agai…` | in the never-quarantine set (data integrity): it keeps gating (testing policy § 16.4) | none yet |
| `revisions › src/ops-undo.integration.test.ts > Undo through the tree (D15) > row 1b: an undo reads and writes by oid diff` | the workspace holds 20 entries, the most it may: the quarantine debt is full | none yet |
| `ui › app/components/select-alignment.browser.test.tsx > should align the shipping Who can open the link select at 320 px in dark` | the workspace holds 20 entries, the most it may: the quarantine debt is full | none yet |
| `host › src/acp/login.adapter-contract.integration.test.ts > the pinned codex adapter (@agentclientprotocol/codex-acp@1.7.0) > should offer a working sign-in command first for its local login shape` | the workspace holds 20 entries, the most it may: the quarantine debt is full | none yet |
| `revisions › src/apply-tree.test.ts > a cold open written from its listing (STO-25) > should keep a same-size edit someone made to a landed file when the store cannot be read to roll back (I5)` | the workspace holds 20 entries, the most it may: the quarantine debt is full | none yet |
| `revisions › src/revision-effects.working-copy.test.ts > a working copy beside its project > should keep a 'tau' remote saved under an earlier API address that names this project (W9 review H1)` | the workspace holds 20 entries, the most it may: the quarantine debt is full | none yet |
| `viewer › src/graphics/svg/svg-viewer.test.tsx > SvgViewer electrical document (I4) > renders the picture and leaves the document absent for a 20 MiB block, with one warning` | the workspace holds 20 entries, the most it may: the quarantine debt is full | none yet |

## Broken, not flaky

A test whose first attempt failed in its last 20 executions running fails; the retry or a quarantine entry hides it. Fix it or delete it by the deadline (7 days); it is never quarantined as a flake.

| Test | First attempts failed running | Broken since | Deadline |
| --- | ---: | --- | --- |
| `cli-e2e › src/commands/mcp.integration.test.ts > tau mcp with one thread per project > should stop every thread within the shutdown grace, even one running a model that never returns` | 325 | 2026-12-09 | 2026-12-16 (overdue) |

<details>
<summary>59 more fail only in non-gating shadow rows: they block nothing, and keep their row from promotion</summary>

| Test | First attempts failed running | Broken since | Deadline |
| --- | ---: | --- | --- |
| `ui-e2e › src/chat-questions.spec.ts > adopts the recommendation when nobody answers and delivers a late answer as a message` | 230 | 2026-12-09 | 2026-12-16 (overdue) |
| `ui-e2e › src/page-shell-consistency.spec.ts > mobile Preview at 320×720 (HDR-12) > should put a 52px bar with Back to the project over the stage, with Export in the Workbench` | 166 | 2026-12-09 | 2026-12-16 (overdue) |
| `ui-e2e › src/page-shell-consistency.spec.ts > mobile Preview at 390×844 (HDR-12) > should put a 52px bar with Back to the project over the stage, with Export in the Workbench` | 166 | 2026-12-09 | 2026-12-16 (overdue) |
| `ui-e2e › src/arrange-workbench.spec.ts > accepts a current basedOn digest and exposes refused debug intent to the next turn` | 93 | 2026-12-09 | 2026-12-16 (overdue) |
| `ui-e2e › src/dockview-tabs.spec.ts > keeps fixed fading tabs usable across visual and interaction states` | 183 | 2026-12-09 | 2026-12-16 (overdue) |
| `ui-e2e › src/home-storage.spec.ts > Home storage when the handle database cannot be opened > says Update Tau, and offers no reset, while a newer Tau holds the database (D3)` | 123 | 2026-12-09 | 2026-12-16 (overdue) |
| `ui-e2e › src/image-markup.spec.ts > image mark up > should dock the card under the picture on a phone and hide the zoom buttons` | 298 | 2026-12-09 | 2026-12-16 (overdue) |
| `ui-e2e › src/image-markup.spec.ts > image mark up > should pin a comment, draw an arrow and move its tip, all in the record` | 246 | 2026-12-09 | 2026-12-16 (overdue) |
| `ui-e2e › src/mobile-keyboard.spec.ts > keeps a picker drawer search above the keyboard` | 145 | 2026-12-09 | 2026-12-16 (overdue) |
| `ui-e2e › src/project-creation-location.spec.ts > project creation locations > mobile Location selection restores focus to the editor and creates on disk` | 314 | 2026-12-09 | 2026-12-16 (overdue) |
| `ui-e2e › src/project-navigation.spec.ts > project and chat rows reveal their actions over a dissolving name` | 105 | 2026-12-09 | 2026-12-16 (overdue) |
| `ui-e2e › src/sessions-liveness.spec.ts > a closed project keeps the app shell and reopens from its notice (W2, W3, W8) > closes the focused project to a notice inside the shell, and reopens from it` | 100 | 2026-12-09 | 2026-12-16 (overdue) |
| `ui-e2e › src/sessions-liveness.spec.ts > liveness across navigation (S48(16), V21) > keeps two running projects live, settles one, and releases the other on manual Close` | 100 | 2026-12-09 | 2026-12-16 (overdue) |
| `ui-e2e › src/sessions-liveness.spec.ts > the budget closes a project, and the row says why (S48(16), S48(18), P47) > names the memory-budget reason on the project the policy closed` | 100 | 2026-12-09 | 2026-12-16 (overdue) |
| `ui-e2e › src/sessions-liveness.spec.ts > the budget closes a project, and the row says why (S48(16), S48(18), P47) > never adds more project kernels than the live-project budget` | 100 | 2026-12-09 | 2026-12-16 (overdue) |
| `ui-e2e › src/workbench-pane-files.spec.ts > should share modern command search chrome across command, model, and mobile drawers, beside the + kernel view` | 194 | 2026-12-09 | 2026-12-16 (overdue) |
| `ui-e2e › src/workbench-records.spec.ts > reloads authored records and preserves invalid and newer bytes` | 172 | 2026-12-09 | 2026-12-16 (overdue) |
| `desktop-e2e › src/desktop-chat-reattach.spec.ts > host attachment regression harness, desktop rows > row 12: keeps a live tau serve run when the composer is switched to this computer` | 147 | 2026-12-09 | 2026-12-16 (overdue) |
| `desktop-e2e › src/desktop-chat-reattach.spec.ts > host attachment regression harness, desktop rows > row 17: settles a run to R5 when its tau serve is killed, with no reload` | 147 | 2026-12-09 | 2026-12-16 (overdue) |
| `desktop-e2e › src/desktop-mcp-fixture.spec.ts > serves the utility MCP endpoint to an agent it spawned` | 62 | 2026-12-09 | 2026-12-16 (overdue) |
| `desktop-e2e › src/two-client.spec.ts > close and continue > should continue a desktop quit on a fresh browser with the same file, close revision and chat` | 111 | 2026-12-09 | 2026-12-16 (overdue) |
| `desktop-e2e › src/two-client.spec.ts > close and continue > should continue a hidden browser tab on a desktop shell with the same file, close revision and chat` | 111 | 2026-12-09 | 2026-12-16 (overdue) |
| `desktop-e2e › src/two-client.spec.ts > a git remote > should accept a local git http-backend address in Connect` | 47 | 2026-12-09 | 2026-12-16 (overdue) |
| `desktop-e2e › src/two-client.spec.ts > backup by default and one library > should keep an opted-out project on this device across a reload` | 47 | 2026-12-09 | 2026-12-16 (overdue) |
| `desktop-e2e › src/two-client.spec.ts > a project on the browser client > should open a system skill link as read-only on desktop` | 45 | 2026-12-09 | 2026-12-16 (overdue) |
| `ui-e2e › src/mobile-shell.spec.ts > gives the sheet grabber a 44px target that covers no header control nor the viewer bar at 390×844` | 67 | 2026-12-11 | 2026-12-18 (overdue) |
| `desktop-e2e › src/two-client-shared-folder.spec.ts > two clients on one shared folder > should converge Make a separate project chosen in one client in the other, with no second hold` | 179 | 2026-12-14 | 2026-12-21 (overdue) |
| `desktop-e2e › src/two-client-shared-folder.spec.ts > two clients on one shared folder > should hold the copy in both clients when each opens it, and sync it from neither` | 179 | 2026-12-14 | 2026-12-21 (overdue) |
| `desktop-e2e › src/two-client-shared-folder.spec.ts > two clients on one shared folder > should honour Keep in sync chosen in one client in the other` | 179 | 2026-12-14 | 2026-12-21 (overdue) |
| `ui-e2e › src/usage-offline.spec.ts > Offline usage contract > should keep the session and the usage payload out of CacheStorage` | 152 | 2026-12-15 | 2026-12-22 |
| `ui-e2e › src/section-view-control-restyle.spec.ts > Section view controls > should draw the plane picker beside the view cube and add a plane from a tile in webgl` | 125 | 2026-12-16 | 2026-12-23 |
| `ui-e2e › src/section-view-control-restyle.spec.ts > Section view controls > should draw the plane picker beside the view cube and add a plane from a tile in webgpu` | 125 | 2026-12-16 | 2026-12-23 |
| `ui-e2e › src/section-view-control-restyle.spec.ts > Section view controls > should keep plane-arrow drags physical across render-frame retargeting in webgl` | 125 | 2026-12-16 | 2026-12-23 |
| `ui-e2e › src/section-view-control-restyle.spec.ts > Section view controls > should keep plane-arrow drags physical across render-frame retargeting in webgpu` | 125 | 2026-12-16 | 2026-12-23 |
| `ui-e2e › src/section-view-control-restyle.spec.ts > Section view controls > should keep React updates bounded during a sustained plane-arrow drag` | 125 | 2026-12-16 | 2026-12-23 |
| `ui-e2e › src/remote-host.spec.ts > remote host browser transport > renders through the production runtime host and both relayed WebSocket routes` | 33 | 2026-12-16 | 2026-12-23 |
| `desktop-e2e › src/sync-refusals.spec.ts > a free-tier owner (W8) > should include 1 GB of Tau Cloud, connect, and read the figure on both clients after a reopen` | 22 | 2026-12-20 | 2026-12-27 |
| `desktop-e2e › src/sync-refusals.spec.ts > a free-tier owner (W8) > should refuse a non-LFS push over the allowance on the wire and on the desktop as quota` | 22 | 2026-12-20 | 2026-12-27 |
| `ui-e2e › src/chat-file-delivery.spec.ts > hands exported files over on a card that downloads, opens the model and opens the picture` | 22 | 2026-12-20 | 2026-12-27 |
| `ui-e2e › src/editor-restyle-scope.spec.ts > should restyle only the subtree each editor interaction changes` | 22 | 2026-12-20 | 2026-12-27 |
| `ui-e2e › src/mobile-shell.spec.ts > gives the sheet grabber a 44px target that covers no header control nor the viewer bar at 320×640` | 22 | 2026-12-20 | 2026-12-27 |
| `ui-e2e › src/mobile-shell.spec.ts > keeps the chat drawer below a 59px top inset at every detent at 390×844` | 22 | 2026-12-20 | 2026-12-27 |
| `ui-e2e › src/revision-ux-visual-matrix.spec.ts > keeps every revision surface usable across the closeout UX matrix` | 22 | 2026-12-20 | 2026-12-27 |
| `viewer › src/graphics/three/empty-viewer.browser.test.tsx > should retain the webgpu empty scene through model transitions in dark mode` | 20 | 2026-12-21 | 2026-12-28 |
| `viewer › src/graphics/three/empty-viewer.browser.test.tsx > should retain the webgpu empty scene through model transitions in light mode` | 20 | 2026-12-21 | 2026-12-28 |
| `viewer › src/graphics/three/post-processing-antialias.browser.test.tsx > should isolate two 640 px node views through sibling resize and remount on node-webgl2` | 20 | 2026-12-21 | 2026-12-28 |
| `viewer › src/graphics/three/post-processing-antialias.browser.test.tsx > should occlude grid and hidden outlines through actual stencil caps: node-webgl2 side -1 tone neutral width 128` | 20 | 2026-12-21 | 2026-12-28 |
| `viewer › src/graphics/three/post-processing-antialias.browser.test.tsx > should occlude grid and hidden outlines through actual stencil caps: node-webgl2 side -1 tone none width 128` | 20 | 2026-12-21 | 2026-12-28 |
| `viewer › src/graphics/three/post-processing-antialias.browser.test.tsx > should preserve nominal unlit stroke coverage across phases at DPR 1 color 0 width 256 line 0.5` | 20 | 2026-12-21 | 2026-12-28 |
| `viewer › src/graphics/three/post-processing-antialias.browser.test.tsx > should preserve nominal unlit stroke coverage across phases at DPR 1 color 0 width 256 line 1` | 20 | 2026-12-21 | 2026-12-28 |
| `viewer › src/graphics/three/post-processing-antialias.browser.test.tsx > should preserve nominal unlit stroke coverage across phases at DPR 1 color 0 width 256 line 1.5` | 20 | 2026-12-21 | 2026-12-28 |
| `viewer › src/graphics/three/post-processing-antialias.browser.test.tsx > should preserve nominal unlit stroke coverage across phases at DPR 1 color 16766282 width 256 line 0.5` | 20 | 2026-12-21 | 2026-12-28 |
| `viewer › src/graphics/three/post-processing-antialias.browser.test.tsx > should preserve nominal unlit stroke coverage across phases at DPR 1 color 16766282 width 256 line 1` | 20 | 2026-12-21 | 2026-12-28 |
| `viewer › src/graphics/three/post-processing-antialias.browser.test.tsx > should preserve nominal unlit stroke coverage across phases at DPR 1 color 16766282 width 256 line 1.5` | 20 | 2026-12-21 | 2026-12-28 |
| `viewer › src/graphics/three/post-processing-antialias.browser.test.tsx > should preserve nominal unlit stroke coverage across phases at DPR 1.5 color 0 width 256 line 1` | 20 | 2026-12-21 | 2026-12-28 |
| `viewer › src/graphics/three/post-processing-antialias.browser.test.tsx > should preserve nominal unlit stroke coverage across phases at DPR 1.5 color 16766282 width 256 line 1` | 20 | 2026-12-21 | 2026-12-28 |
| `viewer › src/graphics/three/post-processing-antialias.browser.test.tsx > should preserve nominal unlit stroke coverage across phases at DPR 2 color 0 width 256 line 1` | 20 | 2026-12-21 | 2026-12-28 |
| `viewer › src/graphics/three/post-processing-antialias.browser.test.tsx > should preserve nominal unlit stroke coverage across phases at DPR 2 color 16766282 width 256 line 1` | 20 | 2026-12-21 | 2026-12-28 |
| `viewer › src/graphics/three/transparent-surface-ao.browser.test.tsx > should leave blended surfaces out of ambient occlusion: node-webgl2` | 20 | 2026-12-21 | 2026-12-28 |

</details>
