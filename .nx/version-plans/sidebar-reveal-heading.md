---
taucad-ui: patch
---

The phone sidebar sheet (`SidebarReveal`) is named by a visually hidden `Sidebar` heading instead of an `aria-label`, so while it is open, with the page behind it hidden, assistive technology still finds a heading to navigate by (WCAG 2.4.1). Its accessible name is unchanged.
