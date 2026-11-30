---
viewer: patch
---

The viewer's hand-built controls now use the shared `@taucad/ui` components. The measuring tool's Mode, Filter, Operation, Frame and Choose target fields are the shared `Select` with a `Label` instead of native selects (Choose target still loads its catalogue on first focus or open, and shows "Select a visible target" until a target is chosen). The part preview, section cut chip and Structure row are `ButtonBase`, so the Structure row draws the shared focus outline instead of its own ring; "Retry preview" is an inline link `Button`; a parameter switch row's name is a `Label`.
