---
taucad-ui: minor
viewer: minor
workbench-panes: minor
---

A phone held sideways is a phone. `useIsMobile()` and the `max-md:` and `md:` variants of `@taucad/ui/styles/tokens.css` now read one condition, exported as `phoneMediaQuery` from the new `@taucad/ui/utils/phone-viewport`: a fine pointer under 768px wide, as before, or a coarse pointer under 744px wide or under 500px tall. A touch phone at 844×390, 932×430 or 667×375 gets the phone layout, and a touch tablet whose shorter side is 744px or more (an iPad mini held upright included) gets the compact touch desktop in either orientation. A mouse or trackpad is unchanged at every size, and both variants keep Tailwind's own cascade order. The `container` utility is no longer emitted.
