---
taucad-ui: patch
---

A segmented `TabsList` or `ToggleGroup` with a vertical orientation no longer gives its segments a block reach at phone width, so the hit areas of stacked segments never overlap a neighbour's. A vertical root that lays itself out as a row at phone width restores it with `max-md:data-[orientation=vertical]:touch-reach-y-1.75`.

`tabBarItemClass` sets `py-0`, so a `TabsTrigger` drawn as a tab bar item no longer keeps the trigger's `py-1` and its icon and label fit the 36px capsule.
