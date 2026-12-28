# BRep hardware bench (Gate GH): run sheet

The operator's session for Gate GH of the BRep WGSL field rendering blueprint (work package W20). The bench runs GH-2
(the gate, in two runs) and H2 to H7 from the committed tables and GLBs in [`fixtures/`](fixtures/manifest.json),
declares its pass lines before the first measurement, and keeps one results file, saved after every row. The results
file holds the adapter's description, features and limits, fixture names, counts and times. It holds no geometry, table
bytes, paths or account data.

Run it in the same session as the field program's hardware runs (its `/__debug/field-bench` page, S-05 and S-11), on the
same machines, so that both programs' files describe the same drivers.

## Three rules for the operator

1. **Keep over 8 GB of disk free**, during the run too: below that the command does not start, and a run stops with
   everything saved.
2. **After a freeze, close the terminal; do not press Ctrl-C.** Ctrl-C says that the row under way was harmless, and the
   next run draws it again. Once the log says `the GPU device was lost (...); recorded`, the loss is saved and Ctrl-C is
   safe, also in the 15 s pause after it.
3. **Use `BREP_GH_RETRY=1` only last**, when all else is saved: it draws again the rows that crashed.

You may pull a new commit or update the browser between runs: what crashed or lost the device stays left out. Rows
measured before are in the old commit's file, though, so one verdict needs one commit and one browser.

## Before the session

- Check out the branch that carries this folder and run `pnpm install --frozen-lockfile` from the Tau root.
- Plug the machine into mains power. Close other GPU work: games, video calls, other browser tabs and screen recorders.
- Desktop and laptop classes: set the display to 2560 x 1440 or larger. The bench renders 2560 x 1440 offscreen on
  every desktop class, and the display rate sets H6's line.
- Name the device class before you start. The class sets the frame line, and the verdict is read per class. The command
  refuses to start without `BREP_GH_CLASS` (HC1 to HC4), and the page without a choice.
- Leave room: the command refuses to start with under 8 GB of disk free, or where the 2 GB of memory it may take would
  leave under 1 GB or 10% available (so 3.6 GB on a 16 GB machine). It warns under 15 GB of disk, under 25% of memory,
  or with swap over 80% full. It reads them again at every save and stops, with everything saved, under 8 GB of disk or
  under 1 GB or 10% of memory. `BREP_GH_FORCE=1` turns the refusals into warnings.
- Where the lines come from: measured on SwiftShader (2026-12-22, all processes, GPU memory included), the whole command
  peaks at 1.5 GB of memory and writes under 10 MB. A discrete GPU's or a driver's own memory is not in that figure.
  The disk line keeps a machine whose swap grows by all of the bench's memory above the 6 GB at which one went down.
- To stop a run, press Ctrl-C in its terminal: `pnpm`, Vitest and Chromium all end within seconds and the same command
  goes on later, from the row it was stopped in. How a row ended is saved before the bench waits for anything else, so a
  stop in the pause after a device loss, an error or the time limit does not have that row drawn again. A row stopped by hand twice is left out. Only Ctrl-C counts as a stop
  by hand. A closed terminal, a logout or a `kill` ends the run too, but a hung GPU can end a login session the same way,
  so the row under way then counts as one a crash ended (see "After a crash"). So does a reload of the page.
  Should `pnpm` or `nx` be killed outright instead, the run ends by itself at its next save.

| Class | Device                                                     | Frame line                             |
| ----- | ---------------------------------------------------------- | -------------------------------------- |
| HC1   | Desktop with a discrete GPU (Direct3D 12 or Vulkan)        | 16.7 ms                                |
| HC2   | Apple Silicon (Metal)                                      | 16.7 ms                                |
| HC3   | Integrated graphics                                        | 33 ms                                  |
| HC4   | Phone or tablet with WebGPU (optional)                     | 33 ms                                  |
| HC5   | Software adapter (SwiftShader, lavapipe): the dry run only | none: the mesh view (D25, recommended) |

The frame line applies to both GH-2 views. The governor line, which only FA reads, is 50 ms for every class.

