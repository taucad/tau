---
viewer: minor
workbench-panes: minor
---

New `PaneSurface` in `@taucad/workbench-panes/components/pane-surface`: it names a pane body once, setting the `pane` density and the `card` control surface for everything inside (or `toolbar`, or `content` for a pane row's or header's small actions). Every shared pane (Parameters, Model, Kinematics, Export, Share, Files) now renders inside one, and its paneview headers' actions are `content` chips. At phone width each button and field in a pane body is drawn 36 px with its round shape and a 44 px target, a pane search is the 36 px field with 16 px text, and under a coarse pointer the controls take the card's stand-in fill; from `md` up under a fine pointer nothing changes.

At phone width the Parameters pane's groups are cards on the darker ground: a top-level group's name is the muted section label above its card, which still opens and closes it, each field is a row of at least 44 px parted from the next by a hairline that starts at the row text, field names are regular weight (only the group label is strong), and a field draws 36 px. Kinematics groups, which reuse `ParameterGroupCard` from `@taucad/viewer/parameters/parameter-group-card`, take the same look. Desktop is unchanged.

The parameter group picker, the export pane's file and More formats pickers and the kinematics animation picker drop their own search thresholds for the shared default: search shows above 8 entries. The issues button in the viewer status bar takes the `dense` button size (unchanged look) and the kinematics play button the `round` shape. The parameter group picker's Save buttons (new group and rename) take the `xs` size with no coarse-pointer height override, and its row Rename action is the `nested` 24 px action.
