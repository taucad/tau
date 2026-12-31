# Tau syntax highlighting for GitHub

A small Chrome extension that colours the file formats in this repository that GitHub shows as plain text, in files, commits and pull requests. It uses the same grammars as Tau's editor ([`@taucad/grammars`](../../libs/grammars)) and your GitHub theme's colours.

| Format              | Files                                                                    |
| ------------------- | ------------------------------------------------------------------------ |
| KCL                 | `.kcl`                                                                   |
| USD                 | `.usda`                                                                  |
| JSON with comments  | `.cjson`                                                                 |
| JSON lines          | `.ndjson`                                                                |
| Generator templates | `*.ts__tmpl__`, `*.json__tmpl__` and the like, as the file they generate |

GitHub already highlights the others, such as OpenSCAD, SysML, WGSL, WESL, TLA+ and Lean, and the extension leaves them alone.

## Install

1. Run `pnpm nx build github-highlighter`. The extension is `tools/github-highlighter/dist`.
2. Open `chrome://extensions` and turn on **Developer mode**.
3. Choose **Load unpacked** and select that folder.

After a rebuild, press the reload button on the extension's card. It needs Chrome 134 or later, runs only on `github.com`, and sends nothing anywhere.

## Add a format

Add its extension to `src/language.ts`. If `@taucad/grammars` has no grammar for it, add one there first.

## Limits

A diff shows only part of a file, so a hunk that starts inside a block comment or a multi-line string can be coloured wrongly until you expand it.
