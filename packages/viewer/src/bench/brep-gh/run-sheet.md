# BRep hardware bench (Gate GH): run sheet

The operator's session for Gate GH of the BRep WGSL field rendering blueprint (work package W20). The bench runs H1 to H7
from the committed tables and GLBs in [`fixtures/`](fixtures/manifest.json), declares its pass lines before the first
measurement, and keeps one results file, saved after every row. The results file holds the adapter's description, features and limits,
fixture names, counts and times. It holds no geometry, table bytes, paths or account data.

Run it in the same session as the field program's hardware runs (its `/__debug/field-bench` page, S-05 and S-11), on the
same machines, so that both programs' files describe the same drivers.

## Before the session

- Check out the branch that carries this folder and run `pnpm install --frozen-lockfile` from the Tau root.
- Plug the machine into mains power. Close other GPU work: games, video calls, other browser tabs and screen recorders.
- Desktop and laptop classes: set the display to 2560 x 1440 or larger. The bench renders 2560 x 1440 offscreen on
  every desktop class, and the display rate sets H6's line.
- Name the device class before you start. The class sets H1's line, and the verdict is read per class. The command
  refuses to start without `BREP_GH_CLASS` (HC1 to HC4), and the page without a choice.
- Leave room: the command refuses to start with under 8 GB of disk free, or under 1 GB or 10% of memory available, and
  warns under 15 GB, under 25%, or with swap over 80% full. It reads them again at every save and stops, with
  everything saved, when one falls under its line. `BREP_GH_FORCE=1` turns the refusals into warnings.

| Class | Device                                                     | H1 line at full size                   |
| ----- | ---------------------------------------------------------- | -------------------------------------- |
| HC1   | Desktop with a discrete GPU (Direct3D 12 or Vulkan)        | 16.7 ms                                |
| HC2   | Apple Silicon (Metal)                                      | 16.7 ms                                |
| HC3   | Integrated graphics                                        | 33 ms                                  |
| HC4   | Phone or tablet with WebGPU (optional)                     | 33 ms                                  |
| HC5   | Software adapter (SwiftShader, lavapipe): the dry run only | none: the mesh view (D25, recommended) |

The governor line is 50 ms for every class.

## Commands

All commands run from the Tau root.

| What                                         | Command                                                                                    |
| -------------------------------------------- | ------------------------------------------------------------------------------------------ |
| The session on a Chromium machine (HC1-HC3)  | `BREP_GH_CLASS=HC1 pnpm nx run viewer:bench:brep-gh --output-style=stream` (set the class) |
| Go on after a stop, a crash or a budget      | the same command again                                                                     |
| Newton on H3's fixtures too (optional)       | add `BREP_GH_NEWTON=1`, best as a second run: it goes last                                 |
| Another time budget                          | add `BREP_GH_BUDGET_MINUTES=10` (or `?budget=10` on the page); 30 by default               |
| The page for Safari, Firefox, Edge or phones | `pnpm nx run viewer:bench:brep-gh:page`, then open `http://localhost:5199/`                |
| The dry run on SwiftShader (proves the kit)  | `pnpm nx run viewer:bench:brep-gh:dry`                                                     |
| The bench's own checks only (seconds)        | `pnpm nx run viewer:bench:brep-gh:checks`                                                  |
| The recovery checks on SwiftShader (minutes) | `pnpm nx run viewer:bench:brep-gh:recovery`                                                |
| Rebuild the fixtures (see Fixtures below)    | `pnpm nx run viewer:bench:brep-gh:fixtures`                                                |
| One measurement only                         | add `BREP_GH_ONLY=H5,H7` (or `?only=H5,H7` on the page)                                    |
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
  (`BREP_GH_ONLY=H3`, then the rest) end in one verdict. To measure again from nothing, move the file away. A changed
  working tree gets a file of its own. A row that two runs in turn ended in without a word (a crash, a power cut) is
  left out as `cut-off`.
- **Run time.** Expect about 15 minutes on an M2 Pro (an estimate from the frame times of 2026-12-22, not a measured
  run) and longer on HC3 and HC4. The run stops at its budget, 30 minutes unless set, before the next row. The order is
  H7, H1, H3, H6, H4, H2: what blocks or decides the verdict first. The dry run takes about 25 minutes
  on four shared cores (its two-frame rows run at 256 x 144).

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
- **Rest.** The GPU rests 50 ms after each 250 ms of work and between rows.
- **Device loss.** The row says `device-lost`, `losses` names it, and the run goes on with a fresh device after 15 s.
  The technique is not tried again on that fixture. After three losses the run stops; the same command goes on.

## Measurements

