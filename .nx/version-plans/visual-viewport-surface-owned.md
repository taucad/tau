---
taucad-ui: minor
---

A search surface publishes the visual viewport on itself, not on `<html>`, so an iOS keyboard or a window resize restyles the surface element alone instead of the whole document. `--visual-viewport-height` and `--visual-viewport-top` are registered once as non-inherited (`syntax: '*'`, `inherits: false`). New `useSearchSurface()` in `@taucad/ui/components/search-surface` returns the ref for the element that carries `searchSurfaceFrame()`; it publishes the variables there while that element is mounted and removes them when it unmounts.

Breaking:

- `installVisualViewportVariables(target)` takes the element to write on and no longer reference-counts installs; its release removes the variables from that element.
- `useVisualViewportVariables` is removed: put `useSearchSurface()`'s ref on the surface instead.
- `CommandInput`, `SearchInput` and `useSearchFieldAutoFocus` no longer publish the variables. A surface framed by `searchSurfaceFrame()` without `useSearchSurface()`'s ref falls back to the dynamic viewport.
