# BRep hardware bench (Gate GH): run sheet

The operator's session for Gate GH of the BRep WGSL field rendering blueprint (work package W20). The bench runs H1 to H7
from the committed tables and GLBs in [`fixtures/`](fixtures/manifest.json), declares its pass lines before the first
measurement, and writes one results file. The results file holds the adapter's description, features and limits,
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

| What                                         | Command                                                                     |
| -------------------------------------------- | --------------------------------------------------------------------------- |
| The session on a Chromium machine (HC1-HC3)  | `BREP_GH_CLASS=HC1 pnpm nx run viewer:bench:brep-gh` (set the class)        |
| The page for Safari, Firefox, Edge or phones | `pnpm nx run viewer:bench:brep-gh:page`, then open `http://localhost:5199/` |
| The dry run on SwiftShader (proves the kit)  | `pnpm nx run viewer:bench:brep-gh:dry`                                      |
| The bench's own checks only (seconds)        | `pnpm nx run viewer:bench:brep-gh:checks`                                   |
| Rebuild the fixtures (see Fixtures below)    | `pnpm nx run viewer:bench:brep-gh:fixtures`                                 |
| One measurement only                         | add `BREP_GH_ONLY=H5,H7` (or `?only=H5,H7` on the page)                     |
| Some fixtures only                           | add `BREP_GH_FIXTURES=hollow-box,ibeam` (or `?fixtures=...` on the page)    |

