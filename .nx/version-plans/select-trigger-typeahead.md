---
taucad-ui: patch
---

A closed `Select` now takes a typed label the way a native select does. A space inside a typeahead ("X extent", "Minimum distance") no longer opens the list. Radix left that Space unprevented, so the trigger's keyup activation clicked it open; the rest of the page then went inert, and the rest of the label went to the list. Leaving the trigger also ends its search, so a label typed on returning within a second starts a new search instead of extending the old one and matching nothing. A lone Space, Enter and the arrow keys still open the list.
