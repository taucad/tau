---
cli: minor
workbench-panes: minor
agent-plugin: minor
---

An export can be chosen by its export ID where several exports write the same extension, as a tscircuit board's bill of materials (`bom`) and pick-and-place file (`pnp`) both write CSV.

- `tau export <file> --export=<id>` exports by ID, in place of `--ext`, and names the default output with the extension that export declares (`tau export board.tsx --export=bom` writes `board.csv`). `--ext` and `--export` together are a usage error (`ARG_CONFLICT`). A `--ext` that several exports share still fails with `EXPORT_AMBIGUOUS`, and the error now lists the `--export=<id>` choices with their titles. The `--json` record names the `exportId`.
- The Export pane lists such an extension once per export, labelled with the export's title (`CSV  Bill of materials`, `CSV  Pick-and-place`), keeps each export's options apart, and exports it by ID. `ExportFormatEntry` gains optional `exportId` and `title`; the new `ExportTarget` type (an extension, or an export ID) keys `ExportPreferences`, `ExportRequest.formats` and `ExportOutcome`, which were keyed by `FileExtension`. `exportTargetOf` and `exportTargetLabel` read an entry's target and label.
- The agent plugin's export source follows the widened `ExportRequest` and `ExportOutcome` types; its behaviour is unchanged.