- **Chromium command.** It launches Playwright's Chromium headless with `--enable-unsafe-webgpu` and writes
  `out/reports/benchmarks/brep-gh/brep-gh-hardware-<class>-<time>.json`. Every command first runs the bench's own
  checks (planted wrong pixels, CPU intersections, the verdict's reading), which take a second. If the results file says `"softwareAdapter": true` on a machine
  with a GPU, headless Chromium fell back to a software adapter: run again with `BREP_GH_HEADED=1`. To use another
  Chromium build (a Chrome with the machine's own GPU flags, or a container whose installed build differs from
  Playwright's pin), set `BREP_GH_CHROMIUM=<path to the executable>`; Playwright launches it in place of its own
  Chromium with the same channel and flags.
- **Page.** Choose the class, the `hardware` profile and the size (`desktop 2560 x 1440` on computers, `native` on
  phones and tablets), then press Run. Keep the tab in front until the page says Done; it then downloads the results
  file. WebGPU needs a secure context: on a phone, forward port 5199 over USB (Chrome: `chrome://inspect`, Port
  forwarding; Safari: Web Inspector over USB) and open `http://localhost:5199/` on the phone. The page has no Vitest
  around it: it lists the checks that do not pass (A1 to A4, `atan2`, A3) under the log; read them in the file too.
- **Run time.** A hardware row is 20 warm-up frames and 200 measured frames. Expect tens of minutes on HC1 and HC2 and
  longer on HC3 and HC4 (an estimate: no hardware run exists yet). The dry run took 12 minutes on four shared cores,
  most of it in SwiftShader drawing H7's 1024 x 768 correctness frames on the CPU.

## Measurements

Each measurement names the decision it changes. The lines are written into the results file (`lines`) with their time
before the first measurement (`declaredAt`, then `measuredFrom`); `source` says whether the charter states the line or
the bench reasons it, and `status` marks the bench's own lines (H2, H4, H5) `pending architect confirmation`: such a
line decides nothing until the architect confirms or changes it.

| Id  | Measures                                                                                                                                 | Fixtures                                                                                       | Line (results `lines`)                                                                                        | Decision it changes                                                                   | Command                                                                  |
| --- | ---------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------- | ------------------------------------------------------------------------ |
| H1  | Frame time of the analytic proxy program (Newton on freeform faces), median and p95, against the mesh frame of the same build's GLB      | L1-L6, L11, L12 and S10's 7,597-face STEP table                                                | p95 at most the class line at full size; else some governor rung (0.71, 0.5, 0.35) at most 50 ms              | The default view for the class (D24, W44); FA when only the governor line holds       | `BREP_GH_CLASS=<class> BREP_GH_ONLY=H1 pnpm nx run viewer:bench:brep-gh` |
| H2  | The same frames by the hierarchy trace (route B1: the table's own skip-list nodes, full-screen pass)                                     | As H1                                                                                          | Hierarchy p95 below proxy p95 on the same fixture and rung (reasoned)                                         | The analytic technique for each backend (D22)                                         | `... BREP_GH_ONLY=H2 ...`                                                |
| H2t | Tile lists (D37): 16 px lists binned by a compute pass in each frame, walked front to back                                               | As H1                                                                                          | None (GH rules): its frames are H2's `tiles+newton` rows; `tiles` holds binning time, fill and ids against H2 | The frame-cost base for the class (D37, W45)                                          | `... BREP_GH_ONLY=H2 ...`                                                |
| H3  | Newton against evaluated grids (8, 16 and 32 cells a side, unstitched) on freeform faces, at each governor rung                          | L7-L9 (bottle, wavy-vase, helical-gear)                                                        | On every H3 fixture, some grid size at full size within the class line                                        | The freeform technique at rest and while interacting (D22, W41); whether FB is viable | `... BREP_GH_ONLY=H3 ...`                                                |
| H4  | The crossing-count pass and cap resolve, against the plain table frame and the mesh frame with caps; cap pixel agreement at 1024 x 768   | S7's six cuts                                                                                  | Table frame with caps p95 at most the class line (reasoned)                                                   | Caps every frame or only at rest (W42)                                                | `... BREP_GH_ONLY=H4 ...`                                                |
| H5  | Creation time of the 5 modules and 17 pipelines, cold (first device) and cached (second device); the adapter's limits                    | None                                                                                           | Cold creation at most 250 ms; storage buffers bind in the fragment stage (reasoned)                           | Whether warm-up may precede the first frame; storage buffers or data textures (W40)   | Always measured                                                          |
| H6  | A program-lane drag: X4's word program evaluated in 64-bit on the CPU, the changed words uploaded, one table frame                       | X4's three models (hollow-box, ibeam, drinking-glass)                                          | p95 of evaluation + upload + frame at most one display interval; step p95 against the mesh path               | One sample a display frame during a drag, or throttled (W43); the default and FA      | `... BREP_GH_ONLY=H6 ...`                                                |
| H7  | A1 interior id mismatches (mask from the mesh frame), A2 depth against a 64-bit CPU intersection from the ray's origin, A4 pick, `atan2` | The ladder, two views each, at 1024 x 768 (L10 is not committed: see `fixtures/manifest.json`) | A1 = 0; A2 at most 0.05 mm, checked and never missed on every view; A4 = 0; `atan2` within 1e-6               | Blocks the class on a correctness failure, whatever the speed                         | `... BREP_GH_ONLY=H7 ...`                                                |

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

## Reading the results

- `verdict.outcome` reads Gate GH's criteria table in order. An uncaptured WebGPU error or an A3 count gives
  `invalid run`; a run without H7 or H1 gives `incomplete`. H7 failing gives FC whatever the speed. The table view is
  the default when H1's p95 at full size is within the class line on every analytic rung; FA (mesh at rest, table for
  edits) when some governor rung keeps it within 50 ms on every analytic rung. Both also need a program-lane step to
  cost no more than (default) or beat (FA) the mesh path's whole edit: the kit settles that only in its sufficient
  form (H6 step p95 at most, or below, the mesh path's upload-and-frame p95, since the kernel's time is at least 0) and
  otherwise labels the outcome `subject to the H6 edit comparison`. FB (table-driven patches) needs H1 to fail for
  exact intersection (neither line holds) and every H3 fixture to show a grid size within the class line at full size.
  FC (mesh only) otherwise. A software adapter gives `none`: its times decide nothing. The bench's verdict is a reading
  aid: the gate's decision is the architect's.
- Compare ratios within one file (table against mesh, hierarchy against proxy, grid against Newton). Absolute times
  from different machines are compared only class by class.
- `timing` is `timestamp-query` where the adapter offers GPU timestamps (beginning of the G-buffer pass to the end of
  the last pass) and `submitted-work-done` elsewhere (submit to `onSubmittedWorkDone`, which includes the queue).
- `skipped` lists what this run did not measure and why.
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
