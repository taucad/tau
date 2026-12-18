---
runtime: minor
cli: minor
---

The capabilities manifest lists each kernel's views and exports before the kernel loads. A kernel registration in `CapabilitiesManifest.registrations` carries `views` (`id`, `title`, `mimeType`, in declaration order, the first being the default view) and `exports` (`id`, `title`, `mimeType`, `extension`), so a host knows that `bom` writes `text/csv` as `.csv` without a warm-up evaluation. Each declared export, and each `ExportOffer` of an evaluation, carries `routes`: the formats `document.export` makes from it through a transcoder (`targetFormat`, `transcoderId`, `fidelity`), so a glTF export lists 3MF and USDZ and a format another export writes directly is not repeated. New public types: `DeclaredView`, `DeclaredExport` and `DeclaredExportRoute`. The fields are optional on the wire; a worker that predates them omits them.

Breaking:

- `tau check --json` prints `views` and `exports` as entries rather than ID strings. A view is `{ id, title, mimeType }`; an export is `{ id, title, mimeType, extension, routes? }`. Read `.exports[].id` where a script read `.exports[]`. Without `--json`, `tau check` prints one `Exports:` line naming each export, its extension and the formats it also writes.
