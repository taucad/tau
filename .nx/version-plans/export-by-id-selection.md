---
cli: minor
workbench-panes: minor
agent-plugin: minor
host: minor
runtime: minor
---

An export can be chosen by its export ID where several exports write the same extension, as a tscircuit board's bill of materials (`bom`) and pick-and-place file (`pnp`) both write CSV.

- `tau export <file> --export=<id>` exports by ID, in place of `--ext`, and names the default output with the extension that export declares (`tau export board.tsx --export=bom` writes `board.csv`). `--ext` and `--export` together are a usage error (`ARG_CONFLICT`). A `--ext` that several exports share still fails with `EXPORT_AMBIGUOUS`, and the error now lists the `--export=<id>` choices with their titles. The `--json` record names the `exportId`.
- The Export pane lists such an extension once per export, labelled with the export's title (`CSV  Bill of materials`, `CSV  Pick-and-place`), keeps each export's options apart, and exports it by ID. `ExportFormatEntry` gains optional `exportId` and `title`; the new `ExportTarget` type (an extension, or an export ID) keys `ExportPreferences`, `ExportRequest.formats` and `ExportOutcome`, which were keyed by `FileExtension`. `exportTargetOf` and `exportTargetLabel` read an entry's target and label.
- The Export pane lists only the formats the entry's evaluation offers, directly or through a transcoder (a circuit without a board no longer lists a Gerber zip), and every entry has its own target: an extension that is also another export's ID is listed by its export's own ID, since the runtime resolves an export ID before an extension.
- The agent plugin viewer's Export pane does the same: `app_export_formats` (`@taucad/host`) evaluates the entry for its offered exports and lists `exportId` and `title` on an entry that stands for one of several exports of an extension, and the page exports it by that ID, so a board's bill of materials and pick-and-place CSV each export from the viewer.
- `.tau/export/preferences.json` stays readable by an earlier client: `selectedFormats`, `formatContent` and `formatOptions` keep catalogue extensions only, and the choices keyed by an export ID go in `selectedExports`, `exportContent` and `exportOptions` beside them.
- An export chosen by its ID is observed (`format` of the `export` operation) as the extension it writes, so telemetry attributes `tau export --export=pnp` to `csv`.