## Commands

All commands run from the Tau root.

| What                                         | Command                                                                                    |
| -------------------------------------------- | ------------------------------------------------------------------------------------------ |
| The session on a Chromium machine (HC1-HC3)  | `BREP_GH_CLASS=HC1 pnpm nx run viewer:bench:brep-gh --output-style=stream` (set the class) |
| Go on after a stop, a crash or a budget      | the same command again: a row a crash ended is left out, not drawn first                   |
| Draw again what was left out                 | add `BREP_GH_RETRY=1` (or `?retry=1`): off unless asked, and it goes last                  |
| Newton on H3's fixtures too (rejected)       | add `BREP_GH_NEWTON=1` (or `?newton=1`): off unless asked, and it goes last                |
| The hierarchy trace too (rejected)           | add `BREP_GH_HIERARCHY=1` (or `?hierarchy=1`): off unless asked, and it goes last          |
| Another time budget                          | add `BREP_GH_BUDGET_MINUTES=10` (or `?budget=10` on the page); 20 by default               |
| The page for Safari, Firefox, Edge or phones | `pnpm nx run viewer:bench:brep-gh:page`, then open `http://localhost:5199/`                |
| The dry run on SwiftShader (proves the kit)  | `pnpm nx run viewer:bench:brep-gh:dry`                                                     |
| The bench's own checks only (seconds)        | `pnpm nx run viewer:bench:brep-gh:checks`                                                  |
| The recovery checks on SwiftShader (minutes) | `pnpm nx run viewer:bench:brep-gh:recovery`                                                |
| Rebuild the fixtures (see Fixtures below)    | `pnpm nx run viewer:bench:brep-gh:fixtures`                                                |
| One measurement only                         | add `BREP_GH_ONLY=GH2,H7` (or `?only=GH2,H7` on the page)                                  |
| Some fixtures only                           | add `BREP_GH_FIXTURES=hollow-box,ibeam` (or `?fixtures=...` on the page)                   |

- **Chromium command.** It launches Playwright's Chromium headless with `--enable-unsafe-webgpu` and keeps
  `out/reports/benchmarks/brep-gh/brep-gh-hardware-<class>-<commit>-p<protocol>-<digest>.json`. The digest covers the
  adapter, the browser, the drawing size and the measuring rules. `--output-style=stream` prints each row as it ends,
  after its step, the time spent and the budget. Every command first runs the bench's own
  checks (planted wrong pixels, CPU intersections, the verdict's reading), which take a second. If the results file says `"softwareAdapter": true` on a machine
  with a GPU, headless Chromium fell back to a software adapter: run again with `BREP_GH_HEADED=1`. To use another
  Chromium build (a Chrome with the machine's own GPU flags, or a container whose installed build differs from
  Playwright's pin), set `BREP_GH_CHROMIUM=<path to the executable>`; Playwright launches it in place of its own
  Chromium with the same channel and flags.
- **Page.** Choose the class, the `hardware` profile and the size (`desktop 2560 x 1440` on computers, `native` on
  phones and tablets), then press Run. Keep the tab in front until the page says Done; it then downloads the results
  file. It keeps the rows in the browser's storage as it goes, so after a reload Run goes on from there. WebGPU needs a secure context: on a phone, forward port 5199 over USB (Chrome: `chrome://inspect`, Port
  forwarding; Safari: Web Inspector over USB) and open `http://localhost:5199/` on the phone. The page has no Vitest
  around it: it lists the checks that do not pass (A1 to A4, `atan2`, A3) under the log; read them in the file too.
- **One file, any number of runs.** Rows are saved whole after each one (temporary file, `fsync`, rename). A run of the
  same commit, adapter, browser and protocol goes on in the same file and skips what is finished, so stages run apart
  (`BREP_GH_ONLY=H3`, then the rest) end in one verdict. To measure again from nothing, move the file away, and the adapter's
  memory (below) with it. A changed working tree gets a file of its own.
- **After a crash.** The row a run ended in without a word (a crash, a power cut, a kill, a closed terminal) may be what
  took the machine down, in the retry pass too. The next run does not draw it: it leaves the row out (`crashed`), with
  everything else that draws its technique on its fixture (`blocked`), and goes on. That table then reads as open, and
  the verdict as incomplete. To settle it, run once more with `BREP_GH_RETRY=1` when all else is saved: those rows are
  drawn last.
- **The adapter's memory.** `brep-gh-memory-<digest>.json`, beside the results files (on the page, in the browser's
  storage), holds the rows that crashed or lost the device on this adapter, by fixture and technique. Every commit,
  browser version and class on that adapter reads it: the results file lists such a row with the commit and browser it
  ended in, and leaves out what draws its technique on its fixture. A crashed row drawn to its end with
  `BREP_GH_RETRY=1` leaves the memory. One that lost the device stays; to measure it again after a fix, on a new commit,
  move the memory file away. A stop by hand, an error or the time limit is not remembered beyond its results file.
