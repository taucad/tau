# Flake inbox

Rendered by `.github/workflows/flake-ledger.yml` from `ledger.json` and the `quarantine.json` files on `main`, 2027-01-02T10:41:01.698Z. Do not edit: the next run rewrites it.

## Quarantined (17 of 20)

| Test | File | Owner issue | Class | Owner | Expires |
| --- | --- | --- | --- | --- | --- |
| `src/project-open-first-paint.spec.ts > opens a project without a page-wide editor splash, a blank workspace, or CDN editor assets` | `apps/ui-e2e/quarantine.json` | [taucad/tau-brain#349](https://github.com/taucad/tau-brain/issues/349) | timing-budget | rifont | 2027-01-05 (3 d) |
| `src/apply-tree.test.ts > a cold open written from its listing (STO-25) > should keep a same-size edit someone made to a landed file when the store cannot be read to roll back (I5)` | `packages/revisions/quarantine.json` | [taucad/tau-brain#394](https://github.com/taucad/tau-brain/issues/394) | timing-budget | rifont | 2027-01-06 (4 d) |
| `src/apply-tree.test.ts > a deferred tree write (STO-25) > should replace a deferred file the checkout holds at another size, or at the same size with other bytes` | `packages/revisions/quarantine.json` | [taucad/tau-brain#391](https://github.com/taucad/tau-brain/issues/391) | timing-budget | rifont | 2027-01-06 (4 d) |
| `src/backend/node/provider.confinement.test.ts > NodeFsProvider confined to one child > should settle a watch whose served folder was deleted even when the kernel already dropped its native watch` | `packages/filesystem/quarantine.json` | [taucad/tau-brain#355](https://github.com/taucad/tau-brain/issues/355) | unreproduced | rifont | 2027-01-06 (4 d) |
| `src/daemon-agent-host.spec.ts > the served folder as the project (served-folder TS-3 to TS-5) > reattaches the read by itself after the daemon restarts, with no reload and the transcript kept` | `apps/ui-e2e/quarantine.json` | [taucad/tau-brain#351](https://github.com/taucad/tau-brain/issues/351) | unreproduced | rifont | 2027-01-06 (4 d) |
| `src/geometry-cache.key-hygiene.test.ts > geometry cache key hygiene > parameters keyed after the record resolves them > should serve an editor revert and the export after it with no build, on the ope…` | `packages/plugins/middleware/quarantine.json` | [taucad/tau-brain#360](https://github.com/taucad/tau-brain/issues/360) | unreproduced | rifont | 2027-01-06 (4 d) |
| `src/ops-undo.integration.test.ts > Undo through the tree (D15) > row 1b: an undo reads and writes by oid diff` | `packages/revisions/quarantine.json` | [taucad/tau-brain#392](https://github.com/taucad/tau-brain/issues/392) | unreproduced | rifont | 2027-01-06 (4 d) |
| `src/revisions.engine-gate.test.ts > engine gate on a disk host (I8) > should wait out an engine that cannot start, raise one state at the cap and clear it when git starts` | `packages/host/quarantine.json` | [taucad/tau-brain#359](https://github.com/taucad/tau-brain/issues/359) | unreproduced | rifont | 2027-01-06 (4 d) |
| `src/revisions.sync-telemetry.test.ts > the disk host sync attempt reporter follows the Node host consent (runtime observability PR-7) > should send no sync attempt while the host consent is unknown (…` | `packages/host/quarantine.json` | [taucad/tau-brain#393](https://github.com/taucad/tau-brain/issues/393) | unreproduced | rifont | 2027-01-06 (4 d) |
| `src/commands/mcp.integration.test.ts > tau mcp with one thread per project > should stop every thread within the shutdown grace, even one running a model that never returns` | `apps/cli-e2e/quarantine.json` | [taucad/tau-brain#346](https://github.com/taucad/tau-brain/issues/346) | unreproduced | rifont | 2027-01-08 (6 d) |
| `src/revision-effects.working-copy.test.ts > the person chooses for a held copy (OQ1, OQ19, W9) > should converge when two clients with separate locks take the first-open step at once (W9)` | `packages/revisions/quarantine.json` | [taucad/tau-brain#402](https://github.com/taucad/tau-brain/issues/402) | timing-budget | rifont | 2027-01-08 (6 d) |
| `e2e/viewer-page.hosts.test.ts > the viewer page from a text host > should carry Share, Export and the workbench toggle in the header of a narrow tab, and no host actions in the bar` | `packages/agent-plugin/quarantine.json` | [taucad/tau-brain#371](https://github.com/taucad/tau-brain/issues/371) | unreproduced | rifont | 2027-01-11 (9 d) |
| `src/acp/run.integration.test.ts > the external agent run kind > cancels a turn through the run signal and records it, leaving the session up` | `packages/host/quarantine.json` | [taucad/tau-brain#374](https://github.com/taucad/tau-brain/issues/374) | timing-budget | rifont | 2027-01-11 (9 d) |
| `src/revisions.release.test.ts > should refuse release when the pending queue cannot be written and keep the root usable` | `packages/host/quarantine.json` | [taucad/tau-brain#356](https://github.com/taucad/tau-brain/issues/356) | unreproduced | rifont | 2027-01-12 (10 d) |
| `app/hooks/attachment-image.browser.test.ts > composer image conversion through the attachment worker > should start no worker for a canonical image, one for the first image to convert, and none once …` | `apps/ui/quarantine.json` | [taucad/tau-brain#610](https://github.com/taucad/tau-brain/issues/610) | unreproduced | rifont | 2027-01-13 (11 d) |
| `src/revisions.feed.test.ts > the disk host’s change feed (E1) > should call an in-place write dirty after the file was replaced by rename` | `packages/host/quarantine.json` | [taucad/tau-brain#357](https://github.com/taucad/tau-brain/issues/357) | unreproduced | rifont | 2027-01-13 (11 d) |
| `src/runtime-child-render.integration.test.ts > daemon runtime child per agent root (from source) > renders an export and a project STEP on send on its image runtime, beside the root runtime child (R9)` | `packages/host/quarantine.json` | [taucad/tau-brain#383](https://github.com/taucad/tau-brain/issues/383) | timing-budget | rifont | 2027-01-14 (12 d) |

## Not quarantined, waiting on a person

| Test | Why | Owner issue |
| --- | --- | --- |
| `desktop-terminal › src/terminal-concern.conformance.test.ts > terminal concern conformance > T04: Ctrl-Z stops the foreground job and fg resumes it (job control)` | in the never-quarantine set (formal model): it keeps gating (testing policy § 16.4) | none yet |
| `revisions › src/object-store/object-store.integrity.test.ts > a pack whose index is whole but whose bytes are not (W2 PR review) > heals a pack refused for a bad index when the same pack arrives agai…` | in the never-quarantine set (data integrity): it keeps gating (testing policy § 16.4) | none yet |
| `desktop-services-host › src/services-host.terminal.conformance.test.ts > desktop terminal conformance > T04: Ctrl-Z stops the foreground job and fg resumes it (job control)` | in the never-quarantine set (formal model): it keeps gating (testing policy § 16.4) | none yet |
| `revisions › src/revision-effects.memos.test.ts > a head the store could not answer for (X2 O2, fix round 1) > should ask again for a head whose listing failed` | the workspace holds 20 entries, the most it may: the quarantine debt is full | none yet |
| `viewer › src/graphics/svg/svg-viewer.test.tsx > SvgViewer electrical document (I4) > renders the picture and leaves the document absent for a 20 MiB block, with one warning` | the workspace holds 20 entries, the most it may: the quarantine debt is full | none yet |

## Broken, not flaky

A test whose first attempt failed in its last 20 executions running fails; the retry or a quarantine entry hides it. Fix it or delete it by the deadline (7 days); it is never quarantined as a flake.

| Test | First attempts failed running | Broken since | Deadline |
| --- | ---: | --- | --- |
| `ui-e2e › src/page-shell-consistency.spec.ts > mobile Preview at 320×720 (HDR-12) > should put a 52px bar with Back to the project over the stage, with Export in the Workbench` | 166 | 2026-12-09 | 2026-12-16 (overdue) |
| `ui-e2e › src/page-shell-consistency.spec.ts > mobile Preview at 390×844 (HDR-12) > should put a 52px bar with Back to the project over the stage, with Export in the Workbench` | 166 | 2026-12-09 | 2026-12-16 (overdue) |

<details>
<summary>147 more fail only in non-gating shadow rows: they block nothing, and keep their row from promotion</summary>

| Test | First attempts failed running | Broken since | Deadline |
| --- | ---: | --- | --- |
| `ui-e2e › src/chat-questions.spec.ts > adopts the recommendation when nobody answers and delivers a late answer as a message` | 252 | 2026-12-09 | 2026-12-16 (overdue) |
| `ui-e2e › src/arrange-workbench.spec.ts > accepts a current basedOn digest and exposes refused debug intent to the next turn` | 115 | 2026-12-09 | 2026-12-16 (overdue) |
| `ui-e2e › src/dockview-tabs.spec.ts > keeps fixed fading tabs usable across visual and interaction states` | 205 | 2026-12-09 | 2026-12-16 (overdue) |
| `ui-e2e › src/home-storage.spec.ts > Home storage when the handle database cannot be opened > says Update Tau, and offers no reset, while a newer Tau holds the database (D3)` | 145 | 2026-12-09 | 2026-12-16 (overdue) |
| `ui-e2e › src/image-markup.spec.ts > image mark up > should dock the card under the picture on a phone and hide the zoom buttons` | 320 | 2026-12-09 | 2026-12-16 (overdue) |
| `ui-e2e › src/image-markup.spec.ts > image mark up > should pin a comment, draw an arrow and move its tip, all in the record` | 268 | 2026-12-09 | 2026-12-16 (overdue) |
| `ui-e2e › src/mobile-keyboard.spec.ts > keeps a picker drawer search above the keyboard` | 167 | 2026-12-09 | 2026-12-16 (overdue) |
| `ui-e2e › src/project-creation-location.spec.ts > project creation locations > mobile Location selection restores focus to the editor and creates on disk` | 336 | 2026-12-09 | 2026-12-16 (overdue) |
| `ui-e2e › src/project-navigation.spec.ts > project and chat rows reveal their actions over a dissolving name` | 127 | 2026-12-09 | 2026-12-16 (overdue) |
| `ui-e2e › src/sessions-liveness.spec.ts > a closed project keeps the app shell and reopens from its notice (W2, W3, W8) > closes the focused project to a notice inside the shell, and reopens from it` | 122 | 2026-12-09 | 2026-12-16 (overdue) |
| `ui-e2e › src/sessions-liveness.spec.ts > liveness across navigation (S48(16), V21) > keeps two running projects live, settles one, and releases the other on manual Close` | 122 | 2026-12-09 | 2026-12-16 (overdue) |
| `ui-e2e › src/sessions-liveness.spec.ts > the budget closes a project, and the row says why (S48(16), S48(18), P47) > names the memory-budget reason on the project the policy closed` | 122 | 2026-12-09 | 2026-12-16 (overdue) |
| `ui-e2e › src/sessions-liveness.spec.ts > the budget closes a project, and the row says why (S48(16), S48(18), P47) > never adds more project kernels than the live-project budget` | 122 | 2026-12-09 | 2026-12-16 (overdue) |
| `ui-e2e › src/workbench-pane-files.spec.ts > should share modern command search chrome across command, model, and mobile drawers, beside the + kernel view` | 216 | 2026-12-09 | 2026-12-16 (overdue) |
| `ui-e2e › src/workbench-records.spec.ts > reloads authored records and preserves invalid and newer bytes` | 194 | 2026-12-09 | 2026-12-16 (overdue) |
| `desktop-e2e › src/desktop-chat-reattach.spec.ts > host attachment regression harness, desktop rows > row 12: keeps a live tau serve run when the composer is switched to this computer` | 169 | 2026-12-09 | 2026-12-16 (overdue) |
| `desktop-e2e › src/desktop-chat-reattach.spec.ts > host attachment regression harness, desktop rows > row 17: settles a run to R5 when its tau serve is killed, with no reload` | 169 | 2026-12-09 | 2026-12-16 (overdue) |
| `desktop-e2e › src/desktop-mcp-fixture.spec.ts > serves the utility MCP endpoint to an agent it spawned` | 84 | 2026-12-09 | 2026-12-16 (overdue) |
| `desktop-e2e › src/two-client.spec.ts > close and continue > should continue a desktop quit on a fresh browser with the same file, close revision and chat` | 133 | 2026-12-09 | 2026-12-16 (overdue) |
| `desktop-e2e › src/two-client.spec.ts > close and continue > should continue a hidden browser tab on a desktop shell with the same file, close revision and chat` | 133 | 2026-12-09 | 2026-12-16 (overdue) |
| `desktop-e2e › src/two-client.spec.ts > a git remote > should accept a local git http-backend address in Connect` | 69 | 2026-12-09 | 2026-12-16 (overdue) |
| `desktop-e2e › src/two-client.spec.ts > backup by default and one library > should keep an opted-out project on this device across a reload` | 69 | 2026-12-09 | 2026-12-16 (overdue) |
| `desktop-e2e › src/two-client.spec.ts > a project on the browser client > should open a system skill link as read-only on desktop` | 67 | 2026-12-09 | 2026-12-16 (overdue) |
| `ui-e2e › src/mobile-shell.spec.ts > gives the sheet grabber a 44px target that covers no header control nor the viewer bar at 390×844` | 89 | 2026-12-11 | 2026-12-18 (overdue) |
| `desktop-e2e › src/two-client-shared-folder.spec.ts > two clients on one shared folder > should converge Make a separate project chosen in one client in the other, with no second hold` | 328 | 2026-12-14 | 2026-12-21 (overdue) |
| `desktop-e2e › src/two-client-shared-folder.spec.ts > two clients on one shared folder > should hold the copy in both clients when each opens it, and sync it from neither` | 328 | 2026-12-14 | 2026-12-21 (overdue) |
| `desktop-e2e › src/two-client-shared-folder.spec.ts > two clients on one shared folder > should honour Keep in sync chosen in one client in the other` | 328 | 2026-12-14 | 2026-12-21 (overdue) |
| `ui-e2e › src/usage-offline.spec.ts > Offline usage contract > should keep the session and the usage payload out of CacheStorage` | 300 | 2026-12-15 | 2026-12-22 (overdue) |
| `ui-e2e › src/remote-host.spec.ts > remote host browser transport > renders through the production runtime host and both relayed WebSocket routes` | 66 | 2026-12-16 | 2026-12-23 (overdue) |
| `desktop-e2e › src/sync-refusals.spec.ts > a free-tier owner (W8) > should include 1 GB of Tau Cloud, connect, and read the figure on both clients after a reopen` | 44 | 2026-12-20 | 2026-12-27 (overdue) |
| `desktop-e2e › src/sync-refusals.spec.ts > a free-tier owner (W8) > should refuse a non-LFS push over the allowance on the wire and on the desktop as quota` | 44 | 2026-12-20 | 2026-12-27 (overdue) |
| `ui-e2e › src/chat-file-delivery.spec.ts > hands exported files over on a card that downloads, opens the model and opens the picture` | 44 | 2026-12-20 | 2026-12-27 (overdue) |
| `ui-e2e › src/editor-restyle-scope.spec.ts > should restyle only the subtree each editor interaction changes` | 44 | 2026-12-20 | 2026-12-27 (overdue) |
| `ui-e2e › src/mobile-shell.spec.ts > gives the sheet grabber a 44px target that covers no header control nor the viewer bar at 320×640` | 44 | 2026-12-20 | 2026-12-27 (overdue) |
| `ui-e2e › src/mobile-shell.spec.ts > keeps the chat drawer below a 59px top inset at every detent at 390×844` | 44 | 2026-12-20 | 2026-12-27 (overdue) |
| `ui-e2e › src/revision-ux-visual-matrix.spec.ts > keeps every revision surface usable across the closeout UX matrix` | 44 | 2026-12-20 | 2026-12-27 (overdue) |
| `viewer › src/graphics/three/empty-viewer.browser.test.tsx > should retain the webgpu empty scene through model transitions in dark mode` | 31 | 2026-12-21 | 2026-12-28 (overdue) |
| `viewer › src/graphics/three/empty-viewer.browser.test.tsx > should retain the webgpu empty scene through model transitions in light mode` | 31 | 2026-12-21 | 2026-12-28 (overdue) |
| `viewer › src/graphics/three/post-processing-antialias.browser.test.tsx > should isolate two 640 px node views through sibling resize and remount on node-webgl2` | 31 | 2026-12-21 | 2026-12-28 (overdue) |
| `viewer › src/graphics/three/post-processing-antialias.browser.test.tsx > should occlude grid and hidden outlines through actual stencil caps: node-webgl2 side -1 tone neutral width 128` | 31 | 2026-12-21 | 2026-12-28 (overdue) |
| `viewer › src/graphics/three/post-processing-antialias.browser.test.tsx > should occlude grid and hidden outlines through actual stencil caps: node-webgl2 side -1 tone none width 128` | 31 | 2026-12-21 | 2026-12-28 (overdue) |
| `viewer › src/graphics/three/post-processing-antialias.browser.test.tsx > should preserve nominal unlit stroke coverage across phases at DPR 1 color 0 width 256 line 0.5` | 31 | 2026-12-21 | 2026-12-28 (overdue) |
| `viewer › src/graphics/three/post-processing-antialias.browser.test.tsx > should preserve nominal unlit stroke coverage across phases at DPR 1 color 0 width 256 line 1` | 31 | 2026-12-21 | 2026-12-28 (overdue) |
| `viewer › src/graphics/three/post-processing-antialias.browser.test.tsx > should preserve nominal unlit stroke coverage across phases at DPR 1 color 0 width 256 line 1.5` | 31 | 2026-12-21 | 2026-12-28 (overdue) |
| `viewer › src/graphics/three/post-processing-antialias.browser.test.tsx > should preserve nominal unlit stroke coverage across phases at DPR 1 color 16766282 width 256 line 0.5` | 31 | 2026-12-21 | 2026-12-28 (overdue) |
| `viewer › src/graphics/three/post-processing-antialias.browser.test.tsx > should preserve nominal unlit stroke coverage across phases at DPR 1 color 16766282 width 256 line 1` | 31 | 2026-12-21 | 2026-12-28 (overdue) |
| `viewer › src/graphics/three/post-processing-antialias.browser.test.tsx > should preserve nominal unlit stroke coverage across phases at DPR 1 color 16766282 width 256 line 1.5` | 31 | 2026-12-21 | 2026-12-28 (overdue) |
| `viewer › src/graphics/three/post-processing-antialias.browser.test.tsx > should preserve nominal unlit stroke coverage across phases at DPR 1.5 color 0 width 256 line 1` | 31 | 2026-12-21 | 2026-12-28 (overdue) |
| `viewer › src/graphics/three/post-processing-antialias.browser.test.tsx > should preserve nominal unlit stroke coverage across phases at DPR 1.5 color 16766282 width 256 line 1` | 31 | 2026-12-21 | 2026-12-28 (overdue) |
| `viewer › src/graphics/three/post-processing-antialias.browser.test.tsx > should preserve nominal unlit stroke coverage across phases at DPR 2 color 0 width 256 line 1` | 31 | 2026-12-21 | 2026-12-28 (overdue) |
| `viewer › src/graphics/three/post-processing-antialias.browser.test.tsx > should preserve nominal unlit stroke coverage across phases at DPR 2 color 16766282 width 256 line 1` | 31 | 2026-12-21 | 2026-12-28 (overdue) |
| `viewer › src/graphics/three/transparent-surface-ao.browser.test.tsx > should leave blended surfaces out of ambient occlusion: node-webgl2` | 31 | 2026-12-21 | 2026-12-28 (overdue) |
| `ui-e2e › src/page-shell-consistency.spec.ts > mobile Preview at 320×720 (HDR-12) > should put a 52px bar with Back to the project over the stage, and the phone shell's bar below it` | 40 | 2026-12-22 | 2026-12-29 (overdue) |
| `ui-e2e › src/page-shell-consistency.spec.ts > mobile Preview at 390×844 (HDR-12) > should put a 52px bar with Back to the project over the stage, and the phone shell's bar below it` | 40 | 2026-12-22 | 2026-12-29 (overdue) |
| `viewer › src/parameters/parameter-marks.browser.test.tsx > parameter marks > should show an instant row its marker on hover and on focus, and a rebuilt row always` | 108 | 2026-12-25 | 2027-01-01 (overdue) |
| `desktop-e2e › src/desktop-arrange-workbench.spec.ts > opens a named view through the desktop utility MCP endpoint and renders its native card` | 34 | 2026-12-25 | 2027-01-01 (overdue) |
| `ui-e2e › src/editor-squircle-theme.spec.ts > should apply the shared squircle curve while preserving semantic circles` | 34 | 2026-12-25 | 2027-01-01 (overdue) |
| `ui-e2e › src/community-page.spec.ts > Community explorer > should give each card three tab stops: its link, the eye and Remix` | 30 | 2026-12-27 | 2027-01-03 |
| `ui-e2e › src/community-page.spec.ts > Community explorer > should keep the kernel and search in the URL across reload and Back` | 30 | 2026-12-27 | 2027-01-03 |
| `ui-e2e › src/community-page.spec.ts > Community explorer > should page the curated examples and restart a new filter at page one` | 30 | 2026-12-27 | 2027-01-03 |
| `ui-e2e › src/mobile-accessibility.spec.ts > phone project route accessibility (T6) > meets WCAG 2.2 AA in every interactive state at 320×640` | 30 | 2026-12-27 | 2027-01-03 |
| `ui-e2e › src/mobile-accessibility.spec.ts > phone project route accessibility (T6) > meets WCAG 2.2 AA in every interactive state at 390×844` | 30 | 2026-12-27 | 2027-01-03 |
| `ui-e2e › src/mobile-accessibility.spec.ts > phone project route keyboard-only completion (T6) > reaches and operates the grabber, All, a pane and the project sheet by keyboard at 320×640` | 30 | 2026-12-27 | 2027-01-03 |
| `ui-e2e › src/mobile-accessibility.spec.ts > phone project route keyboard-only completion (T6) > reaches and operates the grabber, All, a pane and the project sheet by keyboard at 390×844` | 30 | 2026-12-27 | 2027-01-03 |
| `ui-e2e › src/mobile-sidebar.spec.ts > dims the uncovered sidebar under a scrim, and Escape closes it with focus back on the trigger` | 30 | 2026-12-27 | 2027-01-03 |
| `ui-e2e › src/mobile-sidebar.spec.ts > follows a drag: from the page edge it opens, and a drag back on the strip closes it` | 30 | 2026-12-27 | 2027-01-03 |
| `ui-e2e › src/mobile-sidebar.spec.ts > jumps without motion under reduced motion` | 30 | 2026-12-27 | 2027-01-03 |
| `ui-e2e › src/mobile-sidebar.spec.ts > leads a project row with its chevron in the nav icons column and starts every name on the labels edge` | 30 | 2026-12-27 | 2027-01-03 |
| `ui-e2e › src/mobile-sidebar.spec.ts > lists local projects signed out, with sign-in reachable from the footer` | 30 | 2026-12-27 | 2027-01-03 |
| `ui-e2e › src/mobile-sidebar.spec.ts > opens a project row’s actions from ⋯ in a drawer and from a long press, with Move to Trash destructive` | 30 | 2026-12-27 | 2027-01-03 |
| `ui-e2e › src/mobile-sidebar.spec.ts > opens every sidebar menu in a drawer above the sheet on a real tap, and each Close leaves the sheet open` | 30 | 2026-12-27 | 2027-01-03 |
| `ui-e2e › src/mobile-sidebar.spec.ts > opens the Search sheet above the sidebar from its header, listing the recent projects (OP95)` | 30 | 2026-12-27 | 2027-01-03 |
| `ui-e2e › src/mobile-sidebar.spec.ts > paints a dialog opened from a sidebar drawer above the sheet: Account, then Cookie preferences` | 30 | 2026-12-27 | 2027-01-03 |
| `ui-e2e › src/mobile-sidebar.spec.ts > runs a drawer item on a real tap: Rename on a project row starts the rename` | 30 | 2026-12-27 | 2027-01-03 |
| `ui-e2e › src/mobile-sidebar.spec.ts > slides an open docked chat drawer with the page as one piece, and keeps it under the sidebar` | 30 | 2026-12-27 | 2027-01-03 |
| `ui-e2e › src/mobile-sidebar.spec.ts > slides the page 82% aside with an 18% strip, ends in the bottom bar, and closes from the strip at 320×640` | 30 | 2026-12-27 | 2027-01-03 |
| `ui-e2e › src/mobile-sidebar.spec.ts > slides the page 82% aside with an 18% strip, ends in the bottom bar, and closes from the strip at 375×812` | 30 | 2026-12-27 | 2027-01-03 |
| `ui-e2e › src/mobile-sidebar.spec.ts > slides the page 82% aside with an 18% strip, ends in the bottom bar, and closes from the strip at 390×844` | 30 | 2026-12-27 | 2027-01-03 |
| `ui-e2e › src/mobile-viewer-controls.spec.ts > opens one line of 36px viewer tools beside the toggle, with no fullscreen, at 390×844` | 30 | 2026-12-27 | 2027-01-03 |
| `ui-e2e › src/onboarding-accessibility.spec.ts > onboarding accessibility > meets axe on the editor with a tour tip open` | 30 | 2026-12-27 | 2027-01-03 |
| `ui-e2e › src/arrange-workbench.spec.ts > adopts a workbench edit when an inactive project page is reopened` | 28 | 2026-12-28 | 2027-01-04 |
| `ui-e2e › src/arrange-workbench.spec.ts > adopts another window’s arrangement at a different width without rewriting its bytes` | 28 | 2026-12-28 | 2027-01-04 |
| `ui-e2e › src/arrange-workbench.spec.ts > arranges review views and a report from the live root, then restores` | 28 | 2026-12-28 | 2027-01-04 |
| `ui-e2e › src/arrange-workbench.spec.ts > writes an arrangement to the live project root from a candidate chat` | 28 | 2026-12-28 | 2027-01-04 |
| `ui-e2e › src/arrange-workbench.spec.ts > writes entry settings, shows a new view without open, and refuses a stale basedOn without changing bytes` | 28 | 2026-12-28 | 2027-01-04 |
| `ui-e2e › src/measure-tool.spec.ts > resolves CAD occurrence minimum through the browser AP242 worker` | 28 | 2026-12-28 | 2027-01-04 |
| `ui-e2e › src/revision-sync-offline.spec.ts > shows independent GitHub connections and repository approval at desktop and mobile widths` | 29 | 2026-12-28 | 2027-01-04 |
| `ui-e2e › src/workbench-records.spec.ts > adopts a valid external WebAccess layout edit without a reload` | 28 | 2026-12-28 | 2027-01-04 |
| `ui-e2e › src/filesystem-projection-live.spec.ts > renders distinct held current-turn chunks and qualifies actual delivery without navigation` | 22 | 2026-12-30 | 2027-01-06 |
| `ui-e2e › src/filesystem-projection-live.spec.ts > replays physical nonwriter replacement in order and rewinds the admitted chat through its real gesture` | 22 | 2026-12-30 | 2027-01-06 |
| `ui-e2e › src/graphics-backend.spec.ts > Graphics backend regression guard > 0.1-degree webgl keeps nearby rear GLTF edges occluded behind the front slab` | 22 | 2026-12-30 | 2027-01-06 |
| `ui-e2e › src/graphics-backend.spec.ts > Graphics backend regression guard > 0.1-degree webgpu keeps nearby rear GLTF edges occluded behind the front slab` | 22 | 2026-12-30 | 2027-01-06 |
| `ui-e2e › src/graphics-backend.spec.ts > Graphics backend regression guard > 30-degree webgl keeps nearby rear GLTF edges occluded behind the front slab` | 22 | 2026-12-30 | 2027-01-06 |
| `ui-e2e › src/graphics-backend.spec.ts > Graphics backend regression guard > 30-degree webgpu keeps nearby rear GLTF edges occluded behind the front slab` | 22 | 2026-12-30 | 2027-01-06 |
| `ui-e2e › src/graphics-backend.spec.ts > Graphics backend regression guard > 60-degree webgl keeps nearby rear GLTF edges occluded behind the front slab` | 22 | 2026-12-30 | 2027-01-06 |
| `ui-e2e › src/graphics-backend.spec.ts > Graphics backend regression guard > 60-degree webgpu keeps nearby rear GLTF edges occluded behind the front slab` | 22 | 2026-12-30 | 2027-01-06 |
| `ui-e2e › src/graphics-backend.spec.ts > Graphics backend regression guard > 90-degree webgl keeps nearby rear GLTF edges occluded behind the front slab` | 22 | 2026-12-30 | 2027-01-06 |
| `ui-e2e › src/graphics-backend.spec.ts > Graphics backend regression guard > 90-degree webgpu keeps nearby rear GLTF edges occluded behind the front slab` | 22 | 2026-12-30 | 2027-01-06 |
| `ui-e2e › src/graphics-backend.spec.ts > Graphics backend regression guard > orthographic webgl keeps nearby rear GLTF edges occluded behind the front slab` | 22 | 2026-12-30 | 2027-01-06 |
| `ui-e2e › src/graphics-backend.spec.ts > Graphics backend regression guard > orthographic webgpu keeps nearby rear GLTF edges occluded behind the front slab` | 22 | 2026-12-30 | 2027-01-06 |
| `ui-e2e › src/headless-chat-image-capture.spec.ts > GLTF toolbar and @ actions use one annotated headless camera path` | 22 | 2026-12-30 | 2027-01-06 |
| `ui-e2e › src/model-pane.spec.ts > defers a cold part preview worker and resumes automatic previews after explicit rendering` | 22 | 2026-12-30 | 2027-01-06 |
| `ui-e2e › src/page-scroll-sweep.spec.ts > page scroll sweep > should reach the last control of an alert dialog at the floor` | 22 | 2026-12-30 | 2027-01-06 |
| `ui-e2e › src/page-scroll-sweep.spec.ts > page scroll sweep > should reach the last control of the Settings dialog at the floor` | 22 | 2026-12-30 | 2027-01-06 |
| `ui-e2e › src/page-scroll-sweep.spec.ts > page scroll sweep > wrapped /parts > should reach its last control by Tab and by scrolling at every short viewport` | 22 | 2026-12-30 | 2027-01-06 |
| `ui-e2e › src/page-scroll-sweep.spec.ts > page scroll sweep > wrapped /workflows > should reach its last control by Tab and by scrolling at every short viewport` | 22 | 2026-12-30 | 2027-01-06 |
| `ui-e2e › src/page-scroll-sweep.spec.ts > page scroll sweep > wrapperless /auth/sign-in > should reach its last control by Tab and by scrolling at every short viewport` | 22 | 2026-12-30 | 2027-01-06 |
| `ui-e2e › src/page-scroll-sweep.spec.ts > page scroll sweep > wrapperless /auth/sign-up > should reach its last control by Tab and by scrolling at every short viewport` | 22 | 2026-12-30 | 2027-01-06 |
| `ui-e2e › src/project-creation-location-unsupported.spec.ts > Playwright WebKit exposes Home-only creation with no location picker` | 22 | 2026-12-30 | 2027-01-06 |
| `ui-e2e › src/project-file-tree.spec.ts > project file tree > supports search, collapse, active delete, and deterministic import-shaped smoke` | 22 | 2026-12-30 | 2027-01-06 |
| `ui-e2e › src/project-open-render-count.spec.ts > should hold commits and renders to the first view of a warm reopen within their budget (U1, G7)` | 22 | 2026-12-30 | 2027-01-06 |
| `ui-e2e › src/settings-search.spec.ts > opens settings on a phone as a section list that steps into one section and back` | 22 | 2026-12-30 | 2027-01-06 |
| `ui-e2e › src/settings-search.spec.ts > supports keyboard search selection in the mobile dialog` | 22 | 2026-12-30 | 2027-01-06 |
| `ui-e2e › src/workspace-connection.spec.ts > large workspace connection > mints a copied marked folder without rebinding the connected original` | 22 | 2026-12-30 | 2027-01-06 |
| `ui-e2e › src/workspace-connection.spec.ts > large workspace connection > repairs verified historical aliases without modifying project files or an ambiguous duplicate` | 22 | 2026-12-30 | 2027-01-06 |
| `ui-e2e › src/workspace-connection.spec.ts > large workspace connection > revokes and restores a bound project in a second tab through root-change broadcasts` | 22 | 2026-12-30 | 2027-01-06 |
| `ui-e2e › src/mobile-navigation-state.spec.ts > keeps a pending question and both answers on screen at half and full at 390×844 (I5, WB-09, PN-CHAT-4)` | 21 | 2026-12-31 | 2027-01-07 |
| `ui-e2e › src/graphics-backend.spec.ts > Graphics backend regression guard > framed GLTF grid fade distinguishes near and far clipping controls on webgl` | 20 | 2027-01-01 | 2027-01-08 |
| `ui-e2e › src/graphics-backend.spec.ts > Graphics backend regression guard > framed GLTF grid fade distinguishes near and far clipping controls on webgpu` | 20 | 2027-01-01 | 2027-01-08 |
| `ui-e2e › src/graphics-backend.spec.ts > Graphics backend regression guard > framed GLTF keeps the complete radial grid fade for orthographic-above on webgl` | 20 | 2027-01-01 | 2027-01-08 |
| `ui-e2e › src/graphics-backend.spec.ts > Graphics backend regression guard > framed GLTF keeps the complete radial grid fade for orthographic-above on webgpu` | 20 | 2027-01-01 | 2027-01-08 |
| `ui-e2e › src/graphics-backend.spec.ts > Graphics backend regression guard > framed GLTF keeps the complete radial grid fade for orthographic-below on webgl` | 20 | 2027-01-01 | 2027-01-08 |
| `ui-e2e › src/graphics-backend.spec.ts > Graphics backend regression guard > framed GLTF keeps the complete radial grid fade for orthographic-below on webgpu` | 20 | 2027-01-01 | 2027-01-08 |
| `ui-e2e › src/graphics-backend.spec.ts > Graphics backend regression guard > framed GLTF keeps the complete radial grid fade for orthographic-shallow-above on webgl` | 20 | 2027-01-01 | 2027-01-08 |
| `ui-e2e › src/graphics-backend.spec.ts > Graphics backend regression guard > framed GLTF keeps the complete radial grid fade for orthographic-shallow-above on webgpu` | 20 | 2027-01-01 | 2027-01-08 |
| `ui-e2e › src/graphics-backend.spec.ts > Graphics backend regression guard > framed GLTF keeps the complete radial grid fade for orthographic-shallow-below on webgl` | 20 | 2027-01-01 | 2027-01-08 |
| `ui-e2e › src/graphics-backend.spec.ts > Graphics backend regression guard > framed GLTF keeps the complete radial grid fade for orthographic-shallow-below on webgpu` | 20 | 2027-01-01 | 2027-01-08 |
| `ui-e2e › src/graphics-backend.spec.ts > Graphics backend regression guard > framed GLTF keeps the complete radial grid fade for perspective-above on webgl` | 20 | 2027-01-01 | 2027-01-08 |
| `ui-e2e › src/graphics-backend.spec.ts > Graphics backend regression guard > framed GLTF keeps the complete radial grid fade for perspective-above on webgpu` | 20 | 2027-01-01 | 2027-01-08 |
| `ui-e2e › src/graphics-backend.spec.ts > Graphics backend regression guard > framed GLTF keeps the complete radial grid fade for perspective-below on webgl` | 20 | 2027-01-01 | 2027-01-08 |
| `ui-e2e › src/graphics-backend.spec.ts > Graphics backend regression guard > framed GLTF keeps the complete radial grid fade for perspective-below on webgpu` | 20 | 2027-01-01 | 2027-01-08 |
| `ui-e2e › src/mobile-visual-matrix.spec.ts > reselects same-file saved views through All after reload without changing their records` | 20 | 2027-01-01 | 2027-01-08 |
| `ui-e2e › src/picovoxel-kinematics.spec.ts > should play, pause and reset the shipped PicoVoxel stage without remeshing or accumulated pose drift` | 20 | 2027-01-01 | 2027-01-08 |
| `viewer › src/graphics/three/post-processing-antialias.browser.test.tsx > should keep contact AO smooth without erasing it: node-webgl2 DPR 1 FOV 0` | 20 | 2027-01-01 | 2027-01-08 |
| `viewer › src/graphics/three/post-processing-antialias.browser.test.tsx > should keep contact AO smooth without erasing it: node-webgl2 DPR 1 FOV 45` | 20 | 2027-01-01 | 2027-01-08 |
| `viewer › src/graphics/three/post-processing-antialias.browser.test.tsx > should keep contact AO smooth without erasing it: node-webgl2 DPR 2 FOV 0` | 20 | 2027-01-01 | 2027-01-08 |
| `viewer › src/graphics/three/post-processing-antialias.browser.test.tsx > should keep contact AO smooth without erasing it: node-webgl2 DPR 2 FOV 45` | 20 | 2027-01-01 | 2027-01-08 |
| `viewer › src/graphics/three/post-processing-antialias.browser.test.tsx > should keep contact AO smooth without erasing it: webgpu DPR 1 FOV 0` | 20 | 2027-01-01 | 2027-01-08 |
| `viewer › src/graphics/three/post-processing-antialias.browser.test.tsx > should keep contact AO smooth without erasing it: webgpu DPR 1 FOV 45` | 20 | 2027-01-01 | 2027-01-08 |
| `viewer › src/graphics/three/post-processing-antialias.browser.test.tsx > should keep contact AO smooth without erasing it: webgpu DPR 2 FOV 0` | 20 | 2027-01-01 | 2027-01-08 |
| `viewer › src/graphics/three/post-processing-antialias.browser.test.tsx > should keep contact AO smooth without erasing it: webgpu DPR 2 FOV 45` | 20 | 2027-01-01 | 2027-01-08 |
| `viewer › src/graphics/three/post-processing-antialias.browser.test.tsx > should occlude grid and hidden outlines through actual stencil caps: webgpu side -1 tone neutral width 128` | 20 | 2027-01-01 | 2027-01-08 |
| `viewer › src/graphics/three/post-processing-antialias.browser.test.tsx > should occlude grid and hidden outlines through actual stencil caps: webgpu side -1 tone none width 128` | 20 | 2027-01-01 | 2027-01-08 |
| `viewer › src/graphics/three/post-processing-antialias.browser.test.tsx > should retain scene and cap depth before later overlays: webgpu cap behind` | 20 | 2027-01-01 | 2027-01-08 |
| `viewer › src/graphics/three/post-processing-antialias.browser.test.tsx > should smooth shader edges in the final node-webgl2 image at width 256` | 20 | 2027-01-01 | 2027-01-08 |
| `viewer › src/graphics/three/post-processing-antialias.browser.test.tsx > should smooth shader edges in the final webgpu image at width 256` | 20 | 2027-01-01 | 2027-01-08 |
| `viewer › src/graphics/three/transparent-surface-ao.browser.test.tsx > should leave blended surfaces out of ambient occlusion: webgpu` | 20 | 2027-01-01 | 2027-01-08 |

</details>
