---
taucad-ui: minor
---

Keep a phone search field on screen while the iOS Safari keyboard is open. `CommandInput` and `SearchInput` now focus on `autoFocus` with `focus({ preventScroll: true })`, once, in the opening commit, and the clear button refocuses the same way. New `@taucad/ui/hooks/use-visual-viewport` (`useVisualViewport`, `useVisualViewportVariables`, `installVisualViewportVariables`, `readVisualViewport`, `readSoftKeyboardFrame`, `subscribeVisualViewport`) publishes the visual viewport as `--visual-viewport-height` and `--visual-viewport-top`, and new `@taucad/ui/components/search-surface` (`searchSurfaceFrame`, `focusSearchField`, `useSearchFieldAutoFocus`) sizes a full-screen search surface to it. `DrawerContent`'s keyboard frame reads the same visual-viewport store. Desktop rendering is unchanged.