- **A file of another bench version** is never read or changed. The command warns of each in the folder, since what
  crashed in it is not known to this run, and refuses to start where the file has this run's own name: move it away.
- **A WebGPU error** that nothing catches ends its row before the next frame and is written against the row it came in (`errors`). That row settles nothing
  (`gpu-error`, or no entry at all for H4, H6 and H7), the other rows stand, and the command fails once, in the run
  where it happened.
- **Where each row stands** is in the results file's `rows`, with the reason for one left out; the verdict's reasons list
  those too, whatever its outcome, and the command prints them at its end. `BREP_GH_RETRY=1` draws again every row in the middle group.

  | `rows[].state`                                                  | Drawn by the next run       |
  | --------------------------------------------------------------- | --------------------------- |
  | `new`, `stopped` (once)                                         | yes                         |
  | `stopped-twice`, `crashed`, `gpu-error`, `over-time`, `blocked` | only with `BREP_GH_RETRY=1` |
  | `done`, `device-lost`, and `blocked` behind a lost device       | never                       |

- **Both runs in one command.** GH-2 asks for two runs that both pass. The command does both, the second on a fresh
  device after H7, and the results file keeps them apart (`gate[].run`).
- **Run time.** Expect about 13 minutes on an M2 Pro (an estimate from the frame times of 2026-12-22, not a measured
  run) and longer on HC3 and HC4. The run stops at its budget, 20 minutes unless set, before the next row. The order is
  GH-2 run 1, H7, GH-2 run 2, H4, H6, H3, H2: what decides first. Inside GH-2, `wavy-vase` goes first, then the two
  tables that missed on 2026-12-22 (`step-planetary-gearbox`, `v8-engine`). The dry run takes longer than its budget on
  four shared cores: run it again, or set `BREP_GH_BUDGET_MINUTES=60`.

## How a row is taken

A hardware row is up to 20 warm-up frames and 200 measured ones. The GPU is shared with whatever else the machine does,
and a submission that holds it too long loses the device, so:

- **Climb.** A table row first draws one frame at 1/8 (twice: the first is warm-up), 1/4 and 1/2 of its sides and predicts the full one.
- **Bands.** A frame predicted over 250 ms is drawn as horizontal bands, one submission each, with a yield between
  them. The row says `method: bands` and `submissionsPerFrame`; its time is the sum over the bands. The vertex work and
  each pass's load and store repeat in every band, so the sum is at or above the time of the frame in one submission;
  `repeatedMilliseconds` is that part, from a submission of one row of pixels, and `p95LowerBound` leaves it out.
  Other rows say `method: whole-frame`, as every row was before protocol version 2. A frame that is mostly vertex work
  is never drawn in bands: they would only repeat it.
- **Predicted too long.** A frame predicted over 5 s in bands, or over 1 s where bands do not help, is not timed
  (`outcome: predicted-too-long`): the row holds the prediction and, as `p95LowerBound`, the measured time of the
  largest smaller frame.
