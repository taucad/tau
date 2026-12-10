---
taucad-ui: minor
viewer: minor
workbench-panes: minor
---

On a phone inside a drawer, every JSON-schema form lays out as drawer pages, whoever renders it: a page's plain fields are rows of one card, each top-level group (an object, an array, a union or a choice between schemas) is a labelled section with its fields open, and a group inside a section is a row with a chevron that pushes its own page, laid out the same way, to any depth. There are no collapsible groups on a phone any more. `RJSFContext.groupNesting` is removed: the layout follows the surface (`useCanPushParameterPages`), so no form can keep desktop disclosures on a phone by forgetting to opt in. New `ParameterSection` and `ParameterPageSections` (`@taucad/viewer/parameters/parameter-group-card`) draw the labelled section and the page's cards; `ParameterPushGroup` takes `hasCard`. A choice of constants (an OpenSCAD labelled dropdown) stays one select row, and a short list of plain values (a vector) shows its values on its row.

The Kinematics pane on a phone shows one unit at a time (the header's title picks the unit; the pose reset sits in the header), drivers as rows of a card, a driver with followers as a labelled section with its control open and a Followers row that pushes the followers, and Structure as a row that pushes the tree. Viewer settings' Kernel settings keep settings at any depth: an object inside a group is a row that opens its own sub-view. `HoverCardTrigger` (`@taucad/ui/components/hover-card`) opens on keyboard focus only, so focus a pushed page moves to its first control never opens a card over the page.
