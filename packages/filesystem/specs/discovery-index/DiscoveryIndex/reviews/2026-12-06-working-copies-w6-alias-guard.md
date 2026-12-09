Project identity working copies W6 (OQ10, OQ11). A pass now compares each available root with the roots before it
(`isSameEntry` for a picked web folder, the real path on disk) and does not read a root that is one folder with an
earlier one: it reports it `inaccessible`, reason `alias`, so its directories are never taken for absent. Copies of one
id on a disk host are compared by real path and a directory reached by a second name is listed once. Both decide what a
pass lists from roots and copies already read; neither reads, installs or clears an index entry, so evidence, counters,
`CleanIsCurrent` and `EventuallyCurrent` are untouched. A directory with no identity record now takes back the id its
repository's own remote names through the existing identity write, and a git config that cannot be read leaves the
directory undetermined (dirty), as any failed read does; the sweep counts such a directory by that id, and a clone
whose declaration does not parse by the id its remote names, or as unknown.

Review round 1. Of roots that are one folder the pass reads the one holding a registered route, else the first listed,
and reports the others with `aliasOf`; the index entries of a root read are unaffected and an alias root's are left
alone. Links to directories with no id are collapsed by real path as copies are. A copy delete and a probe with
`except` leave out a held location that is the target reached by another name (real paths on disk, the root folder and
folded name in the browser), and nominations skip a root the last pass found to be an alias. These decide what counts
as a copy from readings already made; `_probeOne` installs and contradicts exactly as before, so no evidence counter,
install or clear changes. No modelled action changes.

Review round 2. A held location whose folder lies inside the target (a link to a directory under it, or a root nested
in it) is the target's, and one whose folder holds the target answers `unknown`: real paths on disk, the browser's
`resolve()` between two picked folders, and `unknown` when it cannot answer. A directory the identity sweep finds
carrying the id that no probe proves a copy keeps a copy delete's refusal `unknown` and is named among its unavailable
locations. These again decide from readings already made; no read, install, clear or counter changes, and no modelled
action changes.

Review round 3. A copy delete's refusal names only locations a reconnect could help: a directory the sweep finds with a
manifest that no probe proves a copy is named, a husk (an identity record and no manifest) and a folder that holds the
target are not, and each still keeps the refusal `unknown`. `_probeOne` tells the first from a husk by a label on the
answer it already returns, which a probe reports as `vacant`; its installs and contradictions are unchanged, so no
read, install, clear or counter changes, and no modelled action changes.

```sha256
992bf41733d85c7dd496062ebc7d1f6b0b98912e8d90d3f42d050ed6ba62ab87  project-directories.ts
```