- **Early stop.** After 12 measured frames, a row stops (`stopped-past-line`) once its p95 over 200 frames must end
  above 75 ms (1.5 times the governor line, the largest line) whatever the other frames take: the 11th largest time so
  far is that bound (`p95LowerBound`). `milliseconds` then covers the measured frames only (`frames` of
  `plannedFrames`). A row also stops after 30 s (`stopped-row-time`).
- **Rest.** The GPU rests 50 ms after each 250 ms of work and between rows. A GPU that rested may draw its next frame
  slower (lower clocks, cold caches). Above 12.5 ms a frame, more than one frame in 20 follows a rest, so p95 would be
  the rest's: at 16 ms and 10% slower after a rest it would read 17.6 ms, a false miss of the 16.7 ms line. So one frame
  is drawn untimed after each rest, and is in no statistic. `restEffect` (printed at the end too) says how much slower
  those frames were, whether the timed frame after them was back to the row's pace, and which rows would have missed
  their line with them counted, among GH-2's, H3's and H4's; `rests` gives the same a row.
- **Every frame is kept.** `samples` holds a row's frames in the order drawn, in hundredths of a millisecond on one
  line; `r` marks an untimed one.
- **Time limit.** Every frame of every stage, H7's and the workload's too, is predicted by the climb and left out over
  the bounds above, and no row starts another frame after 180 s. Such a row is `over-time`. An H4 cut, three timed frames
  in one row, reaches the limit from about 3.3 s a frame: its table then reads `not settled`, with the cut named, and a
  retry on the same machine will most likely end the same way.
- **Hung submission.** A submission the GPU does not answer in 10 s is a lost device: the bench destroys the device and
  goes on as below. The dry run waits 5 minutes, since a software adapter is slow and not hung.
- **Device loss.** The row says `device-lost`, `losses` names it, and the run goes on with a fresh device after 15 s, the loss saved first.
  The technique is not drawn again on that fixture in any stage or later run, on any commit (`blocked`; caps count as the same
  technique), whatever `BREP_GH_RETRY` says. After three losses the run stops; the same command goes on.

## Measurements

Each measurement names the decision it changes. The lines are written into the results file (`lines`) with their time
before the first measurement (`declaredAt`, then `measuredFrom`); `source` says who set the line: the charter, G2
ruling 19 or PA-4. To run one alone, add `BREP_GH_ONLY=<id>` to the session's command.

| Id  | Measures                                                                                                                                                                     | Fixtures                                                         | Line (results `lines`)                                                                                                                | Decision it changes                                                                 |
| --- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------- |
| GH2 | The gate: the shipped programs' frame, framed and at half the eye distance, twice, with the mesh frame beside it and the table's static cost                                 | Every committed table                                            | Framed: p95 within the class line at full size. Half distance: p95 within the class line at rung 0.71 or above. Both views, both runs | The default view, a table each, by a budget over the static cost (D39)              |
| H2  | Tile lists (16 px, binned in each frame) against proxies, both without a trim index, freeform faces as 16-cell grids; then against the shipped programs, for information     | H1's (L1-L6, L11, L12, the 7,597-face STEP table)                | Tiles' p95 below the proxies' on more than half of the fixtures                                                                       | The analytic technique for the class (D22, D37)                                     |
| H3  | Fixed grids (8, 16 and 32 cells a side) on freeform faces, framed at full size; the shipped grids' reading comes from GH2                                                    | L7-L9 (bottle, wavy-vase, helical-gear)                          | On every fixture, some grid within the class line                                                                                     | Whether FB is viable; the interacting plan                                          |
| H4  | The shipped programs with the crossing count and the cap resolve, grids included, against the same frame without caps and the mesh frame with caps; cap pixels at 1024 x 768 | S7's six cuts                                                    | A table each: the frame with caps within the class line on every cut                                                                  | Caps every frame, or only at rest, for that table (W42)                             |
| H5  | Creation time of the modules and pipelines, cold and cached; the adapter's limits                                                                                            | None                                                             | Cold creation at most 250 ms; storage buffers bind in the fragment stage                                                              | Whether warm-up may precede the first frame; storage buffers or data textures (W40) |
| H6  | A program-lane drag: X4's word program evaluated in 64-bit on the CPU, the changed words uploaded, one frame of the bench's proxies (not the shipped programs)               | X4's three models (hollow-box, ibeam, drinking-glass)            | p95 of evaluation + upload + frame at most one display interval; step p95 against the mesh path                                       | One sample a display frame during a drag, or throttled (W43); the default and FA    |
| H7  | The shipped programs' pixels: A1 interior id mismatches, A2 depth against a 64-bit CPU intersection, A4 pick; the `atan2` probe                                              | The ladder, two views each, at 1024 x 768 (L10 is not committed) | A1 = 0; A2 at most 0.05 mm, checked and never missed on every view; A4 = 0; `atan2` within 1e-6                                       | Blocks the class on a correctness failure, whatever the speed                       |

