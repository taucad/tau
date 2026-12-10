---
taucad-ui: patch
---

A drawer scrolls vertically only. `DrawerContent` clips the inline axis of the sheet, its push-page layer and every region inside it that scrolls vertically, so a subpixel of overflow no longer turns the sheet into a sideways scroller that a drag on a slider or a row pans (and iOS rubber-bands). `SliderInput` takes `touch-action: pan-y`, so a sideways drag scrubs its value instead of starting the browser's pan, and a vertical swipe across it still scrolls the page.
