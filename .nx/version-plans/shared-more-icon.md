---
taucad-ui: minor
workbench-panes: minor
---

New `MoreIcon` in `@taucad/ui/components/more-icon`: the one overflow ("More") glyph, now horizontal dots. Every More button draws it, and lint rejects importing an ellipsis icon from `lucide-react` directly, so the glyph changes in one place. `BreadcrumbEllipsis` and the workbench panes' part, parameter and component menus draw it.
