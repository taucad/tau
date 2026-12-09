---
taucad-ui: patch
---

`fade-label` draws a label whole when it carries `data-overflow="false"`, so an engine without scroll-driven animations can match the overflow-only dissolve once the label's owner measures it.
