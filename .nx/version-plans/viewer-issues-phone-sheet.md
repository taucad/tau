---
workbench-panes: patch
---

On a phone, `ViewerIssues` opens the issues as a sheet instead of unfolding the list inside the viewer bar (Mobile UI Policy, Rule 5). The sheet has Close at the start and, when there are several issues, the action on all of them at the end. Below the header come the notices, then a card per severity of 44 px rows, each with the message in two lines, its location and a chevron. A row pushes the issue's page: the whole message, Open in editor, the stack trace and the action as the page's primary capsule. An action or Open in editor closes the sheet. A new notice opens the sheet, as it opened the list. From `md` up nothing changes, and `list` is empty on a phone.
