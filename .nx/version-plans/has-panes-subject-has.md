---
viewer: patch
workbench-panes: patch
---

The Parameters theme and the shared panes no longer style one element from a `:has()` tested on another, so a change anywhere in a pane no longer restyles the whole workspace in Chromium. The rendering is unchanged: a boolean row's label still spreads the switch's hit area across the row while the row holds the switch, the "No parameters matching" state still shows only while the catalog lists nothing, a Kinematics driver group's header still lights while its control is pointed at or focused, a collapsed section's body still computes `visibility: hidden`, and an empty Dockview group still shows its header actions.
