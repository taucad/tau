Project identity working copies W6 (OQ10, OQ11). A pass now compares each available root with the roots before it
(`isSameEntry` for a picked web folder, the real path on disk) and does not read a root that is one folder with an
earlier one: it reports it `inaccessible`, reason `alias`, so its directories are never taken for absent. Copies of one
id on a disk host are compared by real path and a directory reached by a second name is listed once. Both decide what a
pass lists from roots and copies already read; neither reads, installs or clears an index entry, so evidence, counters,
`CleanIsCurrent` and `EventuallyCurrent` are untouched. A directory with no identity record now takes back the id its
repository's own remote names through the existing identity write, and a git config that cannot be read leaves the
directory undetermined (dirty), as any failed read does; the sweep counts such a directory by that id. No modelled
action changes.

```sha256
3344f1f7a0b8bb40ed0cf0add40f1fc68d9d574f3f95c5a596735523e2996b7a  project-directories.ts
```
