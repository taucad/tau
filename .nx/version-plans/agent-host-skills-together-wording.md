---
agent-host: patch
---

The skills block of the system prompt now says to activate the skills a task needs, together in one response when it needs more than one, and not to activate skills the task does not need. It replaces the sentence that forbade activating skills up front, which contradicted a workflow that names two skills. The heading typo "Skills Skills" reads "Project Skills". A chat keeps the block its first turn pinned, and a block pinned under the earlier wording is no longer taken for a changed catalog: the catalog note is sent only when the listed skills differ.
