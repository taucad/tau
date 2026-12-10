---
taucad-ui: patch
---

A page that opens an overlay in its first render, such as a settings deep link (`/?settings=general`), now hydrates without a mismatch. While a document hydrates, the overlay root reads as missing, so Radix portals wait for the render after hydration, and `OverlayPortal`, the menu backdrop and the phone sidebar layer render nothing until hydration has finished. The overlay then mounts in the overlay root, and nothing is added to `<body>` during hydration. A document without an overlay root still portals into `<body>`, after hydration.