A3 (no shader module or pipeline created after start-up) is counted across the whole run
and written as `a3`. The Vitest command fails if A1, A2, A3, A4 or the `atan2` check fails, on a WebGPU error in this run, if H7 was selected and has
no rows or a short `atan2` probe, or if a view covers no pixel or checks no A2 sample.

- **A1 and A4** count a pixel as interior when no face id changes within one pixel of it in the kernel's mesh frame, so
  an isolated wrong pixel, a hole or a thin wrong line in the table frame counts. `s6InteriorMismatch` keeps S6's
  count (interior in both frames) for comparison. `interiorAttribution` reads each A1 pixel against the CPU's own
  intersections: `tableFrame` where the table frame is wrong, `meshDeviation` where the CPU confirms the table frame
  and the mesh departs from the exact faces by more than a pixel. A1 and A4 are strict on the table frame: every
  interior mismatch fails them unless the CPU gives it to the mesh's deviation, which is the mesh's error and is listed
  as a note (results `verdict.reasons`, the command's log and the page). `coincidentFaceTies` (two faces of the model hit within 0.05 mm of each other along the ray)
  are neither frame's error and are left out of A1 and A4.
- **A2** samples up to 512 interior pixels across the whole frame and intersects a ray with the face the table names,
  from the ray's origin. On an analytic face the ray is the pixel's own, and no value comes from the GPU. On a grid it
  is the ray through the drawn point, which the fragment writes out: a rasterizer moves a triangle's corners to its own
  sub-pixel positions, and that shift is not the grid's error. The distance along the ray never comes from the GPU.
  Since a misplaced grid would move that ray with it, `drawnPoint` reports how far the drawn point of every grid pixel
  projects from its pixel's centre (`maxOffsetPixels`), and H7 fails above 1/8 pixel: WebGPU adapters keep at least 4
  sub-pixel bits. Analytic faces keep the pixel's own ray and need no such check.
  `missed` counts pixels whose face the CPU does not hit at all. Pixels within one pixel of a depth jump inside one face
  (its own silhouette) are kept apart in `depth.silhouette` and do not fail A2.
- **The 0.01 mm surface line is not checked here.** That every drawn pixel of a Bézier set is within 0.01 mm of its
  surface, silhouettes included (PA-4 § 3), is the presenter's own test: "should draw every pixel of a Bézier set within
  0.01 mm of its surface" in `src/graphics/three/materials/brep-table-presenter.browser.test.ts`, run by
  `pnpm nx run viewer:verify-browser`. The bench checks 0.05 mm along the ray (A2).
- **The shipped programs** are the shader text, blocks, trim index and grid geometry of
  `src/graphics/three/materials/brep-table-*`, imported, in the bench's own G-buffer and shading passes. Three's
  lighting is not in the time. Rows are named `shipped+grids`.
- **H6 does not time the shipped programs.** Its artifacts write the bench's own word block, so the frame of a step is
  that of the bench's proxies, without a trim index (`technique` on each row). The shipped programs' frame is in the GH2
  rows; their rebuild of the trim index after an edit is timed nowhere here. H6 bounds neither.
- **H2's tile lists** are checked against the proxies' frame, pixel by pixel. The hierarchy trace is a technique of its
  own and is drawn only with `BREP_GH_HIERARCHY=1`; a tile whose list overflows still walks the hierarchy inside the
  tile program, as D37 has it.
- **`staticCost`** stands beside every gate row: curves in the fullest band of the trim index, faces, drawn faces and
  grid triangles. `tables` gathers each table's cost, times and standing: D39's budget is fitted from it.
- **`curveTests`** gives, a table each, the trim curves the shipped programs test a screen pixel in the framed view and
  at half the distance: the mean over the whole screen, background included, with the trim index, counted on the CPU
  over the analytic faces (not the grids). PA-4's line of 20 is the framed view's; the half-distance count has no line,
  since that view is judged by its time.
- **`workload`** says what each fixture asks of the analytic programs, counted on the CPU at full size: faces by kind,
  trim curves by type and in the largest face, proxy-box fragments a pixel (overdraw), the most trim curves one test a
  fragment reads a pixel, and the share of that in the ten costliest faces.

## Reading the results

- `verdict.outcome` reads the shipped programs' rows alone. An A3 count gives `invalid run`. H7 failing on what it measured gives FC whatever the speed; the reasons then still list every table's
  times. A table holds GH-2 when both views hold their line in both runs, and `tables` says how each stands.
  - Every table holds: the table view is the default for every measured table.
  - Some hold: the table view is the default for each table within a budget, which must admit none that misses (D39).
  - None holds: FA (mesh at rest, table for edits) when some governor rung keeps the framed view within 50 ms on every
    H1 fixture; else FB (table-driven patches) when some grid holds the class line on every H3 fixture; else FC (mesh
    only). FA carries the H6 edit comparison, which the kit settles only in its sufficient form (the step's p95 below
    the mesh path's upload-and-frame p95 on every H6 fixture, since the kernel's time is at least 0); a missing fixture
    makes it `incomplete`.
  - Something that decides was not measured (a stage not run, a lost device): `incomplete`, with what is open. FC is
    never read from a missing row.

  A software adapter gives `none`: its times decide nothing. The bench's verdict is a reading aid: the gate's decision
  is the architect's.

- Compare ratios within one file (table against mesh, hierarchy against proxy, grid against Newton), and only rows of
  one `method`. Absolute times
  from different machines are compared only class by class.
- `timing` is `timestamp-query` where the adapter offers GPU timestamps (beginning of the G-buffer pass to the end of
  the last pass) and `submitted-work-done` elsewhere (submit to `onSubmittedWorkDone`, which includes the queue).
- `skipped` lists what the kit does not measure and why, `rows` where each row stands; `sessions` lists the runs that filled the file.
- The mesh path's whole edit includes a kernel run, which the bench does not run: H6 compares only its GPU part
  (upload and frame), which is enough when the step is cheaper than that part.

## Fixtures

The committed fixtures (`fixtures/`, face table version 1, `tau.face-table/1`) come from one kernel build each, at
default parameters; `fixtures/manifest.json` records their provenance and hashes. `bench:brep-gh:fixtures` rebuilds
them into `out/artifacts/brep-gh-fixtures/` from the released fork that the Replicad plugin resolves (its native
face-table extractor writes `TFT0`); `brep-gh-tft0-reencode.browser.test.ts` maps those records to version 1 and
`@taucad/brep-table-core` normalises the frames, derives the boxes and writes and validates (strict) every table.
`BREP_GH_GENERATE_ONLY=hollow-box,bottle` narrows it. Two runs give the same SHA-256 for every file; copying a new set
over `fixtures/` is a reviewed change. Four tables differ from what that script wrote, in the `reversed` flag of planes
alone: `generator.planesReversed` in the manifest says how they were made, and that a current core and kernel do not
reproduce the set. X4's three artifacts are copied from X4, not generated. L10 (`bench-vise`)
stays out of the committed set for its size. Once the fork's extractor writes version 1 itself, the re-encode step is
dropped.

## After the session

Return each results file to the program's coordinator with the class and the machine's common name (for example
"HC2, a 14-inch laptop"). Do not add paths, user names or project data to the file.
