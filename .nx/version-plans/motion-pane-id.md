---
workbench: minor
workbench-panes: minor
viewer: minor
agent-plugin: minor
mcp: minor
replicad: minor
smlib: minor
smlibpy: minor
picovoxel: minor
picogk: minor
---

The workbench pane `kinematics` is now `motion`, titled Motion. This is a breaking rename with no alias. `paneIds`, `paneIdSchema` and the `arrange_workbench` pane vocabulary name `motion`. The `@taucad/workbench-panes` subpaths `kinematics/kinematics-pane` and `kinematics/kinematics-source` are now `motion/motion-pane` and `motion/motion-source`. Their exports are renamed too: `MotionPane`, `MotionSource`, `MotionUnitStatus` and `MotionRevealRequest`. The panes host key is `motion`. The pane's test hooks are `motion-*` test ids and slots, and the debug bridge is `window.__TAU_MOTION_TEST__`. The part menu reads "Show motion".

A saved layout that still names `kinematics` reads without that tab instead of being refused, because a stored pane id this build does not know is dropped. Open Motion again to restore the pane. The kernel skills and the `show_model` description now call the pane Motion. `@taucad/kinematics`, the viewer's `kinematics.machine` and the mechanism wire are unchanged.