Each measurement names the decision it changes. The lines are written into the results file (`lines`) with their time
before the first measurement (`declaredAt`, then `measuredFrom`); `source` says whether the charter states the line or
the bench reasons it, and `status` marks the bench's own lines (H2, H4, H5) `pending architect confirmation`: such a
line decides nothing until the architect confirms or changes it.

| Id  | Measures                                                                                                                                         | Fixtures                                                                                       | Line (results `lines`)                                                                                        | Decision it changes                                                                   | Command                                                                  |
| --- | ------------------------------------------------------------------------------------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------- | ------------------------------------------------------------------------ |
| H1  | Frame time of the analytic proxy program (Newton on freeform faces), median and p95, against the mesh frame of the same build's GLB              | L1-L6, L11, L12 and S10's 7,597-face STEP table                                                | p95 at most the class line at full size; else some governor rung (0.71, 0.5, 0.35) at most 50 ms              | The default view for the class (D24, W44); FA when only the governor line holds       | `BREP_GH_CLASS=<class> BREP_GH_ONLY=H1 pnpm nx run viewer:bench:brep-gh` |
| H1s | The same frames by the technique that ships: the presenter's own WGSL, packing and grids, freeform faces as evaluated grids                      | As H1                                                                                          | As H1's two lines (reasoned); decides nothing until confirmed                                                 | Whether H1 should read the shipped technique                                          | with H1                                                                  |
| H2  | The same frames by the hierarchy trace (route B1: the table's own skip-list nodes, full-screen pass)                                             | As H1                                                                                          | Hierarchy p95 below proxy p95 on the same fixture and rung (reasoned)                                         | The analytic technique for each backend (D22)                                         | `... BREP_GH_ONLY=H2 ...`                                                |
| H2t | Tile lists (D37): 16 px lists binned by a compute pass in each frame, walked front to back                                                       | As H1                                                                                          | None (GH rules): its frames are H2's `tiles+newton` rows; `tiles` holds binning time, fill and ids against H2 | The frame-cost base for the class (D37, W45)                                          | `... BREP_GH_ONLY=H2 ...`                                                |
| H3  | Evaluated grids (8, 16 and 32 cells a side, unstitched) and the shipped grids on freeform faces, at each governor rung; then, optionally, Newton | L7-L9 (bottle, wavy-vase, helical-gear)                                                        | On every H3 fixture, some grid size at full size within the class line                                        | The freeform technique at rest and while interacting (D22, W41); whether FB is viable | `... BREP_GH_ONLY=H3 ...`                                                |
| H4  | The crossing-count pass and cap resolve, against the plain table frame and the mesh frame with caps; cap pixel agreement at 1024 x 768           | S7's six cuts                                                                                  | Table frame with caps p95 at most the class line (reasoned)                                                   | Caps every frame or only at rest (W42)                                                | `... BREP_GH_ONLY=H4 ...`                                                |
| H5  | Creation time of the 5 modules and 17 pipelines, cold (first device) and cached (second device); the adapter's limits                            | None                                                                                           | Cold creation at most 250 ms; storage buffers bind in the fragment stage (reasoned)                           | Whether warm-up may precede the first frame; storage buffers or data textures (W40)   | Always measured                                                          |
| H6  | A program-lane drag: X4's word program evaluated in 64-bit on the CPU, the changed words uploaded, one table frame                               | X4's three models (hollow-box, ibeam, drinking-glass)                                          | p95 of evaluation + upload + frame at most one display interval; step p95 against the mesh path               | One sample a display frame during a drag, or throttled (W43); the default and FA      | `... BREP_GH_ONLY=H6 ...`                                                |
| H7  | A1 interior id mismatches (mask from the mesh frame), A2 depth against a 64-bit CPU intersection from the ray's origin, A4 pick, `atan2`         | The ladder, two views each, at 1024 x 768 (L10 is not committed: see `fixtures/manifest.json`) | A1 = 0; A2 at most 0.05 mm, checked and never missed on every view; A4 = 0; `atan2` within 1e-6               | Blocks the class on a correctness failure, whatever the speed                         | `... BREP_GH_ONLY=H7 ...`                                                |

A3 (no shader module or pipeline created after start-up, no uncaptured WebGPU error) is counted across the whole run
and written as `a3`. The Vitest command fails if A1, A2, A3, A4 or the `atan2` check fails, if H7 was selected and has
no rows or a short `atan2` probe, or if a view covers no pixel or checks no A2 sample.

- **A1 and A4** count a pixel as interior when no face id changes within one pixel of it in the kernel's mesh frame, so
  an isolated wrong pixel, a hole or a thin wrong line in the table frame counts. `s6InteriorMismatch` keeps S6's
  count (interior in both frames) for comparison. `interiorAttribution` reads each A1 pixel against the CPU's own
  intersections: `tableFrame` where the table frame is wrong, `meshDeviation` where the CPU confirms the table frame
  and the mesh departs from the exact faces by more than a pixel. A1 and A4 are strict on the table frame: every
  interior mismatch fails them unless the CPU gives it to the mesh's deviation, which is the mesh's error and is listed
  as a note (results `verdict.reasons`, the command's log and the page). `knownA1Defects` in
  `brep-gh-run.browser.test.ts` names table defects with a known cause, each on one view and up to its recorded pixel
  count (hollow-box v1 and spur-gearbox v2: 1 pixel each, an `f32` trim test at an arc/line joint); such a defect is listed as a note, and one
  pixel more fails A1. `coincidentFaceTies` (two faces of the model hit within 0.05 mm of each other along the ray)
  are neither frame's error and are left out of A1 and A4.
- **A2** samples up to 512 interior pixels across the whole frame and intersects each pixel's ray with the face the
  table names, from the ray's origin: no value comes from the GPU. `missed` counts pixels whose face the CPU does not
  hit at all.

- **H1s** times the shader text, blocks and grid geometry of `src/graphics/three/materials/brep-table-*`, imported, in the
  bench's own G-buffer and shading passes. Three's lighting is not in the time. Rows are named `shipped+grids`, beside
  H1's declared `proxy+newton`.
- **`workload`** says what each H1 and H3 fixture asks of the analytic programs, counted on the CPU at full size: faces by
  kind, trim curves by type and in the largest face, proxy-box fragments a pixel (overdraw), the most trim curves one
  test a fragment reads a pixel, and the share of that in the ten costliest faces. `workload.shipped` holds the shipped
  draws and their ids against the mesh frame at 1024 x 768.

## Reading the results

- `verdict.outcome` reads Gate GH's criteria table in order. An uncaptured WebGPU error or an A3 count gives
  `invalid run`. A criterion that
  nothing measured settles (a stage not run, a lost device) gives `incomplete` with the fixtures it is open on, never a
  miss; `pending` lists the steps left. H7 failing gives FC whatever the speed. The table view is
  the default when H1's p95 at full size is within the class line on every analytic rung; FA (mesh at rest, table for
  edits) when some governor rung keeps it within 50 ms on every analytic rung. Both also need a program-lane step to
  cost no more than (default) or beat (FA) the mesh path's whole edit: the kit settles that only in its sufficient
  form (H6 step p95 at most, or below, the mesh path's upload-and-frame p95, since the kernel's time is at least 0) and
  otherwise labels the outcome `subject to the H6 edit comparison`. FB (table-driven patches) needs H1 to fail for
  exact intersection (neither line holds) and every H3 fixture to show a grid size within the class line at full size.
  FC (mesh only) otherwise. A software adapter gives `none`: its times decide nothing. The bench's verdict is a reading
  aid: the gate's decision is the architect's.
- Compare ratios within one file (table against mesh, hierarchy against proxy, grid against Newton), and only rows of
  one `method`. Absolute times
  from different machines are compared only class by class.
- `timing` is `timestamp-query` where the adapter offers GPU timestamps (beginning of the G-buffer pass to the end of
  the last pass) and `submitted-work-done` elsewhere (submit to `onSubmittedWorkDone`, which includes the queue).
- H1 is read from `proxy+newton`, its declared technique; the shipped technique's reading is one of the reasons.
- `skipped` lists what the bench leaves out and why; `sessions` lists the runs that filled the file.
- The mesh path's whole edit includes a kernel run, which the bench does not run: H6 compares only its GPU part
  (upload and frame), which is enough when the step is cheaper than that part.

## Fixtures

The committed fixtures (`fixtures/`, face table version 1, `tau.face-table/1`) come from one kernel build each, at
default parameters; `fixtures/manifest.json` records their provenance and hashes. `bench:brep-gh:fixtures` rebuilds
them into `out/artifacts/brep-gh-fixtures/` from the released fork that the Replicad plugin resolves (its native
face-table extractor writes `TFT0`); `brep-gh-tft0-reencode.browser.test.ts` maps those records to version 1 and
`@taucad/brep-table-core` normalises the frames, derives the boxes and writes and validates (strict) every table.
`BREP_GH_GENERATE_ONLY=hollow-box,bottle` narrows it. Two runs give the same SHA-256 for every file; copying a new set
over `fixtures/` is a reviewed change. X4's three artifacts are copied from X4, not generated. L10 (`bench-vise`)
stays out of the committed set for its size. Once the fork's extractor writes version 1 itself, the re-encode step is
dropped.

## After the session

Return each results file to the program's coordinator with the class and the machine's common name (for example
"HC2, a 14-inch laptop"). Do not add paths, user names or project data to the file.
