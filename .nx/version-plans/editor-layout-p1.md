---
taucad-ui: minor
workbench-panes: minor
viewer: minor
agent-plugin: minor
---

Editor layout performance: menus, dividers and the sidebar no longer restyle the whole page in WebKit.

- `@taucad/ui`: every portal (dropdown menu, context menu, select, popover, tooltip, hover card, dialog, alert dialog, sheet, drawer, coach mark) mounts in one persistent overlay root (`@taucad/ui/components/overlay-root`; render `<OverlayRoot />` once). `DropdownMenu` and `ContextMenu` default to `modal={false}` with a transparent backdrop that only dismisses and returns focus; `Select` draws the same backdrop. An explicit `modal` prop is honoured. Opening a menu, popover, tooltip or hover card writes nothing to `<head>` or `<body>`; a modal surface (dialog, alert dialog, sheet, drawer, select) adds no `<style>` and no scroll lock and keeps only Radix's one `pointer-events` write on `<body>`, which the application contains by giving `<body>`'s other children their own value. `Drawer` defaults to `noBodyStyles`, so vaul no longer pins `<body>` in Safari; a host whose document scrolls passes `noBodyStyles={false}`. New `@custom-variant`s in `styles/tokens.css`: `viewer-max-sm`, `viewer-max-md`, `viewer-lg`, `viewer-max-xl`, `viewer-xl` (read `data-viewer-width`) and `composer-compact` (reads `data-composer-width`). `SidebarProvider` no longer sets `--sidebar-width-current` or `--sidebar-padding-offset`, which nothing read.
- `@taucad/workbench-panes`: new `shell/viewer-width` (`viewerWidthTier`, `publishViewerWidth`, `observeViewerWidth`). `ViewerStage` is no longer a `@container/viewer`: render it under an element that publishes `data-viewer-width`. While it is the fullscreen element it publishes its own tier. `ViewerHeaderActions`, `ViewerIssues` and the Dockview theme read the viewer tier variants.
- `@taucad/viewer`: `ViewerControls` and the section view control read the viewer tier variants instead of `@…/viewer:` container queries.
- `@taucad/agent-plugin`: the viewer page publishes its canvas column's width tier and has no query container.
