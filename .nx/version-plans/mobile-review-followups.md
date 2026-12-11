---
taucad-ui: patch
viewer: patch
workbench-panes: patch
---

Phone fixes from review of the mobile surface redesign. Desktop is unchanged.

- `@taucad/viewer`: in Kernel settings, each preset-or-custom choice inside an object is listed under its own title, so two choices with the same presets can be told apart. A nested switch shows the schema's default while no value is set at its path. In Parameters, a short list of long values truncates at half its row, so the title and the chevron stay inside the card.
- `@taucad/workbench-panes`: on a phone, Kinematics keeps its Structure row when no joint moves or the filter matches none. "Show kinematics" on a follower opens its driver's Followers page, scrolls to the follower and focuses it. A hosted pane shows the model named by a request it mounts with, and a model picked from the title pill is forgotten at the first stage change.
- `@taucad/ui`: a docked drawer whose half snap has moved up for the top safe area (for example `[0.6, 1]`) now closes when a drag is released past the middle of that lower snap, as a `[0.5, 1]` drawer already does.
