---
workbench-panes: minor
---

The Parameters pane has no export action. Its entry menu, in both the ⋯ dropdown and the header's right-click menu, no longer has a "Quick export" submenu; model export stays the Export pane's job.

- **Breaking:** `ParametersSource.QuickExport` is removed. A source that sets it no longer typechecks; drop the property.
