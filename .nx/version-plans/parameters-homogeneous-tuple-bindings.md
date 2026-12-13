---
parameters: patch
---

A JSON Schema tuple whose items are the same, and a tuple with a rest (`additionalItems`) that matches them, now project to one array item schema whose units bind every element (`/*`). A unit on such a tuple's items used to bind each index, which admission then refused, so the image exporter's environment card `size` and gradient `stops` could not open as export settings. A tuple whose items or rest carry different units, quantity kinds or spaces is still refused.
