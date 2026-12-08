---
taucad-ui: patch
viewer: patch
workbench-panes: patch
---

On a phone, a menu drawer's radio and checkbox rows mark the chosen row with a trailing check in the text colour, as iOS Settings does with its tint, and their text and dividers line up with the card's other rows. Every part of a drawer card draws a divider above it, whether or not it marks itself a row, and a toggle-group row's label takes the row text size. Kernel settings draws each group's label over its card, as Timeout does. Viewer settings drops the "Set in this view" line, since the header reset turning on says the view differs, and its reset is the drawer header's own action button, the same size as Close.

A drawer header's hairline runs edge to edge, as an iOS navigation bar's does. The slider input has a clean edge: no ring or transparent border rim around its fill, at rest or under the pointer; keyboard focus still draws the focus outline.
