---
taucad-ui: minor
---

A new `@taucad/ui/components/tab-bar.variants` entry holds the phone's bottom tab bar: `tabBarClass` (a 48px row above the home indicator, items 8px apart), `tabBarItemClass` (a 36px capsule with the 44px touch target and a 12px label, the current item filled `bg-accent` with no border, or with a 3:1 border in the Black and High contrast themes) and the `tabBarHeight` and `tabBarHiddenHeight` variables (`--nav-height`, `--nav-offset`) a shell sets while the bar shows or is hidden under a drawer.

A segmented `TabsList` or `ToggleGroup` (one given a `surface` or a `controlSize`) now draws a 36px track at phone width whatever the control size, as the Mobile UI Policy sets for every segmented group, so a `controlSize='chrome'` group is no longer 44px. Each segment's touch target grows to 44px across the track, never along it, and a selected segment's focus outline is the foreground colour, so it keeps 3:1 against the selected fill. From `md` up under a fine pointer nothing changes.
